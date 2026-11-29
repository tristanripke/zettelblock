//! The pane layout of a window: a tree of panes and splits.
//!
//! The Shell owns the tree, as it owns the tabs: tabs restore before the page
//! loads, and agent commands get an answer without the page. The page draws
//! the tree from `tabState.layout` and sends moves. A tab is in one pane only.
//! The limit is 3 panes across and 3 down. Pixel limits belong to the page.
//!
//! Pane and split ids stay stable while they exist, so the page can keep its
//! DOM. They go to the page only: agents name files, not panes.

use serde_json::{Value, json};

use crate::error::ShellError;

pub const MAX_ACROSS: usize = 3;
pub const MAX_DOWN: usize = 3;

/// A saved tree deeper than this is not ours.
const MAX_SAVED_DEPTH: usize = 8;

pub const LIMIT_MESSAGE: &str = "No room: the limit is 3 panes across and 3 down.";
pub const ALONE_MESSAGE: &str = "That tab is alone in its pane, so it cannot split from itself.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dir {
    /// Across: the children run from left to right.
    Row,
    /// Down: the children run from top to bottom.
    Column,
}

impl Dir {
    fn name(self) -> &'static str {
        match self {
            Dir::Row => "row",
            Dir::Column => "column",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
    Top,
    Bottom,
}

impl Side {
    /// The names of the page: left, right, top, bottom.
    pub fn from_page(name: &str) -> Option<Side> {
        match name {
            "left" => Some(Side::Left),
            "right" => Some(Side::Right),
            "top" => Some(Side::Top),
            "bottom" => Some(Side::Bottom),
            _ => None,
        }
    }

    fn dir(self) -> Dir {
        match self {
            Side::Left | Side::Right => Dir::Row,
            Side::Top | Side::Bottom => Dir::Column,
        }
    }

    fn after(self) -> bool {
        matches!(self, Side::Right | Side::Bottom)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Pane {
    pub id: String,
    pub tabs: Vec<String>,
    pub showing: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Split {
    pub id: String,
    pub dir: Dir,
    pub sizes: Vec<f64>,
    pub children: Vec<Node>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Node {
    Pane(Pane),
    Split(Split),
}

fn across(node: &Node) -> usize {
    match node {
        Node::Pane(_) => 1,
        Node::Split(s) if s.dir == Dir::Row => s.children.iter().map(across).sum(),
        Node::Split(s) => s.children.iter().map(across).max().unwrap_or(1),
    }
}

fn down(node: &Node) -> usize {
    match node {
        Node::Pane(_) => 1,
        Node::Split(s) if s.dir == Dir::Column => s.children.iter().map(down).sum(),
        Node::Split(s) => s.children.iter().map(down).max().unwrap_or(1),
    }
}

fn collect_panes<'a>(node: &'a Node, out: &mut Vec<&'a Pane>) {
    match node {
        Node::Pane(p) => out.push(p),
        Node::Split(s) => s.children.iter().for_each(|c| collect_panes(c, out)),
    }
}

fn find_pane_mut<'a>(node: &'a mut Node, id: &str) -> Option<&'a mut Pane> {
    match node {
        Node::Pane(p) => (p.id == id).then_some(p),
        Node::Split(s) => s.children.iter_mut().find_map(|c| find_pane_mut(c, id)),
    }
}

fn find_split_mut<'a>(node: &'a mut Node, id: &str) -> Option<&'a mut Split> {
    match node {
        Node::Pane(_) => None,
        Node::Split(s) => {
            if s.id == id {
                return Some(s);
            }
            s.children.iter_mut().find_map(|c| find_split_mut(c, id))
        }
    }
}

/// Removes empty panes. A split with one child becomes that child, and a split
/// inside a split of the same direction merges into it, with its share of the size.
fn prune(node: Node) -> Option<Node> {
    match node {
        Node::Pane(p) => (!p.tabs.is_empty()).then_some(Node::Pane(p)),
        Node::Split(s) => {
            let mut children = Vec::new();
            let mut sizes = Vec::new();
            for (child, size) in s.children.into_iter().zip(s.sizes) {
                match prune(child) {
                    Some(Node::Split(inner)) if inner.dir == s.dir => {
                        let total: f64 = inner.sizes.iter().sum();
                        sizes.extend(inner.sizes.iter().map(|x| x / total * size));
                        children.extend(inner.children);
                    }
                    Some(child) => {
                        children.push(child);
                        sizes.push(size);
                    }
                    None => {}
                }
            }
            match children.len() {
                0 => None,
                1 => children.pop(),
                _ => Some(Node::Split(Split { id: s.id, dir: s.dir, sizes, children })),
            }
        }
    }
}

/// Puts `new` beside the pane `target`: into the split that holds the pane when
/// it has the same direction, else in a new split in place of the pane.
fn insert_beside(node: &mut Node, target: &str, side: Side, new: &mut Option<Node>, split_id: &str) -> bool {
    match node {
        Node::Pane(p) if p.id == target => {
            let Some(added) = new.take() else { return false };
            let old = std::mem::replace(node, Node::Split(Split { id: split_id.to_owned(), dir: side.dir(), sizes: vec![1.0, 1.0], children: Vec::new() }));
            if let Node::Split(s) = node {
                s.children = if side.after() { vec![old, added] } else { vec![added, old] };
            }
            true
        }
        Node::Pane(_) => false,
        Node::Split(s) => {
            let direct = s.children.iter().position(|c| matches!(c, Node::Pane(p) if p.id == target));
            if let (Some(i), true) = (direct, s.dir == side.dir()) {
                let Some(added) = new.take() else { return false };
                let share = s.sizes[i] / 2.0;
                s.sizes[i] = share;
                let at = if side.after() { i + 1 } else { i };
                s.children.insert(at, added);
                s.sizes.insert(at, share);
                return true;
            }
            s.children.iter_mut().any(|c| insert_beside(c, target, side, new, split_id))
        }
    }
}

fn node_json(node: &Node) -> Value {
    match node {
        Node::Pane(p) => json!({ "type": "pane", "id": p.id, "tabIds": p.tabs, "showing": p.showing }),
        Node::Split(s) => json!({
            "type": "split",
            "id": s.id,
            "dir": s.dir.name(),
            "sizes": s.sizes,
            "children": s.children.iter().map(node_json).collect::<Vec<_>>(),
        }),
    }
}

fn position_of(node: &Node, id: &str, path: &mut Vec<&'static str>) -> bool {
    match node {
        Node::Pane(p) => p.id == id,
        Node::Split(s) => {
            for (i, child) in s.children.iter().enumerate() {
                let name = match (s.dir, s.children.len(), i) {
                    (Dir::Row, _, 0) => "left",
                    (Dir::Column, _, 0) => "top",
                    (_, n, i) if i + 1 < n => "middle",
                    (Dir::Row, ..) => "right",
                    (Dir::Column, ..) => "bottom",
                };
                path.push(name);
                if position_of(child, id, path) {
                    return true;
                }
                path.pop();
            }
            false
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Layout {
    root: Node,
    active: String,
    next_id: u64,
    /// The page draws only the active pane (a narrow window). Not saved.
    pub collapsed: bool,
}

impl Default for Layout {
    fn default() -> Self {
        Layout { root: Node::Pane(Pane { id: "p1".into(), tabs: Vec::new(), showing: None }), active: "p1".into(), next_id: 1, collapsed: false }
    }
}

impl Layout {
    fn fresh_id(&mut self, prefix: &str) -> String {
        self.next_id += 1;
        format!("{prefix}{}", self.next_id)
    }

    pub fn panes(&self) -> Vec<&Pane> {
        let mut out = Vec::new();
        collect_panes(&self.root, &mut out);
        out
    }

    pub fn pane_count(&self) -> usize {
        self.panes().len()
    }

    pub fn active_pane(&self) -> &str {
        &self.active
    }

    /// The tab that shows in the active pane: the active tab of the window.
    pub fn active_showing(&self) -> Option<&str> {
        self.panes().into_iter().find(|p| p.id == self.active).and_then(|p| p.showing.as_deref())
    }

    pub fn pane_of(&self, tab: &str) -> Option<&Pane> {
        self.panes().into_iter().find(|p| p.tabs.iter().any(|t| t == tab))
    }

    /// All tabs, one pane after the other: the order of `tabState.tabs`.
    pub fn flattened(&self) -> Vec<String> {
        self.panes().into_iter().flat_map(|p| p.tabs.iter().cloned()).collect()
    }

    /// `tabState.layout`.
    pub fn to_json(&self) -> Value {
        node_json(&self.root)
    }

    /// A plain place for agents, for example "right, top", or "whole window".
    pub fn position(&self, pane_id: &str) -> String {
        let mut path = Vec::new();
        if position_of(&self.root, pane_id, &mut path) && !path.is_empty() { path.join(", ") } else { "whole window".to_owned() }
    }

    /// Cleans the tree after a change. An active pane that went away passes to
    /// the pane at the same place in the order.
    fn normalize(&mut self, panes_before: &[String]) {
        let root = std::mem::replace(&mut self.root, Node::Pane(Pane { id: String::new(), tabs: Vec::new(), showing: None }));
        self.root = match prune(root) {
            Some(node) => node,
            None => {
                let id = self.fresh_id("p");
                self.active = id.clone();
                Node::Pane(Pane { id, tabs: Vec::new(), showing: None })
            }
        };
        let ids: Vec<String> = self.panes().iter().map(|p| p.id.clone()).collect();
        if !ids.contains(&self.active) {
            let was = panes_before.iter().position(|p| *p == self.active).unwrap_or(0);
            let next = panes_before[was.min(panes_before.len().saturating_sub(1))..].iter().find(|p| ids.contains(p)).or_else(|| ids.last());
            if let Some(next) = next {
                self.active = next.clone();
            }
        }
    }

    fn pane_ids(&self) -> Vec<String> {
        self.panes().iter().map(|p| p.id.clone()).collect()
    }

    /// Takes a tab out of its pane. The neighbor to the right, else the left,
    /// shows when the tab was showing. Does not clean the tree.
    fn take(&mut self, tab: &str) {
        let Some(id) = self.pane_of(tab).map(|p| p.id.clone()) else { return };
        let Some(pane) = find_pane_mut(&mut self.root, &id) else { return };
        let Some(i) = pane.tabs.iter().position(|t| t == tab) else { return };
        pane.tabs.remove(i);
        if pane.showing.as_deref() == Some(tab) {
            pane.showing = pane.tabs.get(i).or_else(|| i.checked_sub(1).and_then(|j| pane.tabs.get(j))).cloned();
        }
    }

    /// A new tab joins the active pane. It shows only when the pane was empty,
    /// and `show` makes it show.
    pub fn add_tab(&mut self, tab: &str) {
        if self.pane_of(tab).is_some() {
            return;
        }
        let active = self.active.clone();
        if let Some(pane) = find_pane_mut(&mut self.root, &active) {
            pane.tabs.push(tab.to_owned());
            pane.showing.get_or_insert_with(|| tab.to_owned());
        }
    }

    /// A closed tab leaves the tree. An empty pane goes away, except the last one.
    pub fn remove_tab(&mut self, tab: &str) {
        let before = self.pane_ids();
        self.take(tab);
        if self.pane_count() > 1 {
            self.normalize(&before);
        }
    }

    /// The tab shows in its pane, and that pane becomes the active one.
    pub fn show(&mut self, tab: &str) {
        let Some(id) = self.pane_of(tab).map(|p| p.id.clone()) else { return };
        if let Some(pane) = find_pane_mut(&mut self.root, &id) {
            pane.showing = Some(tab.to_owned());
        }
        self.active = id;
    }

    /// `paneFocus`: the pane becomes the active one.
    pub fn focus(&mut self, pane_id: &str) -> Result<(), ShellError> {
        if !self.pane_ids().iter().any(|p| p == pane_id) {
            return Err(format!("No pane with id \"{pane_id}\".").into());
        }
        self.active = pane_id.to_owned();
        Ok(())
    }

    /// `paneSizes`: one positive number for each child.
    pub fn set_sizes(&mut self, split_id: &str, sizes: &[f64]) -> Result<(), ShellError> {
        let split = find_split_mut(&mut self.root, split_id).ok_or_else(|| ShellError::other(format!("No split with id \"{split_id}\".")))?;
        if sizes.len() != split.children.len() || sizes.iter().any(|s| !s.is_finite() || *s <= 0.0) {
            return Err("Parameter sizes needs one positive number for each child of the split.".into());
        }
        split.sizes = sizes.to_vec();
        Ok(())
    }

    /// `tabOrder`: the order inside each pane. It never moves a tab to another pane.
    pub fn apply_order(&mut self, order: &[String]) {
        fn apply(node: &mut Node, rank: &dyn Fn(&str) -> usize) {
            match node {
                Node::Pane(p) => p.tabs.sort_by_key(|t| rank(t)),
                Node::Split(s) => s.children.iter_mut().for_each(|c| apply(c, rank)),
            }
        }
        apply(&mut self.root, &|t| order.iter().position(|o| o == t).unwrap_or(usize::MAX));
    }

    /// Moves a tab. A `side` makes a new pane beside `pane_id`. Without a side the tab
    /// joins that pane at `index` (its place in the list before the move, by default the end).
    /// `focus` makes the tab show and its pane active. Without it the active pane
    /// stays, and a tab that joins a pane does not cover what that pane shows.
    /// On an error nothing changes.
    pub fn move_tab(&mut self, tab: &str, pane_id: &str, side: Option<Side>, index: Option<usize>, focus: bool) -> Result<(), ShellError> {
        let mut next = self.clone();
        next.apply_move(tab, pane_id, side, index, focus)?;
        if across(&next.root) > MAX_ACROSS || down(&next.root) > MAX_DOWN {
            return Err(LIMIT_MESSAGE.into());
        }
        *self = next;
        Ok(())
    }

    /// Would a tab that is not open yet fit beside `pane_id`? The check before
    /// `open` makes a file, so that a refusal leaves nothing behind.
    pub fn check_new_beside(&self, pane_id: &str, side: Side) -> Result<(), ShellError> {
        let mut probe = self.clone();
        probe.add_tab("\0new");
        probe.move_tab("\0new", pane_id, Some(side), None, false)
    }

    fn apply_move(&mut self, tab: &str, pane_id: &str, side: Option<Side>, index: Option<usize>, focus: bool) -> Result<(), ShellError> {
        let Some(from) = self.pane_of(tab).map(|p| (p.id.clone(), p.tabs.len())) else { return Err(ShellError::no_such_tab(tab)) };
        if !self.pane_ids().iter().any(|p| p == pane_id) {
            return Err(format!("No pane with id \"{pane_id}\".").into());
        }
        let before = self.pane_ids();
        match side {
            None => {
                let source = self.pane_of(tab);
                let old = source.and_then(|p| p.tabs.iter().position(|t| t == tab));
                let was_showing = source.is_some_and(|p| p.showing.as_deref() == Some(tab));
                let same_pane = from.0 == pane_id;
                self.take(tab);
                let pane = find_pane_mut(&mut self.root, pane_id).expect("checked above");
                let wanted = index.map(|i| if same_pane && old.is_some_and(|o| i > o) { i - 1 } else { i });
                let at = wanted.unwrap_or(pane.tabs.len()).min(pane.tabs.len());
                pane.tabs.insert(at, tab.to_owned());
                // A reorder inside one pane keeps what the pane shows, because take passed a showing tab on to a neighbor.
                if focus || pane.showing.is_none() || (same_pane && was_showing) {
                    pane.showing = Some(tab.to_owned());
                }
                if focus {
                    self.active = pane_id.to_owned();
                }
                self.normalize(&before);
            }
            Some(side) => {
                if from.0 == pane_id && from.1 == 1 {
                    return Err(ALONE_MESSAGE.into());
                }
                self.take(tab);
                let new_pane = self.fresh_id("p");
                let split_id = self.fresh_id("s");
                let mut added = Some(Node::Pane(Pane { id: new_pane.clone(), tabs: vec![tab.to_owned()], showing: Some(tab.to_owned()) }));
                if !insert_beside(&mut self.root, pane_id, side, &mut added, &split_id) {
                    return Err(format!("No pane with id \"{pane_id}\".").into());
                }
                if focus {
                    self.active = new_pane;
                }
                self.normalize(&before);
            }
        }
        Ok(())
    }

    /// The saved form, with paths in place of ids. None when there is only one
    /// pane: the list of tabs says it all, and older settings stay the same.
    /// A tab with no file is not saved, as in `settings.tabs`.
    pub fn to_saved(&self, path_of: &dyn Fn(&str) -> Option<String>) -> Option<Value> {
        fn saved(node: &Node, path_of: &dyn Fn(&str) -> Option<String>) -> Value {
            match node {
                Node::Pane(p) => json!({
                    "type": "pane",
                    "tabs": p.tabs.iter().filter_map(|t| path_of(t)).collect::<Vec<_>>(),
                    "showing": p.showing.as_deref().and_then(path_of),
                }),
                Node::Split(s) => json!({
                    "type": "split",
                    "dir": s.dir.name(),
                    "sizes": s.sizes,
                    "children": s.children.iter().map(|c| saved(c, path_of)).collect::<Vec<_>>(),
                }),
            }
        }
        let mut copy = Layout::from_saved(&saved(&self.root, path_of), &|p| Some(p.to_owned()))?;
        copy.collapsed = false;
        if copy.pane_count() < 2 {
            return None;
        }
        // from_saved checked and cleaned it, so write it without the ids.
        Some(saved(&copy.root, &|t| Some(t.to_owned())))
    }

    /// Reads the saved form. `id_of` gives the tab of a path, or None for a file
    /// that did not open. Panes with no open tab go away. A shape that is not
    /// ours, or a tree over the limit, gives None: the window then has one pane.
    pub fn from_saved(saved: &Value, id_of: &dyn Fn(&str) -> Option<String>) -> Option<Layout> {
        fn read(value: &Value, depth: usize, layout: &mut Layout, seen: &mut Vec<String>, id_of: &dyn Fn(&str) -> Option<String>) -> Option<Node> {
            if depth > MAX_SAVED_DEPTH {
                return None;
            }
            let o = value.as_object()?;
            match o.get("type")?.as_str()? {
                "pane" => {
                    let mut tabs = Vec::new();
                    for path in o.get("tabs")?.as_array()? {
                        if let Some(id) = id_of(path.as_str()?) {
                            if !seen.contains(&id) {
                                seen.push(id.clone());
                                tabs.push(id);
                            }
                        }
                    }
                    let showing = o.get("showing").and_then(Value::as_str).and_then(id_of).filter(|id| tabs.contains(id)).or_else(|| tabs.first().cloned());
                    Some(Node::Pane(Pane { id: layout.fresh_id("p"), tabs, showing }))
                }
                "split" => {
                    let dir = match o.get("dir")?.as_str()? {
                        "row" => Dir::Row,
                        "column" => Dir::Column,
                        _ => return None,
                    };
                    let list = o.get("children")?.as_array()?;
                    let mut children = Vec::with_capacity(list.len());
                    for child in list {
                        children.push(read(child, depth + 1, layout, seen, id_of)?);
                    }
                    let given: Vec<f64> = o.get("sizes").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_f64).collect()).unwrap_or_default();
                    let good = given.len() == children.len() && given.iter().all(|s| s.is_finite() && *s > 0.0);
                    let sizes = if good { given } else { vec![1.0; children.len()] };
                    Some(Node::Split(Split { id: layout.fresh_id("s"), dir, sizes, children }))
                }
                _ => None,
            }
        }
        let mut layout = Layout::default();
        let mut seen = Vec::new();
        layout.root = read(saved, 0, &mut layout, &mut seen, id_of)?;
        layout.active = layout.panes().first().map(|p| p.id.clone()).unwrap_or_default();
        let before = layout.pane_ids();
        layout.normalize(&before);
        if across(&layout.root) > MAX_ACROSS || down(&layout.root) > MAX_DOWN {
            return None;
        }
        Some(layout)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One pane with the tabs.
    fn one(tabs: &[&str]) -> Layout {
        let mut l = Layout::default();
        tabs.iter().for_each(|t| l.add_tab(t));
        l
    }

    fn pane_of(l: &Layout, tab: &str) -> String {
        l.pane_of(tab).unwrap().id.clone()
    }

    #[test]
    fn a_new_tab_joins_the_active_pane_and_does_not_cover_it() {
        let mut l = one(&["a", "b"]);
        assert_eq!(l.active_showing(), Some("a"));
        l.show("b");
        l.add_tab("c");
        assert_eq!(l.active_showing(), Some("b"));
        assert_eq!(l.flattened(), ["a", "b", "c"]);
        assert_eq!(l.pane_count(), 1);
        assert_eq!(l.position(l.active_pane()), "whole window");
    }

    #[test]
    fn a_side_makes_a_pane_and_positions_read_plainly() {
        let mut l = one(&["a", "b", "c"]);
        let p = pane_of(&l, "a");
        l.move_tab("b", &p, Some(Side::Right), None, true).unwrap();
        assert_eq!(l.pane_count(), 2);
        assert_eq!(l.position(&pane_of(&l, "b")), "right");
        assert_eq!(l.position(&pane_of(&l, "a")), "left");
        assert_eq!(l.active_showing(), Some("b"));
        let right = pane_of(&l, "b");
        l.move_tab("c", &right, Some(Side::Top), None, true).unwrap();
        assert_eq!(l.position(&pane_of(&l, "c")), "right, top");
        assert_eq!(l.position(&pane_of(&l, "b")), "right, bottom");
        assert_eq!(l.flattened(), ["a", "c", "b"]);
    }

    #[test]
    fn three_across_reads_middle_and_a_same_direction_split_joins_its_parent() {
        let mut l = one(&["a", "b", "c"]);
        let p = pane_of(&l, "a");
        l.move_tab("b", &p, Some(Side::Right), None, true).unwrap();
        l.move_tab("c", &p, Some(Side::Right), None, true).unwrap();
        assert_eq!(l.position(&pane_of(&l, "a")), "left");
        assert_eq!(l.position(&pane_of(&l, "c")), "middle");
        assert_eq!(l.position(&pane_of(&l, "b")), "right");
        let Node::Split(s) = &l.root else { panic!("a split") };
        assert_eq!(s.children.len(), 3, "one flat split, not a split in a split");
        assert_eq!(s.sizes, [0.5, 0.5, 1.0], "the new pane takes half of its neighbor");
    }

    #[test]
    fn the_limit_is_three_across_and_three_down_and_a_refusal_changes_nothing() {
        let mut l = one(&["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]);
        let a = pane_of(&l, "a");
        l.move_tab("b", &a, Some(Side::Right), None, true).unwrap();
        l.move_tab("c", &a, Some(Side::Right), None, true).unwrap();
        let before = l.clone();
        assert_eq!(l.move_tab("d", &a, Some(Side::Left), None, true).unwrap_err().message, LIMIT_MESSAGE);
        assert_eq!(l, before);
        assert_eq!(l.check_new_beside(&a, Side::Right).unwrap_err().message, LIMIT_MESSAGE);
        l.check_new_beside(&a, Side::Bottom).unwrap();
        l.move_tab("d", &a, Some(Side::Bottom), None, true).unwrap();
        l.move_tab("e", &a, Some(Side::Bottom), None, true).unwrap();
        assert_eq!(l.pane_count(), 5);
        assert_eq!(l.move_tab("f", &a, Some(Side::Top), None, true).unwrap_err().message, LIMIT_MESSAGE);
        // The other columns still have room: 3 by 3 is 9 panes.
        let b = pane_of(&l, "b");
        l.move_tab("f", &b, Some(Side::Bottom), None, true).unwrap();
        l.move_tab("g", &b, Some(Side::Bottom), None, true).unwrap();
        let c = pane_of(&l, "c");
        l.move_tab("h", &c, Some(Side::Bottom), None, true).unwrap();
        l.move_tab("i", &c, Some(Side::Bottom), None, true).unwrap();
        assert_eq!(l.pane_count(), 9);
    }

    #[test]
    fn moving_the_tab_out_of_a_pane_frees_the_room_it_used() {
        let mut l = one(&["a", "b", "c"]);
        let a = pane_of(&l, "a");
        l.move_tab("b", &a, Some(Side::Right), None, true).unwrap();
        l.move_tab("c", &a, Some(Side::Right), None, true).unwrap();
        // b is alone in its column: moving it beside a keeps 3 across.
        l.move_tab("b", &a, Some(Side::Left), None, true).unwrap();
        assert_eq!(l.position(&pane_of(&l, "b")), "left");
    }

    #[test]
    fn a_tab_alone_in_its_pane_cannot_split_from_itself() {
        let mut l = one(&["a", "b"]);
        let a = pane_of(&l, "a");
        l.move_tab("b", &a, Some(Side::Right), None, true).unwrap();
        let b = pane_of(&l, "b");
        assert_eq!(l.move_tab("b", &b, Some(Side::Left), None, true).unwrap_err().message, ALONE_MESSAGE);
    }

    #[test]
    fn closing_shows_the_neighbor_in_the_same_pane_and_an_empty_pane_goes() {
        let mut l = one(&["a", "b", "c", "d"]);
        let first = pane_of(&l, "a");
        l.move_tab("d", &first, Some(Side::Right), None, true).unwrap();
        l.show("b");
        l.remove_tab("b");
        assert_eq!(l.active_showing(), Some("c"), "the right neighbor, not a tab of the other pane");
        l.remove_tab("c");
        assert_eq!(l.active_showing(), Some("a"), "else the left neighbor");
        l.remove_tab("a");
        assert_eq!(l.pane_count(), 1, "the split collapses");
        assert_eq!(l.active_showing(), Some("d"), "the focus passes to the pane that is left");
        l.remove_tab("d");
        assert_eq!(l.pane_count(), 1, "the last pane stays for the next tab");
        assert_eq!(l.active_showing(), None);
        l.add_tab("e");
        assert_eq!(l.active_showing(), Some("e"));
    }

    #[test]
    fn ids_stay_stable_while_panes_and_splits_exist() {
        let mut l = one(&["a", "b", "c"]);
        let a = pane_of(&l, "a");
        l.move_tab("b", &a, Some(Side::Right), None, true).unwrap();
        let b = pane_of(&l, "b");
        let Node::Split(s) = &l.root else { panic!("a split") };
        let split = s.id.clone();
        l.show("c");
        l.apply_order(&["c".into(), "a".into()]);
        l.set_sizes(&split, &[2.0, 1.0]).unwrap();
        assert_eq!((pane_of(&l, "a"), pane_of(&l, "b")), (a, b));
        let Node::Split(s) = &l.root else { panic!("a split") };
        assert_eq!((s.id.as_str(), s.sizes.as_slice()), (split.as_str(), [2.0, 1.0].as_slice()));
    }

    #[test]
    fn join_uses_the_index_before_the_move_and_a_reorder_keeps_what_shows() {
        let mut l = one(&["a", "b", "c"]);
        let p = pane_of(&l, "a");
        l.move_tab("a", &p, None, Some(3), false).unwrap();
        assert_eq!(l.flattened(), ["b", "c", "a"]);
        assert_eq!(l.active_showing(), Some("a"), "the moved tab was showing and still is");
        l.move_tab("c", &p, None, Some(0), false).unwrap();
        assert_eq!(l.flattened(), ["c", "b", "a"]);
        assert_eq!(l.active_showing(), Some("a"), "without focus the pane keeps what it shows");
        l.move_tab("b", &p, None, None, true).unwrap();
        assert_eq!(l.active_showing(), Some("b"), "a drag by the user shows the tab");
    }

    #[test]
    fn without_focus_the_active_pane_stays() {
        let mut l = one(&["a", "b", "c"]);
        let a = pane_of(&l, "a");
        l.move_tab("b", &a, Some(Side::Right), None, false).unwrap();
        assert_eq!(l.active_pane(), a);
        assert_eq!(l.active_showing(), Some("a"));
        let b = pane_of(&l, "b");
        l.move_tab("c", &b, None, None, false).unwrap();
        assert_eq!(l.pane_of("b").unwrap().showing.as_deref(), Some("b"), "the joined pane keeps what it shows");
        assert_eq!(l.active_pane(), a);
    }

    #[test]
    fn tab_order_never_crosses_panes() {
        let mut l = one(&["a", "b", "c", "d"]);
        let a = pane_of(&l, "a");
        l.move_tab("d", &a, Some(Side::Right), None, true).unwrap();
        l.apply_order(&["d".into(), "c".into(), "b".into(), "a".into()]);
        assert_eq!(l.flattened(), ["c", "b", "a", "d"]);
    }

    #[test]
    fn bad_sizes_and_unknown_ids_are_errors() {
        let mut l = one(&["a", "b"]);
        let a = pane_of(&l, "a");
        l.move_tab("b", &a, Some(Side::Right), None, true).unwrap();
        let Node::Split(s) = &l.root else { panic!("a split") };
        let split = s.id.clone();
        assert!(l.set_sizes(&split, &[1.0]).is_err());
        assert!(l.set_sizes(&split, &[1.0, -1.0]).is_err());
        assert!(l.set_sizes(&split, &[1.0, f64::NAN]).is_err());
        assert!(l.set_sizes("nope", &[1.0, 1.0]).is_err());
        assert!(l.focus("nope").is_err());
        assert_eq!(l.move_tab("nope", &a, None, None, true).unwrap_err(), ShellError::no_such_tab("nope"));
        assert!(l.move_tab("a", "nope", Some(Side::Left), None, true).is_err());
    }

    #[test]
    fn the_json_for_the_page_has_the_agreed_shape() {
        let mut l = one(&["a", "b"]);
        let a = pane_of(&l, "a");
        assert_eq!(l.to_json(), json!({ "type": "pane", "id": a, "tabIds": ["a", "b"], "showing": "a" }));
        l.move_tab("b", &a, Some(Side::Bottom), None, true).unwrap();
        let v = l.to_json();
        assert_eq!(v["type"], "split");
        assert_eq!(v["dir"], "column");
        assert_eq!(v["sizes"], json!([1.0, 1.0]));
        assert_eq!(v["children"][1]["tabIds"], json!(["b"]));
    }

    fn path(id: &str) -> Option<String> {
        id.starts_with('t').then(|| format!("/n/{id}.md"))
    }

    fn id(path: &str) -> Option<String> {
        path.strip_prefix("/n/").and_then(|p| p.strip_suffix(".md")).map(str::to_owned).filter(|p| p != "t9")
    }

    #[test]
    fn one_pane_saves_nothing() {
        assert_eq!(one(&["t1", "t2"]).to_saved(&path), None);
    }

    #[test]
    fn the_layout_survives_a_restart_with_sizes_and_what_shows() {
        let mut l = one(&["t1", "t2", "t3"]);
        let a = pane_of(&l, "t1");
        l.move_tab("t3", &a, Some(Side::Right), None, true).unwrap();
        l.show("t2");
        let Node::Split(s) = &l.root else { panic!("a split") };
        let split = s.id.clone();
        l.set_sizes(&split, &[3.0, 1.0]).unwrap();
        let saved = l.to_saved(&path).unwrap();
        assert_eq!(saved["children"][0]["tabs"], json!(["/n/t1.md", "/n/t2.md"]));
        assert!(saved["children"][0].get("id").is_none(), "ids do not go to the file");
        let back = Layout::from_saved(&saved, &id).unwrap();
        assert_eq!(back.flattened(), ["t1", "t2", "t3"]);
        assert_eq!(back.pane_of("t2").unwrap().showing.as_deref(), Some("t2"));
        assert_eq!(back.position(&pane_of(&back, "t3")), "right");
        let Node::Split(s) = &back.root else { panic!("a split") };
        assert_eq!(s.sizes, [3.0, 1.0]);
    }

    #[test]
    fn a_file_that_did_not_open_and_a_tab_with_no_file_drop_out() {
        let mut l = one(&["t1", "u1"]);
        let a = pane_of(&l, "t1");
        l.move_tab("u1", &a, Some(Side::Right), None, true).unwrap();
        assert_eq!(l.to_saved(&path), None, "without the untitled tab only one pane is left");
        let saved = json!({ "type": "split", "dir": "row", "sizes": [1, 1], "children": [
            { "type": "pane", "tabs": ["/n/t1.md"], "showing": "/n/t1.md" },
            { "type": "pane", "tabs": ["/n/t9.md"], "showing": "/n/t9.md" },
        ] });
        let back = Layout::from_saved(&saved, &id).unwrap();
        assert_eq!(back.pane_count(), 1);
        assert_eq!(back.active_showing(), Some("t1"));
    }

    #[test]
    fn a_saved_shape_that_is_not_ours_gives_none() {
        let pane = |t: &str| json!({ "type": "pane", "tabs": [t] });
        assert!(Layout::from_saved(&json!(null), &id).is_none());
        assert!(Layout::from_saved(&json!({ "type": "tree" }), &id).is_none());
        assert!(Layout::from_saved(&json!({ "type": "pane", "tabs": [1] }), &id).is_none());
        assert!(Layout::from_saved(&json!({ "type": "split", "dir": "up", "children": [] }), &id).is_none());
        let wide = json!({ "type": "split", "dir": "row", "children": [pane("/n/t1.md"), pane("/n/t2.md"), pane("/n/t3.md"), pane("/n/t4.md")] });
        assert!(Layout::from_saved(&wide, &id).is_none(), "over the limit");
        let bad_sizes = json!({ "type": "split", "dir": "row", "sizes": [0, "x"], "children": [pane("/n/t1.md"), pane("/n/t2.md")] });
        let Node::Split(s) = Layout::from_saved(&bad_sizes, &id).unwrap().root else { panic!("a split") };
        assert_eq!(s.sizes, [1.0, 1.0], "bad sizes become equal");
        let twice = json!({ "type": "split", "dir": "row", "children": [pane("/n/t1.md"), pane("/n/t1.md")] });
        assert_eq!(Layout::from_saved(&twice, &id).unwrap().flattened(), ["t1"], "a tab is in one pane only");
    }
}
