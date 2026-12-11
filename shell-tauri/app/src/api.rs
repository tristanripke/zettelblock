//! The control methods (ARCHITECTURE.md section 7).
//! The transport is `zettelblock_core::control`. This module owns the
//! meaning of each method.

use std::path::Path;
use std::sync::Arc;
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{Map, Value, json};
use tauri::Manager;
use zettelblock_core::file_types;
use zettelblock_core::keymap::Keymap;
use zettelblock_core::panes::Side;
use zettelblock_core::protocol::{Method, WindowAction};
use zettelblock_core::settings_patch::{NewSheetPatch, PatchContext, SettingsPatch, SpellcheckPatch};
use zettelblock_core::permissions;
use zettelblock_core::settings::{self, THEME_MODES, THEMES};
use zettelblock_core::tabs::DocumentTab;

use crate::shell::{App, R, Shell, no_such_tab, no_tab_open};
use zettelblock_core::error::{ErrorKind, ShellError};

const EDITOR_TIMEOUT: Duration = Duration::from_secs(10);

fn str_of<'a>(p: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    p.get(key).and_then(Value::as_str)
}

/// What an open or a new sheet shows, as (the tab, the window). Nothing unless the request asks:
/// a file that an agent opens waits in the background, and the user's tab and window stay as they
/// are. `focus` makes the last file the active tab. `front` does that too, and brings the window to
/// the front with the keyboard, because a window in front that shows another tab is of no use.
fn open_choices(p: &Map<String, Value>) -> (bool, bool) {
    let front = bool_of(p, "front", false);
    (front || bool_of(p, "focus", false), front)
}

/// Whether the last file of an open with no place becomes the active tab. Besides `focus`, a lone
/// empty untitled tab makes way for the file, so no file waits behind an empty sheet. Not while the
/// window has the keyboard: the user may be about to type in that sheet, so the file waits behind it.
fn shows_last_file(focus: bool, lone_empty_sheet: bool, window_has_keyboard: bool) -> bool {
    focus || (lone_empty_sheet && !window_has_keyboard)
}

fn bool_of(p: &Map<String, Value>, key: &str, fallback: bool) -> bool {
    p.get(key).and_then(Value::as_bool).unwrap_or(fallback)
}

/// " Open tabs: ..." for an error, or nothing when the user has turned off "List
/// the open tabs": an error must not hand out what the switch keeps back (8.2).
fn open_tabs_hint(st: &Shell) -> String {
    if !permissions::allowed(st.settings.agent_permissions.as_ref(), "tabs") {
        return String::new();
    }
    let list: Vec<String> = st.tabs.tabs.iter().map(|t| t.path.clone().unwrap_or_else(|| format!("{} ({})", t.title(), t.doc_id))).collect();
    format!(" Open tabs: {}.", list.join(", "))
}

/// The `place` of an open: beside or into the pane of an open tab.
struct Place {
    reference: String,
    side: Option<Side>,
}

pub fn info(tab: &DocumentTab, active: bool) -> Value {
    json!({
        "tabId": tab.doc_id,
        "path": tab.path,
        "title": tab.title(),
        // Dirty means the text differs from the disk (7). The page clears its flag when it
        // sends the text to save. A failed write keeps the difference, so it counts too.
        // Show the dot only when there is something to save that has not been saved.
        // An untitled tab with text keeps it until saved, also with the stored copy.
        "dirty": tab.is_dirty || tab.save_error.is_some() || (tab.is_untitled() && tab.text_len > 0),
        "active": active,
        "deletedOnDisk": tab.deleted_on_disk,
        "mode": tab.mode,
        "tooLarge": tab.too_large,
    })
}

impl App {
    fn info_of(&self, id: &str) -> R<Value> {
        let st = self.lock();
        let tab = st.tabs.find_by_id(id).ok_or_else(|| no_such_tab(id))?;
        Ok(info(tab, st.tabs.active_id() == Some(id)))
    }

    fn required_tab(&self, p: &Map<String, Value>) -> R<String> {
        let id = str_of(p, "tabId").ok_or("Parameter tabId is required.")?;
        if self.lock().tabs.find_by_id(id).is_none() {
            return Err(no_such_tab(id));
        }
        Ok(id.to_owned())
    }

    fn optional_tab(&self, p: &Map<String, Value>) -> R<String> {
        match str_of(p, "tabId") {
            Some(_) => self.required_tab(p),
            None => self.lock().tabs.active_id().map(str::to_owned).ok_or_else(no_tab_open),
        }
    }

    /// The tab of a call that replaces a whole document (8.1): it must name the tab. The focused
    /// tab is the user's tab, so a call with no tab is refused, with the focused tab as the example.
    fn named_tab(&self, p: &Map<String, Value>) -> R<String> {
        if str_of(p, "tabId").is_some() {
            return self.required_tab(p);
        }
        let st = self.lock();
        let focused = st.tabs.active_id().and_then(|id| st.tabs.find_by_id(id));
        Err(ShellError::tab_required(focused.map(|t| (t.doc_id.as_str(), t.title()))))
    }

    fn optional_mode(p: &Map<String, Value>) -> R<Option<String>> {
        match p.get("mode") {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(m)) if file_types::is_mode(Some(m)) => Ok(Some(m.clone())),
            Some(Value::String(m)) => Err(file_types::unknown_mode_message(Some(m)).into()),
            Some(other) => Err(file_types::unknown_mode_message(Some(&other.to_string())).into()),
        }
    }

    /// Runs one control method, on a control thread. It locks as needed.
    pub fn handle(self: &Arc<Self>, method: Method, p: Map<String, Value>) -> R<Value> {
        match method {
            Method::Ping => Ok(json!({
                "version": zettelblock_core::control::VERSION,
                "pid": std::process::id(),
                "contentWidth": self.lock().settings.content_width,
                "shell": "tauri",
            })),
            Method::Open => self.m_open(&p),
            Method::New => {
                let path = str_of(&p, "path");
                let (show, front) = open_choices(&p);
                let id = self.new_sheet_for_agent(path, show)?;
                if front {
                    crate::activate_window(&self.handle);
                }
                Ok(json!({ "tab": self.info_of(&id)? }))
            }
            Method::ResolveTab => self.resolve_tab(&p),
            Method::ListTabs => {
                let st = self.lock();
                let active = st.tabs.active_id();
                let tabs: Vec<Value> = st
                    .tabs
                    .tabs
                    .iter()
                    .map(|t| {
                        let mut tab = info(t, Some(t.doc_id.as_str()) == active);
                        if let Some(pane) = st.layout.pane_of(&t.doc_id) {
                            tab["pane"] = json!(st.layout.position(&pane.id));
                            tab["showing"] = json!(pane.showing.as_deref() == Some(t.doc_id.as_str()));
                        }
                        tab
                    })
                    .collect();
                let panes: Vec<Value> = st
                    .layout
                    .panes()
                    .iter()
                    .map(|p| json!({ "position": st.layout.position(&p.id), "active": p.id == st.layout.active_pane(), "showingTabId": p.showing, "tabIds": p.tabs }))
                    .collect();
                Ok(json!({ "tabs": tabs, "activeTabId": active, "panes": panes, "collapsed": st.layout.collapsed }))
            }
            Method::FocusTab => {
                let id = self.required_tab(&p)?;
                self.activate(&id);
                Ok(json!({ "ok": true }))
            }
            Method::CloseTab => {
                let id = self.required_tab(&p)?;
                Ok(json!({ "ok": self.close(&id, false)?.done() }))
            }
            Method::Save => {
                let id = self.optional_tab(&p)?;
                match str_of(&p, "path") {
                    Some(path) => {
                        if !settings::is_fully_qualified(path) {
                            return Err(format!("The path must be absolute: \"{path}\".").into());
                        }
                        self.save_as(&id, path, None)?;
                    }
                    None => {
                        self.save(&id, false)?;
                    }
                }
                let path = self.lock().tabs.find_by_id(&id).and_then(|t| t.path.clone());
                Ok(json!({ "ok": true, "path": path }))
            }
            Method::Editor => {
                let op = str_of(&p, "op").ok_or("Parameter op is required.")?.to_owned();
                let id = if op == "setText" { self.named_tab(&p)? } else { self.optional_tab(&p)? };
                let wait = Duration::from_secs(15);
                if !self.editor.wait_until_ready(wait) {
                    return Err(crate::editor::not_loaded_within(wait));
                }
                self.editor.request(&id, &op, p.get("args").cloned(), EDITOR_TIMEOUT)
            }
            Method::SetTheme => {
                let (mode, name) = read_theme(&p)?;
                if mode.is_none() && name.is_none() {
                    return Err("Give mode (system, light, dark), name (blatt, papier, moos, tinte), or both.".into());
                }
                let mut st = self.lock();
                if let Some(m) = mode {
                    st.settings.theme = m;
                }
                if let Some(n) = name {
                    st.settings.theme_name = n;
                }
                self.theme_changed(&st);
                Ok(json!({ "mode": st.settings.theme, "name": st.settings.theme_name }))
            }
            Method::Window => self.m_window(&p),
            Method::SetContentWidth => {
                if !p.contains_key("width") {
                    return Err("Parameter width is required. Use null for full width.".into());
                }
                let width = match p.get("width") {
                    Some(Value::Null) => None,
                    Some(v) => Some(v.as_f64().filter(|d| d.is_finite()).ok_or("Parameter width must be a number or null.")?),
                    None => None,
                };
                let mut st = self.lock();
                self.set_content_width(&mut st, width, false);
                Ok(json!({ "width": st.settings.content_width }))
            }
            Method::GetSettings => Ok(self.settings_json(&self.lock())),
            Method::UpdateSettings => self.update_settings(&p, false),
            Method::Rename => {
                let id = self.required_tab(&p)?;
                let name = str_of(&p, "name").ok_or("Parameter name is required (a file name, not a path).")?;
                self.rename(&id, name)?;
                Ok(json!({ "tab": self.info_of(&id)? }))
            }
            Method::SetViewMode => {
                let id = self.optional_tab(&p)?;
                let mode = Self::optional_mode(&p)?.ok_or("Parameter mode is required: markdown, plain, or table.")?;
                self.set_view_mode(&id, &mode)?;
                Ok(json!({ "tab": self.info_of(&id)? }))
            }
            // Test hooks: a debug build on a named instance only.
            Method::Debug if debug_hooks_on(self.instance.as_deref()) => self.m_debug(&p),
            // Without the hooks the method does not exist for the caller.
            Method::Debug => Err(Method::unknown_message(method.name()).into()),
        }
    }

    fn m_open(&self, p: &Map<String, Value>) -> R<Value> {
        let paths = p.get("paths").and_then(Value::as_array).ok_or("Parameter paths is required (an array of absolute paths).")?;
        let paths: Vec<String> = paths.iter().map(|v| v.as_str().map(str::to_owned).ok_or("Each path must be a string.")).collect::<Result<_, _>>()?;
        if paths.is_empty() {
            return Err("Parameter paths is empty.".into());
        }
        let create = bool_of(p, "create", false);
        let mode = Self::optional_mode(p)?;
        // Check all paths first, so a bad path does not leave half of the files open.
        let mut full = Vec::new();
        for path in &paths {
            let normal = App::full(path)?;
            if Path::new(&normal).is_dir() {
                return Err(format!("The path is a folder: \"{normal}\".").into());
            }
            if !Path::new(&normal).exists() && !create {
                return Err(ShellError::new(ErrorKind::FileNotFound, format!("File not found: {normal}. Set create to true to make it.")));
            }
            if let Some(m) = &mode {
                if let Some(error) = file_types::check_mode(Some(&normal), Some(m)) {
                    return Err(error.into());
                }
            }
            full.push(normal);
        }
        // Check the place too before a file is made, so a refusal leaves nothing behind.
        let place = self.read_place(p, &full)?;
        let (focus, front) = open_choices(p);
        let show = place.is_none() && shows_last_file(focus, self.lone_empty_sheet(), self.window_has_keyboard());
        let mut opened = Vec::new();
        for (i, path) in full.iter().enumerate() {
            if create {
                if let Some(dir) = Path::new(path).parent() {
                    std::fs::create_dir_all(dir).map_err(|e| ShellError::from(&e))?;
                }
                // Made only when it is missing, in one step: a file that another program made
                // in the meantime opens as it is.
                App::create_empty_file(path).map_err(|e| ShellError::from(&e))?;
            }
            opened.push(self.open_file(path, show && i == full.len() - 1, None, mode.as_deref())?);
        }
        if let Some(place) = place {
            let pane = self.lock().layout.pane_of(&place.reference).map(|p| p.id.clone());
            let pane = pane.ok_or("The tab to place the file beside has closed.")?;
            self.place_tabs(&opened, &pane, place.side, None, focus)?;
        }
        if front {
            crate::activate_window(&self.handle);
        }
        let tabs: Vec<Value> = opened.iter().filter_map(|id| self.info_of(id).ok()).collect();
        Ok(json!({ "tabs": tabs }))
    }

    /// True when the window holds only an empty untitled tab, such as the one of a start with no file.
    fn lone_empty_sheet(&self) -> bool {
        matches!(self.lock().tabs.tabs.as_slice(), [only] if only.is_empty_untitled())
    }

    /// True when the window is the one that gets the user's typing.
    fn window_has_keyboard(&self) -> bool {
        self.handle.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false)
    }

    /// Reads `place { side, tabId | path }` of an open, and checks that it can work
    /// for these files. No pane ids: an agent names an open tab.
    fn read_place(&self, p: &Map<String, Value>, files: &[String]) -> R<Option<Place>> {
        let Some(place) = p.get("place").filter(|v| !v.is_null()) else { return Ok(None) };
        let place = place.as_object().ok_or("Parameter place must be an object with side, and tabId or path.")?;
        let side = match str_of(place, "side") {
            Some("right") => Some(Side::Right),
            Some("left") => Some(Side::Left),
            Some("above") => Some(Side::Top),
            Some("below") => Some(Side::Bottom),
            Some("with") => None,
            _ => return Err("Parameter place.side must be right, left, above, below, or with.".into()),
        };
        let st = self.lock();
        let (reference, name) = match (str_of(place, "tabId"), str_of(place, "path")) {
            (Some(id), _) => (st.tabs.find_by_id(id), id.to_owned()),
            (None, Some(path)) => {
                let full = App::full(path)?;
                (st.tabs.find_by_path(&full), full)
            }
            (None, None) => return Err("Parameter place needs tabId or path: the open tab to place the file beside.".into()),
        };
        let Some(reference) = reference else { return Err(format!("{name} is not open.{}", open_tabs_hint(&st)).into()) };
        if files.iter().any(|f| st.tabs.find_by_path(f).is_some_and(|t| t.doc_id == reference.doc_id)) {
            return Err("Name two different files: the file and the open tab to place it beside.".into());
        }
        let pane = st.layout.pane_of(&reference.doc_id).map(|p| p.id.clone()).ok_or("That tab is in no pane.")?;
        if let (Some(side), Some(first)) = (side, files.first()) {
            match st.tabs.find_by_path(first) {
                Some(open) => st.layout.clone().move_tab(&open.doc_id, &pane, Some(side), None, false)?,
                None => st.layout.check_new_beside(&pane, side)?,
            }
        }
        Ok(Some(Place { reference: reference.doc_id.clone(), side }))
    }

    fn m_window(&self, p: &Map<String, Value>) -> R<Value> {
        let window = self.handle.get_webview_window("main").ok_or("The window is not open.")?;
        let Some(action) = str_of(p, "action").and_then(WindowAction::parse) else {
            return Err(format!("Parameter action must be {}.", WindowAction::list()).into());
        };
        match action {
            // Under the test switch, a window that is visible already is shown: nothing to do.
            WindowAction::Show if crate::no_focus() && window.is_visible().unwrap_or(false) => {}
            WindowAction::Show => crate::change_window(|| window.show())?,
            WindowAction::Activate => crate::change_window(|| {
                crate::activate_window_with(&self.handle, str_of(p, "startupId"));
                Ok(())
            })?,
            WindowAction::Minimize => crate::change_window(|| window.minimize())?,
            WindowAction::Maximize => crate::change_window(|| window.maximize())?,
            WindowAction::Restore => crate::change_window(|| window.unmaximize().and_then(|()| window.show()))?,
        }
        Ok(json!({ "ok": true }))
    }

    /// setAgentPermissions of the Settings page (8.2): some switches, for
    /// example {"replace": false}. It is a page-only shellCall, never a control
    /// method, so no agent reaches it. Returns the full settings.
    pub fn set_agent_permissions(&self, p: &Map<String, Value>) -> R<Value> {
        let mut st = self.lock();
        let current = permissions::normalize(st.settings.agent_permissions.as_ref());
        let next = permissions::apply(&current, p)?;
        if next != current {
            st.settings.agent_permissions = Some(next);
            self.prefs_changed(&st);
        }
        Ok(self.settings_json(&st))
    }

    /// The user allows the agent action (8.2): the check of the control channel.
    pub fn agent_allowed(&self, action: &str) -> bool {
        permissions::allowed(self.lock().settings.agent_permissions.as_ref(), action)
    }

    /// resolveTab (8.2): the tab id for one reference ({tabId}, {path}, or {}
    /// for the active tab), or null. No list of tabs goes out, so it has no switch.
    fn resolve_tab(&self, p: &Map<String, Value>) -> R<Value> {
        let st = self.lock();
        let id = if let Some(id) = str_of(p, "tabId") {
            st.tabs.find_by_id(id).map(|t| t.doc_id.clone())
        } else if let Some(path) = str_of(p, "path") {
            if !std::path::Path::new(path).is_absolute() {
                return Err("Parameter path must be an absolute path.".into());
            }
            // The form of the paths of the tabs (App::full).
            let full = zettelblock_core::paths::full_path(path).unwrap_or_else(|| path.to_owned());
            st.tabs.find_by_path(&full).map(|t| t.doc_id.clone())
        } else {
            st.tabs.active_id().map(str::to_owned)
        };
        // The agent may name only this tab, so no list of tabs goes out.
        let tab = id.as_deref().and_then(|i| st.tabs.find_by_id(i));
        Ok(json!({ "tabId": id, "path": tab.and_then(|t| t.path.clone()), "title": tab.map(DocumentTab::title) }))
    }

    /// updateSettings (11.6, 19.4): checks every field first, so a bad field
    /// changes nothing. `from_page` is true for the web layer: only the page
    /// sets `updateMode`, so only the user decides about network contact (18.8).
    pub fn update_settings(&self, p: &Map<String, Value>, from_page: bool) -> R<Value> {
        // The checks and their texts are in core (settings_patch), the one description of the
        // settings. A bad field changes nothing, because every field is checked first.
        let SettingsPatch {
            mode,
            name,
            colors,
            zoom,
            spellcheck: SpellcheckPatch { enabled: spell_on, languages: spell_languages, words: spell_words },
            content_width: width,
            keymap,
            new_sheet: NewSheetPatch { location: sheet_location, folder: sheet_folder },
            show_logo,
            flash_seconds,
            format_toolbar,
            line_numbers,
            word_count,
            render_html,
            whats_new,
            language,
            system_title_bar,
            update_mode,
        } = SettingsPatch::parse(p, from_page, &PatchState(self))?;

        // Every field is good, so apply them.
        let mut st = self.lock();
        if mode.is_some() || name.is_some() {
            if let Some(m) = mode {
                st.settings.theme = m;
            }
            if let Some(n) = name {
                st.settings.theme_name = n;
            }
            self.theme_changed(&st);
        }
        if let Some(c) = colors {
            self.set_colors(&mut st, &c);
        }
        if let Some(z) = zoom {
            self.set_zoom(&mut st, z);
        }
        if let Some(on) = spell_on {
            self.set_spellcheck(&mut st, on);
        }
        if let Some(languages) = spell_languages {
            let mut distinct: Vec<String> = Vec::new();
            for l in languages {
                if !distinct.iter().any(|d| d.eq_ignore_ascii_case(&l)) {
                    distinct.push(l);
                }
            }
            if st.settings.spellcheck.languages.as_ref() != Some(&distinct) {
                st.settings.spellcheck.languages = Some(distinct);
                self.spell_changed(&st);
            }
        }
        if let Some(words) = spell_words {
            let mut distinct: Vec<String> = Vec::new();
            for w in words.into_iter().map(|w| w.trim().to_owned()).filter(|w| !w.is_empty()) {
                if !distinct.contains(&w) {
                    distinct.push(w);
                }
            }
            if st.settings.spellcheck.words != distinct {
                st.settings.spellcheck.words = distinct;
                self.spell_changed(&st);
            }
        }
        if let Some(logo) = show_logo {
            if st.settings.show_logo != Some(logo) {
                st.settings.show_logo = Some(logo);
                self.prefs_changed(&st);
            }
        }
        if let Some(l) = language {
            if st.settings.language != l {
                st.settings.language = l;
                self.apply_language(&st);
                self.prefs_changed(&st);
            }
        }
        if let Some(on) = format_toolbar {
            if st.settings.format_toolbar != on {
                st.settings.format_toolbar = on;
                self.editor.post(Self::settings_message(&st));
                self.prefs_changed(&st);
            }
        }
        // The page reads both from settingsChanged (5), so prefs_changed is enough.
        if let Some(on) = line_numbers.filter(|on| *on != st.settings.line_numbers) {
            st.settings.line_numbers = on;
            self.prefs_changed(&st);
        }
        if let Some(on) = word_count.filter(|on| *on != st.settings.word_count) {
            st.settings.word_count = on;
            self.prefs_changed(&st);
        }
        if let Some(on) = render_html.filter(|on| *on != st.settings.render_html) {
            st.settings.render_html = on;
            self.prefs_changed(&st);
        }
        if let Some(on) = whats_new.filter(|on| *on != st.settings.whats_new) {
            st.settings.whats_new = on;
            self.prefs_changed(&st);
        }
        if let Some(seconds) = flash_seconds {
            if st.settings.flash_seconds != seconds {
                st.settings.flash_seconds = seconds;
                self.editor.post(Self::settings_message(&st));
                self.prefs_changed(&st);
            }
        }
        if let Some(w) = width {
            self.set_content_width(&mut st, w, false);
        }
        if let Some(k) = keymap {
            if st.keymap.update(&k)? {
                self.editor.post(st.keymap.to_editor_message());
                // macOS: the menu bar shows the new chords.
                crate::menu_bar::install(&self.handle, &st.keymap);
                self.prefs_changed(&st);
            }
        }
        if sheet_location.is_some() || sheet_folder.is_some() {
            let mut changed = false;
            if let Some(l) = sheet_location {
                changed |= st.settings.new_sheet.location != l;
                st.settings.new_sheet.location = l;
            }
            if let Some(f) = sheet_folder {
                let f = crate::shell::App::full(&f).unwrap_or(f);
                changed |= st.settings.new_sheet.folder.as_deref() != Some(&f);
                st.settings.new_sheet.folder = Some(f);
            }
            if changed {
                self.prefs_changed(&st);
            }
        }
        if let Some(mode) = update_mode {
            if st.settings.update_mode.as_deref() != Some(&mode) {
                let before = st.settings.update_mode.replace(mode.clone());
                self.prefs_changed(&st);
                drop(st);
                // The first-start answer takes effect: Notify and Automatic check at once.
                crate::updater::mode_changed(self, before.as_deref(), Some(&mode));
                st = self.lock();
            }
        }
        if let Some(on) = system_title_bar {
            if st.settings.system_title_bar != on {
                st.settings.system_title_bar = on;
                self.prefs_changed(&st);
                drop(st);
                crate::desktop::apply_title_bar(self, on);
                self.sync_window_state();
                return Ok(self.settings_json(&self.lock()));
            }
        }
        Ok(self.settings_json(&st))
    }

    /// Test hooks of the debug build on a named instance (8, 18.3.4), for example postFromEditor,
    /// eval, posted and holdDiskEvents. The match below lists them all.
    fn m_debug(self: &Arc<Self>, p: &Map<String, Value>) -> R<Value> {
        let action = str_of(p, "action").ok_or("Parameter action is required.")?;
        match action {
            // The window's front requests are not visible under the test switch, which stops
            // them: a test reads how many there were.
            "windowRequests" => Ok(json!({
                "activate": crate::activate_requests(),
                "startedInBackground": crate::started_in_background(),
                "windowHasKeyboard": self.window_has_keyboard(),
            })),
            "postFromEditor" => {
                let message = p.get("message").and_then(Value::as_object).ok_or("Parameter message must be an object.")?.clone();
                if !self.editor.wait_until_ready(Duration::from_secs(15)) {
                    return Err("The editor is not ready.".into());
                }
                crate::web::on_editor_message(self, Value::Object(message));
                Ok(json!({ "ok": true }))
            }
            "eval" => {
                let script = str_of(p, "script").ok_or("Parameter script is required.")?;
                if !self.editor.wait_until_ready(Duration::from_secs(15)) {
                    return Err("The editor is not ready.".into());
                }
                let window = self.handle.get_webview_window("main").ok_or("The editor is not ready.")?;
                let (tx, rx) = mpsc::channel();
                window.eval_with_callback(script, move |json| {
                    let _ = tx.send(json);
                }).map_err(|e| e.to_string())?;
                let json = rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "The script did not finish within 10 s.".to_owned())?;
                Ok(json!({ "result": serde_json::from_str::<Value>(&json).unwrap_or(Value::Null) }))
            }
            #[cfg(debug_assertions)]
            "posted" => Ok(json!({ "messages": self.editor.outbox(str_of(p, "type")) })),
            // The watcher's hints are ignored while this is on, so a test can change a file
            // that a tab has not seen.
            "holdDiskEvents" => {
                let on = p.get("on").and_then(Value::as_bool).ok_or("Parameter on must be true or false.")?;
                self.hold_disk_events.store(on, std::sync::atomic::Ordering::SeqCst);
                Ok(json!({ "ok": true }))
            }
            "snapOverlay" => Ok(crate::snap_overlay::debug_info()),
            "updates" => Ok(crate::updater::debug_info(self)),
            // A file drag with no system drag: the path from the Shell through the page and back.
            "fileDrag" => {
                self.editor.post(json!({ "type": "fileDrag", "phase": str_of(p, "phase"), "x": p.get("x"), "y": p.get("y") }));
                Ok(json!({ "ok": true }))
            }
            "fileDrop" => {
                let paths = string_array(p.get("paths").unwrap_or(&Value::Null), "paths")?;
                let number = |k: &str| p.get(k).and_then(Value::as_f64).unwrap_or(0.0);
                self.files_dropped(paths, number("x"), number("y"));
                Ok(json!({ "ok": true }))
            }
            "menuCheck" => Ok(crate::menu_bar::check(self)),
            "setFullscreen" => {
                let on = p.get("on").and_then(Value::as_bool).ok_or("Parameter on must be true or false.")?;
                let window = self.handle.get_webview_window("main").ok_or("The editor is not ready.")?;
                window.set_fullscreen(on).map_err(|e| e.to_string())?;
                Ok(json!({ "ok": true }))
            }
            // The quit of a close request, without a window message to the window, so a test can
            // end the app the normal way with no activation of the window.
            "quit" => {
                crate::request_exit(&self.handle);
                Ok(json!({ "ok": true }))
            }
            "runAction" => {
                let action = str_of(p, "name").ok_or("Parameter name is required.")?;
                crate::web::run_action(self, action);
                Ok(json!({ "ok": true }))
            }
            other => Err(format!("Unknown debug action {other}.").into()),
        }
    }
}

/// Whether this build answers the control method `debug`: a debug build that runs a
/// named instance only (permissions::debug_hooks_allowed).
fn debug_hooks_on(instance: Option<&str>) -> bool {
    permissions::debug_hooks_allowed(cfg!(debug_assertions), instance)
}

/// What a settings change is checked against: the spell languages of the system and the
/// keymap in use. The parser asks for each only when the change names it.
struct PatchState<'a>(&'a App);

impl PatchContext for PatchState<'_> {
    fn supported_languages(&self) -> Vec<String> {
        self.0.spell.supported()
    }

    fn keymap(&self) -> Keymap {
        self.0.lock().keymap.clone()
    }
}

fn read_theme(p: &Map<String, Value>) -> R<(Option<String>, Option<String>)> {
    let mut mode = None;
    if p.contains_key("mode") {
        let m = str_of(p, "mode").filter(|m| THEME_MODES.contains(m)).ok_or("Parameter mode must be system, light, or dark.")?;
        mode = Some(m.to_owned());
    }
    let mut name = None;
    if p.contains_key("name") {
        let n = str_of(p, "name").filter(|n| THEMES.contains(n)).ok_or_else(|| format!("Parameter name must be one of {}.", THEMES.join(", ")))?;
        name = Some(n.to_owned());
    }
    Ok((mode, name))
}

fn string_array(v: &Value, name: &str) -> R<Vec<String>> {
    let array = v.as_array().ok_or_else(|| format!("{name} must be an array of strings."))?;
    array
        .iter()
        .map(|item| item.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned).ok_or_else(|| zettelblock_core::error::ShellError::from(format!("{name} must hold non-empty strings."))))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{debug_hooks_on, open_choices, shows_last_file};
    use serde_json::json;

    /// An open shows nothing by default. focus and front are separate, and each only when asked.
    #[test]
    fn an_open_stays_in_the_background_unless_asked() {
        let given = |v: serde_json::Value| v.as_object().cloned().unwrap();
        assert_eq!(open_choices(&given(json!({}))), (false, false), "nothing asked: background");
        assert_eq!(open_choices(&given(json!({ "focus": true }))), (true, false), "the tab, not the window");
        assert_eq!(open_choices(&given(json!({ "front": true }))), (true, true), "the window, and its tab");
        assert_eq!(open_choices(&given(json!({ "focus": false, "front": true }))), (true, true), "front wins over no focus");
        assert_eq!(open_choices(&given(json!({ "focus": true, "front": true }))), (true, true));
    }

    /// A lone empty sheet makes way for the file, unless the user's keyboard is in the window.
    #[test]
    fn a_lone_empty_sheet_makes_way_unless_the_user_types_there() {
        assert!(!shows_last_file(false, false, false), "background by default");
        assert!(shows_last_file(false, true, false), "the empty sheet makes way");
        assert!(!shows_last_file(false, true, true), "the user may type in the sheet");
        assert!(shows_last_file(true, false, true), "focus asked");
    }

    /// The control method `debug` (eval and the other test hooks) never reaches the
    /// user's own instance, and never a release build.
    #[test]
    fn the_debug_method_needs_a_debug_build_and_a_named_instance() {
        assert!(!debug_hooks_on(None), "the user's own instance");
        assert!(!debug_hooks_on(Some("")), "an empty instance name");
        assert_eq!(debug_hooks_on(Some("test")), cfg!(debug_assertions), "a named instance, only in a debug build");
    }
}
