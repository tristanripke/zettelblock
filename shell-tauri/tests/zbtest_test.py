"""Tests of zbtest.py that need no app: the instance names, the folders of an instance, the
PASS and FAIL lines, until, the environment of the app under test, and the cleanup when a test or the
app fails.

    python shell-tauri/tests/zbtest_test.py
"""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402


# The folder of the default instance on this system. Windows and macOS file names ignore case.
OWN = "zettelblock" if sys.platform.startswith("linux") else "Zettelblock"

# These tests start no app, and they run on the person's desktop, so the start checks of zbtest
# see the desktop of the tests. The class OwnDesktopRule tests the rule itself.
mock.patch.object(zbtest, "current_desktop", return_value="zb-tests").start()
# unique_instance() removes the folders of ended test instances. Here it does not, so the tests never
# read the person's own folders. The class EndedInstances tests the removal on folders of its own.
REMOVE_ENDED_INSTANCES = zbtest.remove_ended_instances
mock.patch.object(zbtest, "remove_ended_instances").start()
# The cleanup ends the WebView2 processes of the instance. Here it does not, so the tests never list or end
# the person's own processes. The class InstanceWebView tests it with lists of its own.
END_INSTANCE_WEB_VIEW = zbtest.end_instance_web_view
mock.patch.object(zbtest, "end_instance_web_view").start()
# stop() sends its close request to the app's own window, found by the process id. The tests use made
# up ids, which can name a real process of the person, so here no window is ever found or closed. The
# test of that path gives a window of its own.
mock.patch.object(zbtest, "_app_windows", return_value=[]).start()
# A test that reaches a real close request without a patch of its own fails: no WM_CLOSE and no
# taskkill of these tests can reach a process of the person.
mock.patch.object(zbtest, "_post_close", side_effect=AssertionError("a unit test reached a real WM_CLOSE")).start()
_REAL_RUN = subprocess.run


def _run_without_taskkill(args, *rest, **kw):
    if isinstance(args, (list, tuple)) and args and str(args[0]).lower().startswith("taskkill"):
        raise AssertionError(f"a unit test reached a real taskkill: {args}")
    return _REAL_RUN(args, *rest, **kw)


mock.patch("subprocess.run", side_effect=_run_without_taskkill).start()


@contextlib.contextmanager
def config_base():
    """A temporary folder in place of the folders that hold the settings and the web view data."""
    with tempfile.TemporaryDirectory() as base:
        env = {"APPDATA": base, "XDG_CONFIG_HOME": base, "LOCALAPPDATA": base, "XDG_DATA_HOME": base}
        with mock.patch.dict(os.environ, env), mock.patch("os.path.expanduser", lambda p: p.replace("~", base)):
            yield base


class InstanceNames(unittest.TestCase):
    def test_a_name_the_app_keeps_is_accepted(self):
        for name in ("e2e", "dev", "zbtest-savepage12345", "a-b_C9", "x" * 32):
            self.assertEqual(zbtest.instance_name(name), name)

    def test_an_empty_missing_or_changed_name_is_refused(self):
        for name in ("", None, " ", "a b", "a/b", "..", "x" * 33, "über", 7):
            with self.assertRaises(ValueError, msg=repr(name)):
                zbtest.instance_name(name)

    def test_unique_instance_is_a_test_instance(self):
        name = zbtest.unique_instance("savepage")
        self.assertRegex(name, r"^zbtest-savepage\d{1,5}$")
        self.assertTrue(zbtest.is_test_instance(name))
        with self.assertRaises(ValueError):
            zbtest.unique_instance("")

    def test_only_a_prefixed_name_is_a_test_instance(self):
        for name in ("dev", "e2e", "", None, "zbtest-", "Zettelblock", "xzbtest-a"):
            self.assertFalse(zbtest.is_test_instance(name), repr(name))

    def test_the_client_refuses_a_bad_name_before_it_connects(self):
        with self.assertRaises(ValueError):
            zbtest.Client("", timeout=0)


class SettingsFolder(unittest.TestCase):
    def test_the_folder_has_the_name_the_app_uses(self):
        folder = os.path.basename(zbtest.config_folder("e2e"))
        self.assertEqual(folder, "zettelblock-e2e" if sys.platform.startswith("linux") else "Zettelblock-e2e")

    def test_the_web_view_data_is_where_the_app_keeps_it(self):
        path = zbtest.webview_folder("e2e")
        self.assertEqual(os.path.basename(path), "e2e")
        self.assertEqual(os.path.basename(os.path.dirname(path)), "instances")
        self.assertEqual(os.path.basename(os.path.dirname(os.path.dirname(path))), "app.zettelblock")
        self.assertEqual(zbtest.instance_folders("e2e"), [zbtest.config_folder("e2e"), path])

    def test_a_test_instance_is_cleaned_and_nothing_else(self):
        with config_base():
            mine = zbtest.instance_folders("zbtest-unit1")
            settings_parent = os.path.dirname(mine[0])
            instances = os.path.dirname(mine[1])
            others = [os.path.join(settings_parent, n) for n in (OWN, OWN + "-dev", OWN + "-zbtest-unit2")]
            # The web view data of the person's own instance, of dev and of another test.
            others += [os.path.join(os.path.dirname(instances), "EBWebView"), os.path.join(instances, "dev"),
                       os.path.join(instances, "zbtest-unit2")]
            for p in [*mine, *others]:
                os.makedirs(p)
            zbtest.remove_instance_folders("zbtest-unit1")
            for p in mine:
                self.assertFalse(os.path.exists(p), p)
            for p in others:
                self.assertTrue(os.path.exists(p), p)

    def test_dev_is_refused(self):
        with config_base():
            folders = zbtest.instance_folders("dev")
            for p in folders:
                os.makedirs(p)
            with self.assertRaises(ValueError):
                zbtest.remove_instance_folders("dev")
            for p in folders:
                self.assertTrue(os.path.exists(p), p)

    def test_the_default_instance_is_refused(self):
        with config_base() as base:
            own = [os.path.join(base, OWN), os.path.join(base, "app.zettelblock")]
            for p in own:
                os.makedirs(p)
            for name in ("", None, "zbtest-"):
                with self.assertRaises(ValueError, msg=repr(name)):
                    zbtest.remove_instance_folders(name)
            for p in own:
                self.assertTrue(os.path.exists(p), p)

    def test_a_known_fixed_test_name_is_cleaned_and_no_other(self):
        with config_base():
            mine = zbtest.instance_folders("wiregolden")
            others = zbtest.instance_folders("dev")
            for p in [*mine, *others]:
                os.makedirs(p)
            zbtest.remove_fixed_test_instance("wiregolden")
            for p in mine:
                self.assertFalse(os.path.exists(p), p)
            for name in ("dev", "e2e", "", None, "zbtest-x"):
                with self.assertRaises(ValueError, msg=repr(name)):
                    zbtest.remove_fixed_test_instance(name)
            for p in others:
                self.assertTrue(os.path.exists(p), p)

    def test_a_folder_that_stays_is_named_in_a_note(self):
        with config_base():
            folders = zbtest.instance_folders("zbtest-unit7")
            for p in folders:
                os.makedirs(p)
            with mock.patch.object(zbtest.shutil, "rmtree", lambda p, ignore_errors=False: None), \
                    contextlib.redirect_stderr(io.StringIO()) as err:
                zbtest.remove_instance_folders("zbtest-unit7", wait=0.3)
            for p in folders:
                self.assertIn(p, err.getvalue())
                self.assertTrue(err.getvalue().startswith("NOTE "))

    def test_each_folder_gets_its_own_wait(self):
        with config_base():
            settings, webview = zbtest.instance_folders("zbtest-unit8")
            for p in (settings, webview):
                os.makedirs(p)
            real = zbtest.shutil.rmtree
            calls = []

            def held(p, ignore_errors=False):
                # The settings folder stays held for the whole wait, the web view folder for one try.
                calls.append(p)
                if p == webview and calls.count(p) > 1:
                    real(p, ignore_errors=ignore_errors)

            with mock.patch.object(zbtest.shutil, "rmtree", held), contextlib.redirect_stderr(io.StringIO()):
                zbtest.remove_instance_folders("zbtest-unit8", wait=0.5)
            self.assertTrue(os.path.exists(settings))
            self.assertFalse(os.path.exists(webview))

    def test_a_folder_held_for_a_moment_is_still_removed(self):
        with config_base():
            folders = zbtest.instance_folders("zbtest-unit3")
            for p in folders:
                os.makedirs(p)
            real = zbtest.shutil.rmtree
            calls = []

            def held_once(p, ignore_errors=False):
                calls.append(p)
                if calls.count(p) > 1:
                    real(p, ignore_errors=ignore_errors)

            with mock.patch.object(zbtest.shutil, "rmtree", held_once):
                zbtest.remove_instance_folders("zbtest-unit3")
            for p in folders:
                self.assertFalse(os.path.exists(p), p)
                self.assertGreater(calls.count(p), 1)


@contextlib.contextmanager
def work_base():
    """A temporary folder in place of the temp folder of the system. The exit hooks that
    work_folder registers are caught, so a test runs them itself."""
    with tempfile.TemporaryDirectory() as base:
        hooks = []
        with mock.patch.object(zbtest, "work_root", lambda: os.path.join(base, "zb-tests")), \
                mock.patch.object(zbtest.atexit, "register", lambda f, *a: hooks.append((f, a))):
            yield base, hooks


def run_hooks(hooks, **kw):
    for f, a in hooks:
        f(*a, **kw)


def ended_pid():
    """The id of a process that has ended."""
    p = subprocess.Popen([sys.executable, "-c", "pass"])
    p.wait()
    return p.pid


class PowerShellOutput(unittest.TestCase):
    """The output of PowerShell is read as UTF-8, and output that does not read is None."""

    def test_powershell_output_is_read_as_utf8_and_trouble_is_none(self):
        line = 'msedgewebview2.exe --user-data-dir="D:\\data\\J\u00f6rg\\x" --y'
        rows = [{"ProcessId": 7, "CommandLine": line}]
        self.assertEqual(zbtest.read_json_output(0, json.dumps(rows, ensure_ascii=False).encode("utf-8")), rows)
        self.assertIsNone(zbtest.read_json_output(0, b'[{"CommandLine": "D:\\\\data\\\\J\x94rg"}]'), "the console code page")
        self.assertIsNone(zbtest.read_json_output(1, b"[]"))
        self.assertIsNone(zbtest.read_json_output(0, None))
        self.assertIsNone(zbtest.read_json_output(0, b"not json"))
        self.assertEqual(zbtest.read_json_output(0, b"  "), [])

    def test_a_web_view_list_that_cannot_be_read_is_none(self):
        with mock.patch.object(zbtest.os, "name", "nt"), mock.patch.object(zbtest, "powershell_json", return_value=None):
            self.assertIsNone(zbtest.webview_processes())
        with mock.patch.object(zbtest.os, "name", "nt"), \
                mock.patch.object(zbtest, "powershell_json", return_value={"ProcessId": 9, "CommandLine": None}):
            self.assertEqual(zbtest.webview_processes(), [(9, "")])


class EndedInstances(unittest.TestCase):
    """The folders of ended test instances go, and nothing else, on folders of the test's own."""

    OTHERS = ("dev", "e2e", "wiregolden", "panes12345", "zbtest-")

    def setUp(self):
        self.base = self.enterContext(config_base())
        work = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(mock.patch.object(zbtest, "work_root", return_value=work))
        self.channels = self.enterContext(mock.patch.object(zbtest, "_open_channels", return_value=set()))
        self.webviews = self.enterContext(mock.patch.object(zbtest, "webview_processes", return_value=[]))
        # The person's own instance, the fixed names, an old name without the prefix, and the prefix
        # alone, each with both folders.
        os.makedirs(os.path.join(os.path.dirname(zbtest.config_folder("x")), OWN))
        for name in self.OTHERS:
            for folder in zbtest.instance_folders(name):
                os.makedirs(folder)

    def make(self, *names):
        for name in names:
            for folder in zbtest.instance_folders(name):
                os.makedirs(folder)
                with open(os.path.join(folder, "settings.json"), "w") as fh:
                    fh.write("{}")

    def others_stay(self):
        self.assertTrue(os.path.isdir(os.path.join(os.path.dirname(zbtest.config_folder("x")), OWN)))
        for name in self.OTHERS:
            for folder in zbtest.instance_folders(name):
                self.assertTrue(os.path.isdir(folder), folder)

    def test_only_the_folders_of_an_ended_test_instance_go(self):
        self.make("zbtest-gone1")
        REMOVE_ENDED_INSTANCES()
        for folder in zbtest.instance_folders("zbtest-gone1"):
            self.assertFalse(os.path.exists(folder), folder)
        self.others_stay()

    def test_an_owned_or_running_instance_keeps_its_folders(self):
        self.make("zbtest-mine1", "zbtest-app1", "zbtest-web1", "zbtest-gone1")
        zbtest._own_instance("zbtest-mine1")
        self.channels.side_effect = lambda instances: {i for i in instances if i == "zbtest-app1"}
        web = os.path.join(zbtest.webview_folder("zbtest-web1"), "EBWebView")
        self.webviews.return_value = [(41, f'"msedgewebview2.exe" --type=renderer --user-data-dir="{web}" --x=1')]
        REMOVE_ENDED_INSTANCES()
        for name in ("zbtest-mine1", "zbtest-app1", "zbtest-web1"):
            for folder in zbtest.instance_folders(name):
                self.assertTrue(os.path.isdir(folder), folder)
        self.assertFalse(os.path.exists(zbtest.config_folder("zbtest-gone1")))
        self.others_stay()

    def test_nothing_goes_when_the_web_view_processes_cannot_be_listed(self):
        self.make("zbtest-gone1")
        self.webviews.return_value = None
        REMOVE_ENDED_INSTANCES()
        for folder in zbtest.instance_folders("zbtest-gone1"):
            self.assertTrue(os.path.isdir(folder), folder)

    def test_a_link_is_never_followed_or_removed(self):
        outside = self.enterContext(tempfile.TemporaryDirectory())
        with open(os.path.join(outside, "keep.txt"), "w") as fh:
            fh.write("a file outside")
        link = zbtest.webview_folder("zbtest-link1")
        if os.name == "nt":
            subprocess.run(["cmd", "/c", "mklink", "/J", link, outside], capture_output=True, check=True)
        else:
            os.symlink(outside, link)
        entry = next(e for e in os.scandir(os.path.dirname(link)) if e.name == "zbtest-link1")
        self.assertTrue(zbtest._is_link(entry), "a junction is a link")
        self.assertNotIn(link, zbtest.ended_instance_folders(zbtest._instance_listing(), set()))
        REMOVE_ENDED_INSTANCES()
        self.assertTrue(os.path.exists(os.path.join(outside, "keep.txt")))
        self.assertTrue(os.path.lexists(link))
        if os.name == "nt":
            os.rmdir(link)
        else:
            os.remove(link)

    def test_a_record_of_an_ended_run_owns_nothing_and_goes(self):
        zbtest._own_instance("zbtest-mine1")
        folder = zbtest._owners_folder()
        ended = os.path.join(folder, "zbtest-old1.999999")
        with open(ended, "w"):
            pass
        with mock.patch.object(zbtest, "process_runs", side_effect=lambda pid: pid != 999999):
            self.assertEqual(zbtest._owned_instances(), {"zbtest-mine1"})
        self.assertFalse(os.path.exists(ended))

    def test_a_folder_with_any_letter_is_matched(self):
        root = os.path.join(self.base, "J\u00f6rg", "app.zettelblock", "instances")
        self.assertEqual(zbtest.instance_of_web_view(os.path.join(root, "zbtest-a1", "EBWebView"), root), "zbtest-a1")

    def test_the_instance_is_read_from_the_web_view_folder(self):
        root = os.path.dirname(zbtest.webview_folder("x"))
        own_app = os.path.join(os.path.dirname(root), "EBWebView")
        self.assertEqual(zbtest.instance_of_web_view(os.path.join(root, "zbtest-a1", "EBWebView"), root), "zbtest-a1")
        self.assertIsNone(zbtest.instance_of_web_view(own_app, root), "the web view of the installed app")
        self.assertIsNone(zbtest.instance_of_web_view(root + "x" + os.sep + "zbtest-a1", root), "a folder beside the root")
        self.assertIsNone(zbtest.instance_of_web_view(None, root))
        self.assertEqual(zbtest.user_data_dir('a.exe --user-data-dir="C:\\x y\\EBWebView" --b'), "C:\\x y\\EBWebView")
        self.assertEqual(zbtest.user_data_dir("a.exe --user-data-dir=C:\\x\\EBWebView --b"), "C:\\x\\EBWebView")


class InstanceWebView(unittest.TestCase):
    """The cleanup ends only the WebView2 processes of the test instance's own folder."""

    def setUp(self):
        self.base = self.enterContext(config_base())
        self.root = os.path.dirname(zbtest.webview_folder("x"))

    def row(self, pid, folder, kind="renderer"):
        return pid, f'"C:\\Program Files\\EdgeWebView\\msedgewebview2.exe" --type={kind} --user-data-dir="{folder}" --x=1'

    def test_only_the_instances_own_web_view_processes_are_taken(self):
        own = os.path.join(self.root, "zbtest-a1", "EBWebView")
        rows = [
            self.row(1, own, "browser"),
            self.row(2, own),
            self.row(3, "\\\\?\\" + own.upper()),
            self.row(4, os.path.join(self.root, "zbtest-a10", "EBWebView")),
            self.row(5, os.path.join(os.path.dirname(self.root), "EBWebView")),
            self.row(6, os.path.join(self.base, "OtherApp", "EBWebView")),
            self.row(7, os.path.join(self.root, "dev", "EBWebView")),
            (8, "msedgewebview2.exe --type=gpu-process"),
        ]
        self.assertEqual(zbtest.webview_processes_of(rows, "zbtest-a1"), [1, 2, 3] if os.name == "nt" else [1, 2])

    def test_a_name_that_is_not_a_test_instance_is_refused(self):
        for name in ("dev", "e2e", "wiregolden", "panes12345"):
            with self.assertRaises(ValueError):
                zbtest.webview_processes_of([], name)

    def test_a_process_is_ended_only_while_its_id_names_the_listed_process(self):
        own = os.path.join(self.root, "zbtest-a1", "EBWebView")
        starts = {11: [100, 100, None], 12: [200, 999]}
        rows = [self.row(11, own), self.row(12, own)]
        calls = []
        with mock.patch.object(zbtest, "webview_processes", return_value=rows), \
                mock.patch.object(zbtest, "process_started", side_effect=lambda pid: starts[pid].pop(0) if starts[pid] else None), \
                mock.patch("subprocess.run", side_effect=lambda args, **kw: calls.append(args)):
            ended = END_INSTANCE_WEB_VIEW("zbtest-a1")
        self.assertEqual(ended, [11], "12 names another process by the time it would end")
        self.assertEqual(calls, [["taskkill", "/F", "/PID", "11"]])

    def test_the_cleanup_waits_and_ends_the_web_view_before_it_removes_the_folders(self):
        order = []
        proc = mock.Mock()
        proc.poll.return_value = None
        with mock.patch.object(zbtest, "process_tree", return_value={21: 5}), \
                mock.patch.object(zbtest, "stop", side_effect=lambda c, p: order.append("stop")), \
                mock.patch.object(zbtest, "process_started", side_effect=lambda pid: order.append("wait") or None), \
                mock.patch.object(zbtest, "end_instance_web_view", side_effect=lambda name: order.append("end " + name)), \
                mock.patch.object(zbtest, "remove_instance_folders", side_effect=lambda name: order.append("remove " + name)):
            zbtest._finish("zbtest-a1", proc, mock.Mock(), keep_settings=False, quiet=False)
        self.assertEqual(order, ["stop", "wait", "end zbtest-a1", "remove zbtest-a1"])

    def test_kept_settings_wait_for_the_tree_but_end_and_remove_nothing(self):
        # The next start of the same instance must not find its web view folder held. The tree is read
        # before the stop, since the processes of an ended app cannot be found.
        order = []
        proc = mock.Mock()
        proc.poll.return_value = None
        with mock.patch.object(zbtest, "stop", side_effect=lambda c, p: order.append("stop")), \
                mock.patch.object(zbtest, "process_tree", side_effect=lambda pid: order.append("tree") or {21: 5}), \
                mock.patch.object(zbtest, "process_started", side_effect=lambda pid: order.append("wait") or None), \
                mock.patch.object(zbtest, "end_instance_web_view") as end, \
                mock.patch.object(zbtest, "remove_instance_folders") as remove:
            zbtest._finish("dev", proc, mock.Mock(), keep_settings=True, quiet=False)
        self.assertEqual(order[:3], ["tree", "stop", "wait"])
        end.assert_not_called()
        remove.assert_not_called()


class WorkFolders(unittest.TestCase):
    def test_a_new_empty_folder_named_after_the_test_and_the_run(self):
        with work_base() as (_, hooks):
            path = zbtest.work_folder("panes-page")
            self.assertEqual(os.path.dirname(path), zbtest.work_root())
            self.assertTrue(os.path.basename(path).startswith(f"panes-page-{os.getpid()}-"))
            self.assertEqual(os.listdir(path), [])
            self.assertEqual(len(hooks), 1, "one exit hook for the folder")
            self.assertNotEqual(zbtest.work_folder("panes-page"), path, "each call makes a new folder")

    def test_a_name_the_app_would_change_is_refused(self):
        with work_base():
            self.assertRaises(ValueError, zbtest.work_folder, "../up")

    def test_the_folder_goes_at_the_end_with_what_it_holds(self):
        with work_base() as (_, hooks):
            path = zbtest.work_folder("unsaved")
            os.makedirs(os.path.join(path, "sub"))
            with open(os.path.join(path, "sub", "a.md"), "w") as fh:
                fh.write("x")
            run_hooks(hooks)
            self.assertFalse(os.path.exists(path))

    def test_a_read_only_file_does_not_keep_the_folder(self):
        with work_base() as (_, hooks):
            path = zbtest.work_folder("savepage")
            locked = os.path.join(path, "locked.md")
            with open(locked, "w") as fh:
                fh.write("x")
            os.chmod(locked, 0o444)
            run_hooks(hooks)
            self.assertFalse(os.path.exists(path))

    def test_zb_keep_work_keeps_it_marks_it_and_names_it(self):
        with work_base() as (_, hooks):
            path = zbtest.work_folder("errors")
            err = io.StringIO()
            with mock.patch.dict(os.environ, {zbtest.KEEP_WORK: "1"}), contextlib.redirect_stderr(err):
                run_hooks(hooks)
            self.assertTrue(os.path.isdir(path))
            self.assertTrue(os.path.isfile(os.path.join(path, zbtest.KEPT_MARK)))
            self.assertIn(path, err.getvalue())

    def test_a_held_folder_is_tried_again_then_named_in_a_note_and_the_test_goes_on(self):
        with work_base() as (_, hooks):
            path = zbtest.work_folder("lang")
            err = io.StringIO()
            with mock.patch.object(zbtest.shutil, "rmtree", lambda p, ignore_errors=False: None), \
                    contextlib.redirect_stderr(err):
                start = time.time()
                run_hooks(hooks, wait=0.4)
            self.assertGreaterEqual(time.time() - start, 0.4, "it tries for the whole wait")
            self.assertIn(path, err.getvalue())
            self.assertIn("NOTE", err.getvalue())

    def test_earlier_runs_go_unless_they_still_run_or_are_kept(self):
        with work_base():
            root = zbtest.work_root()
            ended = ended_pid()
            gone = os.path.join(root, f"panes-{ended}-abcd1234")
            kept = os.path.join(root, f"lang-{ended}-efgh5678")
            running = os.path.join(root, f"unsaved-{os.getpid()}-ijkl9012")
            other = os.path.join(root, "notes")
            for folder in (gone, kept, running, other):
                os.makedirs(folder)
            open(os.path.join(kept, zbtest.KEPT_MARK), "w").close()
            zbtest.work_folder("next")
            self.assertFalse(os.path.exists(gone), "the folder of an ended run goes")
            self.assertTrue(os.path.exists(kept), "a kept folder stays")
            self.assertTrue(os.path.exists(running), "the folder of a run that still runs stays")
            self.assertTrue(os.path.exists(other), "a folder that is no work folder stays")

    def test_the_folder_of_an_ended_run_goes_also_with_a_read_only_file(self):
        # A killed test can leave a file that it made read-only and would have made writable again.
        with work_base():
            root = zbtest.work_root()
            gone = os.path.join(root, f"recovery-{ended_pid()}-mnop3456")
            os.makedirs(gone)
            locked = os.path.join(gone, "locked.md")
            with open(locked, "w") as fh:
                fh.write("x")
            os.chmod(locked, 0o444)
            zbtest.work_folder("next")
            self.assertFalse(os.path.exists(gone))

    def test_a_running_process_is_seen_as_running_and_an_ended_one_is_not(self):
        self.assertTrue(zbtest.process_runs(os.getpid()))
        self.assertFalse(zbtest.process_runs(ended_pid()))


class WorkFolderRuns(unittest.TestCase):
    """Real runs of a small script that uses a work folder, ended in each way a test ends."""

    @staticmethod
    def child(base, ending, **kw):
        env = dict(os.environ, TMPDIR=base, TEMP=base, TMP=base)
        env.pop(zbtest.KEEP_WORK, None)
        code = (f"import sys; sys.path.insert(0, {os.path.dirname(os.path.abspath(zbtest.__file__))!r}); import zbtest\n"
                "p = zbtest.work_folder('child')\n"
                "open(p + '/a.md', 'w').write('x')\n"
                f"{ending}\n")
        return subprocess.Popen([sys.executable, "-c", code], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, **kw)

    def test_nothing_stays_after_a_pass_a_failed_check_an_error_or_sys_exit(self):
        for ending in ("pass", "zbtest.check('a check', False); sys.exit(zbtest.exit_code())",
                       "raise RuntimeError('the test broke')", "sys.exit(3)"):
            with self.subTest(ending=ending), tempfile.TemporaryDirectory() as base:
                p = self.child(base, ending)
                p.communicate(timeout=60)
                self.assertEqual(os.listdir(os.path.join(base, "zb-tests")), [], ending)

    def test_a_killed_run_leaves_its_folder_and_the_next_run_removes_it(self):
        with tempfile.TemporaryDirectory() as base:
            p = self.child(base, "print(p, flush=True)\nimport time; time.sleep(60)")
            left = p.stdout.readline().strip()
            p.kill()
            p.communicate(timeout=30)
            self.assertTrue(os.path.isdir(left), "a kill skips the removal")
            q = self.child(base, "pass")
            q.communicate(timeout=60)
            self.assertEqual(os.listdir(os.path.join(base, "zb-tests")), [], "the next run removes it")


class ProcessTree(unittest.TestCase):
    """A process whose child runs on after it ends, as the web view of a killed app does."""

    def test_the_tree_has_the_child_and_the_wait_ends_with_it(self):
        code = ("import subprocess, sys, time\n"
                "c = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
                "print(c.pid, flush=True)\n"
                "time.sleep(60)\n")
        p = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
        child = int(p.stdout.readline())
        try:
            tree = zbtest.process_tree(p.pid)
            self.assertLessEqual({p.pid, child}, set(tree))
            self.assertGreaterEqual(tree[child], tree[p.pid], "a child starts after its parent")
            p.kill()
            p.wait(30)
            with contextlib.redirect_stderr(io.StringIO()) as note:
                self.assertFalse(zbtest.wait_ended(tree, seconds=0.3), "the child still runs")
            self.assertIn(str(child), note.getvalue())
            os.kill(child, 9)
            self.assertTrue(zbtest.wait_ended(tree, seconds=30))
        finally:
            for pid in (p.pid, child):
                if zbtest.process_runs(pid):
                    os.kill(pid, 9)
            p.stdout.close()

    def test_a_process_is_its_id_and_its_start(self):
        me = zbtest.process_started(os.getpid())
        self.assertTrue(me)
        self.assertEqual(zbtest.process_started(os.getpid()), me, "the same process keeps its start")
        self.assertIsNone(zbtest.process_started(ended_pid()))

    def test_an_id_that_a_new_process_got_does_not_count_as_running(self):
        # This process stands for a new one that got the id of an ended process: the tree knew the
        # id with another start.
        stranger = {os.getpid(): zbtest.process_started(os.getpid()) + 1}
        start = time.time()
        self.assertTrue(zbtest.wait_ended(stranger, seconds=5))
        self.assertLess(time.time() - start, 1)

    def test_an_older_process_is_no_child_even_when_its_parent_id_says_so(self):
        # The test runner is older than the child it starts, so with the ids swapped in the table the
        # runner would be a child of the newer process, and the start time says it is not.
        c = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        try:
            zbtest.until(lambda: zbtest.process_runs(c.pid), 5)
            table = {c.pid: (0, 0), os.getpid(): (c.pid, 0)}
            with mock.patch.object(zbtest, "_processes", return_value=table):
                self.assertEqual(set(zbtest.process_tree(c.pid)), {c.pid})
        finally:
            c.kill()
            c.wait(30)


class AppStart(unittest.TestCase):
    def test_app_refuses_a_name_it_would_clean_and_did_not_make(self):
        with mock.patch("subprocess.Popen") as popen, mock.patch("shutil.rmtree") as rmtree:
            for name in ("", None, "a b", "dev", "e2e"):
                with self.assertRaises(ValueError, msg=repr(name)):
                    with zbtest.app(name):
                        pass
            popen.assert_not_called()
            rmtree.assert_not_called()

    def test_the_app_output_does_not_go_to_the_runner(self):
        # A temporary file, never a pipe that an app outliving its script would hold open.
        proc = mock.Mock(spec=subprocess.Popen)
        with mock.patch("subprocess.Popen", return_value=proc) as popen, \
                mock.patch.object(zbtest, "Client"), mock.patch.object(zbtest, "stop"), \
                mock.patch.object(zbtest, "remove_instance_folders"):
            with zbtest.app("zbtest-unit6", program="app"):
                pass
        out = popen.call_args.kwargs["stdout"]
        self.assertNotIn(out, (subprocess.PIPE, None))
        self.assertTrue(hasattr(out, "fileno") and out.closed, "a file of app(), closed when app() ends")
        self.assertIs(popen.call_args.kwargs["stderr"], subprocess.STDOUT)

    def test_a_fixed_name_runs_with_keep_settings_and_keeps_them(self):
        proc = mock.Mock(spec=subprocess.Popen)
        with mock.patch("subprocess.Popen", return_value=proc), \
                mock.patch.object(zbtest, "Client"), mock.patch.object(zbtest, "stop"), \
                mock.patch("shutil.rmtree") as rmtree:
            with zbtest.app("dev", program="app", keep_settings=True):
                pass
            rmtree.assert_not_called()

    def test_the_tests_own_error_wins_over_a_failed_cleanup(self):
        proc = mock.Mock(spec=subprocess.Popen)
        with mock.patch("subprocess.Popen", return_value=proc), \
                mock.patch.object(zbtest, "Client"), \
                mock.patch.object(zbtest, "stop", side_effect=RuntimeError("the app closed the connection")), \
                mock.patch.object(zbtest, "remove_instance_folders") as remove, \
                contextlib.redirect_stderr(io.StringIO()) as err:
            with self.assertRaisesRegex(AssertionError, "a check crashed"):
                with zbtest.app("zbtest-unit4", program="app"):
                    raise AssertionError("a check crashed")
            remove.assert_called_once_with("zbtest-unit4")
            self.assertIn("the app closed the connection", err.getvalue())

    def test_a_failed_cleanup_after_a_good_test_is_an_error(self):
        proc = mock.Mock(spec=subprocess.Popen)
        with mock.patch("subprocess.Popen", return_value=proc), \
                mock.patch.object(zbtest, "Client"), \
                mock.patch.object(zbtest, "stop", side_effect=RuntimeError("cleanup")), \
                mock.patch.object(zbtest, "remove_instance_folders") as remove:
            with self.assertRaisesRegex(RuntimeError, "cleanup"):
                with zbtest.app("zbtest-unit5", program="app"):
                    pass
            remove.assert_called_once_with("zbtest-unit5")


class Launch(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "the startup info of Windows")
    def test_the_app_starts_without_activating_its_window(self):
        info = zbtest.launch_options()["startupinfo"]
        self.assertTrue(info.dwFlags & subprocess.STARTF_USESHOWWINDOW)
        self.assertEqual(info.wShowWindow, 4, "SW_SHOWNOACTIVATE")

    def test_app_starts_with_the_launch_options(self):
        proc = mock.Mock(spec=subprocess.Popen)
        with mock.patch("subprocess.Popen", return_value=proc) as popen, \
                mock.patch.object(zbtest, "Client"), \
                mock.patch.object(zbtest, "stop"), \
                mock.patch.object(zbtest, "remove_instance_folders"):
            with zbtest.app("zbtest-unit6", program="app"):
                pass
        for key, value in zbtest.launch_options().items():
            self.assertIs(type(popen.call_args.kwargs[key]), type(value))

    def test_a_debug_window_that_can_take_the_focus_stops_the_test(self):
        proc = mock.Mock(spec=subprocess.Popen)
        proc.pid = 4242
        with mock.patch("subprocess.Popen", return_value=proc), \
                mock.patch.object(zbtest, "Client"), \
                mock.patch.object(zbtest, "debug_hooks", return_value=True), \
                mock.patch.object(zbtest, "window_can_take_focus", return_value=True) as can, \
                mock.patch.object(zbtest, "stop"), \
                mock.patch.object(zbtest, "remove_instance_folders"), \
                mock.patch.dict(os.environ, {"ZB_TEST_FOCUS": ""}):
            with self.assertRaisesRegex(RuntimeError, "can be activated"):
                with zbtest.app("zbtest-unit7", program="app"):
                    self.fail("the test body must not run")
        can.assert_called_once_with(4242)

    def test_a_window_from_before_its_guard_stops_the_test(self):
        proc = mock.Mock(spec=subprocess.Popen)
        proc.pid = 4242
        with tempfile.TemporaryDirectory() as work:
            records = os.path.join(work, "takes.txt")
            with open(records, "w", encoding="utf-8") as fh:
                fh.write("LATE the window existed before the focus guard was armed. pid 4242.\nEND\n"
                         "ARMED the focus guard watches the window. pid 4242.\nEND\n")
            with mock.patch("subprocess.Popen", return_value=proc), \
                    mock.patch.object(zbtest, "Client"), \
                    mock.patch.object(zbtest, "debug_hooks", return_value=True), \
                    mock.patch.object(zbtest, "window_can_take_focus", return_value=False), \
                    mock.patch.object(zbtest, "stop"), \
                    mock.patch.object(zbtest, "remove_instance_folders"), \
                    mock.patch.dict(os.environ, {"ZB_TEST_FOCUS": "", "ZB_FOCUS_TAKES": records}):
                with self.assertRaisesRegex(RuntimeError, "did not watch the app under test from its start: LATE"):
                    with zbtest.app("zbtest-unit8", program="app"):
                        self.fail("the test body must not run")


class OwnDesktopRule(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "a desktop of its own is Windows only")
    def test_an_app_on_the_persons_desktop_is_refused_unless_it_is_a_focus_run(self):
        with mock.patch.object(zbtest, "current_desktop", return_value="Default"):
            with mock.patch.dict(os.environ, {"ZB_TEST_FOCUS": ""}):
                with self.assertRaisesRegex(RuntimeError, "only on the desktop zb-tests, and this script runs on Default"):
                    zbtest.launch_options()
            with mock.patch.dict(os.environ, {"ZB_TEST_FOCUS": "1"}):
                self.assertIn("startupinfo", zbtest.launch_options())
        with mock.patch.object(zbtest, "current_desktop", return_value="zb-tests"), mock.patch.dict(os.environ, {"ZB_TEST_FOCUS": ""}):
            self.assertIn("startupinfo", zbtest.launch_options())

    @unittest.skipUnless(os.name == "nt", "a desktop of its own is Windows only")
    def test_a_desktop_without_a_name_or_another_name_is_refused(self):
        for found, words in (("", "a desktop whose name cannot be read"), ("Winlogon", "runs on Winlogon")):
            with mock.patch.object(zbtest, "current_desktop", return_value=found), mock.patch.dict(os.environ, {"ZB_TEST_FOCUS": ""}):
                with self.assertRaisesRegex(RuntimeError, words):
                    zbtest.launch_options()

    def test_an_app_with_no_guard_record_stops_the_test(self):
        proc = mock.Mock(spec=subprocess.Popen)
        proc.pid = 4242
        with tempfile.TemporaryDirectory() as work:
            records = os.path.join(work, "takes.txt")
            with mock.patch("subprocess.Popen", return_value=proc), \
                    mock.patch.object(zbtest, "Client"), \
                    mock.patch.object(zbtest, "debug_hooks", return_value=True), \
                    mock.patch.object(zbtest, "window_can_take_focus", return_value=False), \
                    mock.patch.object(zbtest, "until", return_value=False), \
                    mock.patch.object(zbtest, "stop"), \
                    mock.patch.object(zbtest, "remove_instance_folders"), \
                    mock.patch.dict(os.environ, {"ZB_TEST_FOCUS": "", "ZB_FOCUS_TAKES": records}):
                with self.assertRaisesRegex(RuntimeError, "no focus guard record"):
                    with zbtest.app("zbtest-unit9", program="app"):
                        self.fail("the test body must not run")


class GuardRecords(unittest.TestCase):
    def test_only_the_records_of_the_process_count(self):
        with tempfile.TemporaryDirectory() as work:
            path = os.path.join(work, "takes.txt")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write("ARMED the focus guard watches the window. pid 42.\nEND\n"
                         "LATE the window existed before the focus guard was armed. pid 4242.\nEND\n"
                         "TAKE the window took the foreground. pid 42 at 1 ms.\n   0: frame\nEND\n")
            self.assertEqual(zbtest.guard_records(path, 42), ["ARMED the focus guard watches the window. pid 42."])
            self.assertEqual(zbtest.guard_records(path, 4242), ["LATE the window existed before the focus guard was armed. pid 4242."])
            self.assertEqual(zbtest.guard_records(os.path.join(work, "none.txt"), 42), [])


class DebugHooks(unittest.TestCase):
    def test_an_app_that_answers_posted_has_the_hooks(self):
        client = mock.Mock()
        client.call.return_value = {"messages": []}
        self.assertTrue(zbtest.debug_hooks(client))

    def test_an_app_that_refuses_the_method_has_none(self):
        client = mock.Mock()
        client.call.side_effect = RuntimeError('Unknown method "debug".')
        self.assertFalse(zbtest.debug_hooks(client))


def own_child():
    """A real child process of this test, which waits until it is killed: the kind of process stop()
    sends a close request to."""
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    return child


class OwnProcess(unittest.TestCase):
    def test_only_a_real_child_of_this_script_with_that_id_is_its_own(self):
        child = own_child()
        try:
            self.assertTrue(zbtest.own_process(child, child.pid))
            self.assertFalse(zbtest.own_process(child, child.pid + 4), "another id")
            fake = mock.Mock(spec=subprocess.Popen)
            fake.pid = 4242
            self.assertFalse(zbtest.own_process(fake, 4242), "a fake of a Popen")
        finally:
            child.kill()
            child.wait()

    def test_stop_sends_no_close_request_to_a_process_it_did_not_start(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)
        client.call.return_value = {"pid": 4242}
        proc.wait.side_effect = [subprocess.TimeoutExpired("app", 2), None]
        proc.poll.return_value = None
        with mock.patch.object(zbtest, "_close_request") as close, contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError, "only to a process that this script started"):
                zbtest.stop(client, proc)
        close.assert_not_called()
        proc.kill.assert_called_once()

    def test_kill_own_ends_only_its_own_process(self):
        child = own_child()
        try:
            with self.assertRaisesRegex(RuntimeError, "only a process that this script started"):
                zbtest.kill_own(child, child.pid + 4)
            # A kill returns before the process is gone, so the child must still run a second later.
            with self.assertRaises(subprocess.TimeoutExpired, msg="a refused kill ends nothing"):
                child.wait(timeout=1)
            zbtest.kill_own(child, child.pid)
            child.wait(10)
            self.assertIsNotNone(child.poll())
        finally:
            child.kill()
            child.wait()

    def test_a_real_close_request_in_a_test_fails_it(self):
        with self.assertRaises(AssertionError):
            zbtest._post_close(1)
        with self.assertRaises(AssertionError):
            subprocess.run(["taskkill", "/PID", "1"])


class Stop(unittest.TestCase):
    """How stop() closes an app. The process here is a stand-in, so it counts as one that the test started.
    The class OwnProcess tests that proof."""

    def setUp(self):
        self.enterContext(mock.patch.object(zbtest, "own_process", return_value=True))

    def test_an_app_that_answers_is_closed_by_its_pid(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)
        client.call.return_value = {"pid": 4242}
        # The quit gives no ok and the app still runs, so it gets the close message.
        proc.wait.side_effect = [subprocess.TimeoutExpired("app", 2), None]
        with mock.patch("subprocess.run") as run, mock.patch("os.kill") as kill:
            zbtest.stop(client, proc)
        if os.name == "nt":
            self.assertIn("4242", run.call_args.args[0])
        else:
            kill.assert_called_once_with(4242, 15)
        proc.kill.assert_not_called()

    def test_a_debug_build_quits_through_the_hook_with_no_window_message(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)
        client.call.side_effect = lambda method, params=None: {"pid": 4242} if method == "ping" else {"ok": True}
        with mock.patch("subprocess.run") as run, mock.patch("os.kill") as kill:
            zbtest.stop(client, proc)
        client.call.assert_any_call("debug", {"action": "quit"})
        run.assert_not_called()
        kill.assert_not_called()
        proc.wait.assert_called_once()

    def test_a_test_of_the_close_message_gets_it_and_not_the_hook(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)
        client.call.return_value = {"pid": 4242}
        with mock.patch("subprocess.run") as run, mock.patch("os.kill") as kill:
            zbtest.stop(client, proc, close_message=True)
        self.assertNotIn(mock.call("debug", {"action": "quit"}), client.call.call_args_list)
        if os.name == "nt":
            self.assertIn("4242", run.call_args.args[0])
        else:
            kill.assert_called_once_with(4242, 15)

    @unittest.skipUnless(os.name == "nt", "the app's own window is a Windows matter")
    def test_the_close_message_goes_to_the_apps_own_window(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)
        client.call.return_value = {"pid": 4242}
        with mock.patch.object(zbtest, "_app_windows", return_value=[77]), \
                mock.patch.object(zbtest, "_post_close") as post, mock.patch("subprocess.run") as run:
            zbtest.stop(client, proc, close_message=True)
        post.assert_called_once_with(77)
        run.assert_not_called()

    def test_a_kill_is_said_with_its_reason_and_seconds(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)
        client.call.return_value = {"pid": 4242}
        proc.wait.side_effect = [subprocess.TimeoutExpired("app", 2), subprocess.TimeoutExpired("app", 30), None]
        proc.poll.return_value = None
        err = io.StringIO()
        with mock.patch.object(zbtest, "_close_request"), contextlib.redirect_stderr(err):
            zbtest.stop(client, proc)
        proc.kill.assert_called_once()
        self.assertRegex(err.getvalue(), zbtest.KILLED_NOTE + r": it did not end within 30 s of the quit, after \d+\.\d s")

    def test_an_app_that_a_test_ended_itself_gets_no_kill_and_no_note(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)
        client.call.side_effect = RuntimeError("no answer")
        proc.poll.return_value = 1
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            zbtest.stop(client, proc)
        proc.kill.assert_not_called()
        self.assertNotIn(zbtest.KILLED_NOTE, err.getvalue())

    def test_an_app_that_does_not_answer_is_killed_and_said(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)
        client.call.side_effect = RuntimeError("no answer")
        proc.poll.return_value = None
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            zbtest.stop(client, proc)
        proc.kill.assert_called_once()
        self.assertIn(zbtest.KILLED_NOTE + ": it did not answer on the control channel", err.getvalue())

    def test_a_build_without_the_hook_gets_the_close_message(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)
        # The app still runs after the refused hook, and then ends after the close message.
        proc.wait.side_effect = [subprocess.TimeoutExpired("app", 2), None]

        def answer(method, params=None):
            if method == "ping":
                return {"pid": 4242}
            raise RuntimeError('Unknown method "debug".')

        client.call.side_effect = answer
        with mock.patch("subprocess.run") as run, mock.patch("os.kill") as kill:
            zbtest.stop(client, proc)
        if os.name == "nt":
            self.assertIn("4242", run.call_args.args[0])
        else:
            kill.assert_called_once_with(4242, 15)
        proc.kill.assert_not_called()

    def test_an_app_that_ended_on_the_quit_before_its_answer_gets_no_close_message(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)

        def answer(method, params=None):
            if method == "ping":
                return {"pid": 4242}
            raise RuntimeError("the app closed the connection")

        client.call.side_effect = answer
        with mock.patch("subprocess.run") as run, mock.patch("os.kill") as kill:
            zbtest.stop(client, proc)
        run.assert_not_called()
        kill.assert_not_called()
        proc.kill.assert_not_called()

    def test_a_dead_app_is_killed(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)
        client.call.side_effect = RuntimeError("the app closed the connection")
        proc.poll.return_value = None
        zbtest.stop(client, proc)
        proc.kill.assert_called_once()

    def test_a_hung_app_is_killed_after_five_seconds_before_the_pipe_closes(self):
        client, proc = mock.Mock(), mock.Mock(spec=subprocess.Popen)
        hang = threading.Event()
        order = []
        client.call.side_effect = lambda *a: hang.wait(30)
        client.close.side_effect = lambda: order.append("close")
        proc.kill.side_effect = lambda: order.append("kill")
        proc.poll.return_value = None
        start = time.time()
        zbtest.stop(client, proc)
        hang.set()
        self.assertEqual(order, ["kill", "close"])
        self.assertLess(time.time() - start, 10)


class Wire:
    """A control channel in memory: it keeps what the client writes and answers with the given lines."""

    def __init__(self, *replies):
        self.sent = b""
        self.replies = b"".join(json.dumps(r).encode() + b"\n" for r in replies)

    def write(self, data):
        self.sent += data

    def read(self, n):
        block, self.replies = self.replies[:n], self.replies[n:]
        return block


def client_on(wire):
    c = zbtest.Client.__new__(zbtest.Client)
    c.f, c.sock, c.next, c.buf = wire, None, 0, b""
    return c


class Silent:
    """A control channel whose app takes the request and never answers, until released."""

    def __init__(self):
        self.sent = b""
        self.release = threading.Event()

    def write(self, data):
        self.sent += data

    def read(self, n):
        self.release.wait(30)
        return b""


class Slow(Wire):
    """A control channel that answers after a delay."""

    def __init__(self, delay, *replies):
        super().__init__(*replies)
        self.delay = delay

    def read(self, n):
        time.sleep(self.delay)
        return super().read(n)


class BoundedCalls(unittest.TestCase):
    def test_a_call_that_gets_no_answer_fails_in_time_and_breaks_the_client(self):
        wire = Silent()
        c = client_on(wire)
        start = time.monotonic()
        with self.assertRaisesRegex(RuntimeError, "no answer to debug within 1 s"):
            c.call("debug", {"action": "posted"}, timeout=1)
        self.assertLess(time.monotonic() - start, 5)
        sent = wire.sent
        with self.assertRaisesRegex(RuntimeError, "not usable: no answer to debug"):
            c.call("ping")
        self.assertEqual(wire.sent, sent, "a broken client sends nothing more")
        wire.release.set()
        c.worker.join(5)
        self.assertFalse(c.worker.is_alive())

    def test_a_late_answer_is_never_taken_for_the_next_call(self):
        c = client_on(Slow(1.5, {"id": 1, "result": "late"}, {"id": 2, "result": "next"}))
        with self.assertRaises(RuntimeError):
            c.call("first", timeout=0.5)
        with self.assertRaisesRegex(RuntimeError, "not usable"):
            c.call("second")

    def test_a_call_slower_than_half_its_limit_prints_a_note(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.assertEqual(client_on(Slow(0.6, {"id": 1, "result": 1})).call("open", timeout=1), 1)
        self.assertIn(zbtest.SLOW_CALL_NOTE + ": open took 0.", err.getvalue())
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            client_on(Wire({"id": 1, "result": 1})).call("open", timeout=1)
        self.assertEqual(err.getvalue(), "")

    def test_no_hooks_is_false_but_no_answer_raises(self):
        refused = client_on(Wire({"id": 1, "error": {"message": 'Unknown method "debug"'}}))
        self.assertFalse(zbtest.debug_hooks(refused))
        with self.assertRaisesRegex(RuntimeError, "no answer to debug"):
            zbtest.debug_hooks(client_on(Silent()), timeout=0.5)

    def test_after_stop_no_thread_or_handle_of_a_broken_client_is_left(self):
        # The app is a real child that holds the write end of the channel and never answers, as an app
        # whose main thread waits in a message box does.
        read_end, write_end = os.pipe()
        if os.name == "nt":
            import msvcrt
            os.set_handle_inheritable(msvcrt.get_osfhandle(write_end), True)
            app = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], close_fds=False)
        else:
            app = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], pass_fds=(write_end,))
        os.close(write_end)
        reader = open(read_end, "rb", buffering=0)

        class Channel:
            def write(self, data):
                pass

            def read(self, n):
                return reader.read(n)

            def close(self):
                reader.close()

        c = client_on(Channel())
        try:
            with self.assertRaises(RuntimeError):
                c.call("debug", timeout=0.5)
            self.assertTrue(c.worker.is_alive(), "the read waits on the silent app")
            with contextlib.redirect_stderr(io.StringIO()), mock.patch.object(zbtest, "own_process", return_value=True):
                zbtest.stop(c, app, wait=5)
            c.worker.join(5)
            self.assertFalse(c.worker.is_alive(), "the read ended with the app")
            self.assertTrue(reader.closed, "stop closed the channel")
            self.assertIsNotNone(app.poll(), "the app was ended")
            self.assertFalse([t for t in threading.enumerate() if t.name.startswith("zbtest-call-")])
        finally:
            app.kill()
            app.wait()
            if not reader.closed:
                reader.close()

    def test_a_start_that_fails_names_what_the_app_printed(self):
        # An "app" that prints its error and never opens its control channel.
        script = "print('the window could not get its web view', flush=True); import time; time.sleep(30)"
        with config_base():
            instance = zbtest.unique_instance("silentstart")
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaisesRegex(RuntimeError, "no control channel.*the app printed: the window could not get its web view"):
                    with zbtest.app(instance, "-c", script, program=sys.executable, timeout=1):
                        pass

    def test_the_last_output_of_the_app(self):
        with tempfile.TemporaryFile() as f:
            self.assertEqual(zbtest._last_output(f), "the app printed nothing")
            f.write(b"x" * 2000 + b" the end")
            self.assertTrue(zbtest._last_output(f, 10).endswith("x the end"))
        self.assertEqual(zbtest._last_output(None), "the app's output went to the caller's file")


class ClientRequests(unittest.TestCase):
    def test_call_always_sends_params_and_gives_the_result(self):
        wire = Wire({"id": 1, "result": {"pid": 7}})
        self.assertEqual(client_on(wire).call("ping"), {"pid": 7})
        self.assertEqual(wire.sent, b'{"id": 1, "method": "ping", "params": {}}\n')

    def test_call_raises_the_error_message(self):
        with self.assertRaisesRegex(RuntimeError, "no such tab"):
            client_on(Wire({"id": 1, "error": {"message": "no such tab"}})).call("focusTab", {"tabId": "x"})

    def test_raw_sends_no_params_when_there_are_none_and_keeps_errors(self):
        wire = Wire({"id": 1, "error": {"code": -32601, "message": "Unknown method"}}, {"id": 2, "result": 1})
        c = client_on(wire)
        self.assertEqual(c.raw("noSuchMethod"), {"error": {"code": -32601, "message": "Unknown method"}})
        self.assertEqual(c.raw("open", {"paths": []}), {"result": 1})
        self.assertEqual(wire.sent, b'{"id": 1, "method": "noSuchMethod"}\n{"id": 2, "method": "open", "params": {"paths": []}}\n')


class Lines(unittest.TestCase):
    def setUp(self):
        zbtest.fails.clear()

    def tearDown(self):
        zbtest.fails.clear()

    def printed(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            zbtest.check(*args)
        return out.getvalue()

    def test_pass_and_fail_lines(self):
        self.assertEqual(self.printed("saved", True), "PASS saved\n")
        self.assertEqual(self.printed("saved", False, "no file"), "FAIL saved  [no file]\n")
        self.assertEqual(zbtest.fails, ["saved"])
        self.assertEqual(zbtest.exit_code(), 1)

    def test_a_detail_that_is_not_empty_text_shows(self):
        self.assertEqual(self.printed("count", True, 0), "PASS count  [0]\n")
        self.assertEqual(self.printed("value", True, None), "PASS value  [None]\n")
        self.assertEqual(self.printed("text", True, ""), "PASS text\n")

    def test_exit_code_without_failures(self):
        self.printed("ok", True)
        self.assertEqual(zbtest.exit_code(), 0)


class Until(unittest.TestCase):
    def test_true_as_soon_as_the_test_holds(self):
        calls = []
        self.assertIs(zbtest.until(lambda: calls.append(1) or len(calls) >= 3, seconds=2, step=0.001), True)
        self.assertEqual(len(calls), 3)

    def test_the_last_result_when_the_time_is_up(self):
        start = time.time()
        self.assertEqual(zbtest.until(lambda: 0, seconds=0.05, step=0.01), 0)
        self.assertLess(time.time() - start, 1)


class AppEnvironment(unittest.TestCase):
    def test_no_focus_by_default(self):
        env = zbtest.app_env("unit2", {"PATH": "x"})
        self.assertEqual(env["ZETTELBLOCK_INSTANCE"], "unit2")
        self.assertEqual(env["ZETTELBLOCK_NO_FOCUS"], "1")

    def test_zb_test_focus_turns_it_off(self):
        env = zbtest.app_env("unit2", {"ZB_TEST_FOCUS": "1"})
        self.assertNotIn("ZETTELBLOCK_NO_FOCUS", env)

    def test_zb_test_focus_also_removes_an_inherited_no_focus(self):
        env = zbtest.app_env("unit2", {"ZB_TEST_FOCUS": "1", "ZETTELBLOCK_NO_FOCUS": "1"})
        self.assertNotIn("ZETTELBLOCK_NO_FOCUS", env)

    def test_an_inherited_no_focus_stays_without_zb_test_focus(self):
        env = zbtest.app_env("unit2", {"ZETTELBLOCK_NO_FOCUS": "1"})
        self.assertEqual(env["ZETTELBLOCK_NO_FOCUS"], "1")

    def test_the_target_folder_follows_cargo_target_dir(self):
        with mock.patch.dict(os.environ, {"CARGO_TARGET_DIR": os.path.join("t", "x")}):
            self.assertEqual(zbtest.app_path(), os.path.join("t", "x", "debug", "zettelblock" + zbtest.EXE))
            self.assertEqual(zbtest.zblock_path("release"), os.path.join("t", "x", "release", "zblock" + zbtest.EXE))


if __name__ == "__main__":
    unittest.main(verbosity=2)
