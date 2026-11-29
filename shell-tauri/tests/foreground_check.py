"""Checks that a test run never gives the keyboard focus to the app under test (Windows).

The app under test must start with ZETTELBLOCK_NO_FOCUS=1, so a person can keep working on
the computer while the tests run (ARCHITECTURE.md 18.3.8). This script sets it in the
environment of the command, so every app that the command starts inherits it, unless
ZB_TEST_FOCUS=1 asks for a run with the real focus. It runs the test command and
samples the foreground window every 5 ms for the whole run. It prints the output of the
command with a time stamp, and between those lines every change of the foreground window
(the process, the window class and the title, the process that started it, and the command lines
of both, so a dialog of another program shows who opened it). It fails when a Zettelblock program owned the
foreground at any time, except an installed copy (in %LOCALAPPDATA%\\Programs\\Zettelblock),
which belongs to the person at the computer. With ZB_TEST_FOCUS=1 the app may take the
foreground, so the script only reports when it did. It also fails when a process that the command
started still runs 5 s after the command ended and holds its output (for example an app that
a test did not stop), and names the Zettelblock programs that still run. Else it ends with
the exit code of the command.

Under the switch a debug build of the app records each activation of its window (the focus
guard of ARCHITECTURE.md 18.3.8, with a backtrace) in a file that this script names in
ZB_FOCUS_TAKES: a TAKE when the window owned the foreground, a NOTE when it became active without
it. Each app's guard writes an ARMED record once its window hook is in place, so the script tells
an armed guard with nothing to report from a run where no app armed one. A guard that could not hook its
window writes an UNARMED record, and a window that existed before its guard was armed a LATE
record. Each fails the run: nothing watched that window for the whole run. The script prints the
records and their counts at the end. A TAKE fails the run too, also one too short for the 5 ms
samples, and a NOTE does not. The whole output of a failed run stays in a file in the temp
folder, whose path the last line names.

Without ZB_TEST_FOCUS=1 the command runs on a desktop of its own (desktop.py), and so does every
process it starts: their windows can never take the person's foreground. The ARMED record names
the desktop of its app, and an app on the person's desktop fails the run. The foreground samples
and the guard stay as a second line.

    python shell-tauri/tests/foreground_check.py dotnet run tests/shell.cs
    python shell-tauri/tests/foreground_check.py python tests/e2e.py
"""
import ctypes
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from ctypes import wintypes

if sys.platform != "win32" or len(sys.argv) < 2:
    print(__doc__)
    sys.exit(2)

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import desktop  # noqa: E402

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
# Handles are pointers: without these types ctypes would cut them to an int.
user32.GetForegroundWindow.restype = wintypes.HWND
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
APP_NAMES = {"zettelblock.exe", "zblock.exe"}
INSTALLED = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Zettelblock").lower() + os.sep
start = time.time()
lock = threading.Lock()
took = []
output = []
lookups = []
STAMP = time.strftime("%Y%m%d-%H%M%S") + f"-{os.getpid()}"
TAKES = os.path.join(tempfile.gettempdir(), f"zb-focus-takes-{STAMP}.txt")


def show(text):
    """Prints a line and keeps it for the copy of a failed run."""
    with lock:
        print(text, flush=True)
        output.append(text)


def say(text):
    show(f"{time.time() - start:7.2f} {text}")


def finish(code):
    """Ends the run. A failed run keeps its whole output in the temp folder."""
    if code != 0:
        kept = os.path.join(tempfile.gettempdir(), f"zb-fgcheck-{STAMP}.log")
        with open(kept, "w", encoding="utf-8") as fh:
            fh.write("\n".join(output) + "\n")
        print(f"the whole output of this run is in {kept}", flush=True)
    sys.exit(code)


def program(pid):
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return "?"
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wintypes.DWORD(1024)
        return buf.value if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)) else "?"
    finally:
        kernel32.CloseHandle(handle)


def describe(hwnd):
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    cls = ctypes.create_unicode_buffer(256)
    title = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(hwnd, cls, 256)
    user32.GetWindowTextW(hwnd, title, 256)
    path = program(pid.value)
    return path, f"pid {pid.value} {path.rsplit(chr(92), 1)[-1]} class={cls.value!r} title={title.value!r}"


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
                ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD),
                ("szExeFile", ctypes.c_wchar * 260)]


kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]


def parent_of(pid):
    """The parent process id and name, read at once from a snapshot, so a process that lives only for
    a moment is still found. (0, "?") when the process is gone."""
    snapshot = kernel32.CreateToolhelp32Snapshot(0x2, 0)  # TH32CS_SNAPPROCESS
    if not snapshot or snapshot == wintypes.HANDLE(-1).value:
        return 0, "?"
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        names = {}
        found = None
        ok = kernel32.Process32FirstW(snapshot, ctypes.byref(entry))
        while ok:
            names[entry.th32ProcessID] = entry.szExeFile
            if entry.th32ProcessID == pid:
                found = entry.th32ParentProcessID
            ok = kernel32.Process32NextW(snapshot, ctypes.byref(entry))
        return (found, names.get(found, "(ended)")) if found is not None else (0, "?")
    finally:
        kernel32.CloseHandle(snapshot)


def command_lines(pids, at):
    """Prints the command lines of the processes (a foreground process and its parent), looked up in a
    thread of its own, so the samples of the foreground do not wait."""
    query = ("[Console]::OutputEncoding = [Text.Encoding]::UTF8; "
             "Get-CimInstance Win32_Process -Filter '" + " OR ".join(f"ProcessId={p}" for p in pids) + "' | "
             "Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress")
    try:
        # A command line may hold any letter: PowerShell writes UTF-8, and it is read as UTF-8. The
        # lines are only printed, so a byte that does not decode is replaced.
        out = subprocess.run(["powershell", "-NoProfile", "-Command", query], capture_output=True, encoding="utf-8", errors="replace",
                             timeout=20).stdout
        rows = json.loads(out) if out.strip() else []
    except (OSError, ValueError, subprocess.TimeoutExpired):
        rows = []
    rows = rows if isinstance(rows, list) else [rows]
    found = {r.get("ProcessId"): r.get("CommandLine") for r in rows}
    for p in pids:
        say(f"    (at {at:.2f}) command line of pid {p}: {found.get(p) or '(ended, or not readable)'}")


def under_test(path):
    """A Zettelblock program that is not the installed copy of the person at the computer."""
    path = path.lower()
    return os.path.basename(path) in APP_NAMES and not path.startswith(INSTALLED)


stop = False


def watch():
    last = None
    while not stop:
        hwnd = user32.GetForegroundWindow()
        if hwnd != last:
            path, text = describe(hwnd)
            say(">>> FOREGROUND " + text)
            # Who started it: the parent at once, the command lines of both a moment later.
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value:
                ppid, pname = parent_of(pid.value)
                say(f"    started by pid {ppid} {pname}")
                at = time.time() - start
                lookup = threading.Thread(target=command_lines, args=([pid.value, ppid] if ppid else [pid.value], at), daemon=True)
                lookup.start()
                lookups.append(lookup)
            if under_test(path):
                took.append(f"{time.time() - start:.2f} s: {text}")
            last = hwnd
        time.sleep(0.005)


env = dict(os.environ)
focus_allowed = env.get("ZB_TEST_FOCUS") == "1"
if focus_allowed:
    env.pop("ZETTELBLOCK_NO_FOCUS", None)
    say("ZB_TEST_FOCUS=1: the app may take the focus, so nobody may type during this run")
else:
    env["ZETTELBLOCK_NO_FOCUS"] = "1"
    env["ZB_FOCUS_TAKES"] = TAKES
try:
    if focus_allowed:
        # The focus tests need the person's desktop: they move their window and send real keys.
        proc = subprocess.Popen(sys.argv[1:], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", env=env)
    else:
        # Every other run goes to a desktop of its own, with every process the command starts, so
        # no test window can ever take the person's foreground or get the person's keys.
        proc = desktop.start(sys.argv[1:], env)
        say(f"the command runs on the desktop {desktop.NAME}, not on the person's desktop")
except OSError as e:
    print(f"The command {sys.argv[1]!r} does not start: {e}")
    sys.exit(2)
watcher = threading.Thread(target=watch, daemon=True)
watcher.start()


def read_output():
    for line in proc.stdout:
        say(line.rstrip())


def running_under_test():
    """The Zettelblock programs that run now, apart from an installed copy."""
    found = []
    for name in sorted(APP_NAMES):
        r = subprocess.run(["tasklist", "/FI", f"IMAGENAME eq {name}", "/FO", "CSV", "/NH"], capture_output=True, text=True, errors="replace")
        for row in r.stdout.splitlines():
            cells = row.strip('"').split('","')
            if len(cells) > 1 and cells[1].isdigit():
                path = program(int(cells[1]))
                if under_test(path):
                    found.append(f"pid {cells[1]} {path}")
    return found


# The output ends when every process that holds the pipe has ended. An app that the
# command started and that outlives it holds the pipe too, so the wait for the output
# ends a few seconds after the command, and such an app fails the check.
reader = threading.Thread(target=read_output, daemon=True)
reader.start()
proc.wait()
reader.join(5)
stop = True
watcher.join(1)
say(f"the command ended with exit {proc.returncode}")
ended = time.time()
for lookup in lookups:
    lookup.join(max(0.0, 25.0 - (time.time() - ended)))
records = []
armed = os.path.exists(TAKES)
if armed:
    with open(TAKES, encoding="utf-8", errors="replace") as fh:
        records = fh.read().split("END\n")
    os.remove(TAKES)
records = [r.strip() for r in records if r.strip()]
marks = [r for r in records if r.startswith("ARMED ")]
# The desktop of each armed app, from "... on the desktop NAME. pid N."
desktops = [r.split(" on the desktop ", 1)[1].split(". pid ", 1)[0] for r in marks if " on the desktop " in r]
on_person = [r.splitlines()[0] for r in marks if " on the desktop " + desktop.DEFAULT + ". pid " in r]
records = [r for r in records if not r.startswith("ARMED ")]
takes = [r for r in records if r.startswith("TAKE ")]
# A guard that could not hook (UNARMED), or a window that existed before its guard (LATE).
unarmed = [r for r in records if r.startswith(("UNARMED ", "LATE "))]
if armed:
    notes = len(records) - len(takes) - len(unarmed)
    show(f"focus guard records: {len(marks)} armed guard(s), {len(takes)} take(s), {notes} note(s)" + (f", {len(unarmed)} unwatched start(s)" if unarmed else ""))
    if desktops:
        show("the apps ran on the desktop(s): " + ", ".join(sorted(set(desktops))))
elif not focus_allowed:
    show("focus guard records: no records file, so no app of the run armed the guard (a release build, or no app started)")
for record in records:
    for line in record.splitlines():
        show("  " + line)
if reader.is_alive():
    show("FAIL a process that the command started still runs after it, and holds its output:")
    for entry in running_under_test() or ["(no Zettelblock program found: another child of the command)"]:
        show("  " + entry)
    finish(1)
if unarmed and not focus_allowed:
    show("FAIL an app under test was not watched by its focus guard for the whole run:")
    for record in unarmed:
        show("  " + record.splitlines()[0])
    finish(1)
if on_person and not focus_allowed:
    show("FAIL an app under test ran on the person's desktop, not on the desktop of the tests:")
    for record in on_person:
        show("  " + record)
    finish(1)
if took and focus_allowed:
    show("NOTE the app under test owned the foreground window, which ZB_TEST_FOCUS=1 allows:")
    for entry in took:
        show("  " + entry)
elif took or takes:
    show("FAIL the app under test owned the foreground window:")
    for entry in took or ["(only in the focus guard records above: shorter than one sample)"]:
        show("  " + entry)
    finish(1)
else:
    show("PASS the app under test never owned the foreground window")
# The result of the test command itself still counts.
finish(proc.returncode)
