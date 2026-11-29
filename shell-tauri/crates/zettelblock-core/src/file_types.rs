//! The file type registry (ARCHITECTURE.md section 17). Only this module
//! knows the list of
//! extensions.

use crate::paths::{extension, file_name};

/// Live preview of markdown.
pub const MARKDOWN: &str = "markdown";
/// The file content as it is, with no markdown styling.
pub const PLAIN: &str = "plain";
/// A grid of the records of a CSV or TSV file.
pub const TABLE: &str = "table";
/// The view modes of a tab (17.1).
pub const MODES: [&str; 3] = [MARKDOWN, PLAIN, TABLE];
/// A CSV or TSV text with more characters than this shows as plain text (17.4).
/// The limit lets a text of 349,000 characters open in about 2.5 s.
pub const TABLE_SIZE_LIMIT: usize = 350_000;

pub fn is_mode(mode: Option<&str>) -> bool {
    mode.is_some_and(|m| MODES.contains(&m))
}

/// The error text for a mode value that is not known.
pub fn unknown_mode_message(mode: Option<&str>) -> String {
    format!("Unknown view mode \"{}\". Use markdown, plain, or table.", mode.unwrap_or(""))
}

/// The groups of file types. The open dialog filter and "Open with" use them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileKind {
    Markdown,
    Text,
    Data,
    Csv,
}

/// One supported extension, with its default view mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileType {
    /// With the dot, in lowercase, for example ".csv".
    pub extension: &'static str,
    pub default_mode: &'static str,
    pub kind: FileKind,
}

const fn t(extension: &'static str, default_mode: &'static str, kind: FileKind) -> FileType {
    FileType { extension, default_mode, kind }
}

/// The supported extensions, in the order of section 17.2.
pub const ALL: [FileType; 18] = [
    t(".md", MARKDOWN, FileKind::Markdown),
    t(".markdown", MARKDOWN, FileKind::Markdown),
    t(".mdown", MARKDOWN, FileKind::Markdown),
    t(".mkd", MARKDOWN, FileKind::Markdown),
    t(".mkdn", MARKDOWN, FileKind::Markdown),
    t(".mdx", MARKDOWN, FileKind::Markdown),
    t(".txt", PLAIN, FileKind::Text),
    t(".text", PLAIN, FileKind::Text),
    t(".log", PLAIN, FileKind::Text),
    t(".json", PLAIN, FileKind::Data),
    t(".jsonc", PLAIN, FileKind::Data),
    t(".yaml", PLAIN, FileKind::Data),
    t(".yml", PLAIN, FileKind::Data),
    t(".toml", PLAIN, FileKind::Data),
    t(".ini", PLAIN, FileKind::Data),
    t(".xml", PLAIN, FileKind::Data),
    t(".csv", TABLE, FileKind::Csv),
    t(".tsv", TABLE, FileKind::Csv),
];

/// The registry entry of a path, or None for an unknown extension or no path.
pub fn find(path: Option<&str>) -> Option<&'static FileType> {
    let ext = extension(path?);
    if ext.is_empty() {
        return None;
    }
    ALL.iter().find(|t| t.extension.eq_ignore_ascii_case(ext))
}

pub fn is_supported(path: Option<&str>) -> bool {
    find(path).is_some()
}

pub fn is_markdown(path: Option<&str>) -> bool {
    find(path).is_some_and(|t| t.kind == FileKind::Markdown)
}

/// True for .csv and .tsv. Only these files can show in table mode.
pub fn can_show_table(path: Option<&str>) -> bool {
    find(path).is_some_and(|t| t.kind == FileKind::Csv)
}

/// The file type that the editor gets: the lowercase extension without the
/// dot ("csv"), or None without a path or an extension. Unknown extensions
/// count too.
pub fn file_type_of(path: Option<&str>) -> Option<String> {
    let ext = extension(path?);
    (ext.len() > 1).then(|| ext[1..].to_lowercase())
}

/// The default view mode of a path. An untitled tab (None) is markdown. An
/// unknown extension, or no extension, is plain.
pub fn default_mode(path: Option<&str>) -> &'static str {
    match path {
        None => MARKDOWN,
        Some(_) => find(path).map_or(PLAIN, |t| t.default_mode),
    }
}

/// An error text when a mode cannot apply to a path, else None. The mode
/// must be known, and table mode is only for .csv and .tsv files.
pub fn check_mode(path: Option<&str>, mode: Option<&str>) -> Option<String> {
    if !is_mode(mode) {
        return Some(unknown_mode_message(mode));
    }
    if mode == Some(TABLE) && !can_show_table(path) {
        let name = path.map_or("An untitled tab", file_name);
        return Some(format!("{name} cannot show as a table. The table view is only for .csv and .tsv files."));
    }
    None
}

/// The mode that a tab shows for a requested mode (17.4): a table text with
/// more than TABLE_SIZE_LIMIT characters shows as plain, with "too large"
/// true. The caller checks the mode with `check_mode` first. `text_chars` is
/// the length in UTF-16 code units, as the editor counts it.
pub fn effective(requested: &str, text_chars: usize) -> (&str, bool) {
    if requested == TABLE && text_chars > TABLE_SIZE_LIMIT { (PLAIN, true) } else { (requested, false) }
}

/// True when two paths have the same extension. The case does not count.
pub fn same_extension(a: Option<&str>, b: Option<&str>) -> bool {
    let ea = a.map(extension);
    let eb = b.map(extension);
    match (ea, eb) {
        (Some(x), Some(y)) => x.eq_ignore_ascii_case(y),
        (None, None) => true,
        _ => false,
    }
}

/// The extensions of one kind, without the dot, for example ["csv", "tsv"].
pub fn extensions_of(kind: FileKind) -> Vec<&'static str> {
    ALL.iter().filter(|t| t.kind == kind).map(|t| &t.extension[1..]).collect()
}

/// The filters of the open and save dialogs (17.7), as (name, extensions
/// without the dot): "All supported files" first, then one entry for each
/// kind, then "All files".
pub fn dialog_filters() -> Vec<(&'static str, Vec<&'static str>)> {
    vec![
        ("All supported files", ALL.iter().map(|t| &t.extension[1..]).collect()),
        ("Markdown", extensions_of(FileKind::Markdown)),
        ("Text and logs", extensions_of(FileKind::Text)),
        ("Data and config", extensions_of(FileKind::Data)),
        ("CSV and TSV", extensions_of(FileKind::Csv)),
        ("All files", vec!["*"]),
    ]
}

/// The second line of the tab tooltip, for example "Plain text view".
pub fn view_label(mode: &str) -> &'static str {
    match mode {
        PLAIN => "Plain text view",
        TABLE => "Table view",
        _ => "Markdown view",
    }
}

/// The length of a text in UTF-16 code units, as the editor counts it.
pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

#[cfg(test)]
mod tests {
    //! The "File types and view modes (section 17)" checks.
    use super::*;

    fn mode(p: Option<&str>) -> &'static str {
        default_mode(p)
    }

    #[test]
    fn default_modes() {
        assert!(["a.md", "a.markdown", "a.mdx", "a.mkdn"].iter().all(|p| mode(Some(p)) == MARKDOWN));
        assert!(["a.txt", "a.text", "a.log"].iter().all(|p| mode(Some(p)) == PLAIN));
        assert!(["json", "jsonc", "yaml", "yml", "toml", "ini", "xml"].iter().all(|e| mode(Some(&format!("a.{e}"))) == PLAIN));
        assert!(mode(Some("a.csv")) == TABLE && mode(Some("a.tsv")) == TABLE);
        assert!(mode(Some("a.foo")) == PLAIN && mode(Some("Makefile")) == PLAIN && mode(Some("/x/.gitignore")) == PLAIN);
        assert_eq!(mode(None), MARKDOWN, "an untitled tab is markdown");
        assert!(mode(Some("A.MD")) == MARKDOWN && mode(Some("B.CSV")) == TABLE && mode(Some("c.Json")) == PLAIN, "case-insensitive");
    }

    #[test]
    fn file_type_is_the_lowercase_extension() {
        assert_eq!(file_type_of(Some("a.CSV")).as_deref(), Some("csv"));
        assert_eq!(file_type_of(Some("/x/y.Markdown")).as_deref(), Some("markdown"));
        assert_eq!(file_type_of(Some("a.foo")).as_deref(), Some("foo"));
        assert!(file_type_of(Some("Makefile")).is_none() && file_type_of(None).is_none() && file_type_of(Some("")).is_none());
    }

    #[test]
    fn table_and_registry() {
        assert!(can_show_table(Some("a.csv")) && can_show_table(Some("A.TSV")) && !can_show_table(Some("a.txt")) && !can_show_table(None));
        assert!(is_supported(Some("a.yml")) && !is_supported(Some("a.cs")) && !is_supported(Some("a.py")) && !is_supported(Some("Makefile")));
    }

    #[test]
    fn mode_checks() {
        assert!(check_mode(Some("a.csv"), Some("table")).is_none());
        assert!(check_mode(Some("a.txt"), Some("plain")).is_none() && check_mode(None, Some("plain")).is_none());
        assert!(check_mode(Some("a.txt"), Some("table")).unwrap().contains(".csv"));
        assert!(check_mode(None, Some("table")).is_some());
        assert!(check_mode(Some("a.md"), Some("source")).unwrap().contains("markdown, plain, or table"));
    }

    #[test]
    fn table_size_limit() {
        assert_eq!(effective(TABLE, 350_000), (TABLE, false));
        assert_eq!(effective(TABLE, 350_001), (PLAIN, true));
        assert_eq!(effective(PLAIN, 5_000_000), (PLAIN, false));
        assert_eq!(effective(MARKDOWN, 5_000_000), (MARKDOWN, false));
    }

    #[test]
    fn dialog_filters_and_labels() {
        let filters = dialog_filters();
        assert_eq!(filters.len(), 6);
        assert_eq!(filters[0].0, "All supported files");
        assert!(filters[0].1.contains(&"md") && filters[0].1.contains(&"csv") && filters[0].1.contains(&"jsonc"));
        let names: Vec<_> = filters.iter().map(|f| f.0).collect();
        assert_eq!(names, ["All supported files", "Markdown", "Text and logs", "Data and config", "CSV and TSV", "All files"]);
        assert_eq!(view_label(PLAIN), "Plain text view");
        assert_eq!(view_label(TABLE), "Table view");
        assert_eq!(view_label(MARKDOWN), "Markdown view");
    }

    #[test]
    fn utf16_length_counts_code_units() {
        assert_eq!(utf16_len("a\u{1F600}"), 3);
    }
}
