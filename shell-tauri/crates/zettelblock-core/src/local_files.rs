//! Serves local images and media to the editor through the
//! `zettelblockfile` protocol (ARCHITECTURE.md 4, 11.7, and 18.3.6). No Tauri
//! types: the app turns `FileResponse` into
//! an HTTP response.
//!
//! The rules stay: GET only, the known image and media types only,
//! `Cache-Control: no-cache`, the status codes 400, 403, 404, and 405, and
//! the network guard. New: one byte range (status 206 or 416), because
//! WKWebView plays video only with range responses.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use percent_encoding::percent_decode_str;

use crate::guard::{self, Allow, NetworkPlace};
use crate::paths::full_path;
use crate::paths::extension;

/// The custom protocol name.
pub const SCHEME: &str = "zettelblockfile";

/// The base URL that the editor puts before the URL-encoded absolute path.
/// Wry serves custom protocols on Windows as `https://<scheme>.localhost/`.
pub const FILE_BASE: &str = if cfg!(windows) { "https://zettelblockfile.localhost/" } else { "zettelblockfile://localhost/" };

/// The served types: extension (with the dot, lowercase) and content type.
pub const CONTENT_TYPES: [(&str, &str); 19] = [
    (".png", "image/png"),
    (".jpg", "image/jpeg"),
    (".jpeg", "image/jpeg"),
    (".gif", "image/gif"),
    (".webp", "image/webp"),
    (".svg", "image/svg+xml"),
    (".bmp", "image/bmp"),
    (".ico", "image/x-icon"),
    (".avif", "image/avif"),
    (".apng", "image/apng"),
    (".mp4", "video/mp4"),
    (".webm", "video/webm"),
    (".ogv", "video/ogg"),
    (".mov", "video/quicktime"),
    (".mp3", "audio/mpeg"),
    (".wav", "audio/wav"),
    (".ogg", "audio/ogg"),
    (".m4a", "audio/mp4"),
    (".flac", "audio/flac"),
];

/// The content type of a path, or None for a type that the protocol does not serve.
pub fn content_type(path: &str) -> Option<&'static str> {
    let ext = extension(path);
    CONTENT_TYPES.iter().find(|(e, _)| e.eq_ignore_ascii_case(ext)).map(|(_, t)| *t)
}

/// A response of the protocol.
#[derive(Debug, PartialEq, Eq)]
pub struct FileResponse {
    pub status: u16,
    /// Header name and value pairs, Content-Type first.
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

impl FileResponse {
    fn error(status: u16) -> Self {
        let reason = match status {
            400 => "Bad Request",
            403 => "Forbidden",
            404 => "Not Found",
            405 => "Method Not Allowed",
            416 => "Range Not Satisfiable",
            _ => "Error",
        };
        Self { status, headers: vec![("Content-Type", "text/plain".into())], body: reason.as_bytes().to_vec() }
    }
}

/// The local path of a request, from the URL path after the base (with or
/// without the leading "/"). Windows: a drive path or a UNC path. macOS and
/// Linux: an absolute path. None for anything else.
pub fn to_local_path(url_path: &str) -> Option<String> {
    let encoded = url_path.trim_start_matches('/');
    let encoded = encoded.split(['?', '#']).next().unwrap_or("");
    let decoded = percent_decode_str(encoded).decode_utf8().ok()?;
    if cfg!(windows) {
        let path = decoded.replace('/', "\\");
        if !guard::is_drive_path(&path) && guard::share_root(&path).is_none() {
            return None;
        }
        full_path(&path)
    } else {
        full_path(&decoded)
    }
}

/// Serves one request. `range` is the value of the Range header, if any.
pub fn serve(method: &str, url_path: &str, range: Option<&str>, allow: Allow) -> FileResponse {
    if !method.eq_ignore_ascii_case("GET") {
        return FileResponse::error(405);
    }
    let Some(path) = to_local_path(url_path) else { return FileResponse::error(400) };
    // A share that no open document uses: refuse before any file system call.
    if let Some(share) = guard::share_root(&path) {
        if !allow(&NetworkPlace::Share(share)) {
            return FileResponse::error(403);
        }
    }
    let Some(kind) = content_type(&path) else { return FileResponse::error(403) };
    if guard::leads_to_blocked(&path, allow) {
        return FileResponse::error(403);
    }
    let Ok(mut file) = File::open(&path) else { return FileResponse::error(404) };
    let Ok(length) = file.metadata().map(|m| m.len()) else { return FileResponse::error(404) };
    if !file.metadata().is_ok_and(|m| m.is_file()) {
        return FileResponse::error(404);
    }
    let mut headers = vec![
        ("Content-Type", kind.to_owned()),
        ("Cache-Control", "no-cache".to_owned()),
        ("Accept-Ranges", "bytes".to_owned()),
    ];
    match range.map(|r| parse_range(r, length)) {
        // A large file without a range: only its first part, as a range. A video
        // player then asks for the rest. A whole read would hold the file in memory.
        None | Some(RangeRequest::Ignore) if length > WHOLE_LIMIT => part(file, headers, 0, length - 1, length),
        None | Some(RangeRequest::Ignore) => {
            let mut body = Vec::with_capacity(length as usize);
            if file.read_to_end(&mut body).is_err() {
                return FileResponse::error(404);
            }
            headers.push(("Content-Length", body.len().to_string()));
            FileResponse { status: 200, headers, body }
        }
        Some(RangeRequest::Unsatisfiable) => {
            let mut response = FileResponse::error(416);
            response.headers.push(("Content-Range", format!("bytes */{length}")));
            response
        }
        Some(RangeRequest::Bytes(start, end)) => part(file, headers, start, end, length),
    }
}

/// A file up to this size goes out whole when the request has no range.
const WHOLE_LIMIT: u64 = 50 * 1024 * 1024;
/// The most bytes of one range answer. A player asks `bytes=0-` for a whole video. It gets
/// this much, as HTTP allows, and asks again for the rest.
const PART_LIMIT: u64 = 8 * 1024 * 1024;

/// A 206 answer with the bytes start to end (both included), at most `PART_LIMIT` of them.
fn part(mut file: File, mut headers: Vec<(&'static str, String)>, start: u64, end: u64, length: u64) -> FileResponse {
    let end = end.min(start + PART_LIMIT - 1);
    let mut body = vec![0; (end - start + 1) as usize];
    if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut body).is_err() {
        return FileResponse::error(404);
    }
    headers.push(("Content-Length", body.len().to_string()));
    headers.push(("Content-Range", format!("bytes {start}-{end}/{length}")));
    FileResponse { status: 206, headers, body }
}

#[derive(Debug, PartialEq, Eq)]
enum RangeRequest {
    /// A form that the protocol does not support (for example several
    /// ranges): send the whole file, as HTTP allows.
    Ignore,
    Unsatisfiable,
    /// First and last byte, both included.
    Bytes(u64, u64),
}

fn parse_range(value: &str, length: u64) -> RangeRequest {
    let Some(spec) = value.trim().strip_prefix("bytes=") else { return RangeRequest::Ignore };
    if spec.contains(',') {
        return RangeRequest::Ignore;
    }
    let Some((first, last)) = spec.split_once('-') else { return RangeRequest::Ignore };
    let (first, last) = (first.trim(), last.trim());
    let (start, end) = if first.is_empty() {
        // The last N bytes.
        let Ok(n) = last.parse::<u64>() else { return RangeRequest::Ignore };
        if n == 0 || length == 0 {
            return RangeRequest::Unsatisfiable;
        }
        (length.saturating_sub(n), length - 1)
    } else {
        let Ok(start) = first.parse::<u64>() else { return RangeRequest::Ignore };
        let end = if last.is_empty() {
            length.saturating_sub(1)
        } else {
            let Ok(end) = last.parse::<u64>() else { return RangeRequest::Ignore };
            end.min(length.saturating_sub(1))
        };
        (start, end)
    };
    if length == 0 || start >= length || start > end {
        return RangeRequest::Unsatisfiable;
    }
    RangeRequest::Bytes(start, end)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::guard::allow_none;
    use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};

    fn url_of(path: &std::path::Path) -> String {
        format!("/{}", utf8_percent_encode(&path.to_string_lossy(), NON_ALPHANUMERIC))
    }

    #[test]
    fn serves_images_with_ranges() {
        let dir = tempfile::tempdir().unwrap();
        let png = dir.path().join("a.png");
        std::fs::write(&png, b"0123456789").unwrap();
        #[cfg(unix)]
        if guard::is_network_folder(dir.path()).unwrap() {
            return;
        }
        let full = serve("GET", &url_of(&png), None, &allow_none);
        assert_eq!(full.status, 200);
        assert_eq!(full.body, b"0123456789");
        assert_eq!(full.headers[0], ("Content-Type", "image/png".into()));
        assert!(full.headers.contains(&("Cache-Control", "no-cache".into())));
        let part = serve("GET", &url_of(&png), Some("bytes=2-4"), &allow_none);
        assert_eq!((part.status, part.body.as_slice()), (206, &b"234"[..]));
        assert!(part.headers.contains(&("Content-Range", "bytes 2-4/10".into())));
        assert_eq!(serve("GET", &url_of(&png), Some("bytes=-3"), &allow_none).body, b"789");
        assert_eq!(serve("GET", &url_of(&png), Some("bytes=8-"), &allow_none).body, b"89");
        assert_eq!(serve("GET", &url_of(&png), Some("bytes=20-30"), &allow_none).status, 416);
        assert_eq!(serve("GET", &url_of(&png), Some("bytes=0-1,4-5"), &allow_none).status, 200);
    }

    /// A large video is never read whole: a range answer holds at most
    /// PART_LIMIT bytes, and a request without a range gets the first part as a range.
    #[test]
    fn large_media_goes_out_in_parts() {
        let dir = tempfile::tempdir().unwrap();
        let video = dir.path().join("a.mp4");
        #[cfg(unix)]
        if guard::is_network_folder(dir.path()).unwrap() {
            return;
        }
        let length = WHOLE_LIMIT + 1;
        File::create(&video).unwrap().set_len(length).unwrap();
        let last = PART_LIMIT - 1;
        let from_start = serve("GET", &url_of(&video), Some("bytes=0-"), &allow_none);
        assert_eq!((from_start.status, from_start.body.len() as u64), (206, PART_LIMIT));
        assert!(from_start.headers.contains(&("Content-Range", format!("bytes 0-{last}/{length}"))));
        let no_range = serve("GET", &url_of(&video), None, &allow_none);
        assert_eq!((no_range.status, no_range.body.len() as u64), (206, PART_LIMIT));
        let tail = serve("GET", &url_of(&video), Some("bytes=-10"), &allow_none);
        assert_eq!((tail.status, tail.body.len()), (206, 10), "a small range stays as asked");
        // A file up to the limit still goes out whole.
        std::fs::OpenOptions::new().write(true).open(&video).unwrap().set_len(WHOLE_LIMIT).unwrap();
        let whole = serve("GET", &url_of(&video), None, &allow_none);
        assert_eq!((whole.status, whole.body.len() as u64), (200, WHOLE_LIMIT));
    }

    #[test]
    fn refusals() {
        let dir = tempfile::tempdir().unwrap();
        let text = dir.path().join("secret.txt");
        std::fs::write(&text, "x").unwrap();
        assert_eq!(serve("POST", &url_of(&text), None, &allow_none).status, 405);
        assert_eq!(serve("GET", &url_of(&text), None, &allow_none).status, 403, "not an image or media type");
        assert_eq!(serve("GET", "/relative%2Fx.png", None, &allow_none).status, 400);
        assert_eq!(serve("GET", "/%FF.png", None, &allow_none).status, 400, "not UTF-8");
        assert_eq!(serve("GET", &url_of(&dir.path().join("none.png")), None, &allow_none).status, 404);
        #[cfg(windows)]
        {
            assert_eq!(serve("GET", "/%5C%5Cevil-host%5Cshare%5Cx.png", None, &allow_none).status, 403, "a UNC path");
            assert_eq!(serve("GET", "/%5C%5C%3F%5CC%3A%5Cx.png", None, &allow_none).status, 400, "a device path");
        }
    }
}
