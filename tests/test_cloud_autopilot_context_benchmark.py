"""Tests for the multi-scenario synthetic Autopilot context benchmark."""
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
from benchmark_cloud_autopilot_context import benchmark_scenarios


class ContextBenchmarkTests(unittest.TestCase):
    def test_reports_multiple_distinct_scenarios(self):
        report = benchmark_scenarios()
        self.assertTrue(report["synthetic"])
        self.assertEqual(report["scenario_count"], 5)
        self.assertIn("mixed_realistic_workflow", report["scenarios"])
        self.assertIn("negative_control_no_duplicates", report["scenarios"])

    def test_redundant_context_scenarios_show_savings(self):
        report = benchmark_scenarios()
        for name in (
            "repeated_file_reads",
            "read_files_batch_then_read_file",
            "successive_successful_checks",
            "mixed_realistic_workflow",
        ):
            self.assertGreater(report["scenarios"][name]["request_bytes_saved"], 0, name)

    def test_negative_control_does_not_claim_savings(self):
        report = benchmark_scenarios()
        self.assertEqual(
            report["scenarios"]["negative_control_no_duplicates"]["request_bytes_saved"],
            0,
        )

    def test_every_scenario_passes_context_preservation_checks(self):
        report = benchmark_scenarios()
        for name, scenario in report["scenarios"].items():
            with self.subTest(scenario=name):
                self.assertTrue(scenario["quality"]["failed_logs_preserved"])
                self.assertTrue(scenario["quality"]["latest_file_bodies_preserved"])
                self.assertTrue(scenario["quality"]["original_messages_unchanged"])


if __name__ == "__main__":
    unittest.main()
