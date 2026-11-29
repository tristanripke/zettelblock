//! The methods of the control channel and the operations of the editor, by name
//! (ARCHITECTURE.md sections 6.3 and 7). The names are the wire format: zblock, the MCP
//! server, the page and the app use these and no copies of their own.

use serde_json::{Map, Value};

use crate::error::{ErrorKind, ShellError};

/// A request of the control channel by its names: the method, and for `editor` the operation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Call {
    pub method: Method,
    /// The operation of an `editor` request. None for every other method, and for an
    /// `editor` request without a text `op`, which the app answers itself.
    pub op: Option<EditorOp>,
}

impl Call {
    /// A call of a method that takes no operation.
    pub const fn of(method: Method) -> Call {
        Call { method, op: None }
    }

    /// Reads the method and, for `editor`, the operation of a request. A name that is no
    /// method or no operation is an error, with the text that the app and the page send for it.
    /// A name that is no method has the kind `UnknownMethod`, so a client can tell an older app.
    pub fn parse(method: &str, params: &Map<String, Value>) -> Result<Call, ShellError> {
        let method = Method::parse(method).ok_or_else(|| ShellError::new(ErrorKind::UnknownMethod, Method::unknown_message(method)))?;
        let op = match (method, params.get("op").and_then(Value::as_str)) {
            (Method::Editor, Some(name)) => Some(EditorOp::parse(name).ok_or_else(|| ShellError::other(EditorOp::unknown_message(name)))?),
            _ => None,
        };
        Ok(Call { method, op })
    }
}

/// A method of the control channel.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Method {
    Ping,
    Open,
    New,
    ResolveTab,
    ListTabs,
    FocusTab,
    CloseTab,
    Save,
    Editor,
    SetTheme,
    Window,
    SetContentWidth,
    GetSettings,
    UpdateSettings,
    Rename,
    SetViewMode,
    /// The test hooks: only a debug build that runs a named instance answers it
    /// (permissions::debug_hooks_allowed).
    Debug,
}

impl Method {
    pub const ALL: [Method; 17] = [
        Method::Ping,
        Method::Open,
        Method::New,
        Method::ResolveTab,
        Method::ListTabs,
        Method::FocusTab,
        Method::CloseTab,
        Method::Save,
        Method::Editor,
        Method::SetTheme,
        Method::Window,
        Method::SetContentWidth,
        Method::GetSettings,
        Method::UpdateSettings,
        Method::Rename,
        Method::SetViewMode,
        Method::Debug,
    ];

    /// The name on the wire.
    pub const fn name(self) -> &'static str {
        match self {
            Method::Ping => "ping",
            Method::Open => "open",
            Method::New => "new",
            Method::ResolveTab => "resolveTab",
            Method::ListTabs => "listTabs",
            Method::FocusTab => "focusTab",
            Method::CloseTab => "closeTab",
            Method::Save => "save",
            Method::Editor => "editor",
            Method::SetTheme => "setTheme",
            Method::Window => "window",
            Method::SetContentWidth => "setContentWidth",
            Method::GetSettings => "getSettings",
            Method::UpdateSettings => "updateSettings",
            Method::Rename => "rename",
            Method::SetViewMode => "setViewMode",
            Method::Debug => "debug",
        }
    }

    pub fn parse(name: &str) -> Option<Method> {
        Method::ALL.into_iter().find(|m| m.name() == name)
    }

    /// The error for a name that is no method.
    pub fn unknown_message(name: &str) -> String {
        format!("Unknown method \"{name}\".")
    }
}

/// An operation of the editor (the control method `editor`, the field `op`). The page runs it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum EditorOp {
    Read,
    Outline,
    GetSelection,
    Replace,
    Insert,
    SetText,
    ScrollTo,
    SetSelection,
    /// The page sends its pending changes, so the Shell can save the newest text.
    Flush,
}

impl EditorOp {
    pub const ALL: [EditorOp; 9] = [
        EditorOp::Read,
        EditorOp::Outline,
        EditorOp::GetSelection,
        EditorOp::Replace,
        EditorOp::Insert,
        EditorOp::SetText,
        EditorOp::ScrollTo,
        EditorOp::SetSelection,
        EditorOp::Flush,
    ];

    /// The name on the wire.
    pub const fn name(self) -> &'static str {
        match self {
            EditorOp::Read => "read",
            EditorOp::Outline => "outline",
            EditorOp::GetSelection => "getSelection",
            EditorOp::Replace => "replace",
            EditorOp::Insert => "insert",
            EditorOp::SetText => "setText",
            EditorOp::ScrollTo => "scrollTo",
            EditorOp::SetSelection => "setSelection",
            EditorOp::Flush => "flush",
        }
    }

    pub fn parse(name: &str) -> Option<EditorOp> {
        EditorOp::ALL.into_iter().find(|o| o.name() == name)
    }

    /// The error for a name that is no operation, the same text as the page's.
    pub fn unknown_message(name: &str) -> String {
        format!("Unknown op \"{name}\".")
    }
}

/// An action of the control method `window`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowAction {
    Show,
    Activate,
    Minimize,
    Maximize,
    Restore,
}

impl WindowAction {
    pub const ALL: [WindowAction; 5] = [WindowAction::Show, WindowAction::Activate, WindowAction::Minimize, WindowAction::Maximize, WindowAction::Restore];

    pub const fn name(self) -> &'static str {
        match self {
            WindowAction::Show => "show",
            WindowAction::Activate => "activate",
            WindowAction::Minimize => "minimize",
            WindowAction::Maximize => "maximize",
            WindowAction::Restore => "restore",
        }
    }

    pub fn parse(name: &str) -> Option<WindowAction> {
        WindowAction::ALL.into_iter().find(|a| a.name() == name)
    }

    /// The actions for a text: "show, activate, minimize, maximize, or restore".
    pub fn list() -> String {
        let names: Vec<&str> = WindowAction::ALL.iter().map(|a| a.name()).collect();
        format!("{}, or {}", names[..names.len() - 1].join(", "), names[names.len() - 1])
    }
}

/// A place in the text of a document: a line and a column, both from 1.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextPlace {
    line: i64,
    column: i64,
}

impl TextPlace {
    /// None when the line or the column is less than 1.
    pub fn new(line: i64, column: i64) -> Option<TextPlace> {
        (line >= 1 && column >= 1).then_some(TextPlace { line, column })
    }

    pub fn to_json(self) -> Value {
        serde_json::json!({ "line": self.line, "column": self.column })
    }
}

/// Where an insert goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InsertAt {
    Start,
    End,
    Cursor,
    Place(TextPlace),
}

impl InsertAt {
    /// The word of an insert place: start, end, or cursor.
    pub fn word(name: &str) -> Option<InsertAt> {
        match name {
            "start" => Some(InsertAt::Start),
            "end" => Some(InsertAt::End),
            "cursor" => Some(InsertAt::Cursor),
            _ => None,
        }
    }

    pub fn to_json(self) -> Value {
        match self {
            InsertAt::Start => Value::from("start"),
            InsertAt::End => Value::from("end"),
            InsertAt::Cursor => Value::from("cursor"),
            InsertAt::Place(place) => place.to_json(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn the_values_of_the_requests() {
        assert_eq!(WindowAction::list(), "show, activate, minimize, maximize, or restore");
        for a in WindowAction::ALL {
            assert_eq!(WindowAction::parse(a.name()), Some(a));
        }
        assert_eq!(WindowAction::parse("close"), None);
        assert_eq!(TextPlace::new(3, 1).map(TextPlace::to_json), Some(serde_json::json!({ "line": 3, "column": 1 })));
        assert_eq!(TextPlace::new(0, 1), None);
        assert_eq!(TextPlace::new(1, 0), None);
        assert_eq!(InsertAt::word("cursor").map(InsertAt::to_json), Some(Value::from("cursor")));
        assert_eq!(InsertAt::word("middle"), None);
    }
    use std::path::Path;

    #[test]
    fn names_are_unique_and_parse_back() {
        let methods: HashSet<_> = Method::ALL.iter().map(|m| m.name()).collect();
        assert_eq!(methods.len(), Method::ALL.len());
        for m in Method::ALL {
            assert_eq!(Method::parse(m.name()), Some(m));
        }
        let ops: HashSet<_> = EditorOp::ALL.iter().map(|o| o.name()).collect();
        assert_eq!(ops.len(), EditorOp::ALL.len());
        for o in EditorOp::ALL {
            assert_eq!(EditorOp::parse(o.name()), Some(o));
        }
        assert_eq!(Method::parse("noSuchMethod"), None);
        assert_eq!(EditorOp::parse("noSuchOp"), None);
    }

    /// The methods are those of the permission contract of the control channel.
    #[test]
    fn the_methods_are_those_of_the_contract() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/permission_contract.json");
        let golden: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let named: HashSet<String> = golden["cases"].as_array().unwrap().iter().map(|c| c["request"]["method"].as_str().unwrap().to_owned()).filter(|m| m != "noSuchMethod").collect();
        let ours: HashSet<String> = Method::ALL.iter().map(|m| m.name().to_owned()).collect();
        assert_eq!(ours, named);
    }

    /// The operations are the cases of the page's agent.ts, which runs them.
    #[test]
    fn the_ops_are_those_of_the_page() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../web/src/agent.ts");
        let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let page: HashSet<String> = text.lines().filter_map(|l| l.trim().strip_prefix("case '")).filter_map(|rest| rest.split('\'').next()).map(str::to_owned).collect();
        let ours: HashSet<String> = EditorOp::ALL.iter().map(|o| o.name().to_owned()).collect();
        assert_eq!(ours, page);
    }

    /// The method names of the C# test client (tests/client/ControlPipe.cs, the class
    /// Methods) are these, all but the test hooks, which its tests call by name.
    #[test]
    fn the_methods_are_those_of_the_test_client() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tests/client/ControlPipe.cs");
        let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let block: Vec<&str> = text.lines().skip_while(|l| l.trim() != "public static class Methods").take_while(|l| *l != "}").collect();
        assert!(!block.is_empty(), "{} has no class Methods", path.display());
        let client: HashSet<String> = block
            .iter()
            .filter_map(|l| l.trim().strip_prefix("public const string "))
            .filter_map(|rest| rest.split('"').nth(1))
            .map(str::to_owned)
            .collect();
        let ours: HashSet<String> = Method::ALL.iter().filter(|m| **m != Method::Debug).map(|m| m.name().to_owned()).collect();
        assert_eq!(client, ours);
    }

    #[test]
    fn a_call_reads_the_method_and_the_op() {
        let p = |v: serde_json::Value| v.as_object().cloned().unwrap();
        assert_eq!(Call::parse("listTabs", &p(serde_json::json!({}))), Ok(Call::of(Method::ListTabs)));
        assert_eq!(Call::parse("editor", &p(serde_json::json!({ "op": "replace" }))), Ok(Call { method: Method::Editor, op: Some(EditorOp::Replace) }));
        assert_eq!(Call::parse("noSuchMethod", &p(serde_json::json!({}))), Err(ShellError::new(ErrorKind::UnknownMethod, "Unknown method \"noSuchMethod\".")));
        assert_eq!(Call::parse("editor", &p(serde_json::json!({ "op": "noSuchOp" }))), Err(ShellError::other("Unknown op \"noSuchOp\".")), "an unknown op is an error of no kind");
        // Without a text op the app answers, as for any missing parameter.
        assert_eq!(Call::parse("editor", &p(serde_json::json!({}))), Ok(Call::of(Method::Editor)));
        assert_eq!(Call::parse("editor", &p(serde_json::json!({ "op": 5 }))), Ok(Call::of(Method::Editor)));
        // Only editor has operations: another method ignores an op field.
        assert_eq!(Call::parse("save", &p(serde_json::json!({ "op": "noSuchOp" }))), Ok(Call::of(Method::Save)));
    }

    /// The texts of an unknown name are those that the app and the page send today.
    #[test]
    fn unknown_names_keep_their_texts() {
        assert_eq!(Method::unknown_message("noSuchMethod"), "Unknown method \"noSuchMethod\".");
        assert_eq!(EditorOp::unknown_message("noSuchOp"), "Unknown op \"noSuchOp\".");
    }

    /// Every error message of the wire goldens ends with a full stop, so an agent reads a whole
    /// sentence. A text that ends on a list of characters is the exception: a dot after the
    /// list would read as one more character.
    #[test]
    fn every_error_in_the_goldens_ends_with_a_full_stop() {
        const ENDS_ON_A_LIST: [&str; 1] = ["File names cannot contain \\\u{a0}/\u{a0}:\u{a0}*\u{a0}?\u{a0}\"\u{a0}<\u{a0}>\u{a0}|"];
        fn messages(v: &serde_json::Value, out: &mut Vec<String>) {
            match v {
                serde_json::Value::Object(m) => {
                    if let Some(serde_json::Value::String(s)) = m.get("message") {
                        out.push(s.clone());
                    }
                    m.values().for_each(|x| messages(x, out));
                }
                serde_json::Value::Array(a) => a.iter().for_each(|x| messages(x, out)),
                _ => {}
            }
        }
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut all = Vec::new();
        for file in ["tests/golden/permission_contract.json", "../../tests/golden/control_replies.json", "../../tests/golden/page_calls.json"] {
            let text = std::fs::read_to_string(root.join(file)).unwrap_or_else(|e| panic!("{file}: {e}"));
            messages(&serde_json::from_str(&text).unwrap(), &mut all);
        }
        assert!(all.len() > 20, "the goldens hold error messages");
        let without: Vec<&String> = all.iter().filter(|m| !m.ends_with('.') && !ENDS_ON_A_LIST.contains(&m.as_str())).collect();
        assert!(without.is_empty(), "error messages without a full stop: {without:?}");
    }
}
