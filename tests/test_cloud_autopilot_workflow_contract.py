from __future__ import annotations

import sys
import unittest
from pathlib import Path

AUTOPILOT_DIR = Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"
sys.path.insert(0, str(AUTOPILOT_DIR))

import agent
from workflow_report import MAX_SUMMARY_CHARS, render_summary


class CloudAutopilotWorkflowContractTests(unittest.TestCase):
    def test_no_progress_loop_is_terminal_not_resumable(self) -> None:
        self.assertEqual(agent.workflow_exit_code("no_progress_loop"), 75)

    def test_turn_and_tool_limits_remain_resumable(self) -> None:
        self.assertEqual(agent.workflow_exit_code("turn_limit"), 76)
        self.assertEqual(agent.workflow_exit_code("tool_budget_exhausted"), 76)

    def test_quota_and_backoff_outcomes_are_terminal(self) -> None:
        self.assertEqual(agent.workflow_exit_code("quota_exhausted"), 75)
        self.assertEqual(agent.workflow_exit_code("provider_backoff_deferred"), 75)

    def test_unknown_and_tool_error_outcomes_fail_closed(self) -> None:
        self.assertEqual(agent.workflow_exit_code("tool_error_loop"), 1)
        self.assertEqual(agent.workflow_exit_code("unexpected"), 1)
        self.assertEqual(agent.workflow_exit_code("finished"), 0)

    def test_workflow_summary_is_bounded_and_omits_large_histories(self) -> None:
        report = {
            "status": "no_progress_loop",
            "stop_reason": "no_progress_tool_loop",
            "completed_iterations": 0,
            "changed": [],
            "summary": "Stopped safely.",
            "checks": [],
            "iterations": [{
                "iteration": 1,
                "status": "no_progress_loop",
                "summary": "Read-only loop stopped.",
                "tool_history": [{"content": "x" * 100_000}] * 20,
                "provider_diagnostics": [{"detail": "x" * 100_000}] * 20,
            }],
            "token_usage": {
                "provider_reported_neurons": 10.5,
                "estimated_neurons": 12.0,
                "requests": 3,
                "request_accounting": [{"payload": "x" * 100_000}] * 20,
            },
        }
        rendered = render_summary(report)
        self.assertLessEqual(len(rendered), MAX_SUMMARY_CHARS)
        self.assertIn("no_progress_loop", rendered)
        self.assertIn("Provider-reported Neurons", rendered)
        self.assertNotIn("tool_history", rendered)
        self.assertNotIn("provider_diagnostics", rendered)
        self.assertNotIn("request_accounting", rendered)


if __name__ == "__main__":
    unittest.main()
