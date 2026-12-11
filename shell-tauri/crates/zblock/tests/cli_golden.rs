//! Golden test of zblock and its MCP server: for each command and each tool, the control
//! requests that zblock sends, and the output, the errors and the exit code that it gives.
//! A fake control server in this process answers with fixed replies, so no app runs.
//! `ZETTELBLOCK_UPDATE_GOLDEN=1` writes `tests/golden/cli.json` and `tests/golden/mcp.json`.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

use serde_json::{Map, Value, json};
use zettelblock_core::control::{ControlServer, Handler};
use zettelblock_core::error::{ErrorKind, ShellError};
use zettelblock_core::protocol::Method;
use zettelblock_core::testing::{assert_golden, golden_json};

/// The app, as far as zblock sees it: two tabs, fixed replies, and a log of the requests.
struct FakeApp {
    requests: Mutex<Vec<Value>>,
    settings: Value,
    /// While set, every call but ping and resolveTab fails with this error of the app: a case
    /// name of `ERRORS` and its message. The case permissionDenied turns every action off.
    fail: Mutex<Option<(&'static str, &'static str)>>,
}

/// One error of each kind, with the app's wording, for the golden of how zblock shows them.
const ERRORS: [(&str, &str); 11] = [
    ("permissionDenied", ""),
    ("unknownMethod", "Unknown method \"save\"."),
    ("noSuchTab", "No tab with id \"t1\"."),
    ("fileNotFound", "File not found: C:\\n\\a.md. Set create to true to make it."),
    ("fileTooLarge", "a.md is 60\u{a0}MB. Zettelblock opens files up to 50\u{a0}MB."),
    ("fileNotText", "a.md is not a text file that Zettelblock can read, so it stays unchanged."),
    ("changedOnDisk", zettelblock_core::disk_sync::SAVE_CHANGED_ON_DISK),
    ("unsavedText", "a.md has unsaved text and no file, so it stays open. Save it to a path first, or ask the user to close it."),
    ("editorTimeout", "The editor did not load within 15 s."),
    ("tabRequired", "Name the tab whose whole text to replace, by its tab id or file path (the focused tab is t1, a.md)."),
    ("other", "Access is denied."),
];

fn tab(id: &str, path: &str, active: bool, mode: &str) -> Value {
    let title = Path::new(path).file_name().map_or(path.to_owned(), |n| n.to_string_lossy().into_owned());
    json!({ "tabId": id, "path": path, "title": title, "dirty": false, "active": active, "deletedOnDisk": false, "mode": mode, "tooLarge": false })
}

impl FakeApp {
    fn path_of(&self, id: &str) -> &'static str {
        if id == "t2" { "<cwd>/b.txt" } else { "<cwd>/a.md" }
    }
}

impl Handler for FakeApp {
    fn handle(&self, method: Method, p: Map<String, Value>) -> Result<Value, ShellError> {
        let method = method.name();
        self.requests.lock().unwrap().push(json!({ "method": method, "params": p }));
        if let Some((case, message)) = *self.fail.lock().unwrap()
            && method != "ping"
            && method != "resolveTab"
        {
            return Err(ShellError::new(ErrorKind::from_code(case), message));
        }
        let s = |k: &str| p.get(k).and_then(Value::as_str).map(str::to_owned);
        match method {
            "ping" => Ok(json!({ "version": "1.0.0", "pid": 1, "contentWidth": null, "shell": "tauri" })),
            "resolveTab" => {
                // The app knows two tabs: a.md (t1, focused) and b.txt (t2).
                let id = match (s("tabId"), s("path")) {
                    (Some(id), _) if id == "t1" || id == "t2" => Some(id),
                    (Some(_), _) => None,
                    (None, Some(path)) if path.ends_with("a.md") => Some("t1".to_owned()),
                    (None, Some(path)) if path.ends_with("b.txt") => Some("t2".to_owned()),
                    (None, Some(_)) => None,
                    (None, None) => Some("t1".to_owned()),
                };
                Ok(match id {
                    Some(id) => json!({ "tabId": id, "path": self.path_of(&id), "title": Path::new(self.path_of(&id)).file_name().unwrap().to_string_lossy() }),
                    None => json!({ "tabId": null, "path": null, "title": null }),
                })
            }
            "listTabs" => Ok(json!({
                "tabs": [
                    { "tabId": "t1", "path": "<cwd>/a.md", "title": "a.md", "dirty": false, "active": true, "deletedOnDisk": false, "mode": "markdown", "tooLarge": false, "pane": "left", "showing": true },
                    { "tabId": "t2", "path": "<cwd>/b.txt", "title": "b.txt", "dirty": true, "active": false, "deletedOnDisk": false, "mode": "plain", "tooLarge": false, "pane": "right", "showing": true },
                ],
                "activeTabId": "t1",
                "panes": [
                    { "position": "left", "active": true, "showingTabId": "t1", "tabIds": ["t1"] },
                    { "position": "right", "active": false, "showingTabId": "t2", "tabIds": ["t2"] },
                ],
                "collapsed": false,
            })),
            "open" => {
                let paths = p.get("paths").and_then(Value::as_array).cloned().unwrap_or_default();
                // As the app: a file that does not exist opens only with create.
                let create = p.get("create").and_then(Value::as_bool).unwrap_or(false);
                if let Some(missing) = paths.iter().filter_map(Value::as_str).find(|path| !create && !Path::new(path).exists()) {
                    return Err(ShellError::new(ErrorKind::FileNotFound, format!("File not found: {missing}. Set create to true to make it.")));
                }
                for path in paths.iter().filter_map(Value::as_str).filter(|path| !Path::new(path).exists()) {
                    std::fs::write(path, "").map_err(|e| ShellError::from(&e))?;
                }
                let tabs: Vec<Value> = paths.iter().enumerate().map(|(i, path)| tab(&format!("t{}", i + 3), path.as_str().unwrap_or_default(), i + 1 == paths.len(), p.get("mode").and_then(Value::as_str).unwrap_or("markdown"))).collect();
                Ok(json!({ "tabs": tabs }))
            }
            "new" => Ok(json!({ "tab": tab("t9", &s("path").unwrap_or_else(|| "<cwd>/Untitled 1.md".to_owned()), true, "markdown") })),
            "rename" => Ok(json!({ "tab": tab("t1", &format!("<cwd>/{}", s("name").unwrap_or_default()), true, "markdown") })),
            "setViewMode" => {
                let id = s("tabId").unwrap_or_default();
                Ok(json!({ "tab": tab(&id, self.path_of(&id), id == "t1", &s("mode").unwrap_or_default()) }))
            }
            "focusTab" | "closeTab" | "window" => Ok(json!({ "ok": true })),
            "save" => Ok(json!({ "ok": true, "path": "<cwd>/a.md" })),
            "setTheme" => Ok(json!({ "mode": s("mode").unwrap_or_else(|| "system".into()), "name": s("name").unwrap_or_else(|| "blatt".into()) })),
            "setContentWidth" => Ok(json!({ "width": p.get("width").cloned().unwrap_or(Value::Null) })),
            "getSettings" | "updateSettings" => Ok(self.settings.clone()),
            "editor" => match s("op").as_deref() {
                Some("read") => Ok(json!({ "text": "# Title\n\nSome text.\n" })),
                Some("outline") => Ok(json!({ "headings": [{ "level": 1, "text": "Title", "line": 1 }, { "level": 2, "text": "Second", "line": 5 }] })),
                Some("getSelection") => Ok(json!({ "anchor": { "line": 3, "column": 1 }, "head": { "line": 3, "column": 5 }, "text": "Some" })),
                Some("scrollTo") => Ok(json!({ "line": 5 })),
                Some("replace") => Ok(json!({ "replacements": 1 })),
                // As the app: a whole-text replace names its tab.
                Some("setText") if s("tabId").is_none() => Err(ShellError::tab_required(Some(("t1", "a.md")))),
                Some("flush") | Some("setSelection") | Some("insert") | Some("setText") => Ok(json!({ "ok": true })),
                other => Err(format!("Unknown editor op {other:?}.").into()),
            },
            other => Err(ShellError::new(ErrorKind::UnknownMethod, format!("Unknown method \"{other}\"."))),
        }
    }

    fn allowed(&self, _action: &str) -> bool {
        !matches!(*self.fail.lock().unwrap(), Some(("permissionDenied", _)))
    }
}

struct Harness {
    app: Arc<FakeApp>,
    instance: String,
    work: PathBuf,
    no_app: PathBuf,
}

impl Harness {
    fn new(name: &str) -> Self {
        let instance = format!("zblock-golden-{name}-{}", std::process::id());
        let live = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/golden/control_replies.json");
        let replies: Value = serde_json::from_str(&std::fs::read_to_string(live).expect("the live golden file")).unwrap();
        let settings = replies.as_array().unwrap().iter().find(|r| r["label"] == "get the settings").expect("a settings reply")["reply"]["result"].clone();
        let app = Arc::new(FakeApp { requests: Mutex::new(Vec::new()), settings, fail: Mutex::new(None) });
        let server = ControlServer::try_bind(Some(&instance)).unwrap().expect("the fake app gets the channel");
        server.start(app.clone());
        let work = std::env::temp_dir().join(format!("zb-cli-golden-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&work);
        std::fs::create_dir_all(&work).unwrap();
        // The files of the two open tabs exist, as in the app.
        std::fs::write(work.join("a.md"), "# Title\n\nSome text.\n").unwrap();
        std::fs::write(work.join("b.txt"), "plain\n").unwrap();
        std::fs::write(work.join("old.txt"), "Some text.").unwrap();
        std::fs::write(work.join("new.txt"), "Other text.").unwrap();
        std::fs::write(work.join("settings.json"), "{\"zoom\": 1.2}").unwrap();
        let no_app = work.join("no-app");
        std::fs::create_dir_all(&no_app).unwrap();
        Harness { app, instance, work, no_app }
    }

    fn zblock(&self, args: &[&str], stdin: Option<&str>) -> std::process::Output {
        let mut child = Command::new(env!("CARGO_BIN_EXE_zblock"))
            .args(args)
            .current_dir(&self.work)
            .env("ZETTELBLOCK_INSTANCE", &self.instance)
            .env("ZETTELBLOCK_APP_DIR", &self.no_app)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("zblock starts");
        let mut input = child.stdin.take().unwrap();
        if let Some(text) = stdin {
            input.write_all(text.as_bytes()).unwrap();
        }
        drop(input);
        child.wait_with_output().unwrap()
    }

    fn take_requests(&self) -> Vec<Value> {
        std::mem::take(&mut *self.app.requests.lock().unwrap())
    }

    /// The text of a golden file, with the work folder and the version masked. A path can
    /// be escaped once (a JSON string) or twice (JSON text inside a JSON string, as in the
    /// MCP tool results), so both forms of the folder and of the separator after it go.
    fn masked(&self, value: &Value) -> String {
        let mut text = golden_json(value);
        let work = self.work.to_string_lossy().into_owned();
        for form in [work.replace('\\', "\\\\\\\\"), work.replace('\\', "\\\\"), work.replace('\\', "/"), work.clone()] {
            text = text.replace(&form, "<cwd>");
        }
        text = text.replace("<cwd>\\\\\\\\", "<cwd>/").replace("<cwd>\\\\", "<cwd>/");
        text.replace(env!("CARGO_PKG_VERSION"), "<version>")
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.work);
    }
}

#[test]
fn golden_command_line() {
    let h = Harness::new("cli");
    let commands: &[(&[&str], Option<&str>)] = &[
        (&["--version"], None),
        (&["help"], None),
        (&["tabs"], None),
        (&["tabs", "--json"], None),
        (&["panes"], None),
        (&["open", "a.md", "b.txt"], None),
        (&["open", "c.md", "--create", "--no-focus", "--mode", "plain"], None),
        (&["open", "c.md", "--right", "a.md"], None),
        (&["open", "c.md", "--right", "a.md", "--focus"], None),
        (&["open", "c.md", "--focus", "--no-focus"], None),
        (&["open", "c.md", "--front"], None),
        (&["open", "c.md", "--focus", "--front"], None),
        (&["open", "c.md", "--with", "t2"], None),
        (&["new", "n.md"], None),
        (&["mode", "plain"], None),
        (&["mode", "b.txt", "markdown"], None),
        (&["read"], None),
        (&["read", "b.txt", "--json"], None),
        (&["save"], None),
        (&["close", "b.txt"], None),
        (&["focus", "t2"], None),
        (&["rename", "a.md", "z.md"], None),
        (&["outline"], None),
        (&["selection"], None),
        (&["select", "3:1", "3:5"], None),
        (&["scroll", "--heading", "Second"], None),
        (&["scroll", "--line", "5"], None),
        (&["replace", "--old", "old.txt", "--new", "new.txt"], None),
        (&["replace", "--old", "-", "--new", "new.txt", "--all"], Some("Some text.")),
        (&["insert", "--at", "end", "--file", "new.txt"], None),
        (&["insert", "--at", "2:1"], Some("From stdin.\r\n")),
        (&["set-text", "--file", "new.txt"], None),
        (&["set-text", "t2", "--file", "new.txt"], None),
        (&["set-text", "a.md", "--file", "new.txt"], None),
        (&["set", "colors.links", "blue"], None),
        (&["set", "spellcheck", "off"], None),
        (&["set", "newSheet.folder", "notes"], None),
        (&["set", "--file", "settings.json"], None),
        (&["settings"], None),
        (&["theme", "dark", "moos"], None),
        (&["theme", "moos", "dark"], None),
        (&["width", "900"], None),
        (&["width", "full"], None),
        (&["zoom", "120"], None),
        (&["window", "maximize"], None),
        // Argument errors: zblock refuses them before any request.
        (&["open"], None),
        (&["mode"], None),
        (&["theme", "neon"], None),
        (&["width", "100"], None),
        (&["zoom", "500"], None),
        (&["window", "fly"], None),
        (&["select", "x"], None),
        (&["scroll"], None),
        (&["replace", "--old", "-", "--new", "-"], None),
        (&["insert", "--at", "middle"], None),
        (&["set", "colors.links"], None),
        (&["tabs", "--right", "a.md"], None),
        (&["no-such-command"], None),
        // A tab that the app does not know.
        (&["read", "missing.md"], None),
        (&["focus", "t7"], None),
    ];
    let runs: Vec<Value> = commands
        .iter()
        .map(|(args, stdin)| {
            let out = h.zblock(args, *stdin);
            json!({
                "args": args,
                "stdin": stdin,
                "exit": out.status.code(),
                "stdout": String::from_utf8_lossy(&out.stdout).replace("\r\n", "\n"),
                "stderr": String::from_utf8_lossy(&out.stderr).replace("\r\n", "\n"),
                "requests": h.take_requests(),
            })
        })
        .collect();
    assert_golden(env!("CARGO_MANIFEST_DIR"), "cli.json", &h.masked(&Value::Array(runs)));
}

/// The app's errors as zblock shows them: one error of each kind, through the command line
/// (plain and with --json) and through an MCP tool, each a save of the focused tab.
#[test]
fn golden_errors() {
    let h = Harness::new("errors");
    let mcp_input = [
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } } }),
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "save", "arguments": {} } }),
    ]
    .iter()
    .map(|m| m.to_string() + "\n")
    .collect::<String>();
    let mut cases = Vec::new();
    for (case, message) in ERRORS {
        *h.app.fail.lock().unwrap() = Some((case, message));
        let run = |args: &[&str]| {
            let out = h.zblock(args, None);
            json!({ "exit": out.status.code(), "stdout": String::from_utf8_lossy(&out.stdout).replace("\r\n", "\n"), "stderr": String::from_utf8_lossy(&out.stderr).replace("\r\n", "\n") })
        };
        let plain = run(&["save"]);
        let with_json = run(&["save", "--json"]);
        let out = h.zblock(&["mcp"], Some(&mcp_input));
        let tool = String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).find(|r| r["id"] == 2).map_or(Value::Null, |r| r["result"].clone());
        h.take_requests();
        cases.push(json!({ "case": case, "cli": plain, "cliJson": with_json, "mcpTool": tool }));
    }
    *h.app.fail.lock().unwrap() = None;
    assert_golden(env!("CARGO_MANIFEST_DIR"), "errors.json", &h.masked(&json!({ "cases": cases })));
}

#[test]
fn golden_mcp_server() {
    let h = Harness::new("mcp");
    let a = |name: &str, arguments: Value| json!({ "name": name, "arguments": arguments });
    let calls = [
        ("initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } })),
        ("tools/list", json!({})),
        ("tools/call", a("open_files", json!({ "paths": ["a.md", "c.md"], "create": true, "mode": "plain" }))),
        ("tools/call", a("open_files", json!({ "paths": ["c.md"], "place": { "side": "right", "path": "a.md" } }))),
        ("tools/call", a("open_files", json!({ "paths": ["c.md"], "place": { "side": "right", "path": "a.md" }, "focus": true }))),
        ("tools/call", a("open_files", json!({ "paths": ["c.md"], "front": true }))),
        ("tools/call", a("new_tab", json!({ "path": "n.md" }))),
        ("tools/call", a("list_tabs", json!({}))),
        ("tools/call", a("list_panes", json!({}))),
        ("tools/call", a("focus_tab", json!({ "tabId": "t2" }))),
        ("tools/call", a("read_document", json!({}))),
        ("tools/call", a("read_document", json!({ "path": "b.txt" }))),
        ("tools/call", a("get_outline", json!({}))),
        ("tools/call", a("get_selection", json!({}))),
        ("tools/call", a("set_selection", json!({ "anchor": { "line": 3, "column": 1 }, "head": { "line": 3, "column": 5 } }))),
        ("tools/call", a("scroll_to", json!({ "heading": "Second" }))),
        ("tools/call", a("replace_text", json!({ "oldText": "Some", "newText": "Other", "replaceAll": true }))),
        ("tools/call", a("insert_text", json!({ "text": "Added.\r\n", "at": "end" }))),
        ("tools/call", a("insert_text", json!({ "text": "x", "at": { "line": 2 } }))),
        ("tools/call", a("set_text", json!({ "text": "# New\n" }))),
        ("tools/call", a("set_text", json!({ "text": "# New\n", "tabId": "t2" }))),
        ("tools/call", a("set_text", json!({ "text": "# New\n", "path": "a.md" }))),
        ("tools/call", a("save", json!({ "tabId": "t1" }))),
        ("tools/call", a("rename_file", json!({ "tabId": "t1", "name": "z.md" }))),
        ("tools/call", a("set_view_mode", json!({ "mode": "plain" }))),
        ("tools/call", a("close_tab", json!({ "tabId": "t2" }))),
        ("tools/call", a("set_theme", json!({ "mode": "dark", "name": "moos" }))),
        ("tools/call", a("set_content_width", json!({ "width": 900 }))),
        ("tools/call", a("get_settings", json!({}))),
        ("tools/call", a("update_settings", json!({ "zoom": 1.2 }))),
        ("tools/call", a("window", json!({ "action": "maximize" }))),
        // Errors: bad arguments, an unknown tool, an unknown method.
        ("tools/call", a("open_files", json!({}))),
        ("tools/call", a("set_view_mode", json!({ "mode": "source" }))),
        ("tools/call", a("insert_text", json!({ "text": "x", "at": "middle" }))),
        ("tools/call", a("set_theme", json!({}))),
        ("tools/call", a("read_document", json!({ "path": "missing.md" }))),
        ("tools/call", a("get_outline", json!({ "path": "c.md" }))),
        ("tools/call", a("no_such_tool", json!({}))),
        ("no/such/method", json!({})),
    ];
    let mut input = String::new();
    for (i, (method, params)) in calls.iter().enumerate() {
        input.push_str(&json!({ "jsonrpc": "2.0", "id": i + 1, "method": method, "params": params }).to_string());
        input.push('\n');
        if *method == "initialize" {
            input.push_str("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n");
        }
    }
    let out = h.zblock(&["mcp"], Some(&input));
    let replies: Vec<Value> = String::from_utf8_lossy(&out.stdout).lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect();
    let golden = json!({ "exit": out.status.code(), "replies": replies, "requests": h.take_requests() });
    assert_golden(env!("CARGO_MANIFEST_DIR"), "mcp.json", &h.masked(&golden));
}
