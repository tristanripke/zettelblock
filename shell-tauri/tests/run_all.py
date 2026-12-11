"""Runs the app-level tests: the Python scripts in this folder, tests/e2e.py and tests/shell.cs.

    python shell-tauri/tests/run_all.py              the default group
    python shell-tauri/tests/run_all.py --list       the groups and their tests
    python shell-tauri/tests/run_all.py --no-window  only the tests that open no window
    python shell-tauri/tests/run_all.py --focus      the tests that need the keyboard focus
    python shell-tauri/tests/run_all.py --slow       the updater tests, which build their own app
    python shell-tauri/tests/run_all.py --perf       the performance test
    python shell-tauri/tests/run_all.py --install    the installer test (see below)

Build first: the page (npm run build in web) and the debug app (cargo build -p zettelblock-app
-p zblock in shell-tauri). The tests use the debug folder of CARGO_TARGET_DIR, or of
shell-tauri/target.

Each test runs as a process of its own, one after the other. On Windows every test that opens a
window runs inside foreground_check.py, which fails when the app under test owns the foreground
window at any moment, and starts it on a Windows desktop of its own, so its windows never reach
the person's screen. The default group never takes the keyboard focus: its apps start with
ZETTELBLOCK_NO_FOCUS=1, and a test that took the foreground fails the whole run.

--focus runs the tests and the blocks that need a focused window (ZB_TEST_FOCUS=1). They move
their window and can send real key input, so run them only while nobody uses the computer. The
script asks for the word "focus" first.

--install runs update_e2e.py: it builds, installs, updates and uninstalls a separate test copy,
"Zettelblock Update Test", with its own folder, Start menu entry and registry keys, and checks
that the normal install stays as it was. Its window takes the focus. The script prints what the
test changes, refuses while any Zettelblock runs, and asks for the word "install" first.

A test that passed but could not run one of its checks (a zbtest.skip line, for example a real
key press when the window could not come to the front) is SKIPPED, not PASS: the summary names
the checks that did not run.

A test that leaves the folders of a test instance behind fails, and the run names each folder. A
LEFTOVER line tells such a failure apart from a failed check: it says whether the test's own checks
ran without a failure.
The summary also counts the times the kit had to kill an app that did not end on its quit
(zbtest.KILLED_NOTE), per test, and the control calls that took more than half their limit
(zbtest.SLOW_CALL_NOTE).
Folders that were there before the test, and those of a run that still runs beside it, do not count.

The exit code is 1 when a test fails, else 0.
"""
import argparse
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import zbtest  # noqa: E402

FOREGROUND = os.path.join(HERE, "foreground_check.py")
TOOK_FOCUS = "FAIL the app under test owned the foreground window"
ENDED = "the command ended with exit "
# A zbtest.skip line, also behind the time stamp of foreground_check.py.
SKIP_LINE = re.compile(r"^\s*(?:\d+\.\d+ )?SKIP (.+?)(?:  \[.*\])?$")


class Test:
    """One test: a name, its command, whether it opens a window, and where it can run."""

    def __init__(self, name, command, window=True, windows_only=False, focus=False, minutes=20):
        self.name, self.command, self.window = name, command, window
        self.windows_only, self.focus, self.minutes = windows_only, focus, minutes


def script(name, *args, **kw):
    return Test(name, [sys.executable, "-P", os.path.join(HERE, name), *args], **kw)


def shell_cs(focus=False):
    debug = os.path.dirname(zbtest.app_path())
    name = "tests/shell.cs" + (" (focus)" if focus else "")
    return Test(name, ["dotnet", "run", os.path.join(zbtest.REPO, "tests", "shell.cs"), "--", debug, debug],
                windows_only=True, focus=focus, minutes=30)


def groups():
    """The tests of each group, in the order they run."""
    app = zbtest.app_path()
    debug = os.path.dirname(app)
    return {
        "default": [
            script("zbtest_test.py", window=False), script("desktop_test.py", window=False),
            script("run_all_test.py", window=False),
            script("macos_package_test.py", window=False), script("perf_report_test.py", window=False),
            script("latest_json.py", window=False),
            script("save_page.py"), script("save_race.py"), script("recovery.py"), script("br_page.py"),
            script("reload_page.py"), script("closed_tables.py"), script("html_page.py"), script("notices_page.py"),
            script("table_sizes_page.py"), script("undo_page.py"), script("error_paths.py", "--app", app),
            script("language.py", "--app", app), script("panes_page.py"), script("panes.py"), script("agent_start.py"),
            script("agent_new_tab.py"),
            script("panes_window.py", windows_only=True), script("unsaved.py"), script("window_colour.py", windows_only=True),
            script("start_failure.py", windows_only=True),
            script("quit_restart.py", windows_only=True), script("stale_webview.py", windows_only=True),
            script("wire_golden.py", "--app", app), script("package_start.py", "--dir", debug, windows_only=True),
            Test("tests/e2e.py", [sys.executable, "-P", os.path.join(zbtest.REPO, "tests", "e2e.py")]),
            shell_cs(),
        ],
        "focus": [
            script("placement.py", "--app", app, windows_only=True, focus=True),
            script("br_page.py", focus=True),
            script("panes_window.py", windows_only=True, focus=True),
            script("agent_start_focus.py", windows_only=True, focus=True),
            shell_cs(focus=True),
        ],
        "slow": [script("updates.py", windows_only=True, minutes=60), script("updates_page.py", windows_only=True, minutes=60)],
        "perf": [script("perf.py", "--app", app, minutes=30)],
        "install": [script("update_e2e.py", windows_only=True, minutes=60)],
    }


def chosen(args):
    """The tests to run for the switches: the named groups, or the default group, and with
    --no-window only those that open no window."""
    names = [g for g in ("focus", "slow", "perf", "install") if getattr(args, g)] or ["default"]
    tests = [t for g in names for t in groups()[g]]
    return [t for t in tests if not t.window] if args.no_window else tests


def skipped(lines):
    """The labels of the checks that a script skipped (its zbtest.skip lines), with or without the
    time stamp that foreground_check.py puts in front."""
    found = []
    for line in lines:
        match = SKIP_LINE.match(line)
        if match:
            found.append(match.group(1))
    return found


def outcome(test, code, lines):
    """PASS, FAIL or a FAIL that names the reason, from the exit code and the output of a run.
    In a focus run the wrapper's foreground FAIL is expected, so the test's own exit code counts.
    A run that passed but skipped a check is SKIPPED, with the checks that did not run."""
    if test.focus and test.window:
        ended = [line for line in lines if ENDED in line]
        if not ended:
            return "FAIL", "it did not end"
        own = ended[-1].rsplit(ENDED, 1)[1].strip()
        verdict = ("PASS", "") if own == "0" else ("FAIL", f"exit {own}")
    elif any(TOOK_FOCUS in line for line in lines):
        return "FAIL", "the app under test took the foreground window"
    else:
        verdict = ("PASS", "") if code == 0 else ("FAIL", f"exit {code}")
    skips = skipped(lines)
    if verdict[0] == "PASS" and skips:
        return "SKIPPED", "not run: " + "; ".join(skips)
    return verdict


def left_behind(before, after, owned):
    """The folders of test instances that a test left: in after ({path: instance}) and not in
    before, and not of an instance that a run that still runs owns."""
    return sorted(path for path, instance in after.items() if path not in before and instance not in owned)


def slow_calls(lines):
    """How many control calls of a run took more than half their limit, from its lines."""
    return sum(1 for line in lines if zbtest.SLOW_CALL_NOTE in line)


def kills(lines):
    """How often the kit had to kill the app under test in a run, from its lines."""
    return sum(1 for line in lines if zbtest.KILLED_NOTE in line)


def with_leftovers(verdict, why, left):
    """The verdict of a test that left folders behind: FAIL, with the folders named, and whether the
    test's own checks ran without a failure."""
    if not left:
        return verdict, why
    named = "it left the folders of a test instance: " + ", ".join(left)
    if verdict == "FAIL":
        return "FAIL", f"{why}; {named}" if why else named
    return "FAIL", f"LEFTOVER, its checks ran without a failure: {named}"


def environment(test):
    env = dict(os.environ)
    if test.focus:
        env["ZB_TEST_FOCUS"] = "1"
    else:
        # A run without the focus never inherits the switch.
        env.pop("ZB_TEST_FOCUS", None)
    return env


def run(test):
    """Runs one test, prints its output as it comes, and returns its exit code and its lines."""
    command = test.command
    if test.window and os.name == "nt":
        command = [sys.executable, "-P", FOREGROUND, *command]
    # Outside Windows the test gets a process group of its own, so that a test that runs too long
    # can be ended together with the app it started.
    proc = subprocess.Popen(command, cwd=zbtest.REPO, env=environment(test), stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                            start_new_session=os.name != "nt")
    timer = threading.Timer(test.minutes * 60, end_tree, [proc])
    timer.start()
    lines = []
    try:
        for line in proc.stdout:
            line = line.rstrip()
            lines.append(line)
            print("    " + line, flush=True)
        code = proc.wait()
    finally:
        timer.cancel()
        proc.stdout.close()
    if code != 0 and not lines:
        lines.append(f"(no output, exit {code})")
    return code, lines


def end_tree(proc):
    """Ends a test that ran too long, with every process it started."""
    print("    the test ran too long, so it is ended", flush=True)
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True)
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            proc.kill()


def zettelblock_running():
    """The Zettelblock programs that run now, of any instance (Windows)."""
    out = subprocess.run(["tasklist", "/FO", "CSV", "/NH"], capture_output=True, text=True).stdout
    names = ("zettelblock.exe", "zettelblockupdtest.exe")
    return [line.split('","')[0].strip('"') for line in out.splitlines() if line.split('","')[0].strip('"').lower() in names]


def confirm(word, text):
    print(text, flush=True)
    try:
        answer = input(f'Type "{word}" to go on: ')
    except EOFError:
        answer = ""
    return answer.strip() == word


def main(argv=None):
    ap = argparse.ArgumentParser(description="Runs the app-level tests.")
    ap.add_argument("--list", action="store_true", help="print the groups and their tests")
    ap.add_argument("--no-window", action="store_true", help="only the tests that open no window")
    ap.add_argument("--focus", action="store_true", help="the tests that need the keyboard focus")
    ap.add_argument("--slow", action="store_true", help="the updater tests, which build their own app")
    ap.add_argument("--perf", action="store_true", help="the performance test")
    ap.add_argument("--install", action="store_true", help="the installer test, which installs a test copy")
    args = ap.parse_args(argv)

    if args.list:
        for name, tests in groups().items():
            print(f"{name}:")
            for t in tests:
                notes = [n for n, on in (("no window", not t.window), ("Windows only", t.windows_only), ("focus", t.focus)) if on]
                print(f"  {t.name}" + (f"  ({', '.join(notes)})" if notes else ""))
        return 0

    if args.install:
        if os.name != "nt":
            print("The installer test runs on Windows only.")
            return 1
        running = zettelblock_running()
        if running:
            print(f"Refused: Zettelblock runs now ({', '.join(running)}). Quit every Zettelblock window first.")
            return 1
        if not confirm("install", "The installer test builds and installs \"Zettelblock Update Test\" into "
                       "%LOCALAPPDATA%\\Programs\\Zettelblock Update Test, with an Apps entry, a Start menu entry and "
                       "the registry key HKCU\\Software\\zettelblock\\Zettelblock Update Test. It updates it, uninstalls "
                       "it, and checks that the normal install stays as it was. Its window takes the keyboard focus."):
            print("Stopped: nothing ran.")
            return 1
    if args.focus and not confirm("focus", "The focus tests move their window and can send real key input. "
                                  "Nobody may use the computer while they run."):
        print("Stopped: nothing ran.")
        return 1

    results = []
    killed = []
    slow = []
    for test in chosen(args):
        if test.windows_only and os.name != "nt":
            results.append((test.name, "SKIP", "Windows only"))
            print(f"SKIP {test.name}: Windows only", flush=True)
            continue
        if test.command[0] == "dotnet" and not shutil.which("dotnet"):
            results.append((test.name, "SKIP", "dotnet is not installed"))
            print(f"SKIP {test.name}: dotnet is not installed", flush=True)
            continue
        print(f"RUN  {test.name}", flush=True)
        start = time.time()
        before = zbtest.test_instance_folders()
        code, lines = run(test)
        verdict, why = outcome(test, code, lines)
        verdict, why = with_leftovers(verdict, why, left_behind(before, zbtest.test_instance_folders(), zbtest._owned_instances()))
        if why.startswith("LEFTOVER"):
            print(f"LEFTOVER {test.name}: {why}", flush=True)
        if kills(lines):
            killed.append(f"{test.name} ({kills(lines)})")
        if slow_calls(lines):
            slow.append(f"{test.name} ({slow_calls(lines)})")
        results.append((test.name, verdict, why))
        print(f"{verdict} {test.name}  ({time.time() - start:.0f} s){'  ' + why if why else ''}", flush=True)

    print("\nSummary:")
    for name, verdict, why in results:
        print(f"  {verdict} {name}" + (f"  [{why}]" if why else ""))
    failed = [name for name, verdict, _ in results if verdict == "FAIL"]
    partial = [name for name, verdict, _ in results if verdict == "SKIPPED"]
    took = [name for name, verdict, why in results if why == "the app under test took the foreground window"]
    if took:
        print(f"The app took the foreground in: {', '.join(took)}. That run fails as a whole.")
    if killed:
        print(f"The kit had to kill an app that did not end on its quit in: {', '.join(killed)}.")
    if slow:
        print(f"NOTE control calls took more than half their limit in: {', '.join(slow)}.")
    print(f"{len(results) - len(failed)} of {len(results)} without a failure"
          + (f", {len(partial)} of them with checks that did not run: {', '.join(partial)}." if partial else "."))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
