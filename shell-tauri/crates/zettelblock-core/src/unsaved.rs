//! The text of untitled tabs, in the app's own state folder (ARCHITECTURE.md 3.2).
//!
//! The text is kept in the application state, not on disk, so that it survives
//! restarts and shutdown. Each untitled tab with text has one file `<key>.json` in the folder `unsaved`
//! beside settings.json, for this instance. It is not a user file: Save moves the
//! text to a real file and deletes the copy.
//!
//! A write goes to a temporary file, is flushed to the disk, and renames over the
//! old copy, so a crash leaves the old text or the new text, not a part. This module
//! never logs the text. On Unix the folder is 0700 and the files are 0600. On Windows
//! they have the rights of the user's profile, like settings.json.

use std::collections::HashMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::paths::{file_name, path_key};

/// How settings.json names an untitled tab, in `tabs`, `activeTab`, the panes, and
/// the view states. An absolute path never starts like this, and an older
/// version drops it as a file that does not exist.
pub const REF_PREFIX: &str = "unsaved:";

pub fn tab_ref(key: &str) -> String {
    format!("{REF_PREFIX}{key}")
}

pub fn key_of(reference: &str) -> Option<&str> {
    reference.strip_prefix(REF_PREFIX)
}

/// The file form of one untitled tab.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct UnsavedDoc {
    #[serde(skip)]
    pub key: String,
    /// The name of the tab, for example "Untitled 2".
    pub name: String,
    pub mode: String,
    pub text: String,
    /// A recovery copy: the path of the file that the text could not reach.
    #[serde(rename = "recoveredFrom", default, skip_serializing_if = "Option::is_none")]
    pub recovered_from: Option<String>,
    /// A recovery copy: the disk text that the edits started from, so a merge can bring
    /// them into the file as it is now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// A recovery copy: why the text did not reach its file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cause: Option<RecoveryCause>,
}

/// Why a quit kept the text of a file tab as a recovery copy.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RecoveryCause {
    /// Another program changed the file, and the tab had not shown that change.
    ChangedOnDisk,
    /// The write failed (a read-only file, a full disk).
    WriteFailed,
    /// The file was gone.
    FileDeleted,
}

impl UnsavedDoc {
    /// A recovery copy that a quit kept for a file. The tab of the file offers it on its
    /// recovery bar. A copy without a cause is the stored copy of an untitled tab, also when
    /// it came from a recovery copy, and no offer.
    pub fn is_offer(&self) -> bool {
        self.recovered_from.is_some() && self.cause.is_some()
    }

    /// The copy as the stored copy of its own untitled tab, named `name`. It keeps the file's
    /// path, so Save As offers the file's folder, and it is no offer any more.
    pub fn into_separate(self, name: String) -> UnsavedDoc {
        UnsavedDoc { name, base: None, cause: None, ..self }
    }
}

/// The name of the separate tab of a recovery copy: "recovered_" and the name of the file,
/// with its extension. A name that is taken gets the lowest free number before the
/// extension, as untitled tabs do ("Untitled 2"): recovered_notes.md, recovered_notes 2.md.
pub fn recovered_name(file: &str, taken: impl Fn(&str) -> bool) -> String {
    let name = file_name(file);
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    };
    (1..)
        .map(|n| if n == 1 { format!("recovered_{stem}{ext}") } else { format!("recovered_{stem} {n}{ext}") })
        .find(|candidate| !taken(candidate))
        .expect("a free number exists")
}

/// What a start does with the stored copies.
#[derive(Debug, Default, PartialEq)]
pub struct StartPlan {
    /// The newest offer for each file that exists: the tab of the file offers it.
    pub offers: Vec<UnsavedDoc>,
    /// The copies that come back as untitled tabs, oldest first. True marks an offer that
    /// became a separate tab, whose stored copy must be written again so that it stays one.
    pub tabs: Vec<(UnsavedDoc, bool)>,
}

/// Plans a start with the copies of `load_all`. `file_exists` asks the disk, so the caller
/// runs this without the app's state. For each file that exists, its newest offer stays an
/// offer. An older offer of the same file, and every offer of a file that is gone, becomes a
/// separate tab named by `recovered_name`, so no text is left without a place.
pub fn plan_start(mut docs: Vec<UnsavedDoc>, file_exists: impl Fn(&str) -> bool) -> StartPlan {
    docs.sort_by(|a, b| a.key.cmp(&b.key));
    let mut taken: Vec<String> = docs.iter().filter(|d| !d.is_offer()).map(|d| d.name.clone()).collect();
    // The keys sort by age, so the last offer of a file is its newest.
    let mut newest: HashMap<String, String> = HashMap::new();
    for doc in docs.iter().filter(|d| d.is_offer()) {
        let file = doc.recovered_from.as_deref().unwrap_or_default();
        if file_exists(file) {
            newest.insert(path_key(file), doc.key.clone());
        }
    }
    let mut plan = StartPlan::default();
    for doc in docs {
        if !doc.is_offer() {
            plan.tabs.push((doc, false));
            continue;
        }
        let file = doc.recovered_from.clone().unwrap_or_default();
        if newest.get(&path_key(&file)) == Some(&doc.key) {
            plan.offers.push(doc);
            continue;
        }
        let name = recovered_name(&file, |n| taken.iter().any(|t| t == n));
        taken.push(name.clone());
        plan.tabs.push((doc.into_separate(name), true));
    }
    plan
}

fn is_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 64 && key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

static NEXT_KEY: AtomicU64 = AtomicU64::new(0);

/// A key for a new copy: unique over restarts, and sorted by age.
pub fn new_key() -> String {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    format!("{nanos:032x}{:04x}", NEXT_KEY.fetch_add(1, Ordering::Relaxed) & 0xffff)
}

#[derive(Clone, Debug)]
pub struct UnsavedStore {
    dir: PathBuf,
}

impl UnsavedStore {
    /// The store beside settings.json, so it follows the instance.
    pub fn beside(settings_file: &Path) -> Self {
        Self { dir: settings_file.with_file_name("unsaved") }
    }

    fn file(&self, key: &str) -> PathBuf {
        self.dir.join(format!("{key}.json"))
    }

    fn make_folder(&self) -> io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
            if let Some(parent) = self.dir.parent() {
                fs::create_dir_all(parent)?;
            }
            match fs::DirBuilder::new().mode(0o700).create(&self.dir) {
                Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
                _ => {}
            }
            fs::set_permissions(&self.dir, fs::Permissions::from_mode(0o700))
        }
        #[cfg(not(unix))]
        fs::create_dir_all(&self.dir)
    }

    /// Writes one copy atomically. The error text holds no document text.
    pub fn write(&self, doc: &UnsavedDoc) -> io::Result<()> {
        if !is_key(&doc.key) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "bad key"));
        }
        self.make_folder()?;
        let target = self.file(&doc.key);
        let temp = target.with_extension("tmp");
        let body = serde_json::to_vec(doc).map_err(io::Error::other)?;
        let mut options = fs::OpenOptions::new();
        options.create(true).truncate(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        file.write_all(&body)?;
        // The rename must not reach the disk before the text does.
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, &target)?;
        #[cfg(unix)]
        fs::File::open(&self.dir)?.sync_all()?;
        Ok(())
    }

    /// Deletes one copy. A copy that is gone is fine.
    pub fn delete(&self, key: &str) -> io::Result<()> {
        if !is_key(key) {
            return Ok(());
        }
        match fs::remove_file(self.file(key)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    /// All copies, oldest first. A temporary file is a write that did not finish, and
    /// goes. A copy that cannot be read stays on disk and is skipped, so the text is
    /// never deleted by mistake. The second list names those files.
    pub fn load_all(&self) -> (Vec<UnsavedDoc>, Vec<String>) {
        let (mut docs, mut bad) = (Vec::new(), Vec::new());
        let Ok(entries) = fs::read_dir(&self.dir) else { return (docs, bad) };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            match path.extension().and_then(|e| e.to_str()) {
                Some("tmp") => {
                    let _ = fs::remove_file(&path);
                }
                Some("json") => {
                    let key = path.file_stem().and_then(|s| s.to_str()).unwrap_or_default().to_owned();
                    let parsed = fs::read(&path).ok().and_then(|b| serde_json::from_slice::<UnsavedDoc>(&b).ok());
                    match parsed.filter(|_| is_key(&key)) {
                        Some(mut doc) => {
                            doc.key = key;
                            docs.push(doc);
                        }
                        None => bad.push(name),
                    }
                }
                _ => {}
            }
        }
        docs.sort_by(|a, b| a.key.cmp(&b.key));
        (docs, bad)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, UnsavedStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = UnsavedStore::beside(&dir.path().join("settings.json"));
        (dir, store)
    }

    fn doc(key: &str, text: &str) -> UnsavedDoc {
        UnsavedDoc { key: key.into(), name: "Untitled 2".into(), mode: "markdown".into(), text: text.into(), recovered_from: None, base: None, cause: None }
    }

    fn offer(key: &str, file: &str, text: &str) -> UnsavedDoc {
        UnsavedDoc { recovered_from: Some(file.into()), base: Some("base".into()), cause: Some(RecoveryCause::ChangedOnDisk), ..doc(key, text) }
    }

    /// An offer is a copy with a file and a cause. The stored copy of an untitled tab is
    /// none, and neither is a copy that became a separate tab.
    #[test]
    fn an_offer_has_a_file_and_a_cause() {
        assert!(offer("a1", "/n/a.md", "x").is_offer());
        assert!(!doc("a1", "x").is_offer());
        let separate = offer("a1", "/n/a.md", "x").into_separate("recovered_a.md".into());
        assert!(!separate.is_offer());
        assert_eq!((separate.recovered_from.as_deref(), separate.base, separate.text.as_str()), (Some("/n/a.md"), None, "x"));
    }

    #[test]
    fn a_separate_tab_is_named_recovered_and_the_file_name() {
        let none = |_: &str| false;
        assert_eq!(recovered_name("/n/notes.md", none), "recovered_notes.md");
        if cfg!(windows) {
            assert_eq!(recovered_name("C:\\n\\data.csv", none), "recovered_data.csv");
        }
        assert_eq!(recovered_name("/n/README", none), "recovered_README");
        assert_eq!(recovered_name("/n/.env", none), "recovered_.env");
        let taken = ["recovered_notes.md", "recovered_notes 2.md"];
        assert_eq!(recovered_name("/n/notes.md", |n| taken.contains(&n)), "recovered_notes 3.md");
    }

    /// The start: the newest offer of a file that exists stays an offer. An older offer of the
    /// same file, and an offer of a file that is gone, become separate tabs with free names,
    /// to be written again. A copy without a cause comes back as it is: an untitled tab, also
    /// after a crash between the rewrite of a copy that moved to its own tab and that tab.
    #[test]
    fn a_start_offers_the_newest_copy_and_gives_the_others_their_own_tab() {
        let docs = vec![
            offer("k3", "/n/a.md", "newest of a"),
            UnsavedDoc { name: "recovered_a.md".into(), ..doc("k0", "a tab from an earlier start") },
            offer("k1", "/n/a.md", "older of a"),
            offer("k2", "/n/gone.md", "of a file that is gone"),
            UnsavedDoc { recovered_from: Some("/n/a.md".into()), name: "recovered_a 4.md".into(), ..doc("k4", "moved, then a crash") },
        ];
        let plan = plan_start(docs, |f| f == "/n/a.md");
        assert_eq!(plan.offers.iter().map(|d| d.key.as_str()).collect::<Vec<_>>(), ["k3"]);
        let tabs: Vec<(&str, &str, bool)> = plan.tabs.iter().map(|(d, w)| (d.key.as_str(), d.name.as_str(), *w)).collect();
        assert_eq!(tabs, [("k0", "recovered_a.md", false), ("k1", "recovered_a 2.md", true), ("k2", "recovered_gone.md", true), ("k4", "recovered_a 4.md", false)]);
        assert!(plan.tabs.iter().all(|(d, _)| !d.is_offer() && d.cause.is_none()));
        assert_eq!(plan.tabs[1].0.text, "older of a", "the text goes with it");
    }

    /// A recovery copy keeps its file, its base and its cause. A copy written without them
    /// (an untitled tab, or an older version) reads with none.
    #[test]
    fn a_recovery_copy_keeps_its_base_and_its_cause() {
        let (dir, s) = store();
        let copy = UnsavedDoc { recovered_from: Some("/notes/a.md".into()), base: Some("base\n".into()), cause: Some(RecoveryCause::ChangedOnDisk), ..doc("a1", "edits\n") };
        s.write(&copy).unwrap();
        let text = fs::read_to_string(dir.path().join("unsaved").join("a1.json")).unwrap();
        assert!(text.contains(r#""cause":"changedOnDisk""#), "{text}");
        assert_eq!(s.load_all().0, [copy]);
        fs::write(dir.path().join("unsaved").join("b2.json"), r#"{"name":"a","mode":"markdown","text":"t","recoveredFrom":"/notes/a.md"}"#).unwrap();
        let older = s.load_all().0.into_iter().find(|d| d.key == "b2").unwrap();
        assert_eq!((older.base, older.cause), (None, None));
    }

    #[test]
    fn a_copy_survives_and_a_later_write_replaces_it() {
        let (_d, s) = store();
        s.write(&doc("a1", "# Käse\n\"quoted\"\n")).unwrap();
        s.write(&doc("a1", "second")).unwrap();
        let (docs, bad) = s.load_all();
        assert_eq!(docs, [doc("a1", "second")]);
        assert!(bad.is_empty());
    }

    #[test]
    fn delete_removes_it_and_a_missing_copy_is_fine() {
        let (_d, s) = store();
        s.write(&doc("a1", "x")).unwrap();
        s.delete("a1").unwrap();
        s.delete("a1").unwrap();
        assert!(s.load_all().0.is_empty());
        assert!(s.load_all().1.is_empty());
    }

    #[test]
    fn oldest_first() {
        let (_d, s) = store();
        let (a, b) = (new_key(), new_key());
        assert!(is_key(&a) && a < b);
        s.write(&doc(&b, "b")).unwrap();
        s.write(&doc(&a, "a")).unwrap();
        assert_eq!(s.load_all().0.iter().map(|d| d.text.as_str()).collect::<Vec<_>>(), ["a", "b"]);
    }

    #[test]
    fn a_killed_write_leaves_the_old_text_and_a_bad_copy_is_never_deleted() {
        let (d, s) = store();
        s.write(&doc("a1", "old")).unwrap();
        let folder = d.path().join("unsaved");
        fs::write(folder.join("a1.tmp"), "{\"name\":\"Unti").unwrap();
        fs::write(folder.join("b1.json"), "not json").unwrap();
        let (docs, bad) = s.load_all();
        assert_eq!(docs, [doc("a1", "old")]);
        assert_eq!(bad, ["b1.json"]);
        assert!(!folder.join("a1.tmp").exists(), "the temporary file goes");
        assert!(folder.join("b1.json").exists(), "a copy that cannot be read stays");
    }

    #[test]
    fn a_key_cannot_leave_the_folder() {
        let (d, s) = store();
        assert!(s.write(&doc("../x", "t")).is_err());
        assert!(!d.path().join("x.json").exists());
        s.delete("../settings").unwrap();
        fs::write(d.path().join("unsaved.json"), "{}").unwrap();
        s.delete("../unsaved").unwrap();
        assert!(d.path().join("unsaved.json").exists());
    }

    #[test]
    fn a_reference_is_not_a_path() {
        assert_eq!(key_of(&tab_ref("a1")), Some("a1"));
        assert_eq!(key_of("/home/a/unsaved:a1.md"), None);
        assert_eq!(key_of(r"C:\unsaved:a1.md"), None);
    }

    #[cfg(unix)]
    #[test]
    fn only_the_user_can_read_it() {
        use std::os::unix::fs::PermissionsExt;
        let (d, s) = store();
        s.write(&doc("a1", "x")).unwrap();
        let folder = d.path().join("unsaved");
        assert_eq!(fs::metadata(&folder).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(folder.join("a1.json")).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
