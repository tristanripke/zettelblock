//! The title bar of the Linux desktop (18.3.8): the control style,
//! the button side and order, the double-click action, the accent color, and
//! the tiled state, for `windowState`. The parsers are in
//! `zettelblock_core::desktop`.
//!
//! Sources, in this order:
//! - KDE: `kwinrc` (`ButtonsOnLeft`, `ButtonsOnRight`, `TitlebarDoubleClickCommand`).
//! - Others: the XDG Desktop Portal Settings (`org.gnome.desktop.wm.preferences`
//!   `button-layout` and `action-double-click-titlebar`), else the GTK settings
//!   `gtk-decoration-layout` and `gtk-titlebar-double-click`.
//! - The accent color: the portal key `org.freedesktop.appearance accent-color`.
//!
//! Changes apply live: the portal signal `SettingChanged`, the GTK settings
//! signals, and (KDE, where `kwinrc` has no change signal) a check of the
//! file time every 2 s.
//! Other systems: the defaults, and the functions do nothing.
//!
//! Also the system's own light or dark mode before any window exists, for the colour of the
//! window at its start (`system_dark_at_start`), and on Windows the scheme of the window while it
//! starts (`start_window_theme`, `end_start_scheme`).

use std::sync::Arc;

use zettelblock_core::desktop::{self as core, ButtonLayout};

use crate::shell::App;
use zettelblock_core::sync::Locked;

#[derive(Clone, Debug, PartialEq)]
pub struct DesktopChrome {
    pub style: &'static str,
    pub layout: ButtonLayout,
    pub double_click: &'static str,
    pub accent: Option<String>,
    pub tiled: bool,
    /// The portal `color-scheme`: Some(true) prefer dark, Some(false) prefer
    /// light, None no preference (then the GTK theme decides, through Tauri).
    pub dark: Option<bool>,
}

impl DesktopChrome {
    /// The values before the first read: the style from `XDG_CURRENT_DESKTOP`.
    pub fn from_env() -> Self {
        DesktopChrome {
            style: core::style_for(current_desktop().as_deref()),
            layout: ButtonLayout::default(),
            double_click: "maximize",
            accent: None,
            tiled: false,
            dark: None,
        }
    }
}

/// The system's own light or dark mode before any window exists, or None where the system tells
/// it only later (Linux, where the desktop portal answers after the window). Windows: the setting
/// that tells apps to be light or dark. macOS: the appearance in the user's defaults.
pub fn system_dark_at_start() -> Option<bool> {
    #[cfg(windows)]
    {
        use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
        use windows::core::w;
        let mut value = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        // SAFETY: a DWORD value read into a buffer of its size.
        let code = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"),
                w!("AppsUseLightTheme"),
                RRF_RT_REG_DWORD,
                None,
                Some((&mut value as *mut u32).cast()),
                Some(&mut size),
            )
        };
        Some(zettelblock_core::theme_colours::windows_dark(code.is_ok().then_some(value)))
    }
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::{NSString, NSUserDefaults};
        let style = NSUserDefaults::standardUserDefaults().stringForKey(&NSString::from_str("AppleInterfaceStyle"));
        Some(zettelblock_core::theme_colours::macos_dark(style.map(|s| s.to_string()).as_deref()))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        None
    }
}

/// Windows: the window's theme while it starts, light on a dark system, so WebView2's own first
/// frame is not #121212 (18.3.8). Elsewhere None, the system's.
pub fn start_window_theme() -> Option<tauri::Theme> {
    #[cfg(windows)]
    {
        zettelblock_core::theme_colours::light_scheme_at_start(system_dark_at_start()).then_some(tauri::Theme::Light)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// The page is ready. Windows: the window takes the system's scheme again, and the Shell reads the
/// system's mode once more, since a change during the start sent no theme event. It runs at each
/// ready, and does nothing once the scheme is the system's. It holds no state lock while it sets
/// the window's theme, because that sends the window's theme event.
pub fn end_start_scheme(app: &App) {
    #[cfg(windows)]
    {
        use tauri::Manager;
        if let Some(window) = app.handle.get_webview_window("main") {
            let _ = window.set_theme(None);
        }
        let mut st = app.lock();
        if let Some(dark) = zettelblock_core::theme_colours::mode_after_start(st.system_dark, system_dark_at_start()) {
            app.set_system_dark(&mut st, dark);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

pub fn current_desktop() -> Option<String> {
    std::env::var("XDG_CURRENT_DESKTOP").ok()
}

/// Reads the desktop settings and follows their changes (Linux).
pub fn start(app: &Arc<App>) {
    #[cfg(target_os = "linux")]
    imp::start(app);
    #[cfg(not(target_os = "linux"))]
    let _ = app;
}

/// Linux "Use system title bar" (18.3.8): the window manager draws its title
/// bar at once. The page moves the tab row below it from windowState.
pub fn apply_title_bar(app: &App, on: bool) {
    #[cfg(target_os = "linux")]
    if let Some(window) = tauri::Manager::get_webview_window(&app.handle, "main") {
        if let Err(e) = window.set_decorations(on) {
            log::warn!("Cannot change the title bar: {e}");
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (app, on);
}

impl App {
    /// The dark preference of the desktop for the "System" theme (Linux:
    /// the portal `color-scheme`), or None when the desktop states none.
    pub fn desktop_dark(&self) -> Option<bool> {
        self.desktop.locked().dark
    }

    /// Stores new desktop values and sends windowState when they changed.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub fn set_desktop(&self, update: impl FnOnce(&mut DesktopChrome)) {
        let changed = {
            let mut d = self.desktop.locked();
            let old = d.clone();
            update(&mut d);
            *d != old
        };
        if changed {
            self.sync_window_state();
        }
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use std::sync::Arc;

    use gtk::gdk;
    use gtk::gio::{self, prelude::*};
    use gtk::glib::{self, ToVariant, Variant};
    use gtk::prelude::*;
    use tauri::Manager;
    use zettelblock_core::desktop::{self as core, ButtonLayout};

    use crate::shell::App;

    const PORTAL: &str = "org.freedesktop.portal.Desktop";
    const PATH: &str = "/org/freedesktop/portal/desktop";
    const SETTINGS: &str = "org.freedesktop.portal.Settings";
    const WM: &str = "org.gnome.desktop.wm.preferences";
    const APPEARANCE: &str = "org.freedesktop.appearance";

    /// What one read found. None leaves a gap for the GTK settings.
    #[derive(Default)]
    struct Found {
        layout: Option<ButtonLayout>,
        double_click: Option<&'static str>,
        accent: Option<String>,
        dark: Option<bool>,
        source: &'static str,
    }

    pub fn start(app: &Arc<App>) {
        refresh(app);
        let a = app.clone();
        // Signals arrive on the main loop of GTK: connect them on the main thread.
        let _ = app.handle.run_on_main_thread(move || watch(&a));
        if core::is_kde(super::current_desktop().as_deref()) {
            let a = app.clone();
            std::thread::Builder::new()
                .name("zettelblock-kwinrc".into())
                .spawn(move || {
                    let time = || kwinrc().and_then(|p| std::fs::metadata(p).ok()).and_then(|m| m.modified().ok());
                    let mut last = time();
                    loop {
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        let now = time();
                        if now != last {
                            last = now;
                            refresh(&a);
                        }
                    }
                })
                .ok();
        }
    }

    /// `$XDG_CONFIG_HOME/kwinrc`, else `~/.config/kwinrc`.
    fn kwinrc() -> Option<std::path::PathBuf> {
        std::env::var_os("XDG_CONFIG_HOME")
            .filter(|d| !d.is_empty())
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| std::path::Path::new(&h).join(".config")))
            .map(|d| d.join("kwinrc"))
    }

    /// D-Bus and files on a worker thread, then the GTK settings on the main thread.
    pub fn refresh(app: &Arc<App>) {
        let app = app.clone();
        zettelblock_core::sync::spawn("zettelblock-desktop", move || {
            let found = read_portal_and_files();
            let main = app.clone();
            let _ = app.handle.run_on_main_thread(move || {
                let mut found = found;
                if found.layout.is_none() || found.double_click.is_none() {
                    if let Some(s) = gtk::Settings::default() {
                        let text = |name: &str| s.property_value(name).get::<Option<String>>().ok().flatten();
                        if found.layout.is_none() {
                            found.layout = text("gtk-decoration-layout").as_deref().and_then(core::parse_gnome_layout);
                        }
                        if found.double_click.is_none() {
                            found.double_click = text("gtk-titlebar-double-click").as_deref().map(core::gnome_double_click);
                        }
                        found.source = if found.source.is_empty() { "gtk" } else { found.source };
                    }
                }
                // windowState reads the window: send it from a worker thread.
                zettelblock_core::sync::spawn("zettelblock-window-state", move || {
                    log::info!(
                        "Desktop title bar ({}): {:?}, double-click {:?}, accent {:?}.",
                        found.source,
                        found.layout,
                        found.double_click,
                        found.accent
                    );
                    let dark_before = main.desktop_dark();
                    main.set_desktop(|d| {
                        d.layout = found.layout.unwrap_or_default();
                        d.double_click = found.double_click.unwrap_or("maximize");
                        d.accent = found.accent;
                        d.dark = found.dark;
                    });
                    // The "System" theme follows the portal color-scheme (18.3.8).
                    if main.desktop_dark() != dark_before {
                        let st = main.lock();
                        if st.settings.theme == "system" {
                            main.theme_changed(&st);
                        }
                    }
                });
            });
        });
    }

    fn read_portal_and_files() -> Found {
        let mut found = Found::default();
        if core::is_kde(super::current_desktop().as_deref()) {
            let text = kwinrc().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
            let deco = "org.kde.kdecoration2";
            found.layout = Some(core::parse_kde_layout(
                core::ini_value(&text, deco, "ButtonsOnLeft").as_deref(),
                core::ini_value(&text, deco, "ButtonsOnRight").as_deref(),
            ));
            found.double_click = Some(core::kde_double_click(core::ini_value(&text, "Windows", "TitlebarDoubleClickCommand").as_deref()));
            found.source = "kwinrc";
        }
        let Ok(conn) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) else {
            return found;
        };
        if found.layout.is_none() {
            if let Some(v) = portal_read(&conn, WM, "button-layout") {
                found.layout = v.str().and_then(core::parse_gnome_layout);
                found.source = "portal";
            }
        }
        if found.double_click.is_none() {
            if let Some(v) = portal_read(&conn, WM, "action-double-click-titlebar") {
                found.double_click = v.str().map(core::gnome_double_click);
            }
        }
        // color-scheme: 0 no preference, 1 prefer dark, 2 prefer light.
        found.dark = portal_read(&conn, APPEARANCE, "color-scheme").and_then(|v| v.get::<u32>()).and_then(|n| match n {
            1 => Some(true),
            2 => Some(false),
            _ => None,
        });
        found.accent = portal_read(&conn, APPEARANCE, "accent-color").and_then(|v| v.get::<(f64, f64, f64)>()).and_then(core::accent_hex);
        found
    }

    /// One portal value. `ReadOne` (portal version 2) gives `v`, and the older
    /// `Read` gives the value in one more variant.
    fn portal_read(conn: &gio::DBusConnection, namespace: &str, key: &str) -> Option<Variant> {
        for method in ["ReadOne", "Read"] {
            let args = (namespace, key).to_variant();
            let result = conn.call_sync(Some(PORTAL), PATH, SETTINGS, method, Some(&args), None, gio::DBusCallFlags::NONE, 1000, gio::Cancellable::NONE);
            if let Ok(reply) = result {
                let mut v = reply.child_value(0);
                while let Some(inner) = v.as_variant() {
                    v = inner;
                }
                return Some(v);
            }
        }
        None
    }

    /// Live changes: the portal signal, the GTK settings, and the tiled state.
    fn watch(app: &Arc<App>) {
        if let Ok(conn) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) {
            let a = app.clone();
            // The shared session connection lives as long as the process, and the
            // subscription with it.
            #[allow(deprecated)]
            let _ = conn.signal_subscribe(Some(PORTAL), Some(SETTINGS), Some("SettingChanged"), Some(PATH), None, gio::DBusSignalFlags::NONE, move |_, _, _, _, _, params| {
                let namespace = params.child_value(0).str().map(str::to_owned).unwrap_or_default();
                if namespace == WM || namespace == APPEARANCE {
                    refresh(&a);
                }
            });
        }
        if let Some(settings) = gtk::Settings::default() {
            for name in ["gtk-decoration-layout", "gtk-titlebar-double-click"] {
                let a = app.clone();
                settings.connect_notify_local(Some(name), move |_, _| refresh(&a));
            }
        }
        let Some(window) = app.handle.get_webview_window("main") else { return };
        let Ok(gtk_window) = window.gtk_window() else { return };
        let a = app.clone();
        gtk_window.connect_window_state_event(move |_, event| {
            let tiled_flags =
                gdk::WindowState::TILED | gdk::WindowState::TOP_TILED | gdk::WindowState::BOTTOM_TILED | gdk::WindowState::LEFT_TILED | gdk::WindowState::RIGHT_TILED;
            let tiled = event.new_window_state().intersects(tiled_flags);
            let a = a.clone();
            zettelblock_core::sync::spawn("zettelblock-tiled", move || a.set_desktop(|d| d.tiled = tiled));
            glib::Propagation::Proceed
        });
    }
}
