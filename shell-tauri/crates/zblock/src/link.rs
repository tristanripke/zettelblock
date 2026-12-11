//! One lazy connection to the Zettelblock app. It
//! starts the app when no app runs, and it connects again once when the app
//! closed the connection between two calls.

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use zettelblock_core::cli::BACKGROUND_ARG;
use zettelblock_core::control::{CallErrorKind, ControlClient};
use zettelblock_core::error::ErrorKind;
use zettelblock_core::paths;
use zettelblock_core::protocol::{EditorOp, InsertAt, Method, TextPlace, WindowAction};

thread_local! {
    /// The public code of the error of the last call, or of a check of zblock's own that has a
    /// kind (error.rs). Cleared at the start of each call. zblock's output passes it on. One per
    /// thread: the thread that makes a call reads its code.
    static LAST_CODE: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

/// The public code of the last error, if it had one. A code that this version does not know (of
/// a newer app) passes on as it came.
pub fn last_code() -> Option<String> {
    LAST_CODE.with_borrow(Clone::clone)
}

fn set_code(code: Option<&str>) {
    LAST_CODE.set(code.map(str::to_owned));
}

/// Forgets the code of an earlier error, before a new tool or command runs.
pub fn clear_code() {
    set_code(None);
}

/// True after a call that an agent permission switch refused (8.2). zblock then exits with code 3.
pub fn denied() -> bool {
    last_code().as_deref() == ErrorKind::PermissionDenied.code()
}

/// An error of zblock's own that has a kind: its message, with the kind's code kept for the output.
fn error_of(kind: ErrorKind, message: String) -> String {
    set_code(kind.code());
    message
}
const CALL_TIMEOUT: Duration = Duration::from_secs(30);

pub struct AppLink {
    folder: PathBuf,
    instance: Option<String>,
    client: Option<ControlClient>,
    /// The last answer of resolveTab.
    last_resolved: Option<Value>,
    /// The tab that a command with no tab named acted on (`take_focused_used`).
    focused_used: Option<Value>,
}

/// The folder with the Zettelblock program: ZETTELBLOCK_APP_DIR, else the
/// folder of zblock.
pub fn default_folder() -> PathBuf {
    match std::env::var_os("ZETTELBLOCK_APP_DIR").filter(|v| !v.to_string_lossy().trim().is_empty()) {
        Some(dir) => PathBuf::from(dir),
        None => std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).unwrap_or_default(),
    }
}

/// The program names to look for.
fn program_names() -> &'static [&'static str] {
    if cfg!(windows) {
        &["Zettelblock.exe"]
    } else if cfg!(target_os = "macos") {
        &["Zettelblock", "zettelblock"]
    } else {
        &["zettelblock"]
    }
}

/// The full path of a file argument: relative to the working folder, with "." and ".."
/// resolved and links kept, as the app keeps the paths of its tabs. A text that is no
/// path stays as it is, and the app refuses it.
pub fn full_path(path: &str) -> String {
    let base = std::env::current_dir().unwrap_or_default();
    paths::full_path_from(&base, path).unwrap_or_else(|| path.to_owned())
}

/// A call that only reads: a second send after a lost connection changes nothing. Every
/// other call (an edit, a save, a close, a new tab) is sent once at most, because the
/// lost connection may have come after the app ran it.
/// Every method and operation is named here, so a new one does not build until it has
/// its rule.
fn reads_only(method: Method, params: &Value) -> bool {
    match method {
        Method::ListTabs | Method::ResolveTab | Method::GetSettings | Method::Ping => true,
        Method::Editor => params["op"].as_str().and_then(EditorOp::parse).is_some_and(|op| match op {
            EditorOp::Read | EditorOp::GetSelection | EditorOp::Outline => true,
            EditorOp::Replace | EditorOp::Insert | EditorOp::SetText | EditorOp::ScrollTo | EditorOp::SetSelection | EditorOp::Flush => false,
        }),
        Method::Open
        | Method::New
        | Method::FocusTab
        | Method::CloseTab
        | Method::Save
        | Method::SetTheme
        | Method::Window
        | Method::SetContentWidth
        | Method::UpdateSettings
        | Method::Rename
        | Method::SetViewMode
        | Method::Debug => false,
    }
}

/// Where a scroll goes: a line from 1, or the text of a heading.
pub enum ScrollTarget<'a> {
    Line(i64),
    Heading(&'a str),
}

/// The error text of a call that went out but got no answer. Nothing says whether it ran.
fn lost_text(method: Method, params: &Value) -> String {
    let what = match (method, params["op"].as_str()) {
        (Method::Editor, Some(op)) => format!("editor {op}"),
        _ => method.name().to_owned(),
    };
    format!("Zettelblock closed the connection during {what}, so it may have run. Check the result before you try again.")
}

impl AppLink {
    pub fn new(folder: PathBuf) -> Self {
        AppLink { folder, instance: zettelblock_core::settings::instance(), client: None, last_resolved: None, focused_used: None }
    }

    fn program(&self) -> Result<PathBuf, String> {
        for name in program_names() {
            let candidate = self.folder.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
        Err(format!("The Zettelblock program was not found in {}.", self.folder.display()))
    }

    /// Inside an AppImage, the AppImage itself: zblock runs from its mount,
    /// which goes away when zblock ends, so the app needs its own AppImage
    /// process (18.5). Only when this zblock lives in that mount ($APPDIR).
    fn appimage() -> Option<PathBuf> {
        if !cfg!(target_os = "linux") {
            return None;
        }
        let image = std::env::var_os("APPIMAGE").filter(|v| !v.is_empty())?;
        let dir = PathBuf::from(std::env::var_os("APPDIR").filter(|v| !v.is_empty())?);
        let exe = std::env::current_exe().ok()?;
        exe.starts_with(&dir).then(|| PathBuf::from(image))
    }

    fn launch(&self) -> Result<(), String> {
        let program = match Self::appimage() {
            Some(image) => image,
            None => self.program()?,
        };
        // Inside a package (for example an agent in the Claude desktop app), a child
        // process would run in that package, with redirected settings. The desktop
        // shell starts the app as the user instead.
        if zettelblock_core::package::in_package() {
            let args = zettelblock_core::package::shell_args(self.instance.as_deref(), &[BACKGROUND_ARG.to_owned()]);
            let dir = program.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
            match zettelblock_core::package::start_through_shell(&program.to_string_lossy(), &args, &dir) {
                Ok(()) => return Ok(()),
                Err(e) => eprintln!("zblock: {e} Zettelblock starts inside the package of the calling app, so it may show other settings."),
            }
        }
        // The app runs on after zblock ends and gets nothing of zblock, so a caller that reads
        // zblock's output sees it end with zblock.
        zettelblock_core::detached::spawn(&program, &[BACKGROUND_ARG]).map_err(|e| format!("Cannot start {}: {}", program.display(), zettelblock_core::error::io_message(&e)))
    }

    fn connect_or_launch(&self) -> Result<ControlClient, String> {
        let inst = self.instance.as_deref();
        if let Ok(Some(client)) = ControlClient::connect(inst, Duration::from_millis(300)) {
            return Ok(client);
        }
        self.launch()?;
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if let Ok(Some(client)) = ControlClient::connect(inst, Duration::from_millis(500)) {
                return Ok(client);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        Err("Zettelblock did not start within 10 s.".into())
    }

    /// Sends one request. Connects or starts the app first. Tries once more when the request
    /// did not reach the app, or when a call that only reads lost its connection. An error
    /// answer of the app comes back as Err, with its own text, and is never sent again.
    fn call(&mut self, method: Method, params: Value) -> Result<Value, String> {
        let name = method.name();
        clear_code();
        for attempt in 0..2 {
            let client = match self.client.take() {
                Some(c) => c,
                None => self.connect_or_launch()?,
            };
            // The call runs on a thread, so a hung app cannot hold zblock forever.
            let (tx, rx) = mpsc::channel();
            let p = params.clone();
            let started = zettelblock_core::sync::spawn("zblock-call", move || {
                let mut client = client;
                let result = client.call_with_code(name, p);
                let _ = tx.send((client, result));
            });
            // zblock has no logger, so the reason goes to the caller. The call was never sent,
            // and the client went with the thread, so the next call connects again.
            if started.is_none() {
                return Err(format!("zblock could not start the call of {name}: the system has no thread for it. Nothing was sent."));
            }
            match rx.recv_timeout(CALL_TIMEOUT) {
                Ok((client, Ok(result))) => {
                    self.client = Some(client);
                    return Ok(if result.is_null() { json!({ "ok": true }) } else { result });
                }
                Ok((client, Err(error))) => {
                    set_code(error.code.as_deref());
                    match error.kind {
                        CallErrorKind::Reply => {
                            self.client = Some(client);
                            return Err(error.message);
                        }
                        // Dropped: connect again (or start the app) for the second try.
                        CallErrorKind::NotSent if attempt == 0 => continue,
                        CallErrorKind::Lost if attempt == 0 && reads_only(method, &params) => continue,
                        CallErrorKind::Lost if !reads_only(method, &params) => return Err(lost_text(method, &params)),
                        _ => return Err("Zettelblock closed the connection.".into()),
                    }
                }
                // The worker thread still holds the request, so the app may still run it.
                Err(_) => return Err(format!("Zettelblock did not answer within {} s (method {name}). It may still run it: check the result before you try again.", CALL_TIMEOUT.as_secs())),
            }
        }
        Err("Zettelblock closed the connection.".into())
    }

    // ---- Shared operations for the CLI and the MCP tools ----

    /// `open`, with a place when given: beside or into the pane of an open tab. `focus` and
    /// `front` go to the app only when the agent gives them, so the app's default holds: the
    /// files wait in the background.
    pub fn open_placed(&mut self, paths: &[String], create: bool, focus: Option<bool>, front: bool, mode: Option<&str>, place: Option<Value>) -> Result<Value, String> {
        let list: Vec<String> = paths.iter().map(|p| full_path(p)).collect();
        let mut params = json!({ "paths": list, "create": create });
        if let Some(focus) = focus {
            params["focus"] = json!(focus);
        }
        if front {
            params["front"] = json!(true);
        }
        if let Some(mode) = mode {
            params["mode"] = json!(mode);
        }
        if let Some(place) = place {
            params["place"] = place;
        }
        self.call(Method::Open, params)
    }

    /// The `place` of an open. The side is right, left, above, below, or with. The
    /// reference is a tab id or a file path, like every tab argument.
    pub fn place(&mut self, side: &str, reference: &str) -> Result<Value, String> {
        Ok(match self.try_resolve(json!({ "tabId": reference }))? {
            Some(Some(id)) => json!({ "side": side, "tabId": id }),
            _ => json!({ "side": side, "path": full_path(reference) }),
        })
    }

    pub fn list_tabs(&mut self) -> Result<Value, String> {
        self.call(Method::ListTabs, json!({}))
    }

    fn editor(&mut self, tab_id: &str, op: EditorOp, args: Option<Value>) -> Result<Value, String> {
        self.call(Method::Editor, json!({ "tabId": tab_id, "op": op.name(), "args": args.unwrap_or_else(|| json!({})) }))
    }

    /// Writes a pending edit of the editor to disk at once, then saves the tab.
    pub fn save(&mut self, tab_id: &str) -> Result<Value, String> {
        // The save call below reports a real problem.
        let _ = self.editor(tab_id, EditorOp::Flush, None);
        self.call(Method::Save, json!({ "tabId": tab_id }))
    }

    /// A new sheet, at a path (a new file) or where the "new sheets" setting puts it. `focus`
    /// and `front` as for `open_placed`.
    pub fn new_tab(&mut self, path: Option<&str>, focus: Option<bool>, front: bool) -> Result<Value, String> {
        let mut params = json!({});
        if let Some(path) = path {
            params["path"] = json!(full_path(path));
        }
        if let Some(focus) = focus {
            params["focus"] = json!(focus);
        }
        if front {
            params["front"] = json!(true);
        }
        self.call(Method::New, params)
    }

    pub fn rename(&mut self, tab_id: &str, name: &str) -> Result<Value, String> {
        self.call(Method::Rename, json!({ "tabId": tab_id, "name": name }))
    }

    pub fn set_view_mode(&mut self, tab_id: &str, mode: &str) -> Result<Value, String> {
        self.call(Method::SetViewMode, json!({ "tabId": tab_id, "mode": mode }))
    }

    pub fn focus(&mut self, tab_id: &str) -> Result<Value, String> {
        self.call(Method::FocusTab, json!({ "tabId": tab_id }))
    }

    pub fn close(&mut self, tab_id: &str) -> Result<Value, String> {
        self.call(Method::CloseTab, json!({ "tabId": tab_id }))
    }

    /// The theme: a mode, a theme name, or both.
    pub fn set_theme(&mut self, mode: Option<&str>, name: Option<&str>) -> Result<Value, String> {
        let mut params = Map::new();
        if let Some(mode) = mode {
            params.insert("mode".into(), json!(mode));
        }
        if let Some(name) = name {
            params.insert("name".into(), json!(name));
        }
        self.call(Method::SetTheme, Value::Object(params))
    }

    /// The width of the text column in pixels, or None for the full width.
    pub fn set_width(&mut self, width: Option<f64>) -> Result<Value, String> {
        self.call(Method::SetContentWidth, json!({ "width": width }))
    }

    pub fn window(&mut self, action: WindowAction) -> Result<Value, String> {
        self.call(Method::Window, json!({ "action": action.name() }))
    }

    pub fn settings(&mut self) -> Result<Value, String> {
        self.call(Method::GetSettings, json!({}))
    }

    /// Changes some settings. `patch` is an object of the settings to change. The folder for
    /// new sheets is a path like every other: a relative one starts at the working folder.
    pub fn update_settings(&mut self, mut patch: Value) -> Result<Value, String> {
        if let Some(Value::String(folder)) = patch.get_mut("newSheet").and_then(|s| s.get_mut("folder")) {
            *folder = full_path(folder);
        }
        self.call(Method::UpdateSettings, patch)
    }

    pub fn read(&mut self, tab_id: &str) -> Result<Value, String> {
        self.editor(tab_id, EditorOp::Read, None)
    }

    pub fn outline(&mut self, tab_id: &str) -> Result<Value, String> {
        self.editor(tab_id, EditorOp::Outline, None)
    }

    pub fn selection(&mut self, tab_id: &str) -> Result<Value, String> {
        self.editor(tab_id, EditorOp::GetSelection, None)
    }

    pub fn replace(&mut self, tab_id: &str, old: &str, new: &str, all: bool) -> Result<Value, String> {
        self.editor(tab_id, EditorOp::Replace, Some(json!({ "oldText": old, "newText": new, "replaceAll": all })))
    }

    pub fn insert(&mut self, tab_id: &str, text: &str, at: InsertAt) -> Result<Value, String> {
        self.editor(tab_id, EditorOp::Insert, Some(json!({ "text": text, "at": at.to_json() })))
    }

    /// Replaces the whole text of a tab. With no tab the request goes without one, and the app
    /// refuses it (tabRequired): a whole-document replace never falls back to the focused tab.
    pub fn set_text(&mut self, tab_id: Option<&str>, text: &str) -> Result<Value, String> {
        let mut params = json!({ "op": EditorOp::SetText.name(), "args": { "text": text } });
        if let Some(id) = tab_id {
            params["tabId"] = json!(id);
        }
        self.call(Method::Editor, params)
    }

    /// Selects from `anchor` to `head`, or puts the cursor at `anchor`.
    pub fn set_selection(&mut self, tab_id: &str, anchor: TextPlace, head: Option<TextPlace>) -> Result<Value, String> {
        let mut args = json!({ "anchor": anchor.to_json() });
        if let Some(head) = head {
            args["head"] = head.to_json();
        }
        self.editor(tab_id, EditorOp::SetSelection, Some(args))
    }

    pub fn scroll_to(&mut self, tab_id: &str, target: ScrollTarget) -> Result<Value, String> {
        let args = match target {
            ScrollTarget::Line(line) => json!({ "line": line }),
            ScrollTarget::Heading(heading) => json!({ "heading": heading }),
        };
        self.editor(tab_id, EditorOp::ScrollTo, Some(args))
    }

    /// Opens a file that exists but has no tab yet, for a command on a tab. It never makes a
    /// file: only `open` with create does that.
    fn open_existing(&mut self, path: &str) -> Result<String, String> {
        let full = full_path(path);
        if !Path::new(&full).is_file() {
            return Err(error_of(ErrorKind::FileNotFound, format!("No tab is open for {path}, and the file {full} does not exist.")));
        }
        let opened = self.open_placed(std::slice::from_ref(&full), false, None, false, None, None)?;
        find_tab_by_path(&opened["tabs"], &full)
            .or_else(|| opened["tabs"][0]["tabId"].as_str().map(str::to_owned))
            .ok_or_else(|| format!("Zettelblock did not open {full}."))
    }

    /// Finds the tab id for a request: an explicit tabId, then a file path,
    /// then the active tab. A path that is not open opens when `open_if_missing` and the
    /// file exists.
    pub fn resolve_tab(&mut self, tab_id: Option<&str>, path: Option<&str>, open_if_missing: bool) -> Result<String, String> {
        if let Some(id) = tab_id.filter(|s| !s.is_empty()) {
            return Ok(id.to_owned());
        }
        // resolveTab has no agent permission switch, so "tabs" off does not block
        // a command on one tab (8.2). An app without it answers "Unknown method",
        // and then the tab list below finds the tab.
        let reference = match path.filter(|s| !s.is_empty()) {
            Some(p) => json!({ "path": full_path(p) }),
            None => json!({}),
        };
        if let Some(found) = self.try_resolve(reference)? {
            if let Some(id) = found {
                // The focused tab can change while an agent works, so say which tab this was.
                if path.is_none_or(str::is_empty) {
                    self.focused_used = self.last_resolved.take();
                }
                return Ok(id);
            }
            let Some(path) = path.filter(|s| !s.is_empty()) else { return Err(error_of(ErrorKind::NoSuchTab, "No tab is open.".into())) };
            if !open_if_missing {
                return Err(error_of(ErrorKind::NoSuchTab, format!("No tab is open for {}.", full_path(path))));
            }
            return self.open_existing(path);
        }
        let listing = self.list_tabs()?;
        if let Some(path) = path.filter(|s| !s.is_empty()) {
            let full = full_path(path);
            if let Some(id) = find_tab_by_path(&listing["tabs"], &full) {
                return Ok(id);
            }
            if !open_if_missing {
                return Err(error_of(ErrorKind::NoSuchTab, format!("No tab is open for {full}.")));
            }
            return self.open_existing(path);
        }
        listing["activeTabId"].as_str().filter(|s| !s.is_empty()).map(str::to_owned).ok_or_else(|| error_of(ErrorKind::NoSuchTab, "No tab is open.".to_owned()))
    }
}

impl AppLink {
    /// resolveTab for {tabId}, {path}, or {} (8.2). Ok(None) when the app does not know the
    /// method (its error has the code unknownMethod). Else the tab id, or None when no tab matches.
    pub fn try_resolve(&mut self, reference: Value) -> Result<Option<Option<String>>, String> {
        match self.call(Method::ResolveTab, reference) {
            Ok(r) => {
                let id = r["tabId"].as_str().map(str::to_owned);
                self.last_resolved = Some(r);
                Ok(Some(id))
            }
            Err(_) if last_code().as_deref() == ErrorKind::UnknownMethod.code() => {
                clear_code();
                Ok(None)
            }
            Err(e) => Err(e),
        }
    }

    /// `{ tabId, path, title }` of the focused tab, once, after a command with no tab named used it.
    pub fn take_focused_used(&mut self) -> Option<Value> {
        self.focused_used.take()
    }
}

/// The tab id of the tab that shows the file, or None.
pub fn find_tab_by_path(tabs: &Value, full: &str) -> Option<String> {
    tabs.as_array()?
        .iter()
        .filter_map(Value::as_object)
        .find(|t| t.get("path").and_then(Value::as_str).is_some_and(|p| !p.is_empty() && paths::same_path(&full_path(p), full)))
        .and_then(|t: &Map<String, Value>| t.get("tabId").and_then(Value::as_str).map(str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::*;
    use zettelblock_core::sync::Locked;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU32, Ordering};
    use zettelblock_core::control::{ControlServer, Handler};
    use zettelblock_core::error::ShellError;
    use zettelblock_core::protocol::Method;

    /// An app whose every call fails like a write to a read-only file.
    struct DiskError(Arc<AtomicU32>);

    impl Handler for DiskError {
        fn handle(&self, _method: Method, _params: Map<String, Value>) -> Result<Value, ShellError> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Err("Access is denied.".into())
        }
    }

    #[test]
    fn an_app_error_is_its_answer_so_the_call_is_sent_once_and_keeps_its_reason() {
        let instance = format!("zblock-link-test-{}", std::process::id());
        let server = ControlServer::try_bind(Some(&instance)).unwrap().expect("the test channel");
        let calls = Arc::new(AtomicU32::new(0));
        server.start(Arc::new(DiskError(calls.clone())));
        let mut link = AppLink { folder: PathBuf::new(), instance: Some(instance), client: None, last_resolved: None, focused_used: None };
        assert_eq!(link.call(Method::CloseTab, json!({ "tabId": "t1" })).unwrap_err(), "Access is denied.");
        assert_eq!(calls.load(Ordering::SeqCst), 1, "sent once");
        assert_eq!(link.call(Method::Save, json!({ "tabId": "t1" })).unwrap_err(), "Access is denied.", "the connection stays usable");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    /// An app without resolveTab: it answers it with the code unknownMethod, as for every
    /// method it does not know, and refuses save as off in the agent permissions.
    struct NoResolveTab;

    impl Handler for NoResolveTab {
        fn handle(&self, method: Method, _params: Map<String, Value>) -> Result<Value, ShellError> {
            match method {
                Method::ListTabs => Ok(json!({ "tabs": [{ "tabId": "t1", "path": "" }], "activeTabId": "t1" })),
                Method::Save => Err(ShellError::new(ErrorKind::PermissionDenied, "'save' is turned off.")),
                other => Err(ShellError::new(ErrorKind::UnknownMethod, format!("Unknown method \"{}\".", other.name()))),
            }
        }
    }

    /// The code of an app's error reaches zblock's output, and the next call clears it. An
    /// unknownMethod for resolveTab makes zblock find the tab in the tab list, with no code left.
    #[test]
    fn the_code_of_an_error_is_kept_until_the_next_call() {
        let instance = format!("zblock-link-code-{}", std::process::id());
        let server = ControlServer::try_bind(Some(&instance)).unwrap().expect("the test channel");
        server.start(Arc::new(NoResolveTab));
        let mut link = AppLink { folder: PathBuf::new(), instance: Some(instance), client: None, last_resolved: None, focused_used: None };
        assert_eq!(link.call(Method::Save, json!({ "tabId": "t1" })).unwrap_err(), "'save' is turned off.");
        assert_eq!(last_code().as_deref(), Some("permissionDenied"));
        assert!(denied());
        assert_eq!(link.resolve_tab(None, None, false).unwrap(), "t1", "the tab list found the focused tab");
        assert_eq!(last_code(), None, "the fallback leaves no code behind");
        assert!(!denied());
        assert_eq!(link.call(Method::Rename, json!({})).unwrap_err(), "Unknown method \"rename\".");
        assert_eq!(last_code().as_deref(), Some("unknownMethod"));
        assert_eq!(link.resolve_tab(None, Some("c:/no/such.md"), false).unwrap_err(), format!("No tab is open for {}.", full_path("c:/no/such.md")));
        assert_eq!(last_code().as_deref(), Some("noSuchTab"), "a check of zblock's own has its kind's code");
    }

    /// An app that reads a request and ends the connection without an answer, once per
    /// method: the handler panics, so its connection thread drops the stream.
    struct DiesOnce(Arc<std::sync::Mutex<Vec<String>>>);

    impl Handler for DiesOnce {
        fn handle(&self, method: Method, _params: Map<String, Value>) -> Result<Value, ShellError> {
            let method = method.name();
            let mut seen = self.0.locked();
            let first = !seen.iter().any(|m| m == method);
            seen.push(method.to_owned());
            drop(seen);
            if first {
                panic!("test: the app ends the connection during {method}");
            }
            Ok(json!({ "tabs": [] }))
        }
    }

    /// A lost connection: a call that changes something is sent once and says that it
    /// may have run, and a call that reads is sent again on a new connection.
    #[test]
    fn a_lost_connection_retries_a_read_but_not_a_change() {
        let instance = format!("zblock-link-lost-{}", std::process::id());
        let server = ControlServer::try_bind(Some(&instance)).unwrap().expect("the test channel");
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        server.start(Arc::new(DiesOnce(seen.clone())));
        let mut link = AppLink { folder: PathBuf::new(), instance: Some(instance), client: None, last_resolved: None, focused_used: None };
        let error = link.call(Method::CloseTab, json!({ "tabId": "t1" })).unwrap_err();
        assert_eq!(error, lost_text(Method::CloseTab, &json!({})));
        assert_eq!(*seen.locked(), ["closeTab"], "the close went out once");
        assert_eq!(link.call(Method::ListTabs, json!({})).unwrap(), json!({ "tabs": [] }), "the read came through on the second send");
        assert_eq!(*seen.locked(), ["closeTab", "listTabs", "listTabs"]);
    }

    /// Every method and editor op: whether zblock sends it again after a lost connection.
    #[test]
    fn golden_retry_rule() {
        let methods = [
            "ping", "resolveTab", "listTabs", "getSettings", "open", "new", "focusTab", "save", "closeTab", "rename", "setTheme",
            "setContentWidth", "setViewMode", "window", "updateSettings",
        ];
        let ops = ["read", "outline", "getSelection", "replace", "insert", "setText", "scrollTo", "setSelection", "flush"];
        // The golden covers every method an agent can call (the test hooks are none), with
        // editor once for each op.
        let mut all: Vec<&str> = Method::ALL.iter().filter(|m| !matches!(m, Method::Debug | Method::Editor)).map(|m| m.name()).collect();
        let mut listed = methods.to_vec();
        all.sort_unstable();
        listed.sort_unstable();
        assert_eq!(listed, all);
        assert_eq!(ops.to_vec(), EditorOp::ALL.iter().map(|o| o.name()).collect::<Vec<_>>());
        let mut rule = serde_json::Map::new();
        for method in methods {
            rule.insert(method.to_owned(), json!(reads_only(Method::parse(method).unwrap(), &json!({}))));
        }
        for op in ops {
            rule.insert(format!("editor {op}"), json!(reads_only(Method::Editor, &json!({ "op": op }))));
        }
        let golden = json!({ "sentAgain": rule, "lostText": lost_text(Method::Editor, &json!({ "op": "insert" })) });
        zettelblock_core::testing::assert_golden(env!("CARGO_MANIFEST_DIR"), "retry_rule.json", &zettelblock_core::testing::golden_json(&golden));
    }

    #[test]
    fn only_calls_that_read_are_sent_again_after_a_lost_connection() {
        for (method, op) in [("listTabs", None), ("resolveTab", None), ("getSettings", None), ("editor", Some("read")), ("editor", Some("getSelection")), ("editor", Some("outline"))] {
            assert!(reads_only(Method::parse(method).unwrap(), &json!({ "op": op })), "{method} {op:?}");
        }
        for (method, op) in [("closeTab", None), ("save", None), ("new", None), ("open", None), ("rename", None), ("updateSettings", None), ("editor", Some("insert")), ("editor", Some("replace")), ("editor", Some("setText")), ("editor", Some("flush"))] {
            assert!(!reads_only(Method::parse(method).unwrap(), &json!({ "op": op })), "{method} {op:?}");
        }
        assert_eq!(lost_text(Method::Editor, &json!({ "op": "insert" })), "Zettelblock closed the connection during editor insert, so it may have run. Check the result before you try again.");
    }
}
