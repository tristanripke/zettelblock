//! Keeps the files on disk and the editor in step (ARCHITECTURE.md 3.2 to
//! 3.4 and 18.3.2). It
//! writes autosave text, reads disk changes, ignores echoes of its own
//! writes, and sets the "Deleted on disk" state.
//!
//! A disk change has two steps, so the app can read on a worker thread:
//! `begin_read` on the main state, the read, then `finish_read`. A newer
//! event for the same path makes an older read stale (the read
//! generation), and a write during the read makes it stale too (the write
//! counter).

use std::collections::HashMap;
use std::io;
use std::path::Path;

use crate::document_file::{self, FileContent, FileFormat};
use crate::error::{ErrorKind, ShellError, io_message};
use crate::file_types::utf16_len;
use crate::paths::path_key;
use crate::tabs::{DocumentTab, TabStrip};

/// Something the app must do after a disk change.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SyncEffect {
    /// Send the new disk text to the editor ("external", 6.2): `version` counts the
    /// externals of the tab, and `ack_seq` is the last seq that the Shell wrote.
    External { doc_id: String, text: String, version: u64, ack_seq: Option<u64> },
    /// A write failed. The app logs it and tells the page (`writeFailed`, with the seq of
    /// the editor's `changed` when it had one), and the tab shows the error.
    WriteFailed { doc_id: String, path: String, error: String, os_error: Option<i32>, seq: Option<u64> },
    /// The text of the editor's `changed` with this seq is on disk (`written`).
    Written { doc_id: String, seq: u64 },
    /// Another program made the open file too large or not text. The tab
    /// keeps its text and its save error says why. The app tells the user once, in the user's
    /// language from the error's catalog key.
    Refused { doc_id: String, error: ShellError },
    /// The deleted file came back with an old text that the Shell knows, and the tab holds
    /// newer text of the editor. The app writes it with `plan_pending` in this format, like
    /// every write of a tab, and then posts the effect of that write.
    WritePending { doc_id: String, format: FileFormat },
}

/// A disk read that started for a path.
#[derive(Clone, Debug)]
pub struct ReadTicket {
    pub path: String,
    generation: u64,
    write_counts: Vec<(String, u64)>,
}

#[derive(Debug, Default)]
pub struct DiskSync {
    read_generation: HashMap<String, u64>,
}

/// What a write checks on the disk before it writes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WriteKind {
    /// The editor's "changed": no write over a text that another program wrote, or over a
    /// file that another program made too large or not text.
    Changed,
    /// A save or a close: no write when the disk already holds the text. `written_last`
    /// says that the Shell wrote this text last, so only the file has to exist.
    Ensure { written_last: bool },
    /// Save As and a write again after a delete: the text goes to the path.
    Plain,
    /// The pending text of a tab whose file came back: the text goes to the path, and a
    /// good write acks the seq of the editor's `changed` that it holds.
    Restore,
}

/// A write of a tab's text in three steps, so its disk work runs without the state of the
/// app, which the window needs: `plan_*` with the state, `run` without it, and
/// `finish_write` with the state again. The plan holds what the disk step needs. The tab
/// keeps the text as `writing` meanwhile, so a disk event during the write counts the
/// Shell's own text as an echo, as a write under the state did.
#[derive(Debug)]
pub struct WritePlan {
    path: String,
    text: String,
    format: FileFormat,
    kind: WriteKind,
    seq: Option<u64>,
    last_written: Option<String>,
    last_sent: Option<String>,
    known_len: Option<u64>,
}

/// The disk step of a write, before `finish_write` records it.
#[derive(Debug)]
pub enum WriteResult {
    Written { format: FileFormat, len: Option<u64> },
    Failed(io::Error),
    /// The disk already holds the text (a save or a close).
    OnDisk,
    /// Another program wrote the file (the editor's "changed").
    Outside(FileContent),
    /// Another program made the file too large or not text.
    Refused(io::Error),
}

/// A write that needs its disk step, or the answer when it needs none.
#[derive(Debug)]
pub enum Plan {
    Ready(WriteDone),
    Write(WritePlan),
}

/// A finished write: whether the disk has the text, and what the app must do.
#[derive(Debug, PartialEq, Eq)]
pub struct WriteDone {
    pub ok: bool,
    pub effect: Option<SyncEffect>,
    /// Not written, because another program changed the file and the text to write may not
    /// hold that change. The change goes, or went, to the editor as an external.
    pub held: bool,
}

impl WriteDone {
    fn nothing() -> Self {
        WriteDone { ok: true, effect: None, held: false }
    }

    fn not_written(effect: Option<SyncEffect>) -> Self {
        WriteDone { ok: false, effect, held: false }
    }

    /// The write did not happen because of a change of another program (`held`).
    pub fn changed_on_disk(&self) -> bool {
        self.held
    }
}

/// The error of an agent's save that found a change of another program that the tab had not
/// shown (section 8). The change goes to the editor, and nothing is written.
pub const SAVE_CHANGED_ON_DISK: &str = "Not saved. Another program changed this file just before your save. The tab now holds that change as well, and auto save writes the result. Read the tab again before you edit it.";

/// The error of an agent's close in the same case. The tab stays open.
pub const CLOSE_CHANGED_ON_DISK: &str = "Not closed. Another program changed this file just before your close. The tab now holds that change as well. Read the tab again, then close it.";

/// The error of an agent's save that met a change on disk: changedOnDisk, with its text.
pub fn save_changed_on_disk() -> ShellError {
    ShellError::new(ErrorKind::ChangedOnDisk, SAVE_CHANGED_ON_DISK)
}

/// The error of an agent's close that met a change on disk: changedOnDisk, with its text.
pub fn close_changed_on_disk() -> ShellError {
    ShellError::new(ErrorKind::ChangedOnDisk, CLOSE_CHANGED_ON_DISK)
}

impl WritePlan {
    fn new(tab: &mut DocumentTab, path: String, text: String, format: FileFormat, kind: WriteKind, seq: Option<u64>) -> Self {
        tab.writing = Some(text.clone());
        WritePlan { path, text, format, kind, seq, last_written: tab.last_written.clone(), last_sent: tab.last_sent.clone(), known_len: tab.known_len }
    }

    /// The path that the plan writes.
    pub fn path(&self) -> &str {
        &self.path
    }

    /// True for a disk text that the tab knows: the Shell wrote it last or showed it last.
    fn knows(&self, text: &str) -> bool {
        self.last_written.as_deref() == Some(text) || self.last_sent.as_deref() == Some(text)
    }

    /// The disk step: the checks of the plan's kind, then the write. It needs no state of
    /// the app, so the app runs it without its lock.
    pub fn run(&self) -> WriteResult {
        let path = Path::new(&self.path);
        match self.kind {
            WriteKind::Changed => match document_file::read(path) {
                Ok(content) => {
                    if !self.knows(&content.text) && content.text != self.text {
                        return WriteResult::Outside(content);
                    }
                }
                Err(error) if refused_by_other(self.known_len, &self.path, &error) => return WriteResult::Refused(error),
                Err(_) => {}
            },
            WriteKind::Ensure { written_last } => {
                let exists = path.is_file();
                if written_last && exists {
                    return WriteResult::OnDisk;
                }
                if exists {
                    match document_file::read(path) {
                        Ok(content) if content.text == self.text => return WriteResult::OnDisk,
                        // Another program changed the file, and the tab has not shown it: the
                        // same check as the autosave's, so a save never writes over it.
                        Ok(content) if !self.knows(&content.text) => return WriteResult::Outside(content),
                        Err(error) if refused_by_other(self.known_len, &self.path, &error) => return WriteResult::Refused(error),
                        // A read that fails for another reason: write, as the autosave does, so the
                        // text is not lost. A write that fails too keeps it in the tab.
                        _ => {}
                    }
                }
            }
            WriteKind::Plain | WriteKind::Restore => {}
        }
        match document_file::write(path, &self.text, self.format) {
            Ok(format) => WriteResult::Written { format, len: disk_len(path) },
            Err(error) => WriteResult::Failed(error),
        }
    }
}

impl DiskSync {
    /// Reads a file for a new tab and records its format and text.
    pub fn load(tab: &mut DocumentTab, path: &Path) -> io::Result<String> {
        let content = document_file::read(path)?;
        tab.known_len = disk_len(path);
        Ok(Self::apply_loaded(tab, content))
    }

    /// Records a file that the caller read without the state lock (a slow disk, a cloud
    /// folder) as the tab's text, as `load` does.
    pub fn apply_loaded(tab: &mut DocumentTab, content: FileContent) -> String {
        tab.format = content.format;
        tab.last_sent = Some(content.text.clone());
        tab.sent_last = true;
        tab.last_written = None;
        tab.text_len = utf16_len(&content.text);
        content.text
    }

    /// The editor sent "changed": autosave or Ctrl+S. `seq` numbers the changed of the page,
    /// and `version` is the last external that the page merged (6.2). Both are
    /// optional: an older page sends neither.
    ///
    /// 1. A version older than the Shell's: the page has not merged the newest disk text
    ///    yet, and that external is on its way. Write nothing, because the page sends the merge.
    /// 2. The disk holds a text that the Shell neither wrote nor sent: another program
    ///    changed it, and the watcher has not reported it yet. Write nothing, and send it.
    /// 3. Else write, and ack the seq (`Written`), or report the failure.
    pub fn on_editor_changed(tab: &mut DocumentTab, text: &str, seq: Option<u64>, version: Option<u64>) -> Option<SyncEffect> {
        let plan = Self::plan_changed(tab, text, seq, version);
        Self::write_now(tab, plan).effect
    }

    /// Writes the text if the file on disk does not already hold it. Returns
    /// false on a failed write.
    pub fn ensure_written(tab: &mut DocumentTab, text: &str) -> (bool, Option<SyncEffect>) {
        let plan = Self::plan_ensure(tab, text, None);
        let done = Self::write_now(tab, plan);
        (done.ok, done.effect)
    }

    /// Writes LF text to a path with a format and records the echo text.
    /// Returns an effect only on failure.
    pub fn write(tab: &mut DocumentTab, path: &str, text: &str, format: FileFormat) -> Option<SyncEffect> {
        let plan = Self::plan_write(tab, path, text, format);
        Self::write_now(tab, Plan::Write(plan)).effect
    }

    /// Runs a plan at once, with the tab at hand: the three steps in one.
    fn write_now(tab: &mut DocumentTab, plan: Plan) -> WriteDone {
        match plan {
            Plan::Ready(done) => done,
            Plan::Write(plan) => {
                let result = plan.run();
                Self::finish_write(tab, plan, result)
            }
        }
    }

    /// The plan of the editor's "changed" (rules 1 to 3 of `on_editor_changed`). Rule 1 and
    /// a deleted file need no disk step.
    pub fn plan_changed(tab: &mut DocumentTab, text: &str, seq: Option<u64>, version: Option<u64>) -> Plan {
        let text = document_file::to_lf(text);
        tab.text_len = utf16_len(&text);
        let Some(path) = tab.path.clone() else { return Plan::Ready(WriteDone::nothing()) };
        if version.is_some_and(|v| v < tab.disk_version) {
            return Plan::Ready(WriteDone::nothing());
        }
        if tab.deleted_on_disk {
            // Autosave stops while the file is gone. Keep the text for later.
            tab.pending_text = Some(text.into_owned());
            tab.pending_seq = seq;
            return Plan::Ready(WriteDone::nothing());
        }
        let format = tab.format;
        Plan::Write(WritePlan::new(tab, path, text.into_owned(), format, WriteKind::Changed, seq))
    }

    /// The plan of a save or a close: no write when the disk already holds the text.
    /// `seen_version` is the tab's `disk_version` before the caller read the editor's text. A
    /// newer version means that an outside change went to the editor meanwhile (for example in
    /// the flush of the pending autosave), so the text may not hold it, and nothing is written.
    pub fn plan_ensure(tab: &mut DocumentTab, text: &str, seen_version: Option<u64>) -> Plan {
        let text = document_file::to_lf(text).into_owned();
        let Some(path) = tab.path.clone() else { return Plan::Ready(WriteDone::not_written(None)) };
        if seen_version.is_some_and(|v| v < tab.disk_version) {
            return Plan::Ready(WriteDone { held: true, ..WriteDone::not_written(None) });
        }
        let written_last = !tab.deleted_on_disk && tab.last_written.as_deref() == Some(text.as_str());
        let format = tab.format;
        Plan::Write(WritePlan::new(tab, path, text, format, WriteKind::Ensure { written_last }, None))
    }

    /// The plan of a plain write of a text to a path (Save As, a write again after a delete).
    pub fn plan_write(tab: &mut DocumentTab, path: &str, text: &str, format: FileFormat) -> WritePlan {
        WritePlan::new(tab, path.to_owned(), document_file::to_lf(text).into_owned(), format, WriteKind::Plain, None)
    }

    /// The plan of `SyncEffect::WritePending`: the pending text of the tab and its seq. No
    /// write when a newer write took the pending text first.
    pub fn plan_pending(tab: &mut DocumentTab, format: FileFormat) -> Plan {
        let (Some(path), Some(text)) = (tab.path.clone(), tab.pending_text.clone()) else { return Plan::Ready(WriteDone::nothing()) };
        let seq = tab.pending_seq.take();
        Plan::Write(WritePlan::new(tab, path, text, format, WriteKind::Restore, seq))
    }

    /// The disk step of a plan is done: records it in the tab, as the write itself did
    /// before the steps were apart, and gives what the app must do.
    pub fn finish_write(tab: &mut DocumentTab, plan: WritePlan, result: WriteResult) -> WriteDone {
        if tab.writing.as_deref() == Some(plan.text.as_str()) {
            tab.writing = None;
        }
        // A tab that moved to another file during the write: what the disk step learned is
        // about the old file, so it does not go into this tab. (Save As writes a new path on
        // purpose and moves the tab after it.)
        if plan.kind != WriteKind::Plain && tab.path.as_deref() != Some(plan.path.as_str()) {
            return WriteDone::not_written(None);
        }
        // The writes of the editor's text carry the seq of its `changed`: a good write acks it,
        // and a failed one names it and keeps it waiting for the next write.
        let acks = matches!(plan.kind, WriteKind::Changed | WriteKind::Restore);
        let seq = if acks { plan.seq } else { None };
        match result {
            WriteResult::Written { format, len } => {
                tab.write_count += 1;
                tab.format = format;
                tab.known_len = len;
                tab.last_written = Some(plan.text);
                tab.sent_last = false;
                tab.pending_text = None;
                tab.pending_seq = None;
                tab.save_error = None;
                tab.deleted_on_disk = false;
                let effect = seq.map(|seq| {
                    tab.written_seq = Some(seq);
                    SyncEffect::Written { doc_id: tab.doc_id.clone(), seq }
                });
                WriteDone { ok: true, effect, held: false }
            }
            WriteResult::Failed(error) => {
                tab.write_count += 1;
                // The disk does not have this text: keep it, so a close or a quit can save it
                // elsewhere.
                tab.pending_text = Some(plan.text);
                tab.save_error = Some(ShellError::from(&error));
                if acks {
                    tab.pending_seq = seq;
                }
                WriteDone::not_written(Some(SyncEffect::WriteFailed { doc_id: tab.doc_id.clone(), path: plan.path, error: io_message(&error), os_error: error.raw_os_error(), seq }))
            }
            WriteResult::OnDisk => {
                tab.deleted_on_disk = false;
                WriteDone::nothing()
            }
            // The autosave and a save or a close alike: the change goes to the editor.
            WriteResult::Outside(content) => WriteDone { held: true, ..WriteDone::not_written(Some(outside_change(tab, &content))) },
            WriteResult::Refused(error) => {
                if acks {
                    tab.pending_seq = seq;
                }
                WriteDone::not_written(Some(keep_refused(tab, &plan.path, plan.text, seq, &error)))
            }
        }
    }

    /// A watched file changed, appeared, or disappeared (already debounced).
    /// Returns None when no tab has the path, or when the file is gone (the
    /// tabs are then marked deleted). Else the app reads the file and calls
    /// `finish_read`.
    pub fn begin_read(&mut self, tabs: &mut TabStrip, path: &str) -> Option<ReadTicket> {
        let ids = tabs.ids_with_path(path);
        if ids.is_empty() {
            return None;
        }
        let generation = {
            let g = self.read_generation.entry(path_key(path)).or_insert(0);
            *g += 1;
            *g
        };
        if !Path::new(path).exists() {
            mark_deleted(tabs, &ids);
            return None;
        }
        let write_counts = ids.iter().filter_map(|id| tabs.find_by_id(id).map(|t| (id.clone(), t.write_count))).collect();
        Some(ReadTicket { path: path.to_owned(), generation, write_counts })
    }

    /// The read of a ticket finished. Applies it to the tabs that still have
    /// the path and returns what the app must do.
    pub fn finish_read(&mut self, tabs: &mut TabStrip, ticket: ReadTicket, result: io::Result<FileContent>) -> Vec<SyncEffect> {
        let current = self.read_generation.get(&path_key(&ticket.path)).copied().unwrap_or(0);
        let content = match result {
            Ok(content) => content,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                if current == ticket.generation {
                    let ids: Vec<String> = ticket.write_counts.iter().map(|(id, _)| id.clone()).collect();
                    mark_deleted(tabs, &ids);
                }
                return Vec::new();
            }
            // A file that is now too large or not text: the tabs keep their
            // text, and their save error says why, so the tab shows it is not on disk. The app
            // tells the user.
            Err(error) if document_file::refusal(&error).is_some() => {
                let mut effects = Vec::new();
                if current == ticket.generation {
                    let refusal = ShellError::from(&error);
                    let key = path_key(&ticket.path);
                    for (id, count) in &ticket.write_counts {
                        let Some(tab) = tabs.find_by_id_mut(id) else { continue };
                        // As below: a tab that moved, or that the Shell wrote during the read.
                        if tab.path.as_deref().map(path_key).as_deref() != Some(key.as_str()) || tab.write_count != *count {
                            continue;
                        }
                        // The echo of the Shell's own write of a large text is no refusal.
                        if !refused_by_other(tab.known_len, &ticket.path, &error) {
                            continue;
                        }
                        // Tell the user once per file, not for each tab or at each event of a
                        // file that keeps growing.
                        if tab.save_error.as_ref() != Some(&refusal) && effects.is_empty() {
                            effects.push(SyncEffect::Refused { doc_id: tab.doc_id.clone(), error: refusal.clone() });
                        }
                        tab.save_error = Some(refusal.clone());
                    }
                }
                return effects;
            }
            // A read error leaves the tabs as they are. The app may log it.
            Err(_) => return Vec::new(),
        };
        // A newer event for this path started another read. That read wins.
        if current != ticket.generation {
            return Vec::new();
        }
        let key = path_key(&ticket.path);
        let mut effects = Vec::new();
        for (id, count) in &ticket.write_counts {
            let Some(tab) = tabs.find_by_id_mut(id) else { continue };
            if tab.path.as_deref().map(path_key).as_deref() != Some(key.as_str()) {
                continue;
            }
            // The Shell wrote this file during the read. Its own event comes next.
            if tab.write_count != *count {
                continue;
            }
            effects.extend(apply(tab, &content));
        }
        effects
    }
}

fn apply(tab: &mut DocumentTab, content: &FileContent) -> Option<SyncEffect> {
    // The file is readable again, so the mark of a refused file goes.
    if tab.save_error.as_ref().is_some_and(|e| matches!(e.kind, ErrorKind::FileTooLarge | ErrorKind::FileNotText)) {
        tab.save_error = None;
    }
    // The file as the Shell knows it now, for the length rule of refused_by_other.
    tab.known_len = tab.path.as_deref().and_then(|p| disk_len(Path::new(p)));
    let was_deleted = tab.deleted_on_disk;
    tab.deleted_on_disk = false;
    let is_echo = tab.last_written.as_deref() == Some(&*content.text) || tab.last_sent.as_deref() == Some(&*content.text) || tab.writing.as_deref() == Some(&*content.text);
    if was_deleted && is_echo && tab.pending_text.is_some() {
        // The file came back with old text that the Shell knows. The user's newer edits win:
        // the app writes them like every write of a tab (plan_pending).
        return Some(SyncEffect::WritePending { doc_id: tab.doc_id.clone(), format: content.format });
    }
    tab.pending_text = None;
    tab.pending_seq = None;
    if is_echo {
        return None;
    }
    Some(outside_change(tab, content))
}

/// Another program wrote the file: the Shell takes its text and sends it with a new version.
fn outside_change(tab: &mut DocumentTab, content: &FileContent) -> SyncEffect {
    tab.format = content.format;
    tab.last_sent = Some(content.text.clone());
    tab.sent_last = true;
    tab.text_len = utf16_len(&content.text);
    tab.disk_version += 1;
    SyncEffect::External { doc_id: tab.doc_id.clone(), text: content.text.clone(), version: tab.disk_version, ack_seq: tab.written_seq }
}

/// The file on disk is now one that `read` refuses (too large, or not text), and the Shell's
/// own write cannot be the cause: another program changed the file. A write would destroy
/// that file, so the Shell keeps the text and reports a failed write. The
/// Shell writes only valid text, so a file that is not text is always another program's. A
/// file that is too large is the Shell's own only while it still has the length of the
/// Shell's last read or write.
fn refused_by_other(known_len: Option<u64>, path: &str, error: &io::Error) -> bool {
    document_file::refusal(error).is_some_and(|r| !r.too_large || known_len.is_none() || disk_len(Path::new(path)) != known_len)
}

fn disk_len(path: &Path) -> Option<u64> {
    std::fs::metadata(path).ok().map(|m| m.len())
}

fn keep_refused(tab: &mut DocumentTab, path: &str, text: String, seq: Option<u64>, error: &io::Error) -> SyncEffect {
    tab.pending_text = Some(text);
    tab.save_error = Some(ShellError::from(error));
    SyncEffect::WriteFailed { doc_id: tab.doc_id.clone(), path: path.to_owned(), error: io_message(error), os_error: error.raw_os_error(), seq }
}

fn mark_deleted(tabs: &mut TabStrip, ids: &[String]) {
    for id in ids {
        if let Some(tab) = tabs.find_by_id_mut(id) {
            tab.deleted_on_disk = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup(text: &str) -> (tempfile::TempDir, String, TabStrip, DiskSync) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        fs::write(&path, text).unwrap();
        let path = path.to_string_lossy().into_owned();
        let mut tabs = TabStrip::default();
        let mut tab = tabs.create_tab(Some(path.clone()));
        DiskSync::load(&mut tab, Path::new(&path)).unwrap();
        tabs.insert(tab, None);
        (dir, path, tabs, DiskSync::default())
    }

    /// A disk event as the app handles it: the read, then the write that a WritePending asks for.
    fn change(sync: &mut DiskSync, tabs: &mut TabStrip, path: &str) -> Vec<SyncEffect> {
        let Some(ticket) = sync.begin_read(tabs, path) else { return Vec::new() };
        let result = document_file::read(Path::new(path));
        let mut effects = Vec::new();
        for effect in sync.finish_read(tabs, ticket, result) {
            match effect {
                SyncEffect::WritePending { doc_id, format } => {
                    let tab = tabs.find_by_id_mut(&doc_id).unwrap();
                    let plan = DiskSync::plan_pending(tab, format);
                    effects.extend(DiskSync::write_now(tab, plan).effect);
                }
                other => effects.push(other),
            }
        }
        effects
    }

    #[test]
    fn own_writes_are_echoes_and_outside_edits_go_to_the_editor() {
        let (_dir, path, mut tabs, mut sync) = setup("one\r\ntwo\r\n");
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert!(DiskSync::on_editor_changed(tab, "one\ntwo\nthree\n", None, None).is_none());
        assert_eq!(fs::read(&path).unwrap(), b"one\r\ntwo\r\nthree\r\n", "CRLF stays");
        assert!(change(&mut sync, &mut tabs, &path).is_empty(), "the echo of the own write is ignored");
        fs::write(&path, "from an agent\n").unwrap();
        assert_eq!(change(&mut sync, &mut tabs, &path), [ext("from an agent\n", 1, None)]);
    }

    #[test]
    fn delete_keeps_pending_text_and_recreate_restores_it() {
        let (_dir, path, mut tabs, mut sync) = setup("old\n");
        fs::remove_file(&path).unwrap();
        assert!(change(&mut sync, &mut tabs, &path).is_empty());
        assert!(tabs.find_by_id("t1").unwrap().deleted_on_disk);
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert!(DiskSync::on_editor_changed(tab, "newer\n", None, None).is_none());
        assert!(!Path::new(&path).exists(), "no autosave while the file is gone");
        // A tool puts the old text back (for example git checkout). The newer edits win.
        fs::write(&path, "old\n").unwrap();
        assert!(change(&mut sync, &mut tabs, &path).is_empty());
        assert_eq!(fs::read_to_string(&path).unwrap(), "newer\n");
        assert!(!tabs.find_by_id("t1").unwrap().deleted_on_disk);
    }

    /// The read of a file that came back writes nothing itself: it asks the app for the write,
    /// so that write goes in the order of all writes. A seq that waits is acked by it.
    #[test]
    fn a_file_that_came_back_asks_for_the_write_of_the_newer_text() {
        let (_dir, path, mut tabs, mut sync) = setup("old\n");
        fs::remove_file(&path).unwrap();
        assert!(change(&mut sync, &mut tabs, &path).is_empty());
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert!(DiskSync::on_editor_changed(tab, "newer\n", Some(4), Some(0)).is_none());
        fs::write(&path, "old\n").unwrap();
        let ticket = sync.begin_read(&mut tabs, &path).unwrap();
        let effects = sync.finish_read(&mut tabs, ticket, document_file::read(Path::new(&path)));
        let [SyncEffect::WritePending { doc_id, format }] = effects.as_slice() else { panic!("{effects:?}") };
        assert_eq!(fs::read_to_string(&path).unwrap(), "old\n", "the read wrote nothing");
        let tab = tabs.find_by_id_mut(doc_id).unwrap();
        assert!(!tab.deleted_on_disk);
        let plan = DiskSync::plan_pending(tab, *format);
        assert_eq!(DiskSync::write_now(tab, plan), WriteDone { held: false, ok: true, effect: Some(SyncEffect::Written { doc_id: "t1".into(), seq: 4 }) });
        assert_eq!(fs::read_to_string(&path).unwrap(), "newer\n");
        assert_eq!(tab.pending_text, None);
        // A second ask finds no pending text: a newer write took it first.
        let plan = DiskSync::plan_pending(tab, *format);
        assert!(matches!(plan, Plan::Ready(WriteDone { ok: true, effect: None, .. })));
    }

    /// A failed write of the newer text of a file that came back names the seq that it holds,
    /// and the seq waits for the next write, as with a failed autosave.
    #[test]
    fn a_failed_restore_write_names_its_seq() {
        let (_dir, path, mut tabs, _sync) = setup("old\n");
        let tab = tabs.find_by_id_mut("t1").unwrap();
        tab.pending_text = Some("newer\n".into());
        tab.pending_seq = Some(4);
        let Plan::Write(plan) = DiskSync::plan_pending(tab, FileFormat::NEW_FILE) else { panic!("a write") };
        // A folder in place of the file makes the write fail.
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        let result = plan.run();
        let done = DiskSync::finish_write(tab, plan, result);
        assert!(matches!(done.effect, Some(SyncEffect::WriteFailed { seq: Some(4), .. })), "{done:?}");
        assert_eq!(tab.pending_seq, Some(4));
        assert_eq!(tab.pending_text.as_deref(), Some("newer\n"));
    }

    /// The text of a failed write was nowhere but in the page.
    #[test]
    fn a_failed_write_keeps_its_text() {
        let (dir, path, mut tabs, _sync) = setup("old\n");
        let tab = tabs.find_by_id_mut("t1").unwrap();
        // A folder in place of the file makes every write fail.
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        let effect = DiskSync::on_editor_changed(tab, "new text\n", None, None);
        let Some(SyncEffect::WriteFailed { error, os_error, .. }) = &effect else { panic!("{effect:?}") };
        assert!(os_error.is_some() && !error.contains("os error"), "{effect:?}");
        assert!(!tab.save_error.as_ref().unwrap().message.contains("os error"));
        assert_eq!(tab.pending_text.as_deref(), Some("new text\n"));
        assert_eq!(tab.save_error.as_ref().map(|e| e.kind), Some(ErrorKind::Other), "a write error of the system has no code");
        fs::remove_dir(&path).unwrap();
        assert!(DiskSync::on_editor_changed(tab, "new text\n", None, None).is_none());
        assert_eq!(tab.pending_text, None, "a good write clears it");
        drop(dir);
    }

    #[test]
    fn stale_reads_are_dropped() {
        let (_dir, path, mut tabs, mut sync) = setup("a\n");
        fs::write(&path, "b\n").unwrap();
        let first = sync.begin_read(&mut tabs, &path).unwrap();
        let second = sync.begin_read(&mut tabs, &path).unwrap();
        let read = || document_file::read(Path::new(&path));
        assert!(sync.finish_read(&mut tabs, first, read()).is_empty(), "a newer event wins");
        // A write during the read makes it stale too.
        let third = sync.begin_read(&mut tabs, &path).unwrap();
        let tab = tabs.find_by_id_mut("t1").unwrap();
        DiskSync::write(tab, &path, "c\n", FileFormat::NEW_FILE);
        assert!(sync.finish_read(&mut tabs, third, read()).is_empty());
        assert!(sync.finish_read(&mut tabs, second, read()).is_empty(), "the second ticket is older than the third");
    }

    /// Another program wrote bytes that are not text. A save must not write the
    /// old text over them, now or at a close. The text stays for a save elsewhere.
    #[test]
    fn a_file_that_another_program_made_binary_is_not_overwritten() {
        let (_dir, path, mut tabs, _sync) = setup("text\n");
        let binary = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
        fs::write(&path, binary).unwrap();
        let tab = tabs.find_by_id_mut("t1").unwrap();
        let effect = DiskSync::on_editor_changed(tab, "text and more\n", Some(3), None);
        let refused = tab.save_error.clone().expect("the tab is marked");
        assert_eq!(refused.kind, ErrorKind::FileNotText);
        assert!(matches!(&effect, Some(SyncEffect::WriteFailed { seq: Some(3), error, .. }) if *error == refused.message), "{effect:?}");
        assert_eq!(fs::read(&path).unwrap(), binary, "the file stays as it is");
        assert_eq!(tab.pending_text.as_deref(), Some("text and more\n"));
        let (ok, effect) = DiskSync::ensure_written(tab, "text and more\n");
        assert!(!ok && matches!(effect, Some(SyncEffect::WriteFailed { .. })));
        assert_eq!(fs::read(&path).unwrap(), binary, "a close does not write it either");
    }

    /// The errors that an agent's save or close gets after a change on disk carry the code.
    #[test]
    fn the_errors_of_a_change_on_disk_have_the_code_changed_on_disk() {
        for (error, text) in [(save_changed_on_disk(), SAVE_CHANGED_ON_DISK), (close_changed_on_disk(), CLOSE_CHANGED_ON_DISK)] {
            assert_eq!((error.code(), error.message.as_str()), (Some("changedOnDisk"), text));
        }
    }

    /// A file that another program made larger than the limit is not
    /// overwritten by a small text.
    #[test]
    fn a_file_that_grew_past_the_limit_is_not_overwritten() {
        let (_dir, path, mut tabs, _sync) = setup("small\n");
        fs::OpenOptions::new().write(true).open(&path).unwrap().set_len(document_file::OPEN_LIMIT + 1).unwrap();
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert!(matches!(DiskSync::on_editor_changed(tab, "small, edited\n", None, None), Some(SyncEffect::WriteFailed { .. })));
        assert_eq!(fs::metadata(&path).unwrap().len(), document_file::OPEN_LIMIT + 1);
        assert_eq!(tab.save_error.as_ref().map(|e| e.kind), Some(ErrorKind::FileTooLarge));
    }

    /// A reload of a file that is now not text keeps the tab's text, marks it with the reason
    /// and tells the app once. A readable file again clears the mark.
    #[test]
    fn a_refused_reload_keeps_the_tab_and_tells_once() {
        let (_dir, path, mut tabs, mut sync) = setup("text\n");
        fs::write(&path, b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR").unwrap();
        let effects = change(&mut sync, &mut tabs, &path);
        let tab = tabs.find_by_id("t1").unwrap();
        let refused = tab.save_error.clone().expect("the tab is marked");
        assert_eq!(refused.kind, ErrorKind::FileNotText, "the tab keeps the refusal's kind");
        assert!(matches!(effects.as_slice(), [SyncEffect::Refused { doc_id, error }] if doc_id == "t1" && *error == refused), "{effects:?}");
        assert_eq!(tab.last_sent.as_deref(), Some("text\n"), "the tab keeps its text");
        assert!(change(&mut sync, &mut tabs, &path).is_empty(), "the next event of the same file tells nothing new");
        fs::write(&path, "text again\n").unwrap();
        assert_eq!(change(&mut sync, &mut tabs, &path), [ext("text again\n", 1, None)]);
        assert_eq!(tabs.find_by_id("t1").unwrap().save_error, None, "readable again");
    }

    /// A refused file's error carries its catalog key, so the user's language comes from the key:
    /// the English is the message that the app logs and sends, and the German differs from it.
    #[test]
    fn a_refusal_is_localized_by_its_key_as_by_its_text() {
        use crate::i18n::{Lang, fill, localize_error_in, t_in};
        let (_dir, path, mut tabs, mut sync) = setup("text\n");
        fs::write(&path, b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR").unwrap();
        let not_text = change(&mut sync, &mut tabs, &path);
        fs::write(&path, "text again\n").unwrap();
        change(&mut sync, &mut tabs, &path);
        fs::OpenOptions::new().write(true).open(&path).unwrap().set_len(document_file::OPEN_LIMIT + 1).unwrap();
        let too_large = change(&mut sync, &mut tabs, &path);
        for effects in [not_text, too_large] {
            let [SyncEffect::Refused { error, .. }] = effects.as_slice() else { panic!("{effects:?}") };
            let key = error.key.unwrap_or_else(|| panic!("a key: {error:?}"));
            let values: Vec<(&str, &str)> = error.values.iter().map(|(name, value)| (*name, value.as_str())).collect();
            for lang in [Lang::En, Lang::De] {
                assert_eq!(localize_error_in(lang, error), fill(&t_in(lang, key), &values), "{error:?}");
            }
            assert_eq!(localize_error_in(Lang::En, error), error.message);
            assert_ne!(localize_error_in(Lang::De, error), error.message);
        }
    }

    /// A refused read is stale like any other: a tab that moved during the read, or that the
    /// Shell wrote meanwhile, gets no mark. Two tabs of one file give one notice.
    #[test]
    fn a_refused_read_follows_the_guards_of_a_normal_read() {
        let binary = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
        // The tab moved (Save As) during the read.
        let (dir, path, mut tabs, mut sync) = setup("text\n");
        let ticket = sync.begin_read(&mut tabs, &path).unwrap();
        tabs.find_by_id_mut("t1").unwrap().path = Some(dir.path().join("b.md").to_string_lossy().into_owned());
        fs::write(&path, binary).unwrap();
        assert!(sync.finish_read(&mut tabs, ticket, document_file::read(Path::new(&path))).is_empty());
        assert_eq!(tabs.find_by_id("t1").unwrap().save_error, None, "a moved tab");
        // The Shell wrote during the read.
        let (_dir2, path, mut tabs, mut sync) = setup("text\n");
        let ticket = sync.begin_read(&mut tabs, &path).unwrap();
        DiskSync::write(tabs.find_by_id_mut("t1").unwrap(), &path, "newer\n", FileFormat::NEW_FILE);
        fs::write(&path, binary).unwrap();
        assert!(sync.finish_read(&mut tabs, ticket, document_file::read(Path::new(&path))).is_empty());
        assert_eq!(tabs.find_by_id("t1").unwrap().save_error, None, "a write during the read");
        // Two tabs of one file (a split view): one notice, both marked.
        let (_dir3, path, mut tabs, mut sync) = setup("text\n");
        let mut second = tabs.create_tab(Some(path.clone()));
        DiskSync::load(&mut second, Path::new(&path)).unwrap();
        tabs.insert(second, None);
        fs::write(&path, binary).unwrap();
        assert_eq!(change(&mut sync, &mut tabs, &path).len(), 1, "one notice for the file");
        assert!(tabs.tabs.iter().all(|t| t.save_error.is_some()), "both tabs are marked");
        drop(dir);
    }

    /// An accepted outside change updates the length that the rule compares with.
    #[test]
    fn an_outside_change_updates_the_known_length() {
        let (_dir, path, mut tabs, mut sync) = setup("a\n");
        assert_eq!(tabs.find_by_id("t1").unwrap().known_len, Some(2));
        fs::write(&path, "from an agent\n").unwrap();
        assert_eq!(change(&mut sync, &mut tabs, &path), [ext("from an agent\n", 1, None)]);
        assert_eq!(tabs.find_by_id("t1").unwrap().known_len, Some(14));
    }

    /// The Shell's own text may make a file larger than the limit: it keeps writing it, and
    /// its echo is no refusal. When another program then changes the length, it stops.
    #[test]
    fn a_file_made_large_by_the_shell_is_written_and_another_growth_is_kept() {
        let (_dir, path, mut tabs, mut sync) = setup("small\n");
        let big = "a".repeat(document_file::OPEN_LIMIT as usize) + "\n";
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert_eq!(DiskSync::on_editor_changed(tab, &big, Some(1), None), Some(SyncEffect::Written { doc_id: "t1".into(), seq: 1 }));
        assert!(change(&mut sync, &mut tabs, &path).is_empty(), "the echo of the own large write");
        let bigger = big.clone() + "b\n";
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert_eq!(DiskSync::on_editor_changed(tab, &bigger, Some(2), None), Some(SyncEffect::Written { doc_id: "t1".into(), seq: 2 }), "the file has the Shell's length");
        // A logger appends to it.
        use std::io::Write as _;
        fs::OpenOptions::new().append(true).open(&path).unwrap().write_all(b"log line\n").unwrap();
        let grown = fs::metadata(&path).unwrap().len();
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert!(matches!(DiskSync::on_editor_changed(tab, &(bigger + "c\n"), Some(3), None), Some(SyncEffect::WriteFailed { seq: Some(3), .. })));
        assert_eq!(fs::metadata(&path).unwrap().len(), grown, "the appended line stays");
    }

    fn ext(text: &str, version: u64, ack_seq: Option<u64>) -> SyncEffect {
        SyncEffect::External { doc_id: "t1".into(), text: text.into(), version, ack_seq }
    }

    /// An agent writes B and the page autosaves A before it has
    /// merged B. The Shell must not write A over B.
    #[test]
    fn a_changed_made_before_the_newest_disk_text_is_not_written() {
        let (_dir, path, mut tabs, mut sync) = setup("O\n");
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert_eq!(DiskSync::on_editor_changed(tab, "O1\n", Some(1), Some(0)), Some(SyncEffect::Written { doc_id: "t1".into(), seq: 1 }));
        assert!(change(&mut sync, &mut tabs, &path).is_empty(), "the echo");
        fs::write(&path, "B\n").unwrap();
        assert_eq!(change(&mut sync, &mut tabs, &path), [ext("B\n", 1, Some(1))], "the external names the version and the last written seq");
        // The page has not merged B yet: its changed still says version 0.
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert_eq!(DiskSync::on_editor_changed(tab, "A\n", Some(2), Some(0)), None);
        assert_eq!(fs::read_to_string(&path).unwrap(), "B\n", "B is not lost");
        // After the merge the page sends the merged text with version 1.
        assert_eq!(DiskSync::on_editor_changed(tab, "A and B\n", Some(3), Some(1)), Some(SyncEffect::Written { doc_id: "t1".into(), seq: 3 }));
        assert_eq!(fs::read_to_string(&path).unwrap(), "A and B\n");
    }

    /// Rule 2: the watcher has not reported the outside change yet.
    #[test]
    fn an_outside_change_that_the_watcher_did_not_report_yet_is_not_overwritten() {
        let (_dir, path, mut tabs, mut sync) = setup("O\n");
        fs::write(&path, "B\n").unwrap();
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert_eq!(DiskSync::on_editor_changed(tab, "A\n", Some(1), Some(0)), Some(ext("B\n", 1, None)));
        assert_eq!(fs::read_to_string(&path).unwrap(), "B\n");
        assert!(change(&mut sync, &mut tabs, &path).is_empty(), "the late watcher event is no second external");
        // Also without seq and version (a page without the protocol): B stays.
        fs::write(&path, "C\n").unwrap();
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert_eq!(DiskSync::on_editor_changed(tab, "A\n", None, None), Some(ext("C\n", 2, None)));
        assert_eq!(fs::read_to_string(&path).unwrap(), "C\n");
    }

    #[test]
    fn a_failed_write_names_its_seq() {
        let (_dir, path, mut tabs, _sync) = setup("old\n");
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert!(matches!(DiskSync::on_editor_changed(tab, "x\n", Some(7), Some(0)), Some(SyncEffect::WriteFailed { seq: Some(7), .. })));
    }

    #[test]
    fn the_text_kept_for_a_deleted_file_is_acked_when_the_file_comes_back() {
        let (_dir, path, mut tabs, mut sync) = setup("old\n");
        fs::remove_file(&path).unwrap();
        assert!(change(&mut sync, &mut tabs, &path).is_empty());
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert_eq!(DiskSync::on_editor_changed(tab, "newer\n", Some(4), Some(0)), None, "no ack while the file is gone");
        fs::write(&path, "old\n").unwrap();
        assert_eq!(change(&mut sync, &mut tabs, &path), [SyncEffect::Written { doc_id: "t1".into(), seq: 4 }]);
        assert_eq!(fs::read_to_string(&path).unwrap(), "newer\n");
    }

    /// The app runs the disk step of a write without its state. A disk event that the
    /// watcher reports during that step is the Shell's own write, not another program's.
    #[test]
    fn a_disk_event_during_a_write_is_its_echo() {
        let (_dir, path, mut tabs, mut sync) = setup("old\n");
        let tab = tabs.find_by_id_mut("t1").unwrap();
        let Plan::Write(plan) = DiskSync::plan_changed(tab, "new\n", Some(1), Some(0)) else { panic!("a write") };
        assert_eq!(plan.path(), path);
        let result = plan.run();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new\n", "the disk step wrote");
        // The watcher reports the write before the app records it.
        assert!(change(&mut sync, &mut tabs, &path).is_empty(), "the own text is an echo");
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert_eq!(DiskSync::finish_write(tab, plan, result), WriteDone { held: false, ok: true, effect: Some(SyncEffect::Written { doc_id: "t1".into(), seq: 1 }) });
        assert_eq!(tab.writing, None);
        assert_eq!(tab.last_written.as_deref(), Some("new\n"));
        assert!(change(&mut sync, &mut tabs, &path).is_empty(), "and after the write too");
    }

    /// A read that started before a write and ends after it is stale, as with a write under
    /// the state: the write count goes up when the write is recorded.
    #[test]
    fn a_read_across_a_write_is_stale() {
        let (_dir, path, mut tabs, mut sync) = setup("old\n");
        let ticket = sync.begin_read(&mut tabs, &path).unwrap();
        let before = document_file::read(Path::new(&path));
        let tab = tabs.find_by_id_mut("t1").unwrap();
        let Plan::Write(plan) = DiskSync::plan_ensure(tab, "new\n", None) else { panic!("a write") };
        let result = plan.run();
        DiskSync::finish_write(tab, plan, result);
        assert!(sync.finish_read(&mut tabs, ticket, before).is_empty(), "the old read is stale");
        assert_eq!(fs::read_to_string(&path).unwrap(), "new\n");
    }

    /// A tab that moved to another file during the disk step keeps the state of its new file.
    #[test]
    fn a_write_of_a_tab_that_moved_is_not_recorded() {
        let (dir, _path, mut tabs, _sync) = setup("old\n");
        let tab = tabs.find_by_id_mut("t1").unwrap();
        let Plan::Write(plan) = DiskSync::plan_changed(tab, "new\n", Some(1), Some(0)) else { panic!("a write") };
        let result = plan.run();
        let moved = dir.path().join("b.md").to_string_lossy().into_owned();
        tab.path = Some(moved);
        let before = (tab.write_count, tab.last_written.clone(), tab.known_len);
        assert_eq!(DiskSync::finish_write(tab, plan, result), WriteDone::not_written(None));
        assert_eq!((tab.write_count, tab.last_written.clone(), tab.known_len), before, "nothing of the old file");
        assert_eq!(tab.writing, None);
    }

    #[test]
    fn ensure_written() {
        let (_dir, path, mut tabs, _sync) = setup("same\n");
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert_eq!(DiskSync::ensure_written(tab, "same\n"), (true, None), "the disk already holds the text");
        assert_eq!(tab.write_count, 0);
        assert_eq!(DiskSync::ensure_written(tab, "other\n"), (true, None));
        assert_eq!(fs::read_to_string(&path).unwrap(), "other\n");
    }

    /// A save, a close or the quit with unsaved edits, when another program changed the file
    /// and the tab has not shown it: nothing is written, and the other program's text goes to
    /// the editor to merge, as with the autosave. Once the tab has shown that text, the next
    /// save writes. A newer change of another program holds it back again.
    #[test]
    fn a_save_does_not_write_over_an_outside_change_that_the_tab_has_not_shown() {
        let (_dir, path, mut tabs, _sync) = setup("base\n");
        fs::write(&path, "outside\n").unwrap();
        let tab = tabs.find_by_id_mut("t1").unwrap();
        let plan = DiskSync::plan_ensure(tab, "base, edited\n", Some(tab.disk_version));
        let done = DiskSync::write_now(tab, plan);
        assert!(done.changed_on_disk(), "{done:?}");
        assert_eq!(done.effect, Some(ext("outside\n", 1, None)));
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside\n", "the other program's change stays on disk");
        assert_eq!(tab.last_sent.as_deref(), Some("outside\n"), "the tab has shown it now");
        // A second save, with the merged text or still the old edits, writes.
        assert_eq!(DiskSync::ensure_written(tab, "outside\nbase, edited\n"), (true, None));
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside\nbase, edited\n");
        // A newer change of another program holds the next save back again.
        fs::write(&path, "outside again\n").unwrap();
        assert_eq!(DiskSync::ensure_written(tab, "outside\nbase, edited more\n"), (false, Some(ext("outside again\n", 2, None))));
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside again\n");
    }

    /// The flush of the pending autosave can find the outside change first: it goes to the
    /// editor, and the tab knows the text then. The text that the save read before the merge
    /// may not hold it, so the save writes nothing (the version moved), and the next save does.
    #[test]
    fn a_save_whose_flush_found_an_outside_change_writes_nothing() {
        let (_dir, path, mut tabs, _sync) = setup("base\n");
        let tab = tabs.find_by_id_mut("t1").unwrap();
        let seen = tab.disk_version;
        fs::write(&path, "outside\n").unwrap();
        // The flush: the editor's pending changed finds the outside text.
        assert_eq!(DiskSync::on_editor_changed(tab, "base, edited\n", Some(1), Some(seen)), Some(ext("outside\n", 1, None)));
        // The save, with the text read before the editor merged.
        let plan = DiskSync::plan_ensure(tab, "base, edited\n", Some(seen));
        let done = DiskSync::write_now(tab, plan);
        assert!(done.changed_on_disk() && done.effect.is_none(), "{done:?}: the external went out already");
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside\n");
        // After the merge, the next save sees the new version and writes.
        let plan = DiskSync::plan_ensure(tab, "outside\nbase, edited\n", Some(tab.disk_version));
        assert!(DiskSync::write_now(tab, plan).ok);
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside\nbase, edited\n");
    }

    /// What does not change: the disk holds the app's own last write, so the newer text is
    /// written. The text of a save that equals the app's last write writes nothing, also when
    /// another program changed the file since (its change stays). A file that is gone is
    /// written again.
    #[test]
    fn a_save_writes_over_the_apps_own_text_and_keeps_a_change_it_does_not_need_to_write() {
        let (_dir, path, mut tabs, _sync) = setup("base\n");
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert!(DiskSync::on_editor_changed(tab, "v1\n", None, None).is_none());
        assert_eq!(DiskSync::ensure_written(tab, "v2\n"), (true, None));
        assert_eq!(fs::read_to_string(&path).unwrap(), "v2\n");
        fs::write(&path, "outside\n").unwrap();
        assert_eq!(DiskSync::ensure_written(tab, "v2\n"), (true, None), "nothing new to write");
        assert_eq!(fs::read_to_string(&path).unwrap(), "outside\n", "and nothing written over the change");
        fs::remove_file(&path).unwrap();
        assert_eq!(DiskSync::ensure_written(tab, "v3\n"), (true, None));
        assert_eq!(fs::read_to_string(&path).unwrap(), "v3\n", "a file that is gone is written again");
    }

    /// The base of a tab is the newest disk text it knows: the text it opened, its own last
    /// write, or the outside change it showed last.
    #[test]
    fn the_base_is_the_newest_disk_text_that_the_tab_knows() {
        let (_dir, path, mut tabs, mut sync) = setup("opened\n");
        assert_eq!(tabs.find_by_id("t1").unwrap().base(), Some("opened\n"));
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert!(DiskSync::on_editor_changed(tab, "autosaved\n", None, None).is_none());
        assert_eq!(tab.base(), Some("autosaved\n"));
        fs::write(&path, "outside\n").unwrap();
        assert_eq!(change(&mut sync, &mut tabs, &path), [ext("outside\n", 1, None)]);
        let tab = tabs.find_by_id_mut("t1").unwrap();
        assert_eq!(tab.base(), Some("outside\n"), "the outside change, newer than the own write");
        assert_eq!(DiskSync::ensure_written(tab, "outside\nmerged\n"), (true, None));
        assert_eq!(tab.base(), Some("outside\nmerged\n"));
    }

    /// A save whose check read fails (the file is locked, or not readable) writes as the
    /// autosave does, so the text is never lost. If the write fails too, the tab keeps the text.
    #[test]
    fn a_save_whose_check_read_fails_writes_or_keeps_the_text() {
        let (_dir, path, mut tabs, _sync) = setup("base\n");
        #[cfg(windows)]
        let lock = {
            use std::os::windows::fs::OpenOptionsExt;
            fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap()
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o200)).unwrap();
        }
        let tab = tabs.find_by_id_mut("t1").unwrap();
        let (ok, effect) = DiskSync::ensure_written(tab, "base, edited\n");
        if ok {
            assert_eq!(effect, None);
            // The save keeps the file's mode, so the file is still write-only: the test makes it
            // readable before it reads the result.
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o200, "the save keeps the file's mode");
                fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
            }
            assert_eq!(fs::read_to_string(&path).unwrap(), "base, edited\n", "the write went through");
        } else {
            assert!(matches!(effect, Some(SyncEffect::WriteFailed { .. })), "{effect:?}");
            assert_eq!(tab.pending_text.as_deref(), Some("base, edited\n"), "the tab keeps the text");
        }
        #[cfg(windows)]
        {
            assert!(!ok, "a file that another program holds open can be neither read nor replaced");
            drop(lock);
        }
    }
}
