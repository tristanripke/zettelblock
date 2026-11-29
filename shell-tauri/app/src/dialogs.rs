//! Dialogs (ARCHITECTURE.md 18.3.8 and 19.6).
//!
//! - Native file dialogs through tauri-plugin-dialog (open, save, folder).
//! - The questions and messages of 19.6 (W4) are web dialogs: the Shell sends
//!   `dialog {dialogId, kind, ...}` and waits for `dialogResult {dialogId,
//!   choice}`. One dialog shows at a time, and the next one waits in a queue. There is
//!   no time limit, because the user can take long. Without a ready page,
//!   a native message box asks instead.
//!
//! Every call blocks, so it runs on a worker thread, never on the main thread.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::mpsc::{self, Sender};

use serde_json::{Value, json};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
use zettelblock_core::error::ShellError;
use zettelblock_core::file_types;
use zettelblock_core::i18n::{t, tf};

use crate::shell::App;
use zettelblock_core::sync::Locked;

/// The choice of a question: "save", "discard", "cancel", or "ok".
pub type Choice = String;

#[derive(Default)]
struct Queue {
    next_id: u64,
    active: Option<(String, Sender<Choice>)>,
    waiting: VecDeque<(String, Value, Sender<Choice>)>,
}

/// The web dialog queue (W4).
#[derive(Default)]
pub struct WebDialogs {
    queue: Mutex<Queue>,
}

impl WebDialogs {
    /// The page answered a dialog. Shows the next one in the queue.
    pub fn on_result(&self, app: &App, dialog_id: &str, choice: &str) {
        let mut q = self.queue.locked();
        match &q.active {
            Some((id, _)) if id == dialog_id => {}
            _ => return,
        }
        if let Some((_, tx)) = q.active.take() {
            let _ = tx.send(choice.to_owned());
        }
        if let Some((id, message, tx)) = q.waiting.pop_front() {
            q.active = Some((id, tx));
            app.editor.post(message);
        }
    }
}

/// Asks the page and waits for the answer. `fields` holds kind and its fields.
fn ask_page(app: &App, mut fields: Value) -> Choice {
    let (tx, rx) = mpsc::channel();
    {
        let mut q = app.web_dialogs.queue.locked();
        q.next_id += 1;
        let id = format!("d{}", q.next_id);
        fields["type"] = json!("dialog");
        fields["dialogId"] = json!(id);
        if q.active.is_none() {
            q.active = Some((id, tx));
            app.editor.post(fields);
        } else {
            q.waiting.push_back((id, fields, tx));
        }
    }
    rx.recv().unwrap_or_else(|_| "cancel".to_owned())
}

/// Whether a native dialog may show. Under the test switch (crate::no_focus) none does,
/// because a native dialog takes the keyboard focus: it writes its title and text to the
/// log instead, and the caller answers as Cancel, which keeps the user's text.
fn native_shows(what: &str, title: &str, text: &str) -> bool {
    if crate::no_focus() {
        log::warn!("Not shown under ZETTELBLOCK_NO_FOCUS=1, answered as Cancel: {what}: {title}: {text}");
        return false;
    }
    true
}

/// A native question with three buttons, when no page can ask.
fn ask_native(app: &App, title: &str, text: &str, save: &str) -> Choice {
    if !native_shows("a question", title, text) {
        return "cancel".into();
    }
    let dont_save = t("native.dialogs.don_t_save");
    let buttons = MessageDialogButtons::YesNoCancelCustom(save.to_owned(), dont_save.clone(), t("native.dialogs.cancel"));
    match app.handle.dialog().message(text).title(title).buttons(buttons).blocking_show_with_result() {
        MessageDialogResult::Yes => "save".into(),
        MessageDialogResult::No => "discard".into(),
        MessageDialogResult::Custom(label) if label == save => "save".into(),
        MessageDialogResult::Custom(label) if label == dont_save => "discard".into(),
        _ => "cancel".into(),
    }
}

/// "Save changes to {name}?" for one untitled tab with text (unsavedClose).
pub fn ask_unsaved_close(app: &App, name: &str) -> Choice {
    if app.editor.is_ready() {
        ask_page(app, json!({ "kind": "unsavedClose", "name": name }))
    } else {
        ask_native(app, &t("native.dialogs.save_changes"), &tf("native.dialogs.do_you_want_to_save", &[("name", name)]), &t("native.dialogs.save"))
    }
}

/// "{name} was deleted on disk. Save it again?" when a tab closes (deletedOnDisk).
pub fn ask_deleted_on_disk(app: &App, name: &str) -> Choice {
    if app.editor.is_ready() {
        ask_page(app, json!({ "kind": "deletedOnDisk", "name": name }))
    } else {
        ask_native(app, &t("native.dialogs.file_deleted"), &tf("native.dialogs.x_was_deleted_on_disk", &[("name", name)]), &t("native.dialogs.save"))
    }
}

/// "Cannot save ... Save it somewhere else?" when a tab closes (saveFailed).
pub fn ask_save_failed(app: &App, path: &str, error: &ShellError) -> Choice {
    // In the UI language, as save_failed does.
    let error = &zettelblock_core::i18n::localize_error(error);
    if app.editor.is_ready() {
        ask_page(app, json!({ "kind": "saveFailed", "path": path, "error": error }))
    } else {
        ask_native(app, &t("native.dialogs.cannot_save"), &tf("native.dialogs.x_nx_n_nsave_it", &[("path", path), ("error", error)]), &t("native.dialogs.save"))
    }
}

/// A message that the user must see, with one OK button.
pub fn show_message(app: &App, level: &str, title: &str, text: &str) {
    if app.editor.is_ready() {
        ask_page(app, json!({ "kind": "message", "level": level, "title": title, "text": text }));
    } else {
        if !native_shows("a message", title, text) {
            return;
        }
        let kind = if level == "error" { MessageDialogKind::Error } else { MessageDialogKind::Info };
        app.handle.dialog().message(text).title(title).kind(kind).blocking_show();
    }
}

pub fn show_error(app: &App, title: &str, message: &str) {
    show_message(app, "error", title, message);
}

// ---- Native file dialogs ----

fn file_dialog(app: &App) -> tauri_plugin_dialog::FileDialogBuilder<tauri::Wry> {
    let mut builder = app.handle.dialog().file();
    for (name, extensions) in file_types::dialog_filters() {
        builder = builder.add_filter(name, &extensions);
    }
    builder
}

/// The open dialog in the folder of the active tab. Empty on Cancel.
pub fn pick_files(app: &App, multiple: bool) -> Vec<String> {
    if !native_shows("the open dialog", "", "") {
        return Vec::new();
    }
    let folder = app.lock().tabs.active().and_then(|t| t.folder().map(PathBuf::from));
    let mut builder = file_dialog(app);
    if let Some(folder) = folder {
        builder = builder.set_directory(folder);
    }
    let picked = if multiple { builder.blocking_pick_files() } else { builder.blocking_pick_file().map(|f| vec![f]) };
    picked.unwrap_or_default().into_iter().filter_map(|f| f.into_path().ok()).map(|p| p.to_string_lossy().into_owned()).collect()
}

/// Ctrl+O: the open dialog, then open the picked files.
pub fn open_files_dialog(app: &App) {
    let paths = pick_files(app, true);
    app.open_files(&paths, true, &HashMap::new());
}

/// Save As for the user: read the text, the save dialog, then the write.
/// Returns the new path, or None on Cancel or an error (the error shows).
pub fn save_as_dialog(app: &App, id: &str) -> Option<String> {
    let Some(text) = app.try_flush_and_read(id, crate::shell::SAVE_TIMEOUT) else {
        show_error(app, &t("native.dialogs.cannot_save"), &t("native.dialogs.the_editor_did_not_answer"));
        return None;
    };
    save_as_with_text(app, id, text)
}

/// Save As with a text that the caller already read (close and quit).
pub fn save_as_with_text(app: &App, id: &str, text: String) -> Option<String> {
    let (name, folder) = {
        let st = app.lock();
        let tab = st.tabs.find_by_id(id)?;
        // A recovered tab offers its own name (recovered_ and the file's name) in the folder of
        // its file, so a save makes a second file beside it. A tab from before that rule
        // offers the file's name, and the dialog asks before it replaces a file.
        let old = tab.recovered_from.as_deref().map(Path::new);
        let name = match old.and_then(Path::file_name) {
            Some(_) if tab.is_untitled() && tab.untitled_name.starts_with("recovered_") => tab.untitled_name.clone(),
            Some(n) => n.to_string_lossy().into_owned(),
            None if tab.is_untitled() => format!("{}.md", tab.untitled_name),
            None => tab.title().to_owned(),
        };
        let folder = tab.folder().map(PathBuf::from).or_else(|| old.and_then(Path::parent).filter(|f| f.is_dir()).map(PathBuf::from));
        (name, folder)
    };
    if !native_shows("the save dialog", &name, "") {
        return None;
    }
    let mut builder = file_dialog(app).set_file_name(name);
    if let Some(folder) = folder {
        builder = builder.set_directory(folder);
    }
    let target = builder.blocking_save_file().and_then(|f| f.into_path().ok())?;
    let target = target.to_string_lossy().into_owned();
    match app.save_as(id, &target, Some(text)) {
        Ok(()) => Some(target),
        Err(e) => {
            show_error(app, &t("native.dialogs.cannot_save"), &zettelblock_core::i18n::localize_error(&e));
            None
        }
    }
}

/// A failed save of the user: one error message with the path and the reason.
pub fn save_failed(app: &App, id: &str) {
    let (path, error) = {
        let st = app.lock();
        let Some(tab) = st.tabs.find_by_id(id) else { return };
        (tab.path.clone().unwrap_or_default(), tab.save_error.clone())
    };
    if let Some(error) = error.filter(|e| !e.message.is_empty()) {
        show_error(app, &t("native.dialogs.cannot_save"), &format!("{path}\n{}", zettelblock_core::i18n::localize_error(&error)));
    }
}

/// folderDialog (19.4): the folder for new sheets. The default folder is used
/// only when it is a local path that exists.
pub fn pick_folder(app: &App, default: Option<&str>) -> Option<String> {
    if !native_shows("the folder dialog", "", "") {
        return None;
    }
    let mut builder = app.handle.dialog().file().set_title(t("native.dialogs.folder_for_new_sheets"));
    if let Some(d) = default.filter(|d| crate::web::is_local_folder_path(Some(d)) && Path::new(d).is_dir()) {
        builder = builder.set_directory(d);
    }
    builder.blocking_pick_folder().and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().into_owned())
}
