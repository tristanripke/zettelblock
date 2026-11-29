//! Golden files for tests: a fixed copy of an output that a test compares with,
//! so that a change of a wire format or of a text shows as a failed test.
//! With `ZETTELBLOCK_UPDATE_GOLDEN=1` the tests write the files instead.

use std::path::Path;

/// Compares `actual` with the file `tests/golden/<name>` of the crate in
/// `manifest_dir` (pass `env!("CARGO_MANIFEST_DIR")`), or writes the file when
/// the variable `ZETTELBLOCK_UPDATE_GOLDEN` is set.
pub fn assert_golden(manifest_dir: &str, name: &str, actual: &str) {
    let path = Path::new(manifest_dir).join("tests").join("golden").join(name);
    if std::env::var_os("ZETTELBLOCK_UPDATE_GOLDEN").is_some() {
        std::fs::create_dir_all(path.parent().expect("a golden file has a folder")).expect("make the golden folder");
        std::fs::write(&path, actual).expect("write the golden file");
        return;
    }
    let expected = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}. Set ZETTELBLOCK_UPDATE_GOLDEN=1 to write it.", path.display()));
    let expected = expected.replace("\r\n", "\n");
    if expected != actual {
        let line = expected.lines().zip(actual.lines()).position(|(a, b)| a != b).map_or_else(|| expected.lines().count().min(actual.lines().count()), |i| i);
        panic!(
            "{name} differs from its golden file at line {}.\n  golden: {}\n  actual: {}\nIf the change is intended, set ZETTELBLOCK_UPDATE_GOLDEN=1 and review the diff.",
            line + 1,
            expected.lines().nth(line).unwrap_or("(end)"),
            actual.lines().nth(line).unwrap_or("(end)"),
        );
    }
}

/// A JSON value as the text of a golden file: pretty, with a final line break.
pub fn golden_json(value: &serde_json::Value) -> String {
    let mut text = serde_json::to_string_pretty(value).expect("a JSON value serializes");
    text.push('\n');
    text
}
