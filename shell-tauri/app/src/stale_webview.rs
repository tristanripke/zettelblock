//! Ends web view processes of an earlier start that hang and keep this start's page from
//! loading (ARCHITECTURE.md 18.3.4).
//!
//! On Windows the processes of a web view keep its data folder while they run, and a new web
//! view of the same folder waits for them. After a normal quit they close by themselves within
//! seconds, and the new window waits that long. After a crash or a kill they can hang, and then
//! the new window stays empty. A hang check starts on its own thread just before the window is
//! built, because building the window already waits for the web view of its folder. When
//! the page is still not ready after a while, it compares two tables of the processes taken a few seconds
//! apart, and `zettelblock_core::stale_webview::hanging` names the web view processes of this
//! app's own folder that hang. Only then, and only when every one of them can be ended, it ends
//! them, browser processes first. A start whose page loads is never touched, so a normal start
//! does nothing here.
//!
//! After a start whose web view could not be created, `end_own` ends that start's own web view
//! processes of its folder in the same way, since they can wait for good (18.3.8).
//!
//! Before the installer of an update starts the new version, `wait_for_own` waits for this app's
//! own web view processes of its folder to end, after the web view was closed, so that the new
//! version finds the folder free (18.8). It only waits, and ends nothing.
//!
//! On macOS and Linux it does not look for such processes.
//!
//! Nothing here stops the start: an error is a warning in the log, and the start goes on.

use std::path::{Path, PathBuf};
use std::time::Duration;

/// The folder that the web view processes of `data_directory` name in `--user-data-dir`, and
/// which the hang check watches.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn watched_folder(data_directory: &Path) -> PathBuf {
    data_directory.join(zettelblock_core::stale_webview::USER_DATA_SUBFOLDER)
}

/// Starts the hang check of this start's page. `ready(timeout)` waits up to `timeout` for the page
/// and tells whether it is ready. Only when `only_running_copy`: this start owns the control
/// channel, so no other copy of the app runs.
pub fn watch(only_running_copy: bool, data_directory: PathBuf, ready: impl Fn(Duration) -> bool + Send + 'static) {
    #[cfg(windows)]
    if only_running_copy {
        let folder = watched_folder(&data_directory);
        zettelblock_core::sync::spawn("zettelblock-stale-webview", move || win::watch(&folder, ready));
    }
    #[cfg(not(windows))]
    let _ = (only_running_copy, data_directory, ready);
}

/// After a start whose web view could not be created: ends this start's own web view processes of
/// `data_directory`, which can wait for good and hold the folder. It never ends a web view of an
/// earlier start. A failure is a warning in the log.
pub fn end_own(data_directory: &Path) {
    #[cfg(windows)]
    win::end_own(&watched_folder(data_directory));
    #[cfg(not(windows))]
    let _ = data_directory;
}

/// Waits up to `bound` for this app's own web view processes of `data_directory` to end, and gives
/// how many there were and whether all of them ended. It ends nothing. None when the processes
/// cannot be listed, which is a warning in the log.
#[cfg(windows)]
pub fn wait_for_own(data_directory: &Path, bound: Duration) -> Option<(usize, bool)> {
    win::wait_for_own(&watched_folder(data_directory), bound)
}

#[cfg(windows)]
mod win {
    use std::path::Path;
    use std::time::{Duration, Instant};

    use windows::Wdk::System::Threading::{NtQueryInformationProcess, PROCESSINFOCLASS, ProcessCommandLineInformation};
    use windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, STATUS_INFO_LENGTH_MISMATCH, UNICODE_STRING, WAIT_TIMEOUT};
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
    use windows::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_ACCESS_RIGHTS, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, TerminateProcess,
        WaitForMultipleObjects, WaitForSingleObject,
    };
    use zettelblock_core::stale_webview::{Leftover, Process, WEBVIEW_PROGRAM, hanging, leftovers, open_all, own_web_view};

    /// How long the page may take before the hang check looks. A start that waits for a web view
    /// that closes after a normal quit has its page well before this.
    const FIRST_LOOK: Duration = Duration::from_secs(15);
    /// The time between the two tables. A web view that closes ends processes or uses processor
    /// time within it.
    const BETWEEN: Duration = Duration::from_secs(3);
    /// How long the hang check keeps looking while the leftovers still close by themselves.
    const GIVE_UP: Duration = Duration::from_secs(60);
    /// How long it waits for the processes it ended.
    const WAIT_MS: u32 = 3000;

    pub fn watch(folder: &Path, ready: impl Fn(Duration) -> bool) {
        let started = Instant::now();
        if ready(FIRST_LOOK) {
            return;
        }
        let own = std::process::id();
        let mut before = match table() {
            Ok(table) => table,
            Err(e) => return log::warn!("Web view: cannot list the processes: {e}"),
        };
        if leftovers(true, own, &before, folder).is_empty() {
            // Something else holds the page up. That is not for this check.
            return;
        }
        while started.elapsed() < GIVE_UP {
            if ready(BETWEEN) {
                return;
            }
            let after = match table() {
                Ok(table) => table,
                Err(e) => return log::warn!("Web view: cannot list the processes: {e}"),
            };
            let hung = hanging(true, own, &before, &after, folder);
            if !hung.is_empty() {
                match end(&hung) {
                    Err(leftover) => {
                        log::warn!("Web view: an earlier start's process {} ({}) hangs, but cannot be ended, so none is ended", leftover.pid, leftover.kind);
                    }
                    Ok((ended, all_ended)) => {
                        if !ended.is_empty() {
                            log::info!("Web view: ended the hanging processes of an earlier start: {}", ended.join(", "));
                        }
                        if !all_ended {
                            log::warn!("Web view: the processes of an earlier start did not end within {} s", WAIT_MS / 1000);
                        }
                    }
                }
                return;
            }
            if leftovers(true, own, &after, folder).is_empty() {
                return;
            }
            before = after;
        }
    }

    /// This start's own web view processes of `folder`, after its web view could not be created.
    pub fn end_own(folder: &Path) {
        let table = match table() {
            Ok(table) => table,
            Err(e) => return log::warn!("Web view: cannot list the processes: {e}"),
        };
        let own = own_web_view(std::process::id(), &table, folder);
        if own.is_empty() {
            return;
        }
        match end(&own) {
            Err(leftover) => log::warn!("Web view: this start's process {} ({}) cannot be ended, so none is ended", leftover.pid, leftover.kind),
            Ok((ended, all_ended)) => {
                if !ended.is_empty() {
                    log::info!("Web view: ended this start's own processes: {}", ended.join(", "));
                }
                if !all_ended {
                    log::warn!("Web view: this start's processes did not end within {} s", WAIT_MS / 1000);
                }
            }
        }
    }

    pub fn wait_for_own(folder: &Path, bound: Duration) -> Option<(usize, bool)> {
        let table = match table() {
            Ok(table) => table,
            Err(e) => {
                log::warn!("Web view: cannot list the processes: {e}");
                return None;
            }
        };
        let own = own_web_view(std::process::id(), &table, folder);
        Some((own.len(), wait_for(&own, bound)))
    }

    /// Waits up to `bound` for the processes to end, and tells whether all of them did. The handles
    /// can only wait and read the start time: a process is never ended here. A process that has
    /// ended already, or whose id now names another process, has nothing to wait for.
    fn wait_for(list: &[Leftover], bound: Duration) -> bool {
        let opened: Vec<Opened> = list
            .iter()
            .filter_map(|leftover| {
                Opened::new(leftover.pid, PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION).filter(|p| p.times().map(|t| t.0) == Some(leftover.start))
            })
            .collect();
        if opened.is_empty() {
            return true;
        }
        let raw: Vec<HANDLE> = opened.iter().map(|p| p.0).collect();
        let ms = u32::try_from(bound.as_millis()).unwrap_or(u32::MAX - 1);
        // SAFETY: valid process handles with SYNCHRONIZE, a few, far below the limit of 64.
        (unsafe { WaitForMultipleObjects(&raw, true, ms) }) != WAIT_TIMEOUT
    }

    /// Ends all of the processes, or none: when one of them cannot be opened for its end, is no
    /// longer the same process, or is already ending, it ends none and gives that process back.
    /// Otherwise it gives the ended processes, and whether all of them ended within `WAIT_MS`.
    fn end(list: &[Leftover]) -> Result<(Vec<String>, bool), &Leftover> {
        let opened = open_all(list, |leftover| {
            Opened::new(leftover.pid, PROCESS_TERMINATE | PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION)
                .filter(|p| p.times().map(|t| t.0) == Some(leftover.start) && !p.ending())
        })?;
        let mut ended = Vec::new();
        for (leftover, process) in list.iter().zip(&opened) {
            // SAFETY: a valid process handle. A zero timeout only asks whether it has ended.
            if unsafe { WaitForSingleObject(process.0, 0) } != WAIT_TIMEOUT {
                continue;
            }
            // SAFETY: a valid process handle with PROCESS_TERMINATE.
            match unsafe { TerminateProcess(process.0, 1) } {
                Ok(()) => ended.push(format!("{} {}", leftover.pid, leftover.kind)),
                Err(e) => log::warn!("Web view: cannot end process {} ({}): {e}", leftover.pid, leftover.kind),
            }
        }
        let raw: Vec<HANDLE> = opened.iter().map(|p| p.0).collect();
        // SAFETY: valid process handles with SYNCHRONIZE, a few, far below the limit of 64.
        let all_ended = unsafe { WaitForMultipleObjects(&raw, true, WAIT_MS) } != WAIT_TIMEOUT;
        Ok((ended, all_ended))
    }

    /// The running processes. The command line, the start time and the processor time are read
    /// only for WebView2 processes, and the start time also for their parents, which is all
    /// `hanging` needs. A process that cannot be opened (another user's) keeps no command line
    /// and the start time 0, the oldest, so it counts as running and its children stay.
    fn table() -> windows::core::Result<Vec<Process>> {
        let mut table = Vec::new();
        // SAFETY: a snapshot of the processes, closed by Opened.
        let snapshot = Opened(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)? });
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        // SAFETY: a valid snapshot and an entry with its size set.
        let mut next = unsafe { Process32FirstW(snapshot.0, &mut entry) };
        while next.is_ok() {
            let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            let program = String::from_utf16_lossy(&entry.szExeFile[..len]);
            table.push(Process { pid: entry.th32ProcessID, parent: entry.th32ParentProcessID, start: 0, cpu: None, program, command_line: None });
            // SAFETY: as above.
            next = unsafe { Process32NextW(snapshot.0, &mut entry) };
        }
        let webview: Vec<u32> = table.iter().filter(|p| p.program.eq_ignore_ascii_case(WEBVIEW_PROGRAM)).map(|p| p.pid).collect();
        let parents: Vec<u32> = table.iter().filter(|p| webview.contains(&p.pid)).map(|p| p.parent).collect();
        for process in table.iter_mut() {
            let is_webview = webview.contains(&process.pid);
            if !is_webview && !parents.contains(&process.pid) {
                continue;
            }
            let Some(opened) = Opened::new(process.pid, PROCESS_QUERY_LIMITED_INFORMATION) else { continue };
            let Some((start, cpu)) = opened.times() else { continue };
            process.start = start;
            process.cpu = Some(cpu);
            // A web view process is judged only when its times are known.
            if is_webview {
                process.command_line = opened.command_line();
            }
        }
        Ok(table)
    }

    /// The extended form of PROCESS_BASIC_INFORMATION, which tells whether a process is ending.
    #[repr(C)]
    struct ExtendedBasicInformation {
        size: usize,
        basic: [usize; 6],
        flags: u32,
    }

    /// A handle that closes itself.
    struct Opened(HANDLE);

    impl Opened {
        fn new(pid: u32, access: PROCESS_ACCESS_RIGHTS) -> Option<Self> {
            // SAFETY: opens a process by id. Another user's process fails, which is fine.
            unsafe { OpenProcess(access, false, pid) }.ok().map(Opened)
        }

        /// The creation time, which no other process with the same id has, and the processor
        /// time used so far, kernel and user.
        fn times(&self) -> Option<(u64, u64)> {
            let (mut created, mut exited, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
            // SAFETY: a valid process handle with PROCESS_QUERY_LIMITED_INFORMATION.
            unsafe { GetProcessTimes(self.0, &mut created, &mut exited, &mut kernel, &mut user) }.ok()?;
            let value = |t: FILETIME| (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
            Some((value(created), value(kernel) + value(user)))
        }

        /// True when the process is already ending, or when that cannot be read.
        fn ending(&self) -> bool {
            const PROCESS_BASIC_INFORMATION: PROCESSINFOCLASS = PROCESSINFOCLASS(0);
            const IS_PROCESS_DELETING: u32 = 0x4;
            let mut info = ExtendedBasicInformation { size: std::mem::size_of::<ExtendedBasicInformation>(), basic: [0; 6], flags: 0 };
            let mut needed = 0u32;
            // SAFETY: a valid handle, and a buffer of the size given, whose own size field is set.
            let status = unsafe {
                NtQueryInformationProcess(self.0, PROCESS_BASIC_INFORMATION, std::ptr::from_mut(&mut info).cast(), std::mem::size_of::<ExtendedBasicInformation>() as u32, &mut needed)
            };
            status.is_err() || info.flags & IS_PROCESS_DELETING != 0
        }

        /// The command line, which PROCESS_QUERY_LIMITED_INFORMATION is enough to read.
        fn command_line(&self) -> Option<String> {
            let mut size = 2048u32;
            for _ in 0..3 {
                // u64 words, so the UNICODE_STRING at the start is aligned.
                let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
                let mut needed = 0u32;
                // SAFETY: a valid handle, and a buffer of the size given.
                let status = unsafe { NtQueryInformationProcess(self.0, ProcessCommandLineInformation, buffer.as_mut_ptr().cast(), size, &mut needed) };
                if status == STATUS_INFO_LENGTH_MISMATCH && needed > size {
                    size = needed;
                    continue;
                }
                if status.is_err() {
                    return None;
                }
                // SAFETY: on success the buffer starts with a UNICODE_STRING whose text lies in
                // the same buffer.
                let text = unsafe {
                    let string = &*buffer.as_ptr().cast::<UNICODE_STRING>();
                    std::slice::from_raw_parts(string.Buffer.0, usize::from(string.Length) / 2)
                };
                return Some(String::from_utf16_lossy(text));
            }
            None
        }
    }

    impl Drop for Opened {
        fn drop(&mut self) {
            // SAFETY: a handle this value owns.
            let _ = unsafe { CloseHandle(self.0) };
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::process::{Child, Command, Stdio};

        /// A real process that runs for about `seconds` and needs no window or console.
        fn runs_for(seconds: u32) -> (Child, Leftover) {
            let child = Command::new("ping").args(["-n", &(seconds + 1).to_string(), "127.0.0.1"]).stdout(Stdio::null()).spawn().unwrap();
            let start = Opened::new(child.id(), PROCESS_QUERY_LIMITED_INFORMATION).and_then(|p| p.times()).unwrap().0;
            let leftover = Leftover { pid: child.id(), start, kind: "browser".into() };
            (child, leftover)
        }

        #[test]
        fn the_wait_lasts_while_the_processes_run_and_ends_when_they_end() {
            let (mut child, leftover) = runs_for(1);
            let started = Instant::now();
            assert!(wait_for(&[leftover], Duration::from_secs(30)), "all ended");
            let waited = started.elapsed();
            assert!(waited >= Duration::from_millis(500) && waited < Duration::from_secs(20), "it waited for the process: {waited:?}");
            assert!(child.try_wait().unwrap().is_some(), "the process has ended");
        }

        #[test]
        fn the_wait_ends_at_the_bound_and_ends_no_process() {
            let bound = Duration::from_millis(400);
            let (mut child, leftover) = runs_for(60);
            let started = Instant::now();
            let ended = wait_for(&[leftover], bound);
            let waited = started.elapsed();
            let still_runs = child.try_wait().unwrap().is_none();
            let _ = child.kill();
            let _ = child.wait();
            assert!(!ended, "not all ended at the bound");
            // A Windows wait counts its time-out in ticks of the system clock, so it can end up to one
            // tick before the bound. The coarsest tick is 15.625 ms. The upper limit is far below the
            // process's 60 s, so the wait stopped at the bound and not when the process ended.
            let tick = Duration::from_millis(16);
            assert!(waited >= bound - tick && waited < Duration::from_secs(5), "it stopped at the bound: {waited:?}");
            assert!(still_runs, "the wait ended nothing");
        }

        #[test]
        fn an_id_that_names_another_process_now_or_none_is_not_waited_for() {
            let (mut child, leftover) = runs_for(60);
            let other = Leftover { start: leftover.start + 1, ..leftover };
            let started = Instant::now();
            let ended = wait_for(&[other], Duration::from_secs(10));
            let still_runs = child.try_wait().unwrap().is_none();
            let _ = child.kill();
            let _ = child.wait();
            assert!(ended && started.elapsed() < Duration::from_secs(2), "nothing to wait for");
            assert!(still_runs, "the other process is not touched");
            assert!(wait_for(&[], Duration::from_secs(10)), "no processes, nothing to wait for");
        }
    }
}
