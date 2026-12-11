//! Zettelblock shell on Tauri v2 (docs/ARCHITECTURE.md section 18).
//!
//! - `shell`: the app state and the document session.
//! - `editor`: the transport to the editor page (`editor_connect`, `editor_message`).
//! - `web`: messages from the page, shortcuts, and shellCall.
//! - `api`: the control methods of section 7.
//! - `dialogs`, `skills`, `spell`: native dialogs, the agent skill, spell check.
//!
//! The core logic (files, watcher, settings, links, guards, tabs, the control
//! channel) is in the crate `zettelblock-core`.

mod api;
mod app_menu;
#[cfg(test)]
mod catalog_guard;
mod desktop;
mod dialogs;
mod editor;
mod file_assoc;
#[cfg(all(windows, debug_assertions))]
mod focus_guard;
mod install;
mod macos_window;
mod menu_bar;
#[cfg(target_os = "linux")]
mod press_release;
mod shell;
mod skills;
mod snap_overlay;
mod spell;
mod stale_webview;
mod start_failure;
mod updater;
mod web;
mod window_menu;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Map, Value, json};
use tauri::http::{Response, header};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use zettelblock_core::control::{ControlClient, ControlServer};
use zettelblock_core::local_files::{self, SCHEME};
use zettelblock_core::settings::{self};
use zettelblock_core::theme_colours;
use zettelblock_core::unsaved::RecoveryCause;
use zettelblock_core::watcher::FileWatcher;

use crate::shell::App;
use zettelblock_core::sync::Locked;

/// A small logger to stderr. The app writes no log file.
struct StderrLog;

impl log::Log for StderrLog {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Info
    }
    fn log(&self, record: &log::Record) {
        if self.enabled(record.metadata()) && record.target().starts_with("zettelblock") {
            eprintln!("[{}] {}", record.level(), record.args());
        }
    }
    fn flush(&self) {}
}

/// The folder of the program (THIRD_PARTY_NOTICES.md and zblock live there).
pub fn app_folder() -> Option<PathBuf> {
    std::env::current_exe().ok()?.parent().map(PathBuf::from)
}

pub fn open_url(handle: &AppHandle, url: &str) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    handle.opener().open_url(url, None::<&str>).map_err(|e| opener_message(&e))
}

pub fn opener_message(error: &tauri_plugin_opener::Error) -> String {
    match error {
        tauri_plugin_opener::Error::Io(io) => zettelblock_core::error::io_message(io),
        other => other.to_string(),
    }
}

pub fn activate_window(handle: &AppHandle) {
    activate_window_with(handle, None);
}

/// The calls of activate_window_with since the start, also those that the test switch stops.
static ACTIVATE_REQUESTS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// How often something asked to bring the window to the front (the debug action windowRequests).
pub fn activate_requests() -> usize {
    ACTIVATE_REQUESTS.load(std::sync::atomic::Ordering::SeqCst)
}

/// True when zblock started the app for an agent (cli::BACKGROUND_ARG): the window then shows
/// without the keyboard focus, and on macOS the app does not take the front from the program that
/// the user works in. The user's own starts never have the option.
pub fn started_in_background() -> bool {
    static BACKGROUND: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *BACKGROUND.get_or_init(|| background_start(std::env::args().skip(1)))
}

fn background_start(args: impl IntoIterator<Item = String>) -> bool {
    args.into_iter().any(|a| a == zettelblock_core::cli::BACKGROUND_ARG)
}

/// A test run on a computer where a person keeps working: the window opens and stays
/// without the keyboard focus, so the person's typing never reaches a test document.
/// `ZETTELBLOCK_NO_FOCUS=1`, and only where the debug hooks are: a debug build that runs a
/// named instance, never the user's own instance and never a release build.
pub fn no_focus() -> bool {
    static NO_FOCUS: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *NO_FOCUS.get_or_init(|| no_focus_wanted(std::env::var("ZETTELBLOCK_NO_FOCUS").ok().as_deref(), cfg!(debug_assertions), settings::instance().as_deref()))
}

/// The answer to a window change that the test switch stops, so a test can tell it from a
/// change that happened.
pub const NO_FOCUS_REFUSAL: &str = "Not done: the app runs with ZETTELBLOCK_NO_FOCUS=1, and this window change would take the keyboard focus.";

/// Runs a change of the window state: show, maximize, restore, or minimize, or a window
/// action of the page for a pointer (a menu, a move, a resize). On Windows each of them can
/// change the foreground window (the window itself, or for minimize the next one), so under
/// the test switch (`no_focus`) none of them runs, and the caller gets NO_FOCUS_REFUSAL.
pub fn change_window(change: impl FnOnce() -> tauri::Result<()>) -> Result<(), String> {
    window_change_allowed()?;
    change().map_err(|e| e.to_string())
}

/// NO_FOCUS_REFUSAL under the test switch, for a window change that `change_window` cannot wrap.
pub fn window_change_allowed() -> Result<(), String> {
    if no_focus() { Err(NO_FOCUS_REFUSAL.to_owned()) } else { Ok(()) }
}

fn no_focus_wanted(value: Option<&str>, debug_build: bool, instance: Option<&str>) -> bool {
    value == Some("1") && zettelblock_core::permissions::debug_hooks_allowed(debug_build, instance)
}

/// Brings the window to the front. `startup_id`: the activation token of a
/// second start on Linux (`XDG_ACTIVATION_TOKEN` on Wayland,
/// `DESKTOP_STARTUP_ID` on X11). The window manager raises a window only with
/// the token of a user action. Windows: the second start allows the front
/// window change first (`AllowSetForegroundWindow` in `forward`).
pub fn activate_window_with(handle: &AppHandle, startup_id: Option<&str>) {
    ACTIVATE_REQUESTS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    // Showing or raising the window takes the focus on Windows (ShowWindow activates).
    if no_focus() {
        return;
    }
    let Some(window) = handle.get_webview_window("main") else { return };
    let _ = window.unminimize();
    let _ = window.show();
    #[cfg(target_os = "linux")]
    if let Some(id) = startup_id.filter(|id| !id.is_empty()).map(str::to_owned) {
        let w = window.clone();
        let _ = handle.run_on_main_thread(move || {
            use gtk::prelude::*;
            if let Ok(gtk_window) = w.gtk_window() {
                gtk_window.set_startup_id(&id);
                gtk_window.present();
            }
        });
        return;
    }
    let _ = startup_id;
    let _ = window.set_focus();
}

/// The activation token that the desktop gave this process (Linux), for the
/// running app of a second start.
fn startup_id() -> Option<String> {
    ["XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID"].iter().find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()))
}

/// The exit flow (3.2): write each tab, save the settings, then exit.
/// The tabs stay in the settings, so the next start restores them.
pub fn request_exit(handle: &AppHandle) {
    let app = handle.state::<Arc<App>>().inner().clone();
    if app.exiting.swap(true, Ordering::SeqCst) {
        return;
    }
    let worker = app.clone();
    let started = zettelblock_core::sync::spawn("zettelblock-exit", move || {
        prepare_exit(&worker);
        worker.handle.exit(0);
    });
    // A quit must happen. Without a thread the steps before it cannot run (they wait
    // for the page, which needs this thread), so the app exits at once.
    if started.is_none() {
        app.handle.exit(0);
    }
}

/// The steps of a quit before the process ends: the text of every tab is safe, and the
/// settings are saved. A quit and an update restart both use it.
pub fn prepare_exit(app: &Arc<App>) {
    app.exiting.store(true, Ordering::SeqCst);
    {
        // Untitled tabs come back at the next start, so a quit
        // stores the last text and asks nothing. Without a page, the last copy stays.
        let untitled: Vec<String> = app.lock().tabs.tabs.iter().filter(|t| t.is_untitled()).map(|t| t.doc_id.clone()).collect();
        for id in untitled {
            if let Some(text) = app.try_flush_and_read(&id, shell::CLOSE_TIMEOUT) {
                let mut st = app.lock();
                app.store_unsaved(&mut st, &id, &text);
            }
        }
        // File tabs: the last text reaches the file. Text that cannot (the file was deleted,
        // the write fails) becomes a recovery copy. A page that does not answer
        // gives the text that the Shell kept. Otherwise the disk has the last autosave.
        let ids: Vec<String> = app.lock().tabs.tabs.iter().filter(|t| !t.is_untitled()).map(|t| t.doc_id.clone()).collect();
        for id in ids {
            // The version and the base before the flush, whose autosave can show the tab a change
            // of another program.
            let Some((seen, base)) = app.lock().tabs.find_by_id(&id).map(|t| (t.disk_version, t.base().map(str::to_owned))) else { continue };
            let text = app.try_flush_and_read(&id, shell::CLOSE_TIMEOUT);
            let (text, deleted, path, mode) = {
                let st = app.lock();
                let Some(tab) = st.tabs.find_by_id(&id) else { continue };
                (text.or_else(|| tab.pending_text.clone()), tab.deleted_on_disk, tab.path.clone().unwrap_or_default(), tab.mode.clone())
            };
            let Some(text) = text else { continue };
            let done = if deleted { None } else { app.write_tab(&id, |tab| zettelblock_core::disk_sync::DiskSync::plan_ensure(tab, &text, Some(seen))) };
            if !done.as_ref().is_some_and(|done| done.ok) {
                // The copy keeps why, and the disk text that the edits started from.
                let cause = match &done {
                    _ if deleted => RecoveryCause::FileDeleted,
                    Some(done) if done.changed_on_disk() => RecoveryCause::ChangedOnDisk,
                    _ => RecoveryCause::WriteFailed,
                };
                app.store_recovery(&path, &mode, &text, base, cause);
            }
        }
        app.save_now();
    }
}

/// The page gives its channel for Shell to editor messages.
#[tauri::command]
fn editor_connect(channel: Channel<Value>, app: State<'_, Arc<App>>) {
    if app.editor.connect(channel) {
        // The page's ready came first (a reload): send the full state now, off the main
        // thread, because on_reload reads the files of the tabs.
        let app = app.inner().clone();
        zettelblock_core::sync::spawn("zettelblock-reload", move || app.on_reload());
    }
    // A new page sends its own captionRect when it knows the contract.
    snap_overlay::set_rect(app.inner(), None);
}

/// One message from the editor page (6.2, 19.4).
#[tauri::command(async)]
fn editor_message(message: Value, app: State<'_, Arc<App>>) {
    web::on_editor_message(app.inner(), message);
}

/// The command-line files, as full paths. Options that start with "--" are ignored.
fn argument_files() -> Vec<String> {
    let cwd = std::env::current_dir().unwrap_or_default();
    std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with("--"))
        .filter_map(|a| zettelblock_core::paths::full_path_from(&cwd, &a))
        .collect()
}

/// The second lock for starting outside a packaged parent (zblock is the first):
/// inside a package, the app starts itself again through the desktop shell, so
/// it runs outside the package with the real AppData and registry. True when
/// that start went out, and then this process ends. Not with ZETTELBLOCK_INSTANCE
/// in the environment (the test suites and development runs keep their
/// environment, which the shell does not pass on), and never twice.
fn relaunch_outside_package(instance: Option<&str>, files: &[String]) -> bool {
    use zettelblock_core::package;
    if !package::in_package() {
        return false;
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == package::RELAUNCHED_ARG) || std::env::var_os("ZETTELBLOCK_INSTANCE").is_some_and(|v| !v.is_empty()) {
        return false;
    }
    let Ok(exe) = std::env::current_exe() else { return false };
    let dir = exe.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
    // The options as they are (without the instance, which shell_args adds), then the
    // files as full paths: the shell starts the app in its own folder.
    let mut rest = vec![package::RELAUNCHED_ARG.to_owned()];
    rest.extend(args.into_iter().filter(|a| a.starts_with("--") && !a.starts_with(package::INSTANCE_ARG)));
    rest.extend(files.iter().cloned());
    match package::start_through_shell(&exe.to_string_lossy(), &package::shell_args(instance, &rest), &dir) {
        Ok(()) => true,
        Err(e) => {
            log::warn!("{e} Zettelblock runs inside the package of the app that started it.");
            false
        }
    }
}

/// A second start: give the files to the running app. True when it answered.
fn forward(instance: Option<&str>, files: &[String]) -> bool {
    let Ok(Some(mut client)) = ControlClient::connect(instance, Duration::from_secs(3)) else { return false };
    if client.call("ping", json!({})).is_err() {
        return false;
    }
    // Windows gives the front window only to the process of the user action:
    // this one. It passes the right on to the running app.
    #[cfg(windows)]
    if let Some(pid) = client.server_process_id() {
        // SAFETY: a plain call with a process id.
        let _ = unsafe { windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(pid) };
    }
    if !files.is_empty() {
        if let Err(e) = client.call("open", json!({ "paths": files, "focus": true })) {
            log::warn!("The running app could not open the files: {e}");
        }
    }
    let _ = client.call("window", json!({ "action": "activate", "startupId": startup_id() }));
    true
}

const MIN_WIDTH: f64 = 480.0;
const MIN_HEIGHT: f64 = 320.0;
/// The room, in logical pixels across and down, that a centered window keeps free of the work area
/// when it has to be made smaller to fit (create_window).
const OVERFLOW_MARGIN: f64 = 16.0;

/// The saved window placement (18.3.8): the bounds in logical
/// pixels when its title strip meets a monitor that exists now, else None (the
/// window then opens centered in the work area of the primary monitor, and smaller
/// when it would not fit there).
fn saved_bounds(handle: &AppHandle, p: &settings::WindowPlacement) -> Option<(f64, f64, f64, f64)> {
    if !(p.width >= MIN_WIDTH && p.height >= MIN_HEIGHT && p.left.is_finite() && p.top.is_finite()) {
        return None;
    }
    let monitors = handle.available_monitors().ok()?;
    // The title strip without its ends.
    let (tl, tt, tr, tb) = (p.left + 40.0, p.top, p.left + (p.width - 40.0).max(40.0), p.top + 32.0);
    let visible = monitors.iter().any(|m| {
        let scale = m.scale_factor();
        let (x, y) = (f64::from(m.position().x) / scale, f64::from(m.position().y) / scale);
        let (w, h) = (f64::from(m.size().width) / scale, f64::from(m.size().height) / scale);
        tl < x + w && tr > x && tt < y + h && tb > y
    });
    visible.then_some((p.left, p.top, p.width, p.height))
}

/// Remembers the placement of the main window in the settings (saved with the
/// next settings write). A maximized window keeps its last normal bounds, and a
/// minimized one changes nothing.
fn remember_placement(app: &Arc<App>, window: &tauri::Window) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let mut st = app.lock();
    let mut placement = st.settings.window.clone().unwrap_or_default();
    placement.maximized = maximized;
    if !maximized {
        let (Ok(scale), Ok(pos), Ok(size)) = (window.scale_factor(), window.outer_position(), window.inner_size()) else { return };
        placement.left = f64::from(pos.x) / scale;
        placement.top = f64::from(pos.y) / scale;
        placement.width = f64::from(size.width) / scale;
        placement.height = f64::from(size.height) / scale;
    }
    if st.settings.window.as_ref() != Some(&placement) && placement.width >= MIN_WIDTH {
        st.settings.window = Some(placement);
        drop(st);
        app.schedule_save();
    }
}

/// Windows: the browser's own keys are off (18.3.8). The page owns its keys: Find, zoom
/// and every shortcut come from the keymap. A browser key that the page does not take
/// would act on the app's one page: Ctrl+R and F5 reload it, Ctrl+P prints it, Ctrl+J
/// opens the downloads, F7 asks about caret browsing, and Back and Forward navigate. The
/// keys for editing and moving (Ctrl+C, V, X, Z, Y, A, Home, End) stay, and so does the
/// AcceleratorKeyPressed event that Alt+Space uses (window_menu.rs). Tauri has no builder
/// option for it, so it is set on the WebView2 settings and read back for the log.
#[cfg(windows)]
fn browser_keys_off(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
        use windows::core::Interface;
        // SAFETY: the controller of this window, and plain property calls on its settings.
        let result = unsafe {
            (|| -> windows::core::Result<bool> {
                let settings = webview.controller().CoreWebView2()?.Settings()?.cast::<ICoreWebView2Settings3>()?;
                settings.SetAreBrowserAcceleratorKeysEnabled(false)?;
                let mut on = windows::core::BOOL::default();
                settings.AreBrowserAcceleratorKeysEnabled(&mut on)?;
                Ok(on.as_bool())
            })()
        };
        match result {
            Ok(false) => log::info!("Web view: browser keys off"),
            Ok(true) => log::warn!("Web view: the browser keys are still on"),
            Err(e) => log::warn!("Web view: cannot turn the browser keys off: {e}"),
        }
    });
}

/// The theme of the window at its start: its mode, the theme name, and its background.
fn start_theme(handle: &AppHandle) -> Option<(theme_colours::StartMode, String, [u8; 3])> {
    let (mode, name, last) = handle.try_state::<Arc<App>>().map(|a| {
        let st = a.lock();
        (st.settings.theme.clone(), st.settings.theme_name.clone(), st.settings.window.as_ref().and_then(|w| w.dark))
    })?;
    let start = theme_colours::start_mode(&mode, desktop::system_dark_at_start(), last);
    Some((start, name.clone(), theme_colours::background(start.dark, &name)?))
}

/// The data folder of the main window's web view, which the window gets and the hang check
/// watches: the app's local data folder, which is the one Tauri gives a web view that names
/// none, or instances/<name> in it for a development instance.
fn webview_folder(handle: &AppHandle) -> Option<PathBuf> {
    let local_data = handle.path().app_local_data_dir().ok()?;
    let instance = handle.try_state::<Arc<App>>().and_then(|a| a.instance.clone());
    Some(folder_for(&local_data, instance.as_deref()))
}

/// The web view's data folder for the app's local data folder and the instance, if any.
fn folder_for(local_data: &Path, instance: Option<&str>) -> PathBuf {
    match instance {
        Some(name) => local_data.join("instances").join(name),
        None => local_data.to_path_buf(),
    }
}

/// The main window. The web layer draws the title bar, the tab strip, and the
/// window controls itself (19.2, 19.3), after the first windowState.
fn create_window(handle: &AppHandle) -> tauri::Result<()> {
    let placement = handle.try_state::<Arc<App>>().and_then(|a| a.lock().settings.window.clone());
    let bounds = placement.as_ref().and_then(|p| saved_bounds(handle, p));
    let builder = WebviewWindowBuilder::new(handle, "main", WebviewUrl::App("index.html".into()))
        .title("Zettelblock")
        .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
        // Under the test switch the window is never focusable: a click and the system do not
        // activate it on Windows (WS_EX_NOACTIVATE), and it never becomes the key window on
        // macOS. Windows has no taskbar button for such a window.
        .focused(!no_focus() && !started_in_background())
        .focusable(!no_focus())
        // Windows: the light scheme while the window starts on a dark system (18.3.8).
        .theme(desktop::start_window_theme());
    // From the first pixel the window, its web view and the page's first paint have the colour of
    // the theme that the page will draw (18.3.8).
    let builder = match start_theme(handle) {
        Some((start, name, [r, g, b])) => builder
            .background_color(tauri::window::Color(r, g, b, 255))
            .initialization_script(theme_colours::root_script(start, &name)),
        None => builder,
    };
    // A centered window that is larger than the work area (a small screen, a large scale) is made
    // smaller to fit it with OVERFLOW_MARGIN to spare, so its title bar and its bottom edge are on the
    // screen. The margin holds the thin visible border of the window, which Tauri does not count
    // for a window without system decorations. A window that fits keeps its size.
    let fit = tauri::LogicalSize::new(OVERFLOW_MARGIN, OVERFLOW_MARGIN);
    let builder = match (bounds, &placement) {
        (Some((left, top, width, height)), _) => builder.position(left, top).inner_size(width, height),
        // A saved size on a monitor that is gone: centered, the size as far as it fits.
        (None, Some(p)) if p.width >= MIN_WIDTH && p.height >= MIN_HEIGHT => {
            builder.center().inner_size(p.width.min(1600.0), p.height.min(1000.0)).prevent_overflow_with_margin(fit)
        }
        _ => builder.center().inner_size(1100.0, 760.0).prevent_overflow_with_margin(fit),
    };
    let builder = builder
        .use_https_scheme(true)
        // The page shows its own menus (19.6). In the capture phase, so the
        // page's handlers still run. Debug builds keep the native menu for Inspect.
        .initialization_script(if cfg!(debug_assertions) { "" } else { "document.addEventListener('contextmenu', (e) => e.preventDefault(), true);" })
        // The page never navigates away from the app (18.3.7).
        .on_navigation(|url| {
            let host = url.host_str().unwrap_or("");
            url.scheme() == "tauri" || host == "tauri.localhost"
        });
    // Windows: the web content's UI Automation tree stays built.
    // WebView2 builds it only on demand, and recent versions drop it again after idle. A
    // dictation tool or a screen reader that reads the focused element once (at a hotkey)
    // then gets only a bare Pane, and cannot insert. With the flag the editor is at once an
    // Edit with Value and Text patterns. Measured: no cost to typing, start or memory, at
    // most about 20 ms on the merge of a 1 MB file. A custom value replaces wry's
    // defaults, so they stay in the list.
    #[cfg(windows)]
    let builder = builder.additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --force-renderer-accessibility");
    // Windows: no browser autofill (18.3.8). It would keep what the user types in the Find
    // box and the other fields of the page in the web data folder.
    #[cfg(windows)]
    let builder = builder.general_autofill_enabled(false);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(16.0, 20.0));
    // Linux "Use system title bar" (18.3.8): the window manager draws the title bar.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(cfg!(target_os = "linux") && handle.try_state::<Arc<App>>().is_some_and(|a| a.lock().settings.system_title_bar));
    // The web view's data folder comes from webview_folder, the one the hang check watches. A
    // development instance gets its own folder, so the web engine of one instance (WebView2
    // helpers live on after a kill) never blocks another. The normal app gets the folder that
    // Tauri would give it.
    let builder = match webview_folder(handle) {
        Some(dir) => builder.data_directory(dir),
        None => builder,
    };
    let window = builder.build()?;
    #[cfg(windows)]
    browser_keys_off(&window);
    // A program's own call can still activate a window that is not focusable (focus_guard).
    #[cfg(all(windows, debug_assertions))]
    if no_focus()
        && let Ok(hwnd) = window.hwnd()
    {
        focus_guard::install(hwnd.0 as isize);
    }
    if bounds.is_some() && placement.is_some_and(|p| p.maximized) {
        let _ = change_window(|| window.maximize());
    }
    Ok(())
}

/// Restores the tabs of the settings, opens the command-line files, and makes
/// an untitled tab when none is open (15).
fn restore_tabs(app: &App, files: &[String]) {
    let (tabs, active, states) = {
        let st = app.lock();
        let states: HashMap<String, Map<String, Value>> = st
            .settings
            .view_states
            .clone()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(k, v)| v.as_object().cloned().map(|o| (k, o)))
            .collect();
        (st.settings.tabs.clone(), st.settings.active_tab.clone(), states)
    };
    let mut existing: Vec<String> = tabs.into_iter().filter(|p| std::path::Path::new(p).is_file()).collect();
    // The files with a recovery copy open too, and their opens carry the offer.
    let (offered, unsaved) = app.prepare_unsaved();
    for file in offered {
        if !existing.iter().any(|p| zettelblock_core::paths::same_path(p, &file)) {
            existing.push(file);
        }
    }
    app.open_files(&existing, false, &states);
    app.separate_unopened_offers();
    app.restore_unsaved(unsaved, &states);
    restore_order(app);
    restore_panes(app);
    if let Some(active) = active {
        let id = app.lock().tabs.find_by_session_ref(&active).map(|t| t.doc_id.clone());
        if let Some(id) = id {
            app.activate(&id);
        }
    }
    app.open_files(files, true, &HashMap::new());
    if app.lock().tabs.is_empty() {
        app.new_tab(true);
    }
}

/// The saved order of files and untitled tabs. A copy that the settings do not name
/// yet (a crash before their save) stays at the end.
fn restore_order(app: &App) {
    let mut st = app.lock();
    let order: Vec<String> = st.settings.tabs.iter().filter_map(|r| st.tabs.find_by_session_ref(r).map(|t| t.doc_id.clone())).collect();
    let tail: Vec<String> = st.tabs.tabs.iter().map(|t| t.doc_id.clone()).filter(|id| !order.contains(id)).collect();
    st.layout.apply_order(&[order, tail].concat());
    app.layout_changed(&mut st);
}

/// The saved panes, with the tabs that opened. A file that did not open drops
/// out, and an open tab that the tree does not name joins the active pane.
fn restore_panes(app: &App) {
    let mut st = app.lock();
    let Some(saved) = st.settings.windows.as_ref().and_then(|w| w.first()).and_then(|w| w.get("layout")).cloned() else { return };
    let restored = zettelblock_core::panes::Layout::from_saved(&saved, &|name| st.tabs.find_by_session_ref(name).map(|t| t.doc_id.clone()));
    let Some(mut layout) = restored else { return };
    st.tabs.tabs.iter().for_each(|t| layout.add_tab(&t.doc_id));
    st.layout = layout;
    app.layout_changed(&mut st);
}

/// A file drag over the window: the page draws the zones of the
/// panes from the position, in CSS pixels. Windows gives physical pixels. macOS and
/// Linux give logical units in the same type (wry drag_drop.rs).
fn file_drag(app: &Arc<App>, window: &tauri::Window, event: &tauri::DragDropEvent) {
    let scale = if cfg!(windows) { window.scale_factor().unwrap_or(1.0) } else { 1.0 };
    let over = |position: &tauri::PhysicalPosition<f64>| {
        app.editor.post(serde_json::json!({ "type": "fileDrag", "phase": "over", "x": position.x / scale, "y": position.y / scale }));
    };
    match event {
        tauri::DragDropEvent::Enter { position, .. } | tauri::DragDropEvent::Over { position } => over(position),
        tauri::DragDropEvent::Leave => {
            app.editor.post(serde_json::json!({ "type": "fileDrag", "phase": "leave" }));
        }
        // Only existing files, the last one active, then the window comes to the front.
        tauri::DragDropEvent::Drop { paths, position } => {
            let files: Vec<String> = paths.iter().filter(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned()).collect();
            if files.is_empty() {
                app.editor.post(serde_json::json!({ "type": "fileDrag", "phase": "leave" }));
                activate_window(window.app_handle());
            } else {
                app.files_dropped(files, position.x / scale, position.y / scale);
            }
        }
        _ => {}
    }
}

/// The control methods (7) and the agent permission switches (8.2) of the app.
struct ControlHandler(Arc<App>);

impl zettelblock_core::control::Handler for ControlHandler {
    fn handle(&self, method: zettelblock_core::protocol::Method, params: Map<String, Value>) -> Result<Value, zettelblock_core::error::ShellError> {
        self.0.handle(method, params)
    }

    fn allowed(&self, action: &str) -> bool {
        self.0.agent_allowed(action)
    }
}

/// An AppImage has one entry point (18.5). When it runs with a zblock command
/// as the first argument (`Zettelblock-x86_64.AppImage open a.md`), the
/// process becomes the zblock next to the app: exec keeps the process id, so
/// the AppImage mount stays while zblock runs, and stdio passes through (mcp).
#[cfg(target_os = "linux")]
fn appimage_cli() -> Option<i32> {
    use std::os::unix::process::CommandExt;
    std::env::var_os("APPIMAGE").filter(|v| !v.is_empty())?;
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    if !zettelblock_core::cli::is_command(args.first()?.to_str()?) {
        return None;
    }
    let zblock = std::env::current_exe().ok()?.parent()?.join("zblock");
    let err = std::process::Command::new(&zblock).args(&args).exec();
    eprintln!("Zettelblock: cannot run {}: {err}", zblock.display());
    Some(1)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = log::set_logger(&StderrLog).map(|()| log::set_max_level(log::LevelFilter::Info));
    #[cfg(target_os = "linux")]
    if let Some(code) = appimage_cli() {
        std::process::exit(code);
    }
    let instance = settings::instance();
    // The install options (18.7): --register and --unregister do their work and exit.
    // Their texts (the file type names) follow the system language, as the installer does.
    zettelblock_core::i18n::set_language(zettelblock_core::i18n::resolve("system", spell::system_locale().as_deref()));
    if let Some(code) = install::handle_args(instance.as_deref()) {
        std::process::exit(code);
    }
    let files = argument_files();
    // Started inside a package (for example by an agent in the Claude desktop app):
    // start again through the desktop shell, so the app reads the real settings.
    if relaunch_outside_package(instance.as_deref(), &files) {
        std::process::exit(0);
    }

    // Single instance: the control channel decides (18.3.5).
    let server = match ControlServer::try_bind(instance.as_deref()) {
        Ok(Some(server)) => Some(server),
        Ok(None) => {
            if forward(instance.as_deref(), &files) {
                return;
            }
            log::warn!("Another process owns the control channel but did not answer. This window runs without it.");
            None
        }
        Err(e) => {
            log::warn!("Cannot start the control channel: {e}");
            None
        }
    };
    // Only the copy that owns the channel may end the hanging web view of an earlier start.
    let only_running_copy = server.is_some();
    let server = Mutex::new(server);

    let builder = tauri::Builder::default();
    // macOS activates the app at its start unless told not to. A start for an agent leaves the front
    // to the program that the user works in.
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!started_in_background());
    builder
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // The updater never runs by itself and the page has no permission for it:
        // the Shell calls it, only as updateMode allows (updater.rs, 18.8).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol(SCHEME, |ctx, request, responder| {
            let app = ctx.app_handle().state::<Arc<App>>().inner().clone();
            // File reads never block the main thread.
            zettelblock_core::sync::spawn("zettelblock-local-file", move || {
                let allow = app.allow_fn();
                let range = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok());
                let file = local_files::serve(request.method().as_str(), request.uri().path(), range, &allow);
                let mut response = Response::builder().status(file.status);
                for (name, value) in &file.headers {
                    response = response.header(*name, value);
                }
                responder.respond(response.body(file.body).expect("a valid response"));
            });
        })
        .invoke_handler(tauri::generate_handler![editor_connect, editor_message])
        .setup(move |tauri_app| {
            let handle = tauri_app.handle().clone();
            let config = tauri_app.path().config_dir()?;
            let documents = tauri_app.path().document_dir().unwrap_or_else(|_| config.clone());
            let settings_file = config.join(settings::data_folder_name(instance.as_deref())).join("settings.json");
            let loaded = settings::load(&settings_file);
            // host.updatedFrom (19.4): its own file beside settings.json, read and updated once a run.
            let last_version = settings_file.with_file_name(settings::LAST_VERSION_FILE);
            let updated_from = settings::updated_from(&last_version, env!("CARGO_PKG_VERSION"));
            if let Some(before) = &updated_from {
                log::info!("Updated from {before} to {}.", env!("CARGO_PKG_VERSION"));
            }
            let seen_file = settings_file.with_file_name(settings::PRIVACY_NOTICE_FILE);
            let privacy_seen = settings::privacy_notice_seen(&seen_file, updated_from.as_deref(), env!("CARGO_PKG_VERSION"));
            let app = Arc::new(App::new(handle.clone(), loaded, settings_file, documents, instance.clone(), updated_from, privacy_seen));
            tauri_app.manage(app.clone());
            app.start_saver();
            {
                let watch_app = app.clone();
                match FileWatcher::new(move |path| watch_app.on_file_changed(&path)) {
                    Ok(w) => *app.watcher.locked() = Some(w),
                    Err(e) => log::warn!("Cannot watch files: {e}"),
                }
            }
            // The agent skill files and the menu entry belong to the normal install: a test
            // instance (tests, the update test copy) never rewrites them.
            if app.instance.is_none() {
                zettelblock_core::sync::spawn("zettelblock-skills", skills::refresh_installed);
                zettelblock_core::sync::spawn("zettelblock-app-menu", app_menu::refresh);
            }
            // Automatic mode installs a downloaded update now, before the window opens.
            updater::at_start(&app);
            // The window is visible from the moment it is built, so the focus guard watches the
            // foreground before it exists (focus_guard).
            #[cfg(all(windows, debug_assertions))]
            if no_focus() {
                focus_guard::arm();
            }
            // Web view processes of an earlier start that hang would keep the page from loading
            // (18.3.4). The hang check looks only while the page is not ready, and shows nothing.
            // It starts before the window, because building the window waits for the web view.
            if let Some(folder) = webview_folder(&handle) {
                let watched = app.clone();
                stale_webview::watch(only_running_copy, folder, move |timeout| watched.editor.wait_until_ready(timeout));
            }
            // A window without its web view has no page to say why: a system message says it.
            let language = zettelblock_core::i18n::resolve(&app.lock().settings.language, spell::system_locale().as_deref());
            start_failure::end_if_runtime_missing(language);
            if let Err(e) = create_window(&handle) {
                start_failure::show_and_end(&e, language, webview_folder(&handle).as_deref());
            }
            #[cfg(windows)]
            if let Some(window) = handle.get_webview_window("main") {
                window_menu::alt_space_opens_system_menu(&window);
            }
            // The system theme, read here on the main thread (Shell::system_dark): the system's
            // setting where it can be read, since the window's theme may be the start's.
            if let Some(window) = handle.get_webview_window("main") {
                let dark = desktop::system_dark_at_start().unwrap_or_else(|| window.theme().ok() == Some(tauri::Theme::Dark));
                app.lock().system_dark = dark;
            }
            // The web view stays at 100 %: send_all gives the zoom of the content to the page (11.3).
            app.send_all();
            {
                // The UI language (20.2) before the menu bar is built in it.
                let st = app.lock();
                zettelblock_core::i18n::set_language(zettelblock_core::i18n::resolve(&st.settings.language, spell::system_locale().as_deref()));
            }
            menu_bar::install(&handle, &app.lock().keymap);
            macos_window::watch(&app);
            desktop::start(&app);
            app.configure_spell(&app.lock());
            {
                let spell_app = app.clone();
                zettelblock_core::sync::spawn("zettelblock-spell-languages", move || spell_app.load_default_spell_languages());
            }
            // The command-line files and the files of an early Apple Event (macOS).
            let mut start_files = files.clone();
            start_files.extend(PENDING_FILES.locked().drain(..));
            restore_tabs(&app, &start_files);
            updater::start_schedule(&app);
            if let Some(server) = server.locked().take() {
                server.start(Arc::new(ControlHandler(app.clone())));
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                request_exit(window.app_handle());
            }
            WindowEvent::ThemeChanged(theme) => {
                let app = window.app_handle().state::<Arc<App>>().inner().clone();
                let mut st = app.lock();
                app.set_system_dark(&mut st, *theme == tauri::Theme::Dark);
            }
            // Maximize, restore, fullscreen, and focus change windowState (19.4).
            WindowEvent::Resized(_) | WindowEvent::Focused(_) => {
                if let Some(app) = window.app_handle().try_state::<Arc<App>>() {
                    app.sync_window_state();
                    remember_placement(app.inner(), window);
                }
            }
            // The position goes to the settings too (18.3.8).
            WindowEvent::Moved(_) => {
                if let Some(app) = window.app_handle().try_state::<Arc<App>>() {
                    remember_placement(app.inner(), window);
                }
            }
            // The page keeps its CSS pixels, but the snap layout window needs new physical pixels.
            WindowEvent::ScaleFactorChanged { .. } => {
                if let Some(app) = window.app_handle().try_state::<Arc<App>>() {
                    snap_overlay::refresh(app.inner());
                }
            }
            // Files dropped on the window open in tabs, in the zone of a pane.
            WindowEvent::DragDrop(event) => {
                if let Some(app) = window.app_handle().try_state::<Arc<App>>() {
                    file_drag(app.inner(), window, event);
                }
            }
            _ => {}
        })
        // The macOS menu bar (18.3.8).
        .on_menu_event(|handle, event| {
            if let Some(app) = handle.try_state::<Arc<App>>() {
                menu_bar::on_event(app.inner(), event.id().as_ref());
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Zettelblock")
        .run(on_run_event);
}

/// Events of the app. macOS: files from Finder and the Dock (Apple Events,
/// `Opened`), a click on the Dock icon (`Reopen`), and Quit from the Dock or
/// a logout (`ExitRequested` without a code), which takes the normal exit flow.
fn on_run_event(handle: &AppHandle, event: tauri::RunEvent) {
    #[cfg(target_os = "macos")]
    match event {
        // At a start from Finder the files come before the setup (first Mac
        // run): they wait, and the setup opens them like command-line files.
        tauri::RunEvent::Opened { urls } => {
            let ready = handle.try_state::<Arc<App>>();
            log::info!("Apple Event with {} files, {}.", urls.len(), if ready.is_some() { "app ready" } else { "before the setup" });
            match ready {
                Some(app) => open_from_system(app.inner(), &urls),
                None => PENDING_FILES.locked().extend(file_paths(&urls)),
            }
        }
        tauri::RunEvent::Reopen { .. } => activate_window(handle),
        tauri::RunEvent::ExitRequested { api, code: None, .. } => {
            let exiting = handle.try_state::<Arc<App>>().is_some_and(|a| a.exiting.load(Ordering::SeqCst));
            if !exiting {
                api.prevent_exit();
                request_exit(handle);
            }
        }
        _ => {}
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (handle, event);
}

/// Files of Apple Events that came before the setup (macOS).
static PENDING_FILES: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn file_paths(urls: &[url::Url]) -> Vec<String> {
    urls.iter().filter_map(|u| u.to_file_path().ok()).map(|p| p.to_string_lossy().into_owned()).collect()
}

/// Files that the system gives this instance (macOS Finder, "Open With", a
/// drop on the Dock icon). At a start from Finder, the empty untitled tab of
/// the start goes away, so only the files show, as with files on the command line.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn open_from_system(app: &Arc<App>, urls: &[url::Url]) {
    let paths = file_paths(urls);
    if paths.is_empty() {
        return;
    }
    let app = app.clone();
    zettelblock_core::sync::spawn("zettelblock-open-from-system", move || {
        let lone_untitled = {
            let st = app.lock();
            match st.tabs.tabs.as_slice() {
                [only] if only.is_untitled() => Some(only.doc_id.clone()),
                _ => None,
            }
        };
        app.open_files(&paths, true, &HashMap::new());
        activate_window(&app.handle);
        if let Some(id) = lone_untitled {
            let empty = app.try_flush_and_read(&id, Duration::from_secs(2)).is_none_or(|t| t.is_empty());
            if empty && app.lock().tabs.tabs.len() > 1 {
                if let Err(e) = app.close(&id, false) {
                    log::warn!("Cannot close the start tab: {e}");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{background_start, folder_for, no_focus_wanted};

    /// Only zblock's start option starts the window in the background: the user's own starts, with
    /// files or none, keep the window's focus.
    #[test]
    fn only_the_start_option_of_zblock_starts_in_the_background() {
        let args = |list: &[&str]| list.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert!(background_start(args(&["--background"])));
        assert!(!background_start(args(&[])), "a start from the menu or the taskbar");
        assert!(!background_start(args(&["C:\\notes\\a.md"])), "Open with, a double-click on a file");
        assert!(!background_start(args(&["--relaunched", "a.md"])), "another option");
        assert!(!background_start(args(&["background.md"])), "a file with a similar name");
    }

    /// The normal app's web view keeps its data in the app's local data folder itself, and a
    /// development instance in instances/<name> in it.
    #[test]
    fn the_web_view_folder_is_the_local_data_folder_or_its_instance_folder() {
        let local = Path::new("local").join("app.zettelblock");
        assert_eq!(folder_for(&local, None), local);
        assert_eq!(folder_for(&local, Some("test")), local.join("instances").join("test"));
    }

    /// The folder that the window of a start without an instance gets is the one the hang check
    /// watches: a web view that WebView2 runs in it, which names <folder>\EBWebView, is the one
    /// the check finds.
    #[test]
    fn the_hang_check_watches_the_folder_that_the_window_gets() {
        use zettelblock_core::stale_webview::{Process, WEBVIEW_PROGRAM, leftovers};
        let local = Path::new(r"C:\Users\A\AppData\Local").join("app.zettelblock");
        let given = folder_for(&local, None);
        assert_eq!(given, local, "the folder that Tauri gives a web view that names none");
        // WebView2 keeps its data in EBWebView inside the folder it is given.
        let named = given.join("EBWebView");
        let browser = Process {
            pid: 200,
            parent: 100,
            start: 10,
            cpu: Some(7),
            program: WEBVIEW_PROGRAM.into(),
            command_line: Some(format!("\"msedgewebview2.exe\" --embedded-browser-webview=1 --user-data-dir=\"{}\"", named.display())),
        };
        let watched = crate::stale_webview::watched_folder(&given);
        assert_eq!(leftovers(true, 900, &[browser], &watched).iter().map(|l| l.pid).collect::<Vec<_>>(), [200]);
    }

    /// The test start without the focus never reaches the user's own instance or a release build.
    #[test]
    fn the_start_without_focus_is_for_tests_only() {
        assert!(no_focus_wanted(Some("1"), true, Some("test")), "a debug build on a named instance");
        assert!(!no_focus_wanted(Some("1"), true, None), "the user's own instance");
        assert!(!no_focus_wanted(Some("1"), true, Some("")), "an empty instance name");
        assert!(!no_focus_wanted(Some("1"), false, Some("test")), "a release build");
        assert!(!no_focus_wanted(Some("0"), true, Some("test")), "only the value 1");
        assert!(!no_focus_wanted(None, true, Some("test")), "not set");
    }
}
