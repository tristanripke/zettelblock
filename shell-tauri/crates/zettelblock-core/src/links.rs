//! Turns an editor "openLink" message into an action (ARCHITECTURE.md
//! section 4, 11.7, 17.7, and 18.3.7).
//!
//! A link must not make the system connect to another computer, and must not
//! create a file outside the folder of the document.
//!
//! - Windows: UNC and device paths are refused as text, before any file
//!   system call.
//! - macOS and Linux: the network guard (`guard`) walks the path with
//!   `statfs` before any other file system call.
//!
//! On Windows a file link that is rooted without a drive (`\folder\x.md`)
//! or relative to a drive (`C:x.md`) is ignored ("bad path").

use std::fs;
use std::path::Path;

use crate::file_types::{is_markdown, is_supported};
use crate::guard::{self, Allow, NetworkPlace};
use crate::paths::{full_path, path_key};

/// The subfolder depth of the wikilink search.
const SEARCH_DEPTH: usize = 3;

/// What the Shell does with a link that the user clicked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LinkAction {
    /// Open a file of a supported type in a tab. Create it first when
    /// `create` is true (wikilinks only).
    OpenFile { path: String, create: bool, heading: Option<String> },
    /// Open a web address in the default browser.
    OpenUrl(String),
    Ignore(String),
}

fn ignore(reason: &str) -> LinkAction {
    LinkAction::Ignore(reason.to_owned())
}

pub struct LinkResolver<'a> {
    allow: Allow<'a>,
}

impl<'a> LinkResolver<'a> {
    /// `allow` returns true for a network place that an open document uses.
    pub fn new(allow: Allow<'a>) -> Self {
        Self { allow }
    }

    /// Resolves a link. `kind` is "wiki", "file", or "url". `target` is the
    /// link target as the editor sends it. `doc_folder` is the folder of the
    /// current document, or None for an untitled tab.
    pub fn resolve(&self, kind: &str, target: &str, doc_folder: Option<&str>) -> LinkAction {
        let target = target.trim();
        if target.is_empty() {
            return ignore("empty link");
        }
        match kind {
            "wiki" => self.resolve_wiki(target, doc_folder),
            "url" if has_scheme(target) => self.resolve_url(target),
            "url" | "file" => self.resolve_file(target, doc_folder),
            _ => LinkAction::Ignore(format!("unknown link kind {kind}")),
        }
    }

    /// A reason when a full path is a network or device path that a link
    /// must not reach, else None.
    pub fn blocked_reason(&self, full_path: &str) -> Option<&'static str> {
        if cfg!(windows) {
            if !full_path.starts_with(r"\\") && !full_path.starts_with("//") {
                return None;
            }
            match guard::share_root(&full_path.replace('/', "\\")) {
                None => Some("device path not allowed"),
                Some(share) if (self.allow)(&NetworkPlace::Share(share.clone())) => None,
                Some(_) => Some("network path not allowed"),
            }
        } else if guard::leads_to_blocked(full_path, self.allow) {
            Some("network path not allowed")
        } else {
            None
        }
    }

    fn resolve_url(&self, target: &str) -> LinkAction {
        match url::Url::parse(target) {
            Ok(url) if url.scheme() == "http" || url.scheme() == "https" => LinkAction::OpenUrl(url.to_string()),
            Ok(url) if url.scheme() == "file" => self.resolve_file(target, None),
            _ => ignore("scheme not allowed"),
        }
    }

    fn resolve_wiki(&self, target: &str, doc_folder: Option<&str>) -> LinkAction {
        // [[Name|alias]], [[Name#Heading]], [[Name#^block]]
        let mut name = target.split('|').next().unwrap_or("").to_owned();
        let mut heading = None;
        if let Some(hash) = name.find('#') {
            heading = Some(name[hash + 1..].trim_start_matches('^').trim().to_owned());
            name.truncate(hash);
        }
        let mut name = name.trim().to_owned();
        if cfg!(windows) {
            name = name.replace('/', "\\");
        }
        if name.is_empty() {
            return ignore("link to a heading in the same note");
        }
        let Some(doc_folder) = doc_folder else { return ignore("the note has no folder yet") };
        if !is_markdown(Some(&name)) {
            name.push_str(".md");
        }
        if name.chars().any(is_invalid_path_char) {
            return ignore("bad name");
        }
        // A wikilink is a name relative to the note, never an absolute path or a path on another drive.
        if name.starts_with(SEP) || name.starts_with('/') || name.contains(':') {
            return ignore("rooted name not allowed");
        }
        let Some(direct) = full_path(&join(doc_folder, &name)) else { return ignore("bad path") };
        // Check before any other file system call, so a link cannot make the system connect to a server.
        if let Some(blocked) = self.blocked_reason(&direct) {
            return ignore(blocked);
        }
        let heading = non_empty(heading);
        if Path::new(&direct).is_file() {
            return LinkAction::OpenFile { path: direct, create: false, heading };
        }
        if let Some(found) = self.find_in_subfolders(doc_folder, &name) {
            return LinkAction::OpenFile { path: found, create: false, heading };
        }
        // Create a missing note only inside the folder of the document.
        let segments: Vec<&str> = name.split(SEP).filter(|s| !s.is_empty()).collect();
        if segments.iter().any(|s| matches!(s.trim(), "." | "..")) {
            return ignore("cannot create a note outside the folder of the document");
        }
        if segments.iter().any(|s| s.chars().any(is_invalid_file_name_char) || (cfg!(windows) && (s.ends_with('.') || s.ends_with(' ')))) {
            return ignore("bad name");
        }
        let Some(folder) = full_path(doc_folder) else { return ignore("bad path") };
        if !is_inside_folder(&direct, &folder) {
            return ignore("cannot create a note outside the folder of the document");
        }
        LinkAction::OpenFile { path: direct, create: true, heading }
    }

    fn resolve_file(&self, target: &str, doc_folder: Option<&str>) -> LinkAction {
        // The editor sends file targets already decoded. Only a file: URL needs decoding.
        let (mut target, mut heading) = (target.to_owned(), None);
        if let Some(hash) = target.find('#') {
            heading = Some(target[hash + 1..].to_owned());
            target.truncate(hash);
        }
        if target.is_empty() {
            return ignore("link to a heading in the same note");
        }
        let path = if target.len() >= 5 && target[..5].eq_ignore_ascii_case("file:") {
            match url::Url::parse(&target) {
                Ok(url) => match url.to_file_path() {
                    Ok(p) => p.to_string_lossy().into_owned(),
                    // A host that is not this computer.
                    Err(()) if url.host_str().is_some_and(|h| !h.is_empty() && h != "localhost") => {
                        return ignore("network path not allowed");
                    }
                    Err(()) => return ignore("bad path"),
                },
                Err(_) => return ignore("bad path"),
            }
        } else if cfg!(windows) {
            let local = target.replace('/', "\\");
            if guard::is_drive_path(&local) || local.starts_with(r"\\") {
                local
            } else if local.starts_with('\\') || local.as_bytes().get(1) == Some(&b':') {
                return ignore("bad path");
            } else if let Some(folder) = doc_folder {
                join(folder, &local)
            } else {
                return ignore("relative link in a note with no folder");
            }
        } else if target.starts_with('/') {
            target
        } else if let Some(folder) = doc_folder {
            join(folder, &target)
        } else {
            return ignore("relative link in a note with no folder");
        };

        // A UNC or device path keeps its form for the check below.
        let Some(path) = full_path(&path) else { return ignore("bad path") };
        if let Some(blocked) = self.blocked_reason(&path) {
            return ignore(blocked);
        }
        // A relative link opens any supported file type (17.7). Wikilinks stay markdown only.
        if !is_supported(Some(&path)) {
            return ignore("not a supported file type");
        }
        if !Path::new(&path).is_file() {
            return ignore("file not found");
        }
        LinkAction::OpenFile { path, create: false, heading: non_empty(heading) }
    }

    /// Breadth-first search to depth 3, so the nearest match wins.
    fn find_in_subfolders(&self, root: &str, relative_name: &str) -> Option<String> {
        let file_name = relative_name.rsplit(SEP).next().unwrap_or(relative_name);
        let wanted = path_key(relative_name);
        let mut level = vec![root.to_owned()];
        for _ in 0..SEARCH_DEPTH {
            let mut next = Vec::new();
            for folder in &level {
                let Ok(entries) = fs::read_dir(folder) else { continue };
                let mut subfolders: Vec<_> = entries.flatten().collect();
                subfolders.sort_by_key(|e| e.file_name());
                for entry in subfolders {
                    let leaf = entry.file_name().to_string_lossy().into_owned();
                    if leaf.starts_with('.') || leaf.eq_ignore_ascii_case("node_modules") {
                        continue;
                    }
                    // Do not follow a folder link out of the tree: it can lead to a network share.
                    let Ok(file_type) = entry.file_type() else { continue };
                    if !file_type.is_dir() || file_type.is_symlink() || is_reparse_point(&entry) {
                        continue;
                    }
                    let sub = entry.path();
                    #[cfg(unix)]
                    if guard::is_network_folder(&sub).unwrap_or(true) {
                        continue;
                    }
                    let candidate = sub.join(file_name);
                    let candidate_text = candidate.to_string_lossy().into_owned();
                    if candidate.is_file() && path_key(&candidate_text).ends_with(&wanted) {
                        return Some(candidate_text);
                    }
                    next.push(sub.to_string_lossy().into_owned());
                }
            }
            level = next;
        }
        None
    }
}

#[cfg(windows)]
fn is_reparse_point(entry: &fs::DirEntry) -> bool {
    use std::os::windows::fs::MetadataExt;
    entry.metadata().map_or(true, |m| m.file_attributes() & 0x400 != 0)
}

#[cfg(not(windows))]
fn is_reparse_point(_entry: &fs::DirEntry) -> bool {
    false
}

/// The path separator of this system.
pub const SEP: char = if cfg!(windows) { '\\' } else { '/' };

fn join(folder: &str, name: &str) -> String {
    if folder.ends_with(SEP) { format!("{folder}{name}") } else { format!("{folder}{SEP}{name}") }
}

/// True when a full path is inside a folder (not the folder itself). It
/// compares text only, with the path rules of this system.
pub fn is_inside_folder(full_path: &str, folder: &str) -> bool {
    let root = format!("{}{SEP}", folder.trim_end_matches(SEP));
    let (path, root) = (path_key(full_path), path_key(&root));
    path.starts_with(&root) && path.len() > root.len()
}

/// A URL scheme before the first colon. "C:\x" is a drive letter, not a scheme.
fn has_scheme(target: &str) -> bool {
    match target.find(':') {
        Some(colon) if colon > 1 => target[..colon].chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')),
        _ => false,
    }
}

fn is_invalid_path_char(c: char) -> bool {
    c == '\0' || (cfg!(windows) && (c == '|' || (c as u32) < 32))
}

fn is_invalid_file_name_char(c: char) -> bool {
    if cfg!(windows) {
        (c as u32) < 32 || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
    } else {
        c == '\0' || c == '/'
    }
}

fn non_empty(text: Option<String>) -> Option<String> {
    text.filter(|t| !t.trim().is_empty())
}

#[cfg(test)]
mod tests {
    //! The link checks.
    use super::*;
    use crate::guard::allow_none;

    struct Tree {
        _dir: tempfile::TempDir,
        root: String,
    }

    fn tree() -> Tree {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("links");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("near.md"), "").unwrap();
        fs::write(root.join("sub").join("deep.md"), "").unwrap();
        fs::write(dir.path().join("sibling.md"), "").unwrap();
        fs::write(root.join("data.csv"), "a,b\n").unwrap();
        fs::write(root.join("tool.exe"), "").unwrap();
        let root = full_path(&root.to_string_lossy()).unwrap();
        Tree { _dir: dir, root }
    }

    fn is_ignore(action: &LinkAction, reason: &str) -> bool {
        matches!(action, LinkAction::Ignore(r) if r == reason)
    }

    #[test]
    fn wikilinks_find_and_create_inside_the_folder() {
        let t = tree();
        let deny = LinkResolver::new(&allow_none);
        let root = Some(t.root.as_str());
        assert!(matches!(deny.resolve("wiki", "near", root), LinkAction::OpenFile { create: false, .. }), "finds an existing note");
        match deny.resolve("wiki", "deep", root) {
            LinkAction::OpenFile { create: false, path, .. } => assert!(path.ends_with(&format!("sub{SEP}deep.md"))),
            other => panic!("finds a note in a subfolder: {other:?}"),
        }
        assert_eq!(deny.resolve("wiki", "new note", root), LinkAction::OpenFile { path: join(&t.root, "new note.md"), create: true, heading: None });
        assert_eq!(deny.resolve("wiki", "sub/new", root), LinkAction::OpenFile { path: join(&join(&t.root, "sub"), "new.md"), create: true, heading: None });
        assert!(matches!(deny.resolve("wiki", "../escape", root), LinkAction::Ignore(_)), ".. does not create outside");
        assert!(matches!(deny.resolve("wiki", "sub/../../escape", root), LinkAction::Ignore(_)), ".. in the middle does not create");
        assert!(matches!(deny.resolve("wiki", "../sibling", root), LinkAction::OpenFile { create: false, .. }), ".. to an existing note opens it");
        assert!(is_ignore(&deny.resolve("wiki", "a:stream", root), "rooted name not allowed"));
        assert!(is_ignore(&deny.resolve("wiki", "/etc/evil", root), "rooted name not allowed"));
        assert!(matches!(deny.resolve("wiki", "near#Heading", root), LinkAction::OpenFile { heading: Some(h), .. } if h == "Heading"));
        assert!(is_ignore(&deny.resolve("wiki", "#Heading", root), "link to a heading in the same note"));
        assert!(is_ignore(&deny.resolve("wiki", "x", None), "the note has no folder yet"));
    }

    #[test]
    fn file_links_open_supported_types_only() {
        let t = tree();
        let deny = LinkResolver::new(&allow_none);
        let root = Some(t.root.as_str());
        assert_eq!(deny.resolve("file", "data.csv", root), LinkAction::OpenFile { path: join(&t.root, "data.csv"), create: false, heading: None });
        assert!(is_ignore(&deny.resolve("file", "tool.exe", root), "not a supported file type"));
        assert!(matches!(deny.resolve("wiki", "data", root), LinkAction::OpenFile { create: true, path, .. } if path.ends_with("data.md")));
        assert!(is_ignore(&deny.resolve("file", "missing.md", root), "file not found"));
        assert!(is_ignore(&deny.resolve("file", "x.md", None), "relative link in a note with no folder"));
    }

    #[test]
    fn urls() {
        let deny = LinkResolver::new(&allow_none);
        assert_eq!(deny.resolve("url", "https://example.com/a b", None), LinkAction::OpenUrl("https://example.com/a%20b".into()));
        assert!(is_ignore(&deny.resolve("url", "javascript:alert(1)", None), "scheme not allowed"));
        assert!(is_ignore(&deny.resolve("url", "ms-settings:privacy", None), "scheme not allowed"));
        assert!(is_ignore(&deny.resolve("url", "file://evil-host/share/x.md", None), "network path not allowed"));
    }

    #[test]
    fn inside_folder_compares_whole_names() {
        let (a, ab) = if cfg!(windows) { (r"C:\a\b\c.md", r"C:\a\b") } else { ("/a/b/c.md", "/a/b") };
        assert!(is_inside_folder(a, ab));
        assert!(!is_inside_folder(&a.replace("b", "bc"), ab));
        assert!(!is_inside_folder(ab, ab));
    }

    #[cfg(windows)]
    #[test]
    fn windows_unc_and_device_paths_are_refused_as_text() {
        let deny = LinkResolver::new(&allow_none);
        let allow_docs = |p: &NetworkPlace| matches!(p, NetworkPlace::Share(s) if s.eq_ignore_ascii_case(r"\\fileserver\docs\"));
        let allow_share = LinkResolver::new(&allow_docs);
        let t = tree();
        let root = Some(t.root.as_str());
        assert!(is_ignore(&deny.resolve("file", r"\\evil-host\share\x.md", root), "network path not allowed"));
        assert!(is_ignore(&deny.resolve("file", "//evil-host/share/x.md", root), "network path not allowed"));
        assert!(is_ignore(&deny.resolve("file", r"\\?\C:\Windows\x.md", root), "device path not allowed"));
        assert!(is_ignore(&deny.resolve("file", r"\\.\pipe\x.md", root), "device path not allowed"));
        assert!(is_ignore(&deny.resolve("file", r"\\?\UNC\evil-host\share\x.md", root), "device path not allowed"));
        assert!(!is_ignore(&allow_share.resolve("file", r"\\fileserver\docs\missing.md", None), "network path not allowed"), "the share of an open document passes the share check");
        assert!(is_ignore(&allow_share.resolve("file", r"\\otherserver\docs\x.md", None), "network path not allowed"));
        assert!(is_ignore(&deny.resolve("wiki", "note", Some(r"\\evil-host\share")), "network path not allowed"));
        assert!(is_ignore(&deny.resolve("file", "../../../../../../../../x.md", Some(r"C:\a\b")), "file not found"), "climbing to the drive root stays local");
        assert!(is_ignore(&deny.resolve("wiki", r"C:\Windows\Temp\evil", root), "rooted name not allowed"));
        assert!(is_ignore(&deny.resolve("wiki", r"\Windows\evil", root), "rooted name not allowed"));
        assert!(is_ignore(&deny.resolve("wiki", r"\\evil-host\share\x", root), "rooted name not allowed"));
        assert!(matches!(deny.resolve("wiki", "C:evil", root), LinkAction::Ignore(_)));
    }
}
