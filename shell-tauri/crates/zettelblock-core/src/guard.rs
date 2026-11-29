//! The network guard for local files (ARCHITECTURE.md 11.7 and 18.3.6).
//!
//! A read of a path must never make the system connect to a network place
//! that no open document uses, because such a connection can leak the user's
//! credentials or tell a server that a document is open. The guard fails
//! closed and never connects itself.
//!
//! - Windows: drive paths and plain UNC paths only. A mapped network drive
//!   counts as a share. The guard walks the path from the root down and
//!   reads a part only after every part above it passed, so no link above a
//!   part can redirect the read. At a link it resolves the link text and
//!   checks the new path from its root again, 16 links at most.
//! - macOS and Linux: the same walk from `/`. Before it reads anything in a
//!   folder, it checks the file system of that folder with `statfs`. A
//!   network or automount file system blocks, unless an open document is on
//!   the same mount. The `statfs` check comes first, because a `stat` inside
//!   an automount folder starts the mount and thus a connection.

/// A network place that an open document may allow.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NetworkPlace {
    /// Windows: a share root such as `\\server\share\`, or the root of a
    /// mapped network drive such as `Z:\`.
    Share(String),
    /// macOS and Linux: the device ID (`st_dev`) of a folder on a network
    /// file system.
    Device(u64),
}

/// Returns true when an open document is on the network place.
pub type Allow<'a> = &'a dyn Fn(&NetworkPlace) -> bool;

/// Allows no network place.
pub fn allow_none(_: &NetworkPlace) -> bool {
    false
}

/// More links than this block the path.
const MAX_LINK_HOPS: u32 = 16;

/// True when reading the path could make the system connect to a network
/// place that no open document uses. Fails closed.
pub fn leads_to_blocked(path: &str, allow: Allow) -> bool {
    imp::leads_to_blocked(path, allow, 0)
}

/// `\\server\share\` for a UNC path, else None. Device paths (`\\?\`, `\\.\`)
/// give None. Text only. On every system, so links and tests can use it.
pub fn share_root(path: &str) -> Option<String> {
    let b = path.as_bytes();
    if !path.starts_with(r"\\") || b.len() < 5 || b[2] == b'?' || b[2] == b'.' {
        return None;
    }
    let parts: Vec<&str> = path[2..].split('\\').collect();
    if parts.len() < 3 || parts[0].is_empty() || parts[1].is_empty() {
        return None;
    }
    Some(format!(r"\\{}\{}\", parts[0], parts[1]))
}

/// A plain drive path, for example `C:\folder\file.png`. Text only.
pub fn is_drive_path(path: &str) -> bool {
    let b = path.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\'
}

/// A plain UNC path (`\\server\share`). Device forms are not UNC here.
pub fn is_unc(path: &str) -> bool {
    let b = path.as_bytes();
    path.starts_with(r"\\") && b.len() > 2 && b[2] != b'?' && b[2] != b'.'
}

/// Turns the target text of a Windows link into a drive path or a plain UNC
/// path. The UNC device forms become `\\server\share` and the drive device
/// forms become `C:\`. Every other rooted form gives None (blocked). A
/// relative target resolves against the folder of the link.
pub fn resolve_link_text(target: &str, link_path: &str) -> Option<String> {
    let target = target.replace('/', "\\");
    for prefix in [r"\??\UNC\", r"\\?\UNC\", r"\\.\UNC\"] {
        if starts_with_ci(&target, prefix) {
            return Some(format!(r"\\{}", &target[prefix.len()..]));
        }
    }
    for prefix in [r"\??\", r"\\?\", r"\\.\"] {
        if starts_with_ci(&target, prefix) {
            let rest = &target[prefix.len()..];
            return is_drive_path(rest).then(|| rest.to_owned());
        }
    }
    if is_drive_path(&target) || is_unc(&target) {
        return Some(target);
    }
    // A target that starts with "\" but is not a plain UNC path is a device
    // or root form. A target such as "D:file" (a drive with no root) is
    // unclear. Block both.
    if target.starts_with('\\') || target.as_bytes().get(1) == Some(&b':') {
        return None;
    }
    let folder = match link_path.rfind('\\') {
        Some(i) => &link_path[..i],
        None => return None,
    };
    Some(normalize_windows(&format!(r"{folder}\{target}")))
}

/// Resolves "." and ".." in a Windows path text below its root (drive or
/// share). Text only, like `Path.GetFullPath` for a rooted path.
pub fn normalize_windows(path: &str) -> String {
    let path = path.replace('/', "\\");
    let (root, rest) = if is_unc(&path) {
        match share_root(&format!(r"{}\", path.trim_end_matches('\\'))) {
            Some(share) => {
                let root = share.trim_end_matches('\\').to_owned();
                let rest = path.get(root.len()..).unwrap_or("").to_owned();
                (root, rest)
            }
            None => return path,
        }
    } else if is_drive_path(&path) {
        (path[..2].to_owned(), path[2..].to_owned())
    } else {
        return path;
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other.trim_end_matches(['.', ' '])),
        }
    }
    let mut out = root;
    if parts.is_empty() {
        out.push('\\');
    }
    for part in parts {
        out.push('\\');
        out.push_str(part);
    }
    out
}

fn starts_with_ci(text: &str, prefix: &str) -> bool {
    text.len() >= prefix.len() && text.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

#[cfg(windows)]
fn contains_ci(text: &str, part: &str) -> bool {
    text.to_ascii_lowercase().contains(&part.to_ascii_lowercase())
}

#[cfg(windows)]
mod imp {
    use std::fs;
    use std::io::ErrorKind;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::MetadataExt;

    use super::*;

    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const DRIVE_REMOTE: u32 = 4;

    fn drive_type(root: &str) -> u32 {
        let wide: Vec<u16> = std::ffi::OsStr::new(root).encode_wide().chain([0]).collect();
        // SAFETY: `wide` is a NUL-terminated UTF-16 string that lives for the call.
        unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(wide.as_ptr()) }
    }

    pub fn leads_to_blocked(path: &str, allow: Allow, hops: u32) -> bool {
        if hops > MAX_LINK_HOPS {
            return true;
        }
        let path = path.replace('/', "\\");
        if contains_ci(&path, "GLOBALROOT") || contains_ci(&path, r"\Device\") {
            return true;
        }
        let root: String;
        // True on a share or network drive that an open document uses. Contact
        // with that server is allowed, so an error there means "cannot read".
        let on_allowed_network;
        if is_unc(&path) {
            let with_slash = if path.ends_with('\\') { path.clone() } else { format!(r"{path}\") };
            match share_root(&with_slash) {
                Some(share) if allow(&NetworkPlace::Share(share.clone())) => {
                    root = share.trim_end_matches('\\').to_owned();
                    on_allowed_network = true;
                }
                _ => return true,
            }
        } else if is_drive_path(&path) {
            root = path[..3].to_owned();
            let remote = drive_type(&root) == DRIVE_REMOTE;
            if remote && !allow(&NetworkPlace::Share(root.clone())) {
                return true;
            }
            on_allowed_network = remote;
        } else {
            return true;
        }

        let full = normalize_windows(&path);
        if full.len() < root.len() {
            return true;
        }
        let parts: Vec<&str> = full[root.len()..].split('\\').filter(|p| !p.is_empty()).collect();
        let mut current = root.clone();
        for (i, part) in parts.iter().enumerate() {
            if !current.ends_with('\\') {
                current.push('\\');
            }
            current.push_str(part);
            // symlink_metadata reads the link itself and does not follow it.
            let metadata = match fs::symlink_metadata(&current) {
                Ok(m) => m,
                // The path does not exist from here on, so a read fails without following any link.
                Err(e) if e.kind() == ErrorKind::NotFound => return false,
                // Fail closed, except on an allowed share: there a read fails the same way and leaks nothing.
                Err(_) => return !on_allowed_network,
            };
            if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
                continue;
            }
            // A reparse point that is not a link (for example a cloud file) has no target.
            if !metadata.file_type().is_symlink() {
                continue;
            }
            let Ok(target) = fs::read_link(&current) else { return true };
            let Some(resolved) = resolve_link_text(&target.to_string_lossy(), &current) else { return true };
            let rest = parts[i + 1..].join("\\");
            let next = if rest.is_empty() { resolved } else { format!(r"{}\{rest}", resolved.trim_end_matches('\\')) };
            return leads_to_blocked(&next, allow, hops + 1);
        }
        false
    }
}

#[cfg(unix)]
mod imp {
    use std::fs;
    use std::io::ErrorKind;
    use std::os::unix::fs::MetadataExt;
    use std::path::{Component, Path, PathBuf};

    use super::*;

    pub fn leads_to_blocked(path: &str, allow: Allow, hops: u32) -> bool {
        if hops > MAX_LINK_HOPS || !path.starts_with('/') {
            return true;
        }
        let full = normalize_unix(Path::new(path));
        let parts: Vec<_> = full.components().filter_map(|c| match c {
            Component::Normal(p) => Some(p.to_owned()),
            _ => None,
        }).collect();
        let mut current = PathBuf::from("/");
        let mut on_allowed_network = false;
        for (i, part) in parts.iter().enumerate() {
            // Check the file system of the folder before reading anything in it.
            match is_network_folder(&current) {
                Ok(false) => {}
                Ok(true) => {
                    let Ok(metadata) = fs::symlink_metadata(&current) else { return true };
                    if !allow(&NetworkPlace::Device(metadata.dev())) {
                        return true;
                    }
                    on_allowed_network = true;
                }
                Err(_) => return !on_allowed_network,
            }
            let child = current.join(part);
            let metadata = match fs::symlink_metadata(&child) {
                Ok(m) => m,
                Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => return false,
                Err(_) => return !on_allowed_network,
            };
            if metadata.file_type().is_symlink() {
                let Ok(target) = fs::read_link(&child) else { return true };
                let resolved = if target.is_absolute() { target } else { current.join(target) };
                let mut next = resolved;
                for rest in &parts[i + 1..] {
                    next.push(rest);
                }
                let Some(next) = next.to_str() else { return true };
                return leads_to_blocked(next, allow, hops + 1);
            }
            current = child;
        }
        false
    }

    /// Resolves "." and ".." in an absolute path. Text only.
    pub fn normalize_unix(path: &Path) -> PathBuf {
        let mut out = PathBuf::from("/");
        for component in path.components() {
            match component {
                Component::Normal(p) => out.push(p),
                Component::ParentDir => {
                    out.pop();
                }
                _ => {}
            }
        }
        out
    }

    /// True when the folder is on a network or automount file system.
    #[cfg(target_os = "linux")]
    pub fn is_network_folder(folder: &Path) -> std::io::Result<bool> {
        let fs_type = statfs(folder)?.f_type as i64;
        const NETWORK: [i64; 10] = [
            0x6969,             // NFS
            0xFF53_4D42,        // CIFS
            0xFE53_4D42,        // SMB2
            0x517B,             // SMB
            0x0102_1997,        // 9P (also WSL drvfs)
            0x5346_414F,        // AFS
            0x0000_6B41_4653,   // kAFS
            0x00C3_6400,        // Ceph
            0x6573_5546,        // FUSE (sshfs, GVfs, rclone)
            0x0187,             // autofs
        ];
        Ok(NETWORK.contains(&fs_type))
    }

    /// True when the folder is on a network or automount file system.
    #[cfg(target_os = "macos")]
    pub fn is_network_folder(folder: &Path) -> std::io::Result<bool> {
        let stat = statfs(folder)?;
        let local = stat.f_flags & (libc::MNT_LOCAL as u32) != 0;
        let name: Vec<u8> = stat.f_fstypename.iter().take_while(|&&c| c != 0).map(|&c| c as u8).collect();
        Ok(!local || name == b"autofs")
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    pub fn is_network_folder(_folder: &Path) -> std::io::Result<bool> {
        Ok(true)
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn statfs(folder: &Path) -> std::io::Result<libc::statfs> {
        use std::os::unix::ffi::OsStrExt;
        let c_path = std::ffi::CString::new(folder.as_os_str().as_bytes()).map_err(|_| ErrorKind::InvalidInput)?;
        let mut stat = std::mem::MaybeUninit::<libc::statfs>::uninit();
        // SAFETY: `c_path` is NUL-terminated and `stat` is valid for writing one statfs.
        let rc = unsafe { libc::statfs(c_path.as_ptr(), stat.as_mut_ptr()) };
        if rc != 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: statfs returned 0, so it filled the struct.
        Ok(unsafe { stat.assume_init() })
    }
}

#[cfg(unix)]
pub use imp::{is_network_folder, normalize_unix};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn share_roots_and_device_forms() {
        assert_eq!(share_root(r"\\server\share\a\b.png").as_deref(), Some(r"\\server\share\"));
        assert_eq!(share_root(r"\\?\C:\x"), None);
        assert_eq!(share_root(r"\\.\pipe\x"), None);
        assert_eq!(share_root(r"\\server"), None);
    }

    #[test]
    fn link_text_forms() {
        assert_eq!(resolve_link_text(r"\??\UNC\evil\share\x.png", r"C:\a\l.png").as_deref(), Some(r"\\evil\share\x.png"));
        assert_eq!(resolve_link_text(r"\\?\C:\x\y", r"C:\a\l").as_deref(), Some(r"C:\x\y"));
        assert_eq!(resolve_link_text(r"\??\GLOBALROOT\Device\Mup\evil\share", r"C:\a\l"), None);
        assert_eq!(resolve_link_text(r"\Device\Mup\evil\share\x.png", r"C:\a\l"), None);
        assert_eq!(resolve_link_text("D:file", r"C:\a\l"), None);
        assert_eq!(resolve_link_text("//evil/share/x.png", r"C:\a\l").as_deref(), Some(r"\\evil\share\x.png"));
        assert_eq!(resolve_link_text(r"..\b\x.png", r"C:\a\l.png").as_deref(), Some(r"C:\b\x.png"));
    }

    #[test]
    fn windows_normalize() {
        assert_eq!(normalize_windows(r"C:\a\..\..\..\x.md"), r"C:\x.md");
        assert_eq!(normalize_windows(r"C:\a\.\b\"), r"C:\a\b");
        assert_eq!(normalize_windows(r"\\s\h\a\..\..\x"), r"\\s\h\x");
    }

    #[cfg(windows)]
    mod windows_guard {
        //! The "Images behind a link to a network share" checks.
        use super::super::*;
        use std::time::Instant;

        #[test]
        fn plain_and_unc_paths() {
            let dir = tempfile::tempdir().unwrap();
            let plain = dir.path().join("plain.png");
            std::fs::write(&plain, [1, 2, 3]).unwrap();
            assert!(!leads_to_blocked(plain.to_str().unwrap(), &allow_none), "a plain local image is allowed");
            assert!(leads_to_blocked(r"\\evil-host\share\x.png", &allow_none), "a UNC image path is refused");
            let allow_docs = |p: &NetworkPlace| *p == NetworkPlace::Share(r"\\fileserver\docs\".into());
            assert!(!leads_to_blocked(r"\\fileserver\docs\x.png", &allow_docs), "a UNC path on an allowed share passes");
            assert!(leads_to_blocked(r"\\?\GLOBALROOT\Device\Mup\evil-host\share\x.png", &allow_none), "a device path is refused");
            assert!(leads_to_blocked(r"\\.\pipe\x", &allow_none), "a pipe path is refused");
            assert!(leads_to_blocked("//evil-host/share/x.png", &allow_none), "a UNC path with slashes is refused");
        }

        #[test]
        fn links_to_shares() {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path();
            std::fs::create_dir(root.join("sub")).unwrap();
            let file_link = root.join("remote-file.png");
            let dir_link = root.join("remote-dir");
            let local_link = root.join("local-dir");
            if std::os::windows::fs::symlink_file(r"\\evil-host.invalid\share\x.png", &file_link).is_err() {
                eprintln!("SKIP symbolic link checks: Developer Mode or admin rights are needed");
                return;
            }
            std::os::windows::fs::symlink_dir(r"\\evil-host.invalid\share\folder", &dir_link).unwrap();
            std::os::windows::fs::symlink_dir(root.join("sub"), &local_link).unwrap();
            let start = Instant::now();
            assert!(leads_to_blocked(file_link.to_str().unwrap(), &allow_none), "a file link to a share is refused");
            assert!(leads_to_blocked(dir_link.join("a").join("x.png").to_str().unwrap(), &allow_none), "an image below a folder link to a share is refused");
            assert!(!leads_to_blocked(local_link.join("x.png").to_str().unwrap(), &allow_none), "a folder link to a local folder is allowed");
            let allow_evil = |p: &NetworkPlace| *p == NetworkPlace::Share(r"\\evil-host.invalid\share\".into());
            assert!(!leads_to_blocked(file_link.to_str().unwrap(), &allow_evil), "a link to an allowed share passes");
            for (target, name) in [
                (r"\??\GLOBALROOT\Device\Mup\evil-host.invalid\share\x.png", "NT GLOBALROOT Mup target"),
                (r"\\?\GLOBALROOT\Device\Mup\evil-host.invalid\share\x.png", "Win32 GLOBALROOT target"),
                (r"\Device\Mup\evil-host.invalid\share\x.png", "bare Device Mup target"),
                ("//evil-host.invalid/share/x.png", "UNC target with slashes"),
                (r"\??\UNC\evil-host.invalid\share\x.png", "NT UNC target"),
            ] {
                let link = root.join("bypass.png");
                let _ = std::fs::remove_file(&link);
                if std::os::windows::fs::symlink_file(target, &link).is_err() {
                    eprintln!("SKIP {name}");
                    continue;
                }
                assert!(leads_to_blocked(link.to_str().unwrap(), &allow_none), "an image link with a {name} is refused");
            }
            let deep = root.join("deep-remote");
            std::os::windows::fs::symlink_dir(r"\??\GLOBALROOT\Device\Mup\evil-host.invalid\share", &deep).unwrap();
            assert!(leads_to_blocked(deep.join("a").join("b").join("x.png").to_str().unwrap(), &allow_none), "deep below a GLOBALROOT folder link is refused");
            // No name lookup resolves a .invalid host, so a connection attempt fails at once. The
            // limit shows that no check waits on the network, with room for a busy machine.
            assert!(start.elapsed().as_millis() < 10_000, "the checks do not connect to a server ({} ms)", start.elapsed().as_millis());
        }
    }

    #[cfg(unix)]
    mod unix_guard {
        use super::super::*;

        #[test]
        fn local_paths_and_links() {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path();
            let plain = root.join("plain.png");
            std::fs::write(&plain, [1, 2, 3]).unwrap();
            if is_network_folder(root).unwrap() {
                eprintln!("SKIP: the temp folder is on a network file system");
                return;
            }
            assert!(!leads_to_blocked(plain.to_str().unwrap(), &allow_none), "a plain local image is allowed");
            assert!(!leads_to_blocked(root.join("missing").join("x.png").to_str().unwrap(), &allow_none), "a missing path is not blocked");
            assert!(leads_to_blocked("relative/x.png", &allow_none), "a relative path is refused");
            std::fs::create_dir(root.join("sub")).unwrap();
            std::os::unix::fs::symlink(root.join("sub"), root.join("local-dir")).unwrap();
            assert!(!leads_to_blocked(root.join("local-dir").join("x.png").to_str().unwrap(), &allow_none), "a link to a local folder is allowed");
            // A loop of links ends at the hop limit.
            std::os::unix::fs::symlink(root.join("loop-b"), root.join("loop-a")).unwrap();
            std::os::unix::fs::symlink(root.join("loop-a"), root.join("loop-b")).unwrap();
            assert!(leads_to_blocked(root.join("loop-a").join("x.png").to_str().unwrap(), &allow_none), "a link loop is refused");
        }

        #[cfg(target_os = "linux")]
        #[test]
        fn wsl_drive_mount_counts_as_network() {
            // In WSL, /mnt/c is drvfs over 9P: a document there allows it, else it blocks.
            let path = std::path::Path::new("/mnt/c/Windows");
            if !path.exists() {
                eprintln!("SKIP: not in WSL");
                return;
            }
            assert!(is_network_folder(std::path::Path::new("/mnt/c")).unwrap());
            assert!(leads_to_blocked("/mnt/c/Windows/x.png", &allow_none), "an image on the Windows drive is blocked without an open document there");
            let dev = std::os::unix::fs::MetadataExt::dev(&std::fs::metadata("/mnt/c").unwrap());
            let allow = move |p: &NetworkPlace| *p == NetworkPlace::Device(dev);
            assert!(!leads_to_blocked("/mnt/c/Windows/x.png", &allow), "an open document on the same mount allows it");
        }
    }
}
