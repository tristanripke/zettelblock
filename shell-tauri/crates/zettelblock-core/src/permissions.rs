//! Agent permissions (ARCHITECTURE.md 8.2):
//! one switch for each agent action. The user turns them on and off in
//! Settings, Agent permissions. The control channel checks them before a
//! method runs (`control::reply_to_line`), so the check covers zblock and the
//! MCP server alike. All are on by default, except the ones in DEFAULT_OFF,
//! and a missing key takes its default.
//!
//! Keep this table equal to `web/src/ui/settings/model.ts`, and keep its
//! layout: `web/test/contracts.test.ts` reads this file and compares the two.

use serde_json::{Map, Value};

use crate::protocol::{Call, EditorOp, Method};
use crate::settings_patch::UserOnly;

/// An agent action: the settings key, the zblock command, the group, and the label in Settings.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AgentAction {
    pub key: &'static str,
    pub command: &'static str,
    pub group: &'static str,
    pub label: &'static str,
}

/// The error code of a call that a switch turns off (the "code" of the error object).
pub const ERROR_CODE: &str = match crate::error::ErrorKind::PermissionDenied.code() {
    Some(code) => code,
    None => panic!("permissionDenied is a public code"),
};

/// The settings key. Only the Settings UI changes it, through the page-only call SET_METHOD.
pub const SETTINGS_KEY: &str = "agentPermissions";

/// The shellCall method of the Settings page. It is not a control channel method.
pub const SET_METHOD: &str = "setAgentPermissions";

/// The exit code of zblock for a call that a switch turns off.
pub const EXIT_CODE: i32 = 3;

pub const GROUPS: [&str; 5] = ["Read", "Edit", "Navigate", "Files", "App"];

const fn action(key: &'static str, command: &'static str, group: &'static str, label: &'static str) -> AgentAction {
    AgentAction { key, command, group, label }
}

pub const ALL: [AgentAction; 24] = [
    action("tabs", "tabs", "Read", "List the open tabs"),
    action("read", "read", "Read", "Read the text of a tab"),
    action("outline", "outline", "Read", "Read the headings"),
    action("selection", "selection", "Read", "Read the selection"),
    action("settings", "settings", "Read", "Read the settings"),
    action("replace", "replace", "Edit", "Replace text"),
    action("insert", "insert", "Edit", "Insert text"),
    action("setText", "set-text", "Edit", "Replace the whole text"),
    action("open", "open", "Navigate", "Open files"),
    action("focus", "focus", "Navigate", "Show a tab"),
    action("scroll", "scroll", "Navigate", "Scroll"),
    action("select", "select", "Navigate", "Move the cursor or select"),
    action("arrange", "open --right", "Navigate", "Arrange panes"),
    action("save", "save", "Files", "Save a tab"),
    action("close", "close", "Files", "Close a tab"),
    action("rename", "rename", "Files", "Rename a file"),
    action("new", "new", "Files", "Make a new sheet"),
    action("set", "set", "App", "Change settings"),
    action("keymap", "set keymap", "App", "Change keyboard shortcuts"),
    action("theme", "theme", "App", "Change the theme"),
    action("width", "width", "App", "Change the text column width"),
    action("zoom", "zoom", "App", "Change the zoom"),
    action("mode", "mode", "App", "Change the view mode of a tab"),
    action("window", "window", "App", "Show, minimize, or maximize the window"),
];

/// The switches that are off by default, such as the agent permission to change hotkeys.
/// A missing key means the default.
pub const DEFAULT_OFF: [&str; 1] = ["keymap"];

/// The default of a switch: on, except the keys in DEFAULT_OFF.
pub fn default_on(key: &str) -> bool {
    !DEFAULT_OFF.contains(&key)
}

pub fn is_key(key: &str) -> bool {
    ALL.iter().any(|a| a.key == key)
}

pub fn get(key: &str) -> Option<&'static AgentAction> {
    ALL.iter().find(|a| a.key == key)
}

/// The actions that a control channel call needs. Every method and operation is
/// named here, so a new one does not build until it has its switches. Empty for
/// calls without a switch: ping, resolveTab, the test hooks (the app gates them),
/// the flush before a save, and an editor call without an op (the app answers
/// that). updateSettings needs one action for each kind of key: zoom, theme (mode,
/// name), width (contentWidth), keymap (keyboard shortcuts), and set (all other keys).
pub fn actions_for(call: Call, p: &Map<String, Value>) -> Vec<&'static str> {
    match call.method {
        Method::Ping | Method::ResolveTab | Method::Debug => vec![],
        Method::ListTabs => vec!["tabs"],
        Method::GetSettings => vec!["settings"],
        Method::Open if p.contains_key("place") => vec!["arrange", "open"],
        Method::Open => vec!["open"],
        Method::FocusTab => vec!["focus"],
        Method::Save => vec!["save"],
        Method::CloseTab => vec!["close"],
        Method::Rename => vec!["rename"],
        Method::New => vec!["new"],
        Method::SetTheme => vec!["theme"],
        Method::SetContentWidth => vec!["width"],
        Method::SetViewMode => vec!["mode"],
        Method::Window => vec!["window"],
        Method::Editor => call.op.and_then(editor_action).into_iter().collect(),
        Method::UpdateSettings => {
            let mut actions: Vec<&'static str> = Vec::new();
            for key in p.keys() {
                let action = match key.as_str() {
                    "zoom" => "zoom",
                    "mode" | "name" => "theme",
                    "contentWidth" => "width",
                    "keymap" => "keymap",
                    _ => "set",
                };
                if !actions.contains(&action) {
                    actions.push(action);
                }
            }
            if actions.is_empty() { vec!["set"] } else { actions }
        }
    }
}

/// The action of an editor operation, or None for the flush before a save.
fn editor_action(op: EditorOp) -> Option<&'static str> {
    match op {
        EditorOp::Read => Some("read"),
        EditorOp::Outline => Some("outline"),
        EditorOp::GetSelection => Some("selection"),
        EditorOp::Replace => Some("replace"),
        EditorOp::Insert => Some("insert"),
        EditorOp::SetText => Some("setText"),
        EditorOp::ScrollTo => Some("scroll"),
        EditorOp::SetSelection => Some("select"),
        EditorOp::Flush => None,
    }
}

/// The control method `debug` (test hooks: `eval`, `postFromEditor` and more) exists only in a
/// debug build that runs a named instance. Through `eval` a caller can do anything the
/// page can, also change these switches, so it must never reach the user's own instance. Every
/// test runs a named instance, and an instance that an agent starts has its own settings.
pub fn debug_hooks_allowed(debug_build: bool, instance: Option<&str>) -> bool {
    debug_build && instance.is_some_and(|i| !i.is_empty())
}

/// The error text for a call that a switch turns off. zblock prints it after "zblock: ".
pub fn message(key: &str) -> String {
    if key == "keymap" {
        return KEYMAP_MESSAGE.to_owned();
    }
    let command = get(key).map_or(key, |a| a.command);
    format!("'{command}' is turned off in Zettelblock Settings, Agent permissions. Ask the user to turn it on.")
}

/// The refusal for keyboard shortcuts while their switch is off (the default).
pub const KEYMAP_MESSAGE: &str = "Only the user can change keyboard shortcuts while the Agent permission for them is off. Ask the user to change them in Zettelblock Settings, Shortcuts, or to turn on the permission in Settings, Agent permissions.";

/// The error text when an agent or the page tries to change the switches through
/// updateSettings. The agent can pass it on to the user as it is.
pub const ONLY_IN_SETTINGS: &str = "Only the user can change what agents may do. Ask the user to open Zettelblock Settings, Agent permissions.";

/// The refusal for updateMode from an agent (19.4, 18.8): only the user decides about network contact.
pub const UPDATE_MODE_MESSAGE: &str = "Only the user can change how Zettelblock updates. Ask the user to open Zettelblock Settings, Updates.";

/// The refusal for flashSeconds 0 from an agent (3.5). Only 'Off' is blocked:
/// an agent can set 1 to 5 seconds. The highlight shows the user what
/// an agent changed, so only the user turns it off.
pub const FLASH_OFF_MESSAGE: &str = "Only the user can turn off the highlight of agent changes. Ask the user to open Zettelblock Settings, Appearance, Advanced.";

/// The refusal for an agent call that touches what only the user changes (the
/// switches, the update setting, and turning off the agent highlight), or None.
/// The control channel checks it after the switches.
pub fn agent_refusal(call: Call, p: &Map<String, Value>) -> Option<&'static str> {
    if call.method != Method::UpdateSettings {
        return None;
    }
    if p.contains_key(SETTINGS_KEY) {
        return Some(ONLY_IN_SETTINGS);
    }
    // The table of the settings says what only the user changes: first a setting that only
    // the page sets, then the value 0 of a setting that only the user turns off.
    let table = &crate::settings_patch::SETTINGS;
    let always = table.iter().find_map(|s| match s.user_only {
        UserOnly::Always(refusal) => p.contains_key(s.key).then_some(refusal),
        UserOnly::No | UserOnly::Zero(_) => None,
    });
    always.or_else(|| {
        table.iter().find_map(|s| match s.user_only {
            UserOnly::Zero(refusal) => (p.get(s.key).and_then(Value::as_f64) == Some(0.0)).then_some(refusal),
            UserOnly::No | UserOnly::Always(_) => None,
        })
    })
}

/// The switches with all keys, in the order of the table: a missing key, or a
/// value that is not a boolean, takes its default. Unknown keys go.
pub fn normalize(stored: Option<&Map<String, Value>>) -> Map<String, Value> {
    ALL.iter()
        .map(|a| {
            let on = stored.and_then(|s| s.get(a.key)).and_then(Value::as_bool).unwrap_or_else(|| default_on(a.key));
            (a.key.to_owned(), Value::Bool(on))
        })
        .collect()
}

/// True when the switch of the action is on in the (normalized or stored) map.
/// A missing switch takes its default.
pub fn allowed(switches: Option<&Map<String, Value>>, key: &str) -> bool {
    switches.and_then(|s| s.get(key)).and_then(Value::as_bool).unwrap_or_else(|| default_on(key))
}

/// Applies some switches from the Settings page, for example {"replace": false}.
/// Checks every key and value first, so a bad one changes nothing.
pub fn apply(current: &Map<String, Value>, changes: &Map<String, Value>) -> Result<Map<String, Value>, String> {
    let mut next = normalize(Some(current));
    for (key, value) in changes {
        if !is_key(key) {
            let keys: Vec<&str> = ALL.iter().map(|a| a.key).collect();
            return Err(format!("Unknown agent action \"{key}\". Use {}.", keys.join(", ")));
        }
        let Some(on) = value.as_bool() else { return Err(format!("The switch of {key} must be true or false.")) };
        next.insert(key.clone(), Value::Bool(on));
    }
    Ok(next)
}

/// The zblock commands that are off, for `zblock settings`.
pub fn off_commands(switches: &Map<String, Value>) -> Vec<&'static str> {
    ALL.iter().filter(|a| switches.get(a.key).and_then(Value::as_bool) == Some(false)).map(|a| a.command).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap()
    }

    /// The actions of a request by its wire names.
    fn acts(method: &str, p: &Map<String, Value>) -> Vec<&'static str> {
        actions_for(Call::parse(method, p).unwrap(), p)
    }

    fn refusal(method: &str, p: &Map<String, Value>) -> Option<&'static str> {
        agent_refusal(Call::parse(method, p).unwrap(), p)
    }

    #[test]
    fn debug_hooks_need_a_debug_build_and_a_named_instance() {
        assert!(!debug_hooks_allowed(true, None), "never the user's own instance");
        assert!(!debug_hooks_allowed(true, Some("")));
        assert!(!debug_hooks_allowed(false, Some("tests")), "never a release build");
        assert!(debug_hooks_allowed(true, Some("tests")));
    }

    #[test]
    fn the_table() {
        assert_eq!(ALL.len(), 24);
        assert!(ALL.iter().all(|a| GROUPS.contains(&a.group)));
        let mut keys: Vec<&str> = ALL.iter().map(|a| a.key).collect();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), 24, "the keys are unique");
        // Every action starts with a zblock command (crate cli). The key setText is the
        // command set-text, and keymap is "set keymap" (set keymap.<action> <chord>).
        assert!(ALL.iter().all(|a| crate::cli::is_command(a.command.split(' ').next().unwrap())));
        assert_eq!(get("setText").unwrap().command, "set-text");
        assert!(DEFAULT_OFF.iter().all(|k| is_key(k)), "every default-off switch is in the table");
        assert!(!default_on("keymap") && default_on("set"));
    }

    #[test]
    fn the_mapping() {
        let none = Map::new();
        assert_eq!(acts("listTabs", &none), ["tabs"]);
        assert_eq!(acts("getSettings", &none), ["settings"]);
        assert_eq!(acts("open", &obj(json!({"paths": []}))), ["open"]);
        assert_eq!(acts("open", &obj(json!({"paths": [], "place": {"side": "right"}}))), ["arrange", "open"], "arranging panes needs its own switch, named first");
        assert!(default_on("arrange"));
        assert_eq!(acts("focusTab", &none), ["focus"]);
        assert_eq!(acts("closeTab", &none), ["close"]);
        assert_eq!(acts("setContentWidth", &none), ["width"]);
        assert_eq!(acts("setViewMode", &none), ["mode"]);
        assert_eq!(acts("editor", &obj(json!({"op": "getSelection"}))), ["selection"]);
        assert_eq!(acts("editor", &obj(json!({"op": "scrollTo"}))), ["scroll"]);
        assert_eq!(acts("editor", &obj(json!({"op": "setSelection"}))), ["select"]);
        assert!(acts("editor", &obj(json!({"op": "flush"}))).is_empty(), "the flush before a save has no switch");
        assert!(acts("ping", &none).is_empty() && acts("resolveTab", &none).is_empty());
        assert_eq!(acts("updateSettings", &obj(json!({"zoom": 1.0, "mode": "dark", "name": "moos", "contentWidth": 700, "showLogo": true}))), ["zoom", "theme", "width", "set"]);
        assert_eq!(acts("updateSettings", &none), ["set"]);
        assert_eq!(acts("updateSettings", &obj(json!({"keymap": {}, "showLogo": true}))), ["keymap", "set"], "keyboard shortcuts need their own switch");
    }

    #[test]
    fn messages_and_switches() {
        assert_eq!(message("setText"), "'set-text' is turned off in Zettelblock Settings, Agent permissions. Ask the user to turn it on.");
        assert_eq!(message("keymap"), KEYMAP_MESSAGE, "the keymap refusal tells the user where to go");
        let stored = obj(json!({"replace": false, "fly": false, "read": "no"}));
        let n = normalize(Some(&stored));
        assert_eq!(n.len(), 24);
        assert_eq!(n["replace"], json!(false));
        assert_eq!(n["read"], json!(true), "a value that is not a boolean takes its default");
        assert_eq!(n["keymap"], json!(false), "a missing keymap switch is off");
        assert!(!n.contains_key("fly"));
        assert_eq!(normalize(Some(&obj(json!({"keymap": true}))))["keymap"], json!(true), "a stored keymap switch that is on stays on");
        let old = normalize(None);
        assert!(old.iter().all(|(k, v)| v.as_bool() == Some(k != "keymap")), "an old settings file gets every switch on, except keyboard shortcuts");
        assert!(!allowed(Some(&n), "replace") && allowed(Some(&n), "tabs") && allowed(None, "replace"));
        assert!(!allowed(None, "keymap") && !allowed(Some(&stored), "keymap"), "a missing keymap switch is off");
        assert_eq!(off_commands(&n), ["replace", "set keymap"]);
        let next = apply(&n, &obj(json!({"replace": true, "setText": false, "keymap": true}))).unwrap();
        assert_eq!(off_commands(&next), ["set-text"]);
        assert!(apply(&n, &obj(json!({"fly": false}))).unwrap_err().starts_with("Unknown agent action \"fly\""));
        assert_eq!(apply(&n, &obj(json!({"replace": 1}))).unwrap_err(), "The switch of replace must be true or false.");
    }

    #[test]
    fn what_only_the_user_changes() {
        assert_eq!(refusal("updateSettings", &obj(json!({"agentPermissions": {"replace": true}}))), Some(ONLY_IN_SETTINGS));
        assert_eq!(refusal("updateSettings", &obj(json!({"updateMode": "automatic"}))), Some(UPDATE_MODE_MESSAGE));
        assert_eq!(refusal("updateSettings", &obj(json!({"updateMode": "off", "agentPermissions": {}}))), Some(ONLY_IN_SETTINGS), "the switches come first");
        // An agent cannot turn off the highlight of its changes, but 1 to 5 seconds pass.
        assert_eq!(refusal("updateSettings", &obj(json!({"flashSeconds": 0}))), Some(FLASH_OFF_MESSAGE));
        assert_eq!(refusal("updateSettings", &obj(json!({"flashSeconds": 0.0, "zoom": 1.0}))), Some(FLASH_OFF_MESSAGE));
        assert_eq!(refusal("updateSettings", &obj(json!({"flashSeconds": 5}))), None);
        assert_eq!(refusal("updateSettings", &obj(json!({"flashSeconds": 0, "updateMode": "off"}))), Some(UPDATE_MODE_MESSAGE), "the update mode comes before the highlight");
        assert_eq!(refusal("updateSettings", &obj(json!({"flashSeconds": "0"}))), None, "a bad type is the error of updateSettings");
        // With the keyboard permission on, an agent may change every shortcut, the keys of Undo agent change too.
        assert_eq!(refusal("updateSettings", &obj(json!({"keymap": {"undoAgentChange": "ctrl+u"}}))), None);
        assert_eq!(refusal("updateSettings", &obj(json!({"keymap": {"save": "ctrl+s"}, "zoom": 1.0}))), None);
        assert_eq!(refusal("getSettings", &obj(json!({"agentPermissions": {}}))), None);
    }
}
