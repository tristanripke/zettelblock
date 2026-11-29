"""Checks which memory totals the performance report can claim on each system."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from perf import memory_report  # noqa: E402


class MemoryReportTests(unittest.TestCase):
    def test_macos_does_not_claim_to_count_webkit_xpc_processes(self):
        report = memory_report(50 * 1048576, 50 * 1048576, "darwin")
        self.assertEqual(report["memoryShellMB"], 50)
        self.assertIsNone(report["memoryTotalMB"])
        self.assertIn("XPC", report["memoryAccounting"])

    def test_other_systems_keep_the_descendant_measurement(self):
        for platform in ("win32", "linux"):
            with self.subTest(platform=platform):
                report = memory_report(50 * 1048576, 250 * 1048576, platform)
                self.assertEqual(report["memoryShellMB"], 50)
                self.assertEqual(report["memoryTotalMB"], 250)
                self.assertIn("descendant", report["memoryAccounting"])


if __name__ == "__main__":
    unittest.main()
