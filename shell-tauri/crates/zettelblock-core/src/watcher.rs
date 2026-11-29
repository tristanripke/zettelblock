//! Watches the files of the open tabs (ARCHITECTURE.md 3.3
//! and 18.3.2).
//!
//! - One watch for each folder, not recursive. The tabs in that folder share
//!   it (a count for each file name).
//! - An event is only a hint. Any event for a watched name (create, change,
//!   remove, rename from, rename to) starts the 75 ms debounce for that path
//!   again. After the debounce, the callback gets the path, and the app then
//!   checks the file (`disk_sync`). Thus coalesced events and rename events
//!   without a pair do no harm.
//! - Lost events (an overflow or an error): every watched path of the
//!   folder gets a hint.
//! - A folder on a network file system, or a folder where the native watch
//!   fails, gets a check of each watched file every 2 s: its size and its
//!   modification time in full precision, so two changes in one second are
//!   two changes.
//! - A new folder starts as polled. The start thread then asks the system
//!   whether it is a network folder and opens the native watch. Both can block
//!   on a share that does not answer, so `watch()` never does them itself.
//!   When the native watch is up, the folder leaves the poll, and each of its
//!   watched files gets one hint (the handover).
//!
//! Locks: the app calls `watch()` and `unwatch()` while it holds its own state
//! lock, and they take the lock of the watcher's state for a short time. That
//! lock comes last: no code holds it while it calls the native watcher, reads
//! the disk, or waits for another thread. Hints go into a channel, which never
//! blocks, and the app's callback runs on the debounce thread with no lock of
//! the watcher held.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};

use crate::paths::path_key;
use crate::sync::Locked;

pub const DEBOUNCE: Duration = Duration::from_millis(75);
pub const POLL_INTERVAL: Duration = Duration::from_secs(2);

/// How a folder is watched.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WatchKind {
    Native,
    Poll,
}

struct Folder {
    path: PathBuf,
    /// The path of the native watch: `path`, or its `\\?\` form on Windows for a folder
    /// whose path is too long for the plain form.
    watched_as: PathBuf,
    kind: WatchKind,
    /// The watched file names and their counts, by path key.
    names: HashMap<String, (String, usize)>,
    /// The number of this watch of the folder. The start thread acts only for the watch
    /// that asked it, not for one that an unwatch ended and a new watch replaced.
    start: u64,
    /// The start has ended, with a native watch or without one.
    started: bool,
}

#[derive(Default)]
struct State {
    /// The number of the last folder watch.
    starts: u64,
    /// By path key of the folder.
    folders: HashMap<String, Folder>,
    /// The path key of the real folder (after symlinks) to the key in `folders`,
    /// when they differ. macOS reports events under the real path, for example
    /// /private/var/... for a file in /var/... or /private/tmp for /tmp.
    real_keys: HashMap<String, String>,
    /// The watched files of the polled folders, by path key.
    polled: HashMap<String, Polled>,
}

/// What a poll compares: the size and the modification time of a file, or None when
/// the file is not there.
type Stamp = Option<(u64, Option<SystemTime>)>;

fn stamp(path: &Path) -> Stamp {
    note_disk_read();
    fs::metadata(path).ok().map(|m| (m.len(), m.modified().ok()))
}

// Tests count the disk reads of the poll on each thread: the caller of watch() holds the
// app's state lock, so it must read nothing.
#[cfg(test)]
thread_local! {
    static DISK_READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn note_disk_read() {
    #[cfg(test)]
    DISK_READS.with(|c| c.set(c.get() + 1));
}

/// The checks after a change that also compare the content. Some file systems keep the
/// modification time in whole seconds or two seconds (FAT, some network servers), so a
/// second change of the same size soon after the first can keep the stamp. That window
/// ends within one check interval of the change, so two checks cover it with margin.
const CONTENT_CHECKS: u8 = 2;

/// A watched file of a polled folder, as the last check saw it.
struct Polled {
    path: String,
    /// None until the poll thread has seen the file once.
    stamp: Option<Stamp>,
    /// The hash of the content while `content_checks` is not 0.
    hash: Option<u64>,
    content_checks: u8,
}

impl Polled {
    /// A file that the poll thread has not seen yet. It reads nothing: watch() runs while
    /// the app holds its state lock, and the poll thread takes the first look at once.
    fn new(path: String) -> Polled {
        Polled { path, stamp: None, hash: None, content_checks: CONTENT_CHECKS }
    }
}

fn content_hash(path: &Path) -> Option<u64> {
    use std::hash::{DefaultHasher, Hasher};
    note_disk_read();
    let bytes = fs::read(path).ok()?;
    let mut hasher = DefaultHasher::new();
    hasher.write(&bytes);
    Some(hasher.finish())
}

impl State {
    /// The watched path of an event path, or None.
    fn watched(&self, path: &Path) -> Option<String> {
        let parent = path_key(&path.parent()?.to_string_lossy());
        let folder = self.folders.get(&parent).or_else(|| self.folders.get(self.real_keys.get(&parent)?))?;
        let name = path.file_name()?.to_string_lossy();
        folder.names.get(&path_key(&name)).map(|(n, _)| folder.path.join(n).to_string_lossy().into_owned())
    }

    fn all_paths(&self) -> Vec<String> {
        self.folders.values().flat_map(|f| f.names.values().map(|(n, _)| f.path.join(n).to_string_lossy().into_owned())).collect()
    }
}

/// Watches files and calls back with debounced paths on its own thread.
pub struct FileWatcher {
    state: Arc<Mutex<State>>,
    /// The start thread, which owns the native watcher. None when the system has no native
    /// watcher or the thread did not start: then every folder stays polled.
    starts: Option<Sender<StartCommand>>,
    /// Wakes the poll thread for the first look at a file that watch() added.
    poll_wake: Sender<()>,
    /// Tests poll every folder, to test the poll on any file system.
    poll_only: bool,
    /// Tests make each start slow, as on a share that answers late.
    #[cfg(test)]
    start_delay: Duration,
    /// What the start thread holds, for the tests.
    #[cfg(test)]
    native_paths: NativeWatches,
}

impl FileWatcher {
    /// `on_change` gets the full path of a watched file that changed,
    /// appeared, or disappeared, after the debounce. It runs on the debounce
    /// thread.
    pub fn new(on_change: impl Fn(String) + Send + 'static) -> notify::Result<Self> {
        let state = Arc::new(Mutex::new(State::default()));
        let hints = spawn_debouncer(on_change);
        let native = {
            let (state, hints) = (state.clone(), hints.clone());
            RecommendedWatcher::new(move |event| handle(&state, &hints, event), Config::default()).ok()
        };
        let (poll_wake, wake) = mpsc::channel();
        spawn_poller(Arc::downgrade(&state), hints.clone(), wake);
        let native_paths = NativeWatches::default();
        let starts = native.and_then(|native| spawn_starter(Arc::downgrade(&state), hints, native, native_paths.clone()));
        Ok(Self {
            state,
            starts,
            poll_wake,
            poll_only: false,
            #[cfg(test)]
            start_delay: Duration::ZERO,
            #[cfg(test)]
            native_paths,
        })
    }

    /// Watches a file. Returns how its folder is watched now: a new folder is polled until
    /// its start has ended. None for a path without a folder or a name. It makes no call
    /// to the system, because the app calls it while it holds its state.
    pub fn watch(&mut self, path: &str) -> Option<WatchKind> {
        let path = Path::new(path);
        let (folder, name) = (path.parent()?.to_path_buf(), path.file_name()?.to_string_lossy().into_owned());
        let key = path_key(&folder.to_string_lossy());
        let full = folder.join(&name).to_string_lossy().into_owned();
        let mut state = self.state.locked();
        let mut start = None;
        if !state.folders.contains_key(&key) {
            state.starts += 1;
            let id = state.starts;
            start = Some(StartCommand::Start { key: key.clone(), id, folder: folder.clone(), native: !self.poll_only, delay: self.start_delay() });
            let entry = Folder { path: folder.clone(), watched_as: folder, kind: WatchKind::Poll, names: HashMap::new(), start: id, started: false };
            state.folders.insert(key.clone(), entry);
        }
        let entry = state.folders.get_mut(&key).expect("inserted above");
        let kind = entry.kind;
        entry.names.entry(path_key(&name)).or_insert((name, 0)).1 += 1;
        let first_look = kind == WatchKind::Poll && !state.polled.contains_key(&path_key(&full));
        if first_look {
            // No disk access here: the poll thread takes the first look at once.
            state.polled.insert(path_key(&full), Polled::new(full));
        }
        drop(state);
        if first_look {
            let _ = self.poll_wake.send(());
        }
        match (start, &self.starts) {
            (Some(command), Some(starts)) => {
                let _ = starts.send(command);
            }
            // No start thread: the folder stays polled.
            (Some(_), None) => self.state.locked().folders.get_mut(&key).into_iter().for_each(|f| f.started = true),
            (None, _) => {}
        }
        Some(kind)
    }

    #[cfg(test)]
    fn start_delay(&self) -> Duration {
        self.start_delay
    }

    #[cfg(not(test))]
    fn start_delay(&self) -> Duration {
        Duration::ZERO
    }

    /// Stops watching a file. The folder watch ends with its last file.
    pub fn unwatch(&mut self, path: &str) {
        let path = Path::new(path);
        let (Some(folder), Some(name)) = (path.parent(), path.file_name()) else { return };
        let key = path_key(&folder.to_string_lossy());
        let mut state = self.state.locked();
        let Some(entry) = state.folders.get_mut(&key) else { return };
        let name_key = path_key(&name.to_string_lossy());
        let mut gone = None;
        if let Some(count) = entry.names.get_mut(&name_key) {
            count.1 -= 1;
            if count.1 == 0 {
                gone = entry.names.remove(&name_key).map(|(n, _)| entry.path.join(n).to_string_lossy().into_owned());
            }
        }
        let last = entry.names.is_empty();
        if let Some(full) = gone {
            state.polled.remove(&path_key(&full));
        }
        if last {
            let folder = state.folders.remove(&key).expect("present");
            state.real_keys.retain(|_, k| *k != key);
            drop(state);
            // A folder whose start still runs has no native watch yet: the start thread
            // sees that the folder is gone and ends the watch it makes.
            if let Some(starts) = self.starts.as_ref().filter(|_| folder.kind == WatchKind::Native) {
                let _ = starts.send(StartCommand::Stop(folder.watched_as));
            }
        }
    }
}

/// The native watches that the start thread holds. Only the tests record them: in the app
/// this type holds nothing.
#[derive(Clone, Default)]
struct NativeWatches(#[cfg(test)] Arc<Mutex<Vec<PathBuf>>>);

impl NativeWatches {
    fn add(&self, _path: &Path) {
        #[cfg(test)]
        self.0.locked().push(_path.to_path_buf());
    }

    fn remove(&self, _path: &Path) {
        #[cfg(test)]
        self.0.locked().retain(|p| p != _path);
    }

    #[cfg(test)]
    fn held(&self) -> std::sync::MutexGuard<'_, Vec<PathBuf>> {
        self.0.locked()
    }
}

/// The work of the start thread, in the order that `watch()` and `unwatch()` sent it.
enum StartCommand {
    /// Starts the native watch of a folder that `watch()` added as polled.
    Start { key: String, id: u64, folder: PathBuf, native: bool, delay: Duration },
    /// Ends a native watch.
    Stop(PathBuf),
}

/// The start thread: it owns the native watcher and runs every call to the system that
/// starts or ends a folder watch, so that no caller of `watch()` waits for a share. A slow
/// start delays only the native watch of the folders after it: they are polled meanwhile.
/// It ends with the watcher. None when it cannot start.
fn spawn_starter(state: Weak<Mutex<State>>, hints: Sender<String>, mut native: RecommendedWatcher, native_paths: NativeWatches) -> Option<Sender<StartCommand>> {
    let (tx, rx) = mpsc::channel::<StartCommand>();
    let started = thread::Builder::new().name("zettelblock-watch-start".into()).spawn(move || {
        for command in rx {
            run_start(&state, &hints, &mut native, &native_paths, command);
        }
    });
    match started {
        Ok(_) => Some(tx),
        Err(e) => {
            log::error!("Cannot start the thread zettelblock-watch-start: {e}. Every folder is polled.");
            None
        }
    }
}

fn run_start(state: &Weak<Mutex<State>>, hints: &Sender<String>, native: &mut RecommendedWatcher, native_paths: &NativeWatches, command: StartCommand) {
    let (key, id, folder, use_native, delay) = match command {
        StartCommand::Stop(path) => {
            let _ = native.unwatch(&path);
            native_paths.remove(&path);
            return;
        }
        StartCommand::Start { key, id, folder, native, delay } => (key, id, folder, native, delay),
    };
    if !delay.is_zero() {
        thread::sleep(delay);
    }
    let Some(state) = state.upgrade() else { return };
    let current = |st: &State| st.folders.get(&key).is_some_and(|f| f.start == id);
    if !current(&state.locked()) {
        return;
    }
    // The calls to the system, with no lock held. The plain path first, then the long form
    // of a path that is too long for it.
    let watched_as = if use_native && !should_poll(&folder) {
        std::iter::once(folder.clone()).chain(long_form(&folder)).find(|path| {
            note_disk_read();
            native.watch(path, RecursiveMode::NonRecursive).is_ok()
        })
    } else {
        None
    };
    // The events name the folder by the path of the watch: on Unix the real path (after
    // symlinks), on Windows the path that the watch was given.
    let real = watched_as.as_ref().and_then(|watched| {
        if cfg!(unix) {
            note_disk_read();
            fs::canonicalize(&folder).ok().map(|r| path_key(&r.to_string_lossy()))
        } else {
            Some(path_key(&watched.to_string_lossy()))
        }
    });
    let mut st = state.locked();
    if !current(&st) {
        // An unwatch ended this watch of the folder during its start.
        drop(st);
        if let Some(watched) = watched_as {
            let _ = native.unwatch(&watched);
        }
        return;
    }
    let Some(watched) = watched_as else {
        // No native watch: the folder stays polled.
        st.folders.get_mut(&key).expect("current").started = true;
        return;
    };
    native_paths.add(&watched);
    // The handover. The native watch reports every change from now on, and the mapping
    // below names its events. A change before that came while the folder was polled, and
    // the last poll may not have seen it. So each watched file gets one hint, which makes
    // the app read the file and compare it with the text it knows. A hint for a file that
    // did not change finds the same text and does nothing, so a change can be reported
    // twice (by the hint and by an event or a poll), but never not at all.
    if let Some(real) = real.filter(|r| *r != key) {
        st.real_keys.insert(real, key.clone());
    }
    let entry = st.folders.get_mut(&key).expect("current");
    entry.kind = WatchKind::Native;
    entry.watched_as = watched;
    entry.started = true;
    let paths: Vec<String> = entry.names.values().map(|(n, _)| entry.path.join(n).to_string_lossy().into_owned()).collect();
    for path in &paths {
        st.polled.remove(&path_key(path));
    }
    drop(st);
    for path in paths {
        let _ = hints.send(path);
    }
}

/// The `\\?\` form of a folder on a drive (Windows). The native watch opens the folder
/// by its plain path, which the system refuses past 260 characters. The long form has
/// no such limit.
#[cfg(windows)]
fn long_form(folder: &Path) -> Option<PathBuf> {
    let text = folder.to_string_lossy().replace('/', "\\");
    crate::guard::is_drive_path(&text).then(|| PathBuf::from(format!(r"\\?\{text}")))
}

#[cfg(not(windows))]
fn long_form(_folder: &Path) -> Option<PathBuf> {
    None
}

/// The poll thread: every POLL_INTERVAL, and at once when watch() adds a file, it checks
/// the watched files of the polled folders (poll_once) and hints each one that changed.
/// It ends with the watcher.
fn spawn_poller(state: Weak<Mutex<State>>, hints: Sender<String>, wake: mpsc::Receiver<()>) {
    let started = thread::Builder::new().name("zettelblock-poll".into()).spawn(move || {
        loop {
            if wake.recv_timeout(POLL_INTERVAL) == Err(RecvTimeoutError::Disconnected) {
                return;
            }
            let Some(state) = state.upgrade() else { return };
            for path in poll_once(&state) {
                if hints.send(path).is_err() {
                    return;
                }
            }
        }
    });
    if let Err(e) = started {
        log::error!("Cannot start the thread zettelblock-poll: {e}. Files on network folders are not checked.");
    }
}

/// One check of the polled files. The reads of the disk run without the lock, so a slow
/// network share holds up no other caller. Returns the paths whose file changed.
fn poll_once(state: &Mutex<State>) -> Vec<String> {
    let before: Vec<(String, String, Option<Stamp>, Option<u64>, u8)> =
        state.locked().polled.iter().map(|(k, p)| (k.clone(), p.path.clone(), p.stamp, p.hash, p.content_checks)).collect();
    let mut changed = Vec::new();
    for (key, path, old_stamp, old_hash, checks) in before {
        let file = Path::new(&path);
        let new_stamp = stamp(file);
        let (is_change, hash, checks) = if old_stamp.is_none() {
            // The first look at the file: what the next checks compare with.
            (false, content_hash(file), CONTENT_CHECKS)
        } else if old_stamp != Some(new_stamp) {
            (true, content_hash(file), CONTENT_CHECKS)
        } else if checks > 0 {
            let hash = content_hash(file);
            if hash != old_hash { (true, hash, CONTENT_CHECKS) } else { (false, hash, checks - 1) }
        } else {
            (false, None, 0)
        };
        let mut st = state.locked();
        // The file stopped being watched during the check.
        let Some(entry) = st.polled.get_mut(&key) else { continue };
        entry.stamp = Some(new_stamp);
        entry.hash = hash;
        entry.content_checks = checks;
        if is_change {
            changed.push(path);
        }
    }
    changed
}

fn handle(state: &Mutex<State>, hints: &Sender<String>, event: notify::Result<Event>) {
    let state = state.locked();
    match event {
        Ok(event) if !event.need_rescan() => {
            for path in &event.paths {
                if let Some(watched) = state.watched(path) {
                    let _ = hints.send(watched);
                }
            }
        }
        // Lost events: check every watched path again.
        _ => {
            for path in state.all_paths() {
                let _ = hints.send(path);
            }
        }
    }
}

/// The debounce thread: each hint restarts the 75 ms timer of its path.
fn spawn_debouncer(on_change: impl Fn(String) + Send + 'static) -> Sender<String> {
    let (tx, rx) = mpsc::channel::<String>();
    thread::Builder::new()
        .name("zettelblock-watch".into())
        .spawn(move || {
            let mut due: HashMap<String, (String, Instant)> = HashMap::new();
            loop {
                let wait = due.values().map(|(_, at)| at.saturating_duration_since(Instant::now())).min();
                let received = match wait {
                    Some(wait) => rx.recv_timeout(wait),
                    None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
                };
                match received {
                    Ok(path) => {
                        due.insert(path_key(&path), (path, Instant::now() + DEBOUNCE));
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => return,
                }
                let now = Instant::now();
                let ready: Vec<String> = due.iter().filter(|(_, (_, at))| *at <= now).map(|(k, _)| k.clone()).collect();
                for key in ready {
                    if let Some((path, _)) = due.remove(&key) {
                        on_change(path);
                    }
                }
            }
        })
        .expect("the watch thread starts");
    tx
}

/// True for a folder where native events are not reliable: a network
/// share or drive, or a network file system.
pub fn should_poll(folder: &Path) -> bool {
    note_disk_read();
    #[cfg(windows)]
    {
        let text = folder.to_string_lossy().replace('/', "\\");
        if text.starts_with(r"\\") {
            return true;
        }
        if crate::guard::is_drive_path(&text) {
            use std::os::windows::ffi::OsStrExt;
            let wide: Vec<u16> = std::ffi::OsStr::new(&text[..3]).encode_wide().chain([0]).collect();
            // SAFETY: `wide` is a NUL-terminated UTF-16 string that lives for the call.
            return unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(wide.as_ptr()) } == 4;
        }
        false
    }
    #[cfg(unix)]
    {
        crate::guard::is_network_folder(folder).unwrap_or(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::mpsc::Receiver;

    fn watcher() -> (FileWatcher, Receiver<String>) {
        let (tx, rx) = mpsc::channel();
        let w = FileWatcher::new(move |p| {
            let _ = tx.send(p);
        })
        .unwrap();
        (w, rx)
    }

    fn next(rx: &Receiver<String>, wait_ms: u64) -> Option<String> {
        rx.recv_timeout(Duration::from_millis(wait_ms)).ok()
    }

    fn drain(rx: &Receiver<String>) {
        while next(rx, 300).is_some() {}
    }

    /// A watcher whose callback reads the file, as the app does, and gives the path with the text
    /// it read (None when the file could not be read).
    fn reading_watcher() -> (FileWatcher, Receiver<(String, Option<String>)>) {
        let (tx, rx) = mpsc::channel();
        let w = FileWatcher::new(move |p| {
            let text = fs::read_to_string(&p).ok();
            let _ = tx.send((p, text));
        })
        .unwrap();
        (w, rx)
    }

    fn until_for(seconds: u64, test: impl Fn() -> bool) -> bool {
        until_within(Duration::from_secs(seconds), test)
    }

    /// True as soon as `test` holds, false when `wait` has passed first.
    fn until_within(wait: Duration, test: impl Fn() -> bool) -> bool {
        let end = Instant::now() + wait;
        while Instant::now() < end {
            if test() {
                return true;
            }
            thread::sleep(Duration::from_millis(10));
        }
        false
    }

    fn folder_of(w: &FileWatcher, file: &Path) -> Option<(WatchKind, bool)> {
        let key = path_key(&file.parent().unwrap().to_string_lossy());
        w.state.locked().folders.get(&key).map(|f| (f.kind, f.started))
    }

    /// Waits until the start of the folder of a file has ended, and gives how it is watched.
    fn started_kind(w: &FileWatcher, file: &Path) -> WatchKind {
        assert!(until_for(10, || folder_of(w, file).is_some_and(|(_, started)| started)), "the start of the folder ended");
        folder_of(w, file).unwrap().0
    }

    /// Waits up to `wait` for a call of the app for the file whose read finds `text`: the app then
    /// shows the change. A call that read an older text does not count, so the test does not hang on
    /// when the call came, which a busy machine can move.
    fn read_after(rx: &Receiver<(String, Option<String>)>, file: &Path, text: &str, wait: Duration) -> bool {
        let end = Instant::now() + wait;
        while let Ok((path, read)) = rx.recv_timeout(end.saturating_duration_since(Instant::now())) {
            if crate::paths::same_path(&path, &file.to_string_lossy()) && read.as_deref() == Some(text) {
                return true;
            }
        }
        false
    }

    #[test]
    fn events_for_watched_names_only_with_debounce() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.md");
        fs::write(&a, "1").unwrap();
        let (mut w, rx) = watcher();
        w.watch(&a.to_string_lossy()).unwrap();
        let kind = started_kind(&w, &a);
        let wait = if kind == WatchKind::Poll { 5000 } else { 2000 };
        drain(&rx);
        // Several writes in a burst give one debounced event.
        for i in 0..5 {
            fs::write(&a, format!("{i}")).unwrap();
        }
        let got = next(&rx, wait).expect("a change of a watched file gives an event");
        assert!(crate::paths::same_path(&got, &a.to_string_lossy()));
        drain(&rx);
        fs::write(dir.path().join("other.md"), "x").unwrap();
        assert!(next(&rx, 500).is_none(), "a file that no tab has gives no event");
        // An agent writes a temp file and renames it over the watched name.
        let temp = dir.path().join("a.md.tmp");
        fs::write(&temp, "new").unwrap();
        drain(&rx);
        fs::rename(&temp, &a).unwrap();
        assert!(next(&rx, wait).is_some(), "a rename onto the watched name gives an event");
        drain(&rx);
        fs::remove_file(&a).unwrap();
        assert!(next(&rx, wait).is_some(), "a delete gives an event");
        w.unwatch(&a.to_string_lossy());
        drain(&rx);
        fs::write(&a, "back").unwrap();
        assert!(next(&rx, 500).is_none(), "no events after unwatch");
    }

    /// Writes a file and gives it a fixed modification time, as a file system with a coarse
    /// time does for two writes in one tick.
    fn write_at(path: &Path, text: &str, time: SystemTime) {
        fs::write(path, text).unwrap();
        fs::File::options().write(true).open(path).unwrap().set_modified(time).unwrap();
    }

    /// A polled file: a change of the size or of the time is a change, and soon after a
    /// change the content is compared too, so the same size at the same time is one.
    #[test]
    fn a_poll_compares_size_time_and_soon_after_a_change_the_content() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.md");
        let t = SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        write_at(&a, "aaaa", t);
        let path = a.to_string_lossy().into_owned();
        let state = Mutex::new(State::default());
        state.locked().polled.insert(path_key(&path), Polled::new(path.clone()));
        assert!(poll_once(&state).is_empty(), "no change");
        write_at(&a, "aaaa and more", t);
        assert_eq!(poll_once(&state), std::slice::from_ref(&path), "a new size at the same time");
        write_at(&a, "bbbb and more", t);
        assert_eq!(poll_once(&state), std::slice::from_ref(&path), "the same size and time, but new content");
        assert!(poll_once(&state).is_empty());
        assert!(poll_once(&state).is_empty());
        assert_eq!(state.locked().polled[&path_key(&path)].content_checks, 0, "the content checks end two checks after a change");
        write_at(&a, "cccc and more", t + Duration::from_nanos(100));
        assert_eq!(poll_once(&state), std::slice::from_ref(&path), "a time 100 ns later");
        fs::remove_file(&a).unwrap();
        assert_eq!(poll_once(&state), [path], "a delete");
    }

    /// The app calls watch() while it holds its state lock, so watch() reads nothing from
    /// the disk for a polled file: the poll thread takes the first look, at once.
    #[test]
    fn watching_a_polled_file_reads_nothing_on_the_callers_thread() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.md");
        fs::write(&a, "aaaa").unwrap();
        let created = Instant::now();
        let (mut w, rx) = watcher();
        w.poll_only = true;
        let before = DISK_READS.with(|c| c.get());
        assert_eq!(w.watch(&a.to_string_lossy()), Some(WatchKind::Poll));
        assert_eq!(DISK_READS.with(|c| c.get()), before, "no stat or read of the file in watch()");
        let key = path_key(&a.to_string_lossy());
        // watch() wakes the poll thread, so its first look comes before the regular poll, which
        // is due POLL_INTERVAL after the watcher started. The wait ends just before that, to show
        // the wake-up, and takes as much of the interval as it can, for a busy machine.
        let first_look = (created + POLL_INTERVAL - Duration::from_millis(100)).saturating_duration_since(Instant::now());
        assert!(until_within(first_look, || w.state.locked().polled[&key].stamp.is_some()), "the poll thread looked at the file at once");
        fs::write(&a, "aaaa and more").unwrap();
        assert!(next(&rx, 5000).is_some(), "a change after the first look gives an event");
    }

    /// The same for a folder that gets a native watch: the check for a network folder and
    /// the start of the native watch run on the start thread, never in watch().
    #[test]
    fn watching_a_new_folder_makes_no_system_call_on_the_callers_thread() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.md");
        fs::write(&a, "aaaa").unwrap();
        let (mut w, rx) = watcher();
        let before = DISK_READS.with(|c| c.get());
        assert_eq!(w.watch(&a.to_string_lossy()), Some(WatchKind::Poll), "polled until its start ends");
        assert_eq!(DISK_READS.with(|c| c.get()), before, "no call to the system in watch()");
        assert_eq!(started_kind(&w, &a), WatchKind::Native, "a local folder gets its native watch");
        assert_eq!(w.native_paths.held().len(), 1);
        assert!(w.state.locked().polled.is_empty(), "the folder left the poll");
        drain(&rx);
        fs::write(&a, "aaaa and more").unwrap();
        assert!(next(&rx, 2000).is_some(), "the native watch reports a change");
    }

    /// The handover from the poll to the native watch, many times, with a change at a
    /// random moment before, during, or after it. Each change reaches the app: a call of
    /// the app reads the new text.
    #[test]
    fn the_handover_loses_no_change() {
        let seed = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos() as u64 | 1;
        let mut x = seed;
        let mut random = move |below: u64| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x % below
        };
        let dir = tempfile::tempdir().unwrap();
        let (mut w, rx) = reading_watcher();
        for round in 0..40 {
            w.start_delay = Duration::from_millis(random(40));
            let folder = dir.path().join(format!("round-{round}"));
            fs::create_dir(&folder).unwrap();
            let a = folder.join("a.md");
            fs::write(&a, "before").unwrap();
            w.watch(&a.to_string_lossy());
            thread::sleep(Duration::from_millis(random(80)));
            let change = format!("change {round}");
            fs::write(&a, &change).unwrap();
            assert!(read_after(&rx, &a, &change, Duration::from_secs(5)), "round {round}, seed {seed}: the change reached the app");
            w.unwatch(&a.to_string_lossy());
        }
        assert!(until_for(2, || w.native_paths.held().is_empty()), "each unwatch ended its native watch");
    }

    /// An unwatch during the start leaves no watch behind. An unwatch and a new watch during
    /// the start leave exactly one native watch, the new one.
    #[test]
    fn an_unwatch_during_the_start_leaves_no_watch() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.md");
        fs::write(&a, "1").unwrap();
        let (mut w, rx) = watcher();
        w.start_delay = Duration::from_millis(300);
        w.watch(&a.to_string_lossy());
        w.unwatch(&a.to_string_lossy());
        thread::sleep(Duration::from_millis(800));
        assert!(w.state.locked().folders.is_empty() && w.state.locked().polled.is_empty());
        assert!(w.native_paths.held().is_empty(), "the start made no native watch for an ended watch");
        w.watch(&a.to_string_lossy());
        w.unwatch(&a.to_string_lossy());
        w.watch(&a.to_string_lossy());
        assert_eq!(started_kind(&w, &a), WatchKind::Native);
        assert_eq!(w.native_paths.held().len(), 1, "one native watch, for the watch that is left");
        drain(&rx);
        fs::write(&a, "2").unwrap();
        assert!(next(&rx, 2000).is_some(), "it reports a change");
    }

    /// A folder that goes away during its start stays polled, and the start thread goes on
    /// with the next folder.
    #[test]
    fn a_folder_that_goes_away_during_its_start_stays_polled() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("gone");
        fs::create_dir(&gone).unwrap();
        let a = gone.join("a.md");
        fs::write(&a, "1").unwrap();
        let (mut w, _rx) = watcher();
        w.start_delay = Duration::from_millis(300);
        w.watch(&a.to_string_lossy());
        fs::remove_dir_all(&gone).unwrap();
        assert_eq!(started_kind(&w, &a), WatchKind::Poll);
        assert!(w.native_paths.held().is_empty());
        w.start_delay = Duration::ZERO;
        let b = dir.path().join("b.md");
        fs::write(&b, "1").unwrap();
        w.watch(&b.to_string_lossy());
        assert_eq!(started_kind(&w, &b), WatchKind::Native, "the start thread goes on");
    }

    /// A slow start holds up no poll: the folders whose start waits are polled, and a change
    /// there reaches the app before their native watch is up.
    #[test]
    fn a_slow_start_holds_up_no_poll() {
        let dir = tempfile::tempdir().unwrap();
        let (one, two) = (dir.path().join("one"), dir.path().join("two"));
        fs::create_dir(&one).unwrap();
        fs::create_dir(&two).unwrap();
        let (a, b) = (one.join("a.md"), two.join("b.md"));
        fs::write(&a, "1").unwrap();
        fs::write(&b, "1").unwrap();
        let (mut w, rx) = reading_watcher();
        w.start_delay = Duration::from_secs(4);
        w.watch(&a.to_string_lossy());
        w.watch(&b.to_string_lossy());
        let b_key = path_key(&b.to_string_lossy());
        assert!(until_for(2, || w.state.locked().polled.get(&b_key).is_some_and(|p| p.stamp.is_some())), "the poll looked at b");
        fs::write(&b, "2 and more").unwrap();
        assert!(read_after(&rx, &b, "2 and more", POLL_INTERVAL + Duration::from_secs(1)), "the poll reports the change");
        assert_eq!(folder_of(&w, &b), Some((WatchKind::Poll, false)), "while both starts still wait");
    }

    /// The same through the watcher: a folder that is polled reports a change of the same
    /// size at the same time, one check after the file was opened.
    #[test]
    fn a_polled_folder_reports_a_change_that_keeps_size_and_time() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.md");
        let t = SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        write_at(&a, "aaaa", t);
        let (mut w, rx) = watcher();
        w.poll_only = true;
        assert_eq!(w.watch(&a.to_string_lossy()), Some(WatchKind::Poll));
        thread::sleep(POLL_INTERVAL + Duration::from_millis(500));
        drain(&rx);
        write_at(&a, "bbbb", t);
        let got = next(&rx, 5000).expect("a change of the same size at the same time gives an event");
        assert!(crate::paths::same_path(&got, &a.to_string_lossy()));
        w.unwatch(&a.to_string_lossy());
        assert!(w.state.locked().polled.is_empty(), "unwatch ends the poll of the file");
    }

    /// A folder whose path is longer than 260 characters gets a native watch (through the
    /// `\\?\` form), and its events name the path that the caller watched.
    #[cfg(windows)]
    #[test]
    fn a_long_folder_is_watched_natively() {
        let dir = tempfile::tempdir().unwrap();
        let mut folder = dir.path().to_path_buf();
        while folder.to_string_lossy().len() < 280 {
            folder = folder.join("a-long-folder-name-for-the-test");
        }
        let long = |p: &Path| PathBuf::from(format!(r"\\?\{}", p.display()));
        fs::create_dir_all(long(&folder)).unwrap();
        let a = folder.join("long.md");
        fs::write(long(&a), "1").unwrap();
        let (mut w, rx) = watcher();
        w.watch(&a.to_string_lossy());
        assert_eq!(started_kind(&w, &a), WatchKind::Native);
        drain(&rx);
        fs::write(long(&a), "2").unwrap();
        let got = next(&rx, 2000).expect("a change in a long folder gives an event");
        assert!(crate::paths::same_path(&got, &a.to_string_lossy()), "{got}");
        w.unwatch(&a.to_string_lossy());
        assert!(w.state.locked().real_keys.is_empty() && w.state.locked().folders.is_empty(), "unwatch forgets the long form");
        fs::remove_dir_all(long(dir.path())).unwrap();
    }

    /// A file watched through a symlinked folder: the system can report the
    /// event under the real path (macOS FSEvents), and the watcher still
    /// gives the path that the caller watched.
    #[cfg(unix)]
    #[test]
    fn events_through_a_symlinked_folder() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real");
        fs::create_dir(&real).unwrap();
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let a = link.join("a.md");
        fs::write(&a, "1").unwrap();
        let (mut w, rx) = watcher();
        w.watch(&a.to_string_lossy()).unwrap();
        let kind = started_kind(&w, &a);
        drain(&rx);
        fs::write(real.join("a.md"), "2").unwrap();
        let got = next(&rx, if kind == WatchKind::Poll { 5000 } else { 2000 }).expect("a change through the real path gives an event");
        assert_eq!(got, a.to_string_lossy(), "the event names the watched path");
        w.unwatch(&a.to_string_lossy());
        assert!(w.state.locked().real_keys.is_empty(), "unwatch forgets the real path");
    }
}
