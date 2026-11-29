//! The space for native macOS controls during a full-screen transition.
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Default)]
pub struct ControlInset {
    reserve_for_exit: AtomicBool,
}

impl ControlInset {
    pub fn width(&self, fullscreen: bool) -> u32 {
        if !fullscreen || self.reserve_for_exit.load(Ordering::Relaxed) {
            80
        } else {
            0
        }
    }

    #[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
    fn leaving_fullscreen(&self) {
        self.reserve_for_exit.store(true, Ordering::Relaxed);
    }

    #[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
    fn entered_fullscreen(&self) {
        self.reserve_for_exit.store(false, Ordering::Relaxed);
    }
}

#[cfg(target_os = "macos")]
pub fn watch(app: &std::sync::Arc<crate::shell::App>) {
    use std::cell::RefCell;
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, ProtocolObject};
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSObjectProtocol, NSString};
    use tauri::Manager;

    thread_local! {
        static OBSERVERS: RefCell<Vec<Retained<ProtocolObject<dyn NSObjectProtocol>>>> = const { RefCell::new(Vec::new()) };
    }

    let Some(window) = app.handle.get_webview_window("main") else {
        return;
    };
    let Ok(native) = window.ns_window() else {
        return;
    };
    // SAFETY: Tauri owns this NSWindow. Setup runs on its main thread, and observers are scoped to it.
    let native = unsafe { &*native.cast::<AnyObject>() };
    let center = NSNotificationCenter::defaultCenter();
    for (name, leaving) in [
        ("NSWindowWillExitFullScreenNotification", true),
        ("NSWindowDidEnterFullScreenNotification", false),
    ] {
        let weak = std::sync::Arc::downgrade(app);
        let block = RcBlock::new(move |_: NonNull<NSNotification>| {
            if let Some(app) = weak.upgrade() {
                if leaving {
                    app.mac_controls.leaving_fullscreen();
                } else {
                    app.mac_controls.entered_fullscreen();
                }
                app.sync_window_state();
            }
        });
        // SAFETY: The block captures only a thread-safe weak app reference. A nil queue uses the posting thread.
        let observer = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(&NSString::from_str(name)),
                Some(native),
                None,
                &block,
            )
        };
        OBSERVERS.with(|observers| observers.borrow_mut().push(observer));
    }
}

#[cfg(not(target_os = "macos"))]
pub fn watch(_: &std::sync::Arc<crate::shell::App>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_inset_returns_before_the_native_exit_animation_finishes() {
        let inset = ControlInset::default();
        assert_eq!(inset.width(false), 80);
        assert_eq!(inset.width(true), 0);
        inset.leaving_fullscreen();
        assert_eq!(
            inset.width(true),
            80,
            "the full-screen flag still reads true during the animation"
        );
        assert_eq!(inset.width(false), 80);
        inset.entered_fullscreen();
        assert_eq!(
            inset.width(true),
            0,
            "the next full-screen entry releases the gap"
        );
    }
}
