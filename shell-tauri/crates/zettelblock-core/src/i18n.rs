//! The UI language of the Shell (ARCHITECTURE.md 20).
//!
//! The UI text catalogs are flat JSON files (key
//! to text, `{name}` placeholders). The web layer and this module read the same
//! files, with no copy. The Shell uses the `native.*` keys: the macOS menu
//! bar, the dialog texts, the file type names, and the errors that the page
//! shows. What agents read stays English (20.3): zblock, MCP, and the refusal
//! texts. So the Shell functions keep their English errors, and only what the
//! page and the Shell's own dialogs show goes through `localize_error`, which
//! takes the text of the error's catalog key. An error without a key shows as
//! it is. A test of the app checks that no code writes a catalog text in place
//! of its key.

use std::collections::HashMap;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU8, Ordering};

use serde_json::Value;

use crate::error::ShellError;

const EN_JSON: &str = include_str!("../../../../publishing/copy/i18n/en.json");
const DE_JSON: &str = include_str!("../../../../publishing/copy/i18n/de.json");

/// The UI languages (the same list as `LANGUAGES` of the web layer).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    En,
    De,
}

/// The values of the setting `language` (11.6, 20.2).
pub const LANGUAGE_SETTINGS: [&str; 3] = ["system", "en", "de"];
pub const DEFAULT_LANGUAGE: &str = "system";

static CURRENT: AtomicU8 = AtomicU8::new(0);

type Catalog = HashMap<String, String>;

fn parse(json: &str) -> Catalog {
    match serde_json::from_str::<Value>(json) {
        Ok(Value::Object(map)) => map
            .into_iter()
            .filter(|(k, _)| !k.starts_with('@'))
            .filter_map(|(k, v)| v.as_str().map(|s| (k, s.to_owned())))
            .collect(),
        _ => Catalog::new(),
    }
}

fn catalog(lang: Lang) -> &'static Catalog {
    static EN: OnceLock<Catalog> = OnceLock::new();
    static DE: OnceLock<Catalog> = OnceLock::new();
    match lang {
        Lang::En => EN.get_or_init(|| parse(EN_JSON)),
        Lang::De => DE.get_or_init(|| parse(DE_JSON)),
    }
}

/// The language for a setting and the system locale ("de-DE", "de_AT.UTF-8",
/// "en-US"). `system` takes the locale, and a locale without a catalog gives English.
pub fn resolve(setting: &str, locale: Option<&str>) -> Lang {
    match setting {
        "de" => Lang::De,
        "en" => Lang::En,
        _ => {
            let primary = locale.unwrap_or("").split(['-', '_', '.']).next().unwrap_or("").to_ascii_lowercase();
            if primary == "de" { Lang::De } else { Lang::En }
        }
    }
}

pub fn set_language(lang: Lang) {
    CURRENT.store(lang as u8, Ordering::Relaxed);
}

pub fn language() -> Lang {
    if CURRENT.load(Ordering::Relaxed) == Lang::De as u8 { Lang::De } else { Lang::En }
}

/// The text of a key in the current language. A key that the language does not
/// have gives English, and a key that no catalog has gives the key itself.
pub fn t(key: &str) -> String {
    t_in(language(), key)
}

pub fn t_in(lang: Lang, key: &str) -> String {
    catalog(lang).get(key).or_else(|| catalog(Lang::En).get(key)).cloned().unwrap_or_else(|| key.to_owned())
}

/// The text of a key with its placeholders filled: `{name}` takes the value
/// named `name`, and `{}` takes the value named "".
pub fn tf(key: &str, values: &[(&str, &str)]) -> String {
    fill(&t(key), values)
}

/// A template with its placeholders filled: `{name}` takes the value named `name`, and `{}` takes
/// the value named "". A placeholder with no value stays as it is.
pub fn fill(template: &str, values: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        let Some(close) = rest[open..].find('}').map(|c| open + c) else { break };
        let name = &rest[open + 1..close];
        if name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            out.push_str(&rest[..open]);
            match values.iter().find(|(n, _)| *n == name) {
                Some((_, v)) => out.push_str(v),
                None => out.push_str(&rest[open..=close]),
            }
        } else {
            out.push_str(&rest[..=close]);
        }
        rest = &rest[close + 1..];
    }
    out.push_str(rest);
    out
}

/// The parts of a template: the literal texts and the placeholder names between them.
#[cfg(test)]
fn split(template: &str) -> (Vec<&str>, Vec<&str>) {
    let (mut lits, mut names) = (Vec::new(), Vec::new());
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        let Some(close) = rest[open..].find('}').map(|c| open + c) else { break };
        lits.push(&rest[..open]);
        names.push(&rest[open + 1..close]);
        rest = &rest[close + 1..];
    }
    lits.push(rest);
    (lits, names)
}

/// The name of a new sheet in the current language:
/// n = 1 gives "Untitled" ("Unbenannt"), n = 2 gives "Untitled 2", and so on.
pub fn untitled_name(n: usize) -> String {
    untitled_name_in(language(), n)
}

pub fn untitled_name_in(lang: Lang, n: usize) -> String {
    if n <= 1 { t_in(lang, "native.tabs.untitled") } else { fill(&t_in(lang, "native.tabs.untitled_n"), &[("n", &n.to_string())]) }
}

/// An error whose message is the English text of a catalog key, filled with its values. It keeps
/// the key and the values, so `localize_error` shows it in the UI language.
pub fn keyed_error(key: &'static str, values: Vec<(&'static str, String)>) -> ShellError {
    let pairs: Vec<(&str, &str)> = values.iter().map(|(name, value)| (*name, value.as_str())).collect();
    ShellError::other(fill(&t_in(Lang::En, key), &pairs)).with_key(key, values)
}

/// A Shell error in the current language, for the page and the Shell's dialogs only. An error
/// with a catalog key is the text of that key with the error's values. Any other shows its
/// message as it is.
pub fn localize_error(error: &ShellError) -> String {
    localize_error_in(language(), error)
}

pub fn localize_error_in(lang: Lang, error: &ShellError) -> String {
    match error.key {
        Some(key) => {
            let pairs: Vec<(&str, &str)> = error.values.iter().map(|(name, value)| (*name, value.as_str())).collect();
            fill(&t_in(lang, key), &pairs)
        }
        None => error.message.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_catalogs() {
        let (en, de) = (catalog(Lang::En), catalog(Lang::De));
        assert!(en.keys().filter(|k| k.starts_with("native.")).count() >= 80, "the native keys are there");
        for (key, text) in en.iter().filter(|(k, _)| k.starts_with("native.")) {
            let german = de.get(key).unwrap_or_else(|| panic!("de.json has {key}"));
            let mut a = split(text).1;
            let mut b = split(german).1;
            a.sort_unstable();
            b.sort_unstable();
            assert_eq!(a, b, "the same placeholders in {key}");
        }
    }

    #[test]
    fn language_choice() {
        assert_eq!(resolve("system", Some("de-DE")), Lang::De);
        assert_eq!(resolve("system", Some("de_AT.UTF-8")), Lang::De);
        assert_eq!(resolve("system", Some("en-US")), Lang::En);
        assert_eq!(resolve("system", Some("fr-FR")), Lang::En, "a language without a catalog gives English");
        assert_eq!(resolve("system", None), Lang::En);
        assert_eq!(resolve("en", Some("de-DE")), Lang::En);
        assert_eq!(resolve("de", Some("en-US")), Lang::De);
    }

    #[test]
    fn texts_and_placeholders() {
        assert_eq!(t_in(Lang::En, "native.dialogs.save"), "Save");
        assert_eq!(t_in(Lang::De, "native.menu_bar.file"), "Ablage", "the macOS name of the File menu");
        assert_eq!(fill(&t_in(Lang::De, "native.menu_bar.heading_x"), &[("n", "2")]), "Überschrift 2");
        assert_eq!(fill("Heading {n}", &[("n", "3")]), "Heading 3");
        assert_eq!(fill("Do you want to save {}?", &[("", "a.md")]), "Do you want to save a.md?");
        assert_eq!(fill("{path}\n{error}", &[("path", "C:\\a.md"), ("error", "full")]), "C:\\a.md\nfull");
        assert_eq!(fill("no {missing} value", &[]), "no {missing} value");
        assert_eq!(t_in(Lang::De, "no.such.key"), "no.such.key");
    }

    #[test]
    fn page_errors() {
        // English stays as it is: what agents read. (No set_language here: tests run in parallel.)
        let closed = keyed_error("native.shell.the_tab_closed", vec![]);
        assert_eq!(localize_error_in(Lang::En, &closed), "The tab closed.");
        assert_eq!(localize_error_in(Lang::De, &closed), t_in(Lang::De, "native.shell.the_tab_closed"));
        // The rename error ends on its list of characters, with no full stop.
        let rename = crate::rename::make_file_name("a:b", ".md").unwrap_err();
        assert_eq!(localize_error_in(Lang::De, &rename), "Dateinamen dürfen diese Zeichen nicht enthalten: \\\u{a0}/\u{a0}:\u{a0}*\u{a0}?\u{a0}\"\u{a0}<\u{a0}>\u{a0}|");
        let exists = keyed_error("native.shell.x_already_exists_in_this", vec![("file_name", "notes.md".to_owned())]);
        let german = localize_error_in(Lang::De, &exists);
        assert!(german.contains("notes.md") && german != exists.message, "{german}");
        // An error without a key shows its message in every language, even one with a catalog's
        // words: only the key gives another language.
        assert_eq!(localize_error_in(Lang::De, &ShellError::other("Something else.")), "Something else.");
        assert_eq!(localize_error_in(Lang::De, &ShellError::other("The tab closed.")), "The tab closed.");
    }

    /// An error with a key takes that key's text with its values, in either language.
    #[test]
    fn page_errors_by_key() {
        let key = "native.shell.x_already_exists_in_this";
        let english = fill(&t_in(Lang::En, key), &[("file_name", "notes.md")]);
        let keyed = ShellError::other(english.clone()).with_key(key, vec![("file_name", "notes.md".to_owned())]);
        assert_eq!(localize_error_in(Lang::De, &keyed), fill(&t_in(Lang::De, key), &[("file_name", "notes.md")]));
        assert_eq!(localize_error_in(Lang::En, &keyed), english);
        // The key decides, not the message: no template matches this one.
        let by_key = ShellError::other("Not the catalog's words.").with_key("native.web.new_sheets_can_only_be", vec![]);
        assert_eq!(localize_error_in(Lang::De, &by_key), t_in(Lang::De, "native.web.new_sheets_can_only_be"));
        assert_eq!(localize_error_in(Lang::En, &ShellError::other("Something else.")), "Something else.");
    }

    /// An error from a key has the English text and keeps the key and the values.
    #[test]
    fn an_error_from_a_key() {
        let e = keyed_error("native.web.new_sheets_can_only_be", vec![]);
        assert_eq!((e.message.as_str(), e.key), ("New sheets can only be saved to a folder on this computer.", Some("native.web.new_sheets_can_only_be")));
        assert_eq!(localize_error_in(Lang::De, &e), "Neue Zettel lassen sich nur in einem Ordner auf diesem Computer speichern.");
    }

    #[test]
    fn untitled_names() {
        assert_eq!((untitled_name_in(Lang::En, 1), untitled_name_in(Lang::En, 3)), ("Untitled".to_owned(), "Untitled 3".to_owned()));
        assert_eq!((untitled_name_in(Lang::De, 1), untitled_name_in(Lang::De, 2)), ("Unbenannt".to_owned(), "Unbenannt 2".to_owned()));
    }
}
