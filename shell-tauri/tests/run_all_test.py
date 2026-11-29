"""Tests of run_all.py that start no test: the choice of tests, the verdict of a run, the
environment of a test, and the questions before the focus and the installer tests.

    python shell-tauri/tests/run_all_test.py
"""
import argparse
import contextlib
import io
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
import run_all  # noqa: E402


def args(**on):
    names = ("list", "no_window", "focus", "slow", "perf", "install")
    return argparse.Namespace(**{n: on.get(n, False) for n in names})


def names(tests):
    return [t.name for t in tests]


class Choice(unittest.TestCase):
    def test_no_switch_is_the_default_group(self):
        tests = run_all.chosen(args())
        self.assertEqual(names(tests), names(run_all.groups()["default"]))

    def test_the_default_group_has_no_focus_and_no_installer(self):
        tests = run_all.groups()["default"]
        self.assertFalse(any(t.focus for t in tests))
        for name in ("placement.py", "update_e2e.py", "updates.py", "updates_page.py", "perf.py"):
            self.assertNotIn(name, names(tests))

    def test_every_focus_test_has_the_focus_switch(self):
        self.assertTrue(all(t.focus for t in run_all.groups()["focus"]))

    def test_a_group_switch_runs_only_that_group(self):
        self.assertEqual(names(run_all.chosen(args(install=True))), ["update_e2e.py"])
        self.assertEqual(names(run_all.chosen(args(perf=True))), ["perf.py"])

    def test_no_window_keeps_only_the_tests_without_a_window(self):
        tests = run_all.chosen(args(no_window=True))
        self.assertTrue(tests)
        self.assertFalse(any(t.window for t in tests))

    def test_every_script_of_the_folder_is_in_a_group(self):
        listed = {t.command[2] for g in run_all.groups().values() for t in g if t.command[0] == sys.executable}
        here = os.path.dirname(os.path.abspath(run_all.__file__))
        tools = {"zbtest.py", "run_all.py", "foreground_check.py", "desktop.py"}
        for name in sorted(os.listdir(here)):
            if name.endswith(".py") and name not in tools:
                self.assertIn(os.path.join(here, name), listed, name)


class Verdict(unittest.TestCase):
    plain = run_all.Test("a.py", ["x"])
    focus = run_all.Test("b.py", ["x"], focus=True)

    def test_exit_zero_passes(self):
        self.assertEqual(run_all.outcome(self.plain, 0, ["PASS one"]), ("PASS", ""))

    def test_another_exit_fails(self):
        self.assertEqual(run_all.outcome(self.plain, 1, ["FAIL one"]), ("FAIL", "exit 1"))

    def test_the_foreground_fails_a_run_without_the_focus(self):
        verdict = run_all.outcome(self.plain, 1, ["  9.00 the command ended with exit 0", run_all.TOOK_FOCUS + ":"])
        self.assertEqual(verdict, ("FAIL", "the app under test took the foreground window"))

    def test_a_focus_run_counts_the_tests_own_exit(self):
        lines = ["  9.00 the command ended with exit 0", run_all.TOOK_FOCUS + ":"]
        self.assertEqual(run_all.outcome(self.focus, 1, lines), ("PASS", ""))
        lines[0] = "  9.00 the command ended with exit 1"
        self.assertEqual(run_all.outcome(self.focus, 1, lines), ("FAIL", "exit 1"))
        self.assertEqual(run_all.outcome(self.focus, 1, ["no end line"]), ("FAIL", "it did not end"))

    def test_a_pass_with_a_skipped_check_is_skipped_and_names_it(self):
        lines = ["  3.76 SKIP a real key  [the window could not come to the front]", "  9.00 the command ended with exit 0",
                 run_all.TOOK_FOCUS + ":"]
        self.assertEqual(run_all.outcome(self.focus, 1, lines), ("SKIPPED", "not run: a real key"))
        self.assertEqual(run_all.outcome(self.plain, 0, ["PASS one", "SKIP another"]), ("SKIPPED", "not run: another"))

    def test_the_line_of_zbtest_skip_is_read_as_a_skip(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            run_all.zbtest.skip("a real key", "the window could not come to the front")
        line = out.getvalue().rstrip("\n")
        for lines in ([line], ["  4.39 " + line]):
            self.assertEqual(run_all.outcome(self.plain, 0, lines), ("SKIPPED", "not run: a real key"))

    def test_a_failure_wins_over_a_skipped_check(self):
        self.assertEqual(run_all.outcome(self.plain, 1, ["SKIP a real key  [why]", "FAIL one"]), ("FAIL", "exit 1"))


class Environment(unittest.TestCase):
    def test_a_run_without_the_focus_drops_an_inherited_switch(self):
        with mock.patch.dict(os.environ, {"ZB_TEST_FOCUS": "1"}):
            self.assertNotIn("ZB_TEST_FOCUS", run_all.environment(run_all.Test("a.py", ["x"])))

    def test_a_focus_run_sets_the_switch(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("ZB_TEST_FOCUS", None)
            self.assertEqual(run_all.environment(run_all.Test("a.py", ["x"], focus=True))["ZB_TEST_FOCUS"], "1")


def alive(pid):
    if os.name == "nt":
        out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"], capture_output=True, text=True).stdout
        return f'"{pid}"' in out
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


class TimeLimit(unittest.TestCase):
    def test_a_test_that_runs_too_long_ends_with_what_it_started(self):
        with tempfile.TemporaryDirectory() as work:
            note = os.path.join(work, "child.pid")
            # The test starts a child that would sleep for a minute, then sleeps itself.
            child = ("import subprocess, sys, time; "
                     "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); "
                     f"open({note!r}, 'w').write(str(p.pid)); time.sleep(60)")
            test = run_all.Test("sleeper", [sys.executable, "-c", child], window=False, minutes=0.05)
            start = time.time()
            with contextlib.redirect_stdout(io.StringIO()):
                run_all.run(test)
            self.assertLess(time.time() - start, 30)
            with open(note) as f:
                pid = int(f.read())
            end = time.time() + 10
            while alive(pid) and time.time() < end:
                time.sleep(0.2)
            self.assertFalse(alive(pid), f"the child {pid} still runs")


class SlowCalls(unittest.TestCase):
    def test_slow_calls_are_counted_and_named(self):
        lines = ["PASS a", run_all.zbtest.SLOW_CALL_NOTE + ": open took 70.0 s of 120 s"]
        self.assertEqual(run_all.slow_calls(lines), 1)
        out = io.StringIO()
        plant = run_all.Test("plant.py", [sys.executable, "plant.py"], window=False)
        with mock.patch.object(run_all, "chosen", return_value=[plant]), \
                mock.patch.object(run_all, "run", return_value=(0, lines)), \
                mock.patch.object(run_all.zbtest, "test_instance_folders", return_value={}), \
                contextlib.redirect_stdout(out):
            run_all.main([])
        self.assertIn("NOTE control calls took more than half their limit in: plant.py (1).", out.getvalue())


class Kills(unittest.TestCase):
    def test_the_kills_of_a_run_are_counted_from_its_lines(self):
        lines = ["PASS a", "  12.3 " + run_all.zbtest.KILLED_NOTE + ": it did not end within 30 s of the quit, after 31.0 s", "PASS b"]
        self.assertEqual(run_all.kills(lines), 1)
        self.assertEqual(run_all.kills(["PASS a"]), 0)

    def test_the_summary_names_the_tests_with_a_kill(self):
        out = io.StringIO()
        plant = run_all.Test("plant.py", [sys.executable, "plant.py"], window=False)
        with mock.patch.object(run_all, "chosen", return_value=[plant]), \
                mock.patch.object(run_all, "run", return_value=(0, [run_all.zbtest.KILLED_NOTE + ": x, after 1.0 s"])), \
                mock.patch.object(run_all.zbtest, "test_instance_folders", return_value={}), \
                contextlib.redirect_stdout(out):
            run_all.main([])
        self.assertIn("The kit had to kill an app that did not end on its quit in: plant.py (1).", out.getvalue())


class Leftovers(unittest.TestCase):
    """A test that leaves the folders of a test instance behind fails, with the folders named."""

    def test_only_a_new_folder_of_an_ended_run_counts(self):
        before = {"A": "zbtest-old1"}
        after = {"A": "zbtest-old1", "B": "zbtest-new1", "C": "zbtest-beside1"}
        self.assertEqual(run_all.left_behind(before, after, owned={"zbtest-beside1"}), ["B"])

    def test_a_folder_left_fails_a_pass_and_is_added_to_a_failure(self):
        self.assertEqual(run_all.with_leftovers("PASS", "", []), ("PASS", ""))
        self.assertEqual(run_all.with_leftovers("PASS", "", ["B"]), ("FAIL", "LEFTOVER, its checks ran without a failure: it left the folders of a test instance: B"))
        self.assertEqual(run_all.with_leftovers("SKIPPED", "not run: x", ["B"]),
                         ("FAIL", "LEFTOVER, its checks ran without a failure: it left the folders of a test instance: B"))
        self.assertEqual(run_all.with_leftovers("FAIL", "exit 1", ["B"]), ("FAIL", "exit 1; it left the folders of a test instance: B"))

    def test_the_plant_a_test_that_leaves_a_folder_fails_the_run(self):
        with tempfile.TemporaryDirectory() as base:
            env = {"APPDATA": base, "XDG_CONFIG_HOME": base, "LOCALAPPDATA": base, "XDG_DATA_HOME": base}
            folder = run_all.zbtest.config_folder("zbtest-plant1")

            def leaves_a_folder(test):
                os.makedirs(run_all.zbtest.config_folder("zbtest-plant1"))
                return 0, ["PASS a check"]

            out = io.StringIO()
            plant = run_all.Test("plant.py", [sys.executable, "plant.py"], window=False)
            with mock.patch.dict(os.environ, env), \
                    mock.patch.object(run_all, "chosen", return_value=[plant]), \
                    mock.patch.object(run_all, "run", side_effect=leaves_a_folder), \
                    mock.patch.object(run_all.zbtest, "_owned_instances", return_value=set()), \
                    contextlib.redirect_stdout(out):
                code = run_all.main([])
            self.assertEqual(code, 1, out.getvalue())
            self.assertIn("FAIL plant.py", out.getvalue())
            self.assertIn("LEFTOVER plant.py: LEFTOVER, its checks ran without a failure", out.getvalue())
            self.assertIn(os.path.join(base, os.path.basename(folder)), out.getvalue())


class Questions(unittest.TestCase):
    def quiet(self, argv, answer="", running=()):
        out = io.StringIO()
        with mock.patch("builtins.input", return_value=answer), \
                mock.patch.object(run_all, "zettelblock_running", return_value=list(running)), \
                mock.patch.object(run_all, "run") as run, contextlib.redirect_stdout(out):
            code = run_all.main(argv)
        return code, run, out.getvalue()

    def test_the_focus_tests_need_the_word(self):
        code, run, out = self.quiet(["--focus"], answer="yes")
        self.assertEqual(code, 1)
        run.assert_not_called()
        self.assertIn("nothing ran", out)

    @unittest.skipUnless(os.name == "nt", "the installer test runs on Windows only")
    def test_the_installer_test_is_refused_while_zettelblock_runs(self):
        code, run, out = self.quiet(["--install"], answer="install", running=["Zettelblock.exe"])
        self.assertEqual(code, 1)
        run.assert_not_called()
        self.assertIn("Refused", out)

    @unittest.skipUnless(os.name == "nt", "the installer test runs on Windows only")
    def test_the_installer_test_needs_the_word(self):
        code, run, out = self.quiet(["--install"], answer="ok")
        self.assertEqual(code, 1)
        run.assert_not_called()
        self.assertIn("Zettelblock Update Test", out)

    def test_list_runs_nothing(self):
        code, run, out = self.quiet(["--list"])
        self.assertEqual(code, 0)
        run.assert_not_called()
        self.assertIn("install:", out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
