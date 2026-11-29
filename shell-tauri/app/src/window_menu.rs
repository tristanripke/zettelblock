//! The window menu of the system (windowCommand showMenu, 19.4 and 18.3.8):
//! a right-click on the drag area of the own title bar.
//!
//! Windows: the system menu of the window (Restore, Move, Size, Minimize,
//! Maximize, Close), with the items on or off for the window state, then the
//! chosen command. Linux: the window menu of the window manager
//! (`gdk_window_show_window_menu`), where it has one. macOS has no such menu.

use crate::shell::App;

/// Shows the menu at (x, y), in CSS pixels of the page.
pub fn show(app: &App, x: f64, y: f64) {
    #[cfg(windows)]
    imp::show(app, x, y);
    #[cfg(target_os = "linux")]
    linux::show(app, x, y);
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = (app, x, y);
}

/// Windows: Alt+Space opens the system menu of the window, as on every Windows
/// window (19.2). The web view keeps Alt+Space as a system key: the page never
/// sees the space, and the window gets no WM_SYSCHAR. So the accelerator key
/// event of the web view catches it and shows the system menu of the window.
///
/// The menu opens when Alt goes up: a menu that opens while Alt is down closes
/// again with the release of Alt. WM_SYSCOMMAND SC_KEYMENU does not work here,
/// because the key handling of the web view ends that menu loop at once, so the
/// menu comes from TrackPopupMenu, as for showMenu.
#[cfg(windows)]
pub fn alt_space_opens_system_menu(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    let handle = window.app_handle().clone();
    let _ = window.with_webview(move |webview| {
        use std::sync::atomic::{AtomicBool, Ordering};
        use webview2_com::AcceleratorKeyPressedEventHandler;
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_UP,
        };
        use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyState;
        const VK_SPACE: u32 = 0x20;
        const VK_MENU: u32 = 0x12;
        let pending = AtomicBool::new(false);
        // Below the title strip at the left, where Windows puts the menu for Alt+Space.
        let open_menu = move || {
            if let Some(app) = handle.try_state::<std::sync::Arc<App>>() {
                imp::show(&app, 0.0, 36.0);
            }
        };
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut kind, mut key) = (Default::default(), 0u32);
            // SAFETY: valid event arguments and out values.
            unsafe {
                args.KeyEventKind(&mut kind)?;
                args.VirtualKey(&mut key)?;
            }
            let space = key == VK_SPACE && (kind == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN || kind == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_UP);
            if space {
                // SAFETY: valid event arguments.
                unsafe { args.SetHandled(true)? };
                if kind == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_UP {
                    // SAFETY: a plain query of the key state of this thread.
                    if unsafe { GetKeyState(VK_MENU as i32) } < 0 {
                        pending.store(true, Ordering::SeqCst);
                    } else {
                        open_menu();
                    }
                }
            } else if key == VK_MENU {
                // Alt went up after Alt+Space: the system menu, as on a native window.
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN && pending.swap(false, Ordering::SeqCst) {
                    open_menu();
                }
            } else if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN || kind == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN {
                // Another key between Alt+Space and the release of Alt (for example Alt+Tab): no menu.
                pending.store(false, Ordering::SeqCst);
            }
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: a valid controller of this window and a handler that lives as long as it.
        if let Err(e) = unsafe { webview.controller().add_AcceleratorKeyPressed(&handler, &mut token) } {
            log::warn!("Alt+Space: cannot watch the keys of the web view: {e}");
        }
    });
}

#[cfg(target_os = "linux")]
mod linux {
    use gtk::gdk;
    use gtk::glib::translate::{ToGlibPtr, ToGlibPtrMut};
    use gtk::prelude::*;
    use tauri::Manager;

    use crate::shell::App;

    /// GDK wants the button event of the right-click. The click went to the
    /// page, so this builds the same event: the right button at the point, on
    /// the pointer of the seat. On Wayland GDK takes the serial of the last
    /// real button press of the seat, which is this right-click.
    pub fn show(app: &App, x: f64, y: f64) {
        let Some(window) = app.handle.get_webview_window("main") else { return };
        // GDK pixels are CSS pixels: GDK does the display scale, and the web view
        // is never zoomed (11.3).
        let (lx, ly) = (x, y);
        let _ = app.handle.run_on_main_thread(move || {
            let Ok(gtk_window) = window.gtk_window() else { return };
            let Some(gdk_window) = gtk_window.window() else { return };
            let Some(pointer) = gdk_window.display().default_seat().and_then(|seat| seat.pointer()) else { return };
            let (rx, ry) = gdk_window.root_coords(lx.round() as i32, ly.round() as i32);
            let mut event = gdk::Event::new(gdk::EventType::ButtonPress);
            // SAFETY: a new button event of GDK. The event takes one reference of the window.
            unsafe {
                let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
                let button = &mut (*raw).button;
                button.window = gdk_window.to_glib_full();
                button.send_event = 1;
                button.time = gtk::current_event_time();
                button.x = lx;
                button.y = ly;
                button.x_root = rx as f64;
                button.y_root = ry as f64;
                button.button = 3;
                gdk::ffi::gdk_event_set_device(raw, pointer.to_glib_none().0);
            }
            if !gdk_window.show_window_menu(&mut event) {
                log::info!("The window manager has no window menu.");
            }
        });
    }
}

#[cfg(windows)]
mod imp {
    use tauri::Manager;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnableMenuItem, GetSystemMenu, MENU_ITEM_FLAGS, MF_BYCOMMAND, MF_ENABLED, MF_GRAYED, PostMessageW, SC_CLOSE, SC_MAXIMIZE,
        SC_MINIMIZE, SC_MOVE, SC_RESTORE, SC_SIZE, TPM_RETURNCMD, TPM_RIGHTBUTTON, TrackPopupMenu, WM_SYSCOMMAND,
    };

    use crate::shell::App;

    pub fn show(app: &App, x: f64, y: f64) {
        let Some(window) = app.handle.get_webview_window("main") else { return };
        let Ok(hwnd) = window.hwnd() else { return };
        let hwnd = hwnd.0 as isize;
        // CSS pixels of the page: the display scale. The web view is never zoomed (11.3).
        let scale = window.scale_factor().unwrap_or(1.0);
        let origin = window.inner_position().map(|p| (p.x, p.y)).unwrap_or((0, 0));
        let maximized = window.is_maximized().unwrap_or(false);
        let sx = origin.0 + (x * scale).round() as i32;
        let sy = origin.1 + (y * scale).round() as i32;
        // The menu belongs to the thread of the window.
        let _ = app.handle.run_on_main_thread(move || {
            let hwnd = HWND(hwnd as *mut _);
            // SAFETY: a valid window handle of this process, on its own thread.
            unsafe {
                let menu = GetSystemMenu(hwnd, false);
                if menu.is_invalid() {
                    return;
                }
                let set = |item: u32, on: bool| {
                    let flags: MENU_ITEM_FLAGS = MF_BYCOMMAND | if on { MF_ENABLED } else { MF_GRAYED };
                    let _ = EnableMenuItem(menu, item, flags);
                };
                set(SC_RESTORE, maximized);
                set(SC_MOVE, !maximized);
                set(SC_SIZE, !maximized);
                set(SC_MINIMIZE, true);
                set(SC_MAXIMIZE, !maximized);
                set(SC_CLOSE, true);
                let command = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, sx, sy, None, hwnd, None);
                if command.0 != 0 {
                    let _ = PostMessageW(Some(hwnd), WM_SYSCOMMAND, WPARAM(command.0 as usize), LPARAM(0));
                }
            }
        });
    }
}
