"""Shared parts of the app-level tests: the paths of the builds, the PASS and FAIL lines, waiting for a
condition, the control channel client, and starting the app under test in an instance of its own.

Each test script in this folder runs on its own (python <script>) and imports this module from its
own folder. tests/e2e.py imports it through its path.

The app under test always runs in a named instance (ZETTELBLOCK_INSTANCE): its own control channel,
settings and web view data, so a test never touches an installed Zettelblock. A test instance has a
name from unique_instance(), which starts with "zbtest-", and its folders (the settings and the web view
data) are deleted when the app stops. A folder that stays (a run that the system ended, or a web view
that held its folder too long) goes at the start of a later run (remove_ended_instances). The folders
of any other instance, a person's own one included, are never deleted here.

The app starts with ZETTELBLOCK_NO_FOCUS=1: its window opens without the keyboard focus and never
takes it, so typing in another window cannot reach a test document. ZB_TEST_FOCUS=1 turns that off,
for the checks that need a focused window. Run those only while nobody is typing.

The files of a test go into a work folder from work_folder(), in zb-tests in the temp folder. It
goes when the script ends, also after a failure. ZB_KEEP_WORK=1 keeps it for debugging and names it.
"""
import atexit
import json
import os
import re
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager

SHELL = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
REPO = os.path.dirname(SHELL)
EXE = ".exe" if os.name == "nt" else ""

# The names the app keeps as they are (settings.rs, clean_instance): letters, digits, '-' and '_', at
# most 32. A name the app would change would leave its settings in a folder this module does not know.
INSTANCE_NAME = re.compile(r"[A-Za-z0-9_-]{1,32}")
# Every name from unique_instance starts with this. Only the folders of such names are deleted, and of
# the fixed names below.
TEST_PREFIX = "zbtest-"
# Tests whose recorded output holds the instance name, so the name cannot change from run to run.
FIXED_TEST_INSTANCES = ("wiregolden",)


# Paths.

def target_dir():
    """The Cargo target folder: CARGO_TARGET_DIR, else shell-tauri/target."""
    return os.environ.get("CARGO_TARGET_DIR") or os.path.join(SHELL, "target")


def app_path(build="debug"):
    """The app program of a build in the target folder."""
    return os.path.join(target_dir(), build, "zettelblock" + EXE)


def zblock_path(build="debug"):
    """The zblock program of a build in the target folder."""
    return os.path.join(target_dir(), build, "zblock" + EXE)


def instance_name(name):
    """The name, when the app would use it unchanged. Anything else raises ValueError."""
    if not isinstance(name, str) or not INSTANCE_NAME.fullmatch(name):
        raise ValueError(f"not a test instance name: {name!r} (letters, digits, '-' and '_', 1 to 32)")
    return name


def unique_instance(prefix):
    """A test instance name for one run: TEST_PREFIX, the prefix (a name itself, not empty) and a number
    from the clock. Only such names have settings this module deletes. The run owns the name until it
    ends, and first the folders of the test instances of ended runs go (remove_ended_instances)."""
    name = instance_name(TEST_PREFIX + instance_name(prefix) + str(int(time.time()) % 100000))
    _own_instance(name)
    remove_ended_instances()
    return name


def is_test_instance(name):
    """True for a name that starts with TEST_PREFIX and has more after it."""
    return isinstance(name, str) and bool(INSTANCE_NAME.fullmatch(name)) and name.startswith(TEST_PREFIX) and len(name) > len(TEST_PREFIX)


def config_folder(instance):
    """The settings folder of an instance, where the app keeps it on this system."""
    name = instance_name(instance)
    if os.name == "nt":
        base = os.environ.get("APPDATA") or os.path.expanduser("~/AppData/Roaming")
    elif sys.platform == "darwin":
        base = os.path.expanduser("~/Library/Application Support")
    else:
        base = os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")
    folder = ("zettelblock-" if sys.platform.startswith("linux") else "Zettelblock-") + name
    return os.path.join(base, folder)


def webview_folder(instance):
    """The web view data of an instance: instances/<instance> in the app's local data folder (the
    identifier app.zettelblock), where the app keeps it on this system."""
    name = instance_name(instance)
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~/AppData/Local")
    elif sys.platform == "darwin":
        base = os.path.expanduser("~/Library/Application Support")
    else:
        base = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
    return os.path.join(base, "app.zettelblock", "instances", name)


def instance_folders(instance):
    """Every folder an instance owns: its settings and its web view data."""
    return [config_folder(instance), webview_folder(instance)]


# The folders of ended test instances.

def _owners_folder():
    """Where a run records the test instances it owns: one empty file <instance>.<pid> for each."""
    return os.path.join(work_root(), "instances")


def _own_instance(name):
    """Records that this run owns the instance, so no other run removes its folders before its app
    opens its channel. The record goes when the run ends."""
    folder = _owners_folder()
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f"{name}.{os.getpid()}")
    with open(path, "w"):
        pass
    atexit.register(_forget, path)


def _forget(path):
    try:
        os.remove(path)
    except OSError:
        pass


def _owned_instances():
    """The instances that a run that still runs owns. The records of ended runs go."""
    owned = set()
    try:
        entries = os.listdir(_owners_folder())
    except OSError:
        return owned
    for entry in entries:
        name, _, pid = entry.rpartition(".")
        if pid.isdigit() and (int(pid) == os.getpid() or process_runs(int(pid))):
            owned.add(name)
        else:
            _forget(os.path.join(_owners_folder(), entry))
    return owned


def channel_path(instance):
    """The control channel of an instance: its named pipe on Windows, its Unix socket elsewhere."""
    name = instance_name(instance)
    if os.name == "nt":
        return r"\\.\pipe\Zettelblock.Control." + os.environ.get("USERNAME", "") + "." + name
    if sys.platform == "darwin":
        base = os.path.join(os.environ.get("TMPDIR", "/tmp"), "zettelblock")
    else:
        runtime = os.environ.get("XDG_RUNTIME_DIR")
        base = os.path.join(runtime, "zettelblock") if runtime else f"/tmp/zettelblock-{os.getuid()}"
    return os.path.join(base, f"control-{name}.sock")


def _open_channels(instances):
    """The instances whose app has its control channel open, read without connecting to it. On
    Windows from the list of named pipes, elsewhere from the socket file, which a crashed app can
    leave: then the instance counts as running, and its folders stay."""
    if os.name == "nt":
        try:
            pipes = {p.lower() for p in os.listdir("\\\\.\\pipe\\")}
        except OSError:
            return set(instances)
        return {i for i in instances if os.path.basename(channel_path(i)).lower() in pipes}
    return {i for i in instances if os.path.exists(channel_path(i))}


WEBVIEW_PROGRAM = "msedgewebview2.exe"


def webview_processes():
    """The WebView2 processes of this user as [(pid, command line)], or None when the list cannot be
    read. Empty on a system without WebView2. A list that does not read is None, never a list with a
    letter lost, so a folder is never judged on a path that lost a letter."""
    if os.name != "nt":
        return []
    rows = powershell_json(f"Get-CimInstance Win32_Process -Filter 'Name=''{WEBVIEW_PROGRAM}''' | "
                           "Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress")
    if rows is None:
        return None
    rows = [rows] if isinstance(rows, dict) else rows
    return [(r["ProcessId"], r.get("CommandLine") or "") for r in rows]


def powershell_json(script, timeout=60):
    """What a Windows PowerShell script writes as JSON, or None when it fails, takes longer than
    timeout seconds, or writes what does not read as JSON. A command line or a path can hold any
    letter, so the script writes UTF-8 and the output is read as UTF-8. An empty output is []."""
    try:
        out = subprocess.run(["powershell", "-NoProfile", "-Command", "[Console]::OutputEncoding = [Text.Encoding]::UTF8; " + script],
                             capture_output=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return read_json_output(out.returncode, out.stdout)


def read_json_output(code, output):
    """The JSON of a command's exit code and output bytes, as powershell_json reads it."""
    if code != 0 or output is None:
        return None
    try:
        text = output.decode("utf-8")
    except UnicodeDecodeError:
        return None
    if not text.strip():
        return []
    try:
        return json.loads(text)
    except ValueError:
        return None


def user_data_dir(command_line):
    """The --user-data-dir of a WebView2 command line, or None."""
    m = re.search(r'--user-data-dir=(?:"([^"]+)"|(\S+))', command_line or "")
    return (m.group(1) or m.group(2)) if m else None


def _folder_key(path):
    """A path in one form for comparing: no \\\\?\\ prefix, one kind of separator, the system's case."""
    if path.startswith("\\\\?\\"):
        path = path[4:]
    return os.path.normcase(os.path.normpath(path))


def instance_of_web_view(path, instances_root):
    """The instance whose web view folder holds path, when path is inside instances_root, else None."""
    if not path:
        return None
    key, root = _folder_key(path), _folder_key(instances_root)
    if not key.startswith(root + os.sep):
        return None
    return key[len(root) + 1:].split(os.sep)[0] or None


def _is_link(entry):
    """True for a symbolic link, a junction, or any other reparse point on Windows."""
    if entry.is_symlink() or getattr(entry, "is_junction", lambda: False)():
        return True
    try:
        attributes = getattr(entry.stat(follow_symlinks=False), "st_file_attributes", 0)
    except OSError:
        return True
    return bool(attributes & 0x400)  # FILE_ATTRIBUTE_REPARSE_POINT


def webview_processes_of(processes, instance):
    """The ids of the WebView2 processes of the list [(pid, command line)] whose --user-data-dir is
    inside the web view folder of a test instance. A process of any other folder is never among them:
    the installed app's, another instance's, another app's. A name that is not a test instance's
    raises ValueError."""
    if not is_test_instance(instance):
        raise ValueError(f"not a test instance: {instance!r}")
    instances_root = os.path.dirname(webview_folder(instance))
    return [pid for pid, line in processes if instance_of_web_view(user_data_dir(line), instances_root) == instance]


def end_instance_web_view(instance):
    """Ends the WebView2 processes of a test instance that still run after its app has ended, each
    only while its id names the process that was listed (the same start time), as the app's own hang
    check does. Returns the ids it ended."""
    listed = {pid: process_started(pid) for pid in webview_processes_of(webview_processes() or [], instance)}
    ended = []
    for pid, when in listed.items():
        if when is not None and process_started(pid) == when:
            subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True)
            ended.append(pid)
    if ended:
        until(lambda: all(process_started(pid) != listed[pid] for pid in ended), 10, 0.1)
    return ended


def _instance_listing():
    """(path, instance or None, is a link) for each entry of the two folders that hold the folders of
    instances: the settings (a prefix and the name) and the web view data (the name). A link or a
    junction is never an instance's own folder."""
    settings_root, settings_name = os.path.split(config_folder("x"))
    places = ((settings_root, settings_name[:-1]), (os.path.dirname(webview_folder("x")), ""))
    listing = []
    for parent, prefix in places:
        try:
            entries = list(os.scandir(parent))
        except OSError:
            continue
        for entry in entries:
            link = _is_link(entry)
            own = not link and entry.is_dir(follow_symlinks=False) and entry.name.startswith(prefix)
            listing.append((entry.path, entry.name[len(prefix):] if own else None, link))
    return listing


def test_instance_folders():
    """{path: instance} of the folders of test instances that exist now, links left out."""
    return {path: instance for path, instance, link in _instance_listing() if instance and not link and is_test_instance(instance)}


def ended_instance_folders(listing, busy):
    """The folders of the listing (from _instance_listing) that may go: those of a test instance
    (a name from unique_instance) that is not busy, never a link. Every other name stays: the
    person's own instance, dev, the fixed test names, and older names without the prefix."""
    return [path for path, instance, link in listing if instance and not link and is_test_instance(instance) and instance not in busy]


def remove_ended_instances():
    """Removes the folders of test instances that no run uses any more: the run that took the name
    has ended, the app has no open control channel, and no WebView2 process names the instance's web
    view folder. Only in the two folders where the app keeps its instances, and never through a link.
    When the WebView2 processes cannot be listed, nothing goes. A folder that a process still holds
    stays, and goes at a later run."""
    listing = _instance_listing()
    candidates = {instance for _, instance, link in listing if instance and not link and is_test_instance(instance)}
    if not candidates:
        return
    busy = _owned_instances()
    busy |= _open_channels(candidates - busy)
    if candidates - busy:
        processes = webview_processes()
        if processes is None:
            return
        instances_root = os.path.dirname(webview_folder("x"))
        busy |= {instance_of_web_view(user_data_dir(line), instances_root) for _, line in processes}
    for path in ended_instance_folders(listing, busy):
        _rmtree(path)


def remove_instance_folders(instance, wait=15.0):
    """Deletes the folders of a test instance (a name from unique_instance). Any other name raises
    ValueError: the folders of a person's own instance, or of a fixed name such as one a developer
    starts by hand, are never deleted here. The web view can hold a folder for a while after the app
    ends, so it tries again for up to wait seconds for each folder, and prints a note for a folder
    that still stays."""
    if not is_test_instance(instance):
        raise ValueError(f"refusing to delete the folders of {instance!r}: only names from unique_instance() "
                         f"(starting with {TEST_PREFIX!r}) are test instances")
    _remove_folders(instance, wait)


def remove_fixed_test_instance(name, wait=15.0):
    """Deletes the folders of a test that needs a fixed instance name (FIXED_TEST_INSTANCES), with
    the same retry and note as remove_instance_folders. Any other name raises ValueError."""
    if name not in FIXED_TEST_INSTANCES:
        raise ValueError(f"refusing to delete the folders of {name!r}: not one of the fixed test instances "
                         f"{FIXED_TEST_INSTANCES}")
    _remove_folders(name, wait)


def _remove_folders(instance, wait):
    for path in instance_folders(instance):
        _remove_folder(path, wait, "a folder of the test instance stays, held by another process")


def _remove_folder(path, wait, note):
    """Deletes a folder, and tries again for up to wait seconds while another process holds it. A
    read-only file does not stop it. A folder that still stays is named in a note."""
    end = time.time() + wait
    while True:
        _rmtree(path)
        if not os.path.exists(path) or time.time() > end:
            break
        time.sleep(0.2)
    if os.path.exists(path):
        print(f"NOTE {note}: {path}", file=sys.stderr, flush=True)


def _rmtree(path):
    """Deletes a folder as far as it can. A read-only file, which a test can leave when it stops
    early, is made writable for a second try."""
    shutil.rmtree(path, ignore_errors=True)
    if os.path.exists(path):
        _make_writable(path)
        shutil.rmtree(path, ignore_errors=True)


def _make_writable(path):
    for folder, _, names in os.walk(path):
        for name in names:
            try:
                os.chmod(os.path.join(folder, name), stat.S_IREAD | stat.S_IWRITE)
            except OSError:
                pass


# Work folders.

# The switch that keeps the work folder after the run, for debugging.
KEEP_WORK = "ZB_KEEP_WORK"
# The file that marks a kept work folder. The clean-up of earlier runs leaves such a folder alone.
KEPT_MARK = "KEEP"
# The name of a work folder: the name of the test, the id of the process that made it, a random part.
WORK_NAME = re.compile(r"(?P<name>.+)-(?P<pid>[0-9]+)-[a-z0-9_]+")
# How long the removal waits for a folder that the app under test still holds.
WORK_WAIT = 15.0


def work_root():
    """The folder that holds the work folders of all test runs: zb-tests in the temp folder."""
    return os.path.join(tempfile.gettempdir(), "zb-tests")


def work_folder(name):
    """A new, empty work folder for one run of a test, in work_root(). It goes when the script ends:
    after a pass, a failed check, an uncaught error or sys.exit. With ZB_KEEP_WORK=1 it stays, and a
    note names it. A killed run cannot remove its folder, so each call first removes the folders of
    earlier runs whose process has ended (remove_ended_work_folders)."""
    name = instance_name(name)
    root = work_root()
    os.makedirs(root, exist_ok=True)
    remove_ended_work_folders(root)
    path = tempfile.mkdtemp(prefix=f"{name}-{os.getpid()}-", dir=root)
    atexit.register(end_work_folder, path)
    return path


def end_work_folder(path, wait=None):
    """Removes a work folder at the end of its run, or keeps it with ZB_KEEP_WORK=1. The app under
    test can hold a file for a moment after it stops: the removal tries again, and a folder that
    still stays is named in a note, so it does not fail the test."""
    if os.environ.get(KEEP_WORK) == "1":
        with open(os.path.join(path, KEPT_MARK), "w"):
            pass
        print(f"NOTE the work folder stays ({KEEP_WORK}=1): {path}", file=sys.stderr, flush=True)
        return
    _remove_folder(path, WORK_WAIT if wait is None else wait, "the work folder stays, held by another process")


def remove_ended_work_folders(root=None):
    """Removes the work folders of earlier runs whose process has ended. Tests can run side by side,
    so the folder of a run that still runs stays, and so does a kept folder."""
    root = root or work_root()
    try:
        entries = os.listdir(root)
    except OSError:
        return
    for entry in entries:
        match = WORK_NAME.fullmatch(entry)
        path = os.path.join(root, entry)
        if not match or not os.path.isdir(path) or os.path.exists(os.path.join(path, KEPT_MARK)):
            continue
        pid = int(match["pid"])
        if pid == os.getpid() or process_runs(pid):
            continue
        _rmtree(path)


def process_runs(pid):
    """True while a process with this id runs. A process that this user may not open counts as
    running, so its folder stays."""
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
        kernel32.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
        kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
        query_limited_information, still_active, access_denied = 0x1000, 259, 5
        handle = kernel32.OpenProcess(query_limited_information, False, pid)
        if not handle:
            return ctypes.get_last_error() == access_denied
        try:
            code = wintypes.DWORD()
            return bool(kernel32.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == still_active
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


# PASS and FAIL lines.

fails = []


def check(label, ok, detail=""):
    """Prints one PASS or FAIL line, with the detail in brackets when there is one."""
    print(("PASS " if ok else "FAIL ") + label + (f"  [{detail}]" if detail != "" else ""), flush=True)
    if not ok:
        fails.append(label)


def skip(label, reason):
    """Prints one SKIP line for a check that could not run, with the reason. It does not fail the
    script, but run_all.py reports the script as SKIPPED, so a check that did not run never reads
    as passed."""
    print(f"SKIP {label}  [{reason}]", flush=True)


def exit_code():
    """1 when a check failed, else 0."""
    return 1 if fails else 0


def until(test, seconds=6.0, step=0.05):
    """Calls test until it returns a true value or the time is up. Returns True, or the result of one
    last call when the time is up."""
    end = time.time() + seconds
    while time.time() < end:
        if test():
            return True
        time.sleep(step)
    return test()


# The control channel.

# The longest a control call may take before it fails (Client.call_timeout), and the start of the line
# that a call slower than half its limit prints. run_all counts these lines.
CALL_TIMEOUT = 120.0
SLOW_CALL_NOTE = "NOTE a control call took more than half its limit"


class Client:
    """One connection to the control channel of an instance: the named pipe on Windows, the Unix
    socket elsewhere. It waits up to timeout seconds for the app to open the channel.

    Each call waits up to call_timeout seconds for its answer (a call can give its own limit). A call
    that gets none raises RuntimeError, and the client is then broken: every later call raises at once,
    so a late answer is never taken for the answer to another call. The read of a broken call ends when
    the app ends or the client closes. A call that takes more than half its limit prints a line that
    starts with SLOW_CALL_NOTE."""

    def __init__(self, instance, timeout=30.0, call_timeout=CALL_TIMEOUT):
        self.instance = instance_name(instance)
        self.call_timeout = call_timeout
        self.broken = None
        self.worker = None
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            try:
                self._open()
                return
            except OSError as e:
                last = e
                time.sleep(0.05)
        raise RuntimeError(f"no control channel: {last}")

    def _open(self):
        if os.name == "nt":
            self.f = open(channel_path(self.instance), "r+b", buffering=0)
            self.sock = None
        else:
            self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            self.sock.connect(channel_path(self.instance))
            self.f = self.sock.makefile("rwb", buffering=0)
        self.next = 0
        self.buf = b""

    def call(self, method, params=None, timeout=None):
        """The result of one request, which always has params. An error reply raises RuntimeError."""
        reply = self.raw(method, params or {}, timeout)
        if "error" in reply:
            raise RuntimeError(reply["error"].get("message", "error"))
        return reply.get("result")

    def raw(self, method, params=None, timeout=None):
        """The whole reply to one request without its id, an error included. With params None the
        request has no params at all, so a test can send exactly what an agent sends. It waits up to
        timeout seconds, or call_timeout."""
        if isinstance(getattr(self, "broken", None), str):
            raise RuntimeError(f"the control channel is not usable: {self.broken}")
        limit = getattr(self, "call_timeout", CALL_TIMEOUT) if timeout is None else timeout
        self.next += 1
        request = {"id": self.next, "method": method}
        if params is not None:
            request["params"] = params
        done = {}

        def exchange():
            try:
                self.f.write((json.dumps(request) + "\n").encode())
                done["line"] = self._readline()
            except BaseException as e:  # noqa: BLE001  given to the caller below
                done["error"] = e

        # The pipe has no read timeout, so the call runs on a thread of its own and the caller waits
        # for it as long as the limit allows.
        started = time.monotonic()
        self.worker = threading.Thread(target=exchange, name=f"zbtest-call-{method}", daemon=True)
        self.worker.start()
        self.worker.join(limit)
        took = time.monotonic() - started
        if self.worker.is_alive():
            self.broken = f"no answer to {method} within {limit:.0f} s"
            raise RuntimeError(self.broken)
        if took > limit / 2:
            print(f"{SLOW_CALL_NOTE}: {method} took {took:.1f} s of {limit:.0f} s", file=sys.stderr, flush=True)
        if "error" in done:
            raise done["error"]
        reply = json.loads(done["line"])
        reply.pop("id", None)
        return reply

    def _readline(self):
        # Reads blocks: one byte at a time would cost a system call per byte (seconds for 1 MB).
        while b"\n" not in self.buf:
            block = self.f.read(65536)
            if not block:
                raise RuntimeError("the app closed the connection")
            self.buf += block
        line, _, self.buf = self.buf.partition(b"\n")
        return line.decode()

    def close(self):
        try:
            self.f.close()
        finally:
            if self.sock:
                self.sock.close()


def wait_text(c, tab, want_len=None, contains=None, timeout=60.0, step=0.01):
    """Polls the editor until its text has the length or holds the marker. Returns the text."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            text = c.call("editor", {"tabId": tab, "op": "read"})["text"]
            if (want_len is None or len(text) == want_len) and (contains is None or contains in text):
                return text
        except RuntimeError:
            pass
        time.sleep(step)
    raise RuntimeError("the editor did not show the text in time")


def tab_of(c, path):
    """The tab that shows the file, or None."""
    for t in c.call("listTabs")["tabs"]:
        if t.get("path") and os.path.normcase(os.path.abspath(t["path"])) == os.path.normcase(os.path.abspath(path)):
            return t["tabId"]
    return None


def page_eval(c, script):
    """Runs a script in the page of the active window (debug builds only) and returns its result."""
    return c.call("debug", {"action": "eval", "script": script}).get("result")


def current_desktop():
    """Windows: the name of the desktop this process runs on, for example Default."""
    import desktop
    return desktop.current()


def require_own_desktop():
    """Windows: a windowed test starts its app on a desktop of its own, where no window can take the
    person's foreground (foreground_check.py puts the test command there). It starts the app only
    there, so a desktop whose name cannot be read stops the test too. Only a run with
    ZB_TEST_FOCUS=1 starts its app on the person's desktop."""
    if os.name != "nt" or os.environ.get("ZB_TEST_FOCUS") == "1":
        return
    import desktop
    found = current_desktop()
    if found != desktop.NAME:
        raise RuntimeError(f"Windowed tests start their app only on the desktop {desktop.NAME}, and this script runs on "
                           f"{found or 'a desktop whose name cannot be read'}. Run it through shell-tauri/tests/foreground_check.py "
                           "or run_all.py. Set ZB_TEST_FOCUS=1 only for the tests that need your desktop.")


def launch_options():
    """Popen arguments that start the app without activating its window: on Windows the first
    ShowWindow of the new process then uses SW_SHOWNOACTIVATE, whatever the app asks for, so not even
    a process that Windows lets take the foreground shows its window in front. It also refuses to
    start an app on the person's desktop (require_own_desktop)."""
    if os.name != "nt":
        return {}
    require_own_desktop()
    info = subprocess.STARTUPINFO()
    info.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    info.wShowWindow = 4  # SW_SHOWNOACTIVATE
    return {"startupinfo": info}


def window_can_take_focus(pid, seconds=10.0):
    """Windows: True when the visible window of the process can be activated (no WS_EX_NOACTIVATE),
    False when it cannot, None when no such window shows within seconds. Elsewhere None."""
    if os.name != "nt":
        return None
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    found = []

    def each(hwnd, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            found.append(hwnd)
        return True

    callback = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)(each)
    deadline = time.time() + seconds
    while not found and time.time() < deadline:
        user32.EnumWindows(callback, 0)
        if not found:
            time.sleep(0.1)
    if not found:
        return None
    gwl_exstyle, ws_ex_noactivate = -20, 0x08000000
    return any(not user32.GetWindowLongW(hwnd, gwl_exstyle) & ws_ex_noactivate for hwnd in found)


# The start of the line that stop() prints when it had to kill the app. run_all counts these lines.
KILLED_NOTE = "NOTE the app under test was killed"


def _app_windows(pid):
    """Windows: the app's own windows of the process (class "Tauri Window"). A window that the system's
    text services put into the process is not among them."""
    if os.name != "nt":
        return []
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    found = []

    def each(hwnd, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        name = ctypes.create_unicode_buffer(64)
        user32.GetClassNameW(hwnd, name, 64)
        if owner.value == pid and name.value == "Tauri Window":
            found.append(hwnd)
        return True

    user32.EnumWindows(ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)(each), 0)
    return found


def _post_close(hwnd):
    """Windows: posts WM_CLOSE to a window, as its title bar's close button does."""
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user32.PostMessageW(hwnd, 0x0010, 0, 0)


def own_process(proc, pid):
    """True when pid is the process that this script started as proc, a real subprocess.Popen. While
    the Popen holds it, its id names no other process (Windows keeps its handle open, and elsewhere it
    stays a child until it is waited for), so a close request by that id reaches only it."""
    return type(proc) is subprocess.Popen and proc.pid == pid


def kill_own(proc, pid=None):
    """Ends a process that this script started, at once and alone (as a crash ends it), through its
    Popen and never by an id. With pid, the id that the app gave over the control channel, it first
    checks that this is the Popen's own process and raises when it is not."""
    if pid is not None and not own_process(proc, pid):
        raise RuntimeError(f"kill_own ends only a process that this script started, not {pid}")
    proc.kill()


def _close_request(pid):
    """The close request of the system: on Windows WM_CLOSE to the app's own window, and taskkill only
    when it has none (taskkill posts to any top-level window of the process, which can be a window of
    the system's text services, and then the app does not end). SIGTERM elsewhere."""
    if os.name == "nt":
        windows = _app_windows(pid)
        for hwnd in windows:
            _post_close(hwnd)
        if not windows:
            subprocess.run(["taskkill", "/PID", str(pid)], capture_output=True)
        return
    try:
        os.kill(pid, 15)
    except OSError:
        pass


def stop(c, proc, wait=30.0, close_message=False):
    """Ends the app the way a user closes it. A debug build on a test instance gets the debug hook quit,
    which runs the same quit as a close request and sends the window no message, so a window under
    ZETTELBLOCK_NO_FOCUS=1 gets nothing that could activate it. A build without the hook, and a test of
    the quit by a window message (close_message), get the close request of the system: WM_CLOSE to the
    app's window on Windows, SIGTERM elsewhere. When the app does not answer on the control channel
    within five seconds (it crashed or hangs), or does not end within wait seconds, its process is
    killed, and a line that starts with KILLED_NOTE says so, with the reason and the seconds."""
    answer = {}
    started = time.monotonic()

    def ask():
        try:
            answer["pid"] = c.call("ping")["pid"]
            if not close_message:
                answer["quit_sent"] = True
                answer["quit"] = c.call("debug", {"action": "quit"}).get("ok") is True
        except Exception as e:  # noqa: BLE001  any failure means: no answer
            answer["error"] = e

    def close():
        try:
            c.close()
        except OSError:
            pass

    def kill(why):
        # An app that a test ended itself (a crash test) needs no kill and no note.
        if proc.poll() is not None:
            return
        print(f"{KILLED_NOTE}: {why}, after {time.monotonic() - started:.1f} s", file=sys.stderr, flush=True)
        proc.kill()
        try:
            proc.wait(wait)
        except subprocess.TimeoutExpired:
            pass

    asker = threading.Thread(target=ask, daemon=True)
    asker.start()
    asker.join(5)
    pid = answer.get("pid")
    if pid is None:
        # The asker may still wait in a read on the pipe, and on Windows closing a handle with a read
        # pending on it can block. Killing the app first ends that read.
        kill("it did not answer on the control channel within 5 s")
        close()
        return
    close()
    if answer.get("quit"):
        pass
    elif answer.get("quit_sent") and _ends(proc, 2.0):
        # The quit went out and the app ended before its answer came back: its pid may already
        # name another process, so it gets no close message.
        pass
    elif not own_process(proc, pid):
        # A close request goes only to a process that this script started: never to an id that the
        # control channel names and the script did not start.
        kill(f"its process {pid} is not one that this script started, so it gets no close request")
        raise RuntimeError(f"stop() sends a close request only to a process that this script started, not to {pid}")
    else:
        _close_request(pid)
    try:
        proc.wait(wait)
    except subprocess.TimeoutExpired:
        kill(f"it did not end within {wait:.0f} s of the quit")


def _processes():
    """Every process as {id: (parent id, bytes of memory)}. The memory is the working set on Windows
    and the resident set elsewhere."""
    procs = {}
    if os.name == "nt":
        script = ("Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize | ConvertTo-Json -Compress")
        rows = json.loads(subprocess.run(["powershell", "-NoProfile", "-Command", script], capture_output=True, text=True).stdout)
        procs = {r["ProcessId"]: (r["ParentProcessId"], int(r["WorkingSetSize"] or 0)) for r in rows}
    elif os.path.isdir("/proc"):
        for d in os.listdir("/proc"):
            if not d.isdigit():
                continue
            try:
                with open(f"/proc/{d}/stat") as fh:
                    ppid = int(fh.read().rsplit(")", 1)[1].split()[1])
                rss = 0
                with open(f"/proc/{d}/status") as fh:
                    for line in fh:
                        if line.startswith("VmRSS:"):
                            rss = int(line.split()[1]) * 1024
                procs[int(d)] = (ppid, rss)
            except (OSError, ValueError, IndexError):
                continue
    else:
        out = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,rss="], capture_output=True, text=True).stdout
        for line in out.splitlines():
            parts = line.split()
            if len(parts) == 3 and all(p.isdigit() for p in parts):
                procs[int(parts[0])] = (int(parts[1]), int(parts[2]) * 1024)
    return procs


def _descendants(procs, pid):
    tree, todo = {pid}, [pid]
    while todo:
        p = todo.pop()
        for child, (parent, _) in procs.items():
            if parent == p and child not in tree:
                tree.add(child)
                todo.append(child)
    return tree


def process_started(pid):
    """When the process that has this id now started, as a number that only that process has, or None
    when no process has the id. The system gives the id of an ended process to a new one, so the id
    alone does not name a process: the id and this number together do. A process that this user may
    not open gives 0."""
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
        kernel32.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
        kernel32.GetProcessTimes.argtypes = (wintypes.HANDLE,) + (ctypes.POINTER(wintypes.FILETIME),) * 4
        kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
        query_limited_information, still_active, access_denied = 0x1000, 259, 5
        handle = kernel32.OpenProcess(query_limited_information, False, pid)
        if not handle:
            return 0 if ctypes.get_last_error() == access_denied else None
        try:
            code = wintypes.DWORD()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)) or code.value != still_active:
                return None
            times = [wintypes.FILETIME() for _ in range(4)]
            if not kernel32.GetProcessTimes(handle, *(ctypes.byref(t) for t in times)):
                return 0
            return (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
        finally:
            kernel32.CloseHandle(handle)
    if os.path.isdir("/proc"):
        try:
            with open(f"/proc/{pid}/stat") as fh:
                return int(fh.read().rsplit(")", 1)[1].split()[19])
        except FileNotFoundError:
            return None
        except (OSError, ValueError, IndexError):
            return 0
    out = subprocess.run(["ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True, env=dict(os.environ, LC_ALL="C")).stdout.strip()
    if not out:
        return None
    try:
        return int(time.mktime(time.strptime(" ".join(out.split()), "%a %b %d %H:%M:%S %Y")))
    except ValueError:
        return 0


def process_tree(pid):
    """The process and all its descendants, such as the processes of the app's web view, as
    {id: process_started}. Read it while the process runs: the descendants of a process that has ended
    cannot be found. A process counts as a child only when it started after its parent, as the parent
    id of an older process can name an ended parent whose id the system gave to a new process."""
    procs = _processes()
    started = {pid: process_started(pid)}
    todo = [pid]
    while todo:
        p = todo.pop()
        for child, (parent, _) in procs.items():
            if parent != p or child in started:
                continue
            when = process_started(child)
            if when is not None and (not started[p] or not when or when >= started[p]):
                started[child] = when
                todo.append(child)
    return {p: when for p, when in started.items() if when is not None}


def wait_ended(tree, seconds=30.0):
    """Waits until none of the processes of a process_tree runs. A process still runs while its id
    names a process with the same start, so an id that the system gave to a new process does not count.
    The web view of an app that has ended can run on for a while and hold the web view folder of its
    instance, so a test waits for it before the next start in the same instance. Returns True, or
    prints a note and returns False when one still runs."""
    def running():
        return sorted(p for p, when in tree.items() if process_started(p) == when)
    if until(lambda: not running(), seconds, 0.1):
        return True
    print(f"NOTE processes still run after {seconds:.0f} s: {running()}", file=sys.stderr, flush=True)
    return False


def process_tree_memory(pid):
    """Bytes of the process and of all its descendants: (own, total). The working set on Windows, the
    resident set elsewhere."""
    procs = _processes()
    tree = _descendants(procs, pid)
    own = procs.get(pid, (0, 0))[1]
    return own, sum(procs.get(p, (0, 0))[1] for p in tree)


# The app under test.

def app_env(instance, env=None):
    """The environment for the app under test: the instance, and no keyboard focus unless
    ZB_TEST_FOCUS=1 is set. With ZB_TEST_FOCUS=1 an inherited ZETTELBLOCK_NO_FOCUS goes too, so the
    window can take the focus."""
    out = dict(os.environ if env is None else env, ZETTELBLOCK_INSTANCE=instance_name(instance))
    if out.get("ZB_TEST_FOCUS") == "1":
        out.pop("ZETTELBLOCK_NO_FOCUS", None)
    else:
        out["ZETTELBLOCK_NO_FOCUS"] = "1"
    return out


@contextmanager
def app(instance, *args, program=None, env=None, timeout=30.0, keep_settings=False,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL):
    """Starts the app in its instance with the arguments, connects to its control channel (waiting up
    to timeout seconds), and yields (process, client). On exit it stops the app and deletes the
    folders of the instance (instance_folders).

    The output of the app goes to a temporary file unless stdout or stderr names one of the caller's:
    never to a pipe, which an app that outlived its script would hold open for a runner such as
    foreground_check.py. When the start fails (no control channel, no answer), the error names the
    last lines of that output, for example the app's own error when it could not make its window.

    The folders are deleted only for a test instance (a name from unique_instance). Any other name
    needs keep_settings=True, else app() raises ValueError before it starts anything. When the test
    fails, its own error is the one that leaves app(): an error of the cleanup is printed as a note."""
    name = instance_name(instance)
    if not keep_settings and not is_test_instance(name):
        raise ValueError(f"app() deletes the folders of test instances only, and {name!r} is not one: "
                         "use unique_instance(), or keep_settings=True")
    environment = app_env(name, env)
    output = None
    if stdout is subprocess.DEVNULL and stderr is subprocess.DEVNULL:
        output = tempfile.TemporaryFile()
        stdout, stderr = output, subprocess.STDOUT
    proc = subprocess.Popen([program or app_path(), *args], env=environment, stdout=stdout, stderr=stderr, **launch_options())
    client = None
    try:
        try:
            client = Client(name, timeout)
        except RuntimeError as e:
            raise RuntimeError(f"{e}. {_last_output(output)}") from e
        # Under the test switch a debug build's window cannot be activated (ARCHITECTURE.md 18.3.8).
        # A window that can be is a fault of the build under test, so the test stops here.
        try:
            hooks = debug_hooks(client)
        except RuntimeError as e:
            raise RuntimeError(f"the app does not answer: {e}. {_last_output(output)}") from e
        if "ZETTELBLOCK_NO_FOCUS" in environment and hooks and window_can_take_focus(proc.pid):
            raise RuntimeError("the window of the app under test can be activated under ZETTELBLOCK_NO_FOCUS=1 (no WS_EX_NOACTIVATE)")
        # Under foreground_check.py the guard must watch the window from its start: a window that
        # existed before the guard, or a guard without its hook, stops the test here.
        takes = environment.get("ZB_FOCUS_TAKES")
        if takes and "ZETTELBLOCK_NO_FOCUS" in environment and hooks:
            until(lambda: guard_records(takes, proc.pid), 30)
            if not guard_records(takes, proc.pid):
                raise RuntimeError("no focus guard record from the app under test within 30 s, so nothing watched its window")
            unwatched = [r for r in guard_records(takes, proc.pid) if r.startswith(("UNARMED ", "LATE "))]
            if unwatched:
                raise RuntimeError("the focus guard did not watch the app under test from its start: " + unwatched[0])
        yield proc, client
    except BaseException:
        _finish(name, proc, client, keep_settings, quiet=True)
        raise
    finally:
        if output is not None:
            output.close()
    _finish(name, proc, client, keep_settings, quiet=False)


def _last_output(output, chars=1500):
    """The end of what the app printed so far, for an error, or a note that it went elsewhere."""
    if output is None:
        return "the app's output went to the caller's file"
    try:
        output.seek(0)
        text = output.read().decode("utf-8", errors="replace").strip()
    except (OSError, ValueError):
        return "the app's output cannot be read"
    return f"the app printed: {text[-chars:]}" if text else "the app printed nothing"

# How long the cleanup waits for the processes of an app that has ended, its web view included. The
# wait ends as soon as they have ended: about 2 s on a quiet machine, and up to 2 minutes under full load.
WEB_VIEW_WAIT = 180.0


def _ends(proc, seconds):
    """True when the process ends within seconds."""
    try:
        proc.wait(seconds)
        return True
    except subprocess.TimeoutExpired:
        return False


def guard_records(path, pid):
    """The first lines of the focus guard's ARMED, UNARMED and LATE records of the process. UNARMED
    and LATE mean that the guard did not watch that app's window for the whole run."""
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            records = fh.read().split("END\n")
    except OSError:
        return []
    return [r.strip().splitlines()[0] for r in records
            if r.strip().startswith(("ARMED ", "UNARMED ", "LATE ")) and f"pid {pid}." in r.strip().splitlines()[0]]


def debug_hooks(client, timeout=60.0):
    """True when the app answers the debug hooks: a debug build on a test instance. An app that does
    not answer within timeout seconds raises, as it cannot be tested."""
    try:
        reply = client.call("debug", {"action": "posted", "type": "zbtest-none"}, timeout=timeout)
    except Exception:  # noqa: BLE001  a build without the hooks refuses the method
        if isinstance(getattr(client, "broken", None), str):
            raise
        return False
    return isinstance(reply, dict) and isinstance(reply.get("messages"), list)


def _finish(name, proc, client, keep_settings, quiet):
    """Stops the app, waits for its processes, and deletes the folders of its test instance. The
    app's web view can run on after the app and hold the instance's folder, so app() returns only
    after the app's processes have ended (up to WEB_VIEW_WAIT), also with kept settings, where the
    next start of the same instance would find its folder held. For a test instance, a WebView2
    process of its own folder that still runs is then ended, and the folders go. With quiet, a
    failure is printed instead of raised, so it does not replace the error that ended the test."""
    try:
        # The processes of the app, read while it runs: those of an ended process cannot be found.
        tree = process_tree(proc.pid) if proc.poll() is None else {}
        try:
            if client is not None:
                stop(client, proc)
            else:
                proc.kill()
                proc.wait(30)
        finally:
            if not until(lambda: all(process_started(p) != when for p, when in tree.items()), WEB_VIEW_WAIT, 0.1):
                left = sorted(p for p, when in tree.items() if process_started(p) == when)
                print(f"NOTE processes of the app still ran {WEB_VIEW_WAIT:.0f} s after it ended: {left}", file=sys.stderr, flush=True)
            if not keep_settings:
                try:
                    end_instance_web_view(name)
                finally:
                    remove_instance_folders(name)
    except Exception as e:  # noqa: BLE001
        if not quiet:
            raise
        print(f"NOTE the cleanup after the failed test failed too: {e!r}", file=sys.stderr, flush=True)
