//! Path identity (ARCHITECTURE.md 18.3.1).
//!
//! Windows and macOS compare paths without case and after Unicode NFC
//! normalization (macOS often gives file names in NFD). Linux compares paths
//! exactly. Use `path_key` for every map or set that is keyed by a path.

use std::path::Path;

use unicode_normalization::UnicodeNormalization;

use crate::guard;

/// The key that compares two paths on this system.
pub fn path_key(path: &str) -> String {
    if cfg!(any(windows, target_os = "macos")) {
        path.nfc().collect::<String>().to_lowercase()
    } else {
        path.to_owned()
    }
}

/// True when two path texts name the same path on this system. This compares
/// text only and does not check the file system.
pub fn same_path(a: &str, b: &str) -> bool {
    a == b || path_key(a) == path_key(b)
}

/// The full path with "." and ".." resolved, as text. None for a path that
/// is not rooted.
pub fn full_path(path: &str) -> Option<String> {
    if cfg!(windows) {
        let path = path.replace('/', "\\");
        (guard::is_drive_path(&path) || path.starts_with(r"\\")).then(|| {
            if guard::is_unc(&path) && guard::share_root(&format!(r"{}\", path.trim_end_matches('\\'))).is_some() {
                guard::normalize_windows(&path)
            } else if guard::is_drive_path(&path) {
                guard::normalize_windows(&path)
            } else {
                path
            }
        })
    } else {
        #[cfg(unix)]
        {
            path.starts_with('/').then(|| guard::normalize_unix(Path::new(path)).to_string_lossy().into_owned())
        }
        #[cfg(not(unix))]
        {
            None
        }
    }
}

/// The full path of a path given on a command line: a relative path starts at `base`,
/// the working folder. Then as `full_path`, so "." and ".." are resolved and links are
/// not. The app and zblock give every path they get from a caller this form.
pub fn full_path_from(base: &Path, path: &str) -> Option<String> {
    full_path(&base.join(path).to_string_lossy())
}

/// True when `c` separates path parts on this system.
pub fn is_separator(c: char) -> bool {
    c == '/' || (cfg!(windows) && c == '\\')
}

/// The file name of a path: the text after the last separator.
pub fn file_name(path: &str) -> &str {
    match path.rfind(is_separator) {
        Some(i) => &path[i + 1..],
        None => path,
    }
}

/// The extension of a path with the dot, as .NET `Path.GetExtension` gives it:
/// the text from the last dot of the file name, "" when the name ends with a
/// dot or has no dot. ".gitignore" gives ".gitignore".
pub fn extension(path: &str) -> &str {
    let name = file_name(path);
    match name.rfind('.') {
        Some(i) if i + 1 < name.len() => &name[i..],
        _ => "",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A path from a command line: relative to the working folder, "." and ".." resolved,
    /// a full path as it is.
    #[test]
    fn a_path_of_a_caller_is_full() {
        let (base, other) = if cfg!(windows) { (r"C:\work\notes", r"D:\x\a.md") } else { ("/work/notes", "/x/a.md") };
        let sep = std::path::MAIN_SEPARATOR;
        let base = Path::new(base);
        assert_eq!(full_path_from(base, "a.md").unwrap(), format!("{}{sep}a.md", base.display()));
        assert_eq!(full_path_from(base, &format!("..{sep}b{sep}.{sep}c.md")).unwrap(), format!("{}{sep}b{sep}c.md", base.parent().unwrap().display()));
        assert_eq!(full_path_from(base, other).unwrap(), other);
        assert_eq!(full_path_from(Path::new(""), "a.md"), None, "no working folder: no full path");
    }

    #[test]
    fn extension_follows_dotnet() {
        assert_eq!(extension("a.md"), ".md");
        assert_eq!(extension("dir.x/file"), "");
        assert_eq!(extension("x."), "");
        assert_eq!(extension(".gitignore"), ".gitignore");
        assert_eq!(extension("Makefile"), "");
    }

    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn keys_ignore_case_and_normalization() {
        // "ü" as one code point (NFC) and as u + combining diaeresis (NFD).
        assert!(same_path("/Notes/\u{00FC}ber.md", "/notes/u\u{0308}BER.MD"));
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    #[test]
    fn keys_are_exact_on_linux() {
        assert!(!same_path("/notes/a.md", "/Notes/a.md"));
        assert!(same_path("/notes/a.md", "/notes/a.md"));
    }
}
