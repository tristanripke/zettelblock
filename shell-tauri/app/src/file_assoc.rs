//! The registry entries of Windows (18.6): "Open with" and the classic
//! right-click entry "Open in Zettelblock".
//!
//! Zettelblock only adds itself to "Open with" (`OpenWithProgids` under
//! `HKCU\Software\Classes`). It never takes the default app of an extension,
//! because Windows lets only the user pick it. The right-click entry is a
//! verb under `SystemFileAssociations\<ext>\shell\Zettelblock.Open`, a fixed
//! key, so a new install takes over the entry of an earlier one. Windows 11
//! shows it under "Show more options". The top-level Windows 11
//! entry needs a signed sparse package, which the release does not build.
//!
//! `install.rs` calls these through `--register` and `--unregister`.
//! With `ZETTELBLOCK_INSTANCE` set (tests), the entries go to
//! `HKCU\Software\Zettelblock-test-<instance>\Classes`, so a test never
//! changes the entries of an installed Zettelblock.
//! Linux uses the `.desktop` file of the packages, and macOS uses the bundle.

// The registry part is Windows only. The lists stay for the tests.
#![cfg_attr(not(windows), allow(dead_code))]

use zettelblock_core::file_types::{ALL, FileKind};


/// One ProgId for each kind of file type.
pub const PROG_IDS: [(&str, &str, FileKind); 4] = [
    ("Zettelblock.Markdown", "Markdown document", FileKind::Markdown),
    ("Zettelblock.Text", "Text document", FileKind::Text),
    ("Zettelblock.Data", "Data or config file", FileKind::Data),
    ("Zettelblock.Csv", "CSV or TSV data", FileKind::Csv),
];

pub fn extensions_of(kind: FileKind) -> impl Iterator<Item = &'static str> {
    ALL.iter().filter(move |t| t.kind == kind).map(|t| t.extension)
}

/// The key under HKCU that holds the classes.
pub fn classes_root(instance: Option<&str>) -> String {
    match instance {
        Some(name) => format!(r"Software\Zettelblock-test-{name}\Classes"),
        None => r"Software\Classes".to_owned(),
    }
}

/// The key name of the classic right-click entry. Its text is the catalog key
/// native.file_assoc.open_in_zettelblock, in the language at `--register` time.
pub const VERB_KEY: &str = "Zettelblock.Open";

/// The catalog key of the name of each ProgId.
fn type_key(prog_id: &str) -> Option<&'static str> {
    match prog_id {
        "Zettelblock.Markdown" => Some("native.file_assoc.markdown_document"),
        "Zettelblock.Text" => Some("native.file_assoc.text_document"),
        "Zettelblock.Data" => Some("native.file_assoc.data_or_config_file"),
        "Zettelblock.Csv" => Some("native.file_assoc.csv_or_tsv_data"),
        _ => None,
    }
}

/// The name of a file type in the UI language (20): the catalog key of each ProgId.
/// The registry keeps the name of the language at `--register` time.
pub fn type_name(prog_id: &str, english: &str) -> String {
    type_key(prog_id).map_or_else(|| english.to_owned(), zettelblock_core::i18n::t)
}

/// All extensions of 17.2, with the dot.
pub fn all_extensions() -> Vec<&'static str> {
    ALL.iter().map(|t| t.extension).collect()
}

#[cfg(windows)]
pub(crate) use imp::{notify_shell, register, register_verb, unregister, unregister_verb};

#[cfg(windows)]
pub(crate) mod imp {
    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, WIN32_ERROR};
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_WRITE, REG_NONE, REG_OPTION_NON_VOLATILE, REG_SZ, RegCloseKey, RegCreateKeyExW, RegDeleteKeyValueW,
        RegDeleteTreeW, RegSetValueExW,
    };
    use windows::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};
    use windows::core::{HSTRING, PCWSTR};

    use super::{PROG_IDS, VERB_KEY, all_extensions, extensions_of};

    pub fn notify_shell() {
        // SAFETY: the documented call for a changed association, with no items.
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    }

    fn check(code: WIN32_ERROR, what: &str) -> Result<(), String> {
        if code.is_ok() { Ok(()) } else { Err(format!("{what}: {}", windows::core::Error::from(code.to_hresult()).message())) }
    }

    /// Creates the key (and its parents) and sets string values ("" is the default value).
    fn set_strings(path: &str, values: &[(&str, &str)]) -> Result<(), String> {
        let mut key = HKEY::default();
        // SAFETY: a valid path string and an out pointer, and the key closes below.
        let code = unsafe {
            RegCreateKeyExW(HKEY_CURRENT_USER, &HSTRING::from(path), None, PCWSTR::null(), REG_OPTION_NON_VOLATILE, KEY_WRITE, None, &mut key, None)
        };
        check(code, path)?;
        let mut result = Ok(());
        for (name, value) in values {
            let data: Vec<u8> = value.encode_utf16().chain(std::iter::once(0)).flat_map(u16::to_le_bytes).collect();
            // SAFETY: an open key and a NUL-terminated UTF-16 value.
            let code = unsafe { RegSetValueExW(key, &HSTRING::from(*name), None, REG_SZ, Some(&data)) };
            if result.is_ok() {
                result = check(code, path);
            }
        }
        // SAFETY: the key came from RegCreateKeyExW.
        let _ = unsafe { RegCloseKey(key) };
        result
    }

    /// An empty value of type REG_NONE (an OpenWithProgids entry).
    fn set_none(path: &str, name: &str) -> Result<(), String> {
        let mut key = HKEY::default();
        // SAFETY: as in set_strings.
        let code = unsafe {
            RegCreateKeyExW(HKEY_CURRENT_USER, &HSTRING::from(path), None, PCWSTR::null(), REG_OPTION_NON_VOLATILE, KEY_WRITE, None, &mut key, None)
        };
        check(code, path)?;
        // SAFETY: an open key, and no data.
        let code = unsafe { RegSetValueExW(key, &HSTRING::from(name), None, REG_NONE, None) };
        // SAFETY: the key came from RegCreateKeyExW.
        let _ = unsafe { RegCloseKey(key) };
        check(code, path)
    }

    fn delete_tree(path: &str) -> Result<(), String> {
        // SAFETY: a valid path string.
        let code = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &HSTRING::from(path)) };
        if code == ERROR_FILE_NOT_FOUND { Ok(()) } else { check(code, path) }
    }

    fn delete_value(path: &str, name: &str) -> Result<(), String> {
        // SAFETY: valid strings.
        let code = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, &HSTRING::from(path), &HSTRING::from(name)) };
        if code == ERROR_FILE_NOT_FOUND { Ok(()) } else { check(code, path) }
    }

    fn exe() -> Result<(String, String), String> {
        let path = std::env::current_exe().map_err(|e| format!("The path of the program is unknown: {}", zettelblock_core::error::io_message(&e)))?;
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).ok_or("The program has no file name.")?;
        Ok((path.to_string_lossy().into_owned(), name))
    }

    pub fn register(root: &str) -> Result<(), String> {
        let (exe, name) = exe()?;
        let command = format!("\"{exe}\" \"%1\"");
        let icon = format!("\"{exe}\",0");
        let app = format!(r"{root}\Applications\{name}");
        set_strings(&app, &[("FriendlyAppName", "Zettelblock")])?;
        set_strings(&format!(r"{app}\shell\open\command"), &[("", &command)])?;
        set_strings(&format!(r"{app}\DefaultIcon"), &[("", &icon)])?;
        let types: Vec<(&str, &str)> = PROG_IDS.iter().flat_map(|(_, _, kind)| extensions_of(*kind)).map(|e| (e, "")).collect();
        set_strings(&format!(r"{app}\SupportedTypes"), &types)?;
        for (prog_id, friendly, kind) in PROG_IDS {
            let prog = format!(r"{root}\{prog_id}");
            let friendly = super::type_name(prog_id, friendly);
            set_strings(&prog, &[("", &friendly), ("FriendlyTypeName", &friendly)])?;
            set_strings(&format!(r"{prog}\shell\open\command"), &[("", &command)])?;
            set_strings(&format!(r"{prog}\DefaultIcon"), &[("", &icon)])?;
            for ext in extensions_of(kind) {
                set_none(&format!(r"{root}\{ext}\OpenWithProgids"), prog_id)?;
            }
        }
        Ok(())
    }

    /// Removes all entries of register. It keeps the extension keys: other apps use them.
    pub fn unregister(root: &str) -> Result<(), String> {
        let (_, name) = exe()?;
        delete_tree(&format!(r"{root}\Applications\{name}"))?;
        for (prog_id, _, kind) in PROG_IDS {
            delete_tree(&format!(r"{root}\{prog_id}"))?;
            for ext in extensions_of(kind) {
                delete_value(&format!(r"{root}\{ext}\OpenWithProgids"), prog_id)?;
            }
        }
        Ok(())
    }

    /// The classic right-click entry "Open in Zettelblock" for every type of 17.2.
    pub fn register_verb(root: &str) -> Result<(), String> {
        let (exe, _) = exe()?;
        let command = format!("\"{exe}\" \"%1\"");
        let icon = format!("\"{exe}\",0");
        for ext in all_extensions() {
            let verb = format!(r"{root}\SystemFileAssociations\{ext}\shell\{VERB_KEY}");
            set_strings(&verb, &[("", &zettelblock_core::i18n::t("native.file_assoc.open_in_zettelblock")), ("Icon", &icon)])?;
            set_strings(&format!(r"{verb}\command"), &[("", &command)])?;
        }
        Ok(())
    }

    /// Removes the right-click entry (only the Zettelblock key of each type).
    pub fn unregister_verb(root: &str) -> Result<(), String> {
        for ext in all_extensions() {
            delete_tree(&format!(r"{root}\SystemFileAssociations\{ext}\shell\{VERB_KEY}"))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_extension_has_one_prog_id() {
        let mut all: Vec<&str> = PROG_IDS.iter().flat_map(|(_, _, k)| extensions_of(*k)).collect();
        assert_eq!(all.len(), ALL.len());
        all.sort();
        all.dedup();
        assert_eq!(all.len(), ALL.len());
    }

    /// The English names of the ProgId table are the catalog's, and each ProgId has its key.
    #[test]
    fn the_type_names_are_the_catalogs() {
        use zettelblock_core::i18n::{Lang, t_in};
        for (prog_id, english, _) in PROG_IDS {
            let key = type_key(prog_id).unwrap_or_else(|| panic!("{prog_id} has a key"));
            assert_eq!(t_in(Lang::En, key), english, "{prog_id}");
        }
        assert_eq!(t_in(Lang::En, "native.file_assoc.open_in_zettelblock"), "Open in Zettelblock");
    }

    #[test]
    fn test_instances_use_their_own_root() {
        assert_eq!(classes_root(None), r"Software\Classes");
        assert_eq!(classes_root(Some("assoc")), r"Software\Zettelblock-test-assoc\Classes");
    }
}
