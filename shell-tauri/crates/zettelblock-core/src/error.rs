//! The error of a Shell call (ARCHITECTURE.md 18.3.5): a kind and the message for people.
//!
//! The message is English, as every caller gets it. The kind is for code that needs to tell
//! errors apart, so no code has to match the wording of a message. A kind that an agent can act
//! on has a public code, listed in `CODES`, which the control channel sends beside the message
//! ("code" in the error object). Codes are only ever added: a code once public keeps its name and
//! its meaning. An error of no kind (`Other`) has no code, and its error object is the message
//! alone.
//!
//! A message that comes from a catalog template also keeps its catalog key and the values of the
//! template, so the page can show it in the user's language. The key and the values never go on
//! the wire.

use std::fmt;
use std::io;

/// What went wrong, for code and for agents. `Other` is every error that nothing tells apart.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorKind {
    /// The user turned the agent action off in Settings. An agent asks the user, and does not retry.
    PermissionDenied,
    /// The app does not know the method, as an older app. A client falls back or gives up.
    UnknownMethod,
    /// No tab has the id, or no tab is open. An agent lists the tabs and fixes its call.
    NoSuchTab,
    /// The file does not exist. An agent fixes the path, or asks to create the file.
    FileNotFound,
    /// The file is larger than the app opens. Retrying does not help.
    FileTooLarge,
    /// The file is not text that the app can keep byte for byte. Retrying does not help.
    FileNotText,
    /// Another program changed the file just before the save or close, and nothing was written.
    /// The tab now holds that change. An agent reads the tab again before it writes.
    ChangedOnDisk,
    /// The tab has text that is nowhere else, so an agent cannot close it. An agent saves it to a
    /// path first, or asks the user.
    UnsavedText,
    /// The editor did not load or answer in time. An agent waits and tries again.
    EditorTimeout,
    /// A call that replaces a whole document named no tab. An agent names the tab by its id or path.
    TabRequired,
    /// Every other error.
    Other,
}

/// The public codes, in the order they were added. The one list that the documents and the
/// tests read. A code is only ever added at the end.
pub const CODES: [(ErrorKind, &str); 10] = [
    (ErrorKind::PermissionDenied, "permissionDenied"),
    (ErrorKind::UnknownMethod, "unknownMethod"),
    (ErrorKind::NoSuchTab, "noSuchTab"),
    (ErrorKind::FileNotFound, "fileNotFound"),
    (ErrorKind::FileTooLarge, "fileTooLarge"),
    (ErrorKind::FileNotText, "fileNotText"),
    (ErrorKind::ChangedOnDisk, "changedOnDisk"),
    (ErrorKind::UnsavedText, "unsavedText"),
    (ErrorKind::EditorTimeout, "editorTimeout"),
    (ErrorKind::TabRequired, "tabRequired"),
];

impl ErrorKind {
    /// The public code of the kind, or None for `Other`.
    pub const fn code(self) -> Option<&'static str> {
        let mut i = 0;
        while i < CODES.len() {
            if CODES[i].0 as u8 == self as u8 {
                return Some(CODES[i].1);
            }
            i += 1;
        }
        None
    }

    /// The kind of a public code, or `Other` for a code that this version does not know.
    pub fn from_code(code: &str) -> ErrorKind {
        CODES.iter().find(|(_, c)| *c == code).map_or(ErrorKind::Other, |(kind, _)| *kind)
    }
}

/// An error of the Shell: its kind and its message, and for a message from a catalog template,
/// the template's key and values.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShellError {
    pub kind: ErrorKind,
    pub message: String,
    /// The catalog key of the message's template, when it has one. Never on the wire.
    pub key: Option<&'static str>,
    /// The values of the template's placeholders, by name. Never on the wire.
    pub values: Vec<(&'static str, String)>,
}

impl ShellError {
    /// An error of a kind.
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        ShellError { kind, message: message.into(), key: None, values: Vec::new() }
    }

    /// An error that nothing tells apart.
    pub fn other(message: impl Into<String>) -> Self {
        ShellError::new(ErrorKind::Other, message)
    }

    /// The error for a tab id that no open tab has.
    pub fn no_such_tab(id: &str) -> Self {
        ShellError::new(ErrorKind::NoSuchTab, format!("No tab with id \"{id}\"."))
    }

    /// The refusal of a whole-document replace that names no tab: the focused tab is the user's tab,
    /// so the call never falls back to it. `focused` is its id and title, the example for the agent.
    pub fn tab_required(focused: Option<(&str, &str)>) -> Self {
        let example = focused.map_or_else(String::new, |(id, title)| format!(" (the focused tab is {id}, {title})"));
        ShellError::new(ErrorKind::TabRequired, format!("Name the tab whose whole text to replace, by its tab id or file path{example}."))
    }

    /// The same error, with the catalog key and values of its message.
    pub fn with_key(mut self, key: &'static str, values: Vec<(&'static str, String)>) -> Self {
        self.key = Some(key);
        self.values = values;
        self
    }

    /// The public code, or None.
    pub fn code(&self) -> Option<&'static str> {
        self.kind.code()
    }
}

impl fmt::Display for ShellError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ShellError {}

impl From<String> for ShellError {
    fn from(message: String) -> Self {
        ShellError::other(message)
    }
}

impl From<&str> for ShellError {
    fn from(message: &str) -> Self {
        ShellError::other(message)
    }
}

/// A file error: a file that `document_file::read` refuses gets its kind and its catalog key,
/// and any other error its message.
impl From<&io::Error> for ShellError {
    fn from(error: &io::Error) -> Self {
        match crate::document_file::refusal(error) {
            Some(refused) => {
                let kind = if refused.too_large { ErrorKind::FileTooLarge } else { ErrorKind::FileNotText };
                ShellError::new(kind, refused.to_string()).with_key(refused.key(), refused.values())
            }
            None => ShellError::other(io_message(error)),
        }
    }
}

pub fn io_message(error: &io::Error) -> String {
    let text = error.to_string();
    match error.raw_os_error() {
        Some(code) => text.strip_suffix(&format!(" (os error {code})")).unwrap_or(&text).to_owned(),
        None => text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_becomes_an_error_of_no_kind_with_the_same_message() {
        let e: ShellError = "The tab closed.".into();
        assert_eq!((e.kind, e.to_string(), e.code()), (ErrorKind::Other, "The tab closed.".to_owned(), None));
        let e: ShellError = format!("No tab with id \"{}\".", "t1").into();
        assert_eq!(e.message, "No tab with id \"t1\".");
    }

    /// The codes are the public contract: their names, their order, and that each kind has one.
    #[test]
    fn the_public_codes() {
        let names: Vec<&str> = CODES.iter().map(|(_, c)| *c).collect();
        assert_eq!(
            names,
            ["permissionDenied", "unknownMethod", "noSuchTab", "fileNotFound", "fileTooLarge", "fileNotText", "changedOnDisk", "unsavedText", "editorTimeout", "tabRequired"],
            "a code is only ever added at the end"
        );
        for (kind, code) in CODES {
            assert_eq!(kind.code(), Some(code));
            assert_eq!(ErrorKind::from_code(code), kind);
        }
        assert_eq!(ErrorKind::Other.code(), None);
        assert_eq!(ErrorKind::from_code("someLaterCode"), ErrorKind::Other, "a code of a newer app");
        assert_eq!(crate::permissions::ERROR_CODE, "permissionDenied");
    }

    /// The refusal of a whole-document replace that names no tab says what to do, with the focused
    /// tab as the example when there is one.
    #[test]
    fn a_whole_text_replace_needs_a_tab() {
        let e = ShellError::tab_required(Some(("t1", "notes.md")));
        assert_eq!((e.kind, e.code()), (ErrorKind::TabRequired, Some("tabRequired")));
        assert_eq!(e.message, "Name the tab whose whole text to replace, by its tab id or file path (the focused tab is t1, notes.md).");
        assert_eq!(ShellError::tab_required(None).message, "Name the tab whose whole text to replace, by its tab id or file path.");
    }

    #[test]
    fn a_file_error_shows_the_system_message_without_its_code() {
        for code in [2, 3, 5] {
            let error = io::Error::from_raw_os_error(code);
            let shown = ShellError::from(&error).message;
            assert!(!shown.contains("os error"), "{shown}");
            assert_eq!(format!("{shown} (os error {code})"), error.to_string());
        }
        let own = io::Error::other("The disk is full (os error 112)");
        assert_eq!(ShellError::from(&own).message, "The disk is full (os error 112)");
    }

    #[test]
    fn a_refused_file_gets_its_kind_and_its_catalog_key() {
        let dir = tempfile::tempdir().unwrap();
        let picture = dir.path().join("a.png");
        std::fs::write(&picture, b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR").unwrap();
        let e = ShellError::from(&crate::document_file::read(&picture).unwrap_err());
        assert_eq!((e.kind, e.key), (ErrorKind::FileNotText, Some("native.shell.x_is_not_a_text_file")));
        assert_eq!(e.values, [("name", "a.png".to_owned())]);
        assert_eq!(e.message, "a.png is not a text file that Zettelblock can read, so it stays unchanged.");
        let gone = ShellError::from(&crate::document_file::read(&dir.path().join("none.md")).unwrap_err());
        assert_eq!((gone.kind, gone.key), (ErrorKind::Other, None), "any other file error keeps its message only");
    }
}
