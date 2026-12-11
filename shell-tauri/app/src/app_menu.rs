//! "Add to the applications menu" for the Linux AppImage (18.6).
//!
//! An AppImage installs nothing, so the desktop has no menu entry and no
//! "Open with" for it. The page offers the entry through
//! `shellCall appMenu { action: "status" | "add" | "remove" }`:
//! - status: `{ available, added, path }`. `available` is true only in an
//!   AppImage (the runtime sets `APPIMAGE`).
//! - add: writes `~/.local/share/applications/app.zettelblock.desktop` (with the
//!   MIME types of 18.6) and the 256 px icon in the hicolor theme.
//! - remove: deletes both, only when Zettelblock wrote them.
//!
//! At start, an own entry with an old AppImage path (the file moved) gets the
//! new path. The page sends no paths: the Shell writes only these two files.
//! Other systems and the .deb and .rpm packages: available false.

use serde_json::Value;
use zettelblock_core::error::ShellError;
use zettelblock_core::i18n::keyed_error;

/// The errors that Settings shows for the entry, by catalog key, so they show in the user's
/// language. They exist on every system, so their tests run everywhere.
#[cfg_attr(target_os = "linux", allow(dead_code))]
fn only_for_the_appimage() -> ShellError {
    keyed_error("native.app_menu.the_applications_menu_entry_is", vec![])
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn home_unknown() -> ShellError {
    keyed_error("native.app_menu.the_home_folder_is_unknown", vec![])
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn not_an_appimage() -> ShellError {
    keyed_error("native.app_menu.zettelblock_does_not_run_as", vec![])
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn not_ours(path: &str) -> ShellError {
    keyed_error("native.app_menu.x_exists_and_was_not", vec![("", path.to_owned())])
}

/// The appMenu shell call.
pub fn call(action: &str) -> Result<Value, ShellError> {
    #[cfg(target_os = "linux")]
    return imp::call(action);
    #[cfg(not(target_os = "linux"))]
    match action {
        "status" => Ok(serde_json::json!({ "available": false, "added": false, "path": Value::Null })),
        "add" | "remove" => Err(only_for_the_appimage()),
        other => Err(format!("Unknown appMenu action \"{other}\".").into()),
    }
}

/// At start: moves an own entry to the current AppImage path.
pub fn refresh() {
    #[cfg(target_os = "linux")]
    imp::refresh();
}

#[cfg(target_os = "linux")]
mod imp {
    use std::fs;
    use std::path::{Path, PathBuf};

    use serde_json::{Value, json};
    use zettelblock_core::desktop::{DESKTOP_ID, DESKTOP_MARKER, desktop_entry, desktop_entry_exec};
    use zettelblock_core::error::ShellError;

    use super::{home_unknown, not_an_appimage, not_ours};

    /// The 256 px icon of the app.
    const ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");

    /// The path of the running AppImage, from the AppImage runtime.
    fn appimage() -> Option<PathBuf> {
        let path = PathBuf::from(std::env::var_os("APPIMAGE")?);
        (path.is_absolute() && path.is_file()).then_some(path)
    }

    fn data_home() -> Option<PathBuf> {
        std::env::var_os("XDG_DATA_HOME")
            .filter(|d| !d.is_empty())
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| Path::new(&h).join(".local").join("share")))
    }

    fn entry_path() -> Option<PathBuf> {
        Some(data_home()?.join("applications").join(format!("{DESKTOP_ID}.desktop")))
    }

    fn icon_path() -> Option<PathBuf> {
        Some(data_home()?.join("icons").join("hicolor").join("256x256").join("apps").join(format!("{DESKTOP_ID}.png")))
    }

    /// The text of our own entry, or None (no file, or a file of someone else).
    fn own_entry(path: &Path) -> Option<String> {
        fs::read_to_string(path).ok().filter(|t| t.lines().any(|l| l.trim() == DESKTOP_MARKER))
    }

    fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| zettelblock_core::error::io_message(&e))?;
        }
        let temp = path.with_extension("tmp");
        fs::write(&temp, data).map_err(|e| zettelblock_core::error::io_message(&e))?;
        fs::rename(&temp, path).map_err(|e| zettelblock_core::error::io_message(&e))
    }

    /// Lets the desktop see the change at once, where the tool exists.
    fn update_database(dir: &Path) {
        let _ = std::process::Command::new("update-desktop-database").arg(dir).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
    }

    pub fn call(action: &str) -> Result<Value, ShellError> {
        let entry = entry_path().ok_or_else(home_unknown)?;
        let icon = icon_path().ok_or_else(home_unknown)?;
        match action {
            "status" => Ok(json!({
                "available": appimage().is_some(),
                "added": own_entry(&entry).is_some(),
                "path": entry.to_string_lossy(),
            })),
            "add" => {
                let app = appimage().ok_or_else(not_an_appimage)?;
                if entry.exists() && own_entry(&entry).is_none() {
                    return Err(not_ours(&entry.display().to_string()));
                }
                write_atomic(&icon, ICON)?;
                write_atomic(&entry, desktop_entry(&app.to_string_lossy()).as_bytes())?;
                if let Some(dir) = entry.parent() {
                    update_database(dir);
                }
                Ok(json!({ "added": true, "path": entry.to_string_lossy() }))
            }
            "remove" => {
                if own_entry(&entry).is_some() {
                    fs::remove_file(&entry).map_err(|e| zettelblock_core::error::io_message(&e))?;
                    let _ = fs::remove_file(&icon);
                    if let Some(dir) = entry.parent() {
                        update_database(dir);
                    }
                }
                Ok(json!({ "added": false, "path": entry.to_string_lossy() }))
            }
            other => Err(format!("Unknown appMenu action \"{other}\".").into()),
        }
    }

    pub fn refresh() {
        let (Some(app), Some(entry)) = (appimage(), entry_path()) else { return };
        let Some(text) = own_entry(&entry) else { return };
        let app = app.to_string_lossy().into_owned();
        if desktop_entry_exec(&text).as_deref() != Some(app.as_str()) {
            match write_atomic(&entry, desktop_entry(&app).as_bytes()) {
                Ok(()) => log::info!("The menu entry now starts {app}."),
                Err(e) => log::warn!("Cannot update the menu entry: {e}"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zettelblock_core::i18n::{Lang, localize_error_in, t_in};

    /// Each error keeps the English it had, carries its key, and shows the German of that key.
    #[test]
    fn the_errors_keep_their_words_and_show_in_german_by_key() {
        let cases = [
            (only_for_the_appimage(), "The applications menu entry is for the Linux AppImage."),
            (home_unknown(), "The home folder is unknown."),
            (not_an_appimage(), "Zettelblock does not run as an AppImage. The .deb and .rpm packages add the menu entry themselves."),
            (not_ours("/h/app.desktop"), "/h/app.desktop exists and was not written by Zettelblock. Remove or rename it first."),
        ];
        for (e, english) in cases {
            let key = e.key.expect("a key");
            assert_eq!(e.message, english);
            let german = localize_error_in(Lang::De, &e);
            assert!(german != english && german.starts_with(t_in(Lang::De, key).split('{').next().unwrap()), "{german}");
        }
        assert!(localize_error_in(Lang::De, &not_ours("/h/app.desktop")).contains("/h/app.desktop"));
    }
}
