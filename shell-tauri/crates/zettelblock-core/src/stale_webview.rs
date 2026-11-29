//! Web view processes that an earlier start of the app left behind and that hang
//! (ARCHITECTURE.md 18.3.4).
//!
//! On Windows the page runs in WebView2, whose processes (`msedgewebview2.exe`: the browser
//! process and its renderer, GPU, utility and crash handler processes) keep the web view's data
//! folder while they run. A new web view of the same folder waits for them. After a normal quit
//! they close by themselves within seconds, and the new window waits that long. After a crash or
//! a kill they can hang, and then the new window stays empty for as long as they do.
//!
//! This module decides which processes hang, from two tables of the running processes taken a
//! few seconds apart. It only reads the tables, so the rules are tested on any system. A process
//! is a leftover only when all of these hold:
//! - its program is `msedgewebview2.exe`,
//! - its `--user-data-dir` is exactly the app's own web view folder,
//! - the process that started its web view (the parent of its browser process) has ended,
//!   and is not this app.
//!
//! A parent counts as running when its id is in the same table and it did not start after the
//! child: the system gives the id of an ended process to new ones, and such a new process is
//! always younger than the child. So the web view of another app, of another copy of this app
//! (with its own folder), of a copy of this app that still runs or is still shutting down, and
//! this app's own new web view are never leftovers.
//!
//! Leftovers hang when both tables hold the same ones (by id and start time) and none of them used
//! processor time in between. A web view that closes after a quit loses processes and uses
//! processor time while it does, so it does not hang. The caller asks only when this start is
//! the only running copy of the app, and only while its own page is still not ready.
//!
//! Ending these processes loses no user data: the page keeps no state in the web view, and the
//! text of the tabs lives in the app's own files.
//!
//! A start whose web view could not be created (ARCHITECTURE.md 18.3.8) can leave web view
//! processes of its own that wait for good and hold the folder. [`own_web_view`] names them, so
//! that start ends them before it exits. It takes only this app's own children, never a web view
//! of an earlier start.

use std::collections::{HashMap, HashSet};
use std::path::Path;

/// The program of every WebView2 process.
pub const WEBVIEW_PROGRAM: &str = "msedgewebview2.exe";

/// The folder inside a web view's data directory where WebView2 keeps its data, and which its
/// processes name in `--user-data-dir`.
pub const USER_DATA_SUBFOLDER: &str = "EBWebView";

/// One running process, as the system lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Process {
    pub pid: u32,
    pub parent: u32,
    /// When the process started, in any unit that grows with time. Only compared.
    pub start: u64,
    /// The processor time it has used so far, kernel and user, when it could be read. Only
    /// compared.
    pub cpu: Option<u64>,
    /// The file name of its program, for example `msedgewebview2.exe`.
    pub program: String,
    /// Its command line, when it could be read. Read only for WebView2 processes.
    pub command_line: Option<String>,
}

/// A process to end.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Leftover {
    pub pid: u32,
    /// Its start time from the table, so the caller can check that the id still names it.
    pub start: u64,
    /// Its `--type`, or `browser` for the browser process. For the log.
    pub kind: String,
}

/// The leftovers that hang: those of `after`, browser processes first, when `before` (taken a
/// few seconds earlier) held the same ones and none of them used processor time in between.
/// Empty otherwise, and empty unless `only_running_copy`. `own_pid` is this app's process, whose
/// own web view is never a leftover.
pub fn hanging(only_running_copy: bool, own_pid: u32, before: &[Process], after: &[Process], user_data_folder: &Path) -> Vec<Leftover> {
    let now = leftovers(only_running_copy, own_pid, after, user_data_folder);
    let earlier = leftovers(only_running_copy, own_pid, before, user_data_folder);
    let ids = |list: &[Leftover]| list.iter().map(|l| (l.pid, l.start)).collect::<HashSet<_>>();
    if now.is_empty() || ids(&now) != ids(&earlier) {
        return Vec::new();
    }
    let cpu = |table: &[Process], l: &Leftover| table.iter().find(|p| p.pid == l.pid && p.start == l.start).and_then(|p| p.cpu);
    let idle = now.iter().all(|l| matches!((cpu(before, l), cpu(after, l)), (Some(a), Some(b)) if b <= a));
    if idle { now } else { Vec::new() }
}

/// Opens every hanging process for its end, or none. `open` gives the opened process, or None
/// when it cannot be opened, is another process now, or is already ending. Then the
/// first such process comes back as the error, and the caller ends nothing: a web view of which
/// only some processes end keeps its folder in use, and the new web view cannot start.
pub fn open_all<T>(hung: &[Leftover], mut open: impl FnMut(&Leftover) -> Option<T>) -> Result<Vec<T>, &Leftover> {
    hung.iter().map(|leftover| open(leftover).ok_or(leftover)).collect()
}

/// The web view processes of `user_data_folder` (the web view's data directory with
/// [`USER_DATA_SUBFOLDER`]) whose app has ended, browser processes first. Whether they
/// hang is for [`hanging`].
pub fn leftovers(only_running_copy: bool, own_pid: u32, processes: &[Process], user_data_folder: &Path) -> Vec<Leftover> {
    if !only_running_copy {
        return Vec::new();
    }
    let of_ours = web_view_of(user_data_folder);
    let by_pid: HashMap<u32, &Process> = processes.iter().map(|p| (p.pid, p)).collect();
    in_order(processes.iter().filter(|p| of_ours(p)).filter(|p| !host_runs(p, own_pid, &by_pid, &of_ours)))
}

/// This app's own web view processes of `user_data_folder`, browser processes first: those whose
/// top web view process is a child of `own_pid` and started after it. The web view of an earlier
/// start, of another app or of another folder is never among them, and none is when this app is
/// not in the table.
pub fn own_web_view(own_pid: u32, processes: &[Process], user_data_folder: &Path) -> Vec<Leftover> {
    let of_ours = web_view_of(user_data_folder);
    let by_pid: HashMap<u32, &Process> = processes.iter().map(|p| (p.pid, p)).collect();
    let Some(own) = by_pid.get(&own_pid) else { return Vec::new() };
    in_order(processes.iter().filter(|p| of_ours(p)).filter(|p| {
        let top = top_of(p, &by_pid, &of_ours);
        // A process whose parent id is this app's, but which is older than this app, was started
        // by an ended process that had the same id.
        top.parent == own_pid && own.start <= top.start
    }))
}

/// Whether a process is a WebView2 process of `user_data_folder`.
fn web_view_of(user_data_folder: &Path) -> impl Fn(&Process) -> bool {
    let ours = folder_key(&user_data_folder.to_string_lossy());
    move |p: &Process| {
        p.program.eq_ignore_ascii_case(WEBVIEW_PROGRAM) && p.command_line.as_deref().and_then(user_data_dir).is_some_and(|dir| folder_key(&dir) == ours)
    }
}

/// The processes to end, browser processes first: their other processes usually end with them.
fn in_order<'a>(processes: impl Iterator<Item = &'a Process>) -> Vec<Leftover> {
    let mut found: Vec<(bool, Leftover)> = processes
        .map(|p| {
            let kind = p.command_line.as_deref().and_then(process_type);
            (kind.is_none(), Leftover { pid: p.pid, start: p.start, kind: kind.unwrap_or("browser").to_owned() })
        })
        .collect();
    found.sort_by_key(|(browser, l)| (!*browser, l.pid));
    found.into_iter().map(|(_, l)| l).collect()
}

/// The top process of a web view: walks up through the web view's own processes, as long as each
/// parent is in the table and not younger than its child.
fn top_of<'a>(process: &'a Process, by_pid: &HashMap<u32, &'a Process>, of_ours: &impl Fn(&Process) -> bool) -> &'a Process {
    let mut current = process;
    let mut seen = HashSet::new();
    while seen.insert(current.pid) {
        match by_pid.get(&current.parent) {
            Some(parent) if current.parent != current.pid && parent.start <= current.start && of_ours(parent) => current = parent,
            _ => break,
        }
    }
    current
}

/// Whether the process that started this web view still runs, or is this app. Walks up through
/// the web view's own processes to its top one, and asks for that one's parent.
fn host_runs(process: &Process, own_pid: u32, by_pid: &HashMap<u32, &Process>, of_ours: &impl Fn(&Process) -> bool) -> bool {
    let mut current = process;
    let mut seen = HashSet::new();
    loop {
        if !seen.insert(current.pid) || current.parent == own_pid {
            // A loop of ids (the table changed while it was read), or this app's own web view.
            return true;
        }
        let parent = match by_pid.get(&current.parent) {
            Some(parent) if current.parent != 0 && current.parent != current.pid && parent.start <= current.start => *parent,
            // Gone, or the id now belongs to a younger process.
            _ => return false,
        };
        if of_ours(parent) {
            current = parent;
        } else {
            return true;
        }
    }
}

/// The value of `--user-data-dir` in a command line, in either form: `--user-data-dir=<dir>`
/// or `--user-data-dir <dir>`.
pub fn user_data_dir(command_line: &str) -> Option<String> {
    let args = split_command_line(command_line);
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if let Some(value) = arg.strip_prefix("--user-data-dir=") {
            return Some(value.to_owned());
        }
        if arg == "--user-data-dir" {
            return iter.next().cloned();
        }
    }
    None
}

/// The `--type` of a WebView2 process (renderer, gpu-process, utility, crashpad-handler), or
/// None for its browser process.
pub fn process_type(command_line: &str) -> Option<&str> {
    command_line.split_whitespace().find_map(|arg| arg.trim_matches('"').strip_prefix("--type="))
}

/// The arguments of a Windows command line, by the rules of the C runtime: white space
/// separates arguments outside quotes, quotes group and are removed, and backslashes are
/// literal unless they come before a quote.
fn split_command_line(line: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut in_arg = false;
    let mut quoted = false;
    let mut backslashes = 0usize;
    for c in line.chars() {
        match c {
            '\\' => {
                backslashes += 1;
                in_arg = true;
            }
            '"' => {
                current.extend(std::iter::repeat_n('\\', backslashes / 2));
                if backslashes % 2 == 1 {
                    current.push('"');
                } else {
                    quoted = !quoted;
                }
                backslashes = 0;
                in_arg = true;
            }
            c if c.is_whitespace() && !quoted => {
                current.extend(std::iter::repeat_n('\\', backslashes));
                backslashes = 0;
                if in_arg {
                    args.push(std::mem::take(&mut current));
                    in_arg = false;
                }
            }
            c => {
                current.extend(std::iter::repeat_n('\\', backslashes));
                backslashes = 0;
                current.push(c);
                in_arg = true;
            }
        }
    }
    current.extend(std::iter::repeat_n('\\', backslashes));
    if in_arg {
        args.push(current);
    }
    args
}

/// A folder in one form for comparing, by the rules of Windows paths: one separator, no
/// `\\?\` or `\\.\` prefix, no trailing separator, and no case.
fn folder_key(path: &str) -> String {
    let path = path.replace('/', "\\");
    let path = if let Some(rest) = path.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{rest}")
    } else if let Some(rest) = path.strip_prefix("\\\\?\\").or_else(|| path.strip_prefix("\\\\.\\")) {
        rest.to_owned()
    } else {
        path
    };
    path.trim_end_matches('\\').to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    const OURS: &str = r"C:\Users\A\AppData\Local\app.zettelblock\instances\x\EBWebView";
    const HOST: u32 = 100;
    /// This app, in the tests: an id that no other test process has.
    const ME: u32 = 900;

    fn proc(pid: u32, parent: u32, start: u64, program: &str, command_line: &str) -> Process {
        Process { pid, parent, start, cpu: Some(7), program: program.into(), command_line: Some(command_line.into()) }
    }

    fn webview(pid: u32, parent: u32, start: u64, folder: &str, kind: Option<&str>) -> Process {
        let kind = kind.map(|k| format!(" --type={k}")).unwrap_or_default();
        proc(pid, parent, start, WEBVIEW_PROGRAM, &format!("\"C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\msedgewebview2.exe\"{kind} --user-data-dir=\"{folder}\" --embedded-browser-webview=1"))
    }

    /// A web view of `folder` started by `host`: a browser process and its renderer and crash
    /// handler, started at 10, 11 and 12.
    fn tree(host: u32, base: u32, folder: &str) -> Vec<Process> {
        vec![
            webview(base, host, 10, folder, None),
            webview(base + 1, base, 11, folder, Some("renderer")),
            webview(base + 2, base, 12, folder, Some("crashpad-handler")),
        ]
    }

    fn app(pid: u32, start: u64) -> Process {
        proc(pid, 1, start, "zettelblock.exe", "zettelblock.exe")
    }

    fn pids(found: &[Leftover]) -> Vec<u32> {
        found.iter().map(|l| l.pid).collect()
    }

    fn ours() -> &'static Path {
        Path::new(OURS)
    }

    fn found(table: &[Process]) -> Vec<u32> {
        pids(&leftovers(true, ME, table, ours()))
    }

    fn own(table: &[Process]) -> Vec<u32> {
        pids(&own_web_view(ME, table, ours()))
    }

    #[test]
    fn this_apps_own_web_view_is_its_own_browser_process_first() {
        let mut table = tree(ME, 300, OURS);
        table.reverse();
        table.push(app(ME, 5));
        let found = own_web_view(ME, &table, ours());
        assert_eq!(pids(&found), [300, 301, 302]);
        assert_eq!(found[0].kind, "browser");
        // Not when this app is not in the table, as nothing then shows that the web view is younger.
        assert!(own(&tree(ME, 300, OURS)).is_empty());
    }

    #[test]
    fn the_web_view_of_an_earlier_start_is_never_this_apps_own() {
        // The folder in use: an earlier start's web view of the same folder, whose app has ended or
        // still runs, beside this start's own.
        let mut table = tree(HOST, 200, OURS);
        table.extend(tree(ME, 300, OURS));
        table.push(app(ME, 5));
        assert_eq!(own(&table), [300, 301, 302]);
        table.push(app(HOST, 1));
        assert_eq!(own(&table), [300, 301, 302]);
    }

    #[test]
    fn another_folder_or_program_is_never_this_apps_own() {
        let mut table = tree(ME, 300, r"C:\Users\A\AppData\Local\app.zettelblock\instances\y\EBWebView");
        table.push(proc(310, ME, 20, "other.exe", &format!("other.exe --user-data-dir=\"{OURS}\"")));
        table.push(app(ME, 5));
        assert!(own(&table).is_empty());
    }

    #[test]
    fn a_web_view_older_than_this_app_is_not_its_own() {
        // Its parent had this app's id, but ended before this app started and got the id.
        let mut table = tree(ME, 300, OURS);
        table.push(app(ME, 50));
        assert!(own(&table).is_empty());
    }

    #[test]
    fn the_web_view_of_an_ended_app_is_a_leftover_browser_process_first() {
        let mut table = tree(HOST, 200, OURS);
        table.reverse();
        let found = leftovers(true, ME, &table, ours());
        assert_eq!(pids(&found), [200, 201, 202]);
        assert_eq!(found[0].kind, "browser");
        assert_eq!(found[1].kind, "renderer");
    }

    #[test]
    fn nothing_when_another_copy_of_the_app_may_still_run() {
        assert!(leftovers(false, ME, &tree(HOST, 200, OURS), ours()).is_empty());
        let table = tree(HOST, 200, OURS);
        assert!(hanging(false, ME, &table, &table, ours()).is_empty());
    }

    #[test]
    fn the_web_view_of_an_app_that_runs_is_left_alone() {
        // A second window of a running app: its host process runs, so its web view is not a
        // leftover, whatever its folder.
        let mut table = tree(HOST, 200, OURS);
        table.push(app(HOST, 5));
        assert!(found(&table).is_empty());
    }

    #[test]
    fn an_earlier_copy_that_is_still_shutting_down_keeps_its_web_view() {
        // It has given up the control channel, so this start runs, but it still saves. This start
        // (ME) is in the table too.
        let mut table = tree(HOST, 200, OURS);
        table.push(app(HOST, 5));
        table.push(app(ME, 40));
        assert!(found(&table).is_empty());
    }

    #[test]
    fn this_apps_own_new_web_view_is_never_a_leftover() {
        // The web view that this start creates has the same folder, and its browser process is a
        // child of this app. Also with this app missing from the table, as when it was read before.
        let mut table = tree(ME, 300, OURS);
        assert!(found(&table).is_empty());
        table.push(app(ME, 5));
        assert!(found(&table).is_empty());
        assert!(hanging(true, ME, &table, &table, ours()).is_empty());
    }

    #[test]
    fn a_host_id_that_a_younger_process_got_does_not_count_as_running() {
        let mut table = tree(HOST, 200, OURS);
        table.push(app(HOST, 50));
        assert_eq!(found(&table), [200, 201, 202]);
    }

    #[test]
    fn a_renderer_whose_browser_process_is_gone_is_a_leftover() {
        let table = vec![webview(201, 200, 11, OURS, Some("renderer")), app(HOST, 5)];
        assert_eq!(found(&table), [201]);
        // Also when the id of its browser process now belongs to a younger process.
        let table = vec![webview(201, 200, 11, OURS, Some("renderer")), app(200, 60)];
        assert_eq!(found(&table), [201]);
    }

    #[test]
    fn the_web_view_of_another_folder_is_left_alone() {
        let other_instance = r"C:\Users\A\AppData\Local\app.zettelblock\instances\other\EBWebView";
        let installed_app = r"C:\Users\A\AppData\Local\app.zettelblock\EBWebView";
        let other_program = r"C:\Users\A\AppData\Local\Packages\Some.App_1\LocalState\EBWebView";
        let like_ours = [
            r"C:\Users\A\AppData\Local\app.zettelblock\instances\x2\EBWebView",
            r"C:\Users\A\AppData\Local\app.zettelblock\instances\x\EBWebView2",
            r"C:\Users\A\AppData\Local\app.zettelblock\instances\x",
            r"C:\Users\A\AppData\Local\app.zettelblock\instances\x\EBWebView\Default",
        ];
        for (n, folder) in [other_instance, installed_app, other_program].into_iter().chain(like_ours).enumerate() {
            let table = tree(HOST, 200 + 10 * n as u32, folder);
            assert!(found(&table).is_empty(), "{folder}");
        }
        // The installed app, when this start is the installed app: an instance's web view stays.
        let table = tree(HOST, 200, OURS);
        assert!(leftovers(true, ME, &table, Path::new(installed_app)).is_empty());
    }

    #[test]
    fn another_program_with_the_same_argument_is_left_alone() {
        let table = vec![proc(200, HOST, 10, "chrome.exe", &format!("chrome.exe --user-data-dir=\"{OURS}\""))];
        assert!(found(&table).is_empty());
        let unread = Process { command_line: None, ..webview(201, HOST, 10, OURS, None) };
        assert!(found(&[unread]).is_empty(), "a command line that could not be read");
    }

    #[test]
    fn leftovers_hang_only_when_unchanged_and_idle_between_the_two_tables() {
        let before = tree(HOST, 200, OURS);
        assert_eq!(pids(&hanging(true, ME, &before, &before, ours())), [200, 201, 202], "the same ones, no processor time");
        // A web view that closes: it loses a process.
        let after: Vec<Process> = before.iter().filter(|p| p.pid != 201).cloned().collect();
        assert!(hanging(true, ME, &before, &after, ours()).is_empty(), "a process ended");
        // Or it still works.
        let mut after = before.clone();
        after[1].cpu = Some(8);
        assert!(hanging(true, ME, &before, &after, ours()).is_empty(), "a process used processor time");
        // Or it starts a process.
        let mut after = before.clone();
        after.push(webview(203, 200, 13, OURS, Some("utility")));
        assert!(hanging(true, ME, &before, &after, ours()).is_empty(), "a process started");
        // An id that a new process got in between is not the same process.
        let mut after = before.clone();
        after[2].start = 30;
        assert!(hanging(true, ME, &before, &after, ours()).is_empty(), "a process with a new start time");
        // A processor time that could not be read decides nothing.
        let mut after = before.clone();
        after[0].cpu = None;
        assert!(hanging(true, ME, &before, &after, ours()).is_empty(), "an unread processor time");
        assert!(hanging(true, ME, &[], &[], ours()).is_empty(), "nothing at all");
    }

    /// A web view whose GPU and renderer processes cannot be opened for their end, while the
    /// others can: none of them is opened, so none ends.
    #[test]
    fn a_web_view_of_which_some_processes_cannot_be_ended_is_left_whole() {
        let mut table = tree(HOST, 200, OURS);
        table.push(webview(203, 200, 13, OURS, Some("gpu-process")));
        table.push(webview(204, 200, 14, OURS, Some("utility")));
        let hung = hanging(true, ME, &table, &table, ours());
        assert_eq!(pids(&hung), [200, 201, 202, 203, 204]);
        let refused = |l: &Leftover| l.kind == "gpu-process" || l.kind == "renderer";
        let error = open_all(&hung, |l| (!refused(l)).then_some(l.pid)).unwrap_err();
        assert_eq!((error.pid, error.kind.as_str()), (201, "renderer"), "the first one that cannot be opened");
        // When every one can be opened, all of them are, browser process first.
        assert_eq!(open_all(&hung, |l| Some(l.pid)).unwrap(), [200, 201, 202, 203, 204]);
    }

    #[test]
    fn the_folder_matches_in_each_form_of_the_same_path() {
        let forms = [
            OURS.to_owned(),
            OURS.to_uppercase(),
            format!("{OURS}\\"),
            OURS.replace('\\', "/"),
            format!(r"\\?\{OURS}"),
            format!(r"\\.\{OURS}"),
        ];
        // Unquoted: in quotes, a trailing backslash would escape the closing quote.
        for (n, form) in forms.iter().enumerate() {
            let table = vec![proc(200 + n as u32, HOST, 10, WEBVIEW_PROGRAM, &format!("msedgewebview2.exe --user-data-dir={form} --x"))];
            assert_eq!(found(&table).len(), 1, "{form}");
        }
        assert_eq!(folder_key(r"\\?\UNC\server\share\EBWebView"), folder_key(r"\\server\share\EBWebView"));
    }

    #[test]
    fn the_argument_is_read_in_each_form() {
        let spaced = r"C:\Users\A B\AppData\Local\app.zettelblock\instances\x\EBWebView";
        assert_eq!(user_data_dir(&format!("a.exe --user-data-dir=\"{spaced}\" --x")).as_deref(), Some(spaced));
        assert_eq!(user_data_dir(&format!("a.exe \"--user-data-dir={spaced}\"")).as_deref(), Some(spaced));
        assert_eq!(user_data_dir(&format!("a.exe --user-data-dir \"{spaced}\" --x")).as_deref(), Some(spaced));
        assert_eq!(user_data_dir(&format!("a.exe --user-data-dir={OURS} --x")).as_deref(), Some(OURS));
        assert_eq!(user_data_dir("a.exe --type=renderer"), None);
        assert_eq!(user_data_dir("a.exe --user-data-dir"), None);
        assert_eq!(process_type("a.exe --type=gpu-process --x"), Some("gpu-process"));
        assert_eq!(process_type("a.exe --x"), None);
    }

    #[test]
    fn the_command_line_splits_as_the_c_runtime_does() {
        assert_eq!(split_command_line(r#"a "b c" d"#), ["a", "b c", "d"]);
        assert_eq!(split_command_line(r#"a\\b "c\"d" e\\"#), [r"a\\b", r#"c"d"#, r"e\\"]);
        assert_eq!(split_command_line(r#""C:\x\\" y"#), [r"C:\x\", "y"]);
        assert_eq!(split_command_line("  a   b  "), ["a", "b"]);
    }
}
