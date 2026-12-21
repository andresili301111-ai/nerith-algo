from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

AUTOPILOT_DIR = Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"
sys.path.insert(0, str(AUTOPILOT_DIR))

import agent
import durable_state
from workflow_report import MAX_SUMMARY_CHARS, render_summary


class CloudAutopilotWorkflowContractTests(unittest.TestCase):
    def test_manual_run_defaults_to_real_execution_not_preflight(self) -> None:
        workflow = (Path(__file__).resolve().parents[1] / ".github" / "workflows" / "cloud-autopilot.yml").read_text(encoding="utf-8")
        self.assertIn("default: execute", workflow)
        self.assertIn("github.event.inputs.mode == 'preflight'", workflow)
        self.assertIn("name: Cloud AI engineering cycle", workflow)

    def test_no_progress_loop_is_terminal_not_resumable(self) -> None:
        self.assertEqual(agent.workflow_exit_code("no_progress_loop"), 75)

    def test_pre_plan_file_reads_are_capped_to_three(self) -> None:
        from unittest.mock import patch

        with patch.object(agent, "FILE_READ_CALLS", agent.MAX_DISCOVERY_FILE_READS):
            names = {item["function"]["name"] for item in agent.active_tools({})}
        self.assertNotIn("read_file", names)
        self.assertNotIn("read_files", names)

        with self.assertRaisesRegex(ValueError, "one and three"):
            agent.read_files({"paths": ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]})

    def test_plan_creation_transitions_phase_to_implementation(self) -> None:
        state = {"phase": "discovery", "sequence": 1}
        self.assertEqual(
            durable_state.phase_for_tool(state, "set_plan", True, {"saved": True}),
            "implementation",
        )
        self.assertEqual(
            durable_state.phase_for_tool(state, "set_plan", False, {"error": "invalid"}),
            None,
        )

    def test_post_plan_tool_schema_requires_implementation_after_one_read(self) -> None:
        before_follow_up = {"plan": [{"id": "A", "description": "Implement a feature",
                                      "status": "in_progress", "depends_on": []}],
                            "post_plan_read_only_tools": 0}
        first_names = {item["function"]["name"] for item in agent.active_tools(before_follow_up)}
        self.assertIn("read_file", first_names)
        self.assertIn("edit_file", first_names)

        after_follow_up = {**before_follow_up, "post_plan_read_only_tools": 1}
        next_names = {item["function"]["name"] for item in agent.active_tools(after_follow_up)}
        self.assertNotIn("read_file", next_names)
        self.assertNotIn("read_files", next_names)
        self.assertNotIn("list_files", next_names)
        self.assertNotIn("search_open_source", next_names)
        self.assertNotIn("run_check", next_names)
        self.assertNotIn("run_checks", next_names)
        self.assertIn("edit_file", next_names)

        after_source_edit = {
            **after_follow_up,
            "changed": ["src/implemented-fix.ts"],
        }
        verified_names = {
            item["function"]["name"] for item in agent.active_tools(after_source_edit)
        }
        self.assertIn("run_check", verified_names)
        self.assertIn("run_checks", verified_names)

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

    def test_checkpoint_rejects_malformed_post_plan_read_counter(self) -> None:
        payload = {
            "version": agent.CHECKPOINT_VERSION,
            "messages": [
                {"role": "system", "content": "system"},
                {"role": "user", "content": "task"},
            ],
            "report": {"post_plan_read_only_tools": "untrusted"},
        }
        with self.assertRaisesRegex(ValueError, "post-plan read counter"):
            durable_state.validate_checkpoint(payload, agent.CHECKPOINT_VERSION)

    def test_checkpoint_accepts_only_allowlisted_self_maintenance_paths(self) -> None:
        payload = {
            "version": agent.CHECKPOINT_VERSION,
            "messages": [
                {"role": "system", "content": "system"},
                {"role": "user", "content": "task"},
            ],
            "report": {
                "changed": [
                    "scripts/cloud-autopilot/agent.py",
                    ".github/workflows/cloud-autopilot.yml",
                ],
            },
        }
        durable_state.validate_checkpoint(payload, agent.CHECKPOINT_VERSION)

        for blocked_path in (
            "scripts/other.py",
            ".github/workflows/ci.yml",
            ".github/workflows/autopilot-pr-merge.yml",
        ):
            invalid = json.loads(json.dumps(payload))
            invalid["report"]["changed"] = [blocked_path]
            with self.subTest(path=blocked_path):
                with self.assertRaisesRegex(ValueError, "changed paths"):
                    durable_state.validate_checkpoint(invalid, agent.CHECKPOINT_VERSION)

    def test_legacy_checkpoint_with_existing_plan_migrates_to_implementation(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            checkpoint = Path(temp) / "checkpoint.json"
            payload = {
                "version": agent.CHECKPOINT_VERSION,
                "messages": [
                    {"role": "system", "content": "system"},
                    {"role": "user", "content": "continue implementation"},
                ],
                "report": {
                    "tool_calls": 8,
                    "plan": [{
                        "id": "A",
                        "description": "Implement the planned feature",
                        "status": "in_progress",
                        "depends_on": [],
                    }],
                    "phase_state": {
                        "phase": "discovery",
                        "sequence": 1,
                        "history": [{
                            "sequence": 1,
                            "from": "planning",
                            "to": "discovery",
                            "reason": "list_files: completed",
                            "timestamp": "2026-12-20T17:46:15Z",
                        }],
                    },
                },
            }
            checkpoint.write_text(json.dumps(payload), encoding="utf-8")
            from unittest.mock import patch

            with patch.object(agent, "CHECKPOINT", checkpoint):
                messages, restored = agent.load_checkpoint()

        self.assertEqual(messages[1]["content"], "continue implementation")
        self.assertEqual(restored["phase_state"]["phase"], "implementation")
        self.assertEqual(restored["post_plan_read_only_tools"], agent.MAX_POST_PLAN_READ_ONLY_TOOLS)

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
