//! Spell check (ARCHITECTURE.md 16 and 18.3.9).
//!
//! Windows: the Windows Spell Checking API (ISpellCheckerFactory,
//! ISpellChecker) on one MTA thread. A word is an error only when every
//! chosen language reports it, and it is not in the personal word list or in
//! the ignore list of this session. Offsets are UTF-16, as the editor counts
//! them. It never writes to the Windows user dictionary.
//!
//! macOS: NSSpellChecker (written, first run in the Mac run). Linux:
//! Hunspell dictionaries through spellbook.

use std::sync::mpsc::{self, Sender};

use serde_json::{Value, json};

#[cfg_attr(not(windows), allow(dead_code))]
pub const MAX_SUGGESTIONS: usize = 8;

/// One misspelled range of a chunk, in UTF-16 units.
pub type Range = (usize, usize);

enum Job {
    Configure { languages: Vec<String>, words: Vec<String> },
    Ignore(String),
    Supported(Sender<Vec<String>>),
    Check(Vec<String>, Sender<Vec<Vec<Range>>>),
    Suggest(String, Sender<Vec<String>>),
}

pub struct SpellService {
    tx: Sender<Job>,
}

impl SpellService {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel::<Job>();
        std::thread::Builder::new()
            .name("zettelblock-spell".into())
            .spawn(move || {
                let mut worker = imp::Worker::new();
                for job in rx {
                    match job {
                        Job::Configure { languages, words } => worker.configure(languages, words),
                        Job::Ignore(word) => worker.ignore(word),
                        Job::Supported(reply) => {
                            let _ = reply.send(worker.supported());
                        }
                        Job::Check(texts, reply) => {
                            let _ = reply.send(texts.iter().map(|t| worker.check(t)).collect());
                        }
                        Job::Suggest(word, reply) => {
                            let _ = reply.send(worker.suggest(&word));
                        }
                    }
                }
            })
            .expect("the spell thread starts");
        Self { tx }
    }

    /// Sets the languages and the personal word list. The next check uses them.
    pub fn configure(&self, languages: Vec<String>, words: Vec<String>) {
        let _ = self.tx.send(Job::Configure { languages, words });
    }

    /// Ignores a word until the app closes.
    pub fn ignore(&self, word: &str) {
        let _ = self.tx.send(Job::Ignore(word.to_owned()));
    }

    /// The tags of every language that the system can check, sorted.
    pub fn supported(&self) -> Vec<String> {
        let (tx, rx) = mpsc::channel();
        let _ = self.tx.send(Job::Supported(tx));
        rx.recv().unwrap_or_default()
    }

    /// The errors of each text.
    pub fn check(&self, texts: Vec<String>) -> Vec<Vec<Range>> {
        let n = texts.len();
        let (tx, rx) = mpsc::channel();
        let _ = self.tx.send(Job::Check(texts, tx));
        rx.recv().unwrap_or_else(|_| vec![Vec::new(); n])
    }

    /// Up to 8 suggestions, merged from all languages in language order.
    pub fn suggest(&self, word: &str) -> Vec<String> {
        let (tx, rx) = mpsc::channel();
        let _ = self.tx.send(Job::Suggest(word.to_owned(), tx));
        rx.recv().unwrap_or_default()
    }
}

/// The spellInfo result (19.4, 18.3.9).
pub fn spell_info(supported: &[String]) -> Value {
    let add_hint = if cfg!(windows) {
        json!({ "kind": "settings", "target": "ms-settings:regionlanguage" })
    } else if cfg!(target_os = "macos") {
        json!({ "kind": "none" })
    } else {
        // The package for the first language of the user, for this distribution.
        let os_release = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
        let tag = imp::user_languages().into_iter().next().unwrap_or_else(|| "en-US".into());
        json!({ "kind": "packages", "target": zettelblock_core::hunspell::package_hint(&os_release, &tag) })
    };
    let list: Vec<Value> = supported.iter().map(|tag| json!({ "tag": tag, "name": imp::display_name(tag) })).collect();
    json!({ "supported": list, "addHint": add_hint })
}

/// The default languages: the display languages and keyboard languages of
/// the user that the system can check, in that order, else en-US.
/// The first language of the user, as a BCP-47 tag ("de-DE"), or None: the
/// `locale` of the host message and the base of the UI language (20.2).
pub fn system_locale() -> Option<String> {
    imp::user_languages().into_iter().find(|t| !t.is_empty())
}

pub fn default_languages(supported: &[String]) -> Vec<String> {
    let primary = |t: &str| t.split('-').next().unwrap_or("").to_owned();
    let mut result: Vec<String> = Vec::new();
    for tag in imp::user_languages() {
        let found = supported
            .iter()
            .find(|s| s.eq_ignore_ascii_case(&tag))
            .or_else(|| {
                let main = imp::main_region(&primary(&tag));
                supported.iter().find(|s| s.eq_ignore_ascii_case(&main))
            })
            .or_else(|| supported.iter().find(|s| primary(s).eq_ignore_ascii_case(&primary(&tag))));
        if let Some(m) = found {
            if !result.iter().any(|r| r.eq_ignore_ascii_case(m)) {
                result.push(m.clone());
            }
        }
    }
    if result.is_empty() {
        if let Some(en) = supported.iter().find(|s| s.eq_ignore_ascii_case("en-US")) {
            result.push(en.clone());
        }
    }
    result
}

/// A range is an error when every other language reports an overlapping
/// error, and the word is not in the personal list or the ignore list.
fn combine(text: &[u16], per_language: &[Vec<Range>], words: &[String], ignored: &[String]) -> Vec<Range> {
    let Some((first, others)) = per_language.split_first() else { return Vec::new() };
    first
        .iter()
        .filter(|(s, l)| others.iter().all(|o| o.iter().any(|(os, ol)| *os < s + l && *s < os + ol)))
        .filter(|(s, l)| {
            let word = String::from_utf16_lossy(&text[*s..s + l]);
            !words.contains(&word) && !ignored.contains(&word)
        })
        .copied()
        .collect()
}

#[cfg(windows)]
mod imp {
    use windows::Win32::Globalization::{
        GetLocaleInfoEx, GetUserPreferredUILanguages, ISpellChecker, ISpellCheckerFactory, LCIDToLocaleName, LOCALE_SLOCALIZEDDISPLAYNAME,
        MUI_LANGUAGE_NAME, ResolveLocaleName, SpellCheckerFactory,
    };
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree, IEnumString};
    use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayoutList;
    use windows::core::{HSTRING, PWSTR};

    use super::{MAX_SUGGESTIONS, Range, combine};

    pub struct Worker {
        factory: Option<ISpellCheckerFactory>,
        languages: Vec<String>,
        words: Vec<String>,
        ignored: Vec<String>,
        checkers: Option<Vec<ISpellChecker>>,
    }

    fn read_all(e: Option<IEnumString>, max: usize) -> Vec<String> {
        let Some(e) = e else { return Vec::new() };
        let mut out = Vec::new();
        while out.len() < max {
            let mut item = [PWSTR::null()];
            let mut fetched = 0u32;
            // SAFETY: one slot and a fetched counter, and the string is freed below.
            let hr = unsafe { e.Next(&mut item, Some(&mut fetched)) };
            if hr.is_err() || fetched == 0 || item[0].is_null() {
                break;
            }
            // SAFETY: the enumerator returned a valid NUL-terminated string from CoTaskMemAlloc.
            unsafe {
                out.push(item[0].to_string().unwrap_or_default());
                CoTaskMemFree(Some(item[0].0 as *const _));
            }
        }
        out
    }

    impl Worker {
        pub fn new() -> Self {
            // SAFETY: the spell thread joins the multithreaded apartment once.
            let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            Self { factory: None, languages: Vec::new(), words: Vec::new(), ignored: Vec::new(), checkers: None }
        }

        fn factory(&mut self) -> Option<&ISpellCheckerFactory> {
            if self.factory.is_none() {
                // SAFETY: a plain COM activation on an MTA thread.
                self.factory = unsafe { CoCreateInstance(&SpellCheckerFactory, None, CLSCTX_INPROC_SERVER) }.ok();
            }
            self.factory.as_ref()
        }

        pub fn configure(&mut self, languages: Vec<String>, words: Vec<String>) {
            let mut distinct: Vec<String> = Vec::new();
            for l in languages {
                if !distinct.iter().any(|d| d.eq_ignore_ascii_case(&l)) {
                    distinct.push(l);
                }
            }
            if distinct.len() != self.languages.len() || distinct.iter().zip(&self.languages).any(|(a, b)| !a.eq_ignore_ascii_case(b)) {
                self.checkers = None;
            }
            self.languages = distinct;
            self.words = words;
        }

        pub fn ignore(&mut self, word: String) {
            if !self.ignored.contains(&word) {
                self.ignored.push(word);
            }
        }

        pub fn supported(&mut self) -> Vec<String> {
            let Some(f) = self.factory() else { return Vec::new() };
            // SAFETY: a valid factory.
            let mut list = read_all(unsafe { f.SupportedLanguages() }.ok(), usize::MAX);
            list.sort_by_key(|t| t.to_lowercase());
            list.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
            list
        }

        fn checkers(&mut self) -> Vec<ISpellChecker> {
            if let Some(c) = &self.checkers {
                return c.clone();
            }
            let languages = self.languages.clone();
            let mut list = Vec::new();
            if let Some(f) = self.factory() {
                for tag in &languages {
                    let h = HSTRING::from(tag.as_str());
                    // SAFETY: valid factory and tag string.
                    let supported = unsafe { f.IsSupported(&h) }.map(|b| b.as_bool()).unwrap_or(false);
                    if !supported {
                        log::info!("Spell check: Windows has no checker for {tag}.");
                        continue;
                    }
                    // SAFETY: valid factory and tag string.
                    match unsafe { f.CreateSpellChecker(&h) } {
                        Ok(c) => list.push(c),
                        Err(e) => log::warn!("Spell check: cannot make a checker for {tag}: {e}"),
                    }
                }
            }
            self.checkers = Some(list.clone());
            list
        }

        fn errors(checker: &ISpellChecker, text: &HSTRING, len: usize) -> Vec<Range> {
            let mut out = Vec::new();
            // SAFETY: a valid checker and text.
            let Ok(errors) = (unsafe { checker.Check(text) }) else { return out };
            loop {
                let mut error = None;
                // SAFETY: one out slot.
                if unsafe { errors.Next(&mut error) } != windows::Win32::Foundation::S_OK {
                    break;
                }
                let Some(error) = error else { break };
                // SAFETY: a valid error object.
                let (start, length, action) = unsafe { (error.StartIndex(), error.Length(), error.CorrectiveAction()) };
                if let (Ok(s), Ok(l), Ok(a)) = (start, length, action) {
                    let (s, l) = (s as usize, l as usize);
                    if a.0 != 0 && l > 0 && s + l <= len {
                        out.push((s, l));
                    }
                }
            }
            out
        }

        pub fn check(&mut self, text: &str) -> Vec<Range> {
            let checkers = self.checkers();
            if checkers.is_empty() || text.trim().is_empty() {
                return Vec::new();
            }
            let units: Vec<u16> = text.encode_utf16().collect();
            let h = HSTRING::from(text);
            let per: Vec<Vec<Range>> = checkers.iter().map(|c| Self::errors(c, &h, units.len())).collect();
            combine(&units, &per, &self.words, &self.ignored)
        }

        pub fn suggest(&mut self, word: &str) -> Vec<String> {
            let h = HSTRING::from(word);
            // SAFETY: valid checkers and word.
            let lists: Vec<Vec<String>> = self.checkers().iter().map(|c| read_all(unsafe { c.Suggest(&h) }.ok(), MAX_SUGGESTIONS)).collect();
            let mut merged: Vec<String> = Vec::new();
            let mut i = 0;
            while merged.len() < MAX_SUGGESTIONS && lists.iter().any(|l| i < l.len()) {
                for list in &lists {
                    if let Some(s) = list.get(i) {
                        if !merged.contains(s) && s != word {
                            merged.push(s.clone());
                        }
                    }
                    if merged.len() == MAX_SUGGESTIONS {
                        break;
                    }
                }
                i += 1;
            }
            merged
        }
    }

    fn wide_to_string(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    }

    /// The display languages, then the keyboard languages of the user.
    pub fn user_languages() -> Vec<String> {
        let mut out = Vec::new();
        let (mut count, mut len) = (0u32, 0u32);
        // SAFETY: the first call asks for the buffer size, and the second fills it.
        unsafe {
            if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, None, &mut len).is_ok() && len > 0 {
                let mut buf = vec![0u16; len as usize];
                if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, Some(PWSTR(buf.as_mut_ptr())), &mut len).is_ok() {
                    out.extend(buf.split(|&c| c == 0).filter(|s| !s.is_empty()).map(String::from_utf16_lossy));
                }
            }
            let n = GetKeyboardLayoutList(None);
            if n > 0 {
                let mut layouts = vec![Default::default(); n as usize];
                let n = GetKeyboardLayoutList(Some(&mut layouts));
                for hkl in layouts.iter().take(n.max(0) as usize) {
                    let lang_id = (hkl.0 as usize & 0xFFFF) as u32;
                    let mut name = [0u16; 85];
                    if LCIDToLocaleName(lang_id, Some(&mut name), 0) > 0 {
                        out.push(wide_to_string(&name));
                    }
                }
            }
        }
        out
    }

    /// The specific culture of a language: "en" gives "en-US".
    pub fn main_region(language: &str) -> String {
        let mut name = [0u16; 85];
        // SAFETY: a valid input string and output buffer.
        if unsafe { ResolveLocaleName(&HSTRING::from(language), Some(&mut name)) } > 0 {
            let resolved = wide_to_string(&name);
            if !resolved.is_empty() {
                return resolved;
            }
        }
        language.to_owned()
    }

    /// The name of a language for the user, for example "German (Germany)".
    pub fn display_name(tag: &str) -> String {
        let mut buf = [0u16; 256];
        // SAFETY: a valid tag and output buffer.
        let n = unsafe { GetLocaleInfoEx(&HSTRING::from(tag), LOCALE_SLOCALIZEDDISPLAYNAME, Some(&mut buf)) };
        if n > 0 { wide_to_string(&buf) } else { tag.to_owned() }
    }
}

/// Linux (and other Unix systems without a system checker): Hunspell
/// dictionaries through `zettelblock_core::hunspell` (18.3.9).
#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    use zettelblock_core::hunspell::{self, HunspellChecker};

    use super::{MAX_SUGGESTIONS, Range};

    pub struct Worker {
        available: BTreeMap<String, PathBuf>,
        checker: Option<HunspellChecker>,
        languages: Vec<String>,
        words: Vec<String>,
        ignored: Vec<String>,
    }

    impl Worker {
        pub fn new() -> Self {
            let available = hunspell::find_dictionaries(&hunspell::search_folders());
            Self { available, checker: None, languages: Vec::new(), words: Vec::new(), ignored: Vec::new() }
        }

        pub fn configure(&mut self, languages: Vec<String>, words: Vec<String>) {
            if languages != self.languages {
                self.checker = None;
            }
            self.languages = languages;
            self.words = words;
        }

        pub fn ignore(&mut self, word: String) {
            if !self.ignored.contains(&word) {
                self.ignored.push(word);
            }
        }

        pub fn supported(&mut self) -> Vec<String> {
            self.available.keys().cloned().collect()
        }

        fn checker(&mut self) -> &HunspellChecker {
            if self.checker.is_none() {
                self.checker = Some(HunspellChecker::new(&self.languages, &self.available));
            }
            self.checker.as_ref().expect("made above")
        }

        pub fn check(&mut self, text: &str) -> Vec<Range> {
            let (words, ignored) = (self.words.clone(), self.ignored.clone());
            let _ = super::combine;
            self.checker().check(text, &words, &ignored)
        }

        pub fn suggest(&mut self, word: &str) -> Vec<String> {
            self.checker().suggest(word, MAX_SUGGESTIONS)
        }
    }

    /// The languages of the locale variables, as BCP-47 tags.
    pub fn user_languages() -> Vec<String> {
        let mut out = Vec::new();
        let mut push = |locale: &str| {
            let base = locale.split(['.', '@']).next().unwrap_or("");
            if let Some(tag) = hunspell::tag_of(base) {
                if !out.contains(&tag) {
                    out.push(tag);
                }
            }
        };
        if let Ok(list) = std::env::var("LANGUAGE") {
            list.split(':').for_each(&mut push);
        }
        for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
            if let Ok(v) = std::env::var(var) {
                push(&v);
            }
        }
        out
    }

    pub fn main_region(language: &str) -> String {
        // The main region of common languages, else the language alone.
        let main = match language {
            "en" => "en-US",
            "de" => "de-DE",
            "fr" => "fr-FR",
            "es" => "es-ES",
            "it" => "it-IT",
            "nl" => "nl-NL",
            "pt" => "pt-PT",
            "sv" => "sv-SE",
            "da" => "da-DK",
            "nb" => "nb-NO",
            "fi" => "fi-FI",
            "pl" => "pl-PL",
            "cs" => "cs-CZ",
            "ru" => "ru-RU",
            "uk" => "uk-UA",
            other => other,
        };
        main.to_owned()
    }

    /// A name for a tag in the UI language, for example "German (DE)" or
    /// "Deutsch (DE)" (the native.spell keys). Linux has no locale name API that
    /// Zettelblock can use without a C library.
    pub fn display_name(tag: &str) -> String {
        let mut parts = tag.split('-');
        let language = match parts.next().unwrap_or("") {
            "en" => "English",
            "de" => "German",
            "fr" => "French",
            "es" => "Spanish",
            "it" => "Italian",
            "nl" => "Dutch",
            "pt" => "Portuguese",
            "sv" => "Swedish",
            "da" => "Danish",
            "nb" => "Norwegian",
            "fi" => "Finnish",
            "pl" => "Polish",
            "cs" => "Czech",
            "ru" => "Russian",
            "uk" => "Ukrainian",
            "ca" => "Catalan",
            "eu" => "Basque",
            "gl" => "Galician",
            "sl" => "Slovenian",
            _ => return tag.to_owned(),
        };
        let language = zettelblock_core::i18n::t(&format!("native.spell.{}", language.to_lowercase()));
        match parts.next() {
            Some(region) => zettelblock_core::i18n::tf("native.spell.x_x", &[("language", &language), ("region", region)]),
            None => language,
        }
    }
}

/// macOS: NSSpellChecker (18.3.9), on the spell thread like the Windows
/// checker (objc2 does not mark the class as main thread only). The same
/// rules as on Windows: a word is an error only when every chosen language
/// reports it, the personal word list and the ignore list win, and the
/// offsets are UTF-16 (NSString counts UTF-16 units, as the editor does).
/// Zettelblock never calls `learnWord`, so it never writes to the macOS
/// user dictionary.
///
/// Written on Windows, not compiled or run yet: the first Mac run checks it.
#[cfg(target_os = "macos")]
mod imp {
    use objc2::rc::{Retained, autoreleasepool};
    use objc2_app_kit::NSSpellChecker;
    use objc2_foundation::{NSInteger, NSLocale, NSNotFound, NSRange, NSString};

    use super::{MAX_SUGGESTIONS, Range};

    pub struct Worker {
        /// One spell document for the whole app: the ignore list stays ours.
        tag: NSInteger,
        languages: Vec<String>,
        words: Vec<String>,
        ignored: Vec<String>,
    }

    fn checker() -> Retained<NSSpellChecker> {
        NSSpellChecker::sharedSpellChecker()
    }

    /// "en-GB" to the macOS name "en_GB".
    fn mac_name(tag: &str) -> String {
        tag.replace('-', "_")
    }

    /// The macOS name "en_GB" to "en-GB".
    fn tag_of(name: &str) -> String {
        name.replace('_', "-")
    }

    impl Worker {
        pub fn new() -> Self {
            Self { tag: NSSpellChecker::uniqueSpellDocumentTag(), languages: Vec::new(), words: Vec::new(), ignored: Vec::new() }
        }

        pub fn configure(&mut self, languages: Vec<String>, words: Vec<String>) {
            self.languages = languages;
            self.words = words;
        }

        pub fn ignore(&mut self, word: String) {
            if !self.ignored.contains(&word) {
                self.ignored.push(word);
            }
        }

        pub fn supported(&mut self) -> Vec<String> {
            autoreleasepool(|_| {
                let mut tags: Vec<String> = checker().availableLanguages().iter().map(|s| tag_of(&s.to_string())).collect();
                tags.sort();
                tags.dedup();
                tags
            })
        }

        /// The misspelled ranges of one language, from the start to the end.
        fn errors(&self, spell: &NSSpellChecker, text: &NSString, len: usize, language: &NSString) -> Vec<Range> {
            let mut out = Vec::new();
            let mut offset = 0usize;
            while offset < len {
                // SAFETY: a valid string and language, no word count.
                let range: NSRange = unsafe {
                    spell.checkSpellingOfString_startingAt_language_wrap_inSpellDocumentWithTag_wordCount(
                        text,
                        offset as NSInteger,
                        Some(language),
                        false,
                        self.tag,
                        std::ptr::null_mut(),
                    )
                };
                if range.location == NSNotFound as usize || range.length == 0 || range.location < offset {
                    break;
                }
                out.push((range.location, range.length));
                offset = range.location + range.length;
            }
            out
        }

        pub fn check(&mut self, text: &str) -> Vec<Range> {
            if self.languages.is_empty() || text.is_empty() {
                return Vec::new();
            }
            autoreleasepool(|_| {
                let spell = checker();
                let ns = NSString::from_str(text);
                let utf16: Vec<u16> = text.encode_utf16().collect();
                let per_language: Vec<Vec<Range>> =
                    self.languages.iter().map(|l| self.errors(&spell, &ns, utf16.len(), &NSString::from_str(&mac_name(l)))).collect();
                super::combine(&utf16, &per_language, &self.words, &self.ignored)
            })
        }

        pub fn suggest(&mut self, word: &str) -> Vec<String> {
            autoreleasepool(|_| {
                let spell = checker();
                let ns = NSString::from_str(word);
                let range = NSRange::new(0, word.encode_utf16().count());
                let mut out: Vec<String> = Vec::new();
                for language in &self.languages {
                    let language = NSString::from_str(&mac_name(language));
                    let guesses = spell.guessesForWordRange_inString_language_inSpellDocumentWithTag(range, &ns, Some(&language), self.tag);
                    for guess in guesses.iter().flat_map(|g| g.iter()) {
                        let guess = guess.to_string();
                        if !out.contains(&guess) {
                            out.push(guess);
                        }
                    }
                }
                out.truncate(MAX_SUGGESTIONS);
                out
            })
        }
    }

    /// The languages of the user (System Settings, Language and Region), in
    /// their order. Not `userPreferredLanguages` of NSSpellChecker: that lists
    /// every language of the spelling settings (34 on a new Mac, first Mac
    /// run), and with so many languages almost no word is an error.
    pub fn user_languages() -> Vec<String> {
        autoreleasepool(|_| NSLocale::preferredLanguages().iter().map(|s| tag_of(&s.to_string())).collect())
    }

    /// macOS lists a language without a region for its main region ("en", "de").
    pub fn main_region(language: &str) -> String {
        language.to_owned()
    }

    /// The name in the language of the system, for example "German (Germany)".
    pub fn display_name(tag: &str) -> String {
        autoreleasepool(|_| {
            let name = NSLocale::currentLocale().localizedStringForLocaleIdentifier(&NSString::from_str(&mac_name(tag))).to_string();
            if name.is_empty() { tag.to_owned() } else { name }
        })
    }
}
