//! The tabs: the ordered list of tabs and the active tab. It does
//! not touch the disk or the editor.

use serde_json::{Map, Value};

use crate::document_file::FileFormat;
use crate::error::{ErrorKind, ShellError};
use crate::file_types::{self, MARKDOWN, TABLE_SIZE_LIMIT};
use crate::paths::{file_name, is_separator, path_key};

/// The state of one tab.
#[derive(Clone, Debug)]
pub struct DocumentTab {
    /// The id that the editor and the control channel use for this tab.
    pub doc_id: String,
    /// The absolute file path, or None for an untitled tab.
    pub path: Option<String>,
    /// The name while the tab has no path, for example "Untitled 2".
    pub untitled_name: String,
    /// The stored copy of an untitled tab with text (`unsaved`), or None.
    pub unsaved_key: Option<String>,
    /// An untitled tab held text at some time. An agent may not close it then, even when it
    /// is empty now, so set-text "" cannot be a way to discard the user's text.
    pub had_text: bool,
    /// An untitled tab made from a recovery copy: the file its text could not reach.
    pub recovered_from: Option<String>,
    /// The save protocol with the page (6.2): the number of `external` messages
    /// sent for this tab, the last `changed` seq written, and the seq of `pending_text`.
    pub disk_version: u64,
    pub written_seq: Option<u64>,
    pub pending_seq: Option<u64>,
    /// "markdown", "plain", or "table" (17).
    pub mode: String,
    /// A CSV or TSV file too large for the table view shows as plain (17.4).
    pub too_large: bool,
    /// The length of the last known text in UTF-16 code units.
    pub text_len: usize,
    pub is_dirty: bool,
    pub deleted_on_disk: bool,
    /// The error of the last failed write, with its kind, or None after a good write.
    pub save_error: Option<ShellError>,
    /// The last scroll position and selection from the editor (15). Opaque.
    pub view_state: Option<Map<String, Value>>,

    // Disk state. `disk_sync` owns these fields. All text uses LF.
    /// The encoding and line ending of the file on disk.
    pub format: FileFormat,
    /// The text of the last write by the Shell. A disk event with this text is an echo.
    pub last_written: Option<String>,
    /// The last disk text sent to the editor (open or external).
    pub last_sent: Option<String>,
    /// True while the last known disk text is `last_sent` (an open or an outside change),
    /// false after the Shell's own write. `base` reads it.
    pub sent_last: bool,
    /// Text from the editor that the Shell did not write, because the file was deleted.
    pub pending_text: Option<String>,
    /// Goes up by one for each write. A disk read that spans a write is stale.
    pub write_count: u64,
    /// The text of a write that runs now without the app state (DiskSync::plan_*). A disk
    /// event with this text during the write is the Shell's own.
    pub writing: Option<String>,
    /// The byte length of the file after the Shell's last read or write of it. A file that
    /// is now too large and has another length grew through another program.
    pub known_len: Option<u64>,
}

impl DocumentTab {
    pub fn new(doc_id: String, path: Option<String>, untitled_name: String) -> Self {
        let mode = file_types::default_mode(path.as_deref()).to_owned();
        Self {
            doc_id,
            path,
            untitled_name,
            unsaved_key: None,
            had_text: false,
            recovered_from: None,
            disk_version: 0,
            written_seq: None,
            pending_seq: None,
            mode,
            too_large: false,
            text_len: 0,
            is_dirty: false,
            deleted_on_disk: false,
            save_error: None,
            view_state: None,
            format: FileFormat::NEW_FILE,
            last_written: None,
            last_sent: None,
            sent_last: true,
            pending_text: None,
            write_count: 0,
            writing: None,
            known_len: None,
        }
    }

    pub fn is_untitled(&self) -> bool {
        self.path.is_none()
    }

    /// The disk text that the editor's text started from: the newer of the Shell's last
    /// write and the last disk text that it showed. A recovery copy keeps it, so a later
    /// merge of the copy has its base.
    pub fn base(&self) -> Option<&str> {
        if self.sent_last { self.last_sent.as_deref() } else { self.last_written.as_deref().or(self.last_sent.as_deref()) }
    }

    /// An untitled tab with no text: it asks nothing and leaves nothing behind.
    pub fn is_empty_untitled(&self) -> bool {
        self.is_untitled() && !self.is_dirty && self.text_len == 0 && self.unsaved_key.is_none() && !self.had_text
    }

    /// How the session names this tab: its path, or its stored copy. None for an
    /// untitled tab with no text, which is not restored.
    pub fn session_ref(&self) -> Option<String> {
        self.path.clone().or_else(|| self.unsaved_key.as_deref().map(crate::unsaved::tab_ref))
    }

    pub fn title(&self) -> &str {
        self.path.as_deref().map_or(&self.untitled_name, file_name)
    }

    /// The error of an agent's close of this untitled tab while it has text, or had text
    /// (so emptying it first does not get around this). `text` is its text now, if known. An
    /// agent never discards that text, so the tab stays open. None when the close may go on.
    pub fn agent_close_refusal(&self, text: Option<&str>) -> Option<ShellError> {
        let has_text = text.is_some_and(|t| !t.is_empty()) || self.had_text;
        (self.is_untitled() && has_text).then(|| {
            ShellError::new(
                ErrorKind::UnsavedText,
                format!("{} has unsaved text and no file, so it stays open. Save it to a path first, or ask the user to close it.", self.title()),
            )
        })
    }

    /// The folder of the file, or None for an untitled tab.
    pub fn folder(&self) -> Option<&str> {
        let path = self.path.as_deref()?;
        let i = path.rfind(is_separator)?;
        Some(if i == 0 || (cfg!(windows) && i == 2 && path.as_bytes()[1] == b':') { &path[..=i] } else { &path[..i] })
    }

    pub fn is_over_table_limit(&self) -> bool {
        self.text_len > TABLE_SIZE_LIMIT
    }

    /// True when the "Table" choice is on: a CSV or TSV file that is not too large.
    pub fn can_show_table(&self) -> bool {
        file_types::can_show_table(self.path.as_deref()) && !self.is_over_table_limit()
    }

    /// The tab tooltip text.
    pub fn tooltip(&self) -> String {
        let mut text = format!("{}\n{}", self.path.as_deref().unwrap_or("Not saved yet"), file_types::view_label(&self.mode));
        if self.deleted_on_disk {
            text.push_str("\nDeleted on disk");
        } else if self.is_dirty {
            text.push_str("\nUnsaved changes");
        }
        if let Some(error) = &self.save_error {
            text.push_str("\nCould not save: ");
            text.push_str(&error.message);
        }
        text
    }
}

/// The ordered list of tabs and the active tab.
#[derive(Debug, Default)]
pub struct TabStrip {
    pub tabs: Vec<DocumentTab>,
    active: Option<String>,
    next_id: u64,
}

impl TabStrip {
    pub fn len(&self) -> usize {
        self.tabs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.tabs.is_empty()
    }

    /// A new tab (not yet in the list) with the next id "tN".
    pub fn create_tab(&mut self, path: Option<String>) -> DocumentTab {
        self.next_id += 1;
        let untitled = if path.is_none() { self.next_untitled_name() } else { String::new() };
        DocumentTab::new(format!("t{}", self.next_id), path, untitled)
    }

    pub fn active_id(&self) -> Option<&str> {
        self.active.as_deref()
    }

    pub fn active(&self) -> Option<&DocumentTab> {
        self.find_by_id(self.active.as_deref()?)
    }

    pub fn set_active(&mut self, doc_id: Option<&str>) {
        self.active = doc_id.filter(|id| self.find_by_id(id).is_some()).map(str::to_owned);
    }

    pub fn find_by_id(&self, doc_id: &str) -> Option<&DocumentTab> {
        self.tabs.iter().find(|t| t.doc_id == doc_id)
    }

    pub fn find_by_id_mut(&mut self, doc_id: &str) -> Option<&mut DocumentTab> {
        self.tabs.iter_mut().find(|t| t.doc_id == doc_id)
    }

    pub fn index_of(&self, doc_id: &str) -> Option<usize> {
        self.tabs.iter().position(|t| t.doc_id == doc_id)
    }

    /// The first tab with the path (path rules of this system).
    pub fn find_by_path(&self, path: &str) -> Option<&DocumentTab> {
        let key = path_key(path);
        self.tabs.iter().find(|t| t.path.as_deref().is_some_and(|p| path_key(p) == key))
    }

    /// The tab for a name of the session: a path, or a stored copy.
    pub fn find_by_session_ref(&self, reference: &str) -> Option<&DocumentTab> {
        match crate::unsaved::key_of(reference) {
            Some(key) => self.tabs.iter().find(|t| t.unsaved_key.as_deref() == Some(key)),
            None => self.find_by_path(reference),
        }
    }

    /// The ids of all tabs with the path.
    pub fn ids_with_path(&self, path: &str) -> Vec<String> {
        let key = path_key(path);
        self.tabs.iter().filter(|t| t.path.as_deref().is_some_and(|p| path_key(p) == key)).map(|t| t.doc_id.clone()).collect()
    }

    /// Adds a tab at the end, or after `after_id` when given.
    pub fn insert(&mut self, tab: DocumentTab, after_id: Option<&str>) {
        match after_id.and_then(|id| self.index_of(id)) {
            Some(i) => self.tabs.insert(i + 1, tab),
            None => self.tabs.push(tab),
        }
    }

    /// Removes a tab. When it was active, the neighbor to the right (else the
    /// left) becomes active. Returns the removed tab.
    pub fn remove(&mut self, doc_id: &str) -> Option<DocumentTab> {
        let i = self.index_of(doc_id)?;
        let tab = self.tabs.remove(i);
        if self.active.as_deref() == Some(doc_id) {
            let next = self.tabs.get(i).or_else(|| i.checked_sub(1).and_then(|j| self.tabs.get(j)));
            self.active = next.map(|t| t.doc_id.clone());
        }
        Some(tab)
    }

    pub fn move_tab(&mut self, from: usize, to: usize) {
        if from == to || from >= self.tabs.len() || to >= self.tabs.len() {
            return;
        }
        let tab = self.tabs.remove(from);
        self.tabs.insert(to, tab);
    }

    /// Puts the tabs into a new order of ids (19.4 `tabOrder`). Ids that are
    /// not in the list keep their place at the end, and unknown ids are ignored.
    pub fn reorder(&mut self, order: &[String]) {
        let mut next: Vec<DocumentTab> = Vec::with_capacity(self.tabs.len());
        for id in order {
            if let Some(i) = self.tabs.iter().position(|t| &t.doc_id == id) {
                next.push(self.tabs.remove(i));
            }
        }
        next.append(&mut self.tabs);
        self.tabs = next;
    }

    /// "Untitled", "Untitled 2", and so on, with the lowest free number, in the
    /// UI language ("Unbenannt" in German). The check compares with names of the
    /// same language, so it finds the free number of the names it makes.
    fn next_untitled_name(&self) -> String {
        let used: Vec<&str> = self.tabs.iter().filter(|t| t.is_untitled()).map(|t| t.untitled_name.as_str()).collect();
        (1..).map(crate::i18n::untitled_name).find(|name| !used.contains(&name.as_str())).expect("an unused number exists")
    }

    /// The default mode of a new untitled tab.
    pub fn untitled_mode() -> &'static str {
        MARKDOWN
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An agent's close of an untitled tab with text, or with text it had, is unsavedText with the
    /// tab's name. An empty untitled tab and a tab with a file may close.
    #[test]
    fn an_agent_never_closes_an_untitled_tab_with_text() {
        let mut tab = DocumentTab::new("t1".into(), None, "Untitled 2".into());
        let refusal = tab.agent_close_refusal(Some("unsaved")).expect("text");
        assert_eq!(refusal.code(), Some("unsavedText"));
        assert_eq!(refusal.message, "Untitled 2 has unsaved text and no file, so it stays open. Save it to a path first, or ask the user to close it.");
        assert_eq!(tab.agent_close_refusal(None), None, "no text, and none before");
        assert_eq!(tab.agent_close_refusal(Some("")), None, "an empty text");
        tab.had_text = true;
        assert!(tab.agent_close_refusal(None).is_some(), "text that was emptied before the close");
        let mut file = DocumentTab::new("t2".into(), Some("/n/a.md".into()), String::new());
        assert_eq!(file.agent_close_refusal(Some("unsaved")), None, "a tab with a file");
        // Save As gives an untitled tab a path and keeps had_text.
        file.had_text = true;
        assert_eq!(file.agent_close_refusal(Some("unsaved")), None, "a tab with a file that had text");
    }

    #[test]
    fn ids_names_and_active_tab() {
        let mut strip = TabStrip::default();
        let a = strip.create_tab(None);
        assert_eq!((a.doc_id.as_str(), a.title()), ("t1", "Untitled"));
        strip.insert(a, None);
        let b = strip.create_tab(None);
        assert_eq!(b.untitled_name, "Untitled 2");
        strip.insert(b, None);
        let path = if cfg!(windows) { r"C:\n\c.csv" } else { "/n/c.csv" };
        let c = strip.create_tab(Some(path.into()));
        assert_eq!((c.title(), c.mode.as_str()), ("c.csv", "table"));
        assert_eq!(c.folder(), Some(if cfg!(windows) { r"C:\n" } else { "/n" }));
        strip.insert(c, Some("t1"));
        assert_eq!(strip.tabs.iter().map(|t| t.doc_id.as_str()).collect::<Vec<_>>(), ["t1", "t3", "t2"]);
        strip.set_active(Some("t3"));
        strip.remove("t3");
        assert_eq!(strip.active_id(), Some("t2"), "the right neighbor becomes active");
        strip.remove("t2");
        assert_eq!(strip.active_id(), Some("t1"), "with no right neighbor, the left one becomes active");
        strip.reorder(&["t9".into(), "t1".into()]);
        assert_eq!(strip.len(), 1);
    }

    #[test]
    fn paths_follow_the_system_rules() {
        let mut strip = TabStrip::default();
        let p = if cfg!(windows) { r"C:\n\a.md" } else { "/n/a.md" };
        let tab = strip.create_tab(Some(p.into()));
        strip.insert(tab, None);
        assert!(strip.find_by_path(p).is_some());
        assert_eq!(strip.find_by_path(&p.to_uppercase()).is_some(), cfg!(any(windows, target_os = "macos")));
    }

    #[test]
    fn tooltip_and_table_limit() {
        let mut tab = DocumentTab::new("t1".into(), Some("/n/a.csv".into()), String::new());
        tab.text_len = TABLE_SIZE_LIMIT;
        assert!(tab.can_show_table());
        tab.text_len = TABLE_SIZE_LIMIT + 1;
        assert!(!tab.can_show_table());
        tab.deleted_on_disk = true;
        tab.save_error = Some("denied".into());
        assert_eq!(tab.tooltip(), "/n/a.csv\nTable view\nDeleted on disk\nCould not save: denied");
    }
}
