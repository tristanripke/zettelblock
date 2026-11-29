//! Snap layouts of Windows 11 for the HTML maximize button (18.3.8, 19.4).
//!
//! Windows shows the snap layout flyout only when a window answers
//! `WM_NCHITTEST` with `HTMAXBUTTON`. The WebView2 child window covers the
//! whole client area, so the main window never gets that question for the
//! maximize button. This module puts a small native child window exactly over
//! the HTML button. The child window never paints (no background brush), so
//! the page shows through it, and it answers `HTMAXBUTTON`.
//!
//! The child window gets the mouse in that area, so the page does not. The
//! module therefore does the click itself (maximize or restore) and tells the
//! page the hover and press state with `captionHover`.
//!
//! The contract (19.4):
//! - Page to Shell: `captionRect { button: "maximize", rect: { x, y, width,
//!   height } | null }`, in CSS pixels of the page. The page sends it when the
//!   button appears, moves, changes size, or goes away. `null` removes the
//!   child window.
//! - Shell to page: `captionHover { button: "maximize", hover, pressed }`.
//!
//! Without a `captionRect` there is no child window, so a page that does not
//! know the contract keeps its own button with its own hover and click.
//! Other systems: no snap layouts, and the functions do nothing.

use std::sync::Arc;

use serde_json::{Map, Value};

use crate::shell::App;

/// A rectangle in CSS pixels of the page.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CssRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl CssRect {
    /// Reads `{ x, y, width, height }`. Returns None for null, a bad shape,
    /// or an empty or very large rectangle.
    pub fn from_value(value: Option<&Value>) -> Option<CssRect> {
        let m: &Map<String, Value> = value?.as_object()?;
        let get = |k: &str| m.get(k).and_then(Value::as_f64).filter(|v| v.is_finite());
        let r = CssRect { x: get("x")?, y: get("y")?, width: get("width")?, height: get("height")? };
        let ok = r.width >= 1.0 && r.height >= 1.0 && r.width <= 400.0 && r.height <= 400.0 && r.x >= -1.0 && r.y >= -1.0;
        ok.then_some(r)
    }

    /// The rectangle in physical pixels of the client area: left, top, width, height.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn to_physical(self, scale: f64) -> (i32, i32, i32, i32) {
        let left = (self.x * scale).round() as i32;
        let top = (self.y * scale).round() as i32;
        let right = ((self.x + self.width) * scale).round() as i32;
        let bottom = ((self.y + self.height) * scale).round() as i32;
        (left, top, (right - left).max(1), (bottom - top).max(1))
    }
}

/// The page message `captionRect`.
pub fn on_caption_rect(app: &Arc<App>, message: &Map<String, Value>) {
    if message.get("button").and_then(Value::as_str) != Some("maximize") {
        return;
    }
    set_rect(app, CssRect::from_value(message.get("rect")));
}

/// Places the child window over `rect`, or removes it for None.
pub fn set_rect(app: &Arc<App>, rect: Option<CssRect>) {
    #[cfg(windows)]
    imp::set_rect(app, rect);
    #[cfg(not(windows))]
    let _ = (app, rect);
}

/// Places the child window again after a change of the display scale.
pub fn refresh(app: &Arc<App>) {
    #[cfg(windows)]
    imp::refresh(app);
    #[cfg(not(windows))]
    let _ = app;
}

/// The physical position of the child window, for the tests (debug builds).
pub fn debug_info() -> Value {
    #[cfg(windows)]
    return imp::debug_info();
    #[cfg(not(windows))]
    Value::Null
}

#[cfg(windows)]
mod imp {
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use std::sync::{Arc, Mutex, OnceLock};

    use serde_json::{Value, json};
    use tauri::{AppHandle, Manager};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, TrackMouseEvent};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, GetClientRect, HTMAXBUTTON, HWND_TOP, IDC_ARROW, IsZoomed, LoadCursorW, PostMessageW, RegisterClassW,
        SC_MAXIMIZE, SC_RESTORE, SW_HIDE, SWP_NOACTIVATE, SWP_SHOWWINDOW, SetWindowPos, ShowWindow, WINDOW_EX_STYLE, WM_CAPTURECHANGED,
        WM_ERASEBKGND, WM_LBUTTONUP, WM_MOUSEMOVE, WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCMOUSELEAVE, WM_NCMOUSEMOVE,
        WM_NCRBUTTONDOWN, WM_NCRBUTTONUP, WM_SYSCOMMAND, WNDCLASSW, WS_CHILD, WS_CLIPSIBLINGS,
    };
    use windows::core::w;

    use super::CssRect;
    use zettelblock_core::sync::Locked;
    use crate::shell::App;

    /// The child window (0: none yet) and its parent, the main window.
    static OVERLAY: AtomicIsize = AtomicIsize::new(0);
    static PARENT: AtomicIsize = AtomicIsize::new(0);
    /// The last rectangle from the page, and the last physical placement.
    static RECT: Mutex<Option<CssRect>> = Mutex::new(None);
    static PLACED: Mutex<Option<(i32, i32, i32, i32)>> = Mutex::new(None);
    static HANDLE: OnceLock<AppHandle> = OnceLock::new();
    /// The mouse state, on the main thread only. Atomics keep the statics simple.
    static HOVER: AtomicBool = AtomicBool::new(false);
    static PRESSED: AtomicBool = AtomicBool::new(false);

    pub fn set_rect(app: &Arc<App>, rect: Option<CssRect>) {
        let _ = HANDLE.set(app.handle.clone());
        *RECT.locked() = rect;
        refresh(app);
    }

    pub fn refresh(app: &Arc<App>) {
        let Some(window) = app.handle.get_webview_window("main") else { return };
        let Ok(hwnd) = window.hwnd() else { return };
        let parent = hwnd.0 as isize;
        // CSS pixels of the page: the display scale. The web view is never zoomed (11.3).
        let scale = window.scale_factor().unwrap_or(1.0);
        let place = RECT.locked().map(|r| r.to_physical(scale));
        // Windows belong to the thread that made them: create and move on the main thread.
        let _ = app.handle.run_on_main_thread(move || {
            // SAFETY: window handles of this process, on their own thread.
            unsafe { apply(parent, place) };
        });
    }

    pub fn debug_info() -> Value {
        match *PLACED.locked() {
            Some((x, y, w, h)) => json!({ "hwnd": OVERLAY.load(Ordering::Relaxed), "x": x, "y": y, "width": w, "height": h }),
            None => Value::Null,
        }
    }

    unsafe fn apply(parent: isize, place: Option<(i32, i32, i32, i32)>) {
        *PLACED.locked() = place;
        let mut overlay = OVERLAY.load(Ordering::Relaxed);
        let Some((x, y, w, h)) = place else {
            if overlay != 0 {
                let _ = unsafe { ShowWindow(HWND(overlay as *mut _), SW_HIDE) };
                set_mouse(false, false);
            }
            return;
        };
        if overlay == 0 {
            overlay = unsafe { create(parent) };
            if overlay == 0 {
                return;
            }
            OVERLAY.store(overlay, Ordering::Relaxed);
            PARENT.store(parent, Ordering::Relaxed);
        }
        // On top of the WebView2 child, again each time: the WebView can come forward.
        let flags = SWP_NOACTIVATE | SWP_SHOWWINDOW;
        if let Err(e) = unsafe { SetWindowPos(HWND(overlay as *mut _), Some(HWND_TOP), x, y, w, h, flags) } {
            log::warn!("Cannot place the snap layout window: {e}");
        }
    }

    unsafe fn create(parent: isize) -> isize {
        let class = w!("ZettelblockSnapOverlay");
        let instance = unsafe { GetModuleHandleW(None) }.map(|m| m.into()).ok();
        static REGISTERED: AtomicBool = AtomicBool::new(false);
        if !REGISTERED.swap(true, Ordering::Relaxed) {
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wndproc),
                hInstance: instance.unwrap_or_default(),
                lpszClassName: class,
                hCursor: unsafe { LoadCursorW(None, IDC_ARROW) }.unwrap_or_default(),
                // No background brush: the window never paints, so the page shows through.
                ..Default::default()
            };
            if unsafe { RegisterClassW(&wc) } == 0 {
                log::warn!("Cannot register the snap layout window class.");
                return 0;
            }
        }
        // WS_CLIPSIBLINGS keeps the WebView2 sibling from taking the area (no layered style:
        // a layered window loses the hit test).
        let created = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                class,
                None,
                WS_CHILD | WS_CLIPSIBLINGS,
                0,
                0,
                1,
                1,
                Some(HWND(parent as *mut _)),
                None,
                instance,
                None,
            )
        };
        match created {
            Ok(hwnd) => hwnd.0 as isize,
            Err(e) => {
                log::warn!("Cannot create the snap layout window: {e}");
                0
            }
        }
    }

    /// Sends `captionHover` when the state changes.
    fn set_mouse(hover: bool, pressed: bool) {
        let old_hover = HOVER.swap(hover, Ordering::Relaxed);
        let old_pressed = PRESSED.swap(pressed, Ordering::Relaxed);
        if old_hover == hover && old_pressed == pressed {
            return;
        }
        if let Some(app) = HANDLE.get().and_then(|h| h.try_state::<Arc<App>>()) {
            app.editor.post(json!({ "type": "captionHover", "button": "maximize", "hover": hover, "pressed": pressed }));
        }
    }

    /// True when the point (client pixels of the child window) is inside it.
    unsafe fn inside(hwnd: HWND, lparam: LPARAM) -> bool {
        let p = POINT { x: (lparam.0 & 0xffff) as i16 as i32, y: ((lparam.0 >> 16) & 0xffff) as i16 as i32 };
        let mut r = RECT::default();
        unsafe { GetClientRect(hwnd, &mut r) }.is_ok() && p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom
    }

    fn toggle_maximize() {
        let parent = HWND(PARENT.load(Ordering::Relaxed) as *mut _);
        // SAFETY: the main window of this process.
        unsafe {
            let command = if IsZoomed(parent).as_bool() { SC_RESTORE } else { SC_MAXIMIZE };
            let _ = PostMessageW(Some(parent), WM_SYSCOMMAND, WPARAM(command as usize), LPARAM(0));
        }
    }

    unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        match msg {
            // The one answer that makes Windows 11 show the snap layouts.
            WM_NCHITTEST => LRESULT(HTMAXBUTTON as isize),
            WM_ERASEBKGND => LRESULT(1),
            WM_NCMOUSEMOVE => {
                if !HOVER.load(Ordering::Relaxed) {
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE | TME_NONCLIENT,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    let _ = unsafe { TrackMouseEvent(&mut track) };
                    set_mouse(true, PRESSED.load(Ordering::Relaxed));
                }
                LRESULT(0)
            }
            WM_NCMOUSELEAVE => {
                // While the button is down, the capture keeps the state.
                if !PRESSED.load(Ordering::Relaxed) {
                    set_mouse(false, false);
                }
                LRESULT(0)
            }
            // Press: take the mouse until the release, like a real caption button. Do not
            // give the message to DefWindowProc: its caption button loop would maximize
            // this child window, not the main window.
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
                unsafe { SetCapture(hwnd) };
                set_mouse(true, true);
                LRESULT(0)
            }
            // With the capture, the mouse comes as client messages.
            WM_MOUSEMOVE if PRESSED.load(Ordering::Relaxed) => {
                let over = unsafe { inside(hwnd, lparam) };
                set_mouse(over, true);
                LRESULT(0)
            }
            WM_LBUTTONUP if PRESSED.load(Ordering::Relaxed) => {
                let over = unsafe { inside(hwnd, lparam) };
                set_mouse(over, false);
                let _ = unsafe { ReleaseCapture() };
                if over {
                    toggle_maximize();
                }
                LRESULT(0)
            }
            WM_CAPTURECHANGED => {
                if PRESSED.load(Ordering::Relaxed) {
                    set_mouse(HOVER.load(Ordering::Relaxed), false);
                }
                LRESULT(0)
            }
            // No menu for the button itself.
            WM_NCRBUTTONDOWN | WM_NCRBUTTONUP => LRESULT(0),
            _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_a_rect() {
        let v = json!({ "x": 1000.5, "y": 0, "width": 46, "height": 40 });
        let r = CssRect::from_value(Some(&v)).unwrap();
        assert_eq!(r.to_physical(1.5), (1501, 0, 69, 60));
        assert_eq!(r.to_physical(1.0), (1001, 0, 46, 40));
    }

    #[test]
    fn refuses_bad_rects() {
        for v in [json!(null), json!({ "x": 0, "y": 0, "width": 0, "height": 40 }), json!({ "x": 0, "y": 0, "width": 5000, "height": 40 }), json!({ "x": "a" })] {
            assert!(CssRect::from_value(Some(&v)).is_none(), "{v}");
        }
        assert!(CssRect::from_value(None).is_none());
    }
}
