//! The view modes that the user or an agent picked, by path (settings.json
//! "viewModes", ARCHITECTURE.md 17.3). It
//! keeps only modes that differ from the default of the extension. It does
//! not touch the disk, the tabs, or the editor.

use serde_json::{Map, Value};

use crate::file_types::{check_mode, default_mode, same_extension};
use crate::paths::path_key;

/// The store keeps at most this many paths. The oldest entries go first.
pub const MAX_ENTRIES: usize = 1000;

#[derive(Clone, Debug, Default)]
pub struct ViewModeStore {
    /// (path as given, mode), oldest first.
    entries: Vec<(String, String)>,
}

impl ViewModeStore {
    /// A store from the "viewModes" object of settings.json. Invalid entries
    /// and entries equal to the default drop out.
    pub fn from_json(stored: Option<&Map<String, Value>>) -> Self {
        let mut store = Self::default();
        for (path, mode) in stored.into_iter().flatten() {
            if let Some(mode) = mode.as_str() {
                store.record(Some(path), Some(mode));
            }
        }
        store
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    fn index_of(&self, path: &str) -> Option<usize> {
        let key = path_key(path);
        self.entries.iter().position(|(p, _)| path_key(p) == key)
    }

    /// The stored mode of a path, or None when the default applies.
    pub fn stored(&self, path: Option<&str>) -> Option<&str> {
        let i = self.index_of(path?)?;
        Some(&self.entries[i].1)
    }

    /// The mode that a path opens in: the stored mode, else the default.
    pub fn mode_for(&self, path: Option<&str>) -> String {
        self.stored(path).unwrap_or_else(|| default_mode(path)).to_owned()
    }

    /// Records a pick. A mode equal to the default, or a mode that cannot
    /// apply to the path, removes the entry. Returns true when the store
    /// changed.
    pub fn record(&mut self, path: Option<&str>, mode: Option<&str>) -> bool {
        let Some(path) = path.filter(|p| !p.trim().is_empty()) else { return false };
        if mode == Some(default_mode(Some(path))) || check_mode(Some(path), mode).is_some() {
            return self.remove(Some(path));
        }
        let mode = mode.expect("check_mode accepts only a known mode");
        if let Some(i) = self.index_of(path) {
            if self.entries[i].1 == mode {
                return false;
            }
            self.entries.remove(i);
        }
        self.entries.push((path.to_owned(), mode.to_owned()));
        if self.entries.len() > MAX_ENTRIES {
            let extra = self.entries.len() - MAX_ENTRIES;
            self.entries.drain(..extra);
        }
        true
    }

    /// Removes the entry of a path. Returns true when there was one.
    pub fn remove(&mut self, path: Option<&str>) -> bool {
        match path.and_then(|p| self.index_of(p)) {
            Some(i) => {
                self.entries.remove(i);
                true
            }
            None => false,
        }
    }

    /// Follows a rename or a Save As (17.3): with the same extension the entry
    /// moves to the new path. With a new extension both entries go away.
    pub fn move_path(&mut self, old_path: Option<&str>, new_path: &str) -> bool {
        let mode = self.stored(old_path).map(str::to_owned);
        let mut changed = self.remove(old_path);
        match mode {
            Some(mode) if same_extension(old_path, Some(new_path)) => changed |= self.record(Some(new_path), Some(&mode)),
            _ => changed |= self.remove(Some(new_path)),
        }
        changed
    }

    /// The mode of a tab after a rename or a Save As: the current mode when
    /// the extension stays the same, else the default of the new extension.
    /// An untitled tab (old_path None) always gets the default.
    pub fn mode_after_move(old_path: Option<&str>, new_path: &str, current_mode: &str) -> String {
        if old_path.is_some() && same_extension(old_path, Some(new_path)) {
            current_mode.to_owned()
        } else {
            default_mode(Some(new_path)).to_owned()
        }
    }

    /// The "viewModes" value of settings.json: an object, oldest first, or
    /// null when the store is empty.
    pub fn snapshot(&self) -> Value {
        if self.entries.is_empty() {
            return Value::Null;
        }
        Value::Object(self.entries.iter().map(|(p, m)| (p.clone(), Value::String(m.clone()))).collect())
    }
}

#[cfg(test)]
mod tests {
    //! The "Persistence rules (17.3)" checks.
    use super::*;

    #[cfg(windows)]
    const D: &str = r"C:\d\";
    #[cfg(not(windows))]
    const D: &str = "/d/";

    fn p(name: &str) -> String {
        format!("{D}{name}")
    }

    #[test]
    fn persistence_rules() {
        let mut store = ViewModeStore::default();
        assert!(!store.record(Some(&p("a.csv")), Some("table")) && store.is_empty(), "the default mode is not stored");
        assert!(store.record(Some(&p("a.csv")), Some("plain")));
        if cfg!(any(windows, target_os = "macos")) {
            assert_eq!(store.stored(Some(&p("A.CSV"))), Some("plain"), "paths ignore case here");
        }
        assert!(store.record(Some(&p("a.csv")), Some("table")) && store.stored(Some(&p("a.csv"))).is_none(), "the default again removes it");
        store.record(Some(&p("n.md")), Some("plain"));
        assert_eq!(store.mode_for(Some(&p("n.md"))), "plain");
        assert_eq!(store.mode_for(Some(&p("other.md"))), "markdown");
        assert_eq!(store.mode_for(Some(&p("x.json"))), "plain");
        assert!(!store.record(Some(&p("t.txt")), Some("table")) && store.stored(Some(&p("t.txt"))).is_none(), "table for .txt is never stored");
        store.move_path(Some(&p("n.md")), &p("m.md"));
        assert!(store.stored(Some(&p("n.md"))).is_none() && store.stored(Some(&p("m.md"))) == Some("plain"), "same extension moves");
        store.move_path(Some(&p("m.md")), &p("m.txt"));
        assert!(store.stored(Some(&p("m.txt"))).is_none() && store.is_empty(), "a new extension drops the entry");
        assert_eq!(store.snapshot(), Value::Null);
    }

    #[test]
    fn mode_after_move() {
        assert_eq!(ViewModeStore::mode_after_move(Some(&p("a.txt")), &p("a.md"), "plain"), "markdown");
        assert_eq!(ViewModeStore::mode_after_move(Some(&p("a.md")), &p("b.MD"), "plain"), "plain");
        assert_eq!(ViewModeStore::mode_after_move(None, &p("a.csv"), "markdown"), "table");
    }

    #[test]
    fn from_json_keeps_only_valid_modes_that_differ_from_the_default() {
        let json: Value = serde_json::from_str(&format!(
            r#"{{"{a}":"plain","{b}":"table","{c}":"plain","{d}":"bogus","{e}":"markdown"}}"#,
            a = p("a.md").replace('\\', "\\\\"),
            b = p("b.txt").replace('\\', "\\\\"),
            c = p("c.json").replace('\\', "\\\\"),
            d = p("d.csv").replace('\\', "\\\\"),
            e = p("e.csv").replace('\\', "\\\\"),
        ))
        .unwrap();
        let store = ViewModeStore::from_json(json.as_object());
        assert_eq!(store.len(), 2);
        assert_eq!(store.stored(Some(&p("a.md"))), Some("plain"));
        assert_eq!(store.stored(Some(&p("e.csv"))), Some("markdown"));
    }

    #[test]
    fn oldest_entries_go_first() {
        let mut store = ViewModeStore::default();
        for i in 0..=MAX_ENTRIES {
            store.record(Some(&p(&format!("{i}.md"))), Some("plain"));
        }
        assert_eq!(store.len(), MAX_ENTRIES);
        assert!(store.stored(Some(&p("0.md"))).is_none());
        assert!(store.stored(Some(&p("1.md"))).is_some());
    }
}
