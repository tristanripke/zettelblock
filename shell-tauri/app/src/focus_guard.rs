//! The last guard of the test start without the focus on Windows (ARCHITECTURE.md 18.3.8).
//!
//! Under `ZETTELBLOCK_NO_FOCUS=1` the window is built not focusable (`WS_EX_NOACTIVATE`), so a
//! click and the system never activate it. A program's own call (`SetForegroundWindow`, or
//! `ShowWindow` with `SW_SHOW`) still can. This hook sees each activation in `WM_ACTIVATE`.
//! When the window then owns the foreground, that is a take: the hook gives the foreground back
//! once to the window that had it, and writes a TAKE record with a backtrace. A call from this
//! process activates the window inside that call, so the backtrace names the caller. An
//! activation that leaves the foreground where it is (the window only became the active window
//! of its own thread) takes nothing, and gets a NOTE record. The hook exists only in a debug
//! build, and runs only under the switch.
//!
//! The window is visible from the moment it is built, and building it waits for the web view,
//! which can take seconds. So the guard is armed before the window exists (`arm`): a hook on the
//! foreground of the whole system sees a window of this process take the foreground at any time,
//! and gives it back the same way. The subclass of the window comes after it is built
//! (`install`). A window that exists before the guard is armed gets a LATE record, which fails the
//! run like UNARMED. The guard gives a take back, it does not prevent one: a key pressed between
//! the take and the hand-back reaches the test window. When Windows refuses the hand-back (for
//! example when the desktop itself had the foreground), the guard minimizes its window without
//! activating anything, so Windows moves the foreground on, and restores it without activating.
//!
//! The records go to the log and, when the test runner names a file in `ZB_FOCUS_TAKES`, are
//! appended to that file (`shell-tauri/tests/foreground_check.py` reads it). Once its window hook
//! is in place, the guard writes an ARMED record with its process id and the name of its desktop,
//! so a runner knows that this app's window is watched, and where it runs. When the hook cannot be set, it writes an UNARMED record instead, so a
//! run that nothing watched cannot pass as watched.

use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};

use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::StationsAndDesktops::{GetThreadDesktop, GetUserObjectInformationW, UOI_NAME};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook};
use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    EVENT_SYSTEM_FOREGROUND, GetForegroundWindow, GetWindowThreadProcessId, IsWindow, IsZoomed, SW_SHOWMINNOACTIVE, SW_SHOWNOACTIVATE, SetForegroundWindow,
    ShowWindow, WA_INACTIVE, WINEVENT_OUTOFCONTEXT, WM_ACTIVATE,
};

/// The variable that names the file for the records.
pub const TAKES_FILE_VARIABLE: &str = "ZB_FOCUS_TAKES";

/// The last window of another process that had the foreground: the window to give it back to
/// when `WM_ACTIVATE` does not name the window that lost it (it may name none).
static LAST_OTHER: AtomicIsize = AtomicIsize::new(0);

/// Whether `arm` ran, so that `install` can tell a window that was watched from its start.
static ARMED: AtomicBool = AtomicBool::new(false);

/// What the hook does with one activation of the window.
#[derive(Debug, PartialEq, Eq)]
enum Decision {
    /// The window owns the foreground: give it back to this window of another process (0 when
    /// there is none), found as `source` says.
    Take { target: isize, source: &'static str },
    /// The window became active without the foreground: nothing was taken.
    Note,
}

/// The decision for an activation. `named` and `last` are live windows of another process, or 0.
fn decide(owns_foreground: bool, named: isize, last: isize) -> Decision {
    if !owns_foreground {
        Decision::Note
    } else if named != 0 {
        Decision::Take { target: named, source: "named by WM_ACTIVATE" }
    } else {
        Decision::Take { target: last, source: "the last foreground window" }
    }
}

/// The decision for a change of the foreground. A window of this process that still holds the
/// foreground when the event comes is a take, given back to the last window of another process.
/// When the subclass already gave it back, the foreground has moved on, and there is nothing to do.
fn decide_foreground(own: bool, still_foreground: bool, last: isize) -> Option<Decision> {
    (own && still_foreground).then_some(Decision::Take { target: last, source: "the last foreground window, seen by the foreground hook" })
}

/// Arms the guard before the main window exists: the hook on the foreground. On the thread that
/// will own the window, since the hook's events come through that thread's messages.
pub fn arm() {
    // SAFETY: GetForegroundWindow has no input. The hook lives as long as the process, and its
    // procedure is a plain function.
    let hooked = unsafe {
        let now = GetForegroundWindow();
        if !now.is_invalid() && !own_window(now) {
            LAST_OTHER.store(now.0 as isize, Ordering::Relaxed);
        }
        !SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, None, Some(on_foreground), 0, 0, WINEVENT_OUTOFCONTEXT).is_invalid()
    };
    if !hooked {
        log::warn!("Focus guard: cannot follow the foreground window");
        write_record(&format!(
            "UNARMED the focus guard could not follow the foreground, so it did not watch the start. pid {}.\nEND\n",
            std::process::id()
        ));
    }
    ARMED.store(true, Ordering::SeqCst);
}

/// Installs the subclass on the main window. On the thread of the window.
pub fn install(hwnd: isize) {
    if let Some(record) = late_record(ARMED.load(Ordering::SeqCst)) {
        log::warn!("Focus guard: the window existed before the guard was armed");
        write_record(&record);
    }
    let hwnd = HWND(hwnd as *mut _);
    // SAFETY: a valid window handle of this process, on its own thread. The subclass lives as long
    // as the window, and its procedure is a plain function.
    let hooked = unsafe { SetWindowSubclass(hwnd, Some(on_message), 1, 0).as_bool() };
    if hooked {
        log::info!("Focus guard: on");
    } else {
        log::warn!("Focus guard: cannot hook the window");
    }
    mark(hooked);
}

/// The record for a window that was not watched from its start, or None when the guard was armed
/// before it.
fn late_record(armed: bool) -> Option<String> {
    (!armed).then(|| format!("LATE the window existed before the focus guard was armed, so it was not watched from its start. pid {}.\nEND\n", std::process::id()))
}

/// Appends one record to the records file, if the runner names one.
fn write_record(record: &str) {
    let Some(path) = std::env::var_os(TAKES_FILE_VARIABLE) else { return };
    let written = std::fs::OpenOptions::new().create(true).append(true).open(&path).and_then(|mut f| f.write_all(record.as_bytes()));
    if let Err(e) = written {
        log::warn!("Focus guard: cannot write the records file: {e}");
    }
}

/// The record that marks the guard of this process: ARMED when its window hook is in place, with
/// the desktop the window is on, UNARMED when it is not.
fn mark_record(hooked: bool, desktop: &str) -> String {
    let pid = std::process::id();
    if hooked {
        format!("ARMED the focus guard watches the window on the desktop {desktop}. pid {pid}.\nEND\n")
    } else {
        format!("UNARMED the focus guard could not hook the window, so it watched nothing. pid {pid}.\nEND\n")
    }
}

/// Marks the guard in the records file.
fn mark(hooked: bool) {
    write_record(&mark_record(hooked, &desktop_name()));
}

/// The name of the desktop that this thread's windows are on, for example Default, or ? when it
/// cannot be read.
fn desktop_name() -> String {
    let mut name = [0u16; 256];
    let mut needed = 0u32;
    // SAFETY: the desktop handle of this thread is not owned by the caller and needs no closing.
    // The buffer and its size in bytes match.
    let read = unsafe {
        GetThreadDesktop(GetCurrentThreadId()).and_then(|desk| {
            GetUserObjectInformationW(
                HANDLE(desk.0),
                UOI_NAME,
                Some(name.as_mut_ptr().cast()),
                std::mem::size_of_val(&name) as u32,
                Some(&mut needed),
            )
        })
    };
    match read {
        Ok(()) => String::from_utf16_lossy(&name[..name.iter().position(|&c| c == 0).unwrap_or(name.len())]),
        Err(_) => "?".to_owned(),
    }
}

fn own_window(hwnd: HWND) -> bool {
    let mut pid = 0u32;
    // SAFETY: reads the process of a window handle, which may be stale. Then the answer is 0.
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid == std::process::id()
}

/// A live window of another process, or 0.
fn other_window(h: HWND) -> isize {
    // SAFETY: IsWindow accepts any handle.
    if !h.is_invalid() && unsafe { IsWindow(Some(h)) }.as_bool() && !own_window(h) { h.0 as isize } else { 0 }
}

unsafe extern "system" fn on_foreground(_hook: HWINEVENTHOOK, _event: u32, hwnd: HWND, _object: i32, _child: i32, _thread: u32, _time: u32) {
    if hwnd.is_invalid() {
        return;
    }
    let own = own_window(hwnd);
    if !own {
        LAST_OTHER.store(hwnd.0 as isize, Ordering::Relaxed);
    }
    // SAFETY: GetForegroundWindow has no input.
    let still = unsafe { GetForegroundWindow() } == hwnd;
    if let Some(decision) = decide_foreground(own, still, other_window(HWND(LAST_OTHER.load(Ordering::Relaxed) as *mut _))) {
        activated(decision, hwnd);
    }
}

unsafe extern "system" fn on_message(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, _data: usize) -> LRESULT {
    // SAFETY: the default handling of the message, with its own arguments.
    let result = unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
    if msg == WM_ACTIVATE && (wparam.0 & 0xffff) as u32 != WA_INACTIVE {
        // SAFETY: GetForegroundWindow has no input.
        let owns = unsafe { GetForegroundWindow() } == hwnd;
        activated(decide(owns, other_window(HWND(lparam.0 as *mut _)), other_window(HWND(LAST_OTHER.load(Ordering::Relaxed) as *mut _))), hwnd);
    }
    result
}

/// How a take ended.
#[derive(Debug, PartialEq, Eq)]
enum HandBack {
    /// The foreground went back to the window that had it.
    Given,
    /// It could not be given back, for the reason given, so the window was minimized and restored
    /// without activation. `left` says whether the foreground left the window that way, and
    /// `unmaximized` that a maximized window came back in its normal size: Windows has no way to
    /// maximize a window without activating it.
    Fallback { why: &'static str, left: bool, unmaximized: bool },
}

/// The words of the record for a hand-back.
fn hand_back_text(hand_back: &HandBack) -> String {
    match hand_back {
        HandBack::Given => "yes".to_owned(),
        HandBack::Fallback { why, left, unmaximized } => format!(
            "no: {why}. Fallback: the window was minimized and restored without activation{}, and the foreground {} the window",
            if *unmaximized { " (it was maximized and is now in its normal size)" } else { "" },
            if *left { "left" } else { "did not leave" }
        ),
    }
}

/// The fallback: minimizes the window without activating another one, so Windows moves the
/// foreground on, then restores it without activating it.
fn move_foreground_away(own: HWND, why: &'static str) -> HandBack {
    // SAFETY: a window of this process, on its own thread. Neither show command activates it.
    unsafe {
        let unmaximized = IsZoomed(own).as_bool();
        let _ = ShowWindow(own, SW_SHOWMINNOACTIVE);
        let left = GetForegroundWindow() != own;
        let _ = ShowWindow(own, SW_SHOWNOACTIVATE);
        HandBack::Fallback { why, left, unmaximized }
    }
}

/// Acts on an activation of the window `own`: for a take, gives the foreground back once, which
/// deactivates this window, so it cannot come here again from itself, or else moves it away.
/// Then writes the record.
fn activated(decision: Decision, own: HWND) {
    let head = match decision {
        Decision::Note => "NOTE the window became active under ZETTELBLOCK_NO_FOCUS=1, without the foreground: nothing was taken.".to_owned(),
        Decision::Take { target, source } => {
            let hand_back = if target == 0 {
                move_foreground_away(own, "no window to give it to")
            // SAFETY: a live window of another process.
            } else if unsafe { SetForegroundWindow(HWND(target as *mut _)) }.as_bool() {
                HandBack::Given
            } else {
                move_foreground_away(own, "SetForegroundWindow failed")
            };
            format!(
                "TAKE the window took the foreground under ZETTELBLOCK_NO_FOCUS=1. Given back to {target:#x} ({source}): {}.",
                hand_back_text(&hand_back)
            )
        }
    };
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let backtrace = std::backtrace::Backtrace::force_capture();
    let record = format!("{head} pid {} at {at} ms.\n{backtrace}\nEND\n", std::process::id());
    log::warn!("{record}");
    write_record(&record);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Only an activation that owns the foreground is a take. It goes back to the window that
    /// WM_ACTIVATE names, else to the last foreground window, else to none.
    #[test]
    fn only_an_activation_with_the_foreground_is_a_take() {
        assert_eq!(decide(false, 0x10, 0x20), Decision::Note, "active in its own thread only");
        assert_eq!(decide(true, 0x10, 0x20), Decision::Take { target: 0x10, source: "named by WM_ACTIVATE" });
        assert_eq!(decide(true, 0, 0x20), Decision::Take { target: 0x20, source: "the last foreground window" });
        assert_eq!(decide(true, 0, 0), Decision::Take { target: 0, source: "the last foreground window" });
    }

    /// A record says whether the foreground went back, or that the fallback ran and whether it worked.
    #[test]
    fn a_record_names_the_hand_back_or_the_fallback() {
        assert_eq!(hand_back_text(&HandBack::Given), "yes");
        let worked = hand_back_text(&HandBack::Fallback { why: "SetForegroundWindow failed", left: true, unmaximized: false });
        assert!(worked.starts_with("no: SetForegroundWindow failed. Fallback:") && worked.ends_with("the foreground left the window"), "{worked}");
        let failed = hand_back_text(&HandBack::Fallback { why: "no window to give it to", left: false, unmaximized: true });
        assert!(failed.ends_with("the foreground did not leave the window"), "{failed}");
        assert!(failed.contains("it was maximized and is now in its normal size"), "{failed}");
    }

    /// The foreground hook acts only on a window of this process that still holds the foreground.
    #[test]
    fn the_foreground_hook_takes_back_only_what_is_still_held() {
        let back = Some(Decision::Take { target: 0x20, source: "the last foreground window, seen by the foreground hook" });
        assert_eq!(decide_foreground(true, true, 0x20), back);
        assert_eq!(decide_foreground(true, false, 0x20), None, "the subclass gave it back already");
        assert_eq!(decide_foreground(false, true, 0x20), None, "a window of another process");
    }

    /// A window that existed before the guard was armed says so, and fails the run.
    #[test]
    fn a_window_from_before_the_guard_is_recorded_as_late() {
        assert_eq!(late_record(true), None);
        let record = late_record(false).expect("a record");
        assert!(record.starts_with("LATE ") && record.ends_with("\nEND\n"), "{record}");
    }

    /// A guard marks itself ARMED with its hook in place and its desktop, and UNARMED without it,
    /// with its process id.
    #[test]
    fn a_guard_marks_itself_armed_or_unarmed() {
        let pid = format!("pid {}.", std::process::id());
        let (armed, unarmed) = (mark_record(true, "zb-tests"), mark_record(false, "zb-tests"));
        assert!(armed.starts_with("ARMED ") && armed.contains(&format!("on the desktop zb-tests. {pid}")) && armed.ends_with("\nEND\n"), "{armed}");
        assert!(unarmed.starts_with("UNARMED ") && unarmed.contains(&pid) && unarmed.ends_with("\nEND\n"), "{unarmed}");
    }

    /// The test's own thread is on a desktop with a name.
    #[test]
    fn the_desktop_has_a_name() {
        let name = desktop_name();
        assert!(!name.is_empty() && name != "?", "{name}");
    }
}
