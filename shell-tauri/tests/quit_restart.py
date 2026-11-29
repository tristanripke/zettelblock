"""Live check, Windows, debug build: a start soon after the app ended shows its page.

The web view of an app that ended keeps closing for a moment, and a start right after it meets
that web view still running in the instance's data folder. The new start must wait for it or work
beside it: it must neither fail nor stay without its page. Each round ends the app, waits a delay,
and starts it again in the same instance. The app ends in two ways: a normal quit (zbtest.stop),
with delays of 0 to 5 s, and a kill of the app's process alone (taskkill /F), after which its web
view shuts itself down, with delays of 0 to 2 s. Each start must keep running and show its page
within 15 s. Each round prints which processes of the old web view still ran when the new start
began, and how long the page took.
It sends no key input.

    npm run build (in web), then cargo build -p zettelblock-app
    python shell-tauri/tests/quit_restart.py
"""
import os
import statistics
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

if os.name != "nt":
    zbtest.skip("a start soon after the app ended", "Windows only")
    sys.exit(0)

# How the app ends, and the delays before the next start.
ENDS = (("quit", (0.0, 0.5, 1.0, 2.0, 3.0, 5.0)), ("kill", (0.0, 0.5, 1.0, 2.0)))
ROUNDS = 5
TOTAL = ROUNDS * sum(len(delays) for _, delays in ENDS)
PAGE_BOUND = 15.0
INSTANCE = zbtest.unique_instance("quitrestart")


def page_ready(c, proc, bound):
    """Seconds until the page answers, or None within the bound or when the app ended. eval answers
    only after the page's ready, and one call can wait longer than the bound."""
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


def end_app(how, c, proc):
    """Ends the app: a normal quit, or a kill of its process alone, after which the start waits
    until the old process has released the control channel."""
    if how == "quit":
        zbtest.stop(c, proc)
        return
    subprocess.run(["taskkill", "/F", "/PID", str(proc.pid)], capture_output=True)
    proc.wait(15)
    c.close()
    start = time.time()
    while time.time() - start < 15:
        try:
            zbtest.Client(INSTANCE, 0.5).close()
        except RuntimeError:
            return
        time.sleep(0.05)


work = zbtest.work_folder("quitrestart")
doc = os.path.join(work, "a.md")
with open(doc, "w", encoding="utf-8", newline="\n") as f:
    f.write("# a\n\nText.\n")

current = None
logs = []
times = []
try:
    log = open(os.path.join(work, "app-0.txt"), "w+b")
    logs.append(log)
    proc = subprocess.Popen([zbtest.app_path(), doc], env=zbtest.app_env(INSTANCE), stdout=log, stderr=subprocess.STDOUT, **zbtest.launch_options())
    current = (proc, zbtest.Client(INSTANCE, 30))
    check("the first start shows its page", page_ready(current[1], proc, 60) is not None)
    n = 0
    for how, delay in [(how, delay) for how, delays in ENDS for delay in delays]:
        for _ in range(ROUNDS):
            n += 1
            proc, c = current
            # The web view of the app that ends: its processes, with their start times.
            old = zbtest.process_tree(proc.pid)
            old.pop(proc.pid, None)
            end_app(how, c, proc)
            current = None
            end_code = proc.returncode
            time.sleep(delay)
            left = running(old)
            log = open(os.path.join(work, f"app-{n}.txt"), "w+b")
            logs.append(log)
            t = time.time()
            proc = subprocess.Popen([zbtest.app_path(), doc], env=zbtest.app_env(INSTANCE), stdout=log, stderr=subprocess.STDOUT, **zbtest.launch_options())
            try:
                c = zbtest.Client(INSTANCE, 30)
            except RuntimeError as e:
                check(f"round {n} ({how}, delay {delay} s): the start opens its control channel", False, str(e))
                proc.kill()
                proc.wait(30)
                continue
            current = (proc, c)
            ready = page_ready(c, proc, PAGE_BOUND)
            took = round(time.time() - t, 2)
            alive = proc.poll() is None
            print(f"round {n}: {how}, delay {delay} s, the app ended with {end_code}, old web view processes still running {len(left)} of {len(old)} {left}, page after {took} s", flush=True)
            if ready is None or not alive:
                log.seek(0)
                tail = log.read().decode("utf-8", errors="replace").strip().splitlines()[-3:]
                check(f"round {n} ({how}, delay {delay} s): the start runs and shows its page within {PAGE_BOUND:.0f} s", False, f"{took} s, running {alive}, exit {proc.returncode}, {' | '.join(tail)}")
                if not alive:
                    current = None
                continue
            times.append(took)
    check(f"every start after a quit or a kill showed its page ({TOTAL} rounds)", not fails, f"{len(times)} of {TOTAL}")
    if times:
        print(f"TIMES start to page: median {statistics.median(times):.2f} s, max {max(times):.2f} s", flush=True)
finally:
    if current:
        tree = zbtest.process_tree(current[0].pid)
        zbtest.stop(current[1], current[0])
        zbtest.wait_ended(tree)
    for log in logs:
        log.close()
    zbtest.remove_instance_folders(INSTANCE)

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
