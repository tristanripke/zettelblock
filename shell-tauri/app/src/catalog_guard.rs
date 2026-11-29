//! A check that no Rust code writes a text of the native catalog as a literal (ARCHITECTURE.md
//! 20.3).
//!
//! The page and the Shell's dialogs show an error in the user's language only by its catalog key,
//! so an error whose text is written out in the code shows in English in every language. The test
//! reads the native texts of `publishing/copy/i18n/en.json`, splits each at its placeholders, and
//! looks for every part of two words or more and 12 characters or more in the string literals of
//! the app and of `zettelblock-core`, outside comments and test code. A single word is a label,
//! such as a menu item, and no error is one word. A file that is test code as a whole
//! (`#![cfg(test)]`) is not read.
#![cfg(test)]

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

/// Catalog keys (or key prefixes) that the scan leaves out, each with its reason and the test
/// that checks the code against the catalog in its place: (key or prefix, reason, file, test).
const LEFT_OUT: [(&str, &str, &str, &str); 1] = [(
    "native.file_assoc.",
    "the ProgId table keeps the English type names, and the registry gets the text of each key",
    "app/src/file_assoc.rs",
    "fn the_type_names_are_the_catalogs",
)];

/// The shortest part of a catalog text that the scan looks for.
const SHORTEST: usize = 12;

fn shell_tauri() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().expect("the app crate is in shell-tauri").to_path_buf()
}

/// The parts of the native catalog texts that the scan looks for, each with its key.
fn catalog_parts() -> Vec<(String, String)> {
    let path = shell_tauri().join("../publishing/copy/i18n/en.json");
    let catalog: serde_json::Map<String, Value> = serde_json::from_str(&fs::read_to_string(&path).expect("en.json")).expect("en.json is JSON");
    let mut parts = Vec::new();
    for (key, text) in &catalog {
        if !key.starts_with("native.") || LEFT_OUT.iter().any(|(left, ..)| key.starts_with(left)) {
            continue;
        }
        let text = text.as_str().unwrap_or("");
        let mut rest = text;
        let mut pieces = Vec::new();
        while let Some(open) = rest.find('{') {
            pieces.push(&rest[..open]);
            rest = rest[open..].find('}').map_or("", |close| &rest[open + close + 1..]);
        }
        pieces.push(rest);
        for piece in pieces.into_iter().map(str::trim).filter(|p| p.contains(' ') && p.chars().count() >= SHORTEST) {
            parts.push((piece.to_owned(), key.clone()));
        }
    }
    parts
}

/// The string literals of a Rust source with their line numbers, outside comments and outside
/// items marked `#[cfg(test)]`. Escapes are read, so a literal compares as the text it makes.
fn literals(source: &str) -> Vec<(usize, String)> {
    let c: Vec<char> = source.chars().collect();
    let (mut i, mut line, mut depth) = (0, 1, 0i32);
    // While an item marked #[cfg(test)] is skipped: its depth, and whether its braces opened.
    let mut skipping: Option<(i32, bool)> = None;
    let mut found = Vec::new();
    let starts = |i: usize, s: &str| s.chars().enumerate().all(|(k, ch)| c.get(i + k) == Some(&ch));
    while i < c.len() {
        let ch = c[i];
        if ch == '\n' {
            line += 1;
            i += 1;
        } else if starts(i, "//") {
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
        } else if starts(i, "/*") {
            while i < c.len() && !starts(i, "*/") {
                line += usize::from(c[i] == '\n');
                i += 1;
            }
            i += 2;
        } else if starts(i, "#[cfg(test)]") {
            skipping = skipping.or(Some((depth, false)));
            i += "#[cfg(test)]".len();
        } else if ch == '"' || (ch == 'r' && matches!(c.get(i + 1), Some('"' | '#')) && (i == 0 || !c[i - 1].is_alphanumeric() && c[i - 1] != '_')) {
            let at = line;
            let mut text = String::new();
            if ch == 'r' {
                let hashes = c[i + 1..].iter().take_while(|&&h| h == '#').count();
                i += 2 + hashes;
                let close: String = std::iter::once('"').chain(std::iter::repeat_n('#', hashes)).collect();
                while i < c.len() && !starts(i, &close) {
                    line += usize::from(c[i] == '\n');
                    text.push(c[i]);
                    i += 1;
                }
                i += close.chars().count();
            } else {
                i += 1;
                while i < c.len() && c[i] != '"' {
                    if c[i] == '\\' && i + 1 < c.len() {
                        match c[i + 1] {
                            'n' => text.push('\n'),
                            't' => text.push('\t'),
                            'r' => text.push('\r'),
                            '0' => text.push('\0'),
                            'u' if c.get(i + 2) == Some(&'{') => {
                                // A char by its code, such as \u{a0}, the no-break space.
                                let close = c[i + 3..].iter().position(|&h| h == '}').map_or(c.len(), |p| i + 3 + p);
                                let hex: String = c[i + 3..close.min(c.len())].iter().collect();
                                text.extend(u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32));
                                i = close + 1;
                                continue;
                            }
                            '\n' => {
                                // A line that goes on: the next line's leading spaces are no text.
                                line += 1;
                                i += 2;
                                while i < c.len() && c[i].is_whitespace() {
                                    line += usize::from(c[i] == '\n');
                                    i += 1;
                                }
                                continue;
                            }
                            other => text.push(other),
                        }
                        i += 2;
                    } else {
                        line += usize::from(c[i] == '\n');
                        text.push(c[i]);
                        i += 1;
                    }
                }
                i += 1;
            }
            if skipping.is_none() {
                found.push((at, text));
            }
        } else if ch == '\'' {
            // A char literal ('x', '\n', '"') or a lifetime ('a).
            if c.get(i + 1) == Some(&'\\') {
                // The escaped char may be a quote itself ('\''), so the search starts after it.
                i += 3;
                while i < c.len() && c[i] != '\'' {
                    i += 1;
                }
                i += 1;
            } else if c.get(i + 2) == Some(&'\'') {
                i += 3;
            } else {
                i += 1;
            }
        } else {
            match ch {
                '{' => {
                    depth += 1;
                    if let Some((d, _)) = skipping {
                        skipping = Some((d, true));
                    }
                }
                '}' => {
                    depth -= 1;
                    if matches!(skipping, Some((d, true)) if depth == d) {
                        skipping = None;
                    }
                }
                ';' if matches!(skipping, Some((d, false)) if depth == d) => skipping = None,
                _ => {}
            }
            i += 1;
        }
    }
    found
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).expect("a source folder").flatten() {
        let path = entry.path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

/// Every place where the code of the app or of zettelblock-core writes a part of a catalog text.
fn catalog_texts_in_code() -> Vec<String> {
    let parts = catalog_parts();
    let mut files = Vec::new();
    for dir in ["app/src", "crates/zettelblock-core/src"] {
        rust_files(&shell_tauri().join(dir), &mut files);
    }
    let mut found = Vec::new();
    for file in files {
        let source = fs::read_to_string(&file).expect("a source file");
        // A file that is test code as a whole, as this one.
        if source.lines().any(|l| l.trim() == "#![cfg(test)]") {
            continue;
        }
        for (line, text) in literals(&source) {
            for (part, key) in parts.iter().filter(|(part, _)| text.contains(part.as_str())) {
                found.push(format!("{}:{line} writes \"{part}\" of {key}", file.display()));
            }
        }
    }
    found
}

#[test]
fn no_code_writes_a_text_of_the_native_catalog() {
    assert!(catalog_parts().len() > 40, "the catalog was read");
    let found = catalog_texts_in_code();
    assert!(found.is_empty(), "build these errors with i18n::keyed_error and their key:\n{}", found.join("\n"));
}

/// What the scan leaves out has its reason, and the code it leaves out is checked in its own place.
#[test]
fn what_the_scan_leaves_out_is_checked_elsewhere() {
    for (left, reason, file, check) in LEFT_OUT {
        assert!(!reason.is_empty(), "{left}");
        let source = fs::read_to_string(shell_tauri().join(file)).expect("the file of the check");
        assert!(source.contains(check), "{left}: {file} has {check}");
    }
}

/// The scan finds a planted text, and leaves comments, char literals and test code alone.
#[test]
fn the_scan_finds_a_planted_text() {
    let source = "fn a() -> &'static str { let _ = '\"'; let _ = '\\''; \"The tab closed.\" }\n\
                  // \"The write failed.\"\n\
                  /* \"No update is ready.\" */\n\
                  fn b() { let _ = r#\"raw \"q\" text\"#; let _ = \"one \\\n      line\"; let _ = \"50\\u{a0}MB\"; }\n\
                  #[cfg(test)]\n\
                  mod tests { fn c() { let _ = \"There is no update to download.\"; } }\n\
                  #[cfg(test)]\n\
                  use std::fmt;\n\
                  fn d() { let _ = \"after the tests\"; }\n";
    let texts: Vec<String> = literals(source).into_iter().map(|(_, t)| t).collect();
    assert_eq!(texts, ["The tab closed.", "raw \"q\" text", "one line", "50\u{a0}MB", "after the tests"]);
    let (line, _) = literals(source).into_iter().find(|(_, t)| t == "after the tests").unwrap();
    assert_eq!(line, 10);
}
