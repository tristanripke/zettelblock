//! The table sizes of closed files.
//!
//! `viewStates` in settings.json holds only the open tabs, so the column widths that the
//! user dragged were gone when a tab closed. This store keeps the `tables` field of the
//! last view state of a closed file (only that field: no scroll, no cursor), and gives it
//! back when the file opens again. The page reads it as it reads any view state
//! (SizeStore.load), and matches each table by its index and header line.
//!
//! The store is `closedTables` in settings.json: `{ "<path>": { "tables": {...},
//! "closed": <unix ms> } }`, the 100 most recently closed files. An open of the path takes
//! its entry out: the open tab owns the sizes from then on.

use serde_json::{Map, Value, json};

use crate::paths::path_key;

/// The most closed files that keep their table sizes.
pub const LIMIT: usize = 100;

/// The `tables` of a view state, when it holds at least one table.
fn tables_of(view_state: &Map<String, Value>) -> Option<&Map<String, Value>> {
    view_state.get("tables").and_then(Value::as_object).filter(|t| !t.is_empty())
}

fn closed_at(entry: &Value) -> u64 {
    entry.get("closed").and_then(Value::as_u64).unwrap_or(0)
}

/// Takes out every entry of this path, also in another case where the system ignores case.
fn remove_path(store: &mut Map<String, Value>, path: &str) -> Option<Value> {
    let key = path_key(path);
    let names: Vec<String> = store.keys().filter(|k| path_key(k) == key).cloned().collect();
    let mut newest: Option<Value> = None;
    for name in names {
        if let Some(entry) = store.remove(&name) {
            if newest.as_ref().is_none_or(|n| closed_at(&entry) >= closed_at(n)) {
                newest = Some(entry);
            }
        }
    }
    newest
}

/// Keeps the newest `LIMIT` entries.
fn prune(store: &mut Map<String, Value>) {
    while store.len() > LIMIT {
        let Some(oldest) = store.iter().min_by_key(|(_, v)| closed_at(v)).map(|(k, _)| k.clone()) else { return };
        store.remove(&oldest);
    }
}

/// A tab of `path` closed with this view state. Keeps its tables, when it has any.
pub fn remember(store: &mut Map<String, Value>, path: &str, view_state: Option<&Map<String, Value>>, now_ms: u64) {
    let Some(tables) = view_state.and_then(tables_of) else { return };
    remove_path(store, path);
    store.insert(path.to_owned(), json!({ "tables": tables, "closed": now_ms }));
    prune(store);
}

/// `path` opens. Takes its entry out, and gives the view state for the open: only `tables`.
pub fn take(store: &mut Map<String, Value>, path: &str) -> Option<Map<String, Value>> {
    let entry = remove_path(store, path)?;
    let tables = entry.get("tables").and_then(Value::as_object).filter(|t| !t.is_empty())?;
    Some(Map::from_iter([("tables".to_owned(), Value::Object(tables.clone()))]))
}

/// The store as settings.json may hold it: entries with tables, one per path, at most `LIMIT`.
pub fn sanitize(store: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    let mut entries: Vec<(&String, &Value)> = store.iter().collect();
    // The newest entry of a path wins.
    entries.sort_by_key(|(_, v)| std::cmp::Reverse(closed_at(v)));
    let mut seen: Vec<String> = Vec::new();
    for (path, entry) in entries {
        let key = path_key(path);
        if seen.contains(&key) {
            continue;
        }
        let Some(tables) = entry.get("tables").and_then(Value::as_object).filter(|t| !t.is_empty()) else { continue };
        seen.push(key);
        out.insert(path.clone(), json!({ "tables": tables, "closed": closed_at(entry) }));
    }
    prune(&mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(tables: Value) -> Map<String, Value> {
        json!({ "scroll": 120, "anchor": 5, "tables": tables }).as_object().unwrap().clone()
    }

    #[test]
    fn a_closed_file_keeps_only_its_tables_until_it_opens_again() {
        let mut store = Map::new();
        remember(&mut store, "/n/a.md", Some(&state(json!({ "0|| a | b |": { "widths": [120, 80] } }))), 10);
        let entry = &store["/n/a.md"];
        assert_eq!(entry["closed"], 10);
        assert!(entry.get("scroll").is_none() && entry["tables"]["0|| a | b |"]["widths"] == json!([120, 80]));
        let open = take(&mut store, "/n/a.md").unwrap();
        assert_eq!(open.keys().collect::<Vec<_>>(), ["tables"], "no scroll and no cursor");
        assert!(store.is_empty(), "the open tab owns the sizes now");
        assert!(take(&mut store, "/n/a.md").is_none());
    }

    #[test]
    fn no_tables_no_entry() {
        let mut store = Map::new();
        remember(&mut store, "/n/a.md", Some(&state(json!({}))), 1);
        remember(&mut store, "/n/b.md", Some(json!({ "scroll": 3 }).as_object().unwrap()), 1);
        remember(&mut store, "/n/c.md", None, 1);
        assert!(store.is_empty());
    }

    #[test]
    fn the_newest_close_of_a_path_wins_in_any_case() {
        let mut store = Map::new();
        remember(&mut store, r"C:\N\a.md", Some(&state(json!({ "t": { "w": 1 } }))), 1);
        remember(&mut store, r"c:\n\A.md", Some(&state(json!({ "t": { "w": 2 } }))), 2);
        if cfg!(any(windows, target_os = "macos")) {
            assert_eq!(store.len(), 1);
            assert_eq!(take(&mut store, r"C:\n\a.md").unwrap()["tables"]["t"]["w"], 2);
        }
    }

    #[test]
    fn only_the_100_most_recent_files_stay() {
        let mut store = Map::new();
        for i in 0..(LIMIT as u64 + 5) {
            remember(&mut store, &format!("/n/{i}.md"), Some(&state(json!({ "t": { "w": i } }))), 1000 + i);
        }
        assert_eq!(store.len(), LIMIT);
        assert!(!store.contains_key("/n/0.md") && !store.contains_key("/n/4.md"), "the oldest went");
        assert!(store.contains_key("/n/5.md") && store.contains_key(&format!("/n/{}.md", LIMIT + 4)));
    }

    #[test]
    fn a_hand_edited_store_is_cleaned() {
        let raw = json!({
            "/n/a.md": { "tables": { "t": {} }, "closed": 5 },
            "/n/b.md": { "tables": {}, "closed": 6 },
            "/n/c.md": "nonsense",
            "/n/d.md": { "tables": { "t": {} } }
        });
        let clean = sanitize(raw.as_object().unwrap());
        assert_eq!(clean.keys().cloned().collect::<Vec<_>>().len(), 2);
        assert_eq!(clean["/n/d.md"]["closed"], 0);
    }
}
