//! Updates (ARCHITECTURE.md 18.8): the rules that do not need
//! the network or Tauri, so they have unit tests.
//!
//! - When the Shell may contact the update server, from the setting `updateMode`.
//! - Whether this copy can install an update itself (`canInstall`), from how it
//!   was installed.
//! - The store of a downloaded update, beside settings.json: in Automatic mode the
//!   app downloads in the background and installs only at the next start, so the
//!   verified file and its manifest wait on disk until then. The install checks the
//!   signature of the file again, so a changed file on disk is never installed.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MANUAL: &str = "manual";
pub const NOTIFY: &str = "notify";
pub const AUTOMATIC: &str = "automatic";

/// The page the app links when it cannot install itself (zip, .deb, .rpm).
pub const DOWNLOAD_PAGE: &str = "https://zettelblock.app/#download";

/// How long the app waits between two checks in Notify and Automatic mode.
pub const CHECK_INTERVAL: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// The app checks by itself, at start and once a day, only in Notify and Automatic
/// mode. Before the first-start answer (None) and in Manual mode, only the user's
/// "Check for updates" contacts the server.
pub fn checks_by_itself(mode: Option<&str>) -> bool {
    matches!(mode, Some(NOTIFY) | Some(AUTOMATIC))
}

/// Automatic mode downloads a found update in the background and installs it at the
/// next start. The other modes wait for the user.
pub fn downloads_by_itself(mode: Option<&str>) -> bool {
    mode == Some(AUTOMATIC)
}

/// A change of the mode that starts a check at once: the first-start answer, or a
/// switch from Manual, to a mode that checks by itself.
pub fn check_after_mode_change(before: Option<&str>, after: Option<&str>) -> bool {
    checks_by_itself(after) && !checks_by_itself(before)
}

/// How this copy of Zettelblock was installed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InstallKind {
    /// The Windows installer (NSIS): the uninstaller is next to the program.
    WindowsInstaller,
    /// The Windows portable zip: no uninstaller next to the program.
    WindowsPortable,
    /// A macOS app bundle in a folder that the user can write.
    MacApp,
    /// A macOS app bundle that the user cannot replace (a read-only disk image,
    /// App Translocation, or a folder of another user).
    MacReadOnly,
    /// The Linux AppImage: it replaces its own file.
    AppImage,
    /// A Linux package (.deb, .rpm) or any other Linux program: the package manager owns it.
    LinuxPackage,
    /// A development build (cargo run, tests).
    Development,
}

impl InstallKind {
    /// The app installs updates itself. Else it only shows "available" and a link.
    pub fn can_install(self) -> bool {
        matches!(self, InstallKind::WindowsInstaller | InstallKind::MacApp | InstallKind::AppImage)
    }

    pub fn name(self) -> &'static str {
        match self {
            InstallKind::WindowsInstaller => "windows-installer",
            InstallKind::WindowsPortable => "windows-portable",
            InstallKind::MacApp => "mac-app",
            InstallKind::MacReadOnly => "mac-read-only",
            InstallKind::AppImage => "appimage",
            InstallKind::LinuxPackage => "linux-package",
            InstallKind::Development => "development",
        }
    }
}

/// What the install kind depends on, so the decision has tests.
#[derive(Clone, Debug, Default)]
pub struct InstallFacts {
    pub os: &'static str,
    pub debug_build: bool,
    /// `uninstall.exe` is next to the program (Windows).
    pub uninstaller_next_to_exe: bool,
    /// The program is inside `<name>.app/Contents/MacOS` (macOS).
    pub inside_app_bundle: bool,
    /// The folder that holds the `.app` can be written (macOS).
    pub app_folder_writable: bool,
    /// The path of the program holds `/AppTranslocation/` or starts with `/Volumes/` (macOS).
    pub app_on_read_only_place: bool,
    /// The environment variable `APPIMAGE` names an existing file (Linux).
    pub appimage: bool,
}

pub fn install_kind(f: &InstallFacts) -> InstallKind {
    if f.debug_build {
        return InstallKind::Development;
    }
    match f.os {
        "windows" if f.uninstaller_next_to_exe => InstallKind::WindowsInstaller,
        "windows" => InstallKind::WindowsPortable,
        "macos" if f.inside_app_bundle && f.app_folder_writable && !f.app_on_read_only_place => InstallKind::MacApp,
        "macos" => InstallKind::MacReadOnly,
        _ if f.appimage => InstallKind::AppImage,
        _ => InstallKind::LinuxPackage,
    }
}

/// The manifest of a downloaded update: the version, and the raw `latest.json` that
/// the plugin restores the update from at the next start.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PendingUpdate {
    pub version: String,
    pub raw_json: Value,
}

/// The folder `update` beside settings.json, for this instance.
#[derive(Clone, Debug)]
pub struct PendingStore {
    dir: PathBuf,
}

impl PendingStore {
    pub fn beside(settings_file: &Path) -> Self {
        Self { dir: settings_file.with_file_name("update") }
    }

    fn manifest(&self) -> PathBuf {
        self.dir.join("pending.json")
    }

    fn package(&self) -> PathBuf {
        self.dir.join("pending.bin")
    }

    fn make_folder(&self) -> io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
            if let Some(parent) = self.dir.parent() {
                fs::create_dir_all(parent)?;
            }
            match fs::DirBuilder::new().mode(0o700).create(&self.dir) {
                Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
                _ => {}
            }
            fs::set_permissions(&self.dir, fs::Permissions::from_mode(0o700))
        }
        #[cfg(not(unix))]
        fs::create_dir_all(&self.dir)
    }

    fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
        let temp = path.with_extension("tmp");
        let mut options = fs::OpenOptions::new();
        options.create(true).truncate(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    }

    /// Stores a downloaded, verified update. The package first, the manifest last:
    /// a manifest names only a complete package.
    pub fn save(&self, pending: &PendingUpdate, package: &[u8]) -> io::Result<()> {
        self.make_folder()?;
        let _ = fs::remove_file(self.manifest());
        Self::write_atomic(&self.package(), package)?;
        Self::write_atomic(&self.manifest(), &serde_json::to_vec(pending).map_err(io::Error::other)?)
    }

    /// The stored update, or None. A manifest that cannot be read counts as none.
    pub fn load(&self) -> Option<(PendingUpdate, Vec<u8>)> {
        let manifest: PendingUpdate = serde_json::from_slice(&fs::read(self.manifest()).ok()?).ok()?;
        let package = fs::read(self.package()).ok()?;
        Some((manifest, package))
    }

    /// The version of the stored update, without reading the package.
    pub fn version(&self) -> Option<String> {
        let manifest: PendingUpdate = serde_json::from_slice(&fs::read(self.manifest()).ok()?).ok()?;
        Some(manifest.version)
    }

    /// Deletes the stored update. Gone is fine.
    pub fn clear(&self) {
        for path in [self.manifest(), self.package(), self.manifest().with_extension("tmp"), self.package().with_extension("tmp")] {
            let _ = fs::remove_file(path);
        }
    }
}

/// True when `newer` is a higher version than `current` (semantic versions, and a
/// version that does not parse is never newer).
pub fn is_newer(newer: &str, current: &str) -> bool {
    match (semver::Version::parse(newer), semver::Version::parse(current)) {
        (Ok(n), Ok(c)) => n > c,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_notify_and_automatic_check_by_themselves() {
        assert!(!checks_by_itself(None), "before the first-start answer: no contact");
        assert!(!checks_by_itself(Some(MANUAL)));
        assert!(checks_by_itself(Some(NOTIFY)));
        assert!(checks_by_itself(Some(AUTOMATIC)));
        assert!(!checks_by_itself(Some("weekly")), "an unknown mode never checks");
        assert!(downloads_by_itself(Some(AUTOMATIC)) && !downloads_by_itself(Some(NOTIFY)) && !downloads_by_itself(None));
    }

    #[test]
    fn the_first_start_answer_starts_a_check() {
        assert!(check_after_mode_change(None, Some(AUTOMATIC)));
        assert!(check_after_mode_change(None, Some(NOTIFY)));
        assert!(check_after_mode_change(Some(MANUAL), Some(NOTIFY)));
        assert!(!check_after_mode_change(None, Some(MANUAL)), "Manual waits for the user");
        assert!(!check_after_mode_change(Some(NOTIFY), Some(AUTOMATIC)), "it already checks");
        assert!(!check_after_mode_change(Some(AUTOMATIC), Some(MANUAL)));
    }

    #[test]
    fn install_kinds() {
        let windows = InstallFacts { os: "windows", uninstaller_next_to_exe: true, ..Default::default() };
        assert_eq!(install_kind(&windows), InstallKind::WindowsInstaller);
        assert_eq!(install_kind(&InstallFacts { uninstaller_next_to_exe: false, ..windows.clone() }), InstallKind::WindowsPortable);
        let mac = InstallFacts { os: "macos", inside_app_bundle: true, app_folder_writable: true, ..Default::default() };
        assert_eq!(install_kind(&mac), InstallKind::MacApp);
        assert_eq!(install_kind(&InstallFacts { app_folder_writable: false, ..mac.clone() }), InstallKind::MacReadOnly);
        assert_eq!(install_kind(&InstallFacts { app_on_read_only_place: true, ..mac.clone() }), InstallKind::MacReadOnly, "a disk image or App Translocation");
        assert_eq!(install_kind(&InstallFacts { os: "linux", appimage: true, ..Default::default() }), InstallKind::AppImage);
        assert_eq!(install_kind(&InstallFacts { os: "linux", ..Default::default() }), InstallKind::LinuxPackage);
        assert_eq!(install_kind(&InstallFacts { debug_build: true, ..windows }), InstallKind::Development);
        let can: Vec<bool> = [InstallKind::WindowsInstaller, InstallKind::MacApp, InstallKind::AppImage, InstallKind::WindowsPortable, InstallKind::MacReadOnly, InstallKind::LinuxPackage, InstallKind::Development]
            .iter()
            .map(|k| k.can_install())
            .collect();
        assert_eq!(can, [true, true, true, false, false, false, false], ".deb and .rpm never install");
    }

    #[test]
    fn a_stored_update_survives_and_a_half_write_counts_as_none() {
        let dir = tempfile::tempdir().unwrap();
        let store = PendingStore::beside(&dir.path().join("settings.json"));
        assert!(store.load().is_none());
        let pending = PendingUpdate { version: "1.2.0".into(), raw_json: json!({ "version": "1.2.0" }) };
        store.save(&pending, b"package bytes").unwrap();
        assert_eq!(store.load(), Some((pending.clone(), b"package bytes".to_vec())));
        assert_eq!(store.version().as_deref(), Some("1.2.0"));
        // A crash between the package and the manifest: no manifest, so nothing.
        fs::remove_file(dir.path().join("update").join("pending.json")).unwrap();
        assert!(store.load().is_none());
        store.save(&pending, b"x").unwrap();
        store.clear();
        assert!(store.load().is_none() && store.version().is_none());
    }

    #[test]
    fn versions() {
        assert!(is_newer("0.2.0", "0.1.0"));
        assert!(is_newer("1.0.0", "1.0.0-beta.2"));
        assert!(!is_newer("0.1.0", "0.1.0"));
        assert!(!is_newer("0.0.9", "0.1.0"));
        assert!(!is_newer("nonsense", "0.1.0"));
    }
}
