//! The app state and the document session (ports of `DocumentSession`,
//! `ThemeService`, `PreferencesService`, `LayoutService`, and the settings
//! wiring of `App`, ARCHITECTURE.md 3, 6, 11 to 17, and 18.3).
//!
//! One lock (`state`) guards the tabs and the settings. Editor round trips
//! (flush and read) never run while the lock is held.

use std::collections::HashMap;
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{self, Sender};
use std::time::Duration;

use serde_json::{Map, Value, json};
use tauri::{AppHandle, Manager};
use zettelblock_core::disk_sync::{self, DiskSync, Plan, SyncEffect, WriteDone};
use zettelblock_core::document_file::{self, FileFormat};
use zettelblock_core::file_types::{self, utf16_len};
use zettelblock_core::guard::NetworkPlace;
use zettelblock_core::keymap::Keymap;
use zettelblock_core::links::{self, LinkAction, LinkResolver};
use zettelblock_core::local_files::FILE_BASE;
use zettelblock_core::panes::{Layout, Side};
use zettelblock_core::paths::{self, path_key, same_path};
use zettelblock_core::rename::{make_file_name, rename_no_replace};
use zettelblock_core::settings::{self, AppSettings, ColorChoices, NEW_SHEET_ASK, NEW_SHEET_CURRENT_FOLDER};
use zettelblock_core::tabs::{DocumentTab, TabStrip};
use zettelblock_core::unsaved::{self, RecoveryCause, UnsavedDoc, UnsavedStore};
use zettelblock_core::view_mode_store::ViewModeStore;
use zettelblock_core::watcher::FileWatcher;

use crate::editor::EditorBridge;
use zettelblock_core::error::{ErrorKind, ShellError};
use zettelblock_core::i18n::keyed_error;
use zettelblock_core::sync::Locked;

pub type R<T> = Result<T, ShellError>;

/// Whether a file that `open_files` could not open gets a message: a file too large or not text,
/// because the user chose it. Other reasons go to the log only.
fn user_sees_refusal(error: &ShellError) -> bool {
    matches!(error.kind, ErrorKind::FileTooLarge | ErrorKind::FileNotText)
}

/// The error for a tab that closed while a call worked on it.
pub fn tab_closed() -> ShellError {
    keyed_error("native.shell.the_tab_closed", vec![])
}

/// The error of a save whose write failed and left no reason on the tab.
fn write_failed() -> ShellError {
    keyed_error("native.shell.the_write_failed", vec![])
}

/// The error for a save of a tab that has no file.
fn no_file_yet() -> ShellError {
    keyed_error("native.shell.the_tab_has_no_file", vec![])
}

/// The error for a save to a path that another tab shows.
fn open_in_another_tab(path: &str) -> ShellError {
    keyed_error("native.shell.x_is_open_in_another", vec![("path", path.to_owned())])
}

/// The error for a rename to a name that another tab shows.
fn name_open_in_another_tab(file_name: &str) -> ShellError {
    keyed_error("native.shell.x_is_open_in_another_2", vec![("file_name", file_name.to_owned())])
}

/// The error for a rename of a file that is gone from the disk.
fn not_on_disk(file_name: &str) -> ShellError {
    keyed_error("native.shell.x_is_not_on_disk", vec![("", file_name.to_owned())])
}

/// The error for a rename to a name that a file in the folder has.
fn already_exists(file_name: &str) -> ShellError {
    keyed_error("native.shell.x_already_exists_in_this", vec![("file_name", file_name.to_owned())])
}

/// The error for an id that names no open tab.
pub fn no_such_tab(id: &str) -> ShellError {
    ShellError::no_such_tab(id)
}

/// The error for a call that needs a tab while none is open.
pub fn no_tab_open() -> ShellError {
    ShellError::new(ErrorKind::NoSuchTab, "No tab is open.")
}

pub const SAVE_TIMEOUT: Duration = Duration::from_secs(10);
pub const CLOSE_TIMEOUT: Duration = Duration::from_secs(3);

/// How a save or a close by the user ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Done,
    /// Not done: the user chose Cancel, or the write failed (the tab shows why).
    NotDone,
    /// Not done: another program changed the file, and the tab had not shown that change.
    /// The change went to the editor to merge, and nothing was written.
    ChangedOnDisk,
}

impl Outcome {
    pub fn done(self) -> bool {
        self == Outcome::Done
    }

    /// The reply of the page's call: ok, and changedOnDisk when that is why it is not done.
    pub fn reply(self) -> Value {
        match self {
            Outcome::ChangedOnDisk => json!({ "ok": false, "changedOnDisk": true }),
            other => json!({ "ok": other.done() }),
        }
    }
}

/// The outcome of a close after a question to the user: closed, or kept open.
fn answer(closed: bool) -> Outcome {
    if closed { Outcome::Done } else { Outcome::NotDone }
}

/// The `reason` of an external that a close by the user found: the page asks the user then.
const CLOSE_REASON: &str = "close";
/// The settings save waits this long after the last change.
const SAVE_DEBOUNCE: Duration = Duration::from_millis(800);
/// How long a drop waits for the page to name a pane.
const DROP_ANSWER_TIME: Duration = Duration::from_millis(500);

/// The state behind the lock.
pub struct Shell {
    pub tabs: TabStrip,
    pub disk: DiskSync,
    pub view_modes: ViewModeStore,
    /// The settings that the Shell keeps (theme, colors, zoom, spell check, ...).
    /// tabs, activeTab, viewStates, viewModes, and keymap are filled at save.
    pub settings: AppSettings,
    pub keymap: Keymap,
    /// The spell languages of the system, for `spellcheck.languages` null.
    pub default_spell_languages: Vec<String>,
    /// Path keys of the files that a new sheet made in this run (14.3).
    pub created_sheets: Vec<String>,
    /// Paths of closed tabs, newest last (reopen).
    pub closed_paths: Vec<String>,
    /// Ids of tabs in a close.
    pub closing: Vec<String>,
    /// The tabs of `closing` that the user closes (not an agent). An outside change of one of
    /// them goes to the page with the reason "close", so the page asks the user.
    pub closing_by_user: Vec<String>,
    /// The recovery copies that the tabs of their files offer on the recovery bar, by the
    /// path key of the file (3.2, 18.3.2). An open of such a file carries the offer.
    pub recoveries: HashMap<String, UnsavedDoc>,
    /// Words that spellIgnore skips in this session.
    pub spell_ignored: Vec<String>,
    /// The panes of the window. `tabs` keeps the same tabs in the flattened order of the tree.
    pub layout: Layout,
    /// Whether the system is dark, for the "System" theme. The main thread sets it at the
    /// start, from the system's setting where it can be read (the window's theme is not the
    /// system's while it starts, 18.3.8), and on each `ThemeChanged`. No thread asks the window for its theme while it
    /// holds this state: from another thread, that call waits for the main thread, and the
    /// main thread can wait for this state in a window event.
    pub system_dark: bool,
}

impl Shell {
    /// `tabs.tabs` follows the tree, as `tabState.tabs` must.
    pub fn sync_tab_order(&mut self) {
        let order = self.layout.flattened();
        self.tabs.reorder(&order);
    }
}

pub struct App {
    pub handle: AppHandle,
    pub editor: EditorBridge,
    pub spell: crate::spell::SpellService,
    pub web_dialogs: crate::dialogs::WebDialogs,
    /// One choice on a recovery bar at a time, so two never act on one copy.
    recovery_actions: Mutex<()>,
    pub state: Mutex<Shell>,
    /// Keeps the document writes in order. A write holds it for its disk work, which runs
    /// without `state` (write_tab). Taken before `state`, never after it, and never on the
    /// main thread in a window event.
    writes: Mutex<()>,
    pub watcher: Mutex<Option<FileWatcher>>,
    saver: Mutex<Option<Sender<()>>>,
    pub settings_file: PathBuf,
    /// The text of untitled tabs, beside the settings of this instance.
    pub unsaved: UnsavedStore,
    pub documents: PathBuf,
    pub instance: Option<String>,
    /// The version that ran before, on the first run after a version change
    /// (host.updatedFrom, 19.4). None after an install and on later runs.
    pub updated_from: Option<String>,
    /// The version of the last privacy note the user acted on
    /// (host.privacyNoticeSeen, 19.4). The page-only call privacyNoticeSeen sets it.
    pub privacy_notice_seen: Mutex<String>,
    /// The update state of this run (updater.rs, 18.8).
    pub updates: crate::updater::Updates,
    /// Dropped files that wait for the page to name a pane (`fileDropPlace`).
    pending_drop: Mutex<Option<(String, Vec<String>)>>,
    next_drop: std::sync::atomic::AtomicU64,
    pub exiting: AtomicBool,
    /// The test hook holdDiskEvents (debug build, named instance): the watcher's hints are
    /// ignored, so a test can change a file that a tab has not seen.
    pub hold_disk_events: AtomicBool,
    /// The last tabState and windowState sent, so only changes go out (19.4).
    last_tab_state: Mutex<Option<Value>>,
    last_window_state: Mutex<Option<Value>>,
    /// The title bar settings of the Linux desktop.
    pub desktop: Mutex<crate::desktop::DesktopChrome>,
    pub mac_controls: crate::macos_window::ControlInset,
}

/// What to do after a tab removal, outside the lock.
#[derive(PartialEq, Eq)]
pub enum AfterRemove {
    Nothing,
    /// The last tab closed: by the user (exit) or by an agent (a new untitled tab).
    LastTabClosed { by_user: bool },
}

pub fn platform() -> &'static str {
    match std::env::consts::OS {
        "macos" => "macos",
        "windows" => "windows",
        _ => "linux",
    }
}

/// The leaf in the title bar when the user has not chosen (18.3.8): never on macOS, on for Windows, and on Linux it follows the
/// desktop style: off for Yaru, on for Breeze and neutral.
pub fn default_show_logo() -> bool {
    match platform() {
        "macos" => false,
        "windows" => true,
        _ => linux_button_style() != "yaru",
    }
}

/// The button style of the Linux title bar, from `XDG_CURRENT_DESKTOP`.
pub fn linux_button_style() -> &'static str {
    zettelblock_core::desktop::style_for(crate::desktop::current_desktop().as_deref())
}

fn dir_of(path: &str) -> Option<String> {
    Path::new(path).parent().map(|p| p.to_string_lossy().into_owned())
}

impl App {
    pub fn new(
        handle: AppHandle,
        settings: AppSettings,
        settings_file: PathBuf,
        documents: PathBuf,
        instance: Option<String>,
        updated_from: Option<String>,
        privacy_notice_seen: String,
    ) -> Self {
        let keymap = Keymap::new(settings.keymap.as_ref());
        let view_modes = ViewModeStore::from_json(settings.view_modes.as_ref());
        Self {
            handle,
            editor: EditorBridge::default(),
            spell: crate::spell::SpellService::new(),
            web_dialogs: crate::dialogs::WebDialogs::default(),
            recovery_actions: Mutex::new(()),
            state: Mutex::new(Shell {
                tabs: TabStrip::default(),
                disk: DiskSync::default(),
                view_modes,
                settings,
                keymap,
                default_spell_languages: Vec::new(),
                created_sheets: Vec::new(),
                closed_paths: Vec::new(),
                closing: Vec::new(),
                closing_by_user: Vec::new(),
                recoveries: HashMap::new(),
                spell_ignored: Vec::new(),
                layout: Layout::default(),
                system_dark: false,
            }),
            writes: Mutex::new(()),
            watcher: Mutex::new(None),
            saver: Mutex::new(None),
            unsaved: UnsavedStore::beside(&settings_file),
            settings_file,
            documents,
            instance,
            updated_from,
            privacy_notice_seen: Mutex::new(privacy_notice_seen),
            updates: crate::updater::Updates::default(),
            pending_drop: Mutex::new(None),
            next_drop: std::sync::atomic::AtomicU64::new(1),
            exiting: AtomicBool::new(false),
            hold_disk_events: AtomicBool::new(false),
            last_tab_state: Mutex::new(None),
            last_window_state: Mutex::new(None),
            desktop: Mutex::new(crate::desktop::DesktopChrome::from_env()),
            mac_controls: crate::macos_window::ControlInset::default(),
        }
    }

    // ---- tabState and windowState (19.4) ----

    /// Sends the full tab list when it differs from the last one sent.
    pub fn sync_tab_state(&self, st: &Shell) {
        let active = st.tabs.active_id();
        let tabs: Vec<Value> = st.tabs.tabs.iter().map(|t| crate::api::info(t, Some(t.doc_id.as_str()) == active)).collect();
        let message = json!({ "type": "tabState", "tabs": tabs, "activeTabId": active, "layout": st.layout.to_json() });
        let mut last = self.last_tab_state.locked();
        if last.as_ref() != Some(&message) {
            *last = Some(message.clone());
            self.editor.post(message);
        }
    }

    /// After a change of the tree: the flat order, the active tab, the save, and the page.
    pub fn layout_changed(&self, st: &mut Shell) {
        st.sync_tab_order();
        if let Some(showing) = st.layout.active_showing().map(str::to_owned) {
            if st.tabs.active_id() != Some(showing.as_str()) {
                self.activate_locked(st, &showing);
            }
        }
        self.schedule_save();
        self.sync_tab_state(st);
    }

    /// Moves tabs: the first one beside or into the pane, the others after it.
    pub fn place_tabs(&self, ids: &[String], pane_id: &str, side: Option<Side>, index: Option<usize>, focus: bool) -> R<()> {
        let mut st = self.lock();
        let mut target = pane_id.to_owned();
        let mut side = side;
        let mut index = index;
        let mut result = Ok(());
        for id in ids {
            result = st.layout.move_tab(id, &target, side, index, focus);
            if result.is_err() {
                break;
            }
            target = st.layout.pane_of(id).map_or(target, |p| p.id.clone());
            side = None;
            index = index.map(|i| i + 1);
        }
        self.layout_changed(&mut st);
        result
    }

    // ---- Dropped files, with the zones of the panes ----

    /// The drop: the Shell keeps the paths under a drop id, and the page answers
    /// with `fileDropPlace`. A page that does not answer in time (an older page)
    /// gets the files in the active pane.
    pub fn files_dropped(self: &std::sync::Arc<Self>, files: Vec<String>, x: f64, y: f64) {
        let drop_id = {
            let mut pending = self.pending_drop.locked();
            let id = format!("d{}", self.next_drop.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
            *pending = Some((id.clone(), files));
            id
        };
        self.editor.post(json!({ "type": "fileDrag", "phase": "drop", "x": x, "y": y, "dropId": drop_id }));
        let app = self.clone();
        zettelblock_core::sync::spawn("zettelblock-file-drop", move || {
            std::thread::sleep(DROP_ANSWER_TIME);
            app.place_dropped(&drop_id, None, None, None);
        });
    }

    /// `fileDropPlace`: the files of one drop go to one pane, in their order. The first
    /// one shows, and its pane becomes active. No pane: the active pane. A side
    /// that the limit refuses joins the pane instead (the page predicts the limit,
    /// so this is only for a race). False when the drop is gone.
    pub fn place_dropped(&self, drop_id: &str, pane_id: Option<&str>, side: Option<Side>, index: Option<usize>) -> bool {
        let files = {
            let mut pending = self.pending_drop.locked();
            match pending.as_ref() {
                Some((id, _)) if id == drop_id => pending.take().map(|(_, files)| files),
                _ => None,
            }
        };
        let Some(files) = files else { return false };
        // A drop into the active pane replaces an empty untitled tab, as an open does.
        let pane = pane_id.filter(|p| side.is_some() || self.lock().layout.active_pane() != *p);
        let ids = self.open_files(&files, pane.is_none(), &HashMap::new());
        if let Some(pane) = pane {
            if self.place_tabs(&ids, pane, side, index, true).is_err() && side.is_some() {
                let _ = self.place_tabs(&ids, pane, None, index, true);
            }
        }
        if let Some(first) = ids.first() {
            self.activate(first);
        }
        crate::activate_window(&self.handle);
        true
    }

    /// The state of the window for the web layer (19.4, 18.3.8).
    pub fn window_state(&self) -> Value {
        let window = self.handle.get_webview_window("main");
        let flag = |f: &dyn Fn(&tauri::WebviewWindow) -> tauri::Result<bool>| window.as_ref().and_then(|w| f(w).ok()).unwrap_or(false);
        let system_title_bar = platform() == "linux" && self.lock().settings.system_title_bar;
        let desktop = self.desktop.locked().clone();
        let button_layout = match platform() {
            "macos" => json!({ "side": "left", "buttons": [], "style": "neutral" }),
            "windows" => json!({ "side": "right", "buttons": ["minimize", "maximize", "close"], "style": "windows" }),
            // The side, the order, and the style of the desktop (18.3.8).
            _ => json!({ "side": desktop.layout.side, "buttons": desktop.layout.buttons, "style": desktop.style }),
        };
        let linux = platform() == "linux";
        json!({
            "type": "windowState",
            "maximized": flag(&|w| w.is_maximized()),
            "fullscreen": flag(&|w| w.is_fullscreen()),
            "focused": flag(&|w| w.is_focused()),
            "tiled": linux && desktop.tiled,
            "titleBar": if system_title_bar { "system" } else { "custom" },
            "insetLeft": if platform() == "macos" { self.mac_controls.width(flag(&|w| w.is_fullscreen())) } else { 0 },
            "buttonLayout": button_layout,
            "doubleClick": if linux { desktop.double_click } else { "maximize" },
            "accentColor": if linux { json!(desktop.accent) } else { Value::Null },
            "edgeResize": platform() == "linux" && !system_title_bar,
        })
    }

    /// Sends windowState when it changed.
    pub fn sync_window_state(&self) {
        let message = self.window_state();
        let mut last = self.last_window_state.locked();
        if last.as_ref() != Some(&message) {
            *last = Some(message.clone());
            self.editor.post(message);
        }
    }

    pub fn lock(&self) -> std::sync::MutexGuard<'_, Shell> {
        self.state.locked()
    }

    /// The order of the document writes. Take it before `lock`, never while holding it.
    pub fn writes(&self) -> MutexGuard<'_, ()> {
        self.writes.locked()
    }

    /// Writes the text of a tab in the three steps of DiskSync: the plan with the state,
    /// the disk work without it, so a slow disk, a network share or a cloud folder never
    /// holds up the window, then the result with the state again. The caller holds no lock.
    /// None when the tab closed.
    pub fn write_tab(&self, id: &str, plan: impl FnOnce(&mut DocumentTab) -> Plan) -> Option<WriteDone> {
        let writes = self.writes();
        self.write_tab_with(&writes, id, plan)
    }

    /// `write_tab` for a caller that holds the writes lock for more work around the write.
    pub fn write_tab_with(&self, _writes: &MutexGuard<'_, ()>, id: &str, plan: impl FnOnce(&mut DocumentTab) -> Plan) -> Option<WriteDone> {
        let plan = plan(self.lock().tabs.find_by_id_mut(id)?);
        let plan = match plan {
            Plan::Ready(done) => return Some(done),
            Plan::Write(plan) => plan,
        };
        let result = plan.run();
        let mut st = self.lock();
        let tab = st.tabs.find_by_id_mut(id)?;
        let mut done = DiskSync::finish_write(tab, plan, result);
        // An outside change goes to the page now, with the version it moved (post_external).
        if matches!(done.effect, Some(SyncEffect::External { .. })) {
            self.post_external(&st, done.effect.take().expect("an external"));
        }
        Some(done)
    }

    // ---- Settings save ----

    /// Starts the debounced saver thread.
    pub fn start_saver(self: &std::sync::Arc<Self>) {
        let (tx, rx) = mpsc::channel::<()>();
        *self.saver.locked() = Some(tx);
        let app = self.clone();
        std::thread::Builder::new()
            .name("zettelblock-settings".into())
            .spawn(move || {
                while rx.recv().is_ok() {
                    // Wait until no new change comes for the debounce time.
                    while rx.recv_timeout(SAVE_DEBOUNCE).is_ok() {}
                    app.save_now();
                }
            })
            .expect("the settings thread starts");
    }

    pub fn schedule_save(&self) {
        if let Some(tx) = &*self.saver.locked() {
            let _ = tx.send(());
        }
    }

    /// The settings as settings.json holds them, with the tabs and view states.
    pub fn snapshot(st: &Shell) -> AppSettings {
        let mut s = st.settings.clone();
        s.tabs = st.tabs.tabs.iter().filter_map(DocumentTab::session_ref).collect();
        s.active_tab = st.tabs.active().and_then(DocumentTab::session_ref);
        s.windows = st.layout.to_saved(&|id| st.tabs.find_by_id(id).and_then(DocumentTab::session_ref)).map(|layout| vec![json!({ "layout": layout })]);
        let mut states = Map::new();
        let mut seen: Vec<String> = Vec::new();
        for tab in &st.tabs.tabs {
            if let (Some(name), Some(state)) = (tab.session_ref(), &tab.view_state) {
                let key = path_key(&name);
                if !seen.contains(&key) {
                    seen.push(key);
                    states.insert(name, Value::Object(state.clone()));
                }
            }
        }
        s.view_states = Some(states);
        s.view_modes = st.view_modes.snapshot().as_object().cloned();
        s.keymap = st.keymap.to_json().as_object().cloned();
        s
    }

    pub fn save_now(&self) {
        let snapshot = {
            let st = self.lock();
            let mut snapshot = Self::snapshot(&st);
            // The colour of the window at the next start (18.3.8).
            snapshot.remember_window_mode(self.is_dark(&st));
            snapshot
        };
        if let Err(e) = settings::save(&self.settings_file, &snapshot) {
            log::warn!("Cannot save settings: {e}");
        }
    }

    // ---- Messages to the editor ----

    pub fn is_dark(&self, st: &Shell) -> bool {
        match st.settings.theme.as_str() {
            "light" => false,
            "dark" => true,
            // Linux: the portal color-scheme first (18.3.8), else the system theme of Tauri.
            _ => self.desktop_dark().unwrap_or(st.system_dark),
        }
    }

    pub fn host_message(&self) -> Value {
        json!({
            "type": "host",
            "platform": platform(),
            "version": env!("CARGO_PKG_VERSION"),
            "fileUrlBase": FILE_BASE,
            "instance": self.instance,
            "locale": crate::spell::system_locale(),
            "updatedFrom": self.updated_from,
            "privacyNoticeSeen": *self.privacy_notice_seen.locked(),
            // The save protocol (6.2): written and writeFailed come, so the page
            // moves its merge base only on an ack.
            "writeAcks": true,
        })
    }

    /// Sets the UI language of the Shell from the setting and the system
    /// language (20.2), and builds the macOS menu bar again in it. The page
    /// follows the same setting through settingsChanged.
    pub fn apply_language(&self, st: &Shell) {
        let lang = zettelblock_core::i18n::resolve(&st.settings.language, crate::spell::system_locale().as_deref());
        if lang != zettelblock_core::i18n::language() {
            zettelblock_core::i18n::set_language(lang);
            crate::menu_bar::install(&self.handle, &st.keymap);
        }
    }

    pub fn theme_message(&self, st: &Shell) -> Value {
        json!({ "type": "theme", "mode": if self.is_dark(st) { "dark" } else { "light" }, "name": st.settings.theme_name })
    }

    /// The editor settings (11.3). The zoom goes here: the page scales only the
    /// document content with it, and the web view stays at 100 %.
    pub fn settings_message(st: &Shell) -> Value {
        let s = &st.settings;
        json!({
            "type": "settings",
            "spellcheck": s.spellcheck.enabled,
            "colors": colors_json(&s.colors),
            "flashSeconds": s.flash_seconds,
            "formatToolbar": s.format_toolbar,
            "zoom": s.zoom,
        })
    }

    pub fn layout_message(st: &Shell) -> Value {
        json!({ "type": "layout", "contentWidth": st.settings.content_width })
    }

    /// The spell languages in use: the chosen ones, else the system defaults.
    pub fn spell_languages(st: &Shell) -> Vec<String> {
        st.settings.spellcheck.languages.clone().unwrap_or_else(|| st.default_spell_languages.clone())
    }

    /// The getSettings object (11.6, 19.4).
    pub fn settings_json(&self, st: &Shell) -> Value {
        let s = &st.settings;
        json!({
            "mode": s.theme,
            "name": s.theme_name,
            "colors": colors_json(&s.colors),
            "zoom": s.zoom,
            "spellcheck": { "enabled": s.spellcheck.enabled, "languages": Self::spell_languages(st), "words": s.spellcheck.words },
            "showLogo": s.show_logo.unwrap_or_else(default_show_logo),
            "flashSeconds": s.flash_seconds,
            "formatToolbar": s.format_toolbar,
            "lineNumbers": s.line_numbers,
            "wordCount": s.word_count,
            "renderHtml": s.render_html,
            "whatsNew": s.whats_new,
            "language": s.language,
            "contentWidth": s.content_width,
            "keymap": st.keymap.to_json(),
            "newSheet": { "location": s.new_sheet.location, "folder": s.new_sheet.effective_folder(&self.documents).to_string_lossy() },
            "systemTitleBar": s.system_title_bar,
            "updateMode": s.update_mode,
            // Read-only for agents (18.8): no method installs an update or changes the mode.
            // The version of tauri.conf.json: the one the updater compares.
            "version": self.handle.package_info().version.to_string(),
            "update": crate::updater::agent_view(self),
            // Read-only for agents (8.2): only setAgentPermissions of the page changes them.
            "agentPermissions": zettelblock_core::permissions::normalize(s.agent_permissions.as_ref()),
        })
    }

    pub fn settings_changed_message(&self, st: &Shell) -> Value {
        let mut v = self.settings_json(st);
        v["type"] = json!("settingsChanged");
        v
    }

    /// host, theme, settings, keymap, layout, settingsChanged (start and reload).
    pub fn send_all(&self) {
        self.editor.post(self.host_message());
        // The page may have reloaded: send the window and tab state again.
        *self.last_window_state.locked() = None;
        *self.last_tab_state.locked() = None;
        self.sync_window_state();
        // Before the settings: the page words the update choices by canInstall, so it has the
        // update state when it first draws them. message() takes the state lock itself.
        self.editor.post(crate::updater::message(self));
        let st = self.lock();
        self.editor.post(self.theme_message(&st));
        self.editor.post(Self::settings_message(&st));
        self.editor.post(st.keymap.to_editor_message());
        self.editor.post(Self::layout_message(&st));
        self.editor.post(self.settings_changed_message(&st));
        self.sync_tab_state(&st);
    }

    /// The system's light or dark mode, from the window's theme event or read again: the "System"
    /// theme follows a change.
    pub fn set_system_dark(&self, st: &mut Shell, dark: bool) {
        let send = zettelblock_core::theme_colours::system_mode_sends_theme(st.system_dark, dark, &st.settings.theme);
        st.system_dark = dark;
        if send {
            self.theme_changed(st);
        }
    }

    /// A theme change (always sends, as ThemeService.Changed).
    pub fn theme_changed(&self, st: &Shell) {
        self.editor.post(self.theme_message(st));
        self.editor.post(self.settings_changed_message(st));
        self.schedule_save();
    }

    /// A preference change: save and settingsChanged.
    pub fn prefs_changed(&self, st: &Shell) {
        self.schedule_save();
        self.editor.post(self.settings_changed_message(st));
    }

    // ---- Network places that open documents allow (11.7) ----

    /// The guard callback: a place is allowed when an open tab is on it.
    pub fn allow_fn(&self) -> impl Fn(&NetworkPlace) -> bool + use<> {
        let paths: Vec<String> = self.lock().tabs.tabs.iter().filter_map(|t| t.path.clone()).collect();
        move |place: &NetworkPlace| match place {
            NetworkPlace::Share(root) => paths.iter().any(|p| path_key(p).starts_with(&path_key(root))),
            NetworkPlace::Device(dev) => {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::MetadataExt;
                    paths.iter().any(|p| std::fs::metadata(p).is_ok_and(|m| m.dev() == *dev))
                }
                #[cfg(not(unix))]
                {
                    let _ = dev;
                    false
                }
            }
        }
    }

    // ---- Open and new ----

    fn open_message(tab: &DocumentTab, text: &str, recovery: Option<Value>) -> Value {
        let mut m = json!({
            "type": "open",
            "docId": tab.doc_id,
            "text": text,
            "path": tab.path,
            "dir": tab.path.as_deref().and_then(dir_of),
            "mode": tab.mode,
            "fileType": file_types::file_type_of(tab.path.as_deref()),
            "tooLarge": tab.too_large,
            // The version of the disk text: 0 for a new tab, and after a reload the current one.
            "version": tab.disk_version,
        });
        if let Some(state) = &tab.view_state {
            m["viewState"] = Value::Object(state.clone());
        }
        if let Some(recovery) = recovery {
            m["recovery"] = recovery;
        }
        m
    }

    fn mode_message(tab: &DocumentTab) -> Value {
        json!({ "type": "mode", "docId": tab.doc_id, "mode": tab.mode, "fileType": file_types::file_type_of(tab.path.as_deref()), "tooLarge": tab.too_large })
    }

    /// Sets the shown mode from the requested mode and the text length.
    /// Returns true when the mode or tooLarge changed.
    fn set_effective_mode(tab: &mut DocumentTab, requested: &str) -> bool {
        let (mode, too_large) = file_types::effective(requested, tab.text_len);
        let changed = mode != tab.mode || too_large != tab.too_large;
        tab.mode = mode.to_owned();
        tab.too_large = too_large;
        changed
    }

    /// The full path of a path text, or an error.
    pub fn full(path: &str) -> R<String> {
        if !settings::is_fully_qualified(path) {
            return Err(format!("The path must be absolute: \"{path}\".").into());
        }
        paths::full_path(path).ok_or_else(|| format!("The path must be absolute: \"{path}\".").into())
    }

    /// Opens a file in a tab, or returns the tab that has it (3.1).
    pub fn open_file(&self, path: &str, activate: bool, view_state: Option<Map<String, Value>>, mode: Option<&str>) -> R<String> {
        let path = Self::full(path)?;
        if let Some(m) = mode {
            if let Some(error) = file_types::check_mode(Some(&path), Some(m)) {
                return Err(error.into());
            }
        }
        // A file that is open already needs no read.
        if self.lock().tabs.find_by_path(&path).is_none() {
            // The read runs without the state, so a slow disk never holds up the window.
            let content = document_file::read(Path::new(&path)).map_err(|e| ShellError::from(&e))?;
            let len = std::fs::metadata(&path).ok().map(|m| m.len());
            return self.open_read(&path, content, len, activate, view_state, mode);
        }
        let mut st = self.lock();
        match st.tabs.find_by_path(&path).map(|t| t.doc_id.clone()) {
            Some(existing) => self.show_open(&mut st, existing, activate, mode),
            // It closed meanwhile: open it as a new tab. The second call reads the file and
            // makes the tab. It comes back here only if the file opens and closes once more
            // during that read, so in practice the second call is the last.
            None => {
                drop(st);
                self.open_file(&path, activate, view_state, mode)
            }
        }
    }

    /// The tab of a file that is open already: its view mode and the focus.
    fn show_open(&self, st: &mut Shell, existing: String, activate: bool, mode: Option<&str>) -> R<String> {
        if let Some(m) = mode {
            self.set_view_mode_locked(st, &existing, m)?;
        }
        if activate {
            self.activate_locked(st, &existing);
        }
        Ok(existing)
    }

    /// Makes the tab of a file that `open_file` read.
    fn open_read(&self, path: &str, content: document_file::FileContent, len: Option<u64>, activate: bool, view_state: Option<Map<String, Value>>, mode: Option<&str>) -> R<String> {
        let path = path.to_owned();
        let mut st = self.lock();
        // Another open of the same file came first, during the read.
        if let Some(existing) = st.tabs.find_by_path(&path).map(|t| t.doc_id.clone()) {
            return self.show_open(&mut st, existing, activate, mode);
        }
        let placeholder = match st.tabs.tabs.as_slice() {
            [only] if only.is_empty_untitled() => Some(only.doc_id.clone()),
            _ => None,
        };
        let mut tab = st.tabs.create_tab(Some(path.clone()));
        tab.known_len = len;
        let text = DiskSync::apply_loaded(&mut tab, content);
        // The table sizes of the last close of this file, when no view state came with
        // the open. Either way the entry goes: the open tab owns the sizes now.
        let closed = st.settings.closed_tables.as_mut().and_then(|store| zettelblock_core::closed_tables::take(store, &path));
        if st.settings.closed_tables.as_ref().is_some_and(Map::is_empty) {
            st.settings.closed_tables = None;
        }
        tab.view_state = view_state.or(closed);
        if let Some(m) = mode {
            if st.view_modes.record(Some(&path), Some(m)) {
                self.schedule_save();
            }
        }
        let requested = mode.map_or_else(|| st.view_modes.mode_for(Some(&path)), str::to_owned);
        Self::set_effective_mode(&mut tab, &requested);
        let id = tab.doc_id.clone();
        self.editor.post(Self::open_message(&tab, &text, Self::offer_of(&st, Some(&path))));
        st.tabs.insert(tab, None);
        st.layout.add_tab(&id);
        st.sync_tab_order();
        if let Some(w) = self.watcher.locked().as_mut() {
            w.watch(&path);
        }
        if activate || st.tabs.active_id().is_none() {
            self.activate_locked(&mut st, &id);
        }
        if let (Some(p), true) = (placeholder, activate) {
            self.remove_locked(&mut st, &p, false);
        }
        self.schedule_save();
        self.sync_tab_state(&st);
        Ok(id)
    }

    /// Opens files for the user. A file that cannot be opened is skipped, and the reason goes to the log.
    /// A file that is too large or not text also gets a message, because the user chose it.
    pub fn open_files(&self, paths: &[String], activate: bool, view_states: &HashMap<String, Map<String, Value>>) -> Vec<String> {
        let mut opened = Vec::new();
        let mut refused = Vec::new();
        for path in paths {
            let state = view_states.iter().find(|(k, _)| same_path(k, path)).map(|(_, v)| v.clone());
            match self.open_file(path, activate, state, None) {
                Ok(id) => opened.push(id),
                Err(e) => {
                    log::warn!("Cannot open {path}: {e}");
                    if user_sees_refusal(&e) {
                        refused.push(zettelblock_core::i18n::localize_error(&e));
                    }
                }
            }
        }
        if !refused.is_empty() {
            // A dialog blocks, so it gets its own thread.
            if let Some(app) = self.handle.try_state::<std::sync::Arc<App>>() {
                let app = app.inner().clone();
                zettelblock_core::sync::spawn("zettelblock-message", move || crate::dialogs::show_error(&app, &zettelblock_core::i18n::t("native.dialogs.cannot_open"), &refused.join("\n\n")));
            }
        }
        opened
    }

    // ---- The text of untitled tabs (3.2) ----

    /// Keeps the text of an untitled tab in the state folder. Empty text leaves
    /// nothing behind. A failed write keeps the last good copy and shows in the
    /// tab. The log never gets the text.
    pub fn store_unsaved(&self, st: &mut Shell, id: &str, text: &str) {
        let Some(tab) = st.tabs.find_by_id_mut(id).filter(|t| t.is_untitled()) else { return };
        let text = document_file::to_lf(text);
        tab.text_len = utf16_len(&text);
        tab.last_sent = Some(text.clone().into_owned());
        // A restored tab has its stored text as the page's base, so the page calls an emptied tab dirty.
        tab.is_dirty = !text.is_empty();
        tab.had_text |= !text.is_empty();
        if text.is_empty() {
            if let Some(key) = tab.unsaved_key.take() {
                if let Err(e) = self.unsaved.delete(&key) {
                    log::warn!("Cannot delete the unsaved copy {key}: {e}");
                }
                self.schedule_save();
            }
            return;
        }
        let new = tab.unsaved_key.is_none();
        let key = tab.unsaved_key.get_or_insert_with(unsaved::new_key).clone();
        let doc = UnsavedDoc { key: key.clone(), name: tab.untitled_name.clone(), mode: tab.mode.clone(), text: text.into_owned(), recovered_from: tab.recovered_from.clone(), base: None, cause: None };
        match self.unsaved.write(&doc) {
            Ok(()) => tab.save_error = None,
            Err(e) => {
                log::warn!("Cannot store the unsaved copy {key}: {e}");
                tab.save_error = Some((&e).into());
            }
        }
        if new {
            // The session now names this tab, for its place and its pane.
            self.schedule_save();
        }
    }

    /// Keeps the text of a file tab that cannot reach its file (deleted, the write failed, or
    /// another program changed it) as a recovery copy, with its cause and its base. At the next
    /// start the tab of the file offers it on its recovery bar, or, when the file is gone, it
    /// comes back as its own untitled tab (`prepare_unsaved`). The log gets the path, never the
    /// text.
    pub fn store_recovery(&self, path: &str, mode: &str, text: &str, base: Option<String>, cause: RecoveryCause) -> bool {
        let text = document_file::to_lf(text);
        if text.is_empty() {
            return false;
        }
        let stem = Path::new(path).file_stem().map_or_else(|| path.to_owned(), |s| s.to_string_lossy().into_owned());
        let doc = UnsavedDoc { key: unsaved::new_key(), name: stem, mode: mode.to_owned(), text: text.into_owned(), recovered_from: Some(path.to_owned()), base, cause: Some(cause) };
        match self.unsaved.write(&doc) {
            Ok(()) => {
                log::warn!("Kept the text of {path} as a recovery copy: the file did not get it.");
                true
            }
            Err(e) => {
                log::warn!("Cannot keep the text of {path} as a recovery copy: {e}");
                false
            }
        }
    }

    /// Ends the stored copy: the text has a real file, or the user does not want it.
    fn delete_unsaved(&self, tab: &mut DocumentTab) {
        if let Some(key) = tab.unsaved_key.take() {
            if let Err(e) = self.unsaved.delete(&key) {
                log::warn!("Cannot delete the unsaved copy {key}: {e}");
            }
        }
    }

    /// Loads the stored copies before the tabs of the session open (3.2, 18.3.2). The newest
    /// offer of each file that exists goes into the state, so the open of that file carries its
    /// recovery bar. Every other copy comes back as an untitled tab through `restore_unsaved`,
    /// and an offer that becomes one is written again first, without its cause. Returns the
    /// files of the offers, which open too, and the copies for `restore_unsaved`. The disk work
    /// runs without the state.
    pub fn prepare_unsaved(&self) -> (Vec<String>, Vec<UnsavedDoc>) {
        let (docs, bad) = self.unsaved.load_all();
        for name in bad {
            log::warn!("Cannot read the unsaved copy {name}. It stays in the folder.");
        }
        let plan = unsaved::plan_start(docs, |file| Path::new(file).is_file());
        let mut tabs = Vec::new();
        for (doc, write) in plan.tabs {
            // A failed write leaves the old copy, and the next start plans it again.
            if write && let Err(e) = self.unsaved.write(&doc) {
                log::warn!("Cannot store the copy {} as an untitled tab: {e}", doc.key);
            }
            tabs.push(doc);
        }
        let files: Vec<String> = plan.offers.iter().filter_map(|d| d.recovered_from.clone()).collect();
        let mut st = self.lock();
        for doc in plan.offers {
            st.recoveries.insert(path_key(doc.recovered_from.as_deref().unwrap_or_default()), doc);
        }
        (files, tabs)
    }

    /// Brings back the untitled tabs of the state folder, with their text, name and
    /// view. Each one joins the active pane, and `restore_tabs` then puts it in its place.
    pub fn restore_unsaved(&self, docs: Vec<UnsavedDoc>, view_states: &HashMap<String, Map<String, Value>>) {
        for doc in docs {
            let view_state = view_states.get(&unsaved::tab_ref(&doc.key)).cloned();
            let mut st = self.lock();
            self.insert_unsaved_locked(&mut st, doc, view_state, false);
        }
    }

    /// Opens an untitled tab with a stored copy, and returns its id.
    fn insert_unsaved_locked(&self, st: &mut Shell, doc: UnsavedDoc, view_state: Option<Map<String, Value>>, activate: bool) -> String {
        let mut tab = st.tabs.create_tab(None);
        tab.untitled_name = doc.name;
        tab.text_len = utf16_len(&doc.text);
        tab.view_state = view_state;
        tab.last_sent = Some(doc.text.clone());
        tab.unsaved_key = Some(doc.key);
        tab.had_text = true;
        tab.recovered_from = doc.recovered_from;
        Self::set_effective_mode(&mut tab, &doc.mode);
        let id = tab.doc_id.clone();
        self.editor.post(Self::open_message(&tab, &doc.text, None));
        st.tabs.insert(tab, None);
        st.layout.add_tab(&id);
        st.sync_tab_order();
        if activate || st.tabs.active_id().is_none() {
            self.activate_locked(st, &id);
        }
        self.sync_tab_state(st);
        id
    }

    /// The offer of a file for its open message: the kept text and why it was kept.
    fn offer_of(st: &Shell, path: Option<&str>) -> Option<Value> {
        let doc = st.recoveries.get(&path_key(path?))?;
        Some(json!({ "text": doc.text, "cause": doc.cause }))
    }

    /// An offer whose file did not open at the start (it became too large to read, or went
    /// away since) gets its own tab, so its text is never left without a place.
    pub fn separate_unopened_offers(&self) {
        let keys: Vec<String> = {
            let st = self.lock();
            let open: Vec<String> = st.tabs.tabs.iter().filter_map(|t| t.path.as_deref().map(path_key)).collect();
            st.recoveries.keys().filter(|k| !open.contains(k)).cloned().collect()
        };
        for key in keys {
            if let Err(e) = self.move_offer_to_tab(&key, false) {
                log::warn!("Cannot give a kept copy its own tab: {e}");
            }
        }
    }

    /// The user's choice on the recovery bar of a file tab (`recoveryAction`, 3.2):
    /// `openSeparately` moves the copy into its own untitled tab, and `discard` deletes it,
    /// which the page does only after its question. Nothing else ends an offer, and only
    /// `discard` deletes a copy. The page then gets `recoveryDone`.
    pub fn recovery_action(&self, id: &str, action: &str) -> R<()> {
        let _one = self.recovery_actions.locked();
        let (key, copy) = {
            let st = self.lock();
            let tab = st.tabs.find_by_id(id).ok_or_else(tab_closed)?;
            let key = tab.path.as_deref().map(path_key).unwrap_or_default();
            let copy = st.recoveries.get(&key).map(|d| d.key.clone()).ok_or("The tab has no kept edits.")?;
            (key, copy)
        };
        match action {
            "openSeparately" => {
                self.move_offer_to_tab(&key, true)?;
            }
            "discard" => {
                self.unsaved.delete(&copy).map_err(|e| ShellError::from(&e))?;
                self.lock().recoveries.remove(&key);
            }
            _ => return Err("Parameter action must be openSeparately or discard.".into()),
        }
        self.editor.post(json!({ "type": "recoveryDone", "docId": id }));
        Ok(())
    }

    /// Moves the offer of a file into its own untitled tab, named recovered_ and the name of
    /// the file. The stored copy is written again in place first, without its cause, and the
    /// tab opens after that. So a failed write changes nothing, and a crash between the two
    /// leaves a copy that the next start opens as that tab. The copy is never deleted here.
    fn move_offer_to_tab(&self, key: &str, activate: bool) -> R<String> {
        let (doc, name) = {
            let st = self.lock();
            let doc = st.recoveries.get(key).cloned().ok_or("The tab has no kept edits.")?;
            let taken: Vec<&str> = st.tabs.tabs.iter().filter(|t| t.is_untitled()).map(|t| t.untitled_name.as_str()).collect();
            let name = unsaved::recovered_name(doc.recovered_from.as_deref().unwrap_or_default(), |n| taken.contains(&n));
            (doc, name)
        };
        let separate = doc.into_separate(name);
        self.unsaved.write(&separate).map_err(|e| ShellError::from(&e))?;
        let mut st = self.lock();
        st.recoveries.remove(key);
        Ok(self.insert_unsaved_locked(&mut st, separate, None, activate))
    }

    /// The offer of a file follows its tab to a new path (a rename, Save As).
    fn follow_offer(st: &mut Shell, old: &str, new: &str) {
        if let Some(doc) = st.recoveries.remove(&path_key(old)) {
            st.recoveries.insert(path_key(new), doc);
        }
    }

    /// A new in-memory untitled tab.
    pub fn new_tab(&self, activate: bool) -> String {
        let mut st = self.lock();
        self.new_tab_locked(&mut st, activate)
    }

    fn new_tab_locked(&self, st: &mut Shell, activate: bool) -> String {
        let mut tab = st.tabs.create_tab(None);
        tab.last_sent = Some(String::new());
        Self::set_effective_mode(&mut tab, file_types::default_mode(None));
        let id = tab.doc_id.clone();
        self.editor.post(Self::open_message(&tab, "", None));
        st.tabs.insert(tab, None);
        st.layout.add_tab(&id);
        st.sync_tab_order();
        if activate || st.tabs.active_id().is_none() {
            self.activate_locked(st, &id);
        }
        self.schedule_save();
        self.sync_tab_state(st);
        id
    }

    /// Creates an empty file. False when it exists. Never overwrites.
    pub(crate) fn create_empty_file(path: &str) -> std::io::Result<bool> {
        match OpenOptions::new().write(true).create_new(true).open(path) {
            Ok(_) => Ok(true),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
            Err(e) => Err(e),
        }
    }

    fn new_sheet_folder(&self, st: &Shell) -> PathBuf {
        let s = &st.settings.new_sheet;
        if s.location == NEW_SHEET_CURRENT_FOLDER {
            if let Some(folder) = st.tabs.active().and_then(|t| t.folder()).filter(|f| Path::new(f).is_dir()) {
                return PathBuf::from(folder);
            }
        }
        s.effective_folder(&self.documents)
    }

    /// A new sheet in the folder of the setting (14.1). Failure: an untitled tab. `activate`: the
    /// new tab becomes the active tab.
    fn new_sheet_in_folder(&self, activate: bool) -> String {
        let folder = self.new_sheet_folder(&self.lock());
        let made = (|| -> R<String> {
            std::fs::create_dir_all(&folder).map_err(|e| ShellError::from(&e))?;
            for n in 1..1000 {
                // The name in the UI language, such as "Unbenannt 2.md" in German.
                let name = format!("{}.md", zettelblock_core::i18n::untitled_name(n));
                let path = folder.join(name).to_string_lossy().into_owned();
                if Path::new(&path).exists() || self.lock().tabs.find_by_path(&path).is_some() {
                    continue;
                }
                if !Self::create_empty_file(&path).map_err(|e| ShellError::from(&e))? {
                    continue;
                }
                self.lock().created_sheets.push(path_key(&path));
                return self.open_file(&path, activate, None, None);
            }
            Err("No free name from Untitled.md to Untitled 999.md.".into())
        })();
        made.unwrap_or_else(|e| {
            log::warn!("Cannot create a new sheet in {}: {e}. The tab stays untitled.", folder.display());
            self.new_tab(activate)
        })
    }

    /// The user's new sheet (Ctrl+N). With "ask" it gives an untitled tab, and the user picks
    /// the place at the first save.
    pub fn new_sheet(&self) -> String {
        if self.lock().settings.new_sheet.location == NEW_SHEET_ASK {
            return self.new_tab(true);
        }
        self.new_sheet_in_folder(true)
    }

    /// The pipe "new": with a path, that file, else the setting ("ask" gives an untitled tab).
    /// `activate`: the new tab becomes the active tab, else it waits in the background.
    pub fn new_sheet_for_agent(&self, path: Option<&str>, activate: bool) -> R<String> {
        if let Some(path) = path {
            let path = Self::full(path)?;
            if Path::new(&path).exists() {
                return Err(format!("{path} already exists. Use open to show it.").into());
            }
            if let Some(dir) = Path::new(&path).parent() {
                std::fs::create_dir_all(dir).map_err(|e| ShellError::from(&e))?;
            }
            Self::create_empty_file(&path).map_err(|e| ShellError::from(&e))?;
            return self.open_file(&path, activate, None, None);
        }
        if self.lock().settings.new_sheet.location == NEW_SHEET_ASK {
            return Ok(self.new_tab(activate));
        }
        Ok(self.new_sheet_in_folder(activate))
    }

    // ---- Activation and order ----

    pub fn activate_locked(&self, st: &mut Shell, id: &str) {
        if st.tabs.find_by_id(id).is_none() {
            return;
        }
        st.tabs.set_active(Some(id));
        st.layout.show(id);
        self.editor.post(json!({ "type": "show", "docId": id }));
        self.schedule_save();
        self.sync_tab_state(st);
    }

    pub fn activate(&self, id: &str) {
        let mut st = self.lock();
        self.activate_locked(&mut st, id);
    }

    pub fn activate_index(&self, index: Option<usize>) {
        let mut st = self.lock();
        let n = st.tabs.len();
        if n == 0 {
            return;
        }
        let i = index.filter(|&i| i < n).unwrap_or(n - 1);
        let id = st.tabs.tabs[i].doc_id.clone();
        self.activate_locked(&mut st, &id);
    }

    pub fn activate_relative(&self, delta: isize) {
        let mut st = self.lock();
        let n = st.tabs.len() as isize;
        if n == 0 {
            return;
        }
        let current = st.tabs.active_id().and_then(|id| st.tabs.index_of(id)).unwrap_or(0) as isize;
        let id = st.tabs.tabs[((current + delta) % n + n) as usize % n as usize].doc_id.clone();
        self.activate_locked(&mut st, &id);
    }

    // ---- View modes (17) ----

    pub fn set_view_mode_locked(&self, st: &mut Shell, id: &str, mode: &str) -> R<()> {
        let path = st.tabs.find_by_id(id).ok_or_else(|| no_such_tab(id))?.path.clone();
        if let Some(error) = file_types::check_mode(path.as_deref(), Some(mode)) {
            return Err(error.into());
        }
        if path.is_some() && st.view_modes.record(path.as_deref(), Some(mode)) {
            self.schedule_save();
        }
        let tab = st.tabs.find_by_id_mut(id).expect("checked above");
        if Self::set_effective_mode(tab, mode) {
            self.editor.post(Self::mode_message(tab));
            // The copy of an untitled tab holds its mode.
            if tab.unsaved_key.is_some() {
                let text = tab.last_sent.clone().unwrap_or_default();
                self.store_unsaved(st, id, &text);
            }
        }
        self.sync_tab_state(st);
        Ok(())
    }

    pub fn set_view_mode(&self, id: &str, mode: &str) -> R<()> {
        let mut st = self.lock();
        self.set_view_mode_locked(&mut st, id, mode)
    }

    /// After a rename or Save As to a new extension: the default mode of the new extension.
    fn follow_extension(&self, tab: &mut DocumentTab, old_path: Option<&str>, new_path: &str) {
        if file_types::same_extension(old_path, Some(new_path)) {
            return;
        }
        let mode = ViewModeStore::mode_after_move(old_path, new_path, &tab.mode);
        Self::set_effective_mode(tab, &mode);
        self.editor.post(Self::mode_message(tab));
    }

    // ---- Editor helpers ----

    /// Sends a pending autosave, then reads the text (LF).
    pub fn flush_and_read(&self, id: &str, timeout: Duration) -> R<String> {
        if !self.editor.wait_until_ready(timeout) {
            return Err(crate::editor::not_loaded());
        }
        self.editor.request(id, "flush", None, timeout)?;
        let result = self.editor.request(id, "read", None, timeout)?;
        Ok(document_file::to_lf(result.get("text").and_then(Value::as_str).unwrap_or("")).into_owned())
    }

    pub fn try_flush_and_read(&self, id: &str, timeout: Duration) -> Option<String> {
        self.flush_and_read(id, timeout).map_err(|e| log::info!("Flush and read failed for {id}: {e}")).ok()
    }

    // ---- Save ----

    /// Saves a tab. An untitled tab has no path yet: an interactive save is not done, and a
    /// save for an agent fails with a message that asks for a path. A file that another
    /// program changed, when the tab has not shown that change, is not written: the change
    /// goes to the editor first, and a save for an agent fails with a message that says so.
    pub fn save(&self, id: &str, interactive: bool) -> R<Outcome> {
        if self.lock().tabs.find_by_id(id).ok_or_else(|| no_such_tab(id))?.is_untitled() {
            return if interactive { Ok(Outcome::NotDone) } else { Err("The tab has no file yet. Give a path to save it.".into()) };
        }
        let seen = self.disk_version(id);
        let text = if interactive {
            match self.try_flush_and_read(id, SAVE_TIMEOUT) {
                Some(t) => t,
                None => return Ok(Outcome::NotDone),
            }
        } else {
            self.flush_and_read(id, SAVE_TIMEOUT)?
        };
        let done = self.write_tab(id, |tab| DiskSync::plan_ensure(tab, &text, seen)).ok_or_else(tab_closed)?;
        if done.changed_on_disk() {
            // The change went to the page before this reply (post_external), so the page merges it
            // before it reads the reply of its call.
            return if interactive { Ok(Outcome::ChangedOnDisk) } else { Err(disk_sync::save_changed_on_disk()) };
        }
        let mut st = self.lock();
        let tab = st.tabs.find_by_id_mut(id).ok_or_else(tab_closed)?;
        if done.ok {
            tab.is_dirty = false;
            self.sync_tab_state(&st);
            return Ok(Outcome::Done);
        }
        let error = tab.save_error.clone().unwrap_or_else(write_failed);
        if interactive { Ok(Outcome::NotDone) } else { Err(error) }
    }

    /// Writes a tab to a new path and moves the tab to it (Save As without a dialog).
    pub fn save_as(&self, id: &str, target: &str, known_text: Option<String>) -> R<()> {
        let text = match known_text {
            Some(t) => t,
            None => self.flush_and_read(id, SAVE_TIMEOUT)?,
        };
        let path = Self::full(target)?;
        // The write and the move of the tab go together, so no other write comes between.
        let _writes = self.writes();
        let mut st = self.lock();
        if st.tabs.find_by_path(&path).is_some_and(|t| t.doc_id != id) {
            return Err(open_in_another_tab(&path));
        }
        if let Some(dir) = Path::new(&path).parent() {
            std::fs::create_dir_all(dir).map_err(|e| ShellError::from(&e))?;
        }
        let tab = st.tabs.find_by_id_mut(id).ok_or_else(tab_closed)?;
        let old_path = tab.path.clone();
        let format = if tab.is_untitled() { FileFormat::NEW_FILE } else { tab.format };
        if let Some(SyncEffect::WriteFailed { error, .. }) = DiskSync::write(tab, &path, &text, format) {
            return Err(format!("{path}\n{error}").into());
        }
        tab.last_sent = Some(document_file::to_lf(&text).into_owned());
        tab.text_len = utf16_len(&text);
        let moved = old_path.as_deref().is_none_or(|o| !same_path(o, &path));
        if moved {
            tab.path = Some(path.clone());
        }
        tab.is_dirty = false;
        // The text is in a real file now, so the stored copy goes.
        self.delete_unsaved(tab);
        self.editor.post(json!({ "type": "saved", "docId": id, "path": path, "dir": dir_of(&path) }));
        let mut tab_copy = tab.clone();
        self.follow_extension(&mut tab_copy, old_path.as_deref(), &path);
        *st.tabs.find_by_id_mut(id).expect("present") = tab_copy;
        if let Some(old) = old_path.as_deref().filter(|_| moved) {
            Self::follow_offer(&mut st, old, &path);
        }
        if moved {
            if let Some(w) = self.watcher.locked().as_mut() {
                if let Some(old) = &old_path {
                    w.unwatch(old);
                }
                w.watch(&path);
            }
            st.view_modes.move_path(old_path.as_deref(), &path);
        }
        self.schedule_save();
        self.sync_tab_state(&st);
        Ok(())
    }

    // ---- Close ----

    /// Saves and closes a tab, and says how the close ended.
    pub fn close(&self, id: &str, interactive: bool) -> R<Outcome> {
        {
            let mut st = self.lock();
            if st.tabs.find_by_id(id).is_none() || st.closing.iter().any(|c| c == id) {
                return Ok(Outcome::NotDone);
            }
            st.closing.push(id.to_owned());
            if interactive {
                st.closing_by_user.push(id.to_owned());
            }
        }
        let result = self.prepare_close(id, interactive);
        let after = {
            let mut st = self.lock();
            st.closing.retain(|c| c != id);
            st.closing_by_user.retain(|c| c != id);
            match result {
                Ok(Outcome::Done) => self.remove_locked(&mut st, id, interactive),
                Ok(other) => return Ok(other),
                Err(e) => return Err(e),
            }
        };
        self.after_remove(after);
        Ok(Outcome::Done)
    }

    /// Gets the last text and makes sure the disk has it (the flush op, 6.3). An interactive
    /// close asks three questions as web dialogs (19.6):
    /// unsavedClose, deletedOnDisk, and saveFailed. A close by an agent never asks.
    fn prepare_close(&self, id: &str, interactive: bool) -> R<Outcome> {
        let seen = self.disk_version(id);
        let text = self.try_flush_and_read(id, CLOSE_TIMEOUT);
        let mut st = self.lock();
        let Some(tab) = st.tabs.find_by_id_mut(id) else { return Ok(Outcome::NotDone) };
        if tab.is_untitled() {
            // A page that does not answer must not count as empty: the stored text decides then.
            let text = text.or_else(|| tab.last_sent.clone()).filter(|t| !t.is_empty());
            // Unsaved files get a closing confirmation. An agent never discards the text, and never
            // opens a dialog the user did not ask for (agent_close_refusal).
            if !interactive && let Some(refusal) = tab.agent_close_refusal(text.as_deref()) {
                return Err(refusal);
            }
            let Some(text) = text else { return Ok(Outcome::Done) };
            // Ask the user (unsavedClose, 19.6). The lock goes before the question.
            let name = tab.title().to_owned();
            drop(st);
            self.activate(id);
            return Ok(answer(match crate::dialogs::ask_unsaved_close(self, &name).as_str() {
                "save" => crate::dialogs::save_as_with_text(self, id, text).is_some(),
                "discard" => true,
                _ => false,
            }));
        }
        // A page that does not answer: the text that the disk does not have, and for
        // a deleted file its last known text. Else the disk has the last autosave.
        let text = text.or_else(|| tab.pending_text.clone()).or_else(|| if tab.deleted_on_disk { tab.last_sent.clone() } else { None });
        let Some(text) = text else { return Ok(Outcome::Done) };
        if tab.deleted_on_disk {
            if !interactive {
                // An agent never discards text that is nowhere else, as for untitled tabs.
                if text.is_empty() {
                    return Ok(Outcome::Done);
                }
                return Err(format!("The file of {} was deleted, and its text is nowhere else, so the tab stays open. Save it to a path first, or ask the user to close it.", tab.title()).into());
            }
            // Ask the user (deletedOnDisk, 19.6).
            let name = tab.title().to_owned();
            drop(st);
            self.activate(id);
            return Ok(answer(match crate::dialogs::ask_deleted_on_disk(self, &name).as_str() {
                "save" => self.write_again(id, &text) || crate::dialogs::save_as_with_text(self, id, text).is_some(),
                "discard" => true,
                _ => false,
            }));
        }
        drop(st);
        let Some(done) = self.write_tab(id, |tab| DiskSync::plan_ensure(tab, &text, seen)) else { return Ok(Outcome::Done) };
        if done.ok {
            return Ok(Outcome::Done);
        }
        if done.changed_on_disk() {
            // The tab stays open and the editor merges the change, which went to the page before
            // this reply (post_external). For a close by the user the page asks what to do (the
            // external has the reason). An agent gets an error, and the user sees the usual bar.
            return if interactive { Ok(Outcome::ChangedOnDisk) } else { Err(disk_sync::close_changed_on_disk()) };
        }
        let (error, path) = {
            let st = self.lock();
            let tab = st.tabs.find_by_id(id);
            (tab.and_then(|t| t.save_error.clone()).unwrap_or_else(write_failed), tab.and_then(|t| t.path.clone()).unwrap_or_default())
        };
        if !interactive {
            return Err(error);
        }
        // The user must see a failed save (saveFailed, 19.6). Save picks another place.
        self.activate(id);
        Ok(answer(match crate::dialogs::ask_save_failed(self, &path, &error).as_str() {
            "save" => crate::dialogs::save_as_with_text(self, id, text).is_some(),
            "discard" => true,
            _ => false,
        }))
    }

    /// Writes a tab that was deleted on disk to its old path, when its folder still exists.
    fn write_again(&self, id: &str, text: &str) -> bool {
        let Some(folder) = self.lock().tabs.find_by_id(id).and_then(|t| t.folder().map(str::to_owned)) else { return false };
        if !Path::new(&folder).is_dir() {
            return false;
        }
        self.write_tab(id, |tab| match tab.path.clone() {
            Some(path) => {
                let format = tab.format;
                Plan::Write(DiskSync::plan_write(tab, &path, text, format))
            }
            None => Plan::Ready(WriteDone { ok: false, effect: None, held: false }),
        })
        .is_some_and(|done| done.ok)
    }

    /// Removes a tab (no save). Returns what to do after the lock.
    pub fn remove_locked(&self, st: &mut Shell, id: &str, by_user: bool) -> AfterRemove {
        let Some(index) = st.tabs.index_of(id) else { return AfterRemove::Nothing };
        let was_active = st.tabs.active_id() == Some(id);
        let mut tab = st.tabs.tabs.remove(index);
        st.layout.remove_tab(id);
        // A closed untitled tab: the user chose Don't save, or it was empty.
        self.delete_unsaved(&mut tab);
        if let Some(path) = &tab.path {
            if let Some(w) = self.watcher.locked().as_mut() {
                w.unwatch(path);
            }
            // The dragged table widths outlive the tab: kept until the file opens again.
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
            let store = st.settings.closed_tables.get_or_insert_with(Map::new);
            zettelblock_core::closed_tables::remember(store, path, tab.view_state.as_ref(), now);
            if store.is_empty() {
                st.settings.closed_tables = None;
            }
            if !Self::delete_if_empty_new_sheet(st, path) {
                st.closed_paths.push(path.clone());
            }
        }
        self.editor.post(json!({ "type": "close", "docId": id }));
        self.schedule_save();
        if st.tabs.is_empty() {
            st.tabs.set_active(None);
            self.sync_tab_state(st);
            return AfterRemove::LastTabClosed { by_user };
        }
        if was_active {
            // The tree gives the neighbor in the same pane, so the focus stays there.
            let next = st.layout.active_showing().map_or_else(|| st.tabs.tabs[index.min(st.tabs.len() - 1)].doc_id.clone(), str::to_owned);
            self.activate_locked(st, &next);
        }
        self.sync_tab_state(st);
        AfterRemove::Nothing
    }

    pub fn after_remove(&self, after: AfterRemove) {
        match after {
            AfterRemove::Nothing => {}
            AfterRemove::LastTabClosed { by_user: false } => {
                self.new_tab(true);
            }
            AfterRemove::LastTabClosed { by_user: true } => crate::request_exit(&self.handle),
        }
    }

    /// Deletes the file of a closed tab when a new sheet made it in this run and
    /// it is still empty (14.3). Returns true when it deleted the file.
    fn delete_if_empty_new_sheet(st: &mut Shell, path: &str) -> bool {
        let key = path_key(path);
        if !st.created_sheets.contains(&key) {
            return false;
        }
        let Ok(metadata) = std::fs::symlink_metadata(path) else { return false };
        if !metadata.is_file() || metadata.len() != 0 {
            return false;
        }
        match std::fs::remove_file(path) {
            Ok(()) => {
                st.created_sheets.retain(|k| *k != key);
                log::info!("Deleted the empty new sheet {path}");
                true
            }
            Err(e) => {
                log::warn!("Cannot delete the empty new sheet {path}: {e}");
                false
            }
        }
    }

    pub fn reopen_closed(&self) {
        loop {
            let path = {
                let mut st = self.lock();
                let Some(path) = st.closed_paths.pop() else { return };
                if st.tabs.find_by_path(&path).is_some() || !Path::new(&path).is_file() {
                    continue;
                }
                path
            };
            self.open_files(&[path], true, &HashMap::new());
            return;
        }
    }

    // ---- Rename (14.2) ----

    pub fn rename(&self, id: &str, name: &str) -> R<()> {
        let (old_path, folder, deleted) = {
            let st = self.lock();
            let tab = st.tabs.find_by_id(id).ok_or_else(|| no_such_tab(id))?;
            let (Some(path), Some(folder)) = (tab.path.clone(), tab.folder().map(str::to_owned)) else {
                return Err(no_file_yet());
            };
            (path, folder, tab.deleted_on_disk)
        };
        let file_name = make_file_name(name, zettelblock_core::paths::extension(&old_path))?;
        let new_path = Path::new(&folder).join(&file_name).to_string_lossy().into_owned();
        if new_path == old_path {
            return Ok(());
        }
        let case_only = same_path(&new_path, &old_path);
        if !case_only {
            if Path::new(&new_path).exists() {
                return Err(already_exists(&file_name));
            }
            if self.lock().tabs.find_by_path(&new_path).is_some() {
                return Err(name_open_in_another_tab(&file_name));
            }
        }
        // Write a pending autosave to the old file first, so the move takes the newest text.
        // The flush comes first: the page's autosave needs the writes lock. From the write to
        // the move, no other write comes between, so none goes to the old name.
        let seen = self.disk_version(id);
        let text = if deleted { None } else { Some(self.flush_and_read(id, SAVE_TIMEOUT)?) };
        let writes = self.writes();
        // An outside change that the tab has not shown is not written over: the move takes the
        // file with it, and the editor merges the change (the write posted it) and autosaves to
        // the new name, after this rename lets go of the writes.
        if let Some(text) = text {
            let done = self.write_tab_with(&writes, id, |tab| DiskSync::plan_ensure(tab, &text, seen)).ok_or_else(tab_closed)?;
            if !done.ok && !done.changed_on_disk() {
                return Err(self.lock().tabs.find_by_id(id).and_then(|t| t.save_error.clone()).unwrap_or_else(write_failed));
            }
        }
        if !Path::new(&old_path).exists() {
            return Err(not_on_disk(&zettelblock_core::paths::file_name(&old_path)));
        }
        let mut st = self.lock();
        // Stop to watch the old name before the move, so the watcher does not report a delete.
        let mut watcher = self.watcher.locked();
        if let Some(w) = watcher.as_mut() {
            w.unwatch(&old_path);
        }
        if let Err(e) = rename_no_replace(Path::new(&old_path), Path::new(&new_path)) {
            if let Some(w) = watcher.as_mut() {
                w.watch(&old_path);
            }
            return Err(if e.kind() == std::io::ErrorKind::AlreadyExists {
                already_exists(&file_name)
            } else {
                ShellError::from(&e)
            });
        }
        if let Some(w) = watcher.as_mut() {
            w.watch(&new_path);
        }
        drop(watcher);
        let old_key = path_key(&old_path);
        if let Some(i) = st.created_sheets.iter().position(|k| *k == old_key) {
            st.created_sheets[i] = path_key(&new_path);
        }
        st.view_modes.move_path(Some(&old_path), &new_path);
        let tab = st.tabs.find_by_id_mut(id).ok_or_else(tab_closed)?;
        tab.path = Some(new_path.clone());
        self.editor.post(json!({ "type": "saved", "docId": id, "path": new_path, "dir": dir_of(&new_path) }));
        let mut copy = tab.clone();
        self.follow_extension(&mut copy, Some(&old_path), &new_path);
        *st.tabs.find_by_id_mut(id).expect("present") = copy;
        Self::follow_offer(&mut st, &old_path, &new_path);
        self.schedule_save();
        self.sync_tab_state(&st);
        drop(st);
        drop(writes);
        log::info!("Renamed {old_path} to {new_path}");
        Ok(())
    }

    // ---- Disk events ----

    /// A watched file changed (after the debounce, on the watch thread).
    pub fn on_file_changed(&self, path: &str) {
        if self.hold_disk_events.load(std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let ticket = {
            let mut guard = self.lock();
            let st = &mut *guard;
            let ticket = st.disk.begin_read(&mut st.tabs, path);
            // A delete marks the tabs at once.
            self.sync_tab_state(st);
            ticket
        };
        let Some(ticket) = ticket else { return };
        let result = document_file::read(Path::new(&ticket.path));
        let effects = {
            let mut guard = self.lock();
            let st = &mut *guard;
            let effects = st.disk.finish_read(&mut st.tabs, ticket, result);
            self.sync_tab_state(st);
            // The outside changes go to the page now, with the versions they moved (post_external).
            let (external, rest): (Vec<_>, Vec<_>) = effects.into_iter().partition(|e| matches!(e, SyncEffect::External { .. }));
            for effect in external {
                self.post_external(st, effect);
            }
            rest
        };
        for effect in effects {
            self.post_effect(effect);
        }
    }

    /// Sends an outside change to the page (`external`, 6.2). The caller holds the state, in
    /// the same section that moved the tab's `disk_version`. So a save or a close that sees the
    /// new version answers only after the page has the change, and the reason "close" (a close
    /// by the user is running, so the page asks the user) cannot miss a close that the change
    /// held back.
    fn post_external(&self, st: &Shell, effect: SyncEffect) {
        let SyncEffect::External { doc_id, text, version, ack_seq } = effect else { return };
        let mut message = json!({ "type": "external", "docId": doc_id, "text": text, "version": version, "ackSeq": ack_seq });
        if st.closing_by_user.contains(&doc_id) {
            message["reason"] = json!(CLOSE_REASON);
        }
        self.editor.post(message);
    }

    /// The count of outside changes that went to the editor for a tab (`disk_version`). A save,
    /// a close, a rename and the quit read it before they read the editor's text.
    pub fn disk_version(&self, id: &str) -> Option<u64> {
        self.lock().tabs.find_by_id(id).map(|t| t.disk_version)
    }

    /// Tells the page about a disk sync effect (6.2, the save protocol), or runs the write
    /// that it asks for. The caller holds neither the state nor the writes lock.
    pub fn post_effect(&self, effect: SyncEffect) {
        match effect {
            SyncEffect::WritePending { doc_id, format } => {
                // Like every write of a tab: in the order of the writes, without the state.
                let done = self.write_tab(&doc_id, |tab| DiskSync::plan_pending(tab, format));
                self.sync_tab_state(&self.lock());
                if let Some(effect) = done.and_then(|done| done.effect) {
                    self.post_effect(effect);
                }
            }
            effect @ SyncEffect::External { .. } => self.post_external(&self.lock(), effect),
            SyncEffect::Written { doc_id, seq } => self.editor.post(json!({ "type": "written", "docId": doc_id, "seq": seq })),
            SyncEffect::WriteFailed { doc_id, path, error, os_error, seq } => {
                log::warn!("Write failed for {path}: {error}{}", os_error.map_or_else(String::new, |code| format!(" (os error {code})")));
                self.editor.post(json!({ "type": "writeFailed", "docId": doc_id, "seq": seq, "error": error }));
            }
            SyncEffect::Refused { doc_id, error } => {
                log::warn!("Tab {doc_id}: {error}");
                // A dialog blocks, so it gets its own thread.
                if let Some(app) = self.handle.try_state::<std::sync::Arc<App>>() {
                    let app = app.inner().clone();
                    let text = zettelblock_core::i18n::localize_error(&error);
                    zettelblock_core::sync::spawn("zettelblock-message", move || crate::dialogs::show_error(&app, &zettelblock_core::i18n::t("native.dialogs.cannot_open"), &text));
                }
            }
        }
    }

    // ---- Links (2.1) ----

    pub fn on_link(&self, doc_id: Option<&str>, kind: &str, target: &str) {
        let folder = {
            let st = self.lock();
            let tab = doc_id.and_then(|id| st.tabs.find_by_id(id)).or_else(|| st.tabs.active());
            tab.and_then(|t| t.folder().map(str::to_owned))
        };
        let allow = self.allow_fn();
        let action = LinkResolver::new(&allow).resolve(kind, target, folder.as_deref());
        match action {
            LinkAction::OpenUrl(url) => {
                if let Err(e) = crate::open_url(&self.handle, &url) {
                    log::warn!("Cannot open link: {e}");
                }
            }
            LinkAction::OpenFile { path, create, heading } => {
                if create && !Path::new(&path).exists() {
                    if !folder.as_deref().is_some_and(|f| links::is_inside_folder(&path, f)) {
                        log::info!("Link ignored (target outside the document folder): {target}");
                        return;
                    }
                    if let Err(e) = Self::create_empty_file(&path) {
                        log::warn!("Cannot follow link {target}: {e}");
                        return;
                    }
                }
                match self.open_file(&path, true, None, None) {
                    Ok(id) => {
                        if let Some(heading) = heading {
                            let _ = self.editor.request(&id, "scrollTo", Some(json!({ "heading": heading })), Duration::from_secs(5));
                        }
                    }
                    Err(e) => log::warn!("Cannot follow link {target}: {e}"),
                }
            }
            LinkAction::Ignore(reason) => log::info!("Link ignored ({reason}): {target}"),
        }
    }

    // ---- Reload of the page ----

    /// The page loaded again: send each document from disk, then the full state.
    pub fn on_reload(&self) {
        // The files are read without the state lock: a tab in a cloud sync folder whose files
        // download on demand, or on a slow share, can take seconds, and the main thread needs the lock
        // for window events. Holding it here froze the window after F5.
        let wanted: Vec<(String, Option<String>, Option<String>)> =
            self.lock().tabs.tabs.iter().map(|t| (t.doc_id.clone(), t.path.clone(), t.last_sent.clone())).collect();
        let mut read: HashMap<String, (Option<String>, document_file::FileContent)> = HashMap::new();
        for (id, path, before) in wanted {
            if let Some(p) = path.filter(|p| Path::new(p).is_file()) {
                if let Ok(content) = document_file::read(Path::new(&p)) {
                    read.insert(id, (before, content));
                }
            }
        }
        {
            let mut st = self.lock();
            let ids: Vec<String> = st.tabs.tabs.iter().map(|t| t.doc_id.clone()).collect();
            for id in &ids {
                let recovery = Self::offer_of(&st, st.tabs.find_by_id(id).and_then(|t| t.path.as_deref()));
                let tab = st.tabs.find_by_id_mut(id).expect("present");
                let text = match read.remove(id) {
                    // A disk event or a write changed the tab while the file was read: its
                    // newer text wins over the read.
                    Some((before, content)) if before == tab.last_sent => DiskSync::apply_loaded(tab, content),
                    _ => tab.last_sent.clone().unwrap_or_default(),
                };
                // A reloaded page counts its seq from 1 again: forget the old ones.
                tab.written_seq = None;
                tab.pending_seq = None;
                self.editor.post(Self::open_message(tab, &text, recovery));
            }
            if let Some(active) = st.tabs.active_id() {
                self.editor.post(json!({ "type": "show", "docId": active }));
            }
        }
        self.send_all();
    }

    // ---- Theme and preferences (11) ----

    pub fn set_zoom(&self, st: &mut Shell, zoom: f64) {
        let z = settings::clamp_zoom(zoom);
        if (z - st.settings.zoom).abs() < 1e-9 {
            return;
        }
        st.settings.zoom = z;
        self.editor.post(Self::settings_message(st));
        self.prefs_changed(st);
    }

    pub fn step_zoom(&self, step: f64) {
        let mut st = self.lock();
        let next = if step == 0.0 { 1.0 } else { st.settings.zoom + step.signum() * 0.1 };
        self.set_zoom(&mut st, next);
    }

    /// LayoutService.SetContentWidth.
    pub fn set_content_width(&self, st: &mut Shell, width: Option<f64>, from_editor: bool) {
        let clamped = settings::clamp_content_width(width);
        let changed = clamped != st.settings.content_width;
        st.settings.content_width = clamped;
        if !from_editor || clamped != width {
            self.editor.post(Self::layout_message(st));
        }
        if changed {
            self.prefs_changed(st);
        }
    }

    pub fn set_colors(&self, st: &mut Shell, changes: &[(String, Option<String>)]) {
        let mut colors: ColorChoices = st.settings.colors.clone();
        for (key, color) in changes {
            let _ = colors.set(key, color.clone());
        }
        if colors == st.settings.colors {
            return;
        }
        st.settings.colors = colors;
        self.editor.post(Self::settings_message(st));
        self.prefs_changed(st);
    }

    pub fn set_spellcheck(&self, st: &mut Shell, on: bool) {
        if st.settings.spellcheck.enabled == on {
            return;
        }
        st.settings.spellcheck.enabled = on;
        self.editor.post(Self::settings_message(st));
        self.prefs_changed(st);
    }

    pub fn spell_changed(&self, st: &Shell) {
        self.configure_spell(st);
        self.editor.post(json!({ "type": "spellChanged" }));
        self.prefs_changed(st);
    }

    /// Gives the languages in use and the personal word list to the checker.
    pub fn configure_spell(&self, st: &Shell) {
        self.spell.configure(Self::spell_languages(st), st.settings.spellcheck.words.clone());
    }

    /// At start: the default languages of the system (16.1).
    pub fn load_default_spell_languages(&self) {
        let supported = self.spell.supported();
        let defaults = crate::spell::default_languages(&supported);
        let mut st = self.lock();
        let in_use_before = Self::spell_languages(&st);
        st.default_spell_languages = defaults;
        if Self::spell_languages(&st) != in_use_before {
            self.spell_changed(&st);
        } else {
            self.configure_spell(&st);
        }
    }
}

fn colors_json(c: &ColorChoices) -> Value {
    json!({ "links": c.links, "headings": c.headings, "bold": c.bold, "italic": c.italic, "highlight": c.highlight, "code": c.code, "flash": c.flash })
}

#[cfg(test)]
mod tests {
    use super::{
        App, already_exists, name_open_in_another_tab, no_file_yet, no_such_tab, no_tab_open, not_on_disk, open_in_another_tab, tab_closed,
        user_sees_refusal, write_failed,
    };
    use zettelblock_core::error::ErrorKind;

    /// A file that is too large or not text keeps its kind from the read, and only those two get a
    /// message for the user.
    #[test]
    fn a_refused_file_keeps_its_kind_and_gets_a_message() {
        use zettelblock_core::error::ShellError;
        let dir = std::env::temp_dir().join(format!("zb-refused-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let binary = dir.join("a.md");
        std::fs::write(&binary, [0u8, 159, 146, 150, 0, 1, 2]).unwrap();
        let e = ShellError::from(&zettelblock_core::document_file::read(&binary).unwrap_err());
        assert_eq!(e.kind, ErrorKind::FileNotText, "{e}");
        assert!(user_sees_refusal(&e));
        assert!(!user_sees_refusal(&ShellError::other("The file is locked.")));
        assert!(!user_sees_refusal(&no_such_tab("t1")));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The errors a user can see keep the English they had, and carry their catalog keys.
    #[test]
    fn the_errors_a_user_sees_keep_their_words_and_have_their_keys() {
        let cases = [
            (tab_closed(), "The tab closed.", "native.shell.the_tab_closed"),
            (write_failed(), "The write failed.", "native.shell.the_write_failed"),
            (no_file_yet(), "The tab has no file yet. Save it first.", "native.shell.the_tab_has_no_file"),
            (open_in_another_tab("C:\\d\\a.md"), "C:\\d\\a.md is open in another tab. Close that tab first.", "native.shell.x_is_open_in_another"),
            (name_open_in_another_tab("a.md"), "a.md is open in another tab.", "native.shell.x_is_open_in_another_2"),
            (not_on_disk("a.md"), "a.md is not on disk. It was deleted or moved.", "native.shell.x_is_not_on_disk"),
            (already_exists("a.md"), "a.md already exists in this folder.", "native.shell.x_already_exists_in_this"),
        ];
        for (e, english, key) in cases {
            assert_eq!((e.kind, e.message.as_str(), e.key), (ErrorKind::Other, english, Some(key)));
        }
    }

    /// A missing tab and no open tab are noSuchTab, with their words.
    #[test]
    fn a_missing_tab_is_no_such_tab() {
        let missing = no_such_tab("t1");
        assert_eq!((missing.kind, missing.message.as_str()), (ErrorKind::NoSuchTab, "No tab with id \"t1\"."));
        let none = no_tab_open();
        assert_eq!((none.kind, none.message.as_str()), (ErrorKind::NoSuchTab, "No tab is open."));
    }

    #[test]
    fn an_empty_file_is_made_once_and_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("zb-create-empty-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("new.md");
        let path_text = path.to_str().unwrap();
        assert!(App::create_empty_file(path_text).unwrap(), "a missing file is made");
        // Another program writes the file between two calls: the second call keeps its text.
        std::fs::write(&path, "from another program").unwrap();
        assert!(!App::create_empty_file(path_text).unwrap(), "an existing file is not made again");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "from another program");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
