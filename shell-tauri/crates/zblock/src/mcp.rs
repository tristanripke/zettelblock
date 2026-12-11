//! The MCP server of zblock on stdio: JSON-RPC 2.0, one message per line.
//! Only protocol
//! messages go to stdout, and logs go to stderr. Each tool maps to one or two
//! calls of the control channel.

use std::io::{BufRead, Write};
use std::sync::LazyLock;

use serde_json::{Map, Value, json};
use zettelblock_core::file_types;
use zettelblock_core::i18n::LANGUAGE_SETTINGS;
use zettelblock_core::keymap::ACTIONS;
use zettelblock_core::protocol::{InsertAt, TextPlace, WindowAction};
use zettelblock_core::settings::{self, MIN_CONTENT_WIDTH, UPDATE_MODES};
use zettelblock_core::settings_patch::{self, SettingKind, SettingSpec};

use crate::link::{AppLink, ScrollTarget};
use crate::{COLOR_KEYS, COLORS, THEME_MODES, THEMES};

const SUPPORTED_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS: &str = "Zettelblock is a markdown editor with live preview. \
It also shows plain text and logs (.txt, .log), data and config files (.json, .jsonc, .yaml, .yml, .toml, .ini, .xml), \
and CSV or TSV files (.csv, .tsv) as an editable table. \
Zettelblock is not a code editor: do not use it to show source code. \
Use open_files to show such a file to the user. Each tab has a view mode: markdown (live preview), \
plain (the text as it is), or table (only .csv and .tsv). Zettelblock picks the mode from the extension. \
Use set_view_mode to change it. \
A tab that open_files or new_tab makes waits in the background. Give its tabId or path to every later tool: \
a tool without either acts on the focused tab, which is the user's tab. \
You can also edit an open file on disk with your normal file tools, and the tab updates live. \
Use the other tools of this server for work that needs the cursor, the selection, unsaved text, scrolling, the theme, or the window. \
The user can turn each action off in Zettelblock Settings, Agent permissions. A tool whose action is off returns an error that says so: \
do not retry it and do not work around it (for example by writing the file on disk). Tell the user which action is off.";

type Args = Map<String, Value>;
type Handler = fn(&Args, &mut AppLink) -> Result<Value, String>;

struct Tool {
    name: &'static str,
    title: &'static str,
    description: &'static str,
    schema: Value,
    read_only: bool,
    handler: Handler,
}

/// Runs the server until stdin ends.
pub fn run(link: &mut AppLink) {
    let tools = tools();
    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Err(e) => Some(error_response(Value::Null, -32700, &format!("Parse error: {e}"))),
            Ok(Value::Object(m)) => handle_message(&m, link, &tools),
            Ok(Value::Array(batch)) => {
                let replies: Vec<Value> = batch
                    .iter()
                    .filter_map(|item| match item {
                        Value::Object(m) => handle_message(m, link, &tools),
                        _ => Some(error_response(Value::Null, -32600, "Invalid request.")),
                    })
                    .collect();
                (!replies.is_empty()).then_some(Value::Array(replies))
            }
            Ok(_) => Some(error_response(Value::Null, -32600, "Invalid request.")),
        };
        if let Some(reply) = reply {
            send(&reply);
        }
    }
}

/// One line on stdout. U+2028 and U+2029 are escaped, so a client that splits
/// lines on them stays safe.
fn send(message: &Value) {
    let text = message.to_string().replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029");
    let mut out = std::io::stdout().lock();
    let _ = out.write_all(text.as_bytes());
    let _ = out.write_all(b"\n");
    let _ = out.flush();
}

fn log(text: &str) {
    eprintln!("zblock mcp: {}", text.replace(['\r', '\n'], " "));
}

/// The reply, or None for a notification or a reply from the client.
fn handle_message(m: &Map<String, Value>, link: &mut AppLink, tools: &[Tool]) -> Option<Value> {
    let method = m.get("method")?.as_str()?;
    let id = m.get("id")?.clone();
    if id.is_null() {
        return None;
    }
    let params = m.get("params").and_then(Value::as_object);
    Some(match method {
        "initialize" => response(id, initialize(params)),
        "ping" => response(id, json!({})),
        "tools/list" => response(id, list_tools(tools)),
        "tools/call" => call_tool(id, params, link, tools),
        other => error_response(id, -32601, &format!("Method not found: {other}")),
    })
}

fn initialize(params: Option<&Map<String, Value>>) -> Value {
    let requested = params.and_then(|p| p.get("protocolVersion")).and_then(Value::as_str);
    let version = requested.filter(|r| SUPPORTED_VERSIONS.contains(r)).unwrap_or(SUPPORTED_VERSIONS[0]);
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": { "name": "zettelblock", "title": "Zettelblock", "version": crate::version() },
        "instructions": INSTRUCTIONS,
    })
}

fn list_tools(tools: &[Tool]) -> Value {
    let list: Vec<Value> = tools
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "title": t.title,
                "description": t.description,
                "inputSchema": t.schema,
                "annotations": { "title": t.title, "readOnlyHint": t.read_only, "openWorldHint": false },
            })
        })
        .collect();
    json!({ "tools": list })
}

fn call_tool(id: Value, params: Option<&Map<String, Value>>, link: &mut AppLink, tools: &[Tool]) -> Value {
    let Some(name) = params.and_then(|p| p.get("name")).and_then(Value::as_str) else {
        return error_response(id, -32602, "Invalid params: name is required.");
    };
    let Some(tool) = tools.iter().find(|t| t.name == name) else {
        return error_response(id, -32602, &format!("Unknown tool: {name}"));
    };
    let empty = Map::new();
    let args = params.and_then(|p| p.get("arguments")).and_then(Value::as_object).unwrap_or(&empty);
    crate::link::clear_code();
    let outcome = (tool.handler)(args, link);
    // A call with no tab named says which tab it used: the focused tab can change while an agent works.
    let focused = link.take_focused_used();
    match outcome {
        Ok(mut result) => {
            if let (Some(focused), Some(map)) = (focused, result.as_object_mut()) {
                map.insert("focusedTab".to_owned(), focused);
            }
            response(id, tool_result(&serde_json::to_string_pretty(&result).unwrap_or_default(), false))
        }
        Err(message) => {
            log(&format!("{name}: {message}"));
            let mut result = tool_result(&message, true);
            // An error with a public code (error.rs) carries it in structuredContent too, so an
            // agent can act on the code. The text stays the same.
            if let Some(code) = crate::link::last_code() {
                result["structuredContent"] = json!({ "error": { "code": code, "message": message } });
            }
            response(id, result)
        }
    }
}

fn tool_result(text: &str, is_error: bool) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": is_error })
}

fn response(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn error_response(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

// ---- Schemas ----

fn tab_props() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("tabId".into(), json!({ "type": "string", "description": "Id of the tab, from the result of open_files or new_tab, or from list_tabs. Default: the focused tab, the one that shows in the active pane, where the user is working. A tab that open_files or new_tab made waits in the background, so it is not the focused tab: name it." }));
    m.insert("path".into(), json!({ "type": "string", "description": "Absolute path of the file, instead of tabId. Zettelblock opens the file if no tab shows it." }));
    m
}

fn position_schema() -> Value {
    json!({ "type": "object", "description": "A position in the text. Line and column count from 1.",
        "properties": { "line": { "type": "integer", "minimum": 1 }, "column": { "type": "integer", "minimum": 1, "description": "Default: 1." } },
        "required": ["line"] })
}

fn mode_schema() -> Value {
    json!({ "type": "string", "enum": file_types::MODES, "description": "The view mode: markdown (live preview), plain (the text as it is), or table (only .csv and .tsv)." })
}

fn theme_props() -> Map<String, Value> {
    ["mode", "name"].into_iter().map(|key| (key.to_owned(), setting_schema(offered(key)))).collect()
}

fn schema(properties: Value, with_tab: bool, required: &[&str]) -> Value {
    let mut props = properties.as_object().cloned().unwrap_or_default();
    if with_tab {
        props.extend(tab_props());
    }
    json!({ "type": "object", "properties": props, "required": required, "additionalProperties": false })
}

/// The settings that update_settings offers, in the order of its schema. The kind, the
/// description and the field texts of each come from `settings_patch::SETTINGS`, the one
/// description of the settings, so this list holds only the order.
const SCHEMA_SETTINGS: [&str; 15] = [
    "mode",
    "name",
    "colors",
    "zoom",
    "spellcheck",
    "showLogo",
    "formatToolbar",
    "lineNumbers",
    "wordCount",
    "renderHtml",
    "whatsNew",
    "flashSeconds",
    "contentWidth",
    "keymap",
    "newSheet",
];

/// The keys of the getSettings reply that agents can read but no setting of the table holds.
const READ_ONLY_KEYS: [&str; 3] = ["version", "update", "agentPermissions"];

/// The get_settings description. Its list of keys comes from `settings_patch::SETTINGS`
/// and `READ_ONLY_KEYS`, so a new setting shows in it.
static GET_SETTINGS_DESCRIPTION: LazyLock<String> = LazyLock::new(|| {
    let keys: Vec<&str> = settings_patch::SETTINGS.iter().map(|s| s.key).chain(READ_ONLY_KEYS).collect();
    let (last, rest) = keys.split_last().expect("the table holds settings");
    format!(
        "Get the settings of Zettelblock: {}, and {last}. name is the theme. \
spellcheck holds enabled, languages (BCP-47 tags such as \"en-US\"), and words (the personal word list). \
colors has one entry for each element (links, headings, bold, italic, highlight, code, and flash: the highlight on agent changes). \
Each entry is a color name, or null when the theme decides. \
zoom is a factor of the document content (the text, tables, and images): 1.0 is 100 %. The tabs, menus, and Settings keep their size. \
contentWidth is in pixels, or null for full width. \
keymap maps each action to a key chord such as \"ctrl+w\", or to null when the action has no key. \
flashSeconds is how long changed text stays highlighted after an agent or another program writes it: 0 (off), 1, 2, 3, or 5. \
renderHtml is true when HTML in markdown shows rendered. \
language is the language of the Zettelblock window, one of {}. \
systemTitleBar is true when the window uses the title bar of the system (Linux). \
updateMode is one of {}, or null before the user chose. \
version is the running version of Zettelblock. \
update holds state (the state of the update check) and available (the new version, or null). \
agentPermissions shows each agent action with true (on) or false (off). Only the user changes them in Settings. \
A tool whose action is off returns an error that says so.",
        rest.join(", "),
        LANGUAGE_SETTINGS.join(", "),
        UPDATE_MODES.join(", "),
    )
});

/// A setting that the schema offers: one with a text for agents.
fn offered(key: &str) -> &'static SettingSpec {
    settings_patch::setting(key).filter(|s| s.text.is_some()).unwrap_or_else(|| panic!("{key} is no setting with a text for agents"))
}

fn field_text(spec: &SettingSpec, key: &str) -> &'static str {
    spec.fields.iter().find(|f| f.key == key).map(|f| f.text).unwrap_or_else(|| panic!("{} has no field {key}", spec.key))
}

/// The schema of one setting: its kind gives the shape, and the table gives the texts.
fn setting_schema(spec: &SettingSpec) -> Value {
    let text = spec.text.unwrap_or_else(|| panic!("{} has no text for agents", spec.key));
    let object = |properties: Value| json!({ "type": "object", "additionalProperties": false, "description": text, "properties": properties });
    match spec.kind {
        SettingKind::Bool => json!({ "type": "boolean", "description": text }),
        SettingKind::Choice(values) => json!({ "type": "string", "enum": values, "description": text }),
        SettingKind::Zoom => json!({ "type": "number", "minimum": settings::MIN_ZOOM, "maximum": settings::MAX_ZOOM, "description": text }),
        SettingKind::FlashSeconds => json!({ "type": "integer", "enum": settings::FLASH_SECONDS, "description": text }),
        SettingKind::ContentWidth => json!({ "anyOf": [{ "type": "number", "minimum": MIN_CONTENT_WIDTH as i64 }, { "type": "null" }], "description": text }),
        SettingKind::Colors => {
            let color = json!({ "anyOf": [{ "type": "string", "enum": COLORS }, { "type": "null" }] });
            object(Value::Object(COLOR_KEYS.iter().map(|k| ((*k).to_owned(), color.clone())).collect()))
        }
        SettingKind::Spellcheck => {
            let list = |key| json!({ "type": "array", "items": { "type": "string" }, "description": field_text(spec, key) });
            object(json!({ "enabled": { "type": "boolean", "description": field_text(spec, "enabled") }, "languages": list("languages"), "words": list("words") }))
        }
        SettingKind::Keymap => {
            // Every action: the Agent permission "Change keyboard shortcuts" decides (8.2).
            let chord = json!({ "anyOf": [{ "type": "string" }, { "type": "null" }] });
            object(Value::Object(ACTIONS.iter().map(|a| (a.name.to_owned(), chord.clone())).collect()))
        }
        SettingKind::NewSheet => {
            let locations = [settings::NEW_SHEET_CURRENT_FOLDER, settings::NEW_SHEET_FIXED_FOLDER, settings::NEW_SHEET_ASK];
            object(json!({
                "location": { "type": "string", "enum": locations, "description": field_text(spec, "location") },
                "folder": { "type": "string", "description": field_text(spec, "folder") },
            }))
        }
    }
}

fn update_settings_schema() -> Value {
    let props: Map<String, Value> = SCHEMA_SETTINGS.iter().map(|key| ((*key).to_owned(), setting_schema(offered(key)))).collect();
    schema(Value::Object(props), false, &[])
}

// ---- Argument helpers ----

fn opt_str<'a>(a: &'a Args, key: &str) -> Option<&'a str> {
    a.get(key).and_then(Value::as_str)
}

fn req_str<'a>(a: &'a Args, key: &str) -> Result<&'a str, String> {
    opt_str(a, key).ok_or_else(|| format!("Argument {key} is required and must be a string."))
}

fn opt_bool(a: &Args, key: &str, fallback: bool) -> Result<bool, String> {
    Ok(given_bool(a, key)?.unwrap_or(fallback))
}

/// A true or false argument, or None when the agent did not give it.
fn given_bool(a: &Args, key: &str) -> Result<Option<bool>, String> {
    match a.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(Value::String(s)) if s.eq_ignore_ascii_case("true") => Ok(Some(true)),
        Some(Value::String(s)) if s.eq_ignore_ascii_case("false") => Ok(Some(false)),
        _ => Err(format!("Argument {key} must be true or false.")),
    }
}

fn opt_int(a: &Args, key: &str) -> Result<Option<i64>, String> {
    match a.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) if n.as_i64().is_some() => Ok(n.as_i64()),
        Some(Value::String(s)) if s.parse::<i64>().is_ok() => Ok(s.parse().ok()),
        _ => Err(format!("Argument {key} must be an integer.")),
    }
}

/// The optional "mode" argument, in lowercase. An error for a value that is not a view mode.
fn opt_mode(a: &Args) -> Result<Option<String>, String> {
    let Some(v) = a.get("mode").filter(|v| !v.is_null()) else { return Ok(None) };
    let mode = v.as_str().map(|s| s.trim().to_lowercase());
    if file_types::is_mode(mode.as_deref()) { Ok(mode) } else { Err(file_types::unknown_mode_message(Some(&v.as_str().map_or_else(|| v.to_string(), str::to_owned)))) }
}

fn string_list(a: &Args, key: &str) -> Result<Vec<String>, String> {
    match a.get(key) {
        Some(Value::Array(items)) => items
            .iter()
            .map(|i| i.as_str().filter(|s| !s.is_empty()).map(str::to_owned).ok_or_else(|| format!("Argument {key} must hold non-empty strings.")))
            .collect(),
        Some(Value::String(s)) if !s.is_empty() => Ok(vec![s.clone()]),
        _ => Err(format!("Argument {key} is required and must be an array of strings.")),
    }
}

fn position(node: Option<&Value>, name: &str) -> Result<TextPlace, String> {
    let Some(Value::Object(o)) = node else { return Err(format!("Argument {name} must be an object with line and column.")) };
    let line = opt_int(o, "line")?.ok_or_else(|| format!("Argument {name} needs a line."))?;
    let column = opt_int(o, "column")?.unwrap_or(1);
    TextPlace::new(line, column).ok_or_else(|| format!("Line and column of {name} count from 1."))
}

fn insert_place(node: Option<&Value>) -> Result<InsertAt, String> {
    match node {
        None | Some(Value::Null) => Ok(InsertAt::Cursor),
        Some(Value::String(s)) => InsertAt::word(s).ok_or_else(|| "Argument at must be start, end, cursor, or an object with line and column.".into()),
        other => position(other, "at").map(InsertAt::Place),
    }
}

fn eol(text: &str) -> String {
    text.replace("\r\n", "\n")
}

fn resolve(a: &Args, link: &mut AppLink, open_if_missing: bool) -> Result<String, String> {
    link.resolve_tab(opt_str(a, "tabId"), opt_str(a, "path"), open_if_missing)
}

/// The mode and the theme name of set_theme, each checked when given.
fn theme_args(a: &Args) -> Result<(Option<&str>, Option<&str>), String> {
    let mode = opt_str(a, "mode");
    if mode.is_some_and(|m| !THEME_MODES.contains(&m)) {
        return Err("Argument mode must be system, light, or dark.".into());
    }
    let name = opt_str(a, "name");
    if name.is_some_and(|n| !THEMES.contains(&n)) {
        return Err(format!("Argument name must be one of {}.", THEMES.join(", ")));
    }
    Ok((mode, name))
}

// ---- The tools ----

fn tools() -> Vec<Tool> {
    vec![
        Tool {
            name: "open_files",
            title: "Open files in Zettelblock",
            description: "Open one or more files as tabs in the Zettelblock window. Zettelblock starts if it is not running. Use this tool when the user asks you to show, open, or review a markdown file, a text file or log, a data or config file (JSON, YAML, TOML, INI, XML), or a CSV or TSV file. Do not use it for source code. Markdown opens in live preview, CSV and TSV open as a table, and the other types open as plain text. Give mode to open the files in another view mode. Zettelblock keeps that choice for the next open. A file that is already open opens no second tab. The files open in the background: the user's tab and window stay as they are. The result holds each tab with its tabId. Give that tabId or the path to every later tool for the file: a tool without either acts on the focused tab, which is the user's tab. Set focus to true to make the last file the active tab, or front to true to also bring the Zettelblock window to the front, only when the user asks to see the file. Set create to true to create a file that does not exist. Give place to arrange panes, only when the user asks for it: side right, left, above, or below makes a pane beside the open tab that path or tabId names, and side with joins its pane. A file that is already open moves there. The limit is 3 panes across and 3 down. You can also edit the file on disk with your normal file tools. The open tab then updates live and keeps the cursor and the scroll position. Use the editing tools of this server only for work that needs the cursor, the selection, or the unsaved text of the editor.",
            schema: schema(
                json!({
                    "paths": { "type": "array", "items": { "type": "string" }, "minItems": 1, "description": "Paths of the files. A relative path starts at the working folder of this server." },
                    "create": { "type": "boolean", "description": "Create a file that does not exist. Default: false." },
                    "focus": { "type": "boolean", "description": "Make the last opened file the active tab. Default: false." },
                    "front": { "type": "boolean", "description": "Make the last opened file the active tab and bring the Zettelblock window to the front, with the keyboard. Default: false." },
                    "mode": mode_schema(),
                    "place": {
                        "type": "object",
                        "description": "Where the files go. Optional: without it they join the active pane.",
                        "properties": {
                            "side": { "type": "string", "enum": ["right", "left", "above", "below", "with"], "description": "A new pane on that side of the open tab, or with to join its pane." },
                            "path": { "type": "string", "description": "Path of the open tab." },
                            "tabId": { "type": "string", "description": "Id of the open tab, from list_tabs." },
                        },
                        "required": ["side"],
                    },
                }),
                false,
                &["paths"],
            ),
            read_only: false,
            handler: |a, link| {
                let paths = string_list(a, "paths")?;
                if paths.is_empty() {
                    return Err("Argument paths needs at least one path.".into());
                }
                let mode = opt_mode(a)?;
                let place = match a.get("place").filter(|v| !v.is_null()) {
                    None => None,
                    Some(place) => {
                        let side = place["side"].as_str().ok_or("Argument place needs side: right, left, above, below, or with.")?;
                        let reference = place["tabId"].as_str().or_else(|| place["path"].as_str()).ok_or("Argument place needs path or tabId: the open tab.")?;
                        Some(link.place(side, reference)?)
                    }
                };
                link.open_placed(&paths, opt_bool(a, "create", false)?, given_bool(a, "focus")?, opt_bool(a, "front", false)?, mode.as_deref(), place)
            },
        },
        Tool {
            name: "set_view_mode",
            title: "Set the view mode of a tab",
            description: "Change how a tab shows its file. The mode is \"markdown\" (live preview), \"plain\" (the text as it is, with syntax colors for data and config files), or \"table\" (a grid, only for .csv and .tsv files). Use it, for example, to see the markdown source of a document, or to show a CSV file as text. Zettelblock keeps the choice for the file. The text of the file does not change. A CSV or TSV file with more than 350,000 characters is too large for the table view: it then stays plain, and the result has tooLarge true. Use a path or a tabId of an open tab. For a file that is not open, use open_files with mode. The result holds the tab with its mode.",
            schema: schema(json!({ "mode": mode_schema() }), true, &["mode"]),
            read_only: false,
            handler: |a, link| {
                let mode = opt_mode(a)?.ok_or("Argument mode is required: markdown, plain, or table.")?;
                let tab = resolve(a, link, false)?;
                link.set_view_mode(&tab, &mode)
            },
        },
        Tool {
            name: "new_tab",
            title: "New sheet",
            description: "Make a new empty sheet in a new tab. Like open_files, the tab waits in the background unless focus or front is true. Give path to create that file. The file must not exist. Without path, Zettelblock follows the \"new sheets\" setting: it creates an empty file Untitled.md (or Untitled 2.md, and so on) in the folder of the current tab or in the fixed folder. When the setting is \"ask\", the tab has no file until the user saves it. The result holds the new tab with its tabId and path. To fill the sheet, give that tabId to set_text or insert_text, and to every later tool for the sheet: a tool without a tabId or a path acts on the focused tab, which is the user's tab.",
            schema: schema(
                json!({
                    "path": { "type": "string", "description": "Path of the new file. A relative path starts at the working folder of this server. Optional." },
                    "focus": { "type": "boolean", "description": "Make the new sheet the active tab. Default: false." },
                    "front": { "type": "boolean", "description": "Make the new sheet the active tab and bring the Zettelblock window to the front, with the keyboard. Default: false." },
                }),
                false,
                &[],
            ),
            read_only: false,
            handler: |a, link| {
                link.new_tab(opt_str(a, "path").filter(|s| !s.is_empty()), given_bool(a, "focus")?, opt_bool(a, "front", false)?)
            },
        },
        Tool {
            name: "rename_file",
            title: "Rename the file of a tab",
            description: "Rename the file of a tab in its folder. Give the new file name, not a path. If the name has no extension, Zettelblock keeps the extension of the file. Zettelblock saves the text first and the tab stays open. The tool returns an error when the name is not a valid file name or a file with that name exists. Rename a file only when the user asks for it. The result holds the tab with its new path.",
            schema: schema(json!({ "name": { "type": "string", "description": "The new file name, for example \"Notes.md\" or \"Notes\"." } }), true, &["name"]),
            read_only: false,
            handler: |a, link| {
                let name = req_str(a, "name")?;
                if name.trim().is_empty() {
                    return Err("Argument name must not be empty.".into());
                }
                let tab = resolve(a, link, false)?;
                link.rename(&tab, name)
            },
        },
        Tool {
            name: "list_tabs",
            title: "List tabs",
            description: "List all open tabs. Each tab has tabId, path, title, dirty, active, deletedOnDisk, mode, tooLarge, pane, and showing. mode is the view mode: markdown, plain, or table. tooLarge is true when a CSV or TSV file is too large for the table view. pane is a plain place such as \"right, top\" or \"whole window\", and showing is true for the tab its pane shows. The result also names the active tab, the focused tab where the user is working. For the layout, use list_panes. Use this tool to find a tabId or to check whether a file is open.",
            schema: schema(json!({}), false, &[]),
            read_only: true,
            handler: |_, link| link.list_tabs(),
        },
        Tool {
            name: "list_panes",
            title: "List panes",
            description: "List the panes of the window. Each pane has position, a plain place such as \"right, top\" or \"whole window\", active, showingTabId, and tabIds. The tab that shows in the active pane is the focused tab, where the user is working. The result also has tabs and activeTabId as in list_tabs, and collapsed, true when a narrow window draws only the active pane. Use this tool when the user points at a pane or to see the layout.",
            schema: schema(json!({}), false, &[]),
            read_only: true,
            handler: |_, link| link.list_tabs(),
        },
        Tool {
            name: "focus_tab",
            title: "Show a tab",
            description: "Make a tab the active tab and show it to the user. If you give a path and no tab shows that file, Zettelblock opens the file.",
            schema: schema(json!({}), true, &[]),
            read_only: false,
            handler: |a, link| {
                let tab = resolve(a, link, true)?;
                link.focus(&tab)
            },
        },
        Tool {
            name: "close_tab",
            title: "Close a tab",
            description: "Close a tab. Zettelblock saves the text first. Use a path or a tabId. This tool does not open a file to close it.",
            schema: schema(json!({}), true, &[]),
            read_only: false,
            handler: |a, link| {
                let tab = resolve(a, link, false)?;
                link.close(&tab)
            },
        },
        Tool {
            name: "save",
            title: "Save a tab",
            description: "Write the text of a tab to its file now. Zettelblock also saves by itself about 300 ms after the last edit. Call this tool when you must read the file from disk right after an edit. A tab without a file (untitled) cannot save here. The user must use Save As.",
            schema: schema(json!({}), true, &[]),
            read_only: false,
            handler: |a, link| {
                let tab = resolve(a, link, true)?;
                link.save(&tab)
            },
        },
        Tool {
            name: "read_document",
            title: "Read a document",
            description: "Read the current text of a tab as it shows in the editor. The text can differ from the file on disk when the last edit is not saved yet. The result holds text, selection (anchor and head, line and column from 1), and dirty. The text uses LF line endings.",
            schema: schema(json!({}), true, &[]),
            read_only: true,
            handler: |a, link| {
                let tab = resolve(a, link, true)?;
                let result = link.read(&tab)?;
                Ok(match result {
                    Value::Object(m) => {
                        let mut out = Map::new();
                        out.insert("tabId".into(), json!(tab));
                        out.extend(m);
                        Value::Object(out)
                    }
                    other => other,
                })
            },
        },
        Tool {
            name: "replace_text",
            title: "Replace text",
            description: "Replace text in a document. This tool works like the Edit tool of Claude Code. oldText must match the document text exactly. If oldText is not found, the tool returns an error. If oldText is found more than once, the tool returns an error unless replaceAll is true. The edit keeps the cursor and the undo history. Zettelblock saves to disk about 300 ms later. Line endings in oldText and newText are changed to LF.",
            schema: schema(
                json!({
                    "oldText": { "type": "string", "description": "The exact text to find. It must not be empty." },
                    "newText": { "type": "string", "description": "The replacement text." },
                    "replaceAll": { "type": "boolean", "description": "Replace every match. Default: false." },
                }),
                true,
                &["oldText", "newText"],
            ),
            read_only: false,
            handler: |a, link| {
                let old = eol(req_str(a, "oldText")?);
                if old.is_empty() {
                    return Err("Argument oldText must not be empty.".into());
                }
                let new = eol(req_str(a, "newText")?);
                let all = opt_bool(a, "replaceAll", false)?;
                let tab = resolve(a, link, true)?;
                link.replace(&tab, &old, &new, all)
            },
        },
        Tool {
            name: "insert_text",
            title: "Insert text",
            description: "Insert text at one place of a document. The argument at is \"start\", \"end\", \"cursor\", or an object with line and column (from 1). Default: the cursor. The edit keeps the undo history. Zettelblock saves to disk about 300 ms later.",
            schema: schema(
                json!({
                    "text": { "type": "string", "description": "The text to insert." },
                    "at": { "anyOf": [{ "type": "string", "enum": ["start", "end", "cursor"] }, position_schema()], "description": "Where to insert. Default: cursor." },
                }),
                true,
                &["text"],
            ),
            read_only: false,
            handler: |a, link| {
                let text = eol(req_str(a, "text")?);
                let at = insert_place(a.get("at"))?;
                let tab = resolve(a, link, true)?;
                link.insert(&tab, &text, at)
            },
        },
        Tool {
            name: "set_text",
            title: "Replace the whole text",
            description: "Replace the whole text of a document. Give tabId or path: without either, the tool returns the error tabRequired and changes nothing. Zettelblock compares the old and the new text and changes only the parts that differ. Thus the cursor and the scroll position stay in place when most of the text stays the same. Prefer replace_text for a small change.",
            schema: schema(json!({ "text": { "type": "string", "description": "The new text of the document." } }), true, &["text"]),
            read_only: false,
            handler: |a, link| {
                let text = eol(req_str(a, "text")?);
                let named = opt_str(a, "tabId").or_else(|| opt_str(a, "path")).is_some_and(|s| !s.is_empty());
                let tab = if named { Some(resolve(a, link, true)?) } else { None };
                link.set_text(tab.as_deref(), &text)
            },
        },
        Tool {
            name: "get_selection",
            title: "Get the selection",
            description: "Get the selection of a document. The result holds anchor, head, and the selected text. When nothing is selected, anchor and head are the cursor position and the text is empty. Use this tool to see what the user points at.",
            schema: schema(json!({}), true, &[]),
            read_only: true,
            handler: |a, link| {
                let tab = resolve(a, link, true)?;
                link.selection(&tab)
            },
        },
        Tool {
            name: "set_selection",
            title: "Set the selection",
            description: "Select a range of a document, or move the cursor. The editor scrolls the range into view. Give anchor only to put the cursor at that place. Give anchor and head to select the range. Line and column count from 1.",
            schema: schema(json!({ "anchor": position_schema(), "head": position_schema() }), true, &["anchor"]),
            read_only: false,
            handler: |a, link| {
                let anchor = position(a.get("anchor"), "anchor")?;
                let head = match a.get("head").filter(|h| !h.is_null()) {
                    Some(_) => Some(position(a.get("head"), "head")?),
                    None => None,
                };
                let tab = resolve(a, link, true)?;
                link.set_selection(&tab, anchor, head)
            },
        },
        Tool {
            name: "scroll_to",
            title: "Scroll to a line or heading",
            description: "Scroll a document to a line or to a heading. Give line or heading, not both. The result holds the line that Zettelblock scrolled to.",
            schema: schema(
                json!({
                    "line": { "type": "integer", "minimum": 1, "description": "Line number, from 1." },
                    "heading": { "type": "string", "description": "Text of a heading, without the # marks." },
                }),
                true,
                &[],
            ),
            read_only: false,
            handler: |a, link| {
                let line = opt_int(a, "line")?;
                let heading = opt_str(a, "heading").filter(|h| !h.is_empty());
                if line.is_none() == heading.is_none() {
                    return Err("Give exactly one of line and heading.".into());
                }
                let target = match (line, heading) {
                    (Some(l), _) => ScrollTarget::Line(l),
                    (None, h) => ScrollTarget::Heading(h.unwrap_or_default()),
                };
                let tab = resolve(a, link, true)?;
                link.scroll_to(&tab, target)
            },
        },
        Tool {
            name: "get_outline",
            title: "Get the outline",
            description: "Get the headings of a document. Each heading has level, text, and line (from 1). Use this tool to see the structure of a long document before you read or edit it.",
            schema: schema(json!({}), true, &[]),
            read_only: true,
            handler: |a, link| {
                let tab = resolve(a, link, true)?;
                link.outline(&tab)
            },
        },
        Tool {
            name: "set_theme",
            title: "Set the color theme",
            description: "Set the color theme of Zettelblock. Give mode, name, or both. The mode is \"system\" (follow the system), \"light\", or \"dark\". The name is the theme: \"blatt\" (neutral gray, violet accent), \"papier\" (warm paper, serif text), \"moos\" (cool gray, green accent), or \"tinte\" (blue-gray, ink blue accent, high contrast). Change the theme only when the user asks for it. The result holds mode and name.",
            schema: schema(Value::Object(theme_props()), false, &[]),
            read_only: false,
            handler: |a, link| {
                let (mode, name) = theme_args(a)?;
                if mode.is_none() && name.is_none() {
                    return Err("Give mode, name, or both.".into());
                }
                link.set_theme(mode, name)
            },
        },
        Tool {
            name: "get_settings",
            title: "Get the settings",
            description: GET_SETTINGS_DESCRIPTION.as_str(),
            schema: schema(json!({}), false, &[]),
            read_only: true,
            handler: |_, link| link.settings(),
        },
        Tool {
            name: "update_settings",
            title: "Change the settings",
            description: "Change one or more settings of Zettelblock. Give only the settings to change. Zettelblock checks all values first. If one value is wrong, nothing changes and the tool returns an error. The change applies at once and Zettelblock keeps it. The result holds all settings, like get_settings. Change the settings only when the user asks for it. You cannot change Agent permissions or the update setting, and you cannot turn off the highlight of agent changes (flashSeconds 0; 1 to 5 seconds are fine): only the user can change them. Keyboard shortcuts (keymap) need the Agent permission \"Change keyboard shortcuts\", which is off by default. A call that is not allowed returns an error that names the place in Settings, for example \"Only the user can change what agents may do. Ask the user to open Zettelblock Settings, Agent permissions.\" Pass it on when the user asks you to change one.",
            schema: update_settings_schema(),
            read_only: false,
            handler: |a, link| {
                if a.is_empty() {
                    return Err("Give at least one setting to change.".into());
                }
                link.update_settings(Value::Object(a.clone()))
            },
        },
        Tool {
            name: "set_content_width",
            title: "Set the text column width",
            description: "Set the width of the text column in the editor. The width is a number of pixels, 400 or more. Use null for the full width of the window. Change the width only when the user asks for it. The result holds the width that Zettelblock applied.",
            schema: schema(
                json!({ "width": { "anyOf": [{ "type": "number", "minimum": MIN_CONTENT_WIDTH as i64 }, { "type": "null" }], "description": format!("Width in pixels ({MIN_CONTENT_WIDTH} or more), or null for full width.") } }),
                false,
                &["width"],
            ),
            read_only: false,
            handler: |a, link| {
                let width = match a.get("width") {
                    None => return Err("Argument width is required. Use null for the full width.".into()),
                    Some(Value::Null) => None,
                    Some(v) => match v.as_f64() {
                        Some(px) if px >= MIN_CONTENT_WIDTH => Some(px),
                        Some(_) => return Err(format!("Argument width must be {MIN_CONTENT_WIDTH} or more, or null for full width.")),
                        None => return Err("Argument width must be a number or null.".into()),
                    },
                };
                link.set_width(width)
            },
        },
        Tool {
            name: "window",
            title: "Control the window",
            description: "Control the Zettelblock window. The action is show, activate, minimize, maximize, or restore. Use activate to bring the window to the front. Use show to make a hidden window visible.",
            schema: schema(json!({ "action": { "type": "string", "enum": WindowAction::ALL.map(WindowAction::name) } }), false, &["action"]),
            read_only: false,
            handler: |a, link| {
                let action = req_str(a, "action")?;
                let action = WindowAction::parse(action).ok_or_else(|| format!("Argument action must be {}.", WindowAction::list()))?;
                link.window(action)
            },
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tools() {
        let tools = tools();
        assert_eq!(tools.len(), 22, "the 22 tools");
        let list = list_tools(&tools);
        for t in list["tools"].as_array().unwrap() {
            assert_eq!(t["inputSchema"]["type"], "object", "{}", t["name"]);
            assert_eq!(t["inputSchema"]["additionalProperties"], false);
        }
        let mut offered: Vec<&str> = settings_patch::SETTINGS.iter().filter(|s| s.text.is_some()).map(|s| s.key).collect();
        let mut ordered = SCHEMA_SETTINGS.to_vec();
        offered.sort_unstable();
        ordered.sort_unstable();
        assert_eq!(ordered, offered, "the schema offers each setting with a text for agents, once");
        let keymap = &update_settings_schema()["properties"]["keymap"]["properties"];
        assert_eq!(keymap.as_object().unwrap().len(), 40, "every keymap action: the Agent permission decides");
        assert!(keymap.get("bold").is_some() && keymap.get("quote").is_some());
        for key in ["formatToolbar", "lineNumbers", "wordCount", "renderHtml", "whatsNew"] {
            assert_eq!(update_settings_schema()["properties"][key]["type"], "boolean", "{key}");
        }
        assert!(keymap.get("undoAgentChange").is_some());
        let props = &update_settings_schema()["properties"];
        assert_eq!(props["colors"]["properties"].as_object().unwrap().len(), 7, "seven color elements, flash too");
        assert_eq!(props["flashSeconds"]["enum"], json!([0, 1, 2, 3, 5]));
        let update = tools.iter().find(|t| t.name == "update_settings").unwrap();
        assert!(update.description.contains(zettelblock_core::permissions::ONLY_IN_SETTINGS), "the description quotes the refusal text");
        assert!(update.description.contains("off by default"), "shortcuts need their permission");
        assert!(tools.iter().find(|t| t.name == "save").unwrap().schema["properties"]["tabId"].is_object());
        // The descriptions name the values of the protocol, so they cannot drift from them.
        let tool = |name: &str| tools.iter().find(|t| t.name == name).unwrap();
        assert!(tool("window").description.contains(&format!("The action is {}.", WindowAction::list())));
        assert!(tool("set_content_width").description.contains(&format!("a number of pixels, {MIN_CONTENT_WIDTH} or more")));
    }

    /// The get_settings description names every setting of the table and every key of the
    /// getSettings reply, so a new setting cannot be left out of it. Each key in its list is
    /// in the reply, so it names no key that the reply lacks.
    #[test]
    fn get_settings_names_every_key() {
        let tools = tools();
        let text = tools.iter().find(|t| t.name == "get_settings").unwrap().description;
        let named = |key: &str| {
            text.match_indices(key).any(|(i, _)| {
                let before = text[..i].chars().next_back();
                let after = text[i + key.len()..].chars().next();
                !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
            })
        };
        for s in &settings_patch::SETTINGS {
            assert!(named(s.key), "the description names the setting {}", s.key);
        }
        let golden = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/golden/control_replies.json");
        let cases: Value = serde_json::from_str(&std::fs::read_to_string(golden).unwrap()).unwrap();
        let reply = cases.as_array().unwrap().iter().find(|c| c["request"]["method"] == "getSettings").expect("a getSettings case");
        let reply = reply["reply"]["result"].as_object().unwrap();
        for key in reply.keys() {
            assert!(named(key), "the description names the reply key {key}");
        }
        for key in settings_patch::SETTINGS.iter().map(|s| s.key).chain(READ_ONLY_KEYS) {
            assert!(reply.contains_key(key), "the listed key {key} is in the getSettings reply");
        }
    }

    #[test]
    fn protocol() {
        let init = initialize(Some(json!({ "protocolVersion": "2024-11-05" }).as_object().unwrap()));
        assert_eq!(init["protocolVersion"], "2024-11-05");
        assert_eq!(initialize(None)["protocolVersion"], "2025-06-18");
        assert_eq!(init["serverInfo"]["name"], "zettelblock");
        assert!(insert_place(Some(&json!("middle"))).is_err());
        assert_eq!(insert_place(Some(&json!({ "line": 3 }))).unwrap().to_json(), json!({ "line": 3, "column": 1 }));
        assert!(opt_mode(json!({ "mode": "Source" }).as_object().unwrap()).is_err());
        assert_eq!(opt_mode(json!({ "mode": " Table " }).as_object().unwrap()).unwrap().as_deref(), Some("table"));
    }
}
