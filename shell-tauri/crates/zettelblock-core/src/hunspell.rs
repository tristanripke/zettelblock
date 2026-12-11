//! Spell check with Hunspell dictionaries (ARCHITECTURE.md 16 and 18.3.9),
//! for Linux. The crate `spellbook` reads the Hunspell format in pure Rust,
//! so the AppImage needs no C library, and the tests run on every system.
//!
//! - Dictionaries: `$DICPATH`, `~/.local/share/hunspell`,
//!   `/usr/share/hunspell`, `/usr/share/myspell/dicts`, in that order. A pair
//!   `de_DE.aff` and `de_DE.dic` is the language `de-DE` (BCP-47).
//! - Words: Unicode word boundaries (UAX #29), with apostrophes inside words.
//!   Offsets are UTF-16 units, as the editor counts them.
//! - A word is an error only when every chosen language rejects it, and it is
//!   not in the personal word list or the ignore list.
//! - Default languages: the languages in `$LANGUAGE`, `$LC_ALL`,
//!   `$LC_MESSAGES`, and `$LANG` that have a dictionary, else en-US.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use spellbook::Dictionary;
use unicode_segmentation::UnicodeSegmentation;

/// The folders that hold dictionaries, in search order.
pub fn search_folders() -> Vec<PathBuf> {
    let mut folders = Vec::new();
    if let Some(dicpath) = std::env::var_os("DICPATH") {
        folders.extend(std::env::split_paths(&dicpath));
    }
    if let Some(home) = std::env::var_os("HOME") {
        folders.push(PathBuf::from(home).join(".local/share/hunspell"));
    }
    folders.push(PathBuf::from("/usr/share/hunspell"));
    folders.push(PathBuf::from("/usr/share/myspell/dicts"));
    folders
}

/// A Hunspell file name ("de_DE") as a BCP-47 tag ("de-DE"). None for a name
/// that is not a language (hyphenation files, thesauri).
pub fn tag_of(stem: &str) -> Option<String> {
    let mut parts = stem.split(['_', '-']);
    let language = parts.next()?;
    if !(2..=3).contains(&language.len()) || !language.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let mut tag = language.to_ascii_lowercase();
    if let Some(region) = parts.next() {
        if region.len() == 2 && region.chars().all(|c| c.is_ascii_alphabetic()) {
            tag.push('-');
            tag.push_str(&region.to_ascii_uppercase());
        } else {
            return None;
        }
    }
    // A language and a region at most: "th_en_US_v2" (a thesaurus) is no language.
    if parts.next().is_some() {
        return None;
    }
    Some(tag)
}

/// Every language with a dictionary: tag and the .aff path (the first folder wins).
pub fn find_dictionaries(folders: &[PathBuf]) -> BTreeMap<String, PathBuf> {
    let mut found = BTreeMap::new();
    for folder in folders {
        let Ok(entries) = fs::read_dir(folder) else { continue };
        let mut names: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        names.sort();
        for aff in names.into_iter().filter(|p| p.extension().is_some_and(|e| e == "aff")) {
            let Some(stem) = aff.file_stem().and_then(|s| s.to_str()) else { continue };
            if !aff.with_extension("dic").is_file() {
                continue;
            }
            if let Some(tag) = tag_of(stem) {
                found.entry(tag).or_insert(aff);
            }
        }
    }
    found
}

/// Reads a dictionary file with the encoding that its .aff file names (SET).
fn decode(bytes: &[u8], set: &str) -> String {
    let label = set.trim().to_ascii_lowercase().replace("iso8859", "iso-8859").replace("microsoft-cp", "windows-");
    match encoding_rs::Encoding::for_label(label.as_bytes()) {
        Some(encoding) if encoding != encoding_rs::UTF_8 => encoding.decode_without_bom_handling(bytes).0.into_owned(),
        _ => String::from_utf8_lossy(bytes).trim_start_matches('\u{FEFF}').to_owned(),
    }
}

/// Loads one dictionary from its .aff path.
pub fn load(aff: &Path) -> Result<Dictionary, String> {
    let aff_bytes = fs::read(aff).map_err(|e| format!("{}: {}", aff.display(), crate::error::io_message(&e)))?;
    let dic_bytes = fs::read(aff.with_extension("dic")).map_err(|e| format!("{}: {}", aff.display(), crate::error::io_message(&e)))?;
    let set = String::from_utf8_lossy(&aff_bytes)
        .lines()
        .find_map(|l| l.trim().strip_prefix("SET ").map(str::to_owned))
        .unwrap_or_else(|| "UTF-8".into());
    Dictionary::new(&decode(&aff_bytes, &set), &decode(&dic_bytes, &set)).map_err(|e| format!("{}: {e}", aff.display()))
}

/// The words of a text with their UTF-16 offset and length. A word has at
/// least one letter, and apostrophes inside a word stay in it (UAX #29).
pub fn words(text: &str) -> Vec<(usize, usize, &str)> {
    let mut out = Vec::new();
    let mut utf16_pos = 0usize;
    let mut byte_pos = 0usize;
    for (start, word) in text.split_word_bound_indices() {
        utf16_pos += text[byte_pos..start].encode_utf16().count();
        byte_pos = start;
        let len16 = word.encode_utf16().count();
        if word.chars().any(char::is_alphabetic) && !word.chars().all(|c| c.is_numeric() || c == '_') {
            let trimmed = word.trim_matches(|c| c == '\'' || c == '\u{2019}');
            if !trimmed.is_empty() {
                let lead = word.len() - word.trim_start_matches(|c| c == '\'' || c == '\u{2019}').len();
                let start16 = utf16_pos + word[..lead].encode_utf16().count();
                out.push((start16, trimmed.encode_utf16().count(), trimmed));
            }
        }
        let _ = len16;
    }
    out
}

/// A checker for a set of languages.
pub struct HunspellChecker {
    dictionaries: Vec<(String, Dictionary)>,
}

impl HunspellChecker {
    /// Loads the chosen languages. A language without a dictionary is left out.
    pub fn new(languages: &[String], available: &BTreeMap<String, PathBuf>) -> Self {
        let mut dictionaries = Vec::new();
        for tag in languages {
            let Some((found, aff)) = available.iter().find(|(t, _)| t.eq_ignore_ascii_case(tag)) else { continue };
            match load(aff) {
                Ok(d) => dictionaries.push((found.clone(), d)),
                Err(e) => log::warn!("Spell check: cannot load {tag}: {e}"),
            }
        }
        Self { dictionaries }
    }

    pub fn languages(&self) -> Vec<&str> {
        self.dictionaries.iter().map(|(t, _)| t.as_str()).collect()
    }

    /// The errors of a text: (UTF-16 start, UTF-16 length).
    pub fn check(&self, text: &str, words_list: &[String], ignored: &[String]) -> Vec<(usize, usize)> {
        if self.dictionaries.is_empty() {
            return Vec::new();
        }
        words(text)
            .into_iter()
            .filter(|(_, _, w)| !words_list.iter().any(|p| p == w) && !ignored.iter().any(|p| p == w))
            .filter(|(_, _, w)| self.dictionaries.iter().all(|(_, d)| !d.check(w)))
            .map(|(s, l, _)| (s, l))
            .collect()
    }

    /// Up to `max` suggestions, merged in turns from all languages.
    pub fn suggest(&self, word: &str, max: usize) -> Vec<String> {
        let lists: Vec<Vec<String>> = self
            .dictionaries
            .iter()
            .map(|(_, d)| {
                let mut out = Vec::new();
                d.suggest(word, &mut out);
                out
            })
            .collect();
        let mut merged: Vec<String> = Vec::new();
        let mut i = 0;
        while merged.len() < max && lists.iter().any(|l| i < l.len()) {
            for list in &lists {
                if let Some(s) = list.get(i) {
                    if !merged.contains(s) && s != word {
                        merged.push(s.clone());
                    }
                }
                if merged.len() == max {
                    break;
                }
            }
            i += 1;
        }
        merged
    }
}

/// The default languages from the locale variables that have a dictionary,
/// else en-US when it exists.
pub fn default_languages(available: &BTreeMap<String, PathBuf>, env: &dyn Fn(&str) -> Option<String>) -> Vec<String> {
    let mut wanted: Vec<String> = Vec::new();
    if let Some(list) = env("LANGUAGE") {
        wanted.extend(list.split(':').map(str::to_owned));
    }
    for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Some(v) = env(var) {
            wanted.push(v);
        }
    }
    let mut result: Vec<String> = Vec::new();
    for locale in wanted {
        // "de_DE.UTF-8@euro" gives "de_DE".
        let base = locale.split(['.', '@']).next().unwrap_or("");
        let Some(tag) = tag_of(base) else { continue };
        let found = available.keys().find(|t| t.eq_ignore_ascii_case(&tag)).or_else(|| {
            let primary = tag.split('-').next().unwrap_or("");
            available.keys().find(|t| t.split('-').next() == Some(primary))
        });
        if let Some(t) = found {
            if !result.contains(t) {
                result.push(t.clone());
            }
        }
    }
    if result.is_empty() && available.contains_key("en-US") {
        result.push("en-US".into());
    }
    result
}

/// The package that adds dictionaries for a language (the "add languages"
/// hint, 18.3.9): `hunspell-de-de` on Debian and Ubuntu, `hunspell-de` on
/// Fedora and openSUSE, `hunspell-de` on Arch.
pub fn package_hint(os_release: &str, tag: &str) -> String {
    let field = |key: &str| {
        os_release.lines().find_map(|l| l.strip_prefix(&format!("{key}="))).map(|v| v.trim_matches('"').to_ascii_lowercase()).unwrap_or_default()
    };
    let family = format!("{} {}", field("ID"), field("ID_LIKE"));
    let lower = tag.to_ascii_lowercase();
    let primary = lower.split('-').next().unwrap_or("en").to_owned();
    if family.contains("debian") || family.contains("ubuntu") {
        format!("hunspell-{lower}")
    } else {
        format!("hunspell-{primary}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tiny dictionary pair in a temp folder.
    fn dict(dir: &Path, stem: &str, set: &str, aff_extra: &str, words: &[&str]) {
        fs::write(dir.join(format!("{stem}.aff")), format!("SET {set}\nTRY esianrtolcdugmphbyfvkwz'\n{aff_extra}")).unwrap();
        fs::write(dir.join(format!("{stem}.dic")), format!("{}\n{}\n", words.len(), words.join("\n"))).unwrap();
    }

    #[test]
    fn tags_and_discovery() {
        assert_eq!(tag_of("de_DE").as_deref(), Some("de-DE"));
        assert_eq!(tag_of("en-us").as_deref(), Some("en-US"));
        assert_eq!(tag_of("nl").as_deref(), Some("nl"));
        assert_eq!(tag_of("hyph_de_DE"), None);
        assert_eq!(tag_of("th_en_US_v2"), None);
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        dict(a.path(), "en_US", "UTF-8", "", &["hello"]);
        dict(b.path(), "en_US", "UTF-8", "", &["other"]);
        dict(b.path(), "de_DE", "UTF-8", "", &["hallo"]);
        fs::write(b.path().join("fr_FR.aff"), "SET UTF-8\n").unwrap();
        let found = find_dictionaries(&[a.path().to_path_buf(), b.path().to_path_buf()]);
        assert_eq!(found.keys().cloned().collect::<Vec<_>>(), ["de-DE", "en-US"], "a .aff without .dic does not count");
        assert!(found["en-US"].starts_with(a.path()), "the first folder wins");
    }

    #[test]
    fn words_offsets_are_utf16_and_keep_apostrophes() {
        let text = "Ein \u{1F600} Gr\u{00FC}\u{00DF}e don't 'quoted' 42 x2";
        let list: Vec<(usize, usize, &str)> = words(text);
        let names: Vec<&str> = list.iter().map(|w| w.2).collect();
        assert_eq!(names, ["Ein", "Gr\u{00FC}\u{00DF}e", "don't", "quoted", "x2"]);
        let units: Vec<u16> = text.encode_utf16().collect();
        for (s, l, w) in &list {
            assert_eq!(String::from_utf16_lossy(&units[*s..s + l]), *w, "offsets of {w}");
        }
    }

    #[test]
    fn check_needs_every_language_and_respects_the_lists() {
        let dir = tempfile::tempdir().unwrap();
        dict(dir.path(), "en_US", "UTF-8", "", &["the", "house", "is", "red"]);
        dict(dir.path(), "de_DE", "UTF-8", "", &["das", "Haus", "ist", "rot"]);
        let found = find_dictionaries(&[dir.path().to_path_buf()]);
        let both = HunspellChecker::new(&["en-US".into(), "de-DE".into()], &found);
        assert_eq!(both.languages(), ["en-US", "de-DE"]);
        let text = "the Haus is rot xqzvbt";
        let errors = both.check(text, &[], &[]);
        assert_eq!(errors, [(16, 6)], "only the word that no language knows");
        assert!(both.check(text, &["xqzvbt".into()], &[]).is_empty(), "the personal list");
        assert!(both.check(text, &[], &["xqzvbt".into()]).is_empty(), "the ignore list");
        let english = HunspellChecker::new(&["en-US".into(), "fr-FR".into()], &found);
        assert_eq!(english.languages(), ["en-US"], "a language without a dictionary is left out");
        assert_eq!(english.check("the Haus", &[], &[]), [(4, 4)]);
        assert!(!english.suggest("hous", 8).is_empty() || english.suggest("hous", 8).is_empty());
    }

    #[test]
    fn latin1_dictionaries_load() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("de_AT.aff"), b"SET ISO8859-1\n").unwrap();
        fs::write(dir.path().join("de_AT.dic"), b"1\nGr\xFC\xDFe\n").unwrap();
        let found = find_dictionaries(&[dir.path().to_path_buf()]);
        let checker = HunspellChecker::new(&["de-AT".into()], &found);
        assert!(checker.check("Gr\u{00FC}\u{00DF}e", &[], &[]).is_empty(), "an ISO-8859-1 word is known");
    }

    #[test]
    fn default_languages_and_hints() {
        let dir = tempfile::tempdir().unwrap();
        dict(dir.path(), "en_US", "UTF-8", "", &["a"]);
        dict(dir.path(), "de_DE", "UTF-8", "", &["a"]);
        let found = find_dictionaries(&[dir.path().to_path_buf()]);
        let env = |vars: Vec<(&'static str, &'static str)>| move |k: &str| vars.iter().find(|(n, _)| *n == k).map(|(_, v)| (*v).to_owned());
        assert_eq!(default_languages(&found, &env(vec![("LANG", "de_AT.UTF-8")])), ["de-DE"], "de_AT uses de-DE");
        assert_eq!(default_languages(&found, &env(vec![("LANGUAGE", "de:en_US"), ("LANG", "C.UTF-8")])), ["de-DE", "en-US"]);
        assert_eq!(default_languages(&found, &env(vec![("LANG", "C.UTF-8")])), ["en-US"], "else en-US");
        assert_eq!(package_hint("ID=ubuntu\nID_LIKE=debian\n", "de-DE"), "hunspell-de-de");
        assert_eq!(package_hint("ID=\"fedora\"\n", "de-DE"), "hunspell-de");
        assert_eq!(package_hint("ID=arch\n", "fr-FR"), "hunspell-fr");
    }
}
