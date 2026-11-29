//! Linux: the end of the press that started a window move or resize (ARCHITECTURE.md 18.3.8).
//!
//! The window manager or the compositor takes the pointer for the move or the resize, so the
//! button release goes to it and never reaches the web view. WebKitGTK then still counts the
//! button as pressed, and the page gets no `pointerdown` for the next press. Right after the
//! Shell hands the window over, it gives the web view that release itself. The event stays in
//! this process: the window manager's move or resize goes on as it is.

/// Gives the web view of `window` the release of button 1 at the pointer's place. With no
/// widget window or no pointer device it does nothing.
pub fn after_window_grab(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| {
        use gtk::gdk;
        use gtk::glib::translate::{ToGlibPtr, ToGlibPtrMut};
        use gtk::prelude::*;

        let widget: gtk::Widget = webview.inner().upcast();
        let Some(target) = widget.window() else { return };
        let Some(pointer) = target.display().default_seat().and_then(|seat| seat.pointer()) else { return };
        let (_, x, y, _) = target.device_position_double(&pointer);
        let (_, x_root, y_root) = pointer.position_double();
        let mut event = gdk::Event::new(gdk::EventType::ButtonRelease);
        // SAFETY: `event` is a new GDK_BUTTON_RELEASE event, so its storage is a GdkEventButton.
        // gtk-rs has no setters for these fields. The event takes its own reference to `target`
        // (to_glib_full) and drops it when the event is freed.
        unsafe {
            let raw: *mut gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
            let button = raw.cast::<gdk::ffi::GdkEventButton>();
            (*button).window = target.to_glib_full();
            (*button).send_event = 1;
            (*button).time = gdk::ffi::GDK_CURRENT_TIME as u32;
            (*button).x = x;
            (*button).y = y;
            (*button).x_root = x_root;
            (*button).y_root = y_root;
            (*button).state = gdk::ffi::GDK_BUTTON1_MASK;
            (*button).button = 1;
        }
        event.set_device(Some(&pointer));
        widget.event(&event);
    });
}
