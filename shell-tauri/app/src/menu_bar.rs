//! The macOS menu bar (ARCHITECTURE.md 18.3.8).
//!
//! - The app menu: About, Settings, Services, Hide, Hide Others, Show All, Quit.
//! - File: New Tab, Open, Save, Save As, Reopen Closed Tab, Close Tab.
//! - Edit: Undo, Redo, Cut, Copy, Paste (the system items, because WKWebView
//!   ignores Cmd+C and Cmd+V without them), Paste as plain text, Select All,
//!   Find, Find and Replace.
//! - Format: the 17 format actions (bold to quote) in three groups.
//! - View: zoom, the text column width, line numbers and the word count,
//!   Enter Full Screen.
//! - Window: Minimize, Zoom, Next Tab, Previous Tab (the macOS Window menu).
//!
//! Each item of the keymap shows the chord of the user and calls the same
//! action as its shortcut (`web::run_action`). The Shell builds the menu again
//! when the keymap changes. The menu takes its chords before the page, so the
//! page gets the editor actions (find, width) as `command`.
//!
//! The menu builds on every system (the debug hook `menuCheck` checks it on
//! Windows), but only macOS shows it.

use std::sync::Arc;

use serde_json::{Value, json};
use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Wry};
use zettelblock_core::i18n::{t, tf};
use zettelblock_core::keymap::Keymap;

use crate::shell::App;

/// The id prefix of a keymap item. The rest is the action name.
const ACTION: &str = "action:";
const QUIT: &str = "quit";

/// A key of a chord (13.2) as a key of a menu accelerator, or None.
fn accelerator_key(key: &str) -> Option<String> {
    let named = match key {
        "plus" => "Equal",
        "minus" => "Minus",
        "comma" => "Comma",
        "period" | "." => "Period",
        "slash" | "/" => "Slash",
        "semicolon" | ";" => "Semicolon",
        "quote" | "'" => "Quote",
        "backquote" | "`" => "Backquote",
        "bracketleft" | "[" => "BracketLeft",
        "bracketright" | "]" => "BracketRight",
        "arrowleft" => "ArrowLeft",
        "arrowright" => "ArrowRight",
        "arrowup" => "ArrowUp",
        "arrowdown" => "ArrowDown",
        "tab" => "Tab",
        "enter" => "Enter",
        "escape" => "Escape",
        "space" => "Space",
        "backspace" => "Backspace",
        "delete" => "Delete",
        "home" => "Home",
        "end" => "End",
        "pageup" => "PageUp",
        "pagedown" => "PageDown",
        other => {
            if zettelblock_core::keymap::is_function_key(other) {
                return Some(other.to_uppercase());
            }
            let mut chars = other.chars();
            return match (chars.next(), chars.next()) {
                (Some(c), None) if c.is_ascii_alphanumeric() => Some(c.to_ascii_uppercase().to_string()),
                _ => None,
            };
        }
    };
    Some(named.to_owned())
}

/// A chord of the keymap as a menu accelerator: "cmd+shift+s" gives
/// "Cmd+Shift+S". None for a key that a menu cannot show.
pub fn accelerator(chord: &str) -> Option<String> {
    let parts: Vec<&str> = chord.split('+').collect();
    let (key, mods) = parts.split_last()?;
    let mut out: Vec<String> = mods
        .iter()
        .map(|m| match *m {
            "ctrl" => "Ctrl",
            "cmd" => "Cmd",
            "alt" => "Alt",
            _ => "Shift",
        })
        .map(str::to_owned)
        .collect();
    out.push(accelerator_key(key)?);
    Some(out.join("+"))
}

/// One item of the keymap with the chord of the user. An accelerator that the
/// menu cannot parse leaves the item without one (the key still works in the page).
fn action_item(handle: &AppHandle, keymap: &Keymap, action: &str, label: &str, bad: &mut Vec<String>) -> tauri::Result<MenuItem<Wry>> {
    let id = format!("{ACTION}{action}");
    let accel = keymap.chord_of(action).and_then(accelerator);
    match MenuItem::with_id(handle, &id, label, true, accel.as_deref()) {
        Ok(item) => Ok(item),
        Err(e) => {
            bad.push(format!("{action}: {} ({e})", accel.unwrap_or_default()));
            MenuItem::with_id(handle, &id, label, true, None::<&str>)
        }
    }
}

/// Builds the whole menu bar. `bad` gets the accelerators that did not parse.
pub fn build(handle: &AppHandle, keymap: &Keymap, bad: &mut Vec<String>) -> tauri::Result<Menu<Wry>> {
    let h = handle;
    let mut item = |action: &str, label: &str| action_item(h, keymap, action, label, bad);
    let settings = item("settings", &t("native.menu_bar.settings"))?;
    let new_tab = item("newTab", &t("native.menu_bar.new_tab"))?;
    let open = item("openFiles", &t("native.menu_bar.open"))?;
    let save = item("save", &t("native.menu_bar.save"))?;
    let save_as = item("saveAs", &t("native.menu_bar.save_as"))?;
    let reopen = item("reopenClosedTab", &t("native.menu_bar.reopen_closed_tab"))?;
    let close = item("closeTab", &t("native.menu_bar.close_tab"))?;
    let find = item("find", &t("native.menu_bar.find"))?;
    // The editor action of the right-click menu (19.6). The page runs it as a command.
    let paste_plain = item("pastePlainText", &t("ui.editmenu.paste_plain_text"))?;
    let find_replace = item("findReplace", &t("native.menu_bar.find_and_replace"))?;
    let zoom_in = item("zoomIn", &t("native.menu_bar.zoom_in"))?;
    let zoom_out = item("zoomOut", &t("native.menu_bar.zoom_out"))?;
    let zoom_reset = item("zoomReset", &t("native.menu_bar.actual_size"))?;
    let narrower = item("widthNarrower", &t("native.menu_bar.narrower_text_column"))?;
    let wider = item("widthWider", &t("native.menu_bar.wider_text_column"))?;
    let full = item("widthFull", &t("native.menu_bar.full_width_text_column"))?;
    // The view options of 5. The page runs them as commands. The labels are the
    // ones of Settings, Shortcuts, because each item shows and hides.
    let line_numbers = item("toggleLineNumbers", &t("settings.model.show_or_hide_line_numbers"))?;
    let word_count = item("toggleWordCount", &t("settings.model.show_or_hide_the_word"))?;
    let next_tab = item("nextTab", &t("native.menu_bar.next_tab"))?;
    let previous_tab = item("previousTab", &t("native.menu_bar.previous_tab"))?;
    // Format (5.2, 19.6): the 17 format actions in three groups, as the Format submenu of the page.
    let bold = item("bold", &t("native.menu_bar.bold"))?;
    let italic = item("italic", &t("native.menu_bar.italic"))?;
    let strikethrough = item("strikethrough", &t("native.menu_bar.strikethrough"))?;
    let highlight = item("highlight", &t("native.menu_bar.highlight"))?;
    let inline_code = item("inlineCode", &t("native.menu_bar.inline_code"))?;
    let link = item("link", &t("native.menu_bar.link"))?;
    let headings: Vec<MenuItem<Wry>> = (1..=6).map(|n| item(&format!("heading{n}"), &tf("native.menu_bar.heading_x", &[("n", &n.to_string())]))).collect::<tauri::Result<_>>()?;
    let normal_text = item("normalText", &t("native.menu_bar.normal_text"))?;
    let bullet_list = item("bulletList", &t("native.menu_bar.bullet_list"))?;
    let numbered_list = item("numberedList", &t("native.menu_bar.numbered_list"))?;
    let task_list = item("taskList", &t("native.menu_bar.task_list"))?;
    let quote = item("quote", &t("native.menu_bar.quote"))?;
    // CmdOrCtrl: Cmd+Q on macOS. The Windows check of the menu cannot show Cmd.
    let quit = MenuItem::with_id(h, QUIT, t("native.menu_bar.quit_zettelblock"), true, Some("CmdOrCtrl+Q"))?;
    let about = AboutMetadata { name: Some("Zettelblock".into()), version: Some(env!("CARGO_PKG_VERSION").into()), ..Default::default() };
    let sep = || PredefinedMenuItem::separator(h);

    let app_menu = Submenu::with_items(
        h,
        "Zettelblock",
        true,
        &[
            &PredefinedMenuItem::about(h, Some(&t("native.menu_bar.about_zettelblock")), Some(about))?,
            &sep()?,
            &settings,
            &sep()?,
            &PredefinedMenuItem::services(h, None)?,
            &sep()?,
            &PredefinedMenuItem::hide(h, None)?,
            &PredefinedMenuItem::hide_others(h, None)?,
            &PredefinedMenuItem::show_all(h, None)?,
            &sep()?,
            &quit,
        ],
    )?;
    let file = Submenu::with_items(h, t("native.menu_bar.file"), true, &[&new_tab, &open, &sep()?, &save, &save_as, &sep()?, &reopen, &close])?;
    let edit = Submenu::with_items(
        h,
        t("native.menu_bar.edit"),
        true,
        &[
            &PredefinedMenuItem::undo(h, None)?,
            &PredefinedMenuItem::redo(h, None)?,
            &sep()?,
            &PredefinedMenuItem::cut(h, None)?,
            &PredefinedMenuItem::copy(h, None)?,
            &PredefinedMenuItem::paste(h, None)?,
            &paste_plain,
            &PredefinedMenuItem::select_all(h, None)?,
            &sep()?,
            &find,
            &find_replace,
        ],
    )?;
    let (sep1, sep2) = (sep()?, sep()?);
    let mut format_items: Vec<&dyn tauri::menu::IsMenuItem<Wry>> = vec![&bold, &italic, &strikethrough, &highlight, &inline_code, &link, &sep1];
    format_items.extend(headings.iter().map(|i| i as &dyn tauri::menu::IsMenuItem<Wry>));
    format_items.extend([&normal_text as &dyn tauri::menu::IsMenuItem<Wry>, &sep2, &bullet_list, &numbered_list, &task_list, &quote]);
    let format = Submenu::with_items(h, t("native.menu_bar.format"), true, &format_items)?;
    let view = Submenu::with_items(
        h,
        t("native.menu_bar.view"),
        true,
        &[
            &zoom_in,
            &zoom_out,
            &zoom_reset,
            &sep()?,
            &narrower,
            &wider,
            &full,
            &sep()?,
            &line_numbers,
            &word_count,
            &sep()?,
            &PredefinedMenuItem::fullscreen(h, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        h,
        t("native.menu_bar.window"),
        true,
        &[&PredefinedMenuItem::minimize(h, None)?, &PredefinedMenuItem::maximize(h, Some(&t("native.menu_bar.zoom")))?, &sep()?, &next_tab, &previous_tab],
    )?;
    #[cfg(target_os = "macos")]
    window.set_as_windows_menu_for_nsapp()?;
    Menu::with_items(h, &[&app_menu, &file, &edit, &format, &view, &window])
}

/// macOS: shows the menu with this keymap (at start and after each keymap
/// change), on a thread of its own: the menu calls go through the main
/// thread, and the caller may hold the Shell lock.
pub fn install(handle: &AppHandle, keymap: &Keymap) {
    #[cfg(target_os = "macos")]
    {
        let handle = handle.clone();
        let keymap = keymap.clone();
        zettelblock_core::sync::spawn("zettelblock-menu-bar", move || install_now(&handle, &keymap));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (handle, keymap);
}

#[cfg(target_os = "macos")]
fn install_now(handle: &AppHandle, keymap: &Keymap) {
    {
        let mut bad = Vec::new();
        match build(handle, keymap, &mut bad) {
            Ok(menu) => {
                if let Err(e) = handle.set_menu(menu) {
                    log::warn!("Cannot show the menu bar: {e}");
                }
            }
            Err(e) => log::warn!("Cannot build the menu bar: {e}"),
        }
        for b in bad {
            log::warn!("Menu item without a key: {b}");
        }
    }
}

/// A click on a menu item (on the main thread). The actions can show dialogs
/// and wait, so they run on a worker thread.
pub fn on_event(app: &Arc<App>, id: &str) {
    if id == QUIT {
        crate::request_exit(&app.handle);
    } else if let Some(action) = id.strip_prefix(ACTION).map(str::to_owned) {
        let app = app.clone();
        zettelblock_core::sync::spawn("zettelblock-menu-action", move || crate::web::run_action(&app, &action));
    }
}

/// The debug hook `menuCheck`: builds the menu without showing it and lists
/// the items and their accelerators, so a test on Windows checks the macOS menu.
pub fn check(app: &App) -> Value {
    let keymap = app.lock().keymap.clone();
    let mut bad = Vec::new();
    match build(&app.handle, &keymap, &mut bad) {
        Ok(menu) => {
            let mut items = Vec::new();
            if let Ok(subs) = menu.items() {
                for sub in subs {
                    let Some(sub) = sub.as_submenu() else { continue };
                    let title = sub.text().unwrap_or_default();
                    let count = sub.items().map(|i| i.len()).unwrap_or(0);
                    items.push(json!({ "menu": title, "items": count }));
                }
            }
            json!({ "ok": true, "menus": items, "bad": bad })
        }
        Err(e) => json!({ "ok": false, "error": e.to_string(), "bad": bad }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accelerators() {
        assert_eq!(accelerator("cmd+shift+s").as_deref(), Some("Cmd+Shift+S"));
        assert_eq!(accelerator("cmd+comma").as_deref(), Some("Cmd+Comma"));
        assert_eq!(accelerator("cmd+plus").as_deref(), Some("Cmd+Equal"));
        assert_eq!(accelerator("cmd+alt+arrowleft").as_deref(), Some("Cmd+Alt+ArrowLeft"));
        assert_eq!(accelerator("ctrl+shift+tab").as_deref(), Some("Ctrl+Shift+Tab"));
        assert_eq!(accelerator("f5").as_deref(), Some("F5"));
        assert_eq!(accelerator("cmd+0").as_deref(), Some("Cmd+0"));
        assert_eq!(accelerator("cmd+shift+period").as_deref(), Some("Cmd+Shift+Period"));
        assert_eq!(accelerator("cmd+alt+1").as_deref(), Some("Cmd+Alt+1"));
        assert_eq!(accelerator("cmd+ä"), None);
    }
}
