"""Windows, on the person's desktop (ZB_TEST_FOCUS=1): a start of the app by an agent's zblock leaves
the keyboard where it is, and a start of the program itself takes it (ARCHITECTURE.md 18.5).

The test desktop never gets the keyboard, so only a run on the person's desktop can show it. Each run
uses a new test instance that does not run yet, never the user's own instance.
During each start the script reads the foreground window every 50 ms, from the start until the
app's page is ready, so a click of the person after that moment cannot change the result.
1. The agent's start: `zblock open` of a new file in that instance, which starts the app with the start
   option for an agent. PASS when the app's window never was the foreground window and it is visible.
   zblock's output, read through a pipe as an agent reads it, must end when zblock ends. When this run
   fails, the script stops before the second one.
2. The control: the same start without the option (the program itself, with the file). PASS when the
   app's window was the foreground window at some reading, which shows that the check can fail. It
   takes the keyboard once, by design, until the app closes. The script then asks Windows to give the
   foreground back to the window of before, and reports whether it did.
Each app closes as soon as its reading is done, and the line DONE says that the person may use the
keyboard again. The folders of the two test instances go after that.

    set ZB_TEST_FOCUS=1
    python shell-tauri/tests/agent_start_focus.py
"""
import ctypes
import os
import subprocess
import sys
import threading
import time
from ctypes import wintypes

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402

if os.name != "nt":
    sys.exit("This check is for Windows.")
if os.environ.get("ZB_TEST_FOCUS") != "1":
    sys.exit("This check runs on the person's desktop and takes the keyboard once: set ZB_TEST_FOCUS=1 to run it.")

ZBLOCK = zbtest.zblock_path()
APP = zbtest.app_path()
user32 = ctypes.WinDLL("user32", use_last_error=True)
user32.GetForegroundWindow.restype = wintypes.HWND
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.SetForegroundWindow.argtypes = [wintypes.HWND]
fails = []


started = time.monotonic()


def check(name, ok, detail=""):
    print(f"{time.monotonic() - started:6.2f} " + ("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail else ""), flush=True)
    if not ok:
        fails.append(name)


def foreground():
    """The foreground window: its handle, its process id and its title."""
    hwnd = user32.GetForegroundWindow()
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    title = ctypes.create_unicode_buffer(200)
    user32.GetWindowTextW(hwnd, title, 200)
    return {"hwnd": hwnd or 0, "pid": pid.value, "title": title.value}


class Foreground:
    """Reads the foreground window every 50 ms on a thread of its own, until stop()."""

    def __init__(self):
        self.readings = []
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def _run(self):
        while not self._stop.is_set():
            self.readings.append(foreground())
            self._stop.wait(0.05)

    def stop(self):
        self._stop.set()
        self._thread.join()
        return self.readings


def held_by(readings, pid):
    """The readings in which the process pid had the foreground window."""
    return [r for r in readings if r["pid"] == pid]


def ready(instance):
    """Connects to the app of the instance and waits until its page is ready (the eval of the debug
    hooks waits for it). Gives the client and the app's process id."""
    c = zbtest.Client(instance, 90)
    pid = c.call("ping")["pid"]
    c.call("debug", {"action": "eval", "script": "1"})
    return c, pid


def visible(pid):
    return any(user32.IsWindowVisible(h) for h in zbtest._app_windows(pid))


def close(c, pid):
    """Ends the app now. Its instance folders go at the end of the script, when the person may type."""
    c.close()
    zbtest._close_request(pid)
    zbtest.until(lambda: not zbtest.process_started(pid), 30, 0.2)


def remove(instance):
    zbtest.end_instance_web_view(instance)
    zbtest.remove_instance_folders(instance)


def file_in(work, name):
    path = os.path.join(work, name)
    with open(path, "w", encoding="utf-8") as f:
        f.write(f"# {name}\n")
    return path


work = zbtest.work_folder("agent-start-focus")
print("Leave this window in front, and do not click or type until the line DONE shows.", flush=True)
before = foreground()
print(f"the foreground before: {before}", flush=True)

# 1. The agent's start.
instance = zbtest.unique_instance("bgstart")
env = dict(zbtest.app_env(instance), ZETTELBLOCK_APP_DIR=os.path.dirname(APP))
watch = Foreground()
proc = subprocess.Popen([ZBLOCK, "open", file_in(work, "agent.md")], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
output = {}
threading.Thread(target=lambda: output.setdefault("text", proc.stdout.read()), daemon=True).start()
check("zblock starts the app and opens the file", proc.wait(120) == 0)
check("zblock's output ends when zblock ends", zbtest.until(lambda: "text" in output, 10), "the app holds zblock's output pipe")
c, pid = ready(instance)
readings = watch.stop()
after = foreground()
requests = c.call("debug", {"action": "windowRequests"})
print(f"the foreground after the agent's start: {after} ({len(readings)} readings)", flush=True)
check("the agent's start has the start option", requests["startedInBackground"] is True, str(requests))
check("the agent's start shows its window", zbtest.until(lambda: visible(pid), 10), str(pid))
taken = held_by(readings, pid)
check("the agent's start never takes the foreground", not taken, f"{len(taken)} of {len(readings)} readings: {taken[:1]}")
close(c, pid)
agent_instance = instance
if fails:
    print(f"DONE after {time.monotonic() - started:.1f} s: the keyboard is free again.", flush=True)
    remove(agent_instance)
    print("FAILS:", fails, "(the run that takes the keyboard does not start)")
    sys.exit(1)

# 2. The control: the program itself, which takes the foreground.
instance = zbtest.unique_instance("fgstart")
watch = Foreground()
proc = subprocess.Popen([APP, file_in(work, "user.md")], env=zbtest.app_env(instance), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
c, pid = ready(instance)
readings = watch.stop()
taken = held_by(readings, pid)
print(f"the foreground after the plain start: {foreground()} ({len(readings)} readings)", flush=True)
check("the control: a plain start takes the foreground, so the check can fail", bool(taken), f"the app held it in {len(taken)} of {len(readings)} readings")
close(c, pid)
proc.wait(30)
back = bool(user32.SetForegroundWindow(before["hwnd"])) if before["hwnd"] else False
print(f"the foreground given back to the window of before: {back} (now {foreground()})", flush=True)
print(f"DONE after {time.monotonic() - started:.1f} s: the keyboard is free again.", flush=True)
remove(agent_instance)
remove(instance)

print("FAILS:", fails)
sys.exit(1 if fails else 0)
