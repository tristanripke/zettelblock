"""Tests of desktop.py. They start only windowless Python children, so they open no window.

    python -I shell-tauri/tests/desktop_test.py
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))

if os.name == "nt":
    import desktop  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
REPORT = f"import sys; sys.path.insert(0, {HERE!r}); import desktop; print(desktop.current())"


@unittest.skipUnless(os.name == "nt", "a desktop of its own is Windows only")
class OwnDesktop(unittest.TestCase):
    def run_child(self, code, env=None, name="zb-tests-unit"):
        proc = desktop.start([sys.executable, "-I", "-c", code], env or dict(os.environ), name)
        out = proc.stdout.read()
        proc.stdout.close()
        return proc.wait(), out

    def test_this_process_names_its_desktop(self):
        self.assertTrue(desktop.current(), "a name, for example Default")

    def test_the_child_runs_on_the_named_desktop(self):
        code, out = self.run_child(REPORT)
        self.assertEqual((code, out.strip()), (0, "zb-tests-unit"))

    def test_a_grandchild_inherits_the_desktop(self):
        grandchild = f"import subprocess, sys; print(subprocess.run([sys.executable, '-I', '-c', {REPORT!r}], capture_output=True, text=True).stdout.strip())"
        code, out = self.run_child(grandchild)
        self.assertEqual((code, out.strip()), (0, "zb-tests-unit"))

    def test_the_exit_code_the_output_and_the_environment_come_through(self):
        code, out = self.run_child("import os, sys; print('one'); print(os.environ['ZB_DESKTOP_UNIT'], file=sys.stderr); sys.exit(3)",
                                   dict(os.environ, ZB_DESKTOP_UNIT="two"))
        # stdout and stderr share the pipe, each with its own buffer, so their order may differ.
        self.assertEqual((code, sorted(out.split())), (3, ["one", "two"]))

    def test_stderr_goes_to_the_pipe_and_not_to_a_console(self):
        code, out = self.run_child("import os, stat; print(stat.S_ISFIFO(os.fstat(2).st_mode))")
        self.assertEqual((code, out.strip()), (0, "True"))

    def test_a_second_start_opens_the_same_desktop(self):
        self.assertEqual(self.run_child(REPORT), self.run_child(REPORT))

    def test_poll_is_none_while_it_runs_and_the_code_after(self):
        proc = desktop.start([sys.executable, "-I", "-c", "import time; time.sleep(1)"], dict(os.environ), "zb-tests-unit")
        self.assertIsNone(proc.poll())
        proc.stdout.read()
        proc.stdout.close()
        self.assertEqual(proc.wait(), 0)
        self.assertEqual(proc.poll(), 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
