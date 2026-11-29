//! A start whose window cannot get its web view (ARCHITECTURE.md 18.3.8).
//!
//! The window draws everything through its web view, so without one there is no page to show an
//! error in. The Shell then shows a system message box titled "Zettelblock" with one button, in the
//! app's language, that says why as far as the app can tell, and the app ends with the exit code
//! 101, in every build. Three causes are told apart: on Windows a missing WebView2 Runtime (asked
//! of the runtime itself, before the window is built, since a release build of Tauri shows a box of
//! its own in English for it while it builds the window) and a web view folder that a closing
//! window of an earlier start still holds (the error's code), and any other cause on every
//! system. After the user's OK, and before the exit, the start ends its own web view processes,
//! which can wait for good after a web view that could not be created.

use std::path::Path;

use zettelblock_core::i18n::{self, Lang};

/// Why the web view could not be created, as far as the app can tell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cause {
    /// Windows: the WebView2 Runtime is not installed.
    RuntimeMissing,
    /// Windows: the web view folder is still in use by a window that is closing.
    FolderInUse,
    /// Any other cause.
    Other,
}

/// The error code of a web view folder that another web view still holds
/// (HRESULT_FROM_WIN32(ERROR_BUSY)).
const FOLDER_IN_USE: i32 = 0x8007_00AA_u32 as i32;

/// The cause from what the app knows: whether the web view runtime is installed (known on Windows,
/// None elsewhere) and the error code of the failure, when it has one.
pub fn cause(runtime_installed: Option<bool>, code: Option<i32>) -> Cause {
    match (runtime_installed, code) {
        (Some(false), _) => Cause::RuntimeMissing,
        (_, Some(FOLDER_IN_USE)) => Cause::FolderInUse,
        _ => Cause::Other,
    }
}

/// The catalog key of the message for a cause.
pub fn message_key(cause: Cause) -> &'static str {
    match cause {
        Cause::RuntimeMissing => "native.start.could_not_start_webview2",
        Cause::FolderInUse => "native.start.could_not_start_closing",
        Cause::Other => "native.start.could_not_start",
    }
}

/// Windows: whether the WebView2 Runtime is installed. Elsewhere the system's web view is not
/// asked, and None means "not known".
fn runtime_installed() -> Option<bool> {
    #[cfg(windows)]
    {
        Some(installed(&tauri::webview_version()))
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Whether a runtime version read means an installed runtime: any version that could be read, as
/// Tauri decides before it builds a web view, so the app never refuses a start that Tauri would try.
#[cfg_attr(not(windows), allow(dead_code))]
fn installed<E>(version: &Result<String, E>) -> bool {
    version.is_ok()
}

/// The error code of a failed web view, when the failure carries one (WebView2 on Windows).
fn error_code(error: &tauri::Error) -> Option<i32> {
    #[cfg(windows)]
    {
        let tauri::Error::Runtime(tauri_runtime::Error::CreateWebview(inner)) = error else { return None };
        match inner.downcast_ref::<wry::Error>()? {
            wry::Error::WebView2Error(webview2_com::Error::WindowsError(e)) => Some(e.code().0),
            _ => None,
        }
    }
    #[cfg(not(windows))]
    {
        let _ = error;
        None
    }
}

/// Windows: hides the windows of this thread. The window exists before its web view, and a web view
/// that cannot start its browser can take about a minute to fail, so an empty window may stand
/// there. The message then shows without it.
fn hide_own_windows() {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{HWND, LPARAM};
        use windows::Win32::System::Threading::GetCurrentThreadId;
        use windows::Win32::UI::WindowsAndMessaging::{EnumThreadWindows, SW_HIDE, ShowWindow};
        use windows::core::BOOL;
        unsafe extern "system" fn hide(hwnd: HWND, _: LPARAM) -> BOOL {
            // SAFETY: a window handle that the system passes to this callback.
            let _ = unsafe { ShowWindow(hwnd, SW_HIDE) };
            BOOL(1)
        }
        // SAFETY: the callback only hides each window of this thread.
        let _ = unsafe { EnumThreadWindows(GetCurrentThreadId(), Some(hide), LPARAM(0)) };
    }
}

/// Before the window: on Windows, when the WebView2 Runtime is not installed, shows its message
/// and ends the app. Elsewhere, and with the runtime there, it does nothing.
pub fn end_if_runtime_missing(language: Lang) {
    if runtime_installed() == Some(false) {
        // No web view was started, so none is left.
        show_and_exit(Cause::RuntimeMissing, &"the WebView2 Runtime is not installed", language, None);
    }
}

/// Logs the failure, shows the message for its cause in `language`, ends this start's own web view
/// processes of `data_directory`, and ends the app. It runs on the main thread, the thread of the
/// app's windows.
pub fn show_and_end(error: &tauri::Error, language: Lang, data_directory: Option<&Path>) -> ! {
    show_and_exit(cause(runtime_installed(), error_code(error)), error, language, data_directory)
}

fn show_and_exit(found: Cause, detail: &dyn std::fmt::Display, language: Lang, data_directory: Option<&Path>) -> ! {
    log::error!("The window could not get its web view ({found:?}): {detail}");
    hide_own_windows();
    rfd::MessageDialog::new()
        .set_title("Zettelblock")
        .set_description(i18n::t_in(language, message_key(found)))
        .set_level(rfd::MessageLevel::Error)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
    // After the user's OK, so the box never waits for it. A failure here is only logged.
    if let Some(folder) = data_directory {
        crate::stale_webview::end_own(folder);
    }
    // A plain exit, not an abort: the user has seen why, so the system records no crash.
    std::process::exit(101)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Windows: a missing runtime wins, then the folder in use. Elsewhere, and for any other
    /// code, the general message.
    #[test]
    fn each_cause_has_its_message() {
        let windows = |installed, code| message_key(cause(Some(installed), code));
        assert_eq!(windows(false, None), "native.start.could_not_start_webview2");
        assert_eq!(windows(false, Some(FOLDER_IN_USE)), "native.start.could_not_start_webview2", "no runtime is the first cause");
        assert_eq!(windows(true, Some(FOLDER_IN_USE)), "native.start.could_not_start_closing");
        assert_eq!(windows(true, Some(0x8007_0002_u32 as i32)), "native.start.could_not_start");
        assert_eq!(windows(true, None), "native.start.could_not_start");
        // macOS and Linux: the runtime is not asked, and the failure carries no code.
        assert_eq!(message_key(cause(None, None)), "native.start.could_not_start");
    }

    /// Windows: the code is read from the error as Tauri and wry build it, so a folder in use gets
    /// its own message. An error of another type in the chain has no code.
    #[cfg(windows)]
    #[test]
    fn the_code_is_read_from_the_error_chain() {
        let busy = windows::core::Error::from(windows::core::HRESULT(FOLDER_IN_USE));
        let failed = wry::Error::WebView2Error(webview2_com::Error::WindowsError(busy));
        let error = tauri::Error::Runtime(tauri_runtime::Error::CreateWebview(Box::new(failed)));
        assert_eq!(error_code(&error), Some(FOLDER_IN_USE));
        assert_eq!(message_key(cause(Some(true), error_code(&error))), "native.start.could_not_start_closing");
        let other = tauri::Error::Runtime(tauri_runtime::Error::CreateWebview(Box::new(std::io::Error::other("no web view"))));
        assert_eq!(error_code(&other), None);
    }

    /// A runtime counts as installed whenever its version can be read, even an empty one.
    #[test]
    fn a_runtime_is_installed_when_tauri_would_try_it() {
        assert!(installed::<()>(&Ok("131.0.2903.70".to_owned())));
        assert!(installed::<()>(&Ok(String::new())), "Tauri builds the web view for an empty version too");
        assert!(!installed(&Err(())));
    }

    /// Each message is in both catalogs.
    #[test]
    fn the_messages_are_in_both_languages() {
        for c in [Cause::RuntimeMissing, Cause::FolderInUse, Cause::Other] {
            let (en, de) = (i18n::t_in(Lang::En, message_key(c)), i18n::t_in(Lang::De, message_key(c)));
            assert!(en.starts_with("Zettelblock could not start") && de.starts_with("Zettelblock konnte nicht starten") && en != de, "{c:?}");
        }
    }
}
