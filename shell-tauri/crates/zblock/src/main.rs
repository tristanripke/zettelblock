//! zblock: the command line of Zettelblock (ARCHITECTURE.md 8 and 18.5): its commands,
//! options, texts and exit codes. `zblock mcp` runs the MCP server (mcp.rs).

mod link;
mod mcp;

use std::io::{IsTerminal, Read, Write};

use serde_json::{Map, Value, json};
use zettelblock_core::file_types;
use zettelblock_core::permissions;
use zettelblock_core::protocol::{InsertAt, TextPlace, WindowAction};
use zettelblock_core::settings::MIN_CONTENT_WIDTH;
use zettelblock_core::skills;

use link::{AppLink, ScrollTarget, full_path};

const HELP: &str = "zblock: command line for Zettelblock, the markdown editor.

Usage:
  zblock open <files...> [--create] [--focus] [--front] [--mode markdown|plain|table]
                                                  Open files as tabs in the background, in a view mode if given.
                                                  --focus shows the last file. --front also brings the window forward.
  zblock open <files...> --right|--left|--above|--below <tab>
                                                  Make a pane beside that open tab. An open file moves there.
  zblock open <files...> --with <tab>              Join the pane of that open tab. An open file moves there.
  zblock new [file] [--focus] [--front]            Make a new sheet (an empty file), in the background as an open.
  zblock tabs                                      List the open tabs and their view modes.
  zblock panes                                     Print the panes: the place of each, its tabs, and the tab it shows.
  zblock mode [tab] <markdown|plain|table>         Set the view mode of a tab.
  zblock read [tab]                                Print the text of a tab.
  zblock save [tab]                                Save a tab to its file.
  zblock close <tab>                               Close a tab (it saves first).
  zblock focus <tab>                               Show a tab.
  zblock rename <tab> <name>                       Rename the file of a tab (a file name, not a path).
  zblock outline [tab]                             List the headings with their line numbers.
  zblock selection [tab]                           Print the selection: anchor, head, and the selected text.
  zblock select [tab] <line[:col]> [<line[:col]>]  Move the cursor, or select from the first to the second place.
  zblock scroll [tab] --line <n> | --heading <text>
                                                  Scroll to a line or a heading.
  zblock replace [tab] --old <file> --new <file> [--all]
                                                  Replace text. It must match exactly. --all replaces every match.
  zblock insert [tab] [--at start|end|cursor|<line[:col]>] [--file <file>]
                                                  Insert text (default: at the cursor).
  zblock set-text <tab> [--file <file>]            Replace the whole text of that tab. Only the changed parts change.
  zblock set <key> <value>                         Change one setting, for example: set colors.links blue,
                                                  set spellcheck off, set keymap.closeTab ctrl+alt+w,
                                                  set flashSeconds 3 (0 or off: no highlight).
  zblock set --file <file>                         Change several settings from a JSON object.
  zblock theme [system|light|dark] [blatt|papier|moos|tinte]
                                                  Set the theme mode, the theme, or both.
  zblock width <px|full>                           Set the text column width (400 px or more).
  zblock zoom <percent>                            Set the zoom of the text, 50 to 200 (10 % steps).
  zblock settings                                  Print the settings.
  zblock window <show|activate|minimize|maximize|restore>
  zblock connect [--claude] [--codex] [--opencode] [--all] [--remove]
                                                  Install the Zettelblock skill for coding agents (no option: show the state).
  zblock connect --print                           Print the skill (SKILL.md) for another agent.
  zblock mcp                                       Run the MCP server on stdio, for apps without a terminal.
  zblock --version                                 Print the version.
  zblock help                                      Print this text.

A tab is a tab id or a file path. The default is the focused tab: the tab that shows in the
active pane, where the user is working. A tab that open or new makes waits in the background,
so name it in the commands that follow, by its path or the tab id that they print.
A window has up to 3 panes across and 3 down.
Text for replace, insert, set-text, and set --file comes from a file or from stdin (- or no --file),
never from an argument. Thus multi-line markdown with quotes, backticks, and backslashes stays
exact. The text is UTF-8. A BOM goes away, and CRLF becomes LF. Edits keep the cursor of the user.
File types: markdown (.md and more), plain text and logs (.txt, .log), data and config
(.json, .yaml, .toml, .ini, .xml), and CSV or TSV (.csv, .tsv). The view modes are markdown
(live preview), plain (the text as it is), and table (only .csv and .tsv). Zettelblock is not a code editor.
Add --json to print the raw JSON result.
With --json, zblock also prints an error that has a code as JSON on stdout.
Zettelblock starts by itself when it does not run.
Environment: ZETTELBLOCK_APP_DIR is the folder of the Zettelblock program (default: the folder of zblock).
ZETTELBLOCK_INSTANCE selects a separate development instance with its own pipe and settings.
Exit code: 0 on success, 1 on error, 3 when the user turned the action off in
Zettelblock Settings, Agent permissions. Do not retry then. Ask the user to turn it on.";

pub const THEMES: [&str; 4] = ["blatt", "papier", "moos", "tinte"];
pub const THEME_MODES: [&str; 3] = ["system", "light", "dark"];
pub const COLORS: [&str; 9] = ["violet", "blue", "teal", "green", "amber", "orange", "red", "pink", "gray"];
pub const COLOR_KEYS: [&str; 7] = ["links", "headings", "bold", "italic", "highlight", "code", "flash"];

pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// An error of zblock: a usage error gets "Run zblock help." at the end.
enum Error {
    Usage(String),
    Other(String),
}

impl From<String> for Error {
    fn from(message: String) -> Self {
        Error::Other(message)
    }
}

type R<T> = Result<T, Error>;

fn usage<T>(message: impl Into<String>) -> R<T> {
    Err(Error::Usage(message.into()))
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match dispatch(&args) {
        Ok(code) => code,
        Err(Error::Usage(m)) => fail(&format!("{m} Run zblock help.")),
        Err(Error::Other(m)) => {
            // With --json, an error with a public code (error.rs) also goes to stdout as JSON.
            if let Some(code) = link::last_code().filter(|_| parse(&args).is_ok_and(|(o, _)| o.json)) {
                println!("{}", json!({ "error": { "code": code, "message": m } }));
            }
            let exit = fail(&m);
            // The user turned this action off in Settings, Agent permissions (8.2). A retry does not help.
            if link::denied() { permissions::EXIT_CODE } else { exit }
        }
    };
    std::process::exit(code);
}

fn fail(message: &str) -> i32 {
    eprintln!("zblock: {}", message.replace("\r\n", " ").replace(['\n', '\r'], " "));
    1
}

#[derive(Default)]
struct Options {
    json: bool,
    create: bool,
    /// --focus or --no-focus. None leaves the choice to the app.
    focus: Option<bool>,
    /// --front: the window comes to the front.
    front: bool,
    version: bool,
    help: bool,
    mode: Option<String>,
    /// The place of an open: the side (right, left, above, below, with) and the open tab.
    place: Option<(String, String)>,
    file: Option<String>,
    old: Option<String>,
    new: Option<String>,
    at: Option<String>,
    heading: Option<String>,
    line: Option<i64>,
    all: bool,
    agents: Vec<String>,
    remove: bool,
    print: bool,
}

fn mode_argument(value: &str) -> R<String> {
    let mode = value.trim().to_lowercase();
    if file_types::is_mode(Some(&mode)) { Ok(mode) } else { usage(file_types::unknown_mode_message(Some(value))) }
}

fn parse(args: &[String]) -> R<(Options, Vec<String>)> {
    let mut o = Options::default();
    let mut positional = Vec::new();
    let mut ended = false;
    let mut i = 0;
    let value = |i: &mut usize| -> R<String> {
        *i += 1;
        args.get(*i).cloned().ok_or_else(|| Error::Usage(format!("Option {} needs a value.", args[*i - 1])))
    };
    while i < args.len() {
        let arg = &args[i];
        if ended || !arg.starts_with('-') || arg == "-" {
            positional.push(arg.clone());
            i += 1;
            continue;
        }
        if let Some(m) = arg.strip_prefix("--mode=") {
            o.mode = Some(mode_argument(m)?);
            i += 1;
            continue;
        }
        match arg.as_str() {
            "--mode" => {
                if i + 1 >= args.len() {
                    return usage("Option --mode needs a value: markdown, plain, or table.");
                }
                i += 1;
                o.mode = Some(mode_argument(&args[i])?);
            }
            "--right" | "--left" | "--above" | "--below" | "--with" => {
                if o.place.is_some() {
                    return usage("Give only one of --right, --left, --above, --below, and --with.");
                }
                let side = arg.trim_start_matches('-').to_owned();
                o.place = Some((side, value(&mut i)?));
            }
            "--file" => o.file = Some(value(&mut i)?),
            "--old" => o.old = Some(value(&mut i)?),
            "--new" => o.new = Some(value(&mut i)?),
            "--at" => o.at = Some(value(&mut i)?),
            "--heading" => o.heading = Some(value(&mut i)?),
            "--line" => {
                let text = value(&mut i)?;
                match text.parse::<i64>() {
                    Ok(n) if n >= 1 => o.line = Some(n),
                    _ => return usage("Option --line needs a line number from 1."),
                }
            }
            "--all" => o.all = true,
            "--claude" => o.agents.push("claude".into()),
            "--codex" => o.agents.push("codex".into()),
            "--opencode" => o.agents.push("opencode".into()),
            "--remove" => o.remove = true,
            "--print" => o.print = true,
            "--" => ended = true,
            "--json" => o.json = true,
            "--create" => o.create = true,
            "--focus" | "--no-focus" => {
                let wanted = arg == "--focus";
                if o.focus == Some(!wanted) {
                    return usage("Give only one of --focus and --no-focus.");
                }
                o.focus = Some(wanted);
            }
            "--front" => o.front = true,
            "--version" | "-V" => o.version = true,
            "--help" | "-h" | "-?" => o.help = true,
            other => return usage(format!("Unknown option {other}.")),
        }
        i += 1;
    }
    Ok((o, positional))
}

fn s(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn print(result: &Value, json: bool, text: impl FnOnce(&Value) -> String) {
    if json {
        println!("{}", with_focused_tab(result));
    } else {
        println!("{}", text(result));
    }
}

fn tabs(result: &Value) -> Vec<&Value> {
    result["tabs"].as_array().map(|a| a.iter().collect()).unwrap_or_default()
}

fn describe(tab: &Value) -> String {
    let mut out = format!("{}  {}", s(&tab["tabId"]), s(&tab["title"]));
    if !tab["mode"].is_null() {
        out.push_str(&format!("  [{}]", s(&tab["mode"])));
    }
    if tab["tooLarge"] == Value::Bool(true) {
        out.push_str(" (too large for table)");
    }
    if tab["dirty"] == Value::Bool(true) {
        out.push_str(" (unsaved)");
    }
    if tab["deletedOnDisk"] == Value::Bool(true) {
        out.push_str(" (deleted on disk)");
    }
    let path = s(&tab["path"]);
    if !path.is_empty() {
        out.push_str("  ");
        out.push_str(&path);
    }
    out
}

/// A group for each pane: its place, its tabs, and the tab it shows. * marks the focused tab.
fn describe_panes(r: &Value) -> String {
    let active = s(&r["activeTabId"]);
    let line = |t: &Value, showing: bool| format!("{}{}{}", if s(&t["tabId"]) == active { "* " } else { "  " }, describe(t), if showing { "  (showing)" } else { "" });
    let mut out = Vec::new();
    for pane in r["panes"].as_array().map(Vec::as_slice).unwrap_or_default() {
        out.push(format!("{}{}", s(&pane["position"]), if pane["active"] == Value::Bool(true) { " (active pane)" } else { "" }));
        let showing = s(&pane["showingTabId"]);
        for id in pane["tabIds"].as_array().map(Vec::as_slice).unwrap_or_default() {
            if let Some(t) = tabs(r).into_iter().find(|t| t["tabId"] == *id) {
                out.push(format!("  {}", line(t, s(id) == showing)));
            }
        }
    }
    if r["collapsed"] == Value::Bool(true) {
        out.push("The window is narrow: only the active pane shows now.".to_owned());
    }
    out.join("\n")
}

/// The tab that this run used because the command named none.
static FOCUSED_TAB: std::sync::OnceLock<Value> = std::sync::OnceLock::new();

/// The JSON result with `focusedTab`, when the command named no tab.
fn with_focused_tab(result: &Value) -> Value {
    let mut result = result.clone();
    if let (Some(focused), Some(map)) = (FOCUSED_TAB.get(), result.as_object_mut()) {
        map.insert("focusedTab".to_owned(), focused.clone());
    }
    result
}

/// A tab argument is a tab id or a file path. No argument means the focused tab, and
/// zblock says which one on stderr: the focused tab can change while an agent works,
/// and stdout of read or selection must stay the exact text.
fn resolve(link: &mut AppLink, reference: Option<&str>, open_if_missing: bool) -> R<String> {
    let Some(reference) = reference else {
        let tab = link.resolve_tab(None, None, open_if_missing)?;
        if let Some(focused) = link.take_focused_used() {
            eprintln!("zblock: no tab named, used the focused tab: {tab}  {}  {}", s(&focused["title"]), s(&focused["path"]));
            let _ = FOCUSED_TAB.set(json!({ "tabId": focused["tabId"], "path": focused["path"], "title": focused["title"] }));
        }
        return Ok(tab);
    };
    // A tab id: resolveTab knows it without the tab list, so "tabs" off does not block it (8.2).
    if let Some(by_id) = link.try_resolve(json!({ "tabId": reference }))? {
        return match by_id {
            Some(id) => Ok(id),
            None => Ok(link.resolve_tab(None, Some(reference), open_if_missing)?),
        };
    }
    let listing = link.list_tabs()?;
    if tabs(&listing).iter().any(|t| t["tabId"].as_str() == Some(reference)) {
        return Ok(reference.to_owned());
    }
    Ok(link.resolve_tab(None, Some(reference), open_if_missing)?)
}

fn is_stdin(source: Option<&str>) -> bool {
    source.is_none_or(|s| s == "-")
}

/// Reads text from a file, or from stdin for "-" or no file. Never from an
/// argument, so quotes, backticks, and backslashes stay exact on every shell.
/// A BOM goes away, and CRLF and CR become LF.
fn read_text(source: Option<&str>, what: &str) -> R<String> {
    let bytes = if is_stdin(source) {
        if std::io::stdin().is_terminal() {
            return usage(format!("Give {what} in a file (--file <path>) or on stdin."));
        }
        let mut buf = Vec::new();
        std::io::stdin().read_to_end(&mut buf).map_err(|e| zettelblock_core::error::io_message(&e))?;
        buf
    } else {
        let path = full_path(source.unwrap_or_default());
        std::fs::read(&path).map_err(|e| format!("{path}: {}", zettelblock_core::error::io_message(&e)))?
    };
    let text = String::from_utf8_lossy(&bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    Ok(text.replace("\r\n", "\n").replace('\r', "\n"))
}

/// A place in the text: line or line:column, both from 1.
fn text_place(value: &str) -> Option<TextPlace> {
    let parts: Vec<i64> = value.split(':').map(|p| p.parse().ok()).collect::<Option<_>>()?;
    match parts[..] {
        [line] => TextPlace::new(line, 1),
        [line, column] => TextPlace::new(line, column),
        _ => None,
    }
}

fn place(v: &Value) -> String {
    format!("{}:{}", s(&v["line"]), s(&v["column"]))
}

/// One setting as an updateSettings object. A dotted key goes one level down
/// (colors.links, keymap.save, spellcheck.enabled, newSheet.location). on,
/// off, true, false, null, and numbers keep their type, and spellcheck.languages
/// and spellcheck.words take a comma-separated list. The app checks every value.
fn setting_patch(key: &str, raw: &str) -> R<Value> {
    let path: Vec<&str> = key.split('.').filter(|p| !p.is_empty()).collect();
    if path.is_empty() || path.len() > 2 {
        return usage(format!("Unknown setting key {key}. Use a key such as zoom, colors.links, or keymap.save."));
    }
    let last = path[path.len() - 1];
    let value = if last == "languages" || last == "words" {
        Value::Array(raw.split(',').map(str::trim).filter(|w| !w.is_empty()).map(|w| json!(w)).collect())
    } else if path == ["flashSeconds"] && matches!(raw.to_lowercase().as_str(), "off" | "false") {
        // "set flashSeconds off" means 0 seconds: the highlight is off.
        json!(0)
    } else {
        match raw.to_lowercase().as_str() {
            "on" | "true" => json!(true),
            "off" | "false" => json!(false),
            "null" => Value::Null,
            _ => match raw.parse::<f64>() {
                Ok(d) if d.is_finite() => json!(d),
                _ => json!(raw),
            },
        }
    };
    let mut out = Map::new();
    if path.len() == 1 {
        out.insert(path[0].to_owned(), value);
    } else {
        out.insert(path[0].to_owned(), json!({ path[1]: value }));
    }
    Ok(Value::Object(out))
}

fn round_percent(zoom: &Value) -> String {
    format!("{}", (zoom.as_f64().unwrap_or(1.0) * 100.0).round())
}

fn describe_settings(v: &Value) -> String {
    let mut out = String::new();
    let mut line = |text: String| {
        out.push_str(&text);
        out.push('\n');
    };
    line(format!("mode          {}", s(&v["mode"])));
    line(format!("theme         {}", s(&v["name"])));
    line(format!("zoom          {} %", round_percent(&v["zoom"])));
    let spell = &v["spellcheck"];
    let mut sp = format!("spellcheck    {}", if spell["enabled"] == Value::Bool(true) { "on" } else { "off" });
    if let Some(langs) = spell["languages"].as_array() {
        sp.push_str("  ");
        sp.push_str(&langs.iter().map(s).collect::<Vec<_>>().join(", "));
    }
    line(sp);
    if let Some(words) = spell["words"].as_array().filter(|w| !w.is_empty()) {
        line(format!("words         {}", words.iter().map(s).collect::<Vec<_>>().join(", ")));
    }
    line(format!("showLogo      {}", if v["showLogo"] == Value::Bool(false) { "off" } else { "on" }));
    if let Some(on) = v["formatToolbar"].as_bool() {
        line(format!("formatToolbar {}", if on { "on" } else { "off" }));
    }
    if let Some(on) = v["lineNumbers"].as_bool() {
        line(format!("lineNumbers   {}", if on { "on" } else { "off" }));
    }
    if let Some(on) = v["wordCount"].as_bool() {
        line(format!("wordCount     {}", if on { "on" } else { "off" }));
    }
    if let Some(on) = v["renderHtml"].as_bool() {
        line(format!("renderHtml    {}", if on { "on" } else { "off" }));
    }
    if let Some(on) = v["whatsNew"].as_bool() {
        line(format!("whatsNew      {}", if on { "on" } else { "off" }));
    }
    line(format!("contentWidth  {}", if v["contentWidth"].is_null() { "full".to_owned() } else { format!("{} px", s(&v["contentWidth"])) }));
    if let Some(fs) = v["flashSeconds"].as_f64() {
        line(format!("flashSeconds  {}", if fs == 0.0 { "off".to_owned() } else { format!("{fs} s") }));
    }
    if let Some(colors) = v["colors"].as_object() {
        for (key, value) in colors {
            line(format!("color {key:<8} {}", if value.is_null() { "theme".to_owned() } else { s(value) }));
        }
    }
    if let Some(sheet) = v["newSheet"].as_object() {
        line(format!("newSheet      {}  {}", s(&sheet.get("location").cloned().unwrap_or_default()), s(&sheet.get("folder").cloned().unwrap_or_default())));
    }
    if let Some(keymap) = v["keymap"].as_object() {
        for (action, chord) in keymap {
            line(format!("key {action:<16} {}", if chord.is_null() { "(none)".to_owned() } else { s(chord) }));
        }
    }
    // Agent permissions (8.2): the actions that the user turned off. Only the user changes them, in Settings.
    if let Some(switches) = v[permissions::SETTINGS_KEY].as_object() {
        let off = permissions::off_commands(switches);
        line(format!("agents off    {}", if off.is_empty() { "(none)".to_owned() } else { off.join(", ") }));
    }
    out.trim_end().to_owned()
}

/// zblock connect: installs the skill for coding agents (8.1). Without an
/// agent option it shows the state. --all takes the agents that are found, and
/// --print writes the skill text to stdout.
fn connect(o: &Options) -> R<i32> {
    if o.print {
        print!("{}", skills::skill_text());
        let _ = std::io::stdout().flush();
        return Ok(0);
    }
    let state = skills::agents();
    let mut chosen: Vec<String> = if o.all { state.iter().filter(|a| a.detected).map(|a| a.id.to_owned()).collect() } else { Vec::new() };
    if !o.all {
        for a in &o.agents {
            if !chosen.contains(a) {
                chosen.push(a.clone());
            }
        }
    }
    if chosen.is_empty() {
        if o.all {
            return usage("No coding agent was found (Claude Code, Codex, or OpenCode). Name one with --claude, --codex, or --opencode.");
        }
        if o.json {
            let list: Vec<Value> = state
                .iter()
                .map(|a| json!({ "agent": a.id, "name": a.name, "detected": a.detected, "installed": a.installed, "current": a.current, "path": a.path.to_string_lossy() }))
                .collect();
            println!("{}", Value::Array(list));
            return Ok(0);
        }
        for a in &state {
            let status = if a.installed {
                if a.current { "connected" } else { "connected, the skill is out of date (run zblock connect again)" }
            } else {
                "not connected"
            };
            println!("{:<12} {:<10} {status}  {}", a.name, if a.detected { "found" } else { "not found" }, a.path.display());
        }
        println!("Connect with: zblock connect --claude, --codex, --opencode, or --all.");
        return Ok(0);
    }
    let mut results = Vec::new();
    for id in &chosen {
        let name = state.iter().find(|a| a.id == id).map_or(id.as_str(), |a| a.name);
        if o.remove {
            let removed = skills::remove(id)?;
            results.push(json!({ "agent": id, "removed": removed.as_ref().map(|p| p.to_string_lossy().into_owned()) }));
            if !o.json {
                match removed {
                    None => println!("{name}: no skill from Zettelblock to remove"),
                    Some(p) => println!("{name}: removed {}", p.display()),
                }
            }
        } else {
            let path = skills::install(id).map_err(|e| e.message)?;
            results.push(json!({ "agent": id, "path": path.to_string_lossy() }));
            if !o.json {
                println!("{name}: installed the skill at {}", path.display());
            }
        }
    }
    if o.json {
        println!("{}", Value::Array(results));
    }
    Ok(0)
}

fn dispatch(args: &[String]) -> R<i32> {
    let (o, positional) = parse(args)?;
    if o.version {
        println!("{}", version());
        return Ok(0);
    }
    if o.help || positional.is_empty() || positional[0] == "help" {
        println!("{HELP}");
        return Ok(0);
    }
    let command = positional[0].as_str();
    let rest: Vec<String> = positional[1..].to_vec();
    let arg = |i: usize| rest.get(i).map(String::as_str);
    if command == "connect" {
        return connect(&o);
    }
    let mut link = AppLink::new(link::default_folder());
    if command == "mcp" {
        mcp::run(&mut link);
        return Ok(0);
    }
    let json = o.json;
    if o.place.is_some() && command != "open" {
        return usage("--right, --left, --above, --below, and --with work only with zblock open.");
    }
    match command {
        "open" => {
            if rest.is_empty() {
                return usage("zblock open needs at least one file.");
            }
            let place = match &o.place {
                Some((side, reference)) => Some(link.place(side, reference)?),
                None => None,
            };
            let r = link.open_placed(&rest, o.create, o.focus, o.front, o.mode.as_deref(), place)?;
            print(&r, json, |r| tabs(r).iter().map(|t| format!("opened {}", describe(t))).collect::<Vec<_>>().join("\n"));
        }
        "new" => {
            let r = link.new_tab(arg(0), o.focus, o.front)?;
            print(&r, json, |r| format!("new {}", describe(&r["tab"])));
        }
        "rename" => {
            if rest.len() < 2 {
                return usage("zblock rename needs a tab and a new file name.");
            }
            let tab = resolve(&mut link, Some(&rest[0]), false)?;
            let r = link.rename(&tab, &rest[1])?;
            print(&r, json, |r| format!("renamed {}", describe(&r["tab"])));
        }
        "mode" => {
            if rest.is_empty() || rest.len() > 2 {
                return usage("zblock mode needs a view mode (markdown, plain, or table), and optionally a tab before it.");
            }
            let mode = mode_argument(&rest[rest.len() - 1])?;
            let tab = resolve(&mut link, if rest.len() == 2 { Some(&rest[0]) } else { None }, false)?;
            let r = link.set_view_mode(&tab, &mode)?;
            print(&r, json, |r| {
                let mut line = format!("mode {}", describe(&r["tab"]));
                if r["tab"]["tooLarge"] == Value::Bool(true) {
                    line.push_str("\nThe file is too large for the table view. It shows as plain text.");
                }
                line
            });
        }
        "zoom" => {
            let percent = arg(0).map(|a| a.trim_end_matches(['%', ' '])).and_then(|a| a.parse::<f64>().ok()).filter(|p| (50.0..=200.0).contains(p));
            let Some(percent) = percent else { return usage("zblock zoom needs a percent from 50 to 200.") };
            let r = link.update_settings(json!({ "zoom": percent / 100.0 }))?;
            print(&r, json, |r| format!("zoom {} %", round_percent(&r["zoom"])));
        }
        "settings" => {
            let r = link.settings()?;
            print(&r, json, describe_settings);
        }
        "tabs" => {
            let r = link.list_tabs()?;
            print(&r, json, |r| {
                let active = s(&r["activeTabId"]);
                tabs(r).iter().map(|t| format!("{}{}", if s(&t["tabId"]) == active { "* " } else { "  " }, describe(t))).collect::<Vec<_>>().join("\n")
            });
        }
        "panes" => {
            let r = link.list_tabs()?;
            print(&r, json, describe_panes);
        }
        "read" => {
            let tab = resolve(&mut link, arg(0), true)?;
            let r = link.read(&tab)?;
            if json {
                println!("{}", with_focused_tab(&r));
            } else {
                print!("{}", r["text"].as_str().unwrap_or_default());
                let _ = std::io::stdout().flush();
            }
        }
        "save" => {
            let tab = resolve(&mut link, arg(0), true)?;
            let r = link.save(&tab)?;
            print(&r, json, |_| format!("saved {tab}"));
        }
        "close" => {
            let Some(reference) = arg(0) else { return usage("zblock close needs a tab.") };
            let tab = resolve(&mut link, Some(reference), false)?;
            let r = link.close(&tab)?;
            print(&r, json, |_| format!("closed {tab}"));
        }
        "theme" => {
            let (mut mode, mut name) = (None, None);
            for word in &rest {
                if THEME_MODES.contains(&word.as_str()) && mode.is_none() {
                    mode = Some(word.as_str());
                } else if THEMES.contains(&word.as_str()) && name.is_none() {
                    name = Some(word.as_str());
                } else {
                    return usage(format!("Unknown theme word {word}."));
                }
            }
            if mode.is_none() && name.is_none() {
                return usage("zblock theme needs a mode (system, light, dark), a theme (blatt, papier, moos, tinte), or both.");
            }
            let r = link.set_theme(mode, name)?;
            print(&r, json, |r| format!("theme {} {}", s(&r["mode"]), s(&r["name"])));
        }
        "width" => {
            let Some(a) = arg(0) else { return usage(format!("zblock width needs a number of pixels ({} or more) or full.", MIN_CONTENT_WIDTH)) };
            let width = if a.eq_ignore_ascii_case("full") {
                None
            } else {
                match a.parse::<f64>() {
                    Ok(px) if px >= MIN_CONTENT_WIDTH => Some(px),
                    _ => return usage(format!("zblock width needs a number of pixels ({} or more) or full.", MIN_CONTENT_WIDTH)),
                }
            };
            let r = link.set_width(width)?;
            print(&r, json, |r| format!("width {}", if r["width"].is_null() { "full".to_owned() } else { s(&r["width"]) }));
        }
        "focus" => {
            let Some(reference) = arg(0) else { return usage("zblock focus needs a tab.") };
            let tab = resolve(&mut link, Some(reference), true)?;
            let r = link.focus(&tab)?;
            print(&r, json, |_| format!("focused {tab}"));
        }
        "outline" => {
            let tab = resolve(&mut link, arg(0), true)?;
            let r = link.outline(&tab)?;
            print(&r, json, |r| {
                let headings = r["headings"].as_array().cloned().unwrap_or_default();
                if headings.is_empty() {
                    return "(no headings)".to_owned();
                }
                headings
                    .iter()
                    .map(|h| format!("{:>5}  {} {}", s(&h["line"]), "#".repeat(h["level"].as_u64().unwrap_or(1) as usize), s(&h["text"])))
                    .collect::<Vec<_>>()
                    .join("\n")
            });
        }
        "selection" => {
            let tab = resolve(&mut link, arg(0), true)?;
            let r = link.selection(&tab)?;
            print(&r, json, |r| {
                let text = r["text"].as_str().unwrap_or_default();
                let head = format!("anchor {}  head {}", place(&r["anchor"]), place(&r["head"]));
                if text.is_empty() { head } else { format!("{head}\n{text}") }
            });
        }
        "select" => {
            let mut places: Vec<&str> = rest.iter().map(String::as_str).collect();
            let mut tab_ref = None;
            if !places.is_empty() && text_place(places[0]).is_none() {
                tab_ref = Some(places.remove(0));
            }
            let parsed: Option<Vec<TextPlace>> = places.iter().map(|p| text_place(p)).collect();
            let Some(parsed) = parsed.filter(|p| matches!(p.len(), 1 | 2)) else {
                return usage("zblock select needs a place line[:column], and optionally a second place for a range.");
            };
            let (anchor, head) = (parsed[0], parsed.get(1).copied());
            let tab = resolve(&mut link, tab_ref, true)?;
            let r = link.set_selection(&tab, anchor, head)?;
            print(&r, json, |_| format!("selected {}", places.join(" to ")));
        }
        "scroll" => {
            if o.line.is_none() == o.heading.is_none() {
                return usage("zblock scroll needs --line <n> or --heading <text>.");
            }
            let target = match (o.line, &o.heading) {
                (Some(line), _) => ScrollTarget::Line(line),
                (None, heading) => ScrollTarget::Heading(heading.as_deref().unwrap_or_default()),
            };
            let tab = resolve(&mut link, arg(0), true)?;
            let r = link.scroll_to(&tab, target)?;
            print(&r, json, |r| format!("scrolled to line {}", s(&r["line"])));
        }
        "replace" => {
            let (Some(old), Some(new)) = (o.old.as_deref(), o.new.as_deref()) else {
                return usage("zblock replace needs --old <file> and --new <file>. One of them can be - for stdin.");
            };
            if is_stdin(Some(old)) && is_stdin(Some(new)) {
                return usage("Only one of --old and --new can come from stdin.");
            }
            let old_text = read_text(Some(old), "the old text")?;
            if old_text.is_empty() {
                return usage("The old text must not be empty.");
            }
            let new_text = read_text(Some(new), "the new text")?;
            let tab = resolve(&mut link, arg(0), true)?;
            let r = link.replace(&tab, &old_text, &new_text, o.all)?;
            print(&r, json, |r| format!("replaced {}", s(&r["replacements"])));
        }
        "insert" => {
            let at = match o.at.as_deref() {
                None => InsertAt::Cursor,
                Some(w) => match InsertAt::word(w).or_else(|| text_place(w).map(InsertAt::Place)) {
                    Some(at) => at,
                    None => return usage("Option --at needs start, end, cursor, or line[:column]."),
                },
            };
            let text = read_text(o.file.as_deref(), "the text to insert")?;
            let tab = resolve(&mut link, arg(0), true)?;
            let r = link.insert(&tab, &text, at)?;
            print(&r, json, |_| format!("inserted {} characters", text.encode_utf16().count()));
        }
        "set-text" => {
            let text = read_text(o.file.as_deref(), "the new text")?;
            // No tab named: the app refuses a whole-text replace, so nothing falls back to the focused tab.
            let tab = arg(0).map(|reference| resolve(&mut link, Some(reference), true)).transpose()?;
            let r = link.set_text(tab.as_deref(), &text)?;
            print(&r, json, |_| format!("set the text of {} ({} characters)", tab.as_deref().unwrap_or_default(), text.encode_utf16().count()));
        }
        "set" => {
            let p = if o.file.is_some() {
                if !rest.is_empty() {
                    return usage("zblock set takes either <key> <value> or --file <file>.");
                }
                match serde_json::from_str::<Value>(&read_text(o.file.as_deref(), "the settings")?) {
                    Ok(v @ Value::Object(_)) => v,
                    _ => return usage("The settings must be a JSON object, for example {\"zoom\": 1.2}."),
                }
            } else {
                if rest.len() != 2 {
                    return usage("zblock set needs a key and a value, for example: zblock set colors.links blue.");
                }
                setting_patch(&rest[0], &rest[1])?
            };
            let r = link.update_settings(p)?;
            print(&r, json, describe_settings);
        }
        "window" => {
            let Some(action) = arg(0).and_then(WindowAction::parse) else {
                return usage(format!("zblock window needs {}.", WindowAction::list()));
            };
            let r = link.window(action)?;
            print(&r, json, |_| format!("window {}", action.name()));
        }
        other => return usage(format!("Unknown command {other}.")),
    }
    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn the_command_list_of_the_appimage() {
        // The AppImage passes these names to zblock (zettelblock_core::cli), so they equal the help text.
        let mut help: Vec<&str> = HELP
            .lines()
            .filter_map(|l| l.strip_prefix("  zblock "))
            .filter_map(|rest| rest.split_whitespace().next())
            .filter(|w| !w.starts_with('-'))
            .collect();
        help.sort_unstable();
        help.dedup();
        let mut list = zettelblock_core::cli::COMMANDS.to_vec();
        list.sort_unstable();
        assert_eq!(help, list);
    }

    #[test]
    fn options() {
        let (o, pos) = parse(&strings(&["open", "a.md", "--right", "b.md"])).ok().unwrap();
        assert_eq!(pos, ["open", "a.md"]);
        assert_eq!(o.place, Some(("right".to_owned(), "b.md".to_owned())));
        assert_eq!(parse(&strings(&["open", "a.md", "--below", "b.md"])).ok().unwrap().0.place.unwrap().0, "below");
        assert_eq!(parse(&strings(&["open", "a.md", "--with", "b.md"])).ok().unwrap().0.place.unwrap().0, "with");
        assert!(matches!(parse(&strings(&["open", "a.md", "--right"])), Err(Error::Usage(_))), "a place needs a tab");
        assert!(matches!(parse(&strings(&["open", "a.md", "--right", "b.md", "--with", "c.md"])), Err(Error::Usage(_))), "only one place");
        let (o, pos) = parse(&strings(&["open", "a.md", "--mode", "Plain", "--no-focus", "--json"])).ok().unwrap();
        assert_eq!((o.mode.as_deref(), o.focus, o.json, pos), (Some("plain"), Some(false), true, strings(&["open", "a.md"])));
        assert_eq!(parse(&strings(&["open", "a.md", "--right", "b.md", "--focus"])).ok().unwrap().0.focus, Some(true));
        assert_eq!(parse(&strings(&["open", "a.md"])).ok().unwrap().0.focus, None, "no option: the app decides");
        assert!(matches!(parse(&strings(&["open", "a.md", "--focus", "--no-focus"])), Err(Error::Usage(_))), "only one of the two");
        let (o, _) = parse(&strings(&["open", "a.md", "--front"])).ok().unwrap();
        assert_eq!((o.front, o.focus), (true, None), "--front alone does not choose the tab");
        assert!(!parse(&strings(&["open", "a.md"])).ok().unwrap().0.front, "no option: the window stays");
        let (o, pos) = parse(&strings(&["scroll", "--line", "12", "--", "--weird.md"])).ok().unwrap();
        assert_eq!((o.line, pos), (Some(12), strings(&["scroll", "--weird.md"])));
        assert!(matches!(parse(&strings(&["--line", "0"])), Err(Error::Usage(_))));
        assert!(matches!(parse(&strings(&["--bogus"])), Err(Error::Usage(_))));
        assert!(matches!(parse(&strings(&["--mode", "source"])), Err(Error::Usage(_))));
    }

    #[test]
    fn places_and_settings() {
        assert!(text_place("12").is_some() && text_place("3:4").is_some());
        assert!(text_place("0:1").is_none() && text_place("a").is_none() && text_place("1:2:3").is_none() && text_place("2:").is_none());
        assert_eq!(text_place("7").map(TextPlace::to_json), Some(json!({ "line": 7, "column": 1 })));
        assert_eq!(setting_patch("zoom", "1.2").ok().unwrap(), json!({ "zoom": 1.2 }));
        assert_eq!(setting_patch("spellcheck", "off").ok().unwrap(), json!({ "spellcheck": false }));
        assert_eq!(setting_patch("colors.links", "blue").ok().unwrap(), json!({ "colors": { "links": "blue" } }));
        assert_eq!(setting_patch("spellcheck.languages", "en-US, de-DE").ok().unwrap(), json!({ "spellcheck": { "languages": ["en-US", "de-DE"] } }));
        assert_eq!(setting_patch("contentWidth", "null").ok().unwrap(), json!({ "contentWidth": null }));
        assert!(setting_patch("a.b.c", "x").is_err());
    }

    #[test]
    fn settings_text() {
        let v = json!({ "mode": "dark", "name": "moos", "zoom": 1.2, "spellcheck": { "enabled": true, "languages": ["en-US"], "words": [] },
            "showLogo": true, "contentWidth": null, "colors": { "links": "blue", "code": null }, "keymap": { "save": "ctrl+s", "find": null } });
        let text = describe_settings(&v);
        assert!(text.contains("zoom          120 %") && text.contains("contentWidth  full") && text.contains("color links    blue"));
        assert!(text.contains("color code     theme") && text.contains("key save             ctrl+s") && text.contains("key find             (none)"));
    }
}
