"""A start of the app by zblock carries the start option for an agent (cli::BACKGROUND_ARG), and the
user's own start does not (ARCHITECTURE.md 18.5). The app that zblock starts does not hold zblock's
output, so an agent that reads it sees it end with zblock.

The script lets zblock start the app for an `open`, as an agent does when the app does not run, and
reads the debug action windowRequests: startedInBackground must be true. A start of the program
itself, as from the menu or with a file, must give false. Whether the window then has the keyboard
cannot be seen on the test desktop, which never gets the keyboard: agent_start_focus.py measures it on
the person's desktop.

    python shell-tauri/tests/foreground_check.py python shell-tauri/tests/agent_start.py
"""
import os
import subprocess
import sys
import threading

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402

ZBLOCK = zbtest.zblock_path()
APP = zbtest.app_path()
fails = []


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail else ""), flush=True)
    if not ok:
        fails.append(name)


def started_by_zblock(work):
    """zblock opens a file in an instance that does not run, so zblock starts the app."""
    instance = zbtest.unique_instance("agentstart")
    env = dict(zbtest.app_env(instance), ZETTELBLOCK_APP_DIR=os.path.dirname(APP))
    path = os.path.join(work, "by-zblock.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write("# By zblock\n")
    pid = None
    try:
        # An agent reads zblock's output through a pipe. The output must end when zblock ends, also
        # when zblock started the app, which runs on: the app must not hold the pipe.
        proc = subprocess.Popen([ZBLOCK, "open", path], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        output = {}
        threading.Thread(target=lambda: output.setdefault("text", proc.stdout.read()), daemon=True).start()
        code = proc.wait(120)
        check("zblock starts the app and opens the file", code == 0, str(code))
        check("zblock's output ends when zblock ends, also when it started the app", zbtest.until(lambda: "text" in output, 10), "the app holds zblock's output pipe")
        c = zbtest.Client(instance, 60)
        pid = c.call("ping")["pid"]
        requests = c.call("debug", {"action": "windowRequests"})
        check("a start by zblock has the start option for an agent", requests["startedInBackground"] is True, str(requests))
        check("the open asks for no window", requests["activate"] == 0, str(requests))
        c.close()
    finally:
        if pid is not None:
            zbtest._close_request(pid)
            zbtest.until(lambda: not zbtest.process_started(pid), 30, 0.2)
        zbtest.end_instance_web_view(instance)
        zbtest.remove_instance_folders(instance)


def started_by_the_user(work):
    """The program itself, with a file, as a double-click or Open with starts it."""
    instance = zbtest.unique_instance("userstart")
    path = os.path.join(work, "by-user.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write("# By the user\n")
    with zbtest.app(instance, path, timeout=90) as (_, c):
        requests = c.call("debug", {"action": "windowRequests"})
        check("the user's own start has no start option for an agent", requests["startedInBackground"] is False, str(requests))


def output_targets(work):
    """zblock writes its own output to a pipe, a file and a console: the start of the app
    gives the app no handle, and zblock's own handles stay as its caller made them."""
    pipe = subprocess.run([ZBLOCK, "help"], capture_output=True, timeout=60)
    path = os.path.join(work, "help.txt")
    with open(path, "wb") as f:
        to_file = subprocess.run([ZBLOCK, "help"], stdout=f, stderr=subprocess.STDOUT, timeout=60)
    with open(path, "rb") as f:
        written = f.read()
    check("zblock's output to a pipe", pipe.returncode == 0 and b"zblock open" in pipe.stdout, str(pipe.returncode))
    check("zblock's output to a file is the same", to_file.returncode == 0 and written == pipe.stdout, f"{len(written)} and {len(pipe.stdout)} bytes")
    if os.name == "nt":
        # A console of its own on the test desktop: zblock writes to it and ends normally.
        console = subprocess.run([ZBLOCK, "help"], creationflags=subprocess.CREATE_NEW_CONSOLE, timeout=60)
        check("zblock's output to a console", console.returncode == 0, str(console.returncode))


work = zbtest.work_folder("agent-start")
output_targets(work)
started_by_zblock(work)
started_by_the_user(work)
print("FAILS:", fails)
sys.exit(1 if fails else 0)
