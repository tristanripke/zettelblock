//! The background colour of each theme, for the window before the page draws (ARCHITECTURE.md 18.3.8).
//!
//! The page's themes are the one source of colours. `npm run themes` writes the background of each
//! pair of mode and theme name to `web/src/theme-backgrounds.json`, and the web build fails when
//! that file does not match the theme definitions. The Shell reads the same file when it is built, so it holds
//! no colour of its own.

use std::collections::HashMap;
use std::sync::OnceLock;

use crate::settings::{DEFAULT_THEME, THEMES};

const TABLE: &str = include_str!("../../../../web/src/theme-backgrounds.json");

fn table() -> &'static HashMap<String, [u8; 3]> {
    static PARSED: OnceLock<HashMap<String, [u8; 3]>> = OnceLock::new();
    PARSED.get_or_init(|| {
        let raw: HashMap<String, String> = serde_json::from_str(TABLE).unwrap_or_default();
        raw.into_iter().filter_map(|(key, value)| Some((key, rgb(&value)?))).collect()
    })
}

/// "#rrggbb" as its three bytes.
fn rgb(hex: &str) -> Option<[u8; 3]> {
    let hex = hex.strip_prefix('#')?;
    if hex.len() != 6 {
        return None;
    }
    let byte = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok();
    Some([byte(0)?, byte(2)?, byte(4)?])
}

/// Whether the theme is dark at the start of the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StartMode {
    /// Dark or light, for the window's background.
    pub dark: bool,
    /// Whether `dark` is known. When it is a guess, the page takes the system's mode itself.
    pub known: bool,
}

/// The mode at the start: "light" or "dark" as set. For "system" (or any other value) the
/// system's own mode when it is known before the window, else `last`, the mode of the last
/// session, as a guess, and light when there is none.
pub fn start_mode(mode: &str, system_dark: Option<bool>, last: Option<bool>) -> StartMode {
    let known = |dark| StartMode { dark, known: true };
    match (mode, system_dark) {
        ("light", _) => known(false),
        ("dark", _) => known(true),
        (_, Some(dark)) => known(dark),
        (_, None) => StartMode { dark: last.unwrap_or(false), known: false },
    }
}

/// Windows: whether the setting that tells apps to be light or dark (`AppsUseLightTheme`) asks for
/// dark. A missing value means light.
pub fn windows_dark(apps_use_light_theme: Option<u32>) -> bool {
    apps_use_light_theme == Some(0)
}

/// macOS: whether the appearance in the user's defaults (`AppleInterfaceStyle`) is dark. The value
/// exists only for a dark appearance.
pub fn macos_dark(apple_interface_style: Option<&str>) -> bool {
    apple_interface_style.is_some_and(|style| style.eq_ignore_ascii_case("dark"))
}

/// Windows: whether the window starts in the light scheme. WebView2 draws a first frame of its own
/// before the page, in the window's scheme, and in the dark scheme that frame is #121212 over the
/// whole window. In the light scheme it takes the window's background instead. So only a dark
/// system starts the window in the light scheme, until the page is ready.
pub fn light_scheme_at_start(system_dark: Option<bool>) -> bool {
    system_dark == Some(true)
}

/// The system's mode once the light scheme of the start ends, read again then: the new mode when
/// it differs from the one the Shell holds. A change during the start sends no theme event,
/// because the window's own scheme is set.
pub fn mode_after_start(held: bool, now: Option<bool>) -> Option<bool> {
    now.filter(|&dark| dark != held)
}

/// Whether a new reading of the system's mode sends the theme to the page again: only when the
/// mode changed and the theme follows the system (`mode` "system").
pub fn system_mode_sends_theme(held: bool, now: bool, mode: &str) -> bool {
    now != held && mode == "system"
}

/// The theme name the page uses: the name itself when the page knows it, else the default, as the
/// page does with any other name.
pub fn page_name(name: &str) -> &'static str {
    THEMES.iter().copied().find(|t| *t == name).unwrap_or(DEFAULT_THEME)
}

/// The background colour of the theme, as the page draws it.
pub fn background(dark: bool, name: &str) -> Option<[u8; 3]> {
    let key = format!("{}/{}", if dark { "dark" } else { "light" }, page_name(name));
    table().get(&key).copied()
}

/// A script for the page, to run before any of its own scripts and before its first paint: it
/// puts the theme on the root element, so the styles draw the right background at once. The mode
/// is the one the Shell knows, else the system's own preference as the web view reports it, which
/// the page reads the same way. The root may not exist yet when the script runs, so it waits for
/// it. A theme the page set already stays as it is.
pub fn root_script(start: StartMode, name: &str) -> String {
    let mode = match (start.known, start.dark) {
        (true, true) => "'dark'",
        (true, false) => "'light'",
        (false, _) => "(matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')",
    };
    let name = page_name(name);
    format!(
        "(function () {{ const set = function () {{ const root = document.documentElement; if (!root) return false; \
         if (!root.hasAttribute('data-theme')) root.setAttribute('data-theme', {mode}); \
         if (!root.hasAttribute('data-theme-name')) root.setAttribute('data-theme-name', '{name}'); return true; }}; \
         if (!set()) new MutationObserver(function (_, watch) {{ if (set()) watch.disconnect(); }}).observe(document, {{ childList: true }}); }})();"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The script names the mode and the page's theme name, and only names the page knows.
    #[test]
    fn the_script_sets_the_mode_and_the_name() {
        let known = StartMode { dark: true, known: true };
        let script = root_script(known, "papier");
        assert!(script.contains("'data-theme', 'dark'") && script.contains("'data-theme-name', 'papier'"), "{script}");
        assert!(root_script(known, "'); alert(1); ('").contains("'data-theme-name', 'blatt'"), "an unknown name never reaches the script");
    }

    /// A guessed mode never reaches the page: it reads the system's preference, and the name is set.
    #[test]
    fn a_guessed_mode_leaves_the_mode_to_the_page() {
        let script = root_script(StartMode { dark: true, known: false }, "moos");
        assert!(script.contains("'data-theme', (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')"), "{script}");
        assert!(!script.contains("'data-theme', 'dark'") && script.contains("'data-theme-name', 'moos'"), "{script}");
    }

    /// A theme that the root carries already stays: the script sets each attribute only when unset.
    #[test]
    fn a_theme_on_the_root_stays() {
        let script = root_script(StartMode { dark: false, known: true }, "tinte");
        assert!(script.contains("if (!root.hasAttribute('data-theme')) root.setAttribute('data-theme',"), "{script}");
        assert!(script.contains("if (!root.hasAttribute('data-theme-name')) root.setAttribute('data-theme-name',"), "{script}");
        assert_eq!(script.matches("setAttribute(").count(), 2, "no other attribute is set: {script}");
    }

    /// Every theme the page knows has a background in both modes.
    #[test]
    fn every_theme_has_a_background_in_both_modes() {
        for name in THEMES {
            for dark in [false, true] {
                assert!(background(dark, name).is_some(), "{name} dark={dark}");
            }
        }
        assert_eq!(table().len(), THEMES.len() * 2, "no pair beyond the page's themes");
    }

    /// An unknown name falls back to the default theme, as on the page.
    #[test]
    fn an_unknown_name_is_the_default_theme() {
        assert_eq!(page_name("neon"), DEFAULT_THEME);
        assert_eq!(background(true, "neon"), background(true, DEFAULT_THEME));
    }

    /// The mode decides, and for "system" the system's mode, else the last session's as a guess,
    /// else light.
    #[test]
    fn the_mode_the_system_mode_and_the_guess() {
        let known = |dark| StartMode { dark, known: true };
        let guess = |dark| StartMode { dark, known: false };
        assert_eq!(start_mode("light", Some(true), Some(true)), known(false));
        assert_eq!(start_mode("dark", None, Some(false)), known(true));
        assert_eq!(start_mode("system", Some(true), Some(false)), known(true));
        assert_eq!(start_mode("system", None, Some(true)), guess(true));
        assert_eq!(start_mode("system", None, None), guess(false));
    }

    /// Only a dark system starts the window in the light scheme.
    #[test]
    fn a_dark_system_starts_in_the_light_scheme() {
        assert!(light_scheme_at_start(Some(true)));
        assert!(!light_scheme_at_start(Some(false)) && !light_scheme_at_start(None));
    }

    /// A change of the system's mode during the start is taken when the start ends, and no
    /// change gives nothing.
    #[test]
    fn a_change_during_the_start_is_taken_at_its_end() {
        assert_eq!(mode_after_start(true, Some(false)), Some(false), "the user turned the system light");
        assert_eq!(mode_after_start(false, Some(true)), Some(true));
        assert_eq!(mode_after_start(true, Some(true)), None);
        assert_eq!(mode_after_start(true, None), None, "a mode that cannot be read changes nothing");
    }

    /// A new system mode reaches the page only when it changed and the theme follows the system.
    #[test]
    fn a_new_system_mode_sends_the_theme_only_when_it_counts() {
        assert!(system_mode_sends_theme(true, false, "system"));
        assert!(system_mode_sends_theme(false, true, "system"));
        assert!(!system_mode_sends_theme(true, true, "system"), "no change");
        assert!(!system_mode_sends_theme(true, false, "dark") && !system_mode_sends_theme(false, true, "light"), "a fixed mode");
    }

    /// The system settings: dark only when they say so.
    #[test]
    fn the_system_settings_say_dark_only_when_set() {
        assert!(windows_dark(Some(0)));
        assert!(!windows_dark(Some(1)) && !windows_dark(None));
        assert!(macos_dark(Some("Dark")));
        assert!(!macos_dark(None) && !macos_dark(Some("Light")));
    }

    #[test]
    fn colours_are_read_as_bytes() {
        assert_eq!(rgb("#23201b"), Some([0x23, 0x20, 0x1b]));
        assert_eq!(rgb("23201b"), None);
        assert_eq!(rgb("#2320"), None);
    }
}
