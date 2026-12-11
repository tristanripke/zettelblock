//! The install options of Windows (ARCHITECTURE.md 18.7): `--register` with one switch for each option, and
//! `--unregister`, which removes everything that the list names.
//!
//! - `--desktop-shortcut`: `Zettelblock.lnk` on the desktop of the user.
//! - `--open-with`: "Open with" for the types of 17.2 (file_assoc).
//! - `--context-menu`: the classic right-click entry (file_assoc). Windows 11
//!   shows it under "Show more options": its top-level entry needs a signed sparse package.
//! - `--path`: the program folder in the user PATH, with a broadcast.
//! - `--agents`: the skill for the coding agents that are found (8.1).
//!
//! `--register` alone means `--open-with`. The NSIS
//! installer passes the checked options, and the portable zip takes the same
//! switches. The program writes what it added to `installed.json` next to
//! itself, and `--unregister` removes those items. Without a list it removes
//! "Open with" and the right-click entry, which it finds by name.
//!
//! With `ZETTELBLOCK_INSTANCE` set (tests), nothing reaches the real places:
//! the registry entries go under `HKCU\Software\Zettelblock-test-<instance>`
//! (also the PATH value), the shortcut is `Zettelblock (<instance>).lnk`,
//! the list is `installed-<instance>.json`, and the agent skills go to
//! `ZETTELBLOCK_AGENT_HOME` when the test sets it.

// The work is Windows only. The helpers stay for the tests on every system.
#![cfg_attr(not(windows), allow(dead_code))]

use serde::{Deserialize, Serialize};

/// The options of one `--register`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Options {
    pub desktop_shortcut: bool,
    pub open_with: bool,
    pub context_menu: bool,
    pub path: bool,
    pub agents: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Action {
    Register(Options),
    Unregister,
}

/// The action of the command line, or None (a normal start).
pub fn parse(args: &[String]) -> Option<Action> {
    let has = |s: &str| args.iter().any(|a| a == s);
    if has("--unregister") {
        return Some(Action::Unregister);
    }
    if !has("--register") {
        return None;
    }
    let mut o = Options {
        desktop_shortcut: has("--desktop-shortcut"),
        open_with: has("--open-with"),
        context_menu: has("--context-menu"),
        path: has("--path"),
        agents: has("--agents"),
    };
    if o == Options::default() {
        o.open_with = true;
    }
    Some(Action::Register(o))
}

/// What a `--register` added (`installed.json`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Installed {
    pub open_with: bool,
    pub context_menu: bool,
    /// The shortcut file.
    pub desktop_shortcut: Option<String>,
    /// The folder in the PATH.
    pub path: Option<String>,
    /// The agents whose skill Zettelblock wrote (claude, codex, opencode).
    pub agents: Vec<String>,
}

impl Installed {
    /// Adds the items of a later `--register` (a second run keeps the first items).
    pub fn merge(&mut self, other: Installed) {
        self.open_with |= other.open_with;
        self.context_menu |= other.context_menu;
        self.desktop_shortcut = other.desktop_shortcut.or(self.desktop_shortcut.take());
        self.path = other.path.or(self.path.take());
        for a in other.agents {
            if !self.agents.contains(&a) {
                self.agents.push(a);
            }
        }
    }
}

fn same_folder(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.trim().trim_end_matches(['\\', '/']).to_lowercase();
    !a.trim().is_empty() && norm(a) == norm(b)
}

/// The PATH value with the folder at the end, or None when it is there already.
pub fn path_with(value: &str, folder: &str) -> Option<String> {
    if value.split(';').any(|p| same_folder(p, folder)) {
        return None;
    }
    let base = value.trim_end_matches(';');
    Some(if base.is_empty() { folder.to_owned() } else { format!("{base};{folder}") })
}

/// The PATH value without the folder, or None when it is not there.
pub fn path_without(value: &str, folder: &str) -> Option<String> {
    let parts: Vec<&str> = value.split(';').collect();
    if !parts.iter().any(|p| same_folder(p, folder)) {
        return None;
    }
    Some(parts.into_iter().filter(|p| !same_folder(p, folder)).collect::<Vec<_>>().join(";"))
}

/// The name of the list file for the instance.
pub fn list_name(instance: Option<&str>) -> String {
    match instance {
        Some(name) => format!("installed-{name}.json"),
        None => "installed.json".to_owned(),
    }
}

/// The name of the desktop shortcut for the instance.
pub fn shortcut_name(instance: Option<&str>) -> String {
    match instance {
        Some(name) => format!("Zettelblock ({name}).lnk"),
        None => "Zettelblock.lnk".to_owned(),
    }
}

/// Handles `--register` and `--unregister`. Returns the exit code, or None
/// for a normal start.
pub fn handle_args(instance: Option<&str>) -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let action = parse(&args)?;
    #[cfg(windows)]
    {
        imp::attach_console();
        let result = match action {
            Action::Register(options) => imp::register(instance, options),
            Action::Unregister => imp::unregister(instance),
        };
        crate::file_assoc::notify_shell();
        Some(match result {
            Ok(lines) => {
                for line in lines {
                    println!("Zettelblock: {line}");
                }
                0
            }
            Err(e) => {
                println!("Zettelblock: {e}");
                1
            }
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (instance, action);
        println!("Zettelblock: --register and --unregister are for Windows. Linux packages install a .desktop file.");
        Some(1)
    }
}

#[cfg(windows)]
pub(crate) mod imp {
    use std::path::{Path, PathBuf};

    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, LPARAM, WPARAM};
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, IPersistFile};
    use windows::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_WRITE, REG_EXPAND_SZ, REG_OPTION_NON_VOLATILE, REG_VALUE_TYPE, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
        RegCloseKey, RegCreateKeyExW, RegGetValueW, RegSetValueExW,
    };
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, IShellLinkW, KF_FLAG_DEFAULT, SHGetKnownFolderPath, ShellLink};
    use windows::Win32::UI::WindowsAndMessaging::{HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE};
    use windows::core::{HSTRING, Interface, PCWSTR, w};

    use super::{Installed, Options, list_name, path_with, path_without, shortcut_name};
    use crate::file_assoc;

    /// A GUI program has no console: print to the console of the caller.
    pub fn attach_console() {
        // SAFETY: no arguments to check. It fails harmlessly without a parent console.
        let _ = unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
    }

    fn exe() -> Result<PathBuf, String> {
        std::env::current_exe().map_err(|e| format!("The path of the program is unknown: {}", zettelblock_core::error::io_message(&e)))
    }

    fn list_path(instance: Option<&str>) -> Result<PathBuf, String> {
        Ok(exe()?.parent().ok_or("The program has no folder.")?.join(list_name(instance)))
    }

    fn read_list(instance: Option<&str>) -> Option<Installed> {
        let text = std::fs::read_to_string(list_path(instance).ok()?).ok()?;
        serde_json::from_str(&text).ok()
    }

    fn write_list(instance: Option<&str>, list: &Installed) -> Result<(), String> {
        let path = list_path(instance)?;
        let text = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
        std::fs::write(&path, text).map_err(|e| format!("{}: {}", path.display(), zettelblock_core::error::io_message(&e)))
    }

    /// The key that holds the PATH value: the real one, or a test key.
    pub(crate) fn environment_key(instance: Option<&str>) -> String {
        match instance {
            Some(name) => format!(r"Software\Zettelblock-test-{name}\Environment"),
            None => "Environment".to_owned(),
        }
    }

    pub(crate) fn read_path_value(key: &str) -> Result<String, String> {
        let (key_w, name) = (HSTRING::from(key), w!("Path"));
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        let mut size = 0u32;
        // SAFETY: a size query with valid strings.
        let code = unsafe { RegGetValueW(HKEY_CURRENT_USER, &key_w, name, flags, None, None, Some(&mut size)) };
        if code == ERROR_FILE_NOT_FOUND {
            return Ok(String::new());
        }
        if code.is_err() {
            return Err(format!("Cannot read the PATH: {}", windows::core::Error::from(code.to_hresult()).message()));
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2) + 1];
        let mut kind = REG_VALUE_TYPE::default();
        // SAFETY: the buffer holds `size` bytes.
        let code = unsafe {
            RegGetValueW(HKEY_CURRENT_USER, &key_w, name, flags, Some(&mut kind), Some(buf.as_mut_ptr().cast()), Some(&mut size))
        };
        if code.is_err() {
            return Err(format!("Cannot read the PATH: {}", windows::core::Error::from(code.to_hresult()).message()));
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Ok(String::from_utf16_lossy(&buf[..len]))
    }

    /// Writes the PATH as REG_EXPAND_SZ (the type of the user PATH) and tells the
    /// running programs (Explorer) about it.
    pub(crate) fn write_path_value(key: &str, value: &str) -> Result<(), String> {
        let mut hkey = HKEY::default();
        // SAFETY: a valid path string and an out pointer, and the key closes below.
        let code = unsafe {
            RegCreateKeyExW(HKEY_CURRENT_USER, &HSTRING::from(key), None, PCWSTR::null(), REG_OPTION_NON_VOLATILE, KEY_WRITE, None, &mut hkey, None)
        };
        if code.is_err() {
            return Err(format!("Cannot write the PATH: {}", windows::core::Error::from(code.to_hresult()).message()));
        }
        let data: Vec<u8> = value.encode_utf16().chain(std::iter::once(0)).flat_map(u16::to_le_bytes).collect();
        // SAFETY: an open key and a NUL-terminated UTF-16 value.
        let code = unsafe { RegSetValueExW(hkey, w!("Path"), None, REG_EXPAND_SZ, Some(&data)) };
        // SAFETY: the key came from RegCreateKeyExW.
        let _ = unsafe { RegCloseKey(hkey) };
        if code.is_err() {
            return Err(format!("Cannot write the PATH: {}", windows::core::Error::from(code.to_hresult()).message()));
        }
        // SAFETY: the documented broadcast for a changed environment.
        unsafe {
            let _ = SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, WPARAM(0), LPARAM(w!("Environment").as_ptr() as isize), SMTO_ABORTIFHUNG, 5000, None);
        }
        Ok(())
    }

    pub(crate) fn desktop_folder() -> Result<PathBuf, String> {
        known_folder(&FOLDERID_Desktop, "the desktop")
    }

    fn known_folder(id: &windows::core::GUID, what: &str) -> Result<PathBuf, String> {
        // SAFETY: a known folder id, and the string is freed below.
        unsafe {
            let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).map_err(|e| format!("Cannot find {what}: {e}"))?;
            let path = p.to_string().map_err(|e| e.to_string());
            CoTaskMemFree(Some(p.0 as *const _));
            Ok(PathBuf::from(path?))
        }
    }

    fn create_shortcut(lnk: &Path, target: &Path) -> Result<(), String> {
        // SAFETY: COM on this thread, and the objects free themselves.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(|e| e.to_string())?;
            link.SetPath(&HSTRING::from(target.as_os_str())).map_err(|e| e.to_string())?;
            if let Some(dir) = target.parent() {
                link.SetWorkingDirectory(&HSTRING::from(dir.as_os_str())).map_err(|e| e.to_string())?;
            }
            link.SetDescription(w!("Zettelblock")).map_err(|e| e.to_string())?;
            link.SetIconLocation(&HSTRING::from(target.as_os_str()), 0).map_err(|e| e.to_string())?;
            let file: IPersistFile = link.cast().map_err(|e| e.to_string())?;
            file.Save(&HSTRING::from(lnk.as_os_str()), true).map_err(|e| format!("{}: {e}", lnk.display()))
        }
    }

    pub fn register(instance: Option<&str>, o: Options) -> Result<Vec<String>, String> {
        let exe = exe()?;
        let folder = exe.parent().ok_or("The program has no folder.")?.to_string_lossy().into_owned();
        let root = file_assoc::classes_root(instance);
        let mut added = Installed::default();
        let mut lines = Vec::new();
        if o.open_with {
            file_assoc::register(&root)?;
            added.open_with = true;
            lines.push(format!("added to \"Open with\" for {}.", file_assoc::all_extensions().join(", ")));
        }
        if o.context_menu {
            file_assoc::register_verb(&root)?;
            added.context_menu = true;
            lines.push("added \"Open in Zettelblock\" to the right-click menu (under \"Show more options\" on Windows 11).".into());
        }
        if o.desktop_shortcut {
            let lnk = desktop_folder()?.join(shortcut_name(instance));
            create_shortcut(&lnk, &exe)?;
            lines.push(format!("added the desktop shortcut {}.", lnk.display()));
            added.desktop_shortcut = Some(lnk.to_string_lossy().into_owned());
        }
        if o.path {
            let key = environment_key(instance);
            if let Some(value) = path_with(&read_path_value(&key)?, &folder) {
                write_path_value(&key, &value)?;
                lines.push(format!("added {folder} to the PATH (new terminals see it)."));
            } else {
                lines.push(format!("{folder} is in the PATH already."));
            }
            added.path = Some(folder.clone());
        }
        if o.agents {
            let info = crate::skills::agents_info();
            for agent in info["agents"].as_array().into_iter().flatten() {
                let (Some(id), true) = (agent["id"].as_str(), agent["detected"].as_bool() == Some(true)) else { continue };
                match crate::skills::connect(id, false) {
                    Ok(Some(path)) => {
                        lines.push(format!("connected {} (the skill at {path}).", agent["name"].as_str().unwrap_or(id)));
                        added.agents.push(id.to_owned());
                    }
                    Ok(None) => {}
                    Err(e) => lines.push(format!("could not connect {id}: {e}")),
                }
            }
            if added.agents.is_empty() {
                lines.push("found no coding agent to connect.".into());
            }
        }
        let mut list = read_list(instance).unwrap_or_default();
        list.merge(added);
        write_list(instance, &list)?;
        Ok(lines)
    }

    pub fn unregister(instance: Option<&str>) -> Result<Vec<String>, String> {
        let root = file_assoc::classes_root(instance);
        let mut lines = Vec::new();
        let Some(list) = read_list(instance) else {
            // No list (an older install, or a portable copy): what can be found by name.
            file_assoc::unregister(&root)?;
            file_assoc::unregister_verb(&root)?;
            lines.push("removed \"Open with\" and the right-click entry.".into());
            return Ok(lines);
        };
        if list.open_with {
            file_assoc::unregister(&root)?;
            lines.push("removed from \"Open with\".".into());
        }
        if list.context_menu {
            file_assoc::unregister_verb(&root)?;
            lines.push("removed the right-click entry.".into());
        }
        if let Some(lnk) = &list.desktop_shortcut {
            match std::fs::remove_file(lnk) {
                Ok(()) => lines.push(format!("removed the desktop shortcut {lnk}.")),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => lines.push(format!("could not remove {lnk}: {}", zettelblock_core::error::io_message(&e))),
            }
        }
        if let Some(folder) = &list.path {
            let key = environment_key(instance);
            if let Some(value) = path_without(&read_path_value(&key)?, folder) {
                write_path_value(&key, &value)?;
                lines.push(format!("removed {folder} from the PATH."));
            }
        }
        for agent in &list.agents {
            match crate::skills::connect(agent, true) {
                Ok(Some(path)) => lines.push(format!("removed the skill at {path}.")),
                Ok(None) => {}
                Err(e) => lines.push(format!("could not remove the skill of {agent}: {e}")),
            }
        }
        if let Ok(path) = list_path(instance) {
            let _ = std::fs::remove_file(path);
        }
        Ok(lines)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The LangStrings of the install options page are the catalog texts:
    /// NSIS cannot read JSON, so the template holds a copy that this checks.
    #[test]
    fn installer_strings_match_the_catalog() {
        use zettelblock_core::i18n::{Lang, t_in};
        const NSI: &str = include_str!("../installer/installer.nsi");
        let keys = [
            ("zbInstallOptions", "install_options"),
            ("zbInstallOptionsHelp", "choose_what_the_installer_adds"),
            ("zbDesktopShortcut", "create_a_desktop_shortcut"),
            ("zbOpenWith", "add_to_open_with"),
            ("zbContextMenu", "add_open_in_zettelblock"),
            ("zbPath", "add_zblock_to_path"),
            ("zbAgents", "connect_the_coding_agents"),
        ];
        for (lang, nsis_lang) in [(Lang::En, "LANG_ENGLISH"), (Lang::De, "LANG_GERMAN")] {
            for (name, key) in keys {
                let prefix = format!("LangString {name} ${{{nsis_lang}}} \"");
                let line = NSI.lines().find(|l| l.starts_with(&prefix)).unwrap_or_else(|| panic!("{prefix} is in installer.nsi"));
                let text = line[prefix.len()..].strip_suffix('"').expect("a quoted text").replace("$\\\"", "\"");
                assert_eq!(text, t_in(lang, &format!("native.installer.{key}")), "{name} for {nsis_lang}");
            }
        }
        assert!(!NSI.contains("\"Install options\" \""), "the page uses the LangStrings");
    }

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn switches() {
        assert_eq!(parse(&args(&["a.md"])), None);
        assert_eq!(parse(&args(&["--unregister"])), Some(Action::Unregister));
        // --register alone means --open-with.
        assert_eq!(parse(&args(&["--register"])), Some(Action::Register(Options { open_with: true, ..Default::default() })));
        let all = parse(&args(&["--register", "--desktop-shortcut", "--open-with", "--context-menu", "--path", "--agents"]));
        assert_eq!(all, Some(Action::Register(Options { desktop_shortcut: true, open_with: true, context_menu: true, path: true, agents: true })));
        assert_eq!(parse(&args(&["--register", "--path"])), Some(Action::Register(Options { path: true, ..Default::default() })));
    }

    #[test]
    fn path_values() {
        let folder = r"C:\Users\a\AppData\Local\Programs\Zettelblock";
        assert_eq!(path_with("", folder).as_deref(), Some(folder));
        assert_eq!(path_with(r"C:\bin;", folder), Some(format!(r"C:\bin;{folder}")));
        assert_eq!(path_with(&format!(r"C:\bin;{folder}\"), folder), None, "a trailing backslash is the same folder");
        assert_eq!(path_with(&folder.to_uppercase(), folder), None, "case does not count");
        assert_eq!(path_without(&format!(r"C:\bin;{folder};D:\x"), folder).as_deref(), Some(r"C:\bin;D:\x"));
        assert_eq!(path_without(r"C:\bin", folder), None);
        // %VARS% stay as they are: the value is read and written without expansion.
        assert_eq!(path_with(r"%USERPROFILE%\bin", folder), Some(format!(r"%USERPROFILE%\bin;{folder}")));
    }

    #[test]
    fn the_list() {
        let mut a = Installed { open_with: true, agents: vec!["claude".into()], ..Default::default() };
        a.merge(Installed { path: Some("C:\\z".into()), agents: vec!["claude".into(), "codex".into()], ..Default::default() });
        assert!(a.open_with && a.path.as_deref() == Some("C:\\z") && a.agents == ["claude", "codex"]);
        let json = serde_json::to_string(&a).unwrap();
        assert!(json.contains("\"openWith\":true") && json.contains("\"desktopShortcut\":null"));
        assert_eq!(serde_json::from_str::<Installed>("{}").unwrap(), Installed::default(), "an empty list is valid");
        assert_eq!(list_name(Some("t1")), "installed-t1.json");
        assert_eq!(shortcut_name(None), "Zettelblock.lnk");
    }
}
