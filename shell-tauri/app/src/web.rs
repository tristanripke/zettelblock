//! Messages from the editor page (ARCHITECTURE.md 6.2 and 19.4): editor messages,
//! shortcuts, and shellCall.

use std::sync::Arc;

use serde_json::{Map, Value, json};
use tauri::Manager;
use zettelblock_core::disk_sync::{DiskSync, SyncEffect};
use zettelblock_core::keymap;
use zettelblock_core::palette::Palette;
use zettelblock_core::protocol::Method;

use crate::shell::{App, Outcome, R, no_such_tab, no_tab_open};
use zettelblock_core::error::ShellError;
use zettelblock_core::sync::Locked;

fn str_of<'a>(m: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    m.get(key).and_then(Value::as_str)
}

/// The error when the third-party license texts are not in the installation, in the user's language.
fn license_texts_missing() -> ShellError {
    zettelblock_core::i18n::keyed_error("native.web.the_license_texts_are_missing", vec![])
}

/// The answer to readNotices: the text of THIRD_PARTY_NOTICES.md from the first of the folders that
/// holds it, or license_texts_missing(), with the folders searched in the log.
fn notices_in(folders: &[std::path::PathBuf]) -> R<Value> {
    match folders.iter().find_map(|d| std::fs::read_to_string(d.join("THIRD_PARTY_NOTICES.md")).ok()) {
        Some(text) => Ok(json!({ "text": text })),
        None => {
            log::warn!("THIRD_PARTY_NOTICES.md is in none of the folders {folders:?}.");
            Err(license_texts_missing())
        }
    }
}

/// Runs work that may wait for the editor on its own thread, so the IPC
/// thread can deliver the editor's reply.
fn spawn(app: &Arc<App>, work: impl FnOnce(&Arc<App>) + Send + 'static) {
    let app = app.clone();
    let _ = std::thread::Builder::new().name("zettelblock-work".into()).spawn(move || work(&app));
}

/// One message from the page.
pub fn on_editor_message(app: &Arc<App>, message: Value) {
    // A JSON string that holds a JSON object also counts (double-encoded).
    let message = match message {
        Value::String(s) => serde_json::from_str(&s).unwrap_or(Value::Null),
        other => other,
    };
    let Value::Object(m) = message else { return };
    match str_of(&m, "type").unwrap_or("") {
        "ready" => {
            if app.editor.on_ready() {
                app.on_reload();
            }
            crate::desktop::end_start_scheme(app);
        }
        "changed" => {
            let Some(id) = str_of(&m, "docId") else { return };
            let text = str_of(&m, "text").unwrap_or("");
            // The save protocol (6.2): optional for a page without it.
            let seq = m.get("seq").and_then(Value::as_u64);
            let version = m.get("version").and_then(Value::as_u64);
            let untitled = app.lock().tabs.find_by_id(id).map(|t| t.is_untitled());
            let effect = match untitled {
                Some(true) => {
                    let mut st = app.lock();
                    app.store_unsaved(&mut st, id, text);
                    match st.tabs.find_by_id(id).and_then(|t| t.save_error.clone()) {
                        Some(error) => Some(SyncEffect::WriteFailed { doc_id: id.to_owned(), path: "the unsaved store".into(), error: error.message, os_error: None, seq }),
                        None => seq.map(|seq| SyncEffect::Written { doc_id: id.to_owned(), seq }),
                    }
                }
                // The file write runs without the state, so the window never waits for the disk (A3).
                Some(false) => app.write_tab(id, |tab| DiskSync::plan_changed(tab, text, seq, version)).and_then(|done| done.effect),
                None => None,
            };
            // A failed write keeps the tab dirty, and the next good write clears it (TabInfo).
            app.sync_tab_state(&app.lock());
            if let Some(effect) = effect {
                app.post_effect(effect);
            }
        }
        "dirty" => {
            let Some(id) = str_of(&m, "docId") else { return };
            let mut st = app.lock();
            if let Some(tab) = st.tabs.find_by_id_mut(id) {
                tab.is_dirty = m.get("dirty") == Some(&Value::Bool(true));
                // The page reports text at once, and its `changed` waits for the autosave delay.
                tab.had_text |= tab.is_untitled() && tab.is_dirty;
                app.sync_tab_state(&st);
            }
        }
        "viewState" => {
            let (Some(id), Some(state)) = (str_of(&m, "docId"), m.get("state").and_then(Value::as_object)) else { return };
            let mut st = app.lock();
            if let Some(tab) = st.tabs.find_by_id_mut(id) {
                tab.view_state = Some(state.clone());
                if tab.session_ref().is_some() {
                    app.schedule_save();
                }
            }
        }
        "openLink" => {
            let doc = str_of(&m, "docId").map(str::to_owned);
            let kind = str_of(&m, "kind").unwrap_or("").to_owned();
            let target = str_of(&m, "target").unwrap_or("").trim().to_owned();
            if target.is_empty() {
                return;
            }
            spawn(app, move |app| app.on_link(doc.as_deref(), &kind, &target));
        }
        "shortcut" => {
            let key = str_of(&m, "key").unwrap_or("").to_owned();
            spawn(app, move |app| shortcut(app, &key));
        }
        "contentWidth" => {
            let width = m.get("width").and_then(Value::as_f64);
            let mut st = app.lock();
            app.set_content_width(&mut st, width, true);
        }
        "palette" => match Palette::from_message(&Value::Object(m.clone())) {
            Some(palette) => {
                let mut st = app.lock();
                st.settings.palette = Some(palette);
                app.theme_changed(&st);
            }
            None => log::warn!("Bad palette from the editor."),
        },
        "zoom" => app.step_zoom(m.get("step").and_then(Value::as_f64).unwrap_or(0.0)),
        "response" => app.editor.on_response(&m),
        "spell" => {
            let Some(chunks) = m.get("chunks").and_then(Value::as_array) else { return };
            let chunks: Vec<(Value, String)> = chunks
                .iter()
                .filter_map(Value::as_object)
                .map(|c| (c.get("id").cloned().unwrap_or(Value::Null), str_of(c, "text").unwrap_or("").to_owned()))
                .collect();
            let req_id = m.get("reqId").cloned().unwrap_or(Value::Null);
            spawn(app, move |app| {
                let enabled = app.lock().settings.spellcheck.enabled;
                let errors = if enabled { app.spell.check(chunks.iter().map(|(_, t)| t.clone()).collect()) } else { vec![Vec::new(); chunks.len()] };
                let results: Vec<Value> = chunks
                    .iter()
                    .zip(errors)
                    .map(|((id, _), e)| json!({ "id": id, "errors": e.iter().map(|(s, l)| json!({ "start": s, "length": l })).collect::<Vec<_>>() }))
                    .collect();
                app.editor.post(json!({ "type": "spellResult", "reqId": req_id, "results": results }));
            });
        }
        "spellSuggest" => {
            let Some(word) = str_of(&m, "word").map(str::to_owned) else { return };
            let req_id = m.get("reqId").cloned().unwrap_or(Value::Null);
            spawn(app, move |app| {
                let suggestions = app.spell.suggest(&word);
                app.editor.post(json!({ "type": "spellSuggestResult", "reqId": req_id, "suggestions": suggestions }));
            });
        }
        "spellAdd" => {
            let Some(word) = str_of(&m, "word").map(str::trim).filter(|w| !w.is_empty()) else { return };
            let mut st = app.lock();
            if !st.settings.spellcheck.words.iter().any(|w| w == word) {
                st.settings.spellcheck.words.push(word.to_owned());
                app.spell_changed(&st);
            }
        }
        "spellIgnore" => {
            let Some(word) = str_of(&m, "word") else { return };
            app.lock().spell_ignored.push(word.to_owned());
            app.spell.ignore(word);
            app.editor.post(json!({ "type": "spellChanged" }));
        }
        "shellCall" => {
            let Some(method) = str_of(&m, "method").map(str::to_owned) else { return };
            let call_id = m.get("callId").cloned().unwrap_or(Value::Null);
            let params = m.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
            spawn(app, move |app| {
                let reply = match shell_call(app, &method, &params) {
                    Ok(result) => json!({ "type": "shellReply", "callId": call_id, "result": result }),
                    // The page shows the error in the UI language. Agents get English (20.3).
                    Err(e) => json!({ "type": "shellReply", "callId": call_id, "error": { "message": zettelblock_core::i18n::localize_error(&e) } }),
                };
                app.editor.post(reply);
            });
        }
        // The place of the HTML maximize button, for the snap layouts of Windows 11.
        "captionRect" => crate::snap_overlay::on_caption_rect(app, &m),
        // The answer to a web dialog (19.6, W4).
        "dialogResult" => {
            if let (Some(id), Some(choice)) = (str_of(&m, "dialogId"), str_of(&m, "choice")) {
                app.web_dialogs.on_result(app, id, choice);
            }
        }
        _ => {}
    }
}

/// The side of a page call: left, right, top, bottom, or null to join the pane.
fn page_side(p: &Map<String, Value>) -> R<Option<zettelblock_core::panes::Side>> {
    match p.get("side") {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_str().and_then(zettelblock_core::panes::Side::from_page).map(Some).ok_or_else(|| "Parameter side must be left, right, top, bottom, or null.".into()),
    }
}

/// A window command of the page. Under the test switch every one but close answers
/// NO_FOCUS_REFUSAL (crate::window_change_allowed). A failure of the window is only logged.
fn window_command(app: &App, action: &str) -> R<()> {
    let Some(window) = app.handle.get_webview_window("main") else { return Ok(()) };
    if action != "close" {
        crate::window_change_allowed()?;
    }
    let result = match action {
        "minimize" => window.minimize(),
        "maximize" => window.maximize(),
        "restore" => window.unmaximize(),
        "close" => window.close(),
        "startDrag" => window.start_dragging(),
        _ => Ok(()),
    };
    #[cfg(target_os = "linux")]
    if action == "startDrag" && result.is_ok() {
        crate::press_release::after_window_grab(&window);
    }
    if let Err(e) = result {
        log::warn!("Window command {action} failed: {e}");
    }
    Ok(())
}

/// ShortcutRouter.Execute (6.1).
pub fn shortcut(app: &Arc<App>, chord: &str) {
    let key = keymap::normalize(chord);
    let fixed = app.lock().keymap.fixed_tab(&key);
    if let Some(n) = fixed {
        app.activate_index(if n == 9 { None } else { Some(n - 1) });
        return;
    }
    let Some(action) = app.lock().keymap.action_for(&key) else { return };
    run_action(app, action);
}

/// One keymap action (13.1), from a shortcut or the macOS menu bar. The
/// actions of the editor (find, the column width) go to the page as `command`.
pub fn run_action(app: &Arc<App>, action: &str) {
    let active = app.lock().tabs.active_id().map(str::to_owned);
    match action {
        "newTab" => {
            app.new_sheet();
        }
        "openFiles" => crate::dialogs::open_files_dialog(app),
        "save" => {
            if let Some(id) = active {
                if app.lock().tabs.find_by_id(&id).is_some_and(|t| t.is_untitled()) {
                    crate::dialogs::save_as_dialog(app, &id);
                } else if let Ok(Outcome::NotDone) = app.save(&id, true) {
                    crate::dialogs::save_failed(app, &id);
                }
            }
        }
        "saveAs" => {
            if let Some(id) = active {
                crate::dialogs::save_as_dialog(app, &id);
            }
        }
        "closeTab" => {
            if let Some(id) = active {
                if let Err(e) = app.close(&id, true) {
                    log::warn!("Shortcut failed: {e}");
                }
            }
        }
        "reopenClosedTab" => app.reopen_closed(),
        "nextTab" => app.activate_relative(1),
        "previousTab" => app.activate_relative(-1),
        "settings" => {
            if app.editor.is_ready() {
                crate::activate_window(&app.handle);
                app.editor.post(json!({ "type": "command", "action": "settings" }));
            }
        }
        "zoomIn" => app.step_zoom(1.0),
        "zoomOut" => app.step_zoom(-1.0),
        "zoomReset" => app.step_zoom(0.0),
        // The editor actions (find, width, agent undo, formatting) belong to the page. A key
        // reaches the page itself, and a menu item of the macOS menu bar sends the action as a command.
        _ if zettelblock_core::keymap::find_action(action).is_some_and(|a| a.editor_owned) => {
            app.editor.post(json!({ "type": "command", "action": action }))
        }
        _ => {}
    }
}

/// A local folder path that the page may name: on Windows a drive path such
/// as C:\Notes (not UNC, not a device path), on macOS and Linux an absolute
/// path. In both cases the network guard must allow it with no open
/// document, so a mapped network drive or a link to a share does not pass,
/// and no check of the path contacts a server.
pub fn is_local_folder_path(path: Option<&str>) -> bool {
    let Some(path) = path else { return false };
    let shape = if cfg!(windows) {
        let b = path.as_bytes();
        b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
    } else {
        path.starts_with('/')
    };
    shape && !zettelblock_core::guard::leads_to_blocked(path, &zettelblock_core::guard::allow_none)
}

/// The control methods that the page calls through shellCall as an agent would,
/// with the same checks of their parameters.
const PAGE_CONTROL_METHODS: [Method; 5] = [Method::SetTheme, Method::SetContentWidth, Method::SetViewMode, Method::FocusTab, Method::Rename];

/// shellCall (4 and 19.4): the control methods, the window methods,
/// and the section 7 methods that the page may call. The page never names a
/// file path, so the calls open and editor, and new or save with a path, are refused.
pub fn shell_call(app: &Arc<App>, method: &str, p: &Map<String, Value>) -> R<Value> {
    // The section 7 methods that the page may call as they are (19.4). They name no
    // file path. The page's own forms of closeTab, new, save and the settings follow.
    if let Some(m) = Method::parse(method).filter(|m| PAGE_CONTROL_METHODS.contains(m)) {
        return app.handle(m, p.clone());
    }
    match method {
        // Agent permissions (8.2): only the Settings page changes them, and no control method can.
        zettelblock_core::permissions::SET_METHOD => app.set_agent_permissions(p),
        "getSettings" => Ok(app.settings_json(&app.lock())),
        // The privacy note of What's new (19.5): only the user dismisses it, so this
        // is a page-only call with no pipe method and no MCP tool.
        "privacyNoticeSeen" => {
            let version = str_of(p, "version").ok_or("Parameter version is required.")?;
            let file = app.settings_file.with_file_name(zettelblock_core::settings::PRIVACY_NOTICE_FILE);
            zettelblock_core::settings::set_privacy_notice_seen(&file, version).map_err(|e| zettelblock_core::error::ShellError::from(&e))?;
            *app.privacy_notice_seen.locked() = version.to_owned();
            Ok(json!({ "ok": true }))
        }
        "updateSettings" => {
            if let Some(sheet) = p.get("newSheet").and_then(Value::as_object) {
                if sheet.contains_key("folder") && !is_local_folder_path(str_of(sheet, "folder")) {
                    // No network place passes the check, also not a mapped drive or a link to a share.
                    return Err(zettelblock_core::i18n::keyed_error("native.web.new_sheets_can_only_be", vec![]));
                }
            }
            app.update_settings(p, true)
        }
        "spellInfo" => Ok(crate::spell::spell_info(&app.spell.supported())),
        "folderDialog" => Ok(json!({ "path": crate::dialogs::pick_folder(app, str_of(p, "defaultPath")) })),
        "openExternal" => {
            let target = str_of(p, "target").unwrap_or("");
            let refuse = || "openExternal takes an https link or the language settings only.".to_owned();
            // Open exactly what passed the check: the fixed settings target, or
            // the normalized form of the parsed URL (never the raw text).
            let to_open = if cfg!(windows) && target == "ms-settings:regionlanguage" {
                target.to_owned()
            } else {
                if target.chars().any(|c| c.is_control() || c == '\\') {
                    return Err(refuse().into());
                }
                let url = url::Url::parse(target).map_err(|_| refuse())?;
                if url.scheme() != "https" || url.host_str().is_none_or(str::is_empty) {
                    return Err(refuse().into());
                }
                url.to_string()
            };
            crate::open_url(&app.handle, &to_open)?;
            Ok(json!({ "ok": true }))
        }
        "readNotices" => {
            // The bundles put the file in the resource folder (the install folder on
            // Windows, Contents/Resources on macOS, /usr/lib/<app> on Linux). The
            // portable zip puts it next to the program.
            let resource = tauri::Manager::path(&app.handle).resource_dir().ok();
            let folders: Vec<_> = [resource, crate::app_folder()].into_iter().flatten().collect();
            notices_in(&folders)
        }
        "agentsInfo" => Ok(crate::skills::agents_info()),
        "agentConnect" => {
            let agent = str_of(p, "agent").unwrap_or("");
            let remove = p.get("remove") == Some(&Value::Bool(true));
            let path = crate::skills::connect(agent, remove)?;
            Ok(json!({ "ok": true, "path": path }))
        }
        "windowCommand" => {
            match str_of(p, "action").unwrap_or("") {
                "startResize" => {
                    crate::window_change_allowed()?;
                    start_resize(app, str_of(p, "edge").unwrap_or(""))?
                }
                "showMenu" => {
                    crate::window_change_allowed()?;
                    let x = p.get("x").and_then(Value::as_f64).unwrap_or(0.0);
                    let y = p.get("y").and_then(Value::as_f64).unwrap_or(0.0);
                    crate::window_menu::show(app, x, y);
                }
                action @ ("minimize" | "maximize" | "restore" | "close" | "startDrag") => window_command(app, action)?,
                other => return Err(format!("Unknown window action \"{other}\".").into()),
            }
            Ok(json!({ "ok": true }))
        }
        "tabOrder" => {
            let order: Vec<String> = p.get("order").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()).unwrap_or_default();
            let mut st = app.lock();
            // Inside each pane only: paneMoveTab moves a tab to another pane.
            st.layout.apply_order(&order);
            st.sync_tab_order();
            app.schedule_save();
            match str_of(p, "activeTabId") {
                Some(id) if st.tabs.active_id() != Some(id) && st.tabs.find_by_id(id).is_some() => app.activate_locked(&mut st, id),
                _ => app.sync_tab_state(&st),
            }
            Ok(json!({ "ok": true }))
        }
        // The panes. The Shell owns the tree. The page draws it and
        // sends these moves. Page-only: agents arrange panes with open and its place.
        "paneMoveTab" => {
            let tab = required_tab(app, p)?;
            let pane = str_of(p, "paneId").ok_or("Parameter paneId is required.")?;
            let index = p.get("index").and_then(Value::as_u64).map(|i| i as usize);
            let side = page_side(p)?;
            let mut st = app.lock();
            st.layout.move_tab(&tab, pane, side, index, true)?;
            app.layout_changed(&mut st);
            Ok(json!({ "ok": true }))
        }
        "paneFocus" => {
            let pane = str_of(p, "paneId").ok_or("Parameter paneId is required.")?;
            let mut st = app.lock();
            st.layout.focus(pane)?;
            app.layout_changed(&mut st);
            Ok(json!({ "ok": true }))
        }
        "paneSizes" => {
            let split = str_of(p, "splitId").ok_or("Parameter splitId is required.")?;
            let sizes: Vec<f64> = p.get("sizes").and_then(Value::as_array).map(|a| a.iter().map(|v| v.as_f64().unwrap_or(f64::NAN)).collect()).unwrap_or_default();
            let mut st = app.lock();
            st.layout.set_sizes(split, &sizes)?;
            app.layout_changed(&mut st);
            Ok(json!({ "ok": true }))
        }
        "panesCollapsed" => {
            app.lock().layout.collapsed = p.get("collapsed").and_then(Value::as_bool).unwrap_or(false);
            Ok(json!({ "ok": true }))
        }
        "fileDropPlace" => {
            let drop_id = str_of(p, "dropId").ok_or("Parameter dropId is required.")?;
            let index = p.get("index").and_then(Value::as_u64).map(|i| i as usize);
            Ok(json!({ "ok": app.place_dropped(drop_id, str_of(p, "paneId"), page_side(p)?, index) }))
        }
        "reopenClosedTab" => {
            let before = app.lock().tabs.active_id().map(str::to_owned);
            app.reopen_closed();
            let st = app.lock();
            let tab = st.tabs.active().filter(|t| Some(t.doc_id.as_str()) != before.as_deref()).map(|t| crate::api::info(t, true));
            Ok(json!({ "tab": tab }))
        }
        "closeOtherTabs" => {
            let keep = required_tab(app, p)?;
            let others: Vec<String> = app.lock().tabs.tabs.iter().map(|t| t.doc_id.clone()).filter(|id| *id != keep).collect();
            for id in others {
                // An interactive close, as the user's own action. A Cancel stops the rest. A tab
                // that another program changed stays open for the page's question, and the
                // next one goes on.
                if app.close(&id, true)? == Outcome::NotDone {
                    break;
                }
            }
            Ok(json!({ "ok": true }))
        }
        "revealInFolder" => {
            let id = required_tab(app, p)?;
            let path = app.lock().tabs.find_by_id(&id).and_then(|t| t.path.clone()).ok_or("The tab has no file yet.")?;
            use tauri_plugin_opener::OpenerExt;
            app.handle.opener().reveal_item_in_dir(&path).map_err(|e| crate::opener_message(&e))?;
            Ok(json!({ "ok": true }))
        }
        "openDialog" => {
            let paths = crate::dialogs::pick_files(app, p.get("multiple") != Some(&Value::Bool(false)));
            app.open_files(&paths, true, &std::collections::HashMap::new());
            Ok(json!({ "paths": paths }))
        }
        "saveDialog" => {
            let id = required_tab(app, p)?;
            Ok(json!({ "path": crate::dialogs::save_as_dialog(app, &id) }))
        }
        "clipboardRead" => {
            use tauri_plugin_clipboard_manager::ClipboardExt;
            Ok(json!({
                "text": app.handle.clipboard().read_text().unwrap_or_default(),
                "html": clipboard_html(),
            }))
        }
        // Updates (18.8): only the page asks, and agents have no such method.
        "updateCommand" => crate::updater::command(app, str_of(p, "action").unwrap_or("")).map(|()| json!({ "ok": true })),
        // Linux AppImage: "Add to the applications menu" (18.6). No paths from the page.
        "appMenu" => crate::app_menu::call(str_of(p, "action").unwrap_or("status")),
        // The page never names a file path: paths come from native dialogs (19.8).
        "closeTab" => {
            let id = required_tab(app, p)?;
            Ok(app.close(&id, true)?.reply())
        }
        // The recovery bar (3.2): openSeparately or discard, after the page's question.
        "recoveryAction" => {
            let id = required_tab(app, p)?;
            app.recovery_action(&id, str_of(p, "action").unwrap_or(""))?;
            Ok(json!({ "ok": true }))
        }
        "new" if !p.contains_key("path") => {
            let id = app.new_sheet();
            let st = app.lock();
            let tab = st.tabs.find_by_id(&id).map(|t| crate::api::info(t, st.tabs.active_id() == Some(id.as_str())));
            Ok(json!({ "tab": tab }))
        }
        "save" if !p.contains_key("path") => {
            let id = required_tab(app, p).or_else(|_| app.lock().tabs.active_id().map(str::to_owned).ok_or_else(no_tab_open))?;
            if app.lock().tabs.find_by_id(&id).is_some_and(|t| t.is_untitled()) {
                return Ok(json!({ "ok": crate::dialogs::save_as_dialog(app, &id).is_some() }));
            }
            Ok(app.save(&id, true)?.reply())
        }
        "new" | "save" => Err(format!("The Tauri shell does not take {method} with a path.").into()),
        _ => Err(format!("The Tauri shell does not take {method}.").into()),
    }
}

/// The largest HTML flavor that clipboardRead gives to the page. Above it
/// the page gets only the text, so a very large copy does not stall the IPC.
const CLIPBOARD_HTML_MAX: usize = 8 * 1024 * 1024;

/// The HTML flavor of the clipboard for clipboardRead (18.4), or None when the
/// clipboard holds no HTML, the read fails, or the HTML is too large. All
/// three platforms give only the copied fragment, the same kind of HTML as a
/// browser paste event.
fn clipboard_html() -> Option<String> {
    let html = arboard::Clipboard::new().ok()?.get().html().ok()?;
    #[cfg(windows)]
    let html = cf_html_fragment(&html).to_owned();
    clipboard_html_limit(html)
}

fn clipboard_html_limit(html: String) -> Option<String> {
    (!html.trim().is_empty() && html.len() <= CLIPBOARD_HTML_MAX).then_some(html)
}

/// The fragment of a Windows "HTML Format" block. arboard cuts the fragment
/// itself only when the offsets have no padding. Some writers pad them with
/// spaces, and then arboard gives the whole block with its header. This cuts
/// by the offsets (trimmed), else by the StartFragment and EndFragment
/// comments. Text without the header comes back as it is, without end NULs.
#[cfg_attr(not(windows), allow(dead_code))]
fn cf_html_fragment(raw: &str) -> &str {
    let raw = raw.trim_end_matches('\0');
    if !raw.starts_with("Version:") {
        return raw;
    }
    let offset = |key: &str| -> Option<usize> {
        raw.lines()
            .take_while(|line| !line.starts_with('<'))
            .find_map(|line| line.strip_prefix(key)?.strip_prefix(':'))
            .and_then(|value| value.trim().parse().ok())
    };
    if let (Some(start), Some(end)) = (offset("StartFragment"), offset("EndFragment")) {
        if let Some(fragment) = raw.get(start..end.min(raw.len())) {
            return fragment;
        }
    }
    const OPEN: &str = "<!--StartFragment-->";
    match (raw.find(OPEN), raw.find("<!--EndFragment-->")) {
        (Some(start), Some(end)) if start + OPEN.len() <= end => &raw[start + OPEN.len()..end],
        _ => raw,
    }
}

fn required_tab(app: &App, p: &Map<String, Value>) -> R<String> {
    let id = str_of(p, "tabId").ok_or("Parameter tabId is required.")?;
    if app.lock().tabs.find_by_id(id).is_none() {
        return Err(no_such_tab(id));
    }
    Ok(id.to_owned())
}

/// windowCommand startResize (Linux own title bar, 18.3.8).
fn start_resize(app: &App, edge: &str) -> R<()> {
    use tauri_runtime::ResizeDirection as D;
    let direction = match edge {
        "n" => D::North,
        "ne" => D::NorthEast,
        "e" => D::East,
        "se" => D::SouthEast,
        "s" => D::South,
        "sw" => D::SouthWest,
        "w" => D::West,
        "nw" => D::NorthWest,
        _ => return Err("Parameter edge must be n, ne, e, se, s, sw, w, or nw.".into()),
    };
    let webview_window = app.handle.get_webview_window("main").ok_or("The window is not open.")?;
    webview_window.as_ref().window().start_resize_dragging(direction).map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    crate::press_release::after_window_grab(&webview_window);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The missing license texts carry their key: the English of the catalog, and the German by key.
    #[test]
    fn missing_license_texts_show_in_the_users_language() {
        use zettelblock_core::i18n::{Lang, localize_error_in, t_in};
        let e = license_texts_missing();
        assert_eq!(e.key, Some("native.web.the_license_texts_are_missing"));
        assert_eq!(e.message, "The license texts are missing from this installation. Install Zettelblock again.");
        assert_eq!(localize_error_in(Lang::De, &e), t_in(Lang::De, "native.web.the_license_texts_are_missing"));
        assert_ne!(localize_error_in(Lang::De, &e), e.message);
    }

    /// readNotices gives the text of the first folder that holds the file, and the keyed error when
    /// none does.
    #[test]
    fn read_notices_gives_the_text_or_the_keyed_error() {
        let base = std::env::temp_dir().join(format!("zb-notices-{}", std::process::id()));
        let (empty, full) = (base.join("empty"), base.join("full"));
        std::fs::create_dir_all(&empty).unwrap();
        std::fs::create_dir_all(&full).unwrap();
        std::fs::write(full.join("THIRD_PARTY_NOTICES.md"), "# Notices").unwrap();
        let missing = notices_in(&[empty.clone(), base.join("absent")]);
        let found = notices_in(&[empty.clone(), full.clone()]);
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(missing.unwrap_err().key, Some("native.web.the_license_texts_are_missing"));
        assert_eq!(found.unwrap(), json!({ "text": "# Notices" }));
        assert_eq!(notices_in(&[]).unwrap_err().key, Some("native.web.the_license_texts_are_missing"));
    }

    #[test]
    fn clipboard_html_keeps_html_and_drops_empty_or_too_large() {
        assert_eq!(clipboard_html_limit("<b>x</b>".into()).as_deref(), Some("<b>x</b>"));
        assert_eq!(clipboard_html_limit(" \r\n".into()), None);
        assert_eq!(clipboard_html_limit("x".repeat(CLIPBOARD_HTML_MAX + 1)), None);
        assert!(clipboard_html_limit("x".repeat(CLIPBOARD_HTML_MAX)).is_some());
    }

    /// Builds a Windows "HTML Format" block with offsets padded by `pad`.
    fn cf_html(fragment: &str, pad: &str) -> String {
        let head_len = |n: usize| format!(
            "Version:0.9\r\nStartHTML:{n:09}{pad}\r\nEndHTML:{n:09}{pad}\r\nStartFragment:{n:09}{pad}\r\nEndFragment:{n:09}{pad}\r\n"
        ).len();
        let head = head_len(0);
        let pre = "<html><body><!--StartFragment-->";
        let post = "<!--EndFragment--></body></html>";
        let (start, end) = (head + pre.len(), head + pre.len() + fragment.len());
        format!(
            "Version:0.9\r\nStartHTML:{head:09}{pad}\r\nEndHTML:{:09}{pad}\r\nStartFragment:{start:09}{pad}\r\nEndFragment:{end:09}{pad}\r\n{pre}{fragment}{post}\0",
            end + post.len()
        )
    }

    #[test]
    fn cf_html_fragment_cuts_by_offsets_with_or_without_padding() {
        let fragment = "<p>Grüße <b>bold</b></p>";
        assert_eq!(cf_html_fragment(&cf_html(fragment, "")), fragment);
        assert_eq!(cf_html_fragment(&cf_html(fragment, "      ")), fragment);
    }

    #[test]
    fn cf_html_fragment_falls_back_to_the_comments_and_keeps_plain_html() {
        let bad_offsets = "Version:0.9\r\nStartFragment:999999\r\nEndFragment:x\r\n<html><body><!--StartFragment--><i>a</i><!--EndFragment--></body></html>";
        assert_eq!(cf_html_fragment(bad_offsets), "<i>a</i>");
        assert_eq!(cf_html_fragment("<b>x</b>\0"), "<b>x</b>");
        assert_eq!(cf_html_fragment("Version:0.9\r\n<p>no marks</p>"), "Version:0.9\r\n<p>no marks</p>");
    }
}
