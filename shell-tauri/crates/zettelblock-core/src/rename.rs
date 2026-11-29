//! Rename (ARCHITECTURE.md 14.2 and 18.3.2). A rename never replaces
//! a file.
//!
//! The name rules are the same on every system, so a name also works when
//! the file goes to Windows (for example through a sync folder).

use std::io;
use std::path::Path;

use crate::error::ShellError;
use crate::i18n::keyed_error as refused;
use crate::paths::{extension, path_key};

const RESERVED_NAMES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4",
    "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Checks a file name that the user typed and adds the extension when it
/// has none (`extension` with the dot, for example ".md"). The error is a
/// short reason for the user, from the catalog, with its key.
pub fn make_file_name(name: &str, extension_of_file: &str) -> Result<String, ShellError> {
    let mut name = name.trim().to_owned();
    if name.is_empty() {
        return Err(refused("native.rename.the_name_is_empty", vec![]));
    }
    if name.contains(['\\', '/']) {
        return Err(refused("native.rename.give_a_file_name_not", vec![]));
    }
    if name.chars().any(|c| (c as u32) < 32 || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|')) {
        return Err(refused("native.rename.file_names_cannot_contain", vec![]));
    }
    if name == "." || name == ".." || name.ends_with('.') {
        return Err(refused("native.rename.the_name_cannot_end_with", vec![]));
    }
    if extension(&name).is_empty() {
        name.push_str(if extension_of_file.is_empty() { ".md" } else { extension_of_file });
    }
    let stem = name.split('.').next().unwrap_or("").trim_end();
    if RESERVED_NAMES.iter().any(|r| r.eq_ignore_ascii_case(stem)) {
        return Err(refused("native.rename.windows_does_not_allow_x", vec![("stem", stem.to_owned())]));
    }
    if name.len() > 255 {
        return Err(refused("native.rename.the_name_is_too_long", vec![]));
    }
    Ok(name)
}

/// True when two paths differ only in the case of letters on a system whose
/// file names ignore case (Windows and macOS).
pub fn is_case_only(from: &str, to: &str) -> bool {
    from != to && path_key(from) == path_key(to) && cfg!(any(windows, target_os = "macos"))
}

/// Moves a file to a new name that must not exist. A rename that changes
/// only the case is allowed on Windows and macOS. Errors with
/// `AlreadyExists` when the target exists.
pub fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    if is_case_only(&from.to_string_lossy(), &to.to_string_lossy()) {
        return std::fs::rename(from, to);
    }
    imp::rename_no_replace(from, to)
}

#[cfg(windows)]
mod imp {
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain([0]).collect()
    }

    pub fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
        let (from, to) = (wide(from), wide(to));
        // No MOVEFILE_REPLACE_EXISTING: the move fails when the target exists.
        // SAFETY: both strings are NUL-terminated and live for the call.
        if unsafe { windows_sys::Win32::Storage::FileSystem::MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
            let error = io::Error::last_os_error();
            // ERROR_FILE_EXISTS, ERROR_ALREADY_EXISTS
            return Err(if matches!(error.raw_os_error(), Some(80 | 183)) { io::Error::from(io::ErrorKind::AlreadyExists) } else { error });
        }
        Ok(())
    }
}

#[cfg(unix)]
mod imp {
    use std::ffi::CString;
    use std::io;
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    fn c(path: &Path) -> io::Result<CString> {
        CString::new(path.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))
    }

    pub fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
        let (cf, ct) = (c(from)?, c(to)?);
        #[cfg(target_os = "linux")]
        // SAFETY: valid NUL-terminated paths relative to the current folder.
        let rc = unsafe { libc::renameat2(libc::AT_FDCWD, cf.as_ptr(), libc::AT_FDCWD, ct.as_ptr(), libc::RENAME_NOREPLACE) };
        #[cfg(target_os = "macos")]
        // SAFETY: valid NUL-terminated paths.
        let rc = unsafe { libc::renamex_np(cf.as_ptr(), ct.as_ptr(), libc::RENAME_EXCL) };
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        let rc: i32 = { let _ = (&cf, &ct); -1 };
        if rc == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::EEXIST) => Err(io::Error::from(io::ErrorKind::AlreadyExists)),
            // A file system without the no-replace rename (for example 9P or some
            // FUSE file systems): a hard link fails when the target exists.
            Some(libc::EINVAL | libc::ENOSYS | libc::ENOTSUP) | None => {
                std::fs::hard_link(from, to)?;
                std::fs::remove_file(from)
            }
            _ => Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    //! The "File names for rename" checks.
    use super::*;

    fn name(n: &str, ext: &str) -> Option<String> {
        make_file_name(n, ext).ok()
    }

    /// Each refused name has the approved English and its catalog key, and the page shows it in
    /// the user's language from that key.
    #[test]
    fn a_refused_name_has_its_text_and_its_key() {
        let cases = [
            (" ", "The name is empty.", "native.rename.the_name_is_empty"),
            ("a/b", "Give a file name, not a path.", "native.rename.give_a_file_name_not"),
            ("a?b", "File names cannot contain \\\u{a0}/\u{a0}:\u{a0}*\u{a0}?\u{a0}\"\u{a0}<\u{a0}>\u{a0}|", "native.rename.file_names_cannot_contain"),
            ("a.", "The name cannot end with a dot.", "native.rename.the_name_cannot_end_with"),
            ("con", "Windows does not allow the name con.", "native.rename.windows_does_not_allow_x"),
        ];
        for (typed, english, key) in cases {
            let e = make_file_name(typed, ".md").unwrap_err();
            assert_eq!((e.message.as_str(), e.key), (english, Some(key)), "{typed:?}");
        }
        let long = make_file_name(&"a".repeat(300), ".md").unwrap_err();
        assert_eq!((long.message.as_str(), long.key), ("The name is too long.", Some("native.rename.the_name_is_too_long")));
        let reserved = make_file_name("con", ".md").unwrap_err();
        assert_eq!(crate::i18n::localize_error_in(crate::i18n::Lang::De, &reserved), "Windows erlaubt den Namen con nicht.");
    }

    #[test]
    fn file_names() {
        assert_eq!(name("notes", ".md").as_deref(), Some("notes.md"));
        assert_eq!(name("notes", ".markdown").as_deref(), Some("notes.markdown"));
        assert_eq!(name("notes.txt", ".md").as_deref(), Some("notes.txt"));
        assert_eq!(name("notes", ".txt").as_deref(), Some("notes.txt"));
        assert_eq!(name("notes", "").as_deref(), Some("notes.md"));
        for bad in ["a/b", r"a\b", "..", "a:b", "a?", "CON", "nul.md", "x.", "  "] {
            assert!(name(bad, ".md").is_none(), "{bad:?} is refused");
        }
    }

    #[test]
    fn rename_never_replaces() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (dir.path().join("a.md"), dir.path().join("b.md"));
        std::fs::write(&a, "a").unwrap();
        std::fs::write(&b, "b").unwrap();
        assert_eq!(rename_no_replace(&a, &b).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read_to_string(&b).unwrap(), "b", "the target stays");
        let c = dir.path().join("c.md");
        rename_no_replace(&a, &c).unwrap();
        assert!(!a.exists() && std::fs::read_to_string(&c).unwrap() == "a");
        if cfg!(any(windows, target_os = "macos")) {
            let upper = dir.path().join("C.md");
            rename_no_replace(&c, &upper).unwrap();
            let names: Vec<String> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
            assert!(names.contains(&"C.md".to_owned()), "a case-only rename works: {names:?}");
        }
    }
}
