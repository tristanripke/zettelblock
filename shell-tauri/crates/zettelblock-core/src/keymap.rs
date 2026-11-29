//! The keymap (ARCHITECTURE.md section 13): the key chord of each action, or
//! None for no binding. Chords use the
//! format of 13.2: lowercase, modifiers in the order ctrl, cmd, alt, shift,
//! then the key. Ctrl+1 to Ctrl+9 stay fixed and are not in the keymap.
//!
//! macOS (18.3.8): `cmd` is the Command key. The defaults use `cmd` where
//! Windows and Linux use `ctrl`, except Ctrl+Tab and Ctrl+Shift+Tab, and the
//! fixed tab chords are Cmd+1 to Cmd+9. Every rule takes a `mac` flag, so the
//! tests check both platforms on any system, and the plain functions use `MAC`.
//! On Windows and Linux `cmd` and `meta` still read as `ctrl`.
//!
//! The web layer turns key events into chord text, so this module has no
//! key event conversion.

use serde_json::{Map, Value, json};

/// One action that the user can bind to a chord (13.1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KeyAction {
    pub name: &'static str,
    pub label: &'static str,
    pub default_chord: Option<&'static str>,
    pub editor_owned: bool,
}

const fn a(name: &'static str, label: &'static str, chord: &'static str, editor_owned: bool) -> KeyAction {
    KeyAction { name, label, default_chord: Some(chord), editor_owned }
}

/// An action with no default chord (the user can bind one).
const fn unbound(name: &'static str, label: &'static str, editor_owned: bool) -> KeyAction {
    KeyAction { name, label, default_chord: None, editor_owned }
}

pub const ACTIONS: [KeyAction; 40] = [
    a("newTab", "New tab", "ctrl+n", false),
    a("openFiles", "Open files", "ctrl+o", false),
    a("save", "Save", "ctrl+s", false),
    a("saveAs", "Save as", "ctrl+shift+s", false),
    a("closeTab", "Close tab", "ctrl+w", false),
    a("reopenClosedTab", "Reopen closed tab", "ctrl+shift+t", false),
    a("nextTab", "Next tab", "ctrl+tab", false),
    a("previousTab", "Previous tab", "ctrl+shift+tab", false),
    a("settings", "Settings", "ctrl+comma", false),
    a("zoomIn", "Zoom in", "ctrl+plus", false),
    a("zoomOut", "Zoom out", "ctrl+minus", false),
    a("zoomReset", "Reset zoom", "ctrl+0", false),
    // Find and replace is a separate action from Find.
    a("find", "Find", "ctrl+f", true),
    a("findReplace", "Find and replace", "ctrl+h", true),
    // Not Ctrl+Alt with a symbol or a digit: German layouts use Ctrl+Alt as AltGr for those keys.
    a("widthNarrower", "Narrower text column", "ctrl+alt+arrowleft", true),
    a("widthWider", "Wider text column", "ctrl+alt+arrowright", true),
    a("widthFull", "Full width text column", "ctrl+alt+f", true),
    // Undo agent change and the History list (3.5): the page runs them. No
    // control method or zblock command starts them, so agents cannot.
    a("undoAgentChange", "Undo agent change", "ctrl+alt+z", true),
    a("redoAgentChange", "Redo agent change", "ctrl+alt+shift+z", true),
    // No default: Cmd+Option+H hides the other apps on macOS.
    unbound("agentHistory", "Agent history", true),
    // Formatting (5.2). The page runs them, and
    // in plain text and table views they do nothing. The headings are Ctrl+Shift+1 to 6.
    // Ctrl+Shift with a digit or the period works by key code.
    a("bold", "Bold", "ctrl+b", true),
    a("italic", "Italic", "ctrl+i", true),
    a("strikethrough", "Strikethrough", "ctrl+shift+x", true),
    a("highlight", "Highlight", "ctrl+shift+h", true),
    a("inlineCode", "Inline code", "ctrl+e", true),
    a("link", "Link", "ctrl+k", true),
    a("heading1", "Heading 1", "ctrl+shift+1", true),
    a("heading2", "Heading 2", "ctrl+shift+2", true),
    a("heading3", "Heading 3", "ctrl+shift+3", true),
    a("heading4", "Heading 4", "ctrl+shift+4", true),
    a("heading5", "Heading 5", "ctrl+shift+5", true),
    a("heading6", "Heading 6", "ctrl+shift+6", true),
    a("normalText", "Normal text", "ctrl+shift+0", true),
    a("bulletList", "Bullet list", "ctrl+shift+8", true),
    a("numberedList", "Numbered list", "ctrl+shift+7", true),
    a("taskList", "Task list", "ctrl+shift+9", true),
    a("quote", "Quote", "ctrl+shift+period", true),
    // The page runs it (19.6).
    a("pastePlainText", "Paste as plain text", "ctrl+shift+v", true),
    // The view options of 5 have no default chord.
    unbound("toggleLineNumbers", "Show or hide line numbers", true),
    unbound("toggleWordCount", "Show or hide the word count", true),
];

/// True on macOS: the platform of this build.
pub const MAC: bool = cfg!(target_os = "macos");

/// The chords that keep Ctrl on macOS too.
const KEEP_CTRL: [&str; 2] = ["ctrl+tab", "ctrl+shift+tab"];

/// macOS defaults that do not follow the ctrl to cmd rule (the same table as
/// `MAC_DEFAULTS` of the web layer): Cmd+H hides the app, so Find and replace
/// is Cmd+Option+F, and the full width column moves to Cmd+Option+W. Cmd+Shift+3
/// to 6 take screenshots, so the headings and Normal text use Cmd+Option with the digit.
const MAC_DEFAULTS: [(&str, &str); 9] = [
    ("ctrl+h", "cmd+alt+f"),
    ("ctrl+alt+f", "cmd+alt+w"),
    ("ctrl+shift+1", "cmd+alt+1"),
    ("ctrl+shift+2", "cmd+alt+2"),
    ("ctrl+shift+3", "cmd+alt+3"),
    ("ctrl+shift+4", "cmd+alt+4"),
    ("ctrl+shift+5", "cmd+alt+5"),
    ("ctrl+shift+6", "cmd+alt+6"),
    ("ctrl+shift+0", "cmd+alt+0"),
];

const MODIFIER_ORDER: [&str; 4] = ["ctrl", "cmd", "alt", "shift"];

pub fn find_action(name: &str) -> Option<&'static KeyAction> {
    ACTIONS.iter().find(|a| a.name == name)
}

/// A default chord for the platform: on macOS `ctrl+s` gives `cmd+s`.
pub fn platform_chord(chord: &str, mac: bool) -> String {
    if mac {
        if let Some((_, special)) = MAC_DEFAULTS.iter().find(|(from, _)| *from == chord) {
            return (*special).to_owned();
        }
    }
    match chord.strip_prefix("ctrl+") {
        Some(rest) if mac && !KEEP_CTRL.contains(&chord) => format!("cmd+{rest}"),
        _ => chord.to_owned(),
    }
}

/// The default chord of an action on the platform, or None.
pub fn default_chord(action: &KeyAction, mac: bool) -> Option<String> {
    action.default_chord.map(|c| platform_chord(c, mac))
}

/// The fixed tab chords: Ctrl+1 to Ctrl+9, on macOS Cmd+1 to Cmd+9 (go to
/// tab N, and 9 goes to the last tab).
pub fn fixed_chords(mac: bool) -> Vec<String> {
    let modifier = if mac { "cmd" } else { "ctrl" };
    (1..=9).map(|n| format!("{modifier}+{n}")).collect()
}

/// The tab number of a fixed tab chord, or None.
pub fn fixed_tab(chord: &str, mac: bool) -> Option<usize> {
    let modifier = if mac { "cmd+" } else { "ctrl+" };
    chord.strip_prefix(modifier).and_then(|d| d.parse::<usize>().ok()).filter(|n| (1..=9).contains(n))
}

/// Puts a chord into the 13.2 format for this platform (see normalize_for).
pub fn normalize(chord: &str) -> String {
    normalize_for(chord, MAC)
}

/// Puts a chord into the 13.2 format. Key aliases change to the standard
/// names. "=", "+", and "add" give "plus", and "-" and "subtract" give "minus".
/// On macOS "cmd", "command", "meta", and "mod" give `cmd`. Elsewhere they give `ctrl`.
pub fn normalize_for(chord: &str, mac: bool) -> String {
    let text = chord.trim().to_lowercase();
    if text.is_empty() {
        return String::new();
    }
    // A chord can end in the "+" key itself, for example "ctrl++".
    let ends_in_plus = text.ends_with("++") || text == "+";
    let mut parts: Vec<String> = text.split('+').map(str::trim).filter(|p| !p.is_empty()).map(str::to_owned).collect();
    if ends_in_plus {
        parts.push("plus".into());
    }
    let Some(key) = parts.pop() else { return String::new() };
    let mods: Vec<&str> = parts
        .iter()
        .map(|p| match p.as_str() {
            "control" => "ctrl",
            "mod" | "cmd" | "command" | "meta" => {
                if mac {
                    "cmd"
                } else {
                    "ctrl"
                }
            }
            "option" => "alt",
            other => other,
        })
        .collect();
    let mut out: Vec<String> = MODIFIER_ORDER.iter().filter(|m| mods.contains(m)).map(|m| (*m).to_owned()).collect();
    out.push(key_alias(&key).to_owned());
    out.join("+")
}

fn key_alias(key: &str) -> &str {
    match key {
        "=" | "add" | "equal" => "plus",
        "-" | "subtract" => "minus",
        "," => "comma",
        "." | "dot" => "period",
        "esc" => "escape",
        " " | "spacebar" => "space",
        "page_down" | "next" => "pagedown",
        "page_up" | "prior" => "pageup",
        "del" => "delete",
        other => other,
    }
}

/// None for a chord that the keymap accepts on this platform (see validate_for).
pub fn validate(chord: &str) -> Option<&'static str> {
    validate_for(chord, MAC)
}

/// None for a chord that the keymap accepts, else the reason in plain words.
pub fn validate_for(chord: &str, mac: bool) -> Option<&'static str> {
    if chord.is_empty() {
        return Some("the chord is empty.");
    }
    let parts: Vec<&str> = chord.split('+').collect();
    let (key, mods) = parts.split_last().expect("split gives at least one part");
    if mods.iter().any(|m| !MODIFIER_ORDER.contains(m) || (*m == "cmd" && !mac)) {
        return Some(if mac { "use only the modifiers ctrl, cmd, alt, and shift." } else { "use only the modifiers ctrl, alt, and shift." });
    }
    if key.is_empty() || MODIFIER_ORDER.contains(key) || *key == "control" {
        return Some("the chord needs a key that is not a modifier.");
    }
    if !mods.iter().any(|m| matches!(*m, "ctrl" | "cmd" | "alt")) && !is_function_key(key) {
        return Some(if mac {
            "use Cmd, Ctrl, or Option with the key, or a key from F1 to F12."
        } else {
            "use Ctrl or Alt with the key, or a key from F1 to F12."
        });
    }
    if fixed_tab(chord, mac).is_some() {
        return Some(if mac { "Cmd+1 to Cmd+9 go to a tab and cannot change." } else { "Ctrl+1 to Ctrl+9 go to a tab and cannot change." });
    }
    None
}

pub fn is_function_key(key: &str) -> bool {
    key.len() >= 2 && key.len() <= 3 && key.starts_with('f') && key[1..].parse::<u8>().is_ok_and(|n| (1..=12).contains(&n))
}

/// The keymap: every action of ACTIONS, with a chord or None.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Keymap {
    map: Vec<(&'static str, Option<String>)>,
    mac: bool,
}

impl Keymap {
    /// The keymap from the stored "keymap" object of settings.json.
    pub fn new(stored: Option<&Map<String, Value>>) -> Self {
        Self::new_for(stored, MAC)
    }

    /// The keymap with the rules of macOS (`mac`) or of Windows and Linux.
    pub fn new_for(stored: Option<&Map<String, Value>>, mac: bool) -> Self {
        Self { map: sanitize_for(stored, mac), mac }
    }

    pub fn defaults() -> Self {
        Self::defaults_for(MAC)
    }

    pub fn defaults_for(mac: bool) -> Self {
        Self { map: ACTIONS.iter().map(|a| (a.name, default_chord(a, mac))).collect(), mac }
    }

    /// The tab number of a fixed tab chord of this keymap's platform, or None.
    pub fn fixed_tab(&self, chord: &str) -> Option<usize> {
        fixed_tab(chord, self.mac)
    }

    /// The chord of an action, or None when it has no binding.
    pub fn chord_of(&self, action: &str) -> Option<&str> {
        self.map.iter().find(|(n, _)| *n == action).and_then(|(_, c)| c.as_deref())
    }

    /// The action that has the chord, or None.
    pub fn action_for(&self, chord: &str) -> Option<&'static str> {
        self.map.iter().find(|(_, c)| c.as_deref() == Some(chord)).map(|(n, _)| *n)
    }

    /// Sets new chords for some actions. Each value is a chord, null (no
    /// binding), or "default". Errors for an unknown action, a bad chord, or
    /// a chord that two actions would share. Nothing changes on an error.
    pub fn update(&mut self, changes: &Map<String, Value>) -> Result<bool, String> {
        let mut next = self.map.clone();
        for (action, value) in changes {
            let Some(def) = find_action(action) else {
                let known: Vec<_> = ACTIONS.iter().map(|a| a.name).collect();
                return Err(format!("Unknown action \"{action}\". Known actions: {}.", known.join(", ")));
            };
            let slot = &mut next.iter_mut().find(|(n, _)| *n == def.name).expect("every action has a slot").1;
            match value {
                Value::Null => *slot = None,
                Value::String(s) if s == "default" => *slot = default_chord(def, self.mac),
                Value::String(s) => {
                    let chord = normalize_for(s, self.mac);
                    if let Some(problem) = validate_for(&chord, self.mac) {
                        return Err(format!("Chord \"{s}\" for {action}: {problem}"));
                    }
                    *slot = Some(chord);
                }
                other => return Err(format!("Chord for {action} must be a string or null, not {other}.")),
            }
        }
        for (i, (_, chord)) in next.iter().enumerate() {
            let Some(chord) = chord else { continue };
            let names: Vec<&str> = next.iter().filter(|(_, c)| c.as_ref() == Some(chord)).map(|(n, _)| *n).collect();
            if names.len() > 1 && next[..i].iter().all(|(_, c)| c.as_ref() != Some(chord)) {
                return Err(format!(
                    "Chord \"{chord}\" is in use by {}. Give the other action a different chord or null in the same call.",
                    names.join(" and ")
                ));
            }
        }
        Ok(self.replace(next))
    }

    /// Binds one action. The action that had the chord before loses it (the
    /// "Replace" choice).
    pub fn bind(&mut self, action: &str, chord: Option<&str>) -> bool {
        let mut next = self.map.clone();
        for (name, c) in next.iter_mut() {
            if *name == action {
                *c = chord.map(str::to_owned);
            } else if chord.is_some() && c.as_deref() == chord {
                *c = None;
            }
        }
        self.replace(next)
    }

    pub fn reset(&mut self, action: &str) -> bool {
        let chord = find_action(action).and_then(|a| default_chord(a, self.mac));
        self.bind(action, chord.as_deref())
    }

    pub fn reset_all(&mut self) -> bool {
        self.replace(Self::defaults_for(self.mac).map)
    }

    fn replace(&mut self, next: Vec<(&'static str, Option<String>)>) -> bool {
        let changed = self.map != next;
        self.map = next;
        changed
    }

    /// The chords that the editor forwards to the Shell: all Shell actions and
    /// the fixed tab chords (Ctrl+1 to Ctrl+9, on macOS Cmd+1 to Cmd+9).
    pub fn forward_chords(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for action in ACTIONS.iter().filter(|a| !a.editor_owned) {
            if let Some(chord) = self.chord_of(action.name) {
                if !out.iter().any(|c| c == chord) {
                    out.push(chord.to_owned());
                }
            }
        }
        for chord in fixed_chords(self.mac) {
            if !out.contains(&chord) {
                out.push(chord);
            }
        }
        out
    }

    /// The "keymap" message for the editor (13.3).
    pub fn to_editor_message(&self) -> Value {
        let editor: Map<String, Value> = ACTIONS
            .iter()
            .filter(|a| a.editor_owned)
            .map(|a| (a.name.to_owned(), self.chord_of(a.name).map_or(Value::Null, |c| Value::String(c.to_owned()))))
            .collect();
        json!({ "type": "keymap", "forward": self.forward_chords(), "editor": editor })
    }

    /// The whole keymap as the settings.json object: every action, a chord or null.
    pub fn to_json(&self) -> Value {
        Value::Object(self.map.iter().map(|(n, c)| ((*n).to_owned(), c.clone().map_or(Value::Null, Value::String))).collect())
    }
}

/// Makes a full keymap from stored values. A missing action gets its
/// default. An unknown action goes away. A bad chord gets the default. When
/// two actions share a chord, the later one loses it.
pub fn sanitize(stored: Option<&Map<String, Value>>) -> Vec<(&'static str, Option<String>)> {
    sanitize_for(stored, MAC)
}

/// sanitize with the rules of macOS (`mac`) or of Windows and Linux.
pub fn sanitize_for(stored: Option<&Map<String, Value>>, mac: bool) -> Vec<(&'static str, Option<String>)> {
    let mut map: Vec<(&'static str, Option<String>)> = ACTIONS.iter().map(|a| (a.name, default_chord(a, mac))).collect();
    if let Some(stored) = stored {
        for (i, action) in ACTIONS.iter().enumerate() {
            match stored.get(action.name) {
                None => {}
                Some(Value::Null) => map[i].1 = None,
                Some(Value::String(value)) => {
                    let chord = normalize_for(value, mac);
                    map[i].1 = if validate_for(&chord, mac).is_none() { Some(chord) } else { default_chord(action, mac) };
                }
                Some(_) => map[i].1 = default_chord(action, mac),
            }
        }
    }
    let mut seen: Vec<String> = Vec::new();
    for (_, chord) in map.iter_mut() {
        if let Some(c) = chord.clone() {
            if seen.contains(&c) {
                *chord = None;
            } else {
                seen.push(c);
            }
        }
    }
    map
}

#[cfg(test)]
mod tests {
    //! The "Chords and the keymap" checks.
    use super::*;

    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn chords() {
        assert_eq!(normalize_for("Ctrl+Shift+Alt+T", false), "ctrl+alt+shift+t");
        assert_eq!(normalize_for("ctrl+=", false), "ctrl+plus");
        assert_eq!(normalize_for("ctrl++", false), "ctrl+plus");
        assert_eq!(normalize_for("ctrl+-", false), "ctrl+minus");
        assert_eq!(normalize_for("ctrl+,", false), "ctrl+comma");
        assert_eq!(normalize_for("Cmd+S", false), "ctrl+s");
        assert!(validate_for("w", false).is_some() && validate_for("shift+w", false).is_some(), "a chord needs ctrl or alt");
        assert!(validate_for("f5", false).is_none() && validate_for("f12", false).is_none() && validate_for("f13", false).is_some(), "F1 to F12 need no modifier");
        assert!(validate_for("ctrl+3", false).is_some(), "ctrl+1 to ctrl+9 are fixed");
        assert!(validate_for("alt+shift+x", false).is_none());
    }

    #[test]
    fn keymap() {
        let mut km = Keymap::new_for(None, false);
        assert_eq!(km.chord_of("closeTab"), Some("ctrl+w"));
        assert_eq!(km.chord_of("widthWider"), Some("ctrl+alt+arrowright"));
        assert_eq!(km.chord_of("widthFull"), Some("ctrl+alt+f"));
        assert_eq!(km.action_for("ctrl+comma"), Some("settings"));
        assert_eq!(km.action_for("ctrl+plus"), Some("zoomIn"));
        let error = km.update(&obj(json!({ "closeTab": "ctrl+n" }))).unwrap_err();
        assert!(error.contains("newTab"), "a chord in use is refused and names the other action: {error}");
        km.update(&obj(json!({ "closeTab": "ctrl+n", "newTab": "ctrl+alt+n" }))).unwrap();
        assert_eq!((km.chord_of("closeTab"), km.chord_of("newTab")), (Some("ctrl+n"), Some("ctrl+alt+n")), "a swap in one update");
        km.bind("save", Some("ctrl+n"));
        assert_eq!((km.chord_of("save"), km.chord_of("closeTab")), (Some("ctrl+n"), None), "Replace takes the chord");
        km.reset_all();
        assert_eq!((km.chord_of("closeTab"), km.chord_of("save")), (Some("ctrl+w"), Some("ctrl+s")));
        let msg = km.to_editor_message();
        let forward: Vec<&str> = msg["forward"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        assert!(msg["type"] == "keymap" && forward.contains(&"ctrl+w") && forward.contains(&"ctrl+9") && !forward.contains(&"ctrl+f"));
        assert!(msg["editor"]["find"] == "ctrl+f" && msg["editor"]["findReplace"] == "ctrl+h" && msg["editor"].as_object().unwrap().len() == 28);
        assert!(msg["editor"]["toggleLineNumbers"].is_null() && msg["editor"]["toggleWordCount"].is_null(), "the view options have no default chord");
        assert!(msg["editor"]["bold"] == "ctrl+b" && msg["editor"]["quote"] == "ctrl+shift+period" && msg["editor"]["heading6"] == "ctrl+shift+6" && msg["editor"]["normalText"] == "ctrl+shift+0");
        assert!(!forward.contains(&"ctrl+b"), "the page runs the format actions itself");
        assert!(msg["editor"]["undoAgentChange"] == "ctrl+alt+z" && msg["editor"]["redoAgentChange"] == "ctrl+alt+shift+z" && msg["editor"]["agentHistory"].is_null());
        assert!(!forward.contains(&"ctrl+alt+z"), "the page runs undo agent change itself");
        assert_eq!(ACTIONS.len(), 40, "the 20 general actions, the 17 format actions, paste as plain text, and the two view options");
        // macOS: the ctrl to cmd rule, and agentHistory stays unbound.
        let mac = Keymap::new_for(None, true);
        assert_eq!((mac.chord_of("undoAgentChange"), mac.chord_of("redoAgentChange"), mac.chord_of("agentHistory")), (Some("cmd+alt+z"), Some("cmd+alt+shift+z"), None));
        assert_eq!((mac.chord_of("bold"), mac.chord_of("heading1"), mac.chord_of("quote")), (Some("cmd+b"), Some("cmd+alt+1"), Some("cmd+shift+period")));
        // Cmd+Shift+3 to 6 take screenshots on macOS: the headings keep Cmd+Option there.
        assert_eq!((mac.chord_of("heading3"), mac.chord_of("normalText"), mac.chord_of("bulletList")), (Some("cmd+alt+3"), Some("cmd+alt+0"), Some("cmd+shift+8")));
        // No two defaults share a chord, on either platform.
        for m in [false, true] {
            let km = Keymap::defaults_for(m);
            assert_eq!(Keymap::new_for(None, m), km, "sanitize keeps every default");
        }
        assert_eq!(normalize_for("Ctrl+Shift+.", false), "ctrl+shift+period");
    }

    #[test]
    fn sanitize_rules() {
        let map = Keymap::new_for(Some(&obj(json!({ "closeTab": "ctrl+s", "bogus": "ctrl+q", "find": "q" }))), false);
        assert!(map.chord_of("closeTab").is_none() || map.chord_of("save").is_none(), "sanitize removes a duplicate chord");
        assert_eq!(map.chord_of("find"), Some("ctrl+f"), "a bad chord gets the default");
        assert!(map.to_json().get("bogus").is_none(), "an unknown action goes away");
    }

    #[test]
    fn mac_rules() {
        // The defaults use cmd, except Ctrl+Tab and Ctrl+Shift+Tab.
        let mut km = Keymap::new_for(None, true);
        assert_eq!(km.chord_of("save"), Some("cmd+s"));
        assert_eq!(km.chord_of("settings"), Some("cmd+comma"));
        assert_eq!(km.chord_of("widthNarrower"), Some("cmd+alt+arrowleft"));
        // The two exceptions of the web layer: Cmd+H hides the app on macOS.
        assert_eq!(km.chord_of("find"), Some("cmd+f"));
        assert_eq!(km.chord_of("findReplace"), Some("cmd+alt+f"));
        assert_eq!(km.chord_of("widthFull"), Some("cmd+alt+w"));
        assert_eq!(km.chord_of("nextTab"), Some("ctrl+tab"));
        assert_eq!(km.chord_of("previousTab"), Some("ctrl+shift+tab"));
        // cmd is its own modifier, in the order ctrl, cmd, alt, shift.
        assert_eq!(normalize_for("Shift+Command+Option+Control+T", true), "ctrl+cmd+alt+shift+t");
        assert_eq!(normalize_for("meta+s", true), "cmd+s");
        assert!(validate_for("cmd+shift+x", true).is_none() && validate_for("ctrl+x", true).is_none());
        assert!(validate_for("cmd+shift+x", false).is_some(), "cmd is not a modifier on Windows and Linux");
        // Cmd+1 to Cmd+9 are fixed, and Ctrl+3 is free on macOS.
        assert!(validate_for("cmd+3", true).is_some() && validate_for("ctrl+3", true).is_none());
        assert_eq!((fixed_tab("cmd+9", true), fixed_tab("ctrl+9", true), fixed_tab("ctrl+9", false)), (Some(9), None, Some(9)));
        let forward = km.forward_chords();
        assert!(forward.contains(&"cmd+w".to_owned()) && forward.contains(&"cmd+1".to_owned()) && !forward.contains(&"ctrl+1".to_owned()));
        // A stored Windows keymap keeps its chords. "default" and reset give the macOS chord.
        let stored = Keymap::new_for(Some(&obj(json!({ "save": "ctrl+shift+k" }))), true);
        assert_eq!(stored.chord_of("save"), Some("ctrl+shift+k"));
        // Cmd+K is the Link chord, and Cmd+J is free.
        assert!(km.update(&obj(json!({ "save": "cmd+k" }))).unwrap_err().contains("link"));
        km.update(&obj(json!({ "save": "cmd+j" }))).unwrap();
        km.update(&obj(json!({ "save": "default" }))).unwrap();
        assert_eq!(km.chord_of("save"), Some("cmd+s"));
        km.bind("save", Some("cmd+j"));
        km.reset("save");
        assert_eq!(km.chord_of("save"), Some("cmd+s"));
    }
}
