"""Live check, Windows, debug build: web view processes of an earlier start that hang do not keep a
new start's window empty (ARCHITECTURE.md 18.3.4).

The app is ended with a kill, and the processes of its web view are suspended at once, as when
they hang. Then the app starts again in the same instance. Its page must be ready within 30 s, in
that same start: its hang check ends exactly those processes, and the app's log names them. A
second app in another test instance runs all the while, and its web view must still run at the
end, as the check takes only the processes of its own web view folder. The web view's
--user-data-dir is checked against the folder that the kit expects.
It sends no key input.

    npm run build (in web), then cargo build -p zettelblock-app
    python shell-tauri/tests/stale_webview.py
"""
import ctypes
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

if os.name != "nt":
    zbtest.skip("the hang check of leftover web view processes", "Windows only")
    sys.exit(0)

from ctypes import wintypes  # noqa: E402

# The bound on the page of the start after the kill. The hang check looks after 15 s and compares
# two tables 3 s apart. Without it the start waits for the old web view, which a suspended one
# keeps for 40 s or more.
READY_BOUND = 30.0
INSTANCE = zbtest.unique_instance("stalewv")
OTHER = zbtest.unique_instance("stalewvb")
ENDED_LINE = re.compile(r"Web view: ended the hanging processes of an earlier start: (.*)")

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
ntdll = ctypes.WinDLL("ntdll")
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
kernel32.TerminateProcess.argtypes = (wintypes.HANDLE, wintypes.UINT)
ntdll.NtSuspendProcess.argtypes = (wintypes.HANDLE,)
ntdll.NtResumeProcess.argtypes = (wintypes.HANDLE,)
SUSPEND_RESUME, TERMINATE = 0x0800, 0x0001


def on_process(pid, call):
    handle = kernel32.OpenProcess(SUSPEND_RESUME | TERMINATE, False, pid)
    if not handle:
        return False
    try:
        return call(handle)
    finally:
        kernel32.CloseHandle(handle)


def command_lines(pids):
    """{pid: command line} of the processes, in one query."""
    if not pids:
        return {}
    filter_ = " OR ".join(f"ProcessId={p}" for p in pids)
    script = f"Get-CimInstance Win32_Process -Filter '{filter_}' | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"
    rows = zbtest.powershell_json(script)
    if rows is None:
        raise RuntimeError("the command lines of the processes cannot be read")
    rows = rows if isinstance(rows, list) else [rows]
    return {r["ProcessId"]: r.get("CommandLine") or "" for r in rows}


def user_data_dir(command_line):
    m = re.search(r'--user-data-dir=(?:"([^"]+)"|(\S+))', command_line)
    return (m.group(1) or m.group(2)) if m else None


def page_ready(c, proc, bound):
    """Seconds until the page answers, or None within the bound. eval answers only after the
    page's ready, and waits up to 15 s for it."""
    start = time.time()
    while time.time() - start < bound and proc.poll() is None:
        try:
            if zbtest.page_eval(c, "!!window.zettelblock"):
                return round(time.time() - start, 2)
        except RuntimeError:
            pass
        time.sleep(0.05)
    return None


def running(tree):
    return sorted(p for p, when in tree.items() if zbtest.process_started(p) == when)


def start(instance, doc, log):
    proc = subprocess.Popen([zbtest.app_path(), doc], env=zbtest.app_env(instance), stdout=log, stderr=subprocess.STDOUT, **zbtest.launch_options())
    return proc, zbtest.Client(instance, 30)


work = zbtest.work_folder("stalewv")
doc = os.path.join(work, "a.md")
with open(doc, "w", encoding="utf-8", newline="\n") as f:
    f.write("# a\n\nText.\n")
suspended = []
old = {}
started = []
logs = []
try:
    # The other instance: its web view runs all the while.
    log_other = open(os.path.join(work, "app-other.txt"), "w+b")
    logs.append(log_other)
    other, c_other = start(OTHER, doc, log_other)
    started.append((other, c_other))
    check("the other instance's page loads", page_ready(c_other, other, 60) is not None)
    other_tree = zbtest.process_tree(other.pid)

    # The first start of the instance under test, then a kill and its web view suspended.
    log1 = open(os.path.join(work, "app-1.txt"), "w+b")
    logs.append(log1)
    first, c1 = start(INSTANCE, doc, log1)
    # Stopped in the finally should the test end before the kill.
    started.append((first, c1))
    check("the first start's page loads", page_ready(c1, first, 60) is not None)
    old = zbtest.process_tree(first.pid)
    old.pop(first.pid, None)
    folders = {os.path.normcase(user_data_dir(line) or "") for line in command_lines(list(old)).values()}
    want = os.path.normcase(os.path.join(zbtest.webview_folder(INSTANCE), "EBWebView"))
    check("the web view's data folder is the one the kit expects", folders == {want}, f"{folders} / {want}")
    first.kill()
    first.wait(30)
    c1.close()
    started.remove((first, c1))
    # A process or two of the old web view can end with the app: the others are suspended.
    still = running(old)
    for pid in still:
        if on_process(pid, lambda h: ntdll.NtSuspendProcess(h) == 0):
            suspended.append(pid)
    check("the old web view is suspended, as when it hangs", bool(suspended) and suspended == still, f"{len(suspended)} of {len(still)} still running, {len(old)} in all")

    # The start after the kill.
    log2 = open(os.path.join(work, "app-2.txt"), "w+b")
    logs.append(log2)
    t = time.time()
    second, c2 = start(INSTANCE, doc, log2)
    started.append((second, c2))
    # One page check can wait longer than the bound, so the time itself is checked.
    ready = page_ready(c2, second, READY_BOUND)
    took = round(time.time() - t, 1)
    check(f"the page loads within {READY_BOUND:.0f} s although the old web view hangs", ready is not None and took <= READY_BOUND, f"{took} s")
    check("the page comes in the same start, which still runs", second.poll() is None, f"exit {second.returncode}")
    log2.seek(0)
    output = log2.read().decode("utf-8", errors="replace")
    named = ENDED_LINE.search(output)
    ended = sorted(int(part.split()[0]) for part in named.group(1).split(", ")) if named else []
    check("the start ended exactly the old web view's processes", ended == sorted(suspended), f"{ended} / {sorted(suspended)}")
    check("the old web view is gone", zbtest.wait_ended(old, 10))
    check("the other instance's web view still runs", running(other_tree) == sorted(other_tree), f"{running(other_tree)} / {sorted(other_tree)}")
    check("the other instance still answers", page_ready(c_other, other, 15) is not None)
finally:
    # Every suspended process goes on and then ends, so nothing hangs after the test.
    for pid in suspended:
        if zbtest.process_started(pid) == old.get(pid):
            on_process(pid, lambda h: ntdll.NtResumeProcess(h) == 0)
            on_process(pid, lambda h: bool(kernel32.TerminateProcess(h, 1)))
    trees = []
    for proc, c in started:
        if proc.poll() is None:
            trees.append(zbtest.process_tree(proc.pid))
            zbtest.stop(c, proc)
    for tree in trees:
        zbtest.wait_ended(tree)
    for log in logs:
        log.close()
    zbtest.remove_instance_folders(INSTANCE)
    zbtest.remove_instance_folders(OTHER)

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
