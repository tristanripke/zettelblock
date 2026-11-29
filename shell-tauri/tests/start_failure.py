"""A start whose window cannot get its web view shows a message and ends (ARCHITECTURE.md 18.3.8).

Windows, debug build. Two causes are made for real, for this test's app only:
- the WebView2 Runtime looks missing: WEBVIEW2_BROWSER_EXECUTABLE_FOLDER names an empty folder, which
  WebView2's loader then takes as the only place of the runtime.
- another cause: the user may not open the test instance's web view folder (a deny entry, removed
  at the end).
Each time the app must log the cause, show exactly one message box until it ends, titled
"Zettelblock", with no window of its own and with the catalog text of the cause in the instance's
language, end after the box's button is pressed with the exit code 101, and never panic. Every box
of the process is counted and answered, so a second box (such as one of the web view runtime's own)
fails the run. Only a release build of Tauri shows a box of its own for a missing runtime, so the
release checks run this script with ZB_START_FAILURE_BUILD=release. The script prints the program
it starts and its build time.
WebView2 can wait about a minute before it gives up on a browser that cannot start, so the script
waits up to 150 s for the box (ZB_START_FAILURE_WAIT sets another time), and then ends the web view
processes of the start that run on after a failed check. The app must end its own web view
processes before it exits, so none runs on, and a healthy copy of the app in an instance of its
own, which runs beside the failing starts, keeps its web view. ZB_START_FAILURE_BUILD=release starts the
release build in place of the debug build.

    npm run build (in web), then cargo build -p zettelblock-app
    python shell-tauri/tests/foreground_check.py python shell-tauri/tests/start_failure.py
"""
import ctypes
import json
import os
import subprocess
import sys
import tempfile
import threading
import time

if os.name != "nt":
    print("SKIP the web view is made to fail through WebView2, which is Windows only", flush=True)
    sys.exit(0)

from ctypes import wintypes  # noqa: E402

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

# WebView2 waits about a minute before it gives up on a browser that cannot start.
WAIT = float(os.environ.get("ZB_START_FAILURE_WAIT", "150"))
# The build to start: debug unless ZB_START_FAILURE_BUILD names another, such as release.
BUILD = os.environ.get("ZB_START_FAILURE_BUILD", "debug")

user32 = ctypes.WinDLL("user32", use_last_error=True)
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.EnumChildWindows.argtypes = [wintypes.HWND, ctypes.c_void_p, wintypes.LPARAM]
WM_COMMAND, IDOK = 0x0111, 1


def windows_of(pid):
    """The visible top-level windows of the process: (handle, class, title)."""
    found = []

    def each(hwnd, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            name, title = ctypes.create_unicode_buffer(64), ctypes.create_unicode_buffer(256)
            user32.GetClassNameW(hwnd, name, 64)
            user32.GetWindowTextW(hwnd, title, 256)
            found.append((hwnd, name.value, title.value))
        return True

    user32.EnumWindows(ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)(each), 0)
    return found


def box_texts(hwnd):
    """The names of the box's parts as UI Automation gives them, one per line. The system draws the
    box as a task dialog, whose text is in no child window of its own."""
    script = ("[Console]::OutputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName UIAutomationClient; "
              "Add-Type -AssemblyName UIAutomationTypes; "
              f"$box = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]{int(hwnd)}); "
              "$box.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) "
              "| ForEach-Object { $_.Current.Name }")
    out = subprocess.run(["powershell", "-NoProfile", "-Command", script], capture_output=True, text=True, encoding="utf-8",
                         errors="replace", timeout=60)
    return [line.strip() for line in out.stdout.splitlines() if line.strip()]


with open(os.path.join(zbtest.REPO, "publishing", "copy", "i18n", "en.json"), encoding="utf-8") as fh:
    EN = json.load(fh)
with open(os.path.join(zbtest.REPO, "publishing", "copy", "i18n", "de.json"), encoding="utf-8") as fh:
    DE = json.load(fh)
KEYS = {"RuntimeMissing": "native.start.could_not_start_webview2", "FolderInUse": "native.start.could_not_start_closing",
        "Other": "native.start.could_not_start"}


def run_case(label, language, cause, env_extra, prepare, cleanup=lambda instance: None):
    instance = zbtest.unique_instance("startfail")
    zbtest.remove_instance_folders(instance)
    # The web view's processes of the failed start, for the cleanup, also when the start itself fails.
    tree = {}
    try:
        os.makedirs(zbtest.config_folder(instance), exist_ok=True)
        with open(os.path.join(zbtest.config_folder(instance), "settings.json"), "w", encoding="utf-8") as fh:
            json.dump({"language": language}, fh)
        prepare(instance)
        env = zbtest.app_env(instance, dict(os.environ, **env_extra))
        proc = subprocess.Popen([zbtest.app_path(BUILD)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                text=True, encoding="utf-8", errors="replace", **zbtest.launch_options())
        log = []
        reader = threading.Thread(target=lambda: log.extend(proc.stderr), daemon=True)
        reader.start()
        # Every box the process shows until it ends, in order: (title, texts). Each is read and then
        # answered with its OK button, so a second box after the first shows here too.
        boxes, seen, others = [], set(), None
        started = time.perf_counter()
        while proc.poll() is None and time.perf_counter() - started < WAIT + 30:
            fresh = [(h, title) for h, cls, title in windows_of(proc.pid) if cls == "#32770" and h not in seen]
            if not fresh:
                time.sleep(0.05)
                continue
            if not boxes:
                print(f"{label}: the box after {time.perf_counter() - started:.1f} s", flush=True)
                # The web view's processes of the failed start, read while the app still runs.
                tree = zbtest.process_tree(proc.pid)
                # The app's own window. The system can put other windows into the process, such as
                # the indicator of the input language.
                others = [w for w in windows_of(proc.pid) if w[1] == "Tauri Window"]
            for hwnd, title in fresh:
                seen.add(hwnd)
                boxes.append((title, box_texts(hwnd)))
                user32.PostMessageW(hwnd, WM_COMMAND, IDOK, 0)
        shown = [f"{title}: {' | '.join(texts)[:160]}" for title, texts in boxes]
        check(f"{label}: exactly one box shows, titled Zettelblock", len(boxes) == 1 and boxes[0][0] == "Zettelblock",
              f"{len(boxes)} boxes: {shown}")
        check(f"{label}: the app has no window of its own", others == [], str(others))
        if boxes:
            want = (DE if language == "de" else EN)[KEYS[cause]]
            check(f"{label}: the box says the catalog text of its cause in its language", want in boxes[0][1], shown[0][:300])
        try:
            code = proc.wait(30)
        except subprocess.TimeoutExpired:
            proc.kill()
            code = None
        reader.join(5)
        text = "".join(log)
        check(f"{label}: the app ends after the button with the exit code 101", code == 101, str(code))
        # The app ends its own web view processes before it exits, so none of the start runs on.
        left = sorted(pid for pid, when in tree.items() if pid != proc.pid and zbtest.process_started(pid) == when)
        check(f"{label}: no process of the start runs on", not left, f"{left} of {sorted(tree)}")
        check(f"{label}: the log names the cause {cause}", f"could not get its web view ({cause})" in text, text[-300:])
        check(f"{label}: no panic", "panicked" not in text, text[-300:])
    finally:
        # A process of the start that runs on (a failed check above) ends here, so it holds no folder.
        for pid, when in tree.items():
            if zbtest.process_started(pid) == when:
                subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True)
        zbtest.wait_ended(tree, 15)
        cleanup(instance)
        zbtest.remove_instance_folders(instance)


program = zbtest.app_path(BUILD)
print(f"the program: {program}, built {time.strftime('%Y-%m-%d %H:%M', time.localtime(os.path.getmtime(program)))}", flush=True)
USER = os.environ.get("USERNAME", "")


def page_text(client, tab, timeout=60):
    """The text of the tab once it holds the beside file's heading, or "" when the page does not show
    it in time, so a page that does not answer is a failed check and not an error."""
    try:
        return zbtest.wait_text(client, tab, contains="# Beside", timeout=timeout)
    except RuntimeError:
        return ""


def deny_web_view_folder(instance):
    folder = zbtest.webview_folder(instance)
    os.makedirs(folder, exist_ok=True)
    subprocess.run(["icacls", folder, "/deny", f"{USER}:(OI)(CI)F"], capture_output=True, check=True)


def allow_web_view_folder(instance):
    folder = zbtest.webview_folder(instance)
    if os.path.isdir(folder):
        subprocess.run(["icacls", folder, "/remove:d", USER], capture_output=True)


# A healthy copy of the app, in an instance of its own, runs beside the failing starts: their end of
# their own web view must leave its web view alone.
work = zbtest.work_folder("startfail")
note = os.path.join(work, "beside.md")
with open(note, "w", encoding="utf-8") as fh:
    fh.write("# Beside\n")
with zbtest.app(zbtest.unique_instance("beside"), note, program=program, timeout=60) as (beside, client):
    zbtest.until(lambda: zbtest.tab_of(client, note) is not None, 30)
    tab = zbtest.tab_of(client, note)
    check("the app beside shows its file", tab is not None and "# Beside" in page_text(client, tab))
    beside_tree = zbtest.process_tree(beside.pid)
    empty = tempfile.mkdtemp(prefix="zb-no-webview2-")
    try:
        run_case("the runtime looks missing", "en", "RuntimeMissing", {"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER": empty}, lambda instance: None)
    finally:
        os.rmdir(empty)
    run_case("another cause, in German", "de", "Other", {}, deny_web_view_folder, allow_web_view_folder)
    gone = sorted(pid for pid, when in beside_tree.items() if zbtest.process_started(pid) != when)
    check("the app beside keeps every process of its web view", not gone, f"{gone} of {sorted(beside_tree)}")
    check("and its page still answers", "# Beside" in page_text(client, tab, 20))

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
