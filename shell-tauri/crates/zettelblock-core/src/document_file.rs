//! Reads and writes document files (ARCHITECTURE.md 3.1, 3.2, and 18.3.1).
//!
//! The editor always gets text with LF line endings. The file keeps its
//! encoding, its byte order mark, and its line ending on the next write.

use std::borrow::Cow;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::thread;
use std::time::Duration;

use encoding_rs::Encoding;

/// More tries after a sharing or lock violation, and the time between them.
const ATTEMPTS: u32 = 10;
const RETRY_DELAY: Duration = Duration::from_millis(50);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineEnding {
    Lf,
    CrLf,
}

/// The text encoding of a file on disk.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextEncoding {
    Utf8,
    Utf16Le,
    Utf16Be,
    /// A legacy single-byte or multi-byte code page (for example windows-1252).
    Legacy(&'static Encoding),
}

/// The encoding, the byte order mark, and the line ending of a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileFormat {
    pub encoding: TextEncoding,
    pub has_bom: bool,
    pub line_ending: LineEnding,
}

impl FileFormat {
    /// The format of a new file: UTF-8 without BOM, LF.
    pub const NEW_FILE: FileFormat =
        FileFormat { encoding: TextEncoding::Utf8, has_bom: false, line_ending: LineEnding::Lf };
}

/// A decoded file: text with LF line endings, and the format to write it back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileContent {
    pub text: String,
    pub format: FileFormat,
}

/// The largest file that Zettelblock reads as a document. A larger one would freeze the
/// app, or end it with an out-of-memory error.
pub const OPEN_LIMIT: u64 = 50 * 1024 * 1024;

/// A file that `read` refuses: larger than `OPEN_LIMIT`, or not text that the decode keeps
/// byte for byte. Its text names the file for the user: the English of its catalog key,
/// `native.shell.x_is_y_mb` or `native.shell.x_is_not_a_text_file`, with its values.
#[derive(Debug)]
pub struct Refused {
    pub too_large: bool,
    name: String,
    /// The size in MB, for a file that is too large.
    size_mb: Option<u64>,
}

impl Refused {
    /// The catalog key of the message.
    pub fn key(&self) -> &'static str {
        if self.too_large { "native.shell.x_is_y_mb" } else { "native.shell.x_is_not_a_text_file" }
    }

    /// The values of the message's placeholders.
    pub fn values(&self) -> Vec<(&'static str, String)> {
        let mut values = vec![("name", self.name.clone())];
        if let Some(size) = self.size_mb {
            values.push(("size", size.to_string()));
        }
        values
    }
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let values = self.values();
        let pairs: Vec<(&str, &str)> = values.iter().map(|(name, value)| (*name, value.as_str())).collect();
        f.write_str(&crate::i18n::fill(&crate::i18n::t_in(crate::i18n::Lang::En, self.key()), &pairs))
    }
}

impl std::error::Error for Refused {}

fn refused(path: &Path, too_large: Option<u64>) -> io::Error {
    let name = path.file_name().map_or_else(|| path.to_string_lossy(), |n| n.to_string_lossy()).into_owned();
    let size_mb = too_large.map(|size| size.div_ceil(1024 * 1024));
    io::Error::new(io::ErrorKind::InvalidData, Refused { too_large: too_large.is_some(), name, size_mb })
}

/// The refusal of `read`, if the error is one.
pub fn refusal(error: &io::Error) -> Option<&Refused> {
    error.get_ref().and_then(|inner| inner.downcast_ref::<Refused>())
}

/// Reads a file. Tries again while another program locks it. Refuses a file that is too
/// large or not text (`Refused`), so that no write can later change bytes that the user
/// never saw.
pub fn read(path: &Path) -> io::Result<FileContent> {
    with_retries(|| {
        let file = File::open(path)?;
        let size = file.metadata()?.len();
        if size > OPEN_LIMIT {
            return Err(refused(path, Some(size)));
        }
        let mut bytes = Vec::with_capacity(size as usize);
        // The file can grow during the read: read one byte past the limit at most.
        file.take(OPEN_LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > OPEN_LIMIT {
            return Err(refused(path, Some(bytes.len() as u64)));
        }
        match decode_checked(&bytes) {
            (content, false) => Ok(content),
            (_, true) => Err(refused(path, None)),
        }
    })
}

/// Writes LF text with the given format. Tries again while another program
/// locks the file. Returns the format that it used: a legacy code page
/// changes to UTF-8 when the text does not fit it.
///
/// The write is atomic: the text goes to a temporary file in the same
/// folder, which reaches the disk (fsync), then takes the place of the file. A
/// crash, a full disk or a reader in the middle sees the old text or the new
/// text, never a mix. The temporary file first gets the identity of the file:
/// on Windows its creation time, attributes and access list, then a rename with
/// POSIX semantics replaces it in one step (`ReplaceFileW` only on a file
/// system without that rename). On macOS and Linux it gets the mode and owner. A link is
/// followed, so it stays a link. A file with more than one hard link, a file
/// that the user cannot write (read-only), or one that cannot be replaced (no
/// temporary file in the folder, a program holds it open without delete
/// sharing) is written in place, with fsync, and a read-only file then reports
/// its error.
pub fn write(path: &Path, lf_text: &str, format: FileFormat) -> io::Result<FileFormat> {
    let (bytes, used) = encode(lf_text, format);
    let target = follow_link(path);
    let mut why = None;
    for attempt in 1..=REPLACE_ATTEMPTS {
        match replace::write(&target, &bytes) {
            Ok(()) => return Ok(used),
            Err(replace::Failed::Fallback(reason)) => {
                why = reason;
                break;
            }
            // Another program has the file open without delete sharing (most programs open
            // files so). Try again shortly. If it keeps the file, write in place instead.
            Err(replace::Failed::Locked(e)) => {
                why = Some(e);
                if attempt < REPLACE_ATTEMPTS {
                    thread::sleep(REPLACE_DELAY);
                }
            }
            Err(replace::Failed::Error(e)) => return Err(e),
        }
    }
    if let Some(why) = why {
        log_fallback(&target, &why);
    }
    with_retries(|| write_in_place(&target, &bytes))?;
    Ok(used)
}

/// Tries of the replace before the in-place write, while another program holds the file.
/// Many short tries: a reader holds a file only for
/// moments, so it almost never blocks 20 tries in a row. The in-place write, which a
/// reader in the middle can see half done, then stays for a program that keeps the
/// file open. About 200 ms in all, as with the 4 tries 50 ms apart before.
const REPLACE_ATTEMPTS: u32 = 20;
const REPLACE_DELAY: Duration = Duration::from_millis(10);

/// The file behind a symbolic link, so a write keeps the link a link.
fn follow_link(path: &Path) -> std::path::PathBuf {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()),
        _ => path.to_path_buf(),
    }
}

fn log_fallback(path: &Path, why: &io::Error) {
    log::warn!("{}: written in place, the replace failed: {why}", path.display());
}

/// The write of earlier versions: in the file itself, then the length, then fsync.
fn write_in_place(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = open_for_write(path)?;
    reserve(&file, bytes.len() as u64)?;
    file.write_all(bytes)?;
    file.set_len(bytes.len() as u64)?;
    file.sync_all()
}

mod replace {
    use std::fs::{self, File, OpenOptions};
    use std::io::{self, Write};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    pub enum Failed {
        /// Write in place instead (with the reason to log, or None for a planned case).
        Fallback(Option<io::Error>),
        /// Another program holds the file (a sharing violation): try again, then in place.
        /// Only Windows has sharing violations, so only its replace makes this.
        #[cfg_attr(not(windows), allow(dead_code))]
        Locked(io::Error),
        /// Stop: the old file is whole, and an in-place write would not help.
        Error(io::Error),
    }

    static NEXT: AtomicU64 = AtomicU64::new(0);

    fn temp_path(target: &Path) -> Option<PathBuf> {
        let name = target.file_name()?.to_string_lossy();
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        Some(target.with_file_name(format!(".{name}.zb-{}-{n}.tmp", std::process::id())))
    }

    pub fn write(target: &Path, bytes: &[u8]) -> Result<(), Failed> {
        if more_than_one_link(target) {
            return Err(Failed::Fallback(None));
        }
        // macOS and Linux: a rename needs only the folder's write right, so it would replace
        // a file that the user cannot write (mode 0444). Such a file goes to the in-place
        // write, which reports the error, as on Windows. The open has no truncation and
        // writes nothing, and it also gives the answer of the system for root and for ACLs.
        #[cfg(unix)]
        if target.exists() {
            if let Err(e) = OpenOptions::new().write(true).open(target) {
                return Err(Failed::Fallback(Some(e)));
            }
        }
        let Some(temp) = temp_path(target) else { return Err(Failed::Fallback(None)) };
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            // Only the user until the mode of the file is copied.
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = match options.open(&temp) {
            Ok(f) => f,
            // For example a folder that the user cannot write, with a file that they can.
            Err(e) => return Err(Failed::Fallback(Some(e))),
        };
        let written = file.write_all(bytes).and_then(|()| file.sync_all());
        drop(file);
        if let Err(e) = written {
            let _ = fs::remove_file(&temp);
            // A full disk: the old file is whole. An in-place write could cut it off.
            return Err(if e.kind() == io::ErrorKind::StorageFull { Failed::Error(e) } else { Failed::Fallback(Some(e)) });
        }
        if let Err(e) = copy_owner_and_mode(target, &temp) {
            let _ = fs::remove_file(&temp);
            return Err(Failed::Fallback(Some(e)));
        }
        swap(target, &temp)
    }

    #[cfg(unix)]
    fn more_than_one_link(target: &Path) -> bool {
        use std::os::unix::fs::MetadataExt;
        fs::metadata(target).is_ok_and(|m| m.nlink() > 1)
    }

    #[cfg(windows)]
    fn more_than_one_link(target: &Path) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle};
        let Ok(file) = File::open(target) else { return false };
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        // SAFETY: a valid handle and an out structure that lives for the call.
        let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) } != 0;
        ok && info.nNumberOfLinks > 1
    }

    #[cfg(unix)]
    fn copy_owner_and_mode(target: &Path, temp: &Path) -> io::Result<()> {
        use std::os::unix::fs::MetadataExt;
        let Ok(meta) = fs::metadata(target) else { return Ok(()) };
        fs::set_permissions(temp, meta.permissions())?;
        let c = std::ffi::CString::new(temp.as_os_str().as_encoded_bytes()).map_err(io::Error::other)?;
        // SAFETY: a valid C string. A user who does not own the file may not change the owner:
        // then the temporary file keeps the user as owner, as a new file would.
        unsafe { libc::chown(c.as_ptr(), meta.uid(), meta.gid()) };
        Ok(())
    }

    /// Windows: the replace below is one rename, which keeps nothing of the old file. So the
    /// temporary file gets its creation time, its attributes (not read-only) and its access
    /// list (DACL) first. A step that fails leaves that part as a new file would have it.
    #[cfg(windows)]
    fn copy_owner_and_mode(target: &Path, temp: &Path) -> io::Result<()> {
        use std::os::windows::ffi::OsStrExt;
        use std::os::windows::fs::{FileTimesExt, MetadataExt};
        use windows_sys::Win32::Security::{DACL_SECURITY_INFORMATION, GetFileSecurityW, SetFileSecurityW};
        use windows_sys::Win32::Storage::FileSystem::SetFileAttributesW;
        let Ok(meta) = fs::metadata(target) else { return Ok(()) };
        if let Ok(created) = meta.created() {
            if let Ok(f) = OpenOptions::new().write(true).open(temp) {
                let _ = f.set_times(fs::FileTimes::new().set_created(created));
            }
        }
        let wide = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<u16>>();
        let (t, r) = (wide(target), wide(temp));
        // Hidden, system, archive, not indexed. Read-only stays off: such a file is never replaced.
        let attrs = meta.file_attributes() & (0x2 | 0x4 | 0x20 | 0x2000);
        if attrs != 0 {
            // SAFETY: a NUL-terminated path.
            unsafe { SetFileAttributesW(r.as_ptr(), attrs) };
        }
        let mut needed = 0u32;
        // SAFETY: a size query with no buffer, then a buffer of that size.
        unsafe { GetFileSecurityW(t.as_ptr(), DACL_SECURITY_INFORMATION, std::ptr::null_mut(), 0, &mut needed) };
        if needed > 0 {
            let mut sd = vec![0u64; (needed as usize).div_ceil(8)];
            let got = unsafe { GetFileSecurityW(t.as_ptr(), DACL_SECURITY_INFORMATION, sd.as_mut_ptr().cast(), needed, &mut needed) } != 0;
            if got {
                unsafe { SetFileSecurityW(r.as_ptr(), DACL_SECURITY_INFORMATION, sd.as_ptr() as _) };
            }
        }
        Ok(())
    }

    /// Replaces `target` by `temp` in one step: a rename with POSIX semantics. A reader always
    /// finds the file, with the old or the new text, and one that has the old file open keeps it.
    /// Err(None) when the file system cannot do it (FAT, Windows before 10 1607).
    #[cfg(windows)]
    fn posix_replace(target: &Path, temp: &Path) -> Result<(), Option<io::Error>> {
        use std::os::windows::ffi::OsStrExt;
        use std::os::windows::fs::OpenOptionsExt;
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{FILE_RENAME_INFO, SetFileInformationByHandle};
        const FILE_RENAME_INFO_EX: i32 = 22;
        const REPLACE_IF_EXISTS: u32 = 0x1;
        const POSIX_SEMANTICS: u32 = 0x2;
        const DELETE: u32 = 0x0001_0000;
        const ERROR_INVALID_PARAMETER: i32 = 87;
        const ERROR_NOT_SUPPORTED: i32 = 50;
        const ERROR_INVALID_FUNCTION: i32 = 1;
        // The full path in its verbatim form, as the rename needs it.
        let full = std::path::absolute(target).map_err(Some)?;
        let text = full.as_os_str().to_string_lossy();
        let verbatim = if text.starts_with(r"\\?\") {
            full.clone()
        } else if let Some(unc) = text.strip_prefix(r"\\") {
            PathBuf::from(format!(r"\\?\UNC\{unc}"))
        } else {
            PathBuf::from(format!(r"\\?\{text}"))
        };
        let name: Vec<u16> = verbatim.as_os_str().encode_wide().collect();
        let file = OpenOptions::new().access_mode(DELETE).share_mode(0x7).open(temp).map_err(Some)?;
        let head = std::mem::size_of::<FILE_RENAME_INFO>();
        let bytes = head + name.len() * 2;
        let mut buf = vec![0u64; bytes.div_ceil(8)];
        // SAFETY: the buffer holds the struct and the name, and FileName is the last field.
        unsafe {
            let info = buf.as_mut_ptr().cast::<FILE_RENAME_INFO>();
            (*info).Anonymous.Flags = REPLACE_IF_EXISTS | POSIX_SEMANTICS;
            (*info).RootDirectory = std::ptr::null_mut();
            (*info).FileNameLength = (name.len() * 2) as u32;
            std::ptr::copy_nonoverlapping(name.as_ptr(), std::ptr::addr_of_mut!((*info).FileName).cast::<u16>(), name.len());
        }
        // SAFETY: a valid handle with DELETE access and the buffer above.
        let ok = unsafe { SetFileInformationByHandle(file.as_raw_handle() as _, FILE_RENAME_INFO_EX, buf.as_ptr().cast(), bytes as u32) } != 0;
        if ok {
            return Ok(());
        }
        let e = io::Error::last_os_error();
        match e.raw_os_error() {
            Some(ERROR_INVALID_PARAMETER | ERROR_NOT_SUPPORTED | ERROR_INVALID_FUNCTION) => Err(None),
            _ => Err(Some(e)),
        }
    }

    /// Whether the file system of `path` can rename with POSIX semantics, by its flags.
    /// An unknown answer counts as yes, so ReplaceFileW (and its moment without the file)
    /// is used only where the system says that it is the only way.
    #[cfg(windows)]
    pub(super) fn supports_posix_rename(path: &Path) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::GetVolumeInformationByHandleW;
        const FILE_SUPPORTS_POSIX_UNLINK_RENAME: u32 = 0x0000_0400;
        let Ok(file) = File::open(path) else { return true };
        let mut flags = 0u32;
        // SAFETY: a valid handle, and only the flags are asked for.
        let ok = unsafe {
            GetVolumeInformationByHandleW(file.as_raw_handle() as _, std::ptr::null_mut(), 0, std::ptr::null_mut(), std::ptr::null_mut(), &mut flags, std::ptr::null_mut(), 0)
        } != 0;
        !ok || flags & FILE_SUPPORTS_POSIX_UNLINK_RENAME != 0
    }

    #[cfg(unix)]
    fn swap(target: &Path, temp: &Path) -> Result<(), Failed> {
        if let Err(e) = fs::rename(temp, target) {
            let _ = fs::remove_file(temp);
            return Err(Failed::Fallback(Some(e)));
        }
        // The rename itself reaches the disk.
        if let Some(dir) = target.parent() {
            if let Ok(d) = File::open(dir) {
                let _ = d.sync_all();
            }
        }
        Ok(())
    }

    #[cfg(windows)]
    fn swap(target: &Path, temp: &Path) -> Result<(), Failed> {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{REPLACEFILE_IGNORE_ACL_ERRORS, REPLACEFILE_IGNORE_MERGE_ERRORS, ReplaceFileW};
        const ERROR_UNABLE_TO_MOVE_REPLACEMENT: i32 = 1176;
        if !target.exists() {
            // A new file: nothing to keep.
            return fs::rename(temp, target).map_err(|e| {
                let _ = fs::remove_file(temp);
                Failed::Error(e)
            });
        }
        // One step, with no moment without a file (the identity was copied above).
        match posix_replace(target, temp) {
            Ok(()) => return Ok(()),
            Err(Some(e)) => {
                let _ = fs::remove_file(temp);
                // A sharing violation is retried. Anything else (for example a read-only file)
                // goes to the in-place write, which reports a real error.
                return Err(if super::is_lock(&e) { Failed::Locked(e) } else { Failed::Fallback(Some(e)) });
            }
            // "Not supported". ReplaceFileW keeps the identity but moves the old file away
            // first, so a reader in that moment finds no file. Use it only on a file system
            // that has no POSIX rename at all (FAT, Windows before 10 1607). On one that has
            // it (NTFS, ReFS), the answer is passing: try again, and in the end write in
            // place (a reader found no file for some ms).
            Err(None) => {
                if supports_posix_rename(target) {
                    let _ = fs::remove_file(temp);
                    return Err(Failed::Locked(io::Error::other("the rename was refused for a moment")));
                }
            }
        }
        let wide = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<u16>>();
        let (t, r) = (wide(target), wide(temp));
        // SAFETY: two NUL-terminated paths and no backup file.
        let ok = unsafe {
            ReplaceFileW(t.as_ptr(), r.as_ptr(), std::ptr::null(), REPLACEFILE_IGNORE_MERGE_ERRORS | REPLACEFILE_IGNORE_ACL_ERRORS, std::ptr::null(), std::ptr::null())
        } != 0;
        if ok {
            return Ok(());
        }
        let e = io::Error::last_os_error();
        if e.raw_os_error() == Some(ERROR_UNABLE_TO_MOVE_REPLACEMENT) && !target.exists() {
            // The old file is gone and the new text is in the temporary file: move it in.
            return fs::rename(temp, target).map_err(|e2| {
                Failed::Error(io::Error::other(format!("{e2}; the text is in {}", temp.display())))
            });
        }
        let _ = fs::remove_file(temp);
        if super::is_lock(&e) {
            return Err(Failed::Locked(e));
        }
        Err(Failed::Fallback(Some(e)))
    }
}

/// Makes sure that the disk has room for the new length before the write
/// changes any old byte (18.3.1). Without this, a full disk fails the write
/// in the middle: the old text is overwritten and the new text is cut off.
/// When the reservation fails, the file keeps its old length and text.
fn reserve(file: &File, len: u64) -> io::Result<()> {
    let old = file.metadata()?.len();
    if len <= old {
        return Ok(());
    }
    let result = allocate(file, old, len);
    if result.is_err() {
        let _ = file.set_len(old);
    }
    result
}

/// Linux: posix_fallocate gives real blocks (a longer length alone can be a sparse file).
#[cfg(target_os = "linux")]
fn allocate(file: &File, _old: u64, len: u64) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    // SAFETY: a valid file descriptor and a range inside i64.
    let rc = unsafe { libc::posix_fallocate(file.as_raw_fd(), 0, len as libc::off_t) };
    match rc {
        0 => Ok(()),
        // A file system without fallocate: fall back to the length (no reservation).
        libc::EOPNOTSUPP | libc::EINVAL => file.set_len(len),
        rc => Err(io::Error::from_raw_os_error(rc)),
    }
}

/// macOS: F_PREALLOCATE gives the blocks, then the length grows.
#[cfg(target_os = "macos")]
fn allocate(file: &File, old: u64, len: u64) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    let mut store = libc::fstore_t {
        fst_flags: libc::F_ALLOCATEALL,
        fst_posmode: libc::F_PEOFPOSMODE,
        fst_offset: 0,
        fst_length: (len - old) as libc::off_t,
        fst_bytesalloc: 0,
    };
    // SAFETY: a valid file descriptor and a store that lives for the call.
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_PREALLOCATE, &mut store) } == -1 {
        let error = io::Error::last_os_error();
        // A file system without preallocation: fall back to the length.
        if error.raw_os_error() != Some(libc::ENOTSUP) {
            return Err(error);
        }
    }
    file.set_len(len)
}

/// Windows (and other systems): a longer length allocates the clusters on NTFS,
/// so a full disk fails here, before the write.
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn allocate(file: &File, _old: u64, len: u64) -> io::Result<()> {
    file.set_len(len)
}

#[cfg(windows)]
fn open_for_write(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ: u32 = 0x1;
    OpenOptions::new().write(true).create(true).truncate(false).share_mode(FILE_SHARE_READ).open(path)
}

#[cfg(not(windows))]
fn open_for_write(path: &Path) -> io::Result<File> {
    OpenOptions::new().write(true).create(true).truncate(false).open(path)
}

fn with_retries<T>(mut action: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let mut attempt = 1;
    loop {
        match action() {
            Err(error) if is_lock(&error) && attempt < ATTEMPTS => {
                attempt += 1;
                thread::sleep(RETRY_DELAY);
            }
            result => return result,
        }
    }
}

/// True for a sharing or lock violation. A missing file or a denied access
/// is not a lock.
fn is_lock(error: &io::Error) -> bool {
    if cfg!(windows) {
        // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION
        matches!(error.raw_os_error(), Some(32 | 33))
    } else {
        false
    }
}

/// Decodes the bytes of a file: a UTF-8 BOM, a UTF-16 LE or BE BOM, strict
/// UTF-8, else the legacy code page of the system. Bytes that do not decode become
/// U+FFFD. `read` refuses such a file instead.
pub fn decode(bytes: &[u8]) -> FileContent {
    decode_checked(bytes).0
}

/// Decodes as `decode`, and says whether the text lost bytes: an invalid sequence after a
/// UTF-8 BOM, an unpaired surrogate or an odd last byte in UTF-16, an error of the legacy
/// code page, or a NUL byte outside UTF-16 (a binary file). A write of such a text would
/// change bytes that the user never touched.
fn decode_checked(bytes: &[u8]) -> (FileContent, bool) {
    let (text, encoding, has_bom, lossy): (Cow<str>, TextEncoding, bool, bool) =
        if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
            let lossy = std::str::from_utf8(rest).is_err() || rest.contains(&0);
            (String::from_utf8_lossy(rest), TextEncoding::Utf8, true, lossy)
        } else if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
            let (text, lossy) = decode_utf16(rest, u16::from_le_bytes);
            (Cow::Owned(text), TextEncoding::Utf16Le, true, lossy)
        } else if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
            let (text, lossy) = decode_utf16(rest, u16::from_be_bytes);
            (Cow::Owned(text), TextEncoding::Utf16Be, true, lossy)
        } else if let Ok(text) = std::str::from_utf8(bytes) {
            (Cow::Borrowed(text), TextEncoding::Utf8, false, bytes.contains(&0))
        } else {
            // Not valid UTF-8. Read it with the legacy code page of the system.
            let legacy = legacy_encoding();
            let (text, had_errors) = legacy.decode_without_bom_handling(bytes);
            (text, TextEncoding::Legacy(legacy), false, had_errors || bytes.contains(&0))
        };
    let line_ending = detect_line_ending(&text);
    (FileContent { text: to_lf(&text).into_owned(), format: FileFormat { encoding, has_bom, line_ending } }, lossy)
}

/// The text of UTF-16 bytes, and whether a byte was lost.
fn decode_utf16(bytes: &[u8], unit: fn([u8; 2]) -> u16) -> (String, bool) {
    // An odd trailing byte cannot be a whole code unit: drop it, as .NET does.
    let odd = bytes.len() % 2 == 1;
    let units = bytes.chunks_exact(2).map(|c| unit([c[0], c[1]]));
    let mut lossy = odd;
    let text = char::decode_utf16(units)
        .map(|c| {
            c.unwrap_or_else(|_| {
                lossy = true;
                char::REPLACEMENT_CHARACTER
            })
        })
        .collect();
    (text, lossy)
}

/// Encodes LF text for a file. Returns the bytes and the format that it used.
pub fn encode(lf_text: &str, format: FileFormat) -> (Vec<u8>, FileFormat) {
    let text = from_lf(&to_lf(lf_text), format.line_ending).into_owned();
    let mut format = format;
    if let TextEncoding::Legacy(encoding) = format.encoding {
        let (bytes, _, unmappable) = encoding.encode(&text);
        if !unmappable {
            return (bytes.into_owned(), format);
        }
        // The text has characters that the code page cannot hold. Change to UTF-8.
        format.encoding = TextEncoding::Utf8;
        format.has_bom = false;
    }
    let mut bytes = Vec::with_capacity(text.len() + 3);
    match format.encoding {
        TextEncoding::Utf8 => {
            if format.has_bom {
                bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            bytes.extend_from_slice(text.as_bytes());
        }
        TextEncoding::Utf16Le | TextEncoding::Utf16Be => {
            let little = format.encoding == TextEncoding::Utf16Le;
            if format.has_bom {
                bytes.extend_from_slice(if little { &[0xFF, 0xFE] } else { &[0xFE, 0xFF] });
            }
            for unit in text.encode_utf16() {
                bytes.extend_from_slice(&if little { unit.to_le_bytes() } else { unit.to_be_bytes() });
            }
        }
        TextEncoding::Legacy(_) => unreachable!("handled above"),
    }
    (bytes, format)
}

/// Changes CRLF and a single CR to LF.
pub fn to_lf(text: &str) -> Cow<'_, str> {
    if text.contains('\r') {
        Cow::Owned(text.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(text)
    }
}

pub fn from_lf(lf_text: &str, ending: LineEnding) -> Cow<'_, str> {
    match ending {
        LineEnding::CrLf => Cow::Owned(lf_text.replace('\n', "\r\n")),
        LineEnding::Lf => Cow::Borrowed(lf_text),
    }
}

/// CRLF when most line breaks are CRLF, else LF.
pub fn detect_line_ending(text: &str) -> LineEnding {
    let (mut crlf, mut lf) = (0usize, 0usize);
    let bytes = text.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if b != b'\n' {
            continue;
        }
        if i > 0 && bytes[i - 1] == b'\r' {
            crlf += 1;
        } else {
            lf += 1;
        }
    }
    if crlf > lf { LineEnding::CrLf } else { LineEnding::Lf }
}

/// The legacy code page: on Windows the ANSI code page of the user
/// (`GetACP`), on macOS and Linux windows-1252.
pub fn legacy_encoding() -> &'static Encoding {
    #[cfg(windows)]
    {
        // SAFETY: GetACP takes no arguments and only returns a number.
        let code_page = unsafe { windows_sys::Win32::Globalization::GetACP() };
        encoding_for_code_page(code_page)
    }
    #[cfg(not(windows))]
    {
        encoding_rs::WINDOWS_1252
    }
}

/// The encoding of a Windows ANSI code page. An unknown code page, and the
/// UTF-8 code page 65001 (where invalid UTF-8 needs some legacy guess), give
/// windows-1252.
pub fn encoding_for_code_page(code_page: u32) -> &'static Encoding {
    let label = match code_page {
        874 => "windows-874",
        932 => "shift_jis",
        936 => "gbk",
        949 => "euc-kr",
        950 => "big5",
        1250..=1258 => return Encoding::for_label(format!("windows-{code_page}").as_bytes()).unwrap_or(encoding_rs::WINDOWS_1252),
        _ => return encoding_rs::WINDOWS_1252,
    };
    Encoding::for_label(label.as_bytes()).unwrap_or(encoding_rs::WINDOWS_1252)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_without_bom_round_trips_with_crlf() {
        let content = decode(b"a\r\nb\r\nc\n");
        assert_eq!(content.text, "a\nb\nc\n");
        assert_eq!(content.format, FileFormat { encoding: TextEncoding::Utf8, has_bom: false, line_ending: LineEnding::CrLf });
        let (bytes, used) = encode(&content.text, content.format);
        assert_eq!(bytes, b"a\r\nb\r\nc\r\n");
        assert_eq!(used, content.format);
    }

    /// A file over the limit does not open, one at the limit does.
    #[test]
    fn read_refuses_a_file_over_the_limit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("big.log");
        File::create(&path).unwrap().set_len(OPEN_LIMIT + 1).unwrap();
        let error = read(&path).unwrap_err();
        assert!(refusal(&error).is_some_and(|r| r.too_large));
        assert_eq!(error.to_string(), "big.log is 51\u{a0}MB. Zettelblock opens files up to 50\u{a0}MB.");
        std::fs::write(&path, vec![b'a'; OPEN_LIMIT as usize]).unwrap();
        assert_eq!(read(&path).unwrap().text.len() as u64, OPEN_LIMIT);
    }

    /// Bytes that the decode would change do not open, so no save can write
    /// U+FFFD over them. Valid text in each encoding still opens.
    #[test]
    fn read_refuses_bytes_that_the_decode_would_lose() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("x.bin");
        for (bytes, what) in [
            (&b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"[..], "a binary file"),
            (&b"\xEF\xBB\xBFa\xFFb\n"[..], "invalid UTF-8 after a BOM"),
            (&b"\xFF\xFEa\0b"[..], "UTF-16 with an odd last byte"),
            (&b"\xFF\xFE\x00\xD8a\0"[..], "UTF-16 with an unpaired surrogate"),
            (&b"plain\0text\n"[..], "a NUL byte in UTF-8"),
        ] {
            std::fs::write(&path, bytes).unwrap();
            let error = read(&path).unwrap_err();
            assert!(refusal(&error).is_some_and(|r| !r.too_large), "{what}");
            assert_eq!(error.to_string(), "x.bin is not a text file that Zettelblock can read, so it stays unchanged.", "{what}");
            assert_eq!(std::fs::read(&path).unwrap(), bytes, "{what}: the file stays as it is");
        }
        for (bytes, what) in [(&b"plain\r\ntext\n"[..], "UTF-8"), (&b"\xEF\xBB\xBFhi\n"[..], "UTF-8 with a BOM"), (&b"\xFF\xFEh\0i\0"[..], "UTF-16")] {
            std::fs::write(&path, bytes).unwrap();
            assert!(read(&path).is_ok(), "{what} opens");
        }
        if legacy_encoding() == encoding_rs::WINDOWS_1252 {
            std::fs::write(&path, b"Gr\xF6\xDFe\n").unwrap();
            assert_eq!(read(&path).unwrap().text, "Gr\u{00F6}\u{00DF}e\n", "windows-1252 opens");
        }
    }

    #[test]
    fn utf8_bom_is_kept() {
        let content = decode(b"\xEF\xBB\xBFhi\n");
        assert_eq!(content.text, "hi\n");
        assert!(content.format.has_bom);
        assert_eq!(encode("hi\n", content.format).0, b"\xEF\xBB\xBFhi\n");
    }

    #[test]
    fn utf16_le_and_be_round_trip() {
        for (bom, encoding) in [(&[0xFF, 0xFE][..], TextEncoding::Utf16Le), (&[0xFE, 0xFF][..], TextEncoding::Utf16Be)] {
            let format = FileFormat { encoding, has_bom: true, line_ending: LineEnding::CrLf };
            let (bytes, _) = encode("\u{00FC}ber\nZeile", format);
            assert!(bytes.starts_with(bom));
            let back = decode(&bytes);
            assert_eq!(back.text, "\u{00FC}ber\nZeile");
            assert_eq!(back.format, format);
        }
    }

    #[test]
    fn invalid_utf8_reads_as_legacy_and_changes_to_utf8_when_needed() {
        // "Größe" in windows-1252.
        let bytes = b"Gr\xF6\xDFe\n";
        let content = decode(bytes);
        assert!(matches!(content.format.encoding, TextEncoding::Legacy(_)));
        if content.format.encoding == TextEncoding::Legacy(encoding_rs::WINDOWS_1252) {
            assert_eq!(content.text, "Gr\u{00F6}\u{00DF}e\n");
            assert_eq!(encode(&content.text, content.format).0, bytes);
        }
        // A character that the code page cannot hold changes the file to UTF-8.
        let (out, used) = encode("\u{4E2D}\n", FileFormat { encoding: TextEncoding::Legacy(encoding_rs::WINDOWS_1252), has_bom: false, line_ending: LineEnding::Lf });
        assert_eq!(used.encoding, TextEncoding::Utf8);
        assert_eq!(out, "\u{4E2D}\n".as_bytes());
    }

    #[test]
    fn line_endings_follow_the_majority_and_single_cr_becomes_lf() {
        assert_eq!(detect_line_ending("a\r\nb\nc\r\n"), LineEnding::CrLf);
        assert_eq!(detect_line_ending("a\r\nb\nc\n"), LineEnding::Lf);
        assert_eq!(detect_line_ending("a\r\nb\n"), LineEnding::Lf);
        assert_eq!(to_lf("a\rb\r\nc"), "a\nb\nc");
    }

    #[test]
    fn code_pages_map_to_encodings() {
        assert_eq!(encoding_for_code_page(1252), encoding_rs::WINDOWS_1252);
        assert_eq!(encoding_for_code_page(1251).name(), "windows-1251");
        assert_eq!(encoding_for_code_page(932).name(), "Shift_JIS");
        assert_eq!(encoding_for_code_page(65001), encoding_rs::WINDOWS_1252);
    }

    #[test]
    fn write_keeps_the_file_and_sets_the_length() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        std::fs::write(&path, "a much longer old text\n").unwrap();
        let used = write(&path, "new\n", FileFormat::NEW_FILE).unwrap();
        assert_eq!(used, FileFormat::NEW_FILE);
        assert_eq!(std::fs::read(&path).unwrap(), b"new\n");
        let back = read(&path).unwrap();
        assert_eq!(back.text, "new\n");
    }

    /// An in-place write changes the bytes under a reader that has the file open, so a
    /// reader (or a crash) in the middle sees a mix. A replaced file leaves the old one whole.
    #[test]
    fn a_reader_that_opened_the_file_before_a_write_keeps_the_whole_old_text() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        std::fs::write(&path, "old text, all of it\n").unwrap();
        let mut reader = File::open(&path).unwrap();
        write(&path, "new\n", FileFormat::NEW_FILE).unwrap();
        let mut seen = String::new();
        reader.read_to_string(&mut seen).unwrap();
        assert_eq!(seen, "old text, all of it\n", "the open reader saw the write");
        assert_eq!(std::fs::read(&path).unwrap(), b"new\n");
    }

    /// A reader that loops during many writes always finds the file, with one whole text
    /// (ReplaceFileW moves the old file away first).
    #[test]
    fn a_reader_during_writes_never_finds_no_file_or_a_mix() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        std::fs::write(&path, "text 0\n").unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let reader = {
            let (path, stop) = (path.clone(), stop.clone());
            std::thread::spawn(move || {
                let (mut reads, mut bad) = (0u32, Vec::new());
                while !stop.load(Ordering::Relaxed) {
                    reads += 1;
                    // Like most programs (Python, editors): read and write sharing, no delete sharing.
                    let mut options = std::fs::OpenOptions::new();
                    options.read(true);
                    #[cfg(windows)]
                    {
                        use std::os::windows::fs::OpenOptionsExt;
                        options.share_mode(0x1 | 0x2);
                    }
                    let got = options.open(&path).and_then(|mut f| {
                        let mut t = String::new();
                        f.read_to_string(&mut t).map(|_| t)
                    });
                    match got {
                        Ok(t) if t.starts_with("text ") && t.ends_with('\n') && t.lines().count() == 1 => {}
                        Ok(t) => bad.push(format!("a mix: {t:?}")),
                        // A sharing or lock violation (32, 33) at the instant of the rename is a retry, not a loss.
                        Err(e) if matches!(e.raw_os_error(), Some(32 | 33)) => {}
                        Err(e) => bad.push(e.to_string()),
                    }
                    // A real reader does something with the text before it reads again.
                    std::thread::sleep(Duration::from_micros(200));
                }
                (reads, bad)
            })
        };
        for i in 1..=300 {
            write(&path, &format!("text {i}{}\n", "x".repeat(i % 50)), FileFormat::NEW_FILE).unwrap();
        }
        stop.store(true, Ordering::Relaxed);
        let (reads, bad) = reader.join().unwrap();
        assert!(reads > 50, "the reader ran ({reads})");
        assert!(bad.is_empty(), "{} of {reads} reads went wrong: {:?}", bad.len(), &bad[..bad.len().min(3)]);
    }

    /// The guard that keeps ReplaceFileW (and its moment without the file) away from NTFS.
    #[cfg(windows)]
    #[test]
    fn the_test_drive_has_posix_rename() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        std::fs::write(&path, "x").unwrap();
        assert!(replace::supports_posix_rename(&path));
    }

    /// A program that keeps the file open without delete sharing blocks a replace. The save
    /// must still succeed, with a write in place.
    #[test]
    fn a_file_held_open_by_another_program_is_still_saved() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        std::fs::write(&path, "old\n").unwrap();
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(0x1 | 0x2);
        }
        let held = options.open(&path).unwrap();
        write(&path, "new\n", FileFormat::NEW_FILE).unwrap();
        drop(held);
        assert_eq!(std::fs::read(&path).unwrap(), b"new\n");
        let names: Vec<String> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["a.md"]);
    }

    #[test]
    fn a_write_leaves_no_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        write(&path, "first\n", FileFormat::NEW_FILE).unwrap();
        write(&path, "second, longer\n", FileFormat::NEW_FILE).unwrap();
        let names: Vec<String> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["a.md"]);
        assert_eq!(std::fs::read(&path).unwrap(), b"second, longer\n");
    }

    #[cfg(windows)]
    #[test]
    fn a_replaced_file_keeps_its_creation_time() {
        use std::os::windows::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        std::fs::write(&path, "old\n").unwrap();
        let created = std::fs::metadata(&path).unwrap().creation_time();
        std::thread::sleep(Duration::from_millis(30));
        write(&path, "new\n", FileFormat::NEW_FILE).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().creation_time(), created, "the identity of the file stays");
    }

    /// macOS and Linux: a file without the write right (0444) in a folder that the user can
    /// write is not replaced by the rename. The save reports the error and the file keeps
    /// its text and mode. Root may write any file, so the test needs a normal user.
    #[cfg(unix)]
    #[test]
    fn a_read_only_file_is_not_replaced_on_unix() {
        use std::os::unix::fs::PermissionsExt;
        // SAFETY: a plain query.
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let locked = dir.path().join("r.md");
        std::fs::write(&locked, "old\n").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o444)).unwrap();
        let err = write(&locked, "new\n", FileFormat::NEW_FILE).expect_err("a read-only file refuses the write");
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied, "{err}");
        assert_eq!(std::fs::read(&locked).unwrap(), b"old\n");
        assert_eq!(std::fs::metadata(&locked).unwrap().permissions().mode() & 0o777, 0o444, "the mode stays");
        let names: Vec<String> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["r.md"], "no temporary file stays");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o644)).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_hidden_file_stays_hidden_and_a_read_only_file_is_not_replaced() {
        use std::os::windows::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let hidden = dir.path().join("h.md");
        std::fs::write(&hidden, "old\n").unwrap();
        std::process::Command::new("attrib").arg("+h").arg(&hidden).status().unwrap();
        write(&hidden, "new\n", FileFormat::NEW_FILE).unwrap();
        assert_eq!(std::fs::metadata(&hidden).unwrap().file_attributes() & 0x2, 0x2, "still hidden");
        assert_eq!(std::fs::read(&hidden).unwrap(), b"new\n");
        let locked = dir.path().join("r.md");
        std::fs::write(&locked, "old\n").unwrap();
        let mut p = std::fs::metadata(&locked).unwrap().permissions();
        p.set_readonly(true);
        std::fs::set_permissions(&locked, p.clone()).unwrap();
        assert!(write(&locked, "new\n", FileFormat::NEW_FILE).is_err(), "a read-only file refuses the write");
        assert_eq!(std::fs::read(&locked).unwrap(), b"old\n");
        #[allow(clippy::permissions_set_readonly_false)]
        p.set_readonly(false);
        std::fs::set_permissions(&locked, p).unwrap();
        let names: Vec<String> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names.len(), 2, "no temporary file stays: {names:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_replaced_file_keeps_its_mode_and_a_link_stays_a_link() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real.md");
        std::fs::write(&real, "old\n").unwrap();
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o640)).unwrap();
        let link = dir.path().join("link.md");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        write(&link, "new\n", FileFormat::NEW_FILE).unwrap();
        assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "the link stays a link");
        assert_eq!(std::fs::read(&real).unwrap(), b"new\n");
        assert_eq!(std::fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o640);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_with_two_hard_links_is_written_in_place() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.md");
        std::fs::write(&a, "old\n").unwrap();
        let b = dir.path().join("b.md");
        std::fs::hard_link(&a, &b).unwrap();
        write(&a, "new\n", FileFormat::NEW_FILE).unwrap();
        assert_eq!(std::fs::read(&b).unwrap(), b"new\n", "both names keep showing one file");
    }

    #[test]
    fn read_of_a_missing_file_fails_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let start = std::time::Instant::now();
        assert_eq!(read(&dir.path().join("none.md")).unwrap_err().kind(), io::ErrorKind::NotFound);
        assert!(start.elapsed() < Duration::from_millis(40), "no retries for a missing file");
    }
}
