//! Updates (ARCHITECTURE.md 18.8).
//!
//! `tauri-plugin-updater` does the request, the download and the signature check.
//! It never runs by itself: this module calls it, only as the setting `updateMode`
//! allows (`zettelblock_core::updates`). The page has no permission for the plugin
//! (capabilities/main.json). It asks through `updateCommand` and gets `updateState`.
//!
//! - No answer yet, and Manual: only the user's "Check for updates" contacts the server.
//! - Notify: a check at start and once a day. The user downloads and restarts.
//! - Automatic: a check at start and once a day. A found update downloads in the
//!   background and installs at the next start, before the window opens.
//!
//! A downloaded update waits in the folder `update` beside settings.json. The
//! install checks the signature again, bound to the announced version.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::{Value, json};
use tauri_plugin_updater::{Update, UpdaterExt};
use zettelblock_core::updates::{self, InstallFacts, InstallKind, PendingStore, PendingUpdate};

use crate::shell::{App, R};
use zettelblock_core::error::ShellError;
use zettelblock_core::i18n::keyed_error;
use zettelblock_core::sync::Locked;

/// How long the first check waits after the start, so it never slows the window.
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(5);
/// A server that does not answer, or a download that stops, fails after these. There is no
/// total limit, so a large update on a slow line still finishes.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const READ_TIMEOUT: Duration = Duration::from_secs(60);
/// The page gets the download progress at most this often.
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

#[derive(Clone, Debug, Default)]
struct Info {
    state: &'static str,
    version: Option<String>,
    notes: Option<String>,
    notes_de: Option<String>,
    progress: Option<f64>,
    error: Option<String>,
    /// The kind of `error`, for the catalog text of the page. `error` stays the English fallback.
    error_code: Option<&'static str>,
    last_check: Option<String>,
}

/// The update state of the running app.
#[derive(Default)]
pub struct Updates {
    info: Mutex<Info>,
    /// A check or a download runs.
    busy: AtomicBool,
    /// The update that the last check found.
    found: Mutex<Option<Update>>,
    /// The verified package of `found`, ready to install.
    package: Mutex<Option<Vec<u8>>>,
    kind: OnceLock<InstallKind>,
    /// Wakes the schedule: a check now (the first-start answer).
    wake: Mutex<Option<Sender<()>>>,
}

/// How this copy was installed (`canInstall`).
pub fn install_kind(app: &App) -> InstallKind {
    *app.updates.kind.get_or_init(|| {
        let exe = std::env::current_exe().ok();
        let mut facts = InstallFacts { os: crate::shell::platform(), debug_build: cfg!(debug_assertions), ..Default::default() };
        if let Some(exe) = &exe {
            facts.uninstaller_next_to_exe = exe.parent().is_some_and(|d| d.join("uninstall.exe").is_file());
            // <name>.app/Contents/MacOS/<program>
            let bundle = exe.parent().and_then(|p| p.parent()).and_then(|p| p.parent()).filter(|b| b.extension().is_some_and(|e| e == "app"));
            facts.inside_app_bundle = bundle.is_some();
            if let Some(folder) = bundle.and_then(|b| b.parent()) {
                let probe = folder.join(format!(".zettelblock-update-probe-{}", std::process::id()));
                facts.app_folder_writable = std::fs::write(&probe, b"").is_ok();
                let _ = std::fs::remove_file(&probe);
            }
            let text = exe.to_string_lossy();
            facts.app_on_read_only_place = text.contains("/AppTranslocation/") || text.starts_with("/Volumes/");
        }
        facts.appimage = std::env::var_os("APPIMAGE").is_some_and(|p| std::path::Path::new(&p).is_file());
        let mut kind = updates::install_kind(&facts);
        // Debug builds only: the live check (tests/updates.py) acts as an installed or a
        // portable copy. A release build ignores the variable.
        if cfg!(debug_assertions) {
            match std::env::var("ZETTELBLOCK_TEST_INSTALL_KIND").as_deref() {
                Ok("installer") => kind = InstallKind::WindowsInstaller,
                Ok("portable") => kind = InstallKind::WindowsPortable,
                _ => {}
            }
        }
        log::info!("Install kind: {}.", kind.name());
        kind
    })
}

/// The running version as the updater plugin sees it: the version of tauri.conf.json.
fn current_version(app: &App) -> String {
    app.handle.package_info().version.to_string()
}

fn store(app: &App) -> PendingStore {
    PendingStore::beside(&app.settings_file)
}

fn now_iso() -> Option<String> {
    time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).ok()
}

/// The `updateState` message (19.4).
pub fn message(app: &App) -> Value {
    let mode = app.lock().settings.update_mode.clone();
    let info = app.updates.info.locked().clone();
    let can_install = install_kind(app).can_install();
    json!({
        "type": "updateState",
        "mode": mode,
        "state": if info.state.is_empty() { "idle" } else { info.state },
        "current": current_version(app),
        "version": info.version,
        "notes": info.notes,
        // notes_de of latest.json, or null (18.8). The page shows it in German, else notes.
        "notesDe": info.notes_de,
        "progress": info.progress,
        "error": info.error,
        // unreachable, noUpdate, badSignature, or failed, and null without an error.
        "errorCode": info.error_code,
        "lastCheck": info.last_check,
        "canInstall": can_install,
        "downloadUrl": if can_install { Value::Null } else { json!(updates::DOWNLOAD_PAGE) },
    })
}

/// The read-only update state for agents (getSettings, 18.8).
pub fn agent_view(app: &App) -> Value {
    let info = app.updates.info.locked().clone();
    json!({ "state": if info.state.is_empty() { "idle" } else { info.state }, "available": info.version })
}

fn set(app: &App, change: impl FnOnce(&mut Info)) {
    change(&mut app.updates.info.locked());
    app.editor.post(message(app));
}

fn show_found(app: &App, update: &Update, state: &'static str) {
    let notes_de = update.raw_json.get("notes_de").and_then(Value::as_str).map(str::to_owned);
    set(app, |i| {
        i.state = state;
        i.version = Some(update.version.clone());
        i.notes = update.body.clone();
        i.notes_de = notes_de;
        i.progress = None;
        i.error = None;
        i.error_code = None;
    });
}

/// The code and a short English text for the page, which shows the catalog text of the code in
/// the UI language. The English is the same catalog text. The log has the detail.
fn describe(e: &tauri_plugin_updater::Error) -> (&'static str, String) {
    use tauri_plugin_updater::Error as E;
    let english = |key| zettelblock_core::i18n::t_in(zettelblock_core::i18n::Lang::En, key);
    match e {
        E::Reqwest(_) | E::Network(_) => ("unreachable", english("settings.sections.update_error_unreachable")),
        E::ReleaseNotFound | E::Serialization(_) | E::TargetNotFound(_) | E::TargetsNotFound(_) => {
            ("noUpdate", english("settings.sections.update_error_no_update"))
        }
        E::Minisign(_) | E::SignatureUtf8(_) | E::SignedVersionMismatch { .. } | E::MissingSignedVersion => {
            ("badSignature", english("settings.sections.update_error_bad_signature"))
        }
        E::Io(io) => ("failed", format!("The update failed: {}", zettelblock_core::error::io_message(io))),
        _ => ("failed", format!("The update failed: {e}")),
    }
}

fn fail(i: &mut Info, e: &tauri_plugin_updater::Error) {
    let (code, text) = describe(e);
    i.error = Some(text);
    i.error_code = Some(code);
}

fn updater(app: &App) -> Result<tauri_plugin_updater::Updater, tauri_plugin_updater::Error> {
    // configure_client takes the reqwest builder of the plugin: keep the plugin on ~2.14.
    let builder = app.handle.updater_builder().configure_client(|c| c.connect_timeout(CONNECT_TIMEOUT).read_timeout(READ_TIMEOUT));
    // Windows: the plugin's last step before it starts the installer, after the installer is
    // unpacked. It replaces the plugin's own step, cleanup_before_exit, which it then runs too.
    #[cfg(windows)]
    let builder = {
        let handle = app.handle.clone();
        builder.on_before_exit(move || {
            free_web_view_folder(&handle);
            handle.cleanup_before_exit();
        })
    };
    builder.build()
}

/// How long an update waits for the web view's processes to end before the installer starts.
#[cfg(windows)]
const WEB_VIEW_HANDOVER: Duration = Duration::from_secs(30);
/// How long it waits for the web view to answer that it closed.
#[cfg(windows)]
const CLOSE_ANSWER: Duration = Duration::from_secs(5);

/// Windows, an update only: the web view's processes keep its data folder until they have ended,
/// and the installer starts the new version as soon as its files are in place. A new version that
/// finds the folder held cannot make its web view. So before the installer starts, this hides the
/// window, closes the web view, and waits up to WEB_VIEW_HANDOVER for this app's own web view
/// processes to end. It runs after the exit flow has saved every tab and the settings. Whatever
/// happens here, the update goes on: a web view that does not close or processes that do not end
/// in time are a line in the log.
#[cfg(windows)]
fn free_web_view_folder(handle: &tauri::AppHandle) {
    use tauri::Manager as _;
    let started = std::time::Instant::now();
    let Some(window) = handle.get_webview_window("main") else { return };
    let _ = window.hide();
    let (tx, rx) = mpsc::channel();
    let asked = window.with_webview(move |webview| {
        // SAFETY: the controller of this window, closed on the main thread, where its calls run.
        let _ = tx.send(unsafe { webview.controller().Close() }.is_ok());
    });
    if asked.is_err() || rx.recv_timeout(CLOSE_ANSWER) != Ok(true) {
        return log::warn!("Update: the web view did not close, the update goes on");
    }
    let Some(folder) = crate::webview_folder(handle) else { return };
    if let Some((count, ended)) = crate::stale_webview::wait_for_own(&folder, WEB_VIEW_HANDOVER) {
        let note = handover_note(count, ended, started.elapsed(), WEB_VIEW_HANDOVER);
        if ended { log::info!("{note}") } else { log::warn!("{note}") }
    }
}

/// The log line of free_web_view_folder.
#[cfg_attr(not(windows), allow(dead_code))]
fn handover_note(count: usize, ended: bool, waited: Duration, bound: Duration) -> String {
    if ended {
        format!("Update: the web view's {count} processes ended after {} ms, the installer starts", waited.as_millis())
    } else {
        format!("Update: the web view's processes did not end within {} s, the update goes on", bound.as_secs())
    }
}

/// The errors of the update calls, which the page shows in Settings: by catalog key, so they show
/// in the user's language.
fn call_error(key: &'static str) -> ShellError {
    keyed_error(key, vec![])
}

/// Runs `job` on the async runtime unless a check or download runs.
fn spawn_once(app: &Arc<App>, job: impl FnOnce(Arc<App>) -> futures_like::BoxFuture + Send + 'static) -> R<()> {
    if app.updates.busy.swap(true, Ordering::SeqCst) {
        return Err(call_error("native.updates.check_already_running"));
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let a = app.clone();
        job(a).await;
        app.updates.busy.store(false, Ordering::SeqCst);
    });
    Ok(())
}

mod futures_like {
    pub type BoxFuture = std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>;
}

/// One check. `by_user` is the user's "Check for updates". The schedule passes false.
fn check(app: &Arc<App>, by_user: bool) -> R<()> {
    spawn_once(app, move |app| {
        Box::pin(async move {
            set(&app, |i| {
                i.state = "checking";
                i.error = None;
                i.error_code = None;
            });
            let result = match updater(&app) {
                Ok(u) => u.check().await,
                Err(e) => Err(e),
            };
            let checked = now_iso();
            match result {
                Ok(Some(update)) => {
                    log::info!("Update {} is available.", update.version);
                    app.updates.info.locked().last_check = checked;
                    show_found(&app, &update, "available");
                    *app.updates.found.locked() = Some(update.clone());
                    *app.updates.package.locked() = None;
                    let mode = app.lock().settings.update_mode.clone();
                    if updates::downloads_by_itself(mode.as_deref()) && install_kind(&app).can_install() {
                        download_inner(&app, update).await;
                    }
                }
                Ok(None) => {
                    set(&app, |i| {
                        *i = Info { state: "upToDate", last_check: checked, ..Default::default() };
                    });
                }
                Err(e) => {
                    log::warn!("Update check failed{}: {e}", if by_user { " (by the user)" } else { "" });
                    set(&app, |i| {
                        i.state = "error";
                        fail(i, &e);
                        i.last_check = checked;
                    });
                }
            }
        })
    })
}

async fn download_inner(app: &Arc<App>, update: Update) {
    set(app, |i| {
        i.state = "downloading";
        i.progress = Some(0.0);
    });
    let mut received = 0usize;
    let progress_app = app.clone();
    let (mut posted_at, mut posted) = (std::time::Instant::now(), 0.0f64);
    // download() checks the signature, so a package that fails it never reaches the disk.
    let result = update
        .download(
            move |chunk, total| {
                received += chunk;
                if let Some(total) = total.filter(|t| *t > 0) {
                    let p = (received as f64 / total as f64).min(1.0);
                    progress_app.updates.info.locked().progress = Some(p);
                    // The page's bar: at most every 250 ms, and only for a step of 1 % or more.
                    if posted_at.elapsed() >= PROGRESS_EVERY && p - posted >= 0.01 {
                        posted_at = std::time::Instant::now();
                        posted = p;
                        progress_app.editor.post(message(&progress_app));
                    }
                }
            },
            || {},
        )
        .await;
    match result {
        Ok(bytes) => {
            let pending = PendingUpdate { version: update.version.clone(), raw_json: update.raw_json.clone() };
            if let Err(e) = store(app).save(&pending, &bytes) {
                log::warn!("Cannot keep the downloaded update: {e}");
            }
            *app.updates.package.locked() = Some(bytes);
            log::info!("Update {} is downloaded and verified.", update.version);
            show_found(app, &update, "ready");
        }
        Err(e) => {
            log::warn!("Update download failed: {e}");
            set(app, |i| {
                i.state = "error";
                i.progress = None;
                fail(i, &e);
            });
        }
    }
}

/// `updateCommand` (19.4): check, download, restart. Only the page calls it.
pub fn command(app: &Arc<App>, action: &str) -> R<()> {
    match action {
        "check" => check(app, true),
        "download" => {
            if !install_kind(app).can_install() {
                return Err(call_error("native.updates.cannot_install_itself"));
            }
            let update = app.updates.found.locked().clone().ok_or_else(|| call_error("native.updates.nothing_to_download"))?;
            spawn_once(app, move |app| Box::pin(async move { download_inner(&app, update).await }))
        }
        "restart" => {
            let ready = app.updates.found.locked().clone().zip(app.updates.package.locked().clone());
            let (update, bytes) = ready.ok_or_else(|| call_error("native.updates.no_update_ready"))?;
            let app = app.clone();
            zettelblock_core::sync::spawn("zettelblock-update-install", move || {
                // The same steps as a quit: the text of every tab is safe first.
                crate::prepare_exit(&app);
                install_and_restart(&app, &update, &bytes);
            });
            Ok(())
        }
        other => Err(format!("Unknown update action \"{other}\".").into()),
    }
}

/// Installs and starts the new version. Windows: the installer takes over and the
/// process ends inside install(). macOS and the AppImage: the files are replaced, then
/// the app restarts. On an error the app goes on running with the error shown.
fn install_and_restart(app: &App, update: &Update, bytes: &[u8]) {
    match update.install(bytes) {
        Ok(()) => {
            store(app).clear();
            app.handle.restart();
        }
        Err(e) => {
            log::warn!("Update install failed: {e}");
            app.exiting.store(false, Ordering::SeqCst);
            set(app, |i| {
                i.state = "error";
                fail(i, &e);
            });
        }
    }
}

/// At start, before the window: Automatic installs a downloaded update now. The other
/// modes keep it ready for the user. An old or broken stored update goes.
pub fn at_start(app: &Arc<App>) {
    let store = store(app);
    let Some((pending, bytes)) = store.load() else {
        store.clear();
        return;
    };
    if !updates::is_newer(&pending.version, &current_version(app)) {
        store.clear();
        return;
    }
    let restored = updater(app).and_then(|u| u.restore_update(pending.raw_json.clone()));
    let update = match restored {
        Ok(Some(update)) => update,
        Ok(None) => {
            store.clear();
            return;
        }
        Err(e) => {
            log::warn!("Cannot restore the downloaded update {}: {e}", pending.version);
            store.clear();
            return;
        }
    };
    // The file waited on disk: check its signature again before it counts as ready.
    if let Err(e) = update.verify(&bytes) {
        log::warn!("The stored update {} fails its signature check and goes: {e}", update.version);
        store.clear();
        return;
    }
    let mode = app.lock().settings.update_mode.clone();
    if updates::downloads_by_itself(mode.as_deref()) && install_kind(app).can_install() {
        log::info!("Installing the downloaded update {} at start.", update.version);
        install_and_restart(app, &update, &bytes);
        return;
    }
    show_found(app, &update, "ready");
    *app.updates.found.locked() = Some(update);
    *app.updates.package.locked() = Some(bytes);
}

/// Starts the schedule: in Notify and Automatic mode a check soon after the start and
/// then once a day. A mode change can wake it (`mode_changed`).
pub fn start_schedule(app: &Arc<App>) {
    let (tx, rx) = mpsc::channel::<()>();
    *app.updates.wake.locked() = Some(tx);
    let app = app.clone();
    std::thread::Builder::new()
        .name("zettelblock-updates".into())
        .spawn(move || {
            let mut wait = FIRST_CHECK_DELAY;
            loop {
                let woken = match rx.recv_timeout(wait) {
                    Ok(()) => true,
                    Err(mpsc::RecvTimeoutError::Timeout) => false,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                };
                wait = updates::CHECK_INTERVAL;
                let mode = app.lock().settings.update_mode.clone();
                if updates::checks_by_itself(mode.as_deref()) {
                    // A ready update needs no new check until the next start.
                    if app.updates.package.locked().is_none() {
                        let _ = check(&app, false);
                    }
                } else if woken {
                    log::info!("Update schedule woken, but the mode does not check by itself.");
                }
            }
        })
        .expect("the update thread starts");
}

/// After a change of `updateMode`: the first-start answer (or a switch from Manual) to
/// Notify or Automatic checks at once.
pub fn mode_changed(app: &App, before: Option<&str>, after: Option<&str>) {
    if updates::check_after_mode_change(before, after) {
        if let Some(tx) = app.updates.wake.locked().as_ref() {
            let _ = tx.send(());
        }
    }
    app.editor.post(message(app));
}

/// For the debug control method: the state as the page sees it.
pub fn debug_info(app: &App) -> Value {
    json!({ "state": message(app), "kind": install_kind(app).name(), "pending": store(app).version(), "busy": app.updates.busy.load(Ordering::SeqCst) })
}

#[cfg(test)]
mod tests {
    use super::{call_error, describe, handover_note};
    use std::time::Duration;
    use tauri_plugin_updater::Error as E;

    /// The call errors keep the English they had, and their keys.
    #[test]
    fn the_call_errors_keep_their_words_and_have_their_keys() {
        for (key, english) in [
            ("native.updates.check_already_running", "A check for updates is already running."),
            ("native.updates.cannot_install_itself", "This copy of Zettelblock cannot install updates itself. Download the new version from the website."),
            ("native.updates.nothing_to_download", "There is no update to download. Check for updates first."),
            ("native.updates.no_update_ready", "No update is ready. Download it first."),
        ] {
            let e = call_error(key);
            assert_eq!((e.message.as_str(), e.key), (english, Some(key)));
        }
    }

    /// Each code has the English of the catalog key that Settings shows for it.
    #[test]
    fn an_update_error_has_its_code_and_the_catalog_text() {
        assert_eq!(describe(&E::ReleaseNotFound), ("noUpdate", "The update server has no update for this system.".to_owned()));
        assert_eq!(describe(&E::MissingSignedVersion), ("badSignature", "The update has no valid signature, so Zettelblock did not install it.".to_owned()));
        let other = describe(&E::UnsupportedArch);
        assert!(other.0 == "failed" && other.1.starts_with("The update failed: "), "{other:?}");
    }

    /// The log line says how the wait for the web view ended, and that the update goes on at the
    /// bound.
    #[test]
    fn the_hand_over_says_how_its_wait_ended() {
        let bound = Duration::from_secs(30);
        assert_eq!(handover_note(6, true, Duration::from_millis(3912), bound), "Update: the web view's 6 processes ended after 3912 ms, the installer starts");
        assert_eq!(handover_note(6, false, bound, bound), "Update: the web view's processes did not end within 30 s, the update goes on");
    }

    /// Only an update closes the web view before the app ends: free_web_view_folder has one call, in
    /// the updater's last step before the installer, and both are for Windows only. A normal quit
    /// (request_exit) and macOS and Linux never reach it.
    #[test]
    fn only_the_update_on_windows_closes_the_web_view() {
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut calls = Vec::new();
        for entry in std::fs::read_dir(&src).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_some_and(|e| e == "rs") {
                let text = std::fs::read_to_string(&path).unwrap().replace("\r\n", "\n");
                // The code without its tests, which name the function too.
                let code = text.split("#[cfg(test)]\nmod tests {").next().unwrap();
                let found = code.matches("free_web_view_folder(").count() - code.matches("fn free_web_view_folder(").count();
                calls.extend(std::iter::repeat_n(path.file_name().unwrap().to_string_lossy().into_owned(), found));
            }
        }
        assert_eq!(calls, ["updater.rs"], "one call, in updater.rs");
        let text = std::fs::read_to_string(src.join("updater.rs")).unwrap().replace("\r\n", "\n");
        assert!(text.contains("    #[cfg(windows)]\n    let builder = {\n        let handle = app.handle.clone();\n        builder.on_before_exit(move || {\n            free_web_view_folder(&handle);"), "the call is the update's last step, on Windows");
        assert!(text.contains("#[cfg(windows)]\nfn free_web_view_folder("), "Windows only");
    }
}
