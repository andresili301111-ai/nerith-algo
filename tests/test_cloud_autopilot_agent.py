from __future__ import annotations

import base64
import hashlib
import json
import io
import importlib.util
import os
import subprocess
import tempfile
import unittest
import sys
from email.utils import format_datetime
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

AGENT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot" / "agent.py"
sys.path.insert(0, str(AGENT_PATH.parent))
import durable_state
SPEC = importlib.util.spec_from_file_location("nerith_cloud_agent", AGENT_PATH)
assert SPEC and SPEC.loader
agent = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(agent)

# Provider calls are mocked in this suite; use an inert test-only credential pair.
if not agent.PROVIDER_ACCOUNTS:
    agent.PROVIDER_ACCOUNTS = [agent.ProviderAccount("test-account", "test-token")]
    agent.ACCOUNT, agent.TOKEN = "test-account", "test-token"


class CloudAutopilotSafetyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_root = agent.ROOT
        agent.ROOT = Path(self.temp_dir.name)
        (agent.ROOT / "src").mkdir()
        agent.WRITE_COUNT = 0
        agent.WRITTEN_BYTES = 0
        agent.WRITE_FILE_DISABLED = False
        agent.READ_BYTES = 0
        agent.READ_ATTEMPT_BYTES = 0
        agent.FILE_READ_ATTEMPTS = 0
        agent.FILE_READ_CALLS = 0
        agent.READ_FILE_CACHE.clear()
        agent.OPEN_SOURCE_FILE_READS = 0
        agent.GITHUB_CACHE_HITS = 0
        agent.GITHUB_CACHE_MISSES = 0
        agent.TOOL_HISTORY.clear()
        agent.LIST_FILES_CALLED = False
        agent.RESEARCH_CALLS = 0
        agent.SEARCH_CALLS = 0
        agent.REPO_INSPECTIONS = 0
        agent.INSPECTED_REPOS.clear()
        agent.CHECK_RESULTS.clear()
        agent.CURRENT_CHANGE_CHECKS.clear()
        self.original_usage_ledger = agent.USAGE_LEDGER
        self.original_checkpoint = agent.CHECKPOINT
        self.original_event_log = agent.EVENT_LOG
        self.original_token_usage = agent.TOKEN_USAGE
        self.original_daily_budget = agent.DAILY_NEURON_BUDGET
        agent.USAGE_LEDGER = Path(self.temp_dir.name) / "usage-ledger.json"
        agent.CHECKPOINT = Path(self.temp_dir.name) / "checkpoint.json"
        agent.EVENT_LOG = Path(self.temp_dir.name) / "events.jsonl"
        agent.INTERNAL_EDIT_READS = 0
        agent.INTERNAL_EDIT_READ_BYTES = 0
        agent.TOKEN_USAGE = {"prompt_tokens": 0, "completion_tokens": 0,
                             "estimated_prompt_tokens": 0, "estimated_neurons": 0.0,
                             "requests": 0, "usage_source": "pending"}

    def tearDown(self) -> None:
        agent.ROOT = self.original_root
        agent.USAGE_LEDGER = self.original_usage_ledger
        agent.CHECKPOINT = self.original_checkpoint
        agent.EVENT_LOG = self.original_event_log
        agent.TOKEN_USAGE = self.original_token_usage
        agent.DAILY_NEURON_BUDGET = self.original_daily_budget
        self.temp_dir.cleanup()


    def test_time_budget_preserves_the_finalization_window(self) -> None:
        deadline = str(int(agent.time.time()) + 30)
        with mock.patch.dict(os.environ, {
            "NERITH_DEADLINE_EPOCH": deadline,
            "NERITH_TIME_RESERVE_SECONDS": "900",
        }):
            with self.assertRaises(agent.TimeBudgetReached):
                agent.enforce_time_budget()

        with mock.patch.dict(os.environ, {"NERITH_DEADLINE_EPOCH": "0"}):
            agent.enforce_time_budget()

        future_deadline = str(int(agent.time.time()) + 3600)
        with mock.patch.dict(os.environ, {
            "NERITH_DEADLINE_EPOCH": future_deadline,
            "NERITH_TIME_RESERVE_SECONDS": "900",
        }):
            agent.enforce_time_budget()

    def test_neuron_estimate_uses_published_glm_47_flash_rates(self) -> None:
        self.assertAlmostEqual(agent.estimate_neurons(1_000_000, 0), 5500.0)
        self.assertAlmostEqual(agent.estimate_neurons(0, 1_000_000), 36400.0)
        self.assertAlmostEqual(agent.estimate_neurons(10_000, 1_200), 98.68)

    def test_completion_budget_shrinks_to_fit_remaining_neurons(self) -> None:
        agent.DAILY_NEURON_BUDGET = 9500
        agent.TOKEN_USAGE["estimated_neurons"] = 9470.0
        allowed = agent.completion_budget(1000)
        self.assertGreaterEqual(allowed, 64)
        self.assertLess(allowed, agent.MAX_COMPLETION_TOKENS)

    def test_completion_budget_stops_before_exceeding_target(self) -> None:
        agent.DAILY_NEURON_BUDGET = 9500
        agent.TOKEN_USAGE["estimated_neurons"] = 9498.0
        with self.assertRaises(agent.QuotaBudgetReached):
            agent.completion_budget(1000)

    def test_completion_budget_defaults_to_provider_quota(self) -> None:
        agent.DAILY_NEURON_BUDGET = 0
        agent.TOKEN_USAGE["estimated_neurons"] = 1_000_000.0
        self.assertEqual(agent.completion_budget(1000), agent.MAX_COMPLETION_TOKENS)

    def test_error_dict_without_exception_has_safe_diagnostics(self) -> None:
        error_type, error_message = agent.tool_error_metadata(
            {"error": "Content must be UTF-8 text"}
        )
        self.assertEqual(error_type, "ToolError")
        self.assertEqual(error_message, "Content must be UTF-8 text")

    def test_resumed_turn_limit_is_reported_correctly(self) -> None:
        report = {"status": "resumed", "summary": "old"}
        agent.mark_turn_limit(report)
        self.assertEqual(report["status"], "turn_limit")
        self.assertIn("bounded model-turn", report["summary"])

    def test_call_model_uses_adaptive_completion_limit_and_provider_usage(self) -> None:
        class FakeResponse:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def read(self, _limit):
                return __import__("json").dumps({
                    "choices": [{"message": {"role": "assistant", "content": "ok"}, "finish_reason": "length"}],
                    "usage": {"prompt_tokens": 1000, "completion_tokens": 20, "total_tokens": 1020},
                }).encode("utf-8")

        captured = {}

        def fake_urlopen(request, timeout):
            captured["payload"] = __import__("json").loads(request.data.decode("utf-8"))
            captured["timeout"] = timeout
            return FakeResponse()

        with mock.patch.object(agent, "ACCOUNT", "test-account"), \
             mock.patch.object(agent, "TOKEN", "test-token"), \
             mock.patch.object(agent, "MODEL", "@cf/qwen/qwen3.8-27b"), \
             mock.patch.object(agent.urllib.request, "urlopen", side_effect=fake_urlopen):
            message = agent.call_model([
                {"role": "system", "content": "system"},
                {"role": "user", "content": "task"},
            ], {})

        self.assertEqual(message["content"], "ok")
        self.assertGreaterEqual(agent.MAX_COMPLETION_TOKENS, 4096)
        self.assertEqual(captured["payload"]["max_completion_tokens"], agent.MAX_COMPLETION_TOKENS)
        self.assertEqual(captured["payload"]["reasoning_effort"], "medium")
        self.assertNotIn("max_tokens", captured["payload"])
        self.assertEqual(agent.TOKEN_USAGE["prompt_tokens"], 1000)
        self.assertEqual(agent.TOKEN_USAGE["completion_tokens"], 20)
        self.assertAlmostEqual(agent.TOKEN_USAGE["estimated_neurons"], 6.228)
        self.assertEqual(agent.TOKEN_USAGE["usage_source"], "provider_token_usage")
        accounting = agent.TOKEN_USAGE["request_accounting"][-1]
        self.assertEqual(accounting["finish_reason"], "length")
        self.assertEqual(accounting["provider_usage_numeric_fields"]["total_tokens"], 1020)
        self.assertEqual(accounting["billing_measurement"], "computed_estimate_not_provider_invoice")

    def test_usage_ledger_round_trip_and_utc_day_reset(self) -> None:
        agent.TOKEN_USAGE["prompt_tokens"] = 1234
        agent.TOKEN_USAGE["completion_tokens"] = 321
        agent.TOKEN_USAGE["estimated_neurons"] = 19.25
        agent.TOKEN_USAGE["requests"] = 7
        agent.save_usage_ledger()
        agent.TOKEN_USAGE["estimated_neurons"] = 0.0
        agent.load_usage_ledger()
        self.assertEqual(agent.TOKEN_USAGE["prompt_tokens"], 1234)
        self.assertEqual(agent.TOKEN_USAGE["requests"], 7)
        self.assertEqual(agent.TOKEN_USAGE["estimated_neurons"], 19.25)

        ledger = __import__("json").loads(agent.USAGE_LEDGER.read_text(encoding="utf-8"))
        ledger["utc_date"] = "2000-01-01"
        agent.USAGE_LEDGER.write_text(__import__("json").dumps(ledger), encoding="utf-8")
        agent.load_usage_ledger()
        self.assertEqual(agent.TOKEN_USAGE["estimated_neurons"], 0.0)
        self.assertEqual(agent.TOKEN_USAGE["requests"], 0)

    def test_daily_quota_detection_distinguishes_temporary_rate_limits(self) -> None:
        self.assertTrue(agent.is_daily_quota_error(429, "Daily Workers AI quota exceeded: neurons limit"))
        self.assertTrue(agent.is_daily_quota_error(400, "insufficient credits for this account"))
        self.assertTrue(agent.is_daily_quota_error(429, "Daily neuron allowance exhausted"))
        self.assertFalse(agent.is_daily_quota_error(400, "This model uses neurons internally"))
        self.assertFalse(agent.is_daily_quota_error(429, "rate limit exceeded; retry after 5 seconds"))

    def test_prompt_compaction_keeps_system_task_and_recent_tool_cycles(self) -> None:
        messages = [{"role": "system", "content": "system"},
                    {"role": "user", "content": "task"}]
        for index in range(6):
            messages.append({"role": "assistant", "tool_calls": [{"id": str(index)}]})
            messages.append({"role": "tool", "tool_call_id": str(index), "content": "result"})
        report = {"changed": ["src/a.ts"],
                  "file_read_history": [{"path": "src/a.ts", "sha256": "a" * 64}],
                  "research_history": [{"kind": "search", "query": "prior search"}],
                  "phase_state": {"phase": "implementation", "sequence": 2},
                  "plan": [{"id": "A", "description": "Finish the implementation",
                            "status": "in_progress", "depends_on": []}]}
        compacted = agent.compact_messages(messages, report)
        self.assertEqual(compacted[0]["content"], "system")
        self.assertEqual(compacted[1]["content"], "task")
        self.assertLess(len(compacted), len(messages))
        self.assertEqual(compacted[-1]["role"], "tool")
        progress = __import__("json").loads(compacted[2]["content"].split(": ", 1)[1])
        self.assertEqual(progress["engineering_plan"][0]["id"], "A")
        self.assertEqual(progress["phase_state"]["phase"], "implementation")
        self.assertEqual(progress["unfinished_plan_tasks"], ["A"])
        self.assertEqual(progress["previously_read_files"][0]["path"], "src/a.ts")
        self.assertEqual(progress["prior_research"][0]["query"], "prior search")

    def test_checkpoint_round_trip_preserves_conversation_and_changes(self) -> None:
        original = agent.CHECKPOINT
        agent.CHECKPOINT = agent.ROOT / "checkpoint.json"
        try:
            messages = [{"role": "system", "content": "system"},
                        {"role": "user", "content": "task"}]
            report = {"changed": ["src/a.ts"], "status": "quota_exhausted"}
            agent.save_checkpoint(messages, report)
            restored_messages, restored_report = agent.load_checkpoint()
            self.assertEqual(restored_messages, messages)
            self.assertEqual(restored_report["changed"], ["src/a.ts"])
        finally:
            agent.CHECKPOINT = original

    def test_file_listing_is_bounded_to_one_call(self) -> None:
        agent.list_files({})
        with self.assertRaises(ValueError):
            agent.list_files({})

    def test_path_traversal_and_protected_roots_are_rejected(self) -> None:
        with self.assertRaises(ValueError):
            agent.safe_path("../README.md")
        with self.assertRaises(ValueError):
            agent.safe_path(".github/workflows/ci.yml", writing=True)
        with self.assertRaises(ValueError):
            agent.safe_path(".github/workflows/autopilot-pr-merge.yml", writing=True)
        with self.assertRaises(ValueError):
            agent.safe_path("/tmp/secret.txt")
        with self.assertRaises(ValueError):
            agent.safe_path("tests/test_cloud_autopilot_agent.py", writing=True)

    def test_secret_markers_are_detected(self) -> None:
        self.assertTrue(agent.looks_secret("".join(map(chr, (67, 76, 79, 85, 68, 70, 76, 65, 82, 69, 95, 65, 80, 73, 95, 84, 79, 75, 69, 78))) + "=" + "placeholder"))
        self.assertTrue(agent.looks_secret("".join(map(chr, (45, 45, 45, 45, 45, 66, 69, 71, 73, 78, 32, 80, 82, 73, 86, 65, 84, 69, 32, 75, 69, 89, 45, 45, 45, 45, 45)))))
        self.assertFalse(agent.looks_secret("export function calculateTotal(value: number)"))

    def test_secret_scanner_allows_safe_source_references(self) -> None:
        (agent.ROOT / "tests").mkdir()
        fixture = agent.ROOT / "tests" / "safe_fixture.py"
        fixture.write_text(
            "def helper(agent):\n"
            "    return agent.looks_secret\n"
            "def looks_secret(content):\n"
            "    return False\n",
            encoding="utf-8",
        )
        result = agent.read_file({"path": "tests/safe_fixture.py"})
        self.assertIn("looks_secret", result["content"])

    def test_secret_assignments_and_pem_headers_are_still_blocked(self) -> None:
        self.assertTrue(agent.looks_secret("".join(map(chr, (67, 76, 79, 85, 68, 70, 76, 65, 82, 69, 95, 65, 80, 73, 95, 84, 79, 75, 69, 78))) + "=" + "placeholder"))
        self.assertTrue(agent.looks_secret("const " + "".join(map(chr, (67, 76, 79, 85, 68, 70, 76, 65, 82, 69, 95, 65, 80, 73, 95, 84, 79, 75, 69, 78))) + ' = "placeholder"'))
        self.assertTrue(agent.looks_secret("".join(map(chr, (45, 45, 45, 45, 45, 66, 69, 71, 73, 78, 32, 80, 82, 73, 86, 65, 84, 69, 32, 75, 69, 89, 45, 45, 45, 45, 45)))))

    def test_null_write_content_is_rejected_with_recovery_guidance(self) -> None:
        with self.assertRaisesRegex(ValueError, "Missing write_file content"):
            agent.normalize_write_content(None)
        with self.assertRaisesRegex(ValueError, "Missing write_file content"):
            agent.normalize_write_content("  \n\t  ")
        with self.assertRaisesRegex(ValueError, "Missing write_file content"):
            agent.normalize_write_content([])
        with self.assertRaisesRegex(ValueError, "Missing write_file content"):
            agent.normalize_write_content({"type": "text", "text": "  "})
        hint = agent.tool_recovery_hint("write_file", "ValueError", "Missing write_file content")
        self.assertIn("Do not call write_file again", hint)
        self.assertIn("edit_file", hint)
        self.assertIn("no safe fallback is available", hint)

    def test_finish_tool_failure_does_not_end_the_agent_turn(self) -> None:
        self.assertFalse(agent.should_stop_after_tool("finish", True, 1, "started"))
        self.assertTrue(agent.should_stop_after_tool("finish", False, 0, "finished"))
        self.assertTrue(agent.should_stop_after_tool("finish", True, 2, "started"))
        self.assertTrue(agent.should_stop_after_tool("read_file", False, 0, "tool_budget_exhausted"))

    def test_recovery_guidance_is_specific_for_plan_and_premature_checks(self) -> None:
        plan_hint = agent.tool_recovery_hint(
            "finish", "ValueError", "Completion gate blocked: engineering plan tasks remain unfinished: build-page"
        )
        self.assertIn("Do not call finish again yet", plan_hint)
        self.assertIn("Never mark unfinished work done", plan_hint)
        check_hint = agent.tool_recovery_hint(
            "run_check", "ValueError", "Run doctor and diff only after a source edit"
        )
        self.assertIn("Continue implementation first", check_hint)
        missing_hint = agent.tool_recovery_hint(
            "read_file", "ValueError", "File disappeared before it could be read"
        )
        self.assertIn("Do not retry that path", missing_hint)

    def test_malformed_write_payload_disables_only_whole_file_write_tool(self) -> None:
        agent.WRITE_FILE_DISABLED = True
        names = {
            item["function"]["name"]
            for item in agent.active_tools({"plan": [{"id": "T1", "description": "Implement a verified fix"}]})
        }
        self.assertNotIn("write_file", names)
        self.assertIn("edit_file", names)
        self.assertIn("read_file", names)

    def test_write_requires_the_exact_previously_read_hash(self) -> None:
        agent.CURRENT_CHANGE_CHECKS.append({"check": "doctor", "success": True})
        path = agent.ROOT / "src" / "example.ts"
        original = "export const value = 1;\n"
        path.write_text(original, encoding="utf-8")
        digest = hashlib.sha256(original.encode("utf-8")).hexdigest()

        with self.assertRaises(ValueError):
            agent.write_file({
                "path": "src/example.ts",
                "content": "export const value = 2;\n",
                "expected_sha256": "stale-hash",
            })

        result = agent.write_file({
            "path": "src/example.ts",
            "content": "export const value = 2;\n",
            "expected_sha256": digest,
        })
        self.assertEqual(path.read_text(encoding="utf-8"), "export const value = 2;\n")
        self.assertEqual(result["path"], "src/example.ts")
        self.assertFalse(result["created"])
        self.assertEqual(agent.CURRENT_CHANGE_CHECKS, [])

    def test_secret_content_cannot_be_written(self) -> None:
        with self.assertRaises(ValueError):
            agent.write_file({
                "path": "src/leak.ts",
                "content": "const " + "".join(map(chr, (67, 76, 79, 85, 68, 70, 76, 65, 82, 69, 95, 65, 80, 73, 95, 84, 79, 75, 69, 78))) + ' = "placeholder";',
            })
        self.assertFalse((agent.ROOT / "src" / "leak.ts").exists())



    def test_project_file_read_call_budget_is_enforced(self) -> None:
        agent.FILE_READ_CALLS = agent.MAX_FILE_READ_CALLS
        with self.assertRaises(ValueError):
            agent.read_file({"path": "src/not-read.ts"})

    def test_total_read_context_budget_is_enforced(self) -> None:
        file_count = agent.MAX_TOTAL_CONTEXT // agent.MAX_FILE_BYTES + 2
        readable_count = agent.MAX_TOTAL_CONTEXT // agent.MAX_FILE_BYTES
        for index in range(file_count):
            (agent.ROOT / "src" / f"part{index}.txt").write_text(
                "a" * agent.MAX_FILE_BYTES, encoding="utf-8"
            )

        for index in range(readable_count):
            agent.read_file({"path": f"src/part{index}.txt"})

        self.assertEqual(agent.READ_BYTES, agent.MAX_FILE_BYTES * readable_count)
        with self.assertRaisesRegex(ValueError, "read-context budget exhausted"):
            agent.read_file({"path": f"src/part{readable_count}.txt"})


    def test_open_source_code_requires_allowlisted_license(self) -> None:
        with self.assertRaises(ValueError):
            agent.read_open_source_file({"full_name": "owner/repo", "path": "src/index.ts"})

        agent.INSPECTED_REPOS["owner/repo"] = {"license": "GPL-3.0", "branch": "main"}
        with self.assertRaises(ValueError):
            agent.read_open_source_file({"full_name": "owner/repo", "path": "src/index.ts"})

    def test_open_source_file_is_read_only_after_license_check(self) -> None:
        agent.INSPECTED_REPOS["owner/repo"] = {"license": "MIT", "branch": "main"}
        source = b"export const safeExample = true;"
        payload = {
            "type": "file",
            "encoding": "base64",
            "content": base64.b64encode(source).decode("ascii"),
        }
        with mock.patch.object(agent, "github_get", return_value=payload):
            result = agent.read_open_source_file({"full_name": "owner/repo", "path": "src/index.ts"})

        self.assertEqual(result["license_spdx"], "MIT")
        self.assertEqual(result["content"], source.decode("utf-8"))


    def test_open_source_research_calls_are_bounded(self) -> None:
        agent.SEARCH_CALLS = agent.MAX_SEARCH_CALLS
        with self.assertRaises(ValueError):
            agent.search_open_source({"query": "python test runner"})

        agent.REPO_INSPECTIONS = agent.MAX_REPO_INSPECTIONS
        with self.assertRaises(ValueError):
            agent.inspect_open_source({"full_name": "owner/repo"})

    def test_doctor_is_not_run_before_a_source_edit(self) -> None:
        with self.assertRaises(ValueError):
            agent.run_check({"name": "doctor"})
        with self.assertRaises(ValueError):
            agent.run_check({"name": "diff"})

    def test_plan_and_source_edit_are_required_before_write_and_validation_tools(self) -> None:
        names_before_plan = {
            item["function"]["name"] for item in agent.active_tools()
        }
        self.assertNotIn("write_file", names_before_plan)
        self.assertNotIn("edit_file", names_before_plan)
        self.assertNotIn("run_check", names_before_plan)
        self.assertNotIn("run_checks", names_before_plan)

        plan = {"plan": [{"id": "T1", "description": "Implement a verified fix"}]}
        names_after_plan = {
            item["function"]["name"] for item in agent.active_tools(plan)
        }
        self.assertIn("write_file", names_after_plan)
        self.assertIn("edit_file", names_after_plan)
        self.assertNotIn("run_check", names_after_plan)
        self.assertNotIn("run_checks", names_after_plan)

        agent.WRITE_COUNT = 1
        tools_after_write = {
            item["function"]["name"]: item for item in agent.active_tools(plan)
        }
        run_check_after_write = tools_after_write["run_check"]["function"]["parameters"]["properties"]["name"]["enum"]
        run_checks_after_write = tools_after_write["run_checks"]["function"]["parameters"]["properties"]["names"]["items"]["enum"]
        self.assertEqual(run_check_after_write, ["doctor", "build", "e2e", "bundle", "diff"])
        self.assertEqual(run_checks_after_write, ["doctor", "build", "e2e", "bundle", "diff"])

    def test_resumed_source_changes_unlock_doctor_without_session_writes(self) -> None:
        tools = {
            item["function"]["name"]: item
            for item in agent.active_tools({
                "plan": [{"id": "T1", "description": "Resume verified fix"}],
                "changed": ["src/fix.ts"],
            })
        }
        run_check = tools["run_check"]["function"]["parameters"]["properties"]["name"]["enum"]
        self.assertIn("doctor", run_check)
        self.assertIn("diff", run_check)

    def test_only_fixed_validation_commands_are_available(self) -> None:
        with self.assertRaises(ValueError):
            agent.run_check({"name": "bash -c 'echo unsafe'"})

    def test_cloudflare_credentials_are_not_inherited_by_check_processes(self) -> None:
        completed = subprocess.CompletedProcess(args=["npm"], returncode=0, stdout="ok")
        with mock.patch.dict(os.environ, {
            "".join(map(chr, (67, 76, 79, 85, 68, 70, 76, 65, 82, 69, 95, 65, 80, 73, 95, 84, 79, 75, 69, 78))): "placeholder",
            "CLOUDFLARE_ACCOUNT_ID": "placeholder",
        }), mock.patch.object(agent.subprocess, "run", return_value=completed) as run:
            result = agent.run_check({"name": "build"})

        child_env = run.call_args.kwargs["env"]
        self.assertTrue(result["success"])
        self.assertNotIn("".join(map(chr, (67, 76, 79, 85, 68, 70, 76, 65, 82, 69, 95, 65, 80, 73, 95, 84, 79, 75, 69, 78))), child_env)
        self.assertNotIn("CLOUDFLARE_ACCOUNT_ID", child_env)



    def test_read_files_batches_multiple_paths_in_one_tool_call(self) -> None:
        (agent.ROOT / "src" / "one.ts").write_text("export const one = 1;\n", encoding="utf-8")
        (agent.ROOT / "src" / "two.ts").write_text("export const two = 2;\n", encoding="utf-8")
        result = agent.read_files({"paths": ["src/one.ts", "src/two.ts"]})
        self.assertEqual(len(result["files"]), 2)
        self.assertIn("one = 1", result["files"][0]["content"])
        self.assertIn("two = 2", result["files"][1]["content"])
        self.assertEqual(agent.FILE_READ_CALLS, 2)

    def test_read_files_returns_per_file_errors_without_spending_budget(self) -> None:
        result = agent.read_files({"paths": ["src/missing.ts", "../outside.ts"]})
        self.assertEqual(len(result["files"]), 2)
        self.assertIn("error", result["files"][0])
        self.assertIn("error", result["files"][1])
        self.assertEqual(agent.FILE_READ_CALLS, 0)

    def test_open_source_research_limits_are_bounded(self) -> None:
        self.assertEqual(agent.MAX_SEARCH_CALLS, 1)
        self.assertEqual(agent.MAX_REPO_INSPECTIONS, 2)
        self.assertEqual(agent.MAX_OPEN_SOURCE_FILE_READS, 3)
        self.assertEqual(agent.MAX_RESEARCH_CALLS, 6)

    def test_read_file_caches_unchanged_files_without_spending_budget(self) -> None:
        path = agent.ROOT / "src" / "cached.ts"
        path.write_text("export const cached = true;\n", encoding="utf-8")
        first = agent.read_file({"path": "src/cached.ts"})
        self.assertEqual(agent.FILE_READ_CALLS, 1)
        agent.FILE_READ_CALLS = agent.MAX_FILE_READ_CALLS
        second = agent.read_file({"path": "src/cached.ts"})
        self.assertEqual(second, first)
        self.assertEqual(agent.FILE_READ_CALLS, agent.MAX_FILE_READ_CALLS)

    def test_read_only_progress_guard_counts_cached_reads_before_a_plan_exists(self) -> None:
        count = 0
        for _ in range(agent.MAX_CONSECUTIVE_READ_ONLY_TOOLS):
            count = agent.update_read_only_progress(
                count, "read_file", False, write_count=0, write_count_before_tool=0,
            )
        self.assertEqual(count, agent.MAX_CONSECUTIVE_READ_ONLY_TOOLS)

    def test_read_only_progress_guard_resets_only_after_a_successful_write(self) -> None:
        count = agent.update_read_only_progress(
            5, "edit_file", False, write_count=1, write_count_before_tool=0,
        )
        self.assertEqual(count, 0)
        count = agent.update_read_only_progress(
            5, "edit_file", True, write_count=0, write_count_before_tool=0,
        )
        self.assertEqual(count, 5)

    def test_successful_validation_counts_as_read_only_progress_after_an_edit(self) -> None:
        count = agent.update_read_only_progress(
            0, "run_check", False, write_count=1, write_count_before_tool=1,
        )
        self.assertEqual(count, 1)
        count = agent.update_read_only_progress(
            1, "edit_file", False, write_count=2, write_count_before_tool=1,
        )
        self.assertEqual(count, 0)

    def test_no_op_write_does_not_reset_read_only_progress(self) -> None:
        count = agent.update_read_only_progress(
            5, "write_file", False, write_count=1, write_count_before_tool=1,
        )
        self.assertEqual(count, 5)

    def test_post_plan_validation_waits_for_a_real_source_edit(self) -> None:
        previous_write_count = agent.WRITE_COUNT
        agent.WRITE_COUNT = 0
        self.addCleanup(setattr, agent, "WRITE_COUNT", previous_write_count)
        plan = {"plan": [{"step": "Implement a verified fix"}], "post_plan_read_only_tools": 0}

        tools_before_edit = {
            item["function"]["name"]
            for item in agent.active_tools(plan)
            if isinstance(item, dict) and isinstance(item.get("function"), dict)
        }
        self.assertNotIn("run_check", tools_before_edit)
        self.assertNotIn("run_checks", tools_before_edit)
        self.assertIn("run_check", agent.READ_ONLY_PROGRESS_TOOLS)
        self.assertNotIn("run_check", agent.DISCOVERY_PROGRESS_TOOLS)

        # A real write makes validation available. A focused post-plan read
        # batch can close discovery without hiding validation for that change.
        agent.WRITE_COUNT = 1
        tools_after_edit = {
            item["function"]["name"]
            for item in agent.active_tools(plan)
            if isinstance(item, dict) and isinstance(item.get("function"), dict)
        }
        self.assertIn("run_check", tools_after_edit)
        self.assertIn("run_checks", tools_after_edit)

        plan["post_plan_read_only_tools"] = 1
        tools_after_read = {
            item["function"]["name"]
            for item in agent.active_tools(plan)
            if isinstance(item, dict) and isinstance(item.get("function"), dict)
        }
        self.assertNotIn("read_file", tools_after_read)
        self.assertNotIn("read_files", tools_after_read)
        self.assertIn("run_check", tools_after_read)
        self.assertIn("run_checks", tools_after_read)

        # A checkpoint carrying a prior real change also permits validation
        # after the process restarts and the in-memory write counter resets.
        agent.WRITE_COUNT = 0
        plan["changed"] = ["src/fix.ts"]
        tools_after_checkpointed_edit = {
            item["function"]["name"]
            for item in agent.active_tools(plan)
            if isinstance(item, dict) and isinstance(item.get("function"), dict)
        }
        self.assertIn("run_check", tools_after_checkpointed_edit)
        self.assertIn("run_checks", tools_after_checkpointed_edit)

    def test_write_invalidates_cached_file_content(self) -> None:
        path = agent.ROOT / "src" / "cached.ts"
        path.write_text("export const value = 1;\n", encoding="utf-8")
        first = agent.read_file({"path": "src/cached.ts"})
        agent.write_file({
            "path": "src/cached.ts",
            "content": "export const value = 2;\n",
            "expected_sha256": first["sha256"],
        })
        second = agent.read_file({"path": "src/cached.ts"})
        self.assertNotEqual(second["sha256"], first["sha256"])
        self.assertIn("value = 2", second["content"])

    def test_secret_scanner_does_not_flag_risk_based_prose(self) -> None:
        self.assertFalse(agent.looks_secret(
            "The paper exchange uses risk-based position sizing."
        ))

    def test_secret_scanner_detects_token_shaped_secret_not_generic_sk_hyphen(self) -> None:
        self.assertTrue(agent.looks_secret("value = sk-" + "A" * 24))
        self.assertFalse(agent.looks_secret("risk-based position sizing"))





class DurableAutopilotStateTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_root = agent.ROOT
        agent.ROOT = Path(self.temp_dir.name)
        (agent.ROOT / "src").mkdir()
        self.original_write_count = agent.WRITE_COUNT
        self.original_written_bytes = agent.WRITTEN_BYTES
        self.original_read_bytes = agent.READ_BYTES
        self.original_file_read_calls = agent.FILE_READ_CALLS
        self.original_current_change_checks = list(agent.CURRENT_CHANGE_CHECKS)
        self.original_check_results = list(agent.CHECK_RESULTS)
        self.original_list_files_called = agent.LIST_FILES_CALLED
        agent.LIST_FILES_CALLED = False
        agent.WRITE_COUNT = 0
        agent.WRITTEN_BYTES = 0
        agent.READ_BYTES = 0
        agent.FILE_READ_CALLS = 0
        agent.READ_FILE_CACHE.clear()
        agent.CURRENT_CHANGE_CHECKS.clear()
        agent.CHECK_RESULTS.clear()

    def tearDown(self) -> None:
        agent.ROOT = self.original_root
        agent.WRITE_COUNT = self.original_write_count
        agent.WRITTEN_BYTES = self.original_written_bytes
        agent.READ_BYTES = self.original_read_bytes
        agent.FILE_READ_CALLS = self.original_file_read_calls
        agent.CURRENT_CHANGE_CHECKS[:] = self.original_current_change_checks
        agent.CHECK_RESULTS[:] = self.original_check_results
        agent.LIST_FILES_CALLED = self.original_list_files_called
        self.temp_dir.cleanup()
    def test_retry_after_accepts_delta_seconds(self) -> None:
        self.assertEqual(durable_state.parse_retry_after("12.5", now=100), 12.5)

    def test_retry_after_accepts_http_date(self) -> None:
        target = datetime.fromtimestamp(160, tz=timezone.utc)
        header = format_datetime(target, usegmt=True)
        self.assertEqual(durable_state.parse_retry_after(header, now=100), 60.0)

    def test_retry_after_rejects_invalid_values(self) -> None:
        self.assertIsNone(durable_state.parse_retry_after("not-a-date", now=100))
        self.assertIsNone(durable_state.parse_retry_after(None, now=100))

    def test_retry_delay_honors_provider_value_with_a_hard_cap(self) -> None:
        self.assertEqual(durable_state.retry_delay(3, "45", max_seconds=60), 45.0)
        self.assertEqual(durable_state.retry_delay(3, "900", max_seconds=300), 900.0)
        self.assertEqual(agent.ProviderBackoffDeferred(900).delay_seconds, 900)

    def test_model_call_defers_long_provider_retry_after_without_retrying_early(self) -> None:
        error = __import__("urllib.error", fromlist=["HTTPError"]).HTTPError(
            "https://api.cloudflare.com/test", 429, "rate limited",
            {"Retry-After": "600"}, io.BytesIO(b'{"error":"rate limit"}'),
        )
        with mock.patch.object(agent, "load_usage_ledger"):
            with mock.patch.object(agent.urllib.request, "urlopen", side_effect=error) as request:
                with self.assertRaises(agent.ProviderBackoffDeferred) as raised:
                    agent.call_model([{"role": "system", "content": "system"},
                                      {"role": "user", "content": "task"}], {})
        self.assertEqual(raised.exception.delay_seconds, 600)
        self.assertEqual(request.call_count, 1)
    def test_retry_delay_uses_bounded_exponential_backoff(self) -> None:
        self.assertEqual(durable_state.retry_delay(0, base_seconds=3, max_seconds=20), 3)
        self.assertEqual(durable_state.retry_delay(3, base_seconds=3, max_seconds=20), 20)

    def test_atomic_json_write_produces_complete_readable_state(self) -> None:
        path = Path(self.temp_dir.name) / "state" / "checkpoint.json"
        durable_state.atomic_write_json(path, {"version": 1, "messages": [], "report": {"status": "saved"}})
        self.assertEqual(__import__("json").loads(path.read_text(encoding="utf-8"))["report"]["status"], "saved")
        self.assertEqual(list(path.parent.glob("*.tmp")), [])

    def test_append_jsonl_preserves_prior_events(self) -> None:
        path = Path(self.temp_dir.name) / "events.jsonl"
        durable_state.append_jsonl(path, {"kind": "tool_completed", "tool": "read_file"})
        durable_state.append_jsonl(path, {"kind": "checkpoint_saved"})
        events = [__import__("json").loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([event["kind"] for event in events], ["tool_completed", "checkpoint_saved"])
        self.assertTrue(all(event.get("event_id") for event in events))

    def test_checkpoint_validation_rejects_invalid_messages(self) -> None:
        valid = {"version": 1, "messages": [{"role": "system"}, {"role": "user"}], "report": {}}
        self.assertEqual(len(durable_state.validate_checkpoint(valid, 1)[0]), 2)
        with self.assertRaises(ValueError):
            durable_state.validate_checkpoint({"version": 1, "messages": [{"role": "user"}], "report": {}}, 1)

    def test_checkpoint_validation_rejects_unknown_message_roles_and_phases(self) -> None:
        with self.assertRaisesRegex(ValueError, "message role"):
            durable_state.validate_checkpoint({"version": 1, "messages": [{"role": "system"},
                                                {"role": "function"}], "report": {}}, 1)
        with self.assertRaisesRegex(ValueError, "lifecycle phase"):
            durable_state.validate_checkpoint({"version": 1, "messages": [{"role": "system"}, {"role": "user"}],
                                                "report": {"phase_state": {"phase": "unknown"}}}, 1)
    def test_checkpoint_validation_rejects_malformed_report_fields(self) -> None:
        base = {"version": 1, "messages": [{"role": "system"}, {"role": "user"}], "report": {"changed": "src/a.ts"}}
        with self.assertRaisesRegex(ValueError, "changed must be a list"):
            durable_state.validate_checkpoint(base, 1)
        huge = {"version": 1, "messages": [{"role": "system"}, {"role": "user"}],
                "report": {"provider_not_before_epoch": 10 ** 1000}}
        with self.assertRaisesRegex(ValueError, "retry timestamp is invalid"):
            durable_state.validate_checkpoint(huge, 1)

    def test_checkpoint_validation_rejects_unsupported_versions(self) -> None:
        with self.assertRaises(ValueError):
            durable_state.validate_checkpoint({"version": 2, "messages": [{"role": "system"}], "report": {}}, 1)

    def test_checkpoint_validation_rejects_changes_to_autopilot_safety_tests(self) -> None:
        for path in (
            "tests/test_cloud_autopilot_agent.py",
            "tests/test_cloud_autopilot_workflow.py",
            "tests/test_cloud_autopilot_workflow_contract.py",
        ):
            payload = {
                "version": 1,
                "messages": [{"role": "system"}, {"role": "user"}],
                "report": {"changed": [path]},
            }
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "changed paths"):
                durable_state.validate_checkpoint(payload, 1)
        allowed = {
            "version": 1,
            "messages": [{"role": "system"}, {"role": "user"}],
            "report": {"changed": ["tests/test_strategy.py"]},
        }
        self.assertEqual(
            durable_state.validate_checkpoint(allowed, 1)[1]["changed"],
            ["tests/test_strategy.py"],
        )

    def test_checkpoint_validation_accepts_batched_check_history(self) -> None:
        payload = {
            "version": 1,
            "messages": [{"role": "system"}, {"role": "user"}],
            "report": {
                "tool_history": [{
                    "tool": "run_checks",
                    "input": {"names": ["build", "bundle"]},
                    "success": True,
                    "source_changed": False,
                    "repeat_blocked": False,
                }]
            },
        }
        self.assertEqual(
            durable_state.validate_checkpoint(payload, 1)[1]["tool_history"][0]["input"]["names"],
            ["build", "bundle"],
        )

    def test_checkpoint_validation_rejects_malformed_batched_check_history(self) -> None:
        for history in (
            {"tool": "run_checks", "input": {"names": ["build", 7]}, "success": True},
            {"tool": "run_check", "input": {"name": "bundle"}, "success": True, "source_changed": "yes"},
            {"tool": "run_check", "input": {"name": "bundle"}, "success": True, "repeat_blocked": 1},
        ):
            payload = {
                "version": 1,
                "messages": [{"role": "system"}, {"role": "user"}],
                "report": {"tool_history": [history]},
            }
            with self.subTest(history=history), self.assertRaisesRegex(ValueError, "tool history"):
                durable_state.validate_checkpoint(payload, 1)

    def test_agent_checkpoint_persists_each_tool_transition_and_event(self) -> None:
        checkpoint = Path(self.temp_dir.name) / "checkpoint.json"
        events = Path(self.temp_dir.name) / "events.jsonl"
        messages = [{"role": "system", "content": "rules"}, {"role": "user", "content": "task"}]
        report = {"status": "started", "tool_history": [{"tool": "read_files", "success": True}]}
        with mock.patch.object(agent, "CHECKPOINT", checkpoint), mock.patch.object(agent, "EVENT_LOG", events):
            agent.save_checkpoint(messages, report)
            restored_messages, restored_report = agent.load_checkpoint()
        self.assertEqual(restored_messages, messages)
        self.assertEqual(restored_report["status"], "started")
        event = __import__("json").loads(events.read_text(encoding="utf-8").splitlines()[0])
        self.assertEqual(event["kind"], "checkpoint_saved")
        self.assertEqual(event["message_count"], 2)
    def test_lifecycle_phase_transitions_are_validated(self) -> None:
        state = {"phase": "planning", "sequence": 0, "history": []}
        state = durable_state.transition_phase(state, "discovery", "inspect repository")
        state = durable_state.transition_phase(state, "implementation", "start code changes")
        state = durable_state.transition_phase(state, "verification", "run checks")
        self.assertEqual(state["phase"], "verification")
        self.assertEqual(state["sequence"], 3)
        with self.assertRaises(ValueError):
            durable_state.transition_phase(state, "planning", "must not regress")

    def test_tool_phase_mapping_does_not_regress_during_implementation(self) -> None:
        state = {"phase": "implementation", "sequence": 2, "history": []}
        self.assertIsNone(durable_state.phase_for_tool(state, "read_files", True, {}))
        self.assertEqual(durable_state.phase_for_tool(state, "run_check", False, {"success": False}), "repair")
        self.assertIsNone(durable_state.phase_for_tool({"phase": "planning"}, "run_check", False, {"success": False}))

    def test_completion_gate_requires_current_doctor_and_diff(self) -> None:
        checks = [{"check": "doctor", "success": True}, {"check": "diff", "success": False}]
        self.assertEqual(durable_state.missing_required_checks(checks, True), ["diff"])
        checks[1]["success"] = True
        self.assertEqual(durable_state.missing_required_checks(checks, True), [])
        self.assertEqual(durable_state.missing_required_checks([], False), [])

    def test_verification_checks_can_run_after_resume_without_session_writes(self) -> None:
        completed = mock.Mock(returncode=0, stdout="doctor passed")
        with mock.patch.object(agent.subprocess, "run", return_value=completed):
            result = agent.run_check({"name": "doctor"}, {"changed": ["src/a.ts"]})
        self.assertTrue(result["success"])

    def test_verification_checks_without_changes_remain_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "only after a source edit"):
            agent.run_check({"name": "doctor"}, {"changed": []})
    def test_edit_file_applies_one_exact_match_with_compare_before_write(self) -> None:
        path = agent.ROOT / "src" / "edit-target.ts"
        path.write_text("const status = 'old';\\n", encoding="utf-8")
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        result = agent.edit_file({
            "path": "src/edit-target.ts",
            "old_text": "'old'",
            "new_text": "'ready'",
            "expected_sha256": digest,
        })
        self.assertEqual(result["replacements"], 1)
        self.assertEqual(path.read_text(encoding="utf-8"), "const status = 'ready';\\n")

    def test_edit_file_rejects_ambiguous_matches(self) -> None:
        path = agent.ROOT / "src" / "ambiguous.ts"
        path.write_text("value + value", encoding="utf-8")
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        with self.assertRaisesRegex(ValueError, "found 2"):
            agent.edit_file({"path": "src/ambiguous.ts", "old_text": "value",
                             "new_text": "fixed", "expected_sha256": digest})
        self.assertEqual(path.read_text(encoding="utf-8"), "value + value")

    def test_edit_file_rejects_stale_sha_and_invalid_cardinality(self) -> None:
        path = agent.ROOT / "src" / "stale.ts"
        path.write_text("old", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Compare-before-edit failed"):
            agent.edit_file({"path": "src/stale.ts", "old_text": "old",
                             "new_text": "new", "expected_sha256": "stale"})
        with self.assertRaisesRegex(ValueError, "positive integer"):
            agent.edit_file({"path": "src/stale.ts", "old_text": "old",
                             "new_text": "new", "expected_sha256": hashlib.sha256(b"old").hexdigest(),
                             "expected_replacements": True})
    def test_finish_refuses_to_complete_before_required_checks(self) -> None:
        with self.assertRaisesRegex(ValueError, "Completion gate blocked"):
            agent.finish({"summary": "done"}, {"changed": ["src/a.ts"]})
        report = {"changed": ["src/a.ts"]}
        agent.set_plan({"tasks": [{"id": "T1", "description": "Implement the change", "status": "in_progress", "depends_on": []}]}, report)
        with self.assertRaisesRegex(ValueError, "already exists"):
            agent.set_plan({"tasks": [{"id": "T1", "description": "Implement the change", "status": "done", "depends_on": []}]}, report)
        agent.update_plan({"updates": [{"id": "T1", "status": "done"}]}, report)
        agent.CURRENT_CHANGE_CHECKS.extend([
            {"check": "doctor", "success": True},
            {"check": "diff", "success": True},
        ])
        self.assertTrue(agent.finish({"summary": "done"}, report)["finished"])
    def test_finish_blocks_when_worker_rollback_is_unverified(self) -> None:
        report = {"changed": [], "plan": [{"id": "T1", "description": "Complete the milestone", "status": "done", "depends_on": []}], "worker_execution": {"status": "rollback_failed"}}
        with self.assertRaisesRegex(ValueError, "rollback"):
            agent.finish({"summary": "done"}, report)

    def test_worker_subtasks_share_one_active_plan_milestone(self) -> None:
        report = {"plan": [{
            "id": "T1",
            "description": "Complete the editor workspace integration.",
            "status": "in_progress",
            "depends_on": [],
        }]}
        captured = {}

        def fake_worker_batch(assignments, **kwargs):
            captured["assignments"] = assignments
            state = {"status": "rejected", "tasks": [], "applied_files": []}
            report["worker_execution"] = state
            return state

        args = {"tasks": [
            {
                "plan_task_id": "T1",
                "agent_id": "ide",
                "allowed_paths": ["src/features/ide/editor/**"],
                "context_paths": ["src/features/ide/Editor.tsx"],
            },
            {
                "plan_task_id": "T1",
                "agent_id": "frontend",
                "allowed_paths": ["src/pages/**"],
                "context_paths": ["src/pages/Workspace.tsx"],
            },
        ]}
        with mock.patch.dict(os.environ, {"NERITH_SWARM_MAX_AGENTS": "2"}):
            with mock.patch.object(agent, "run_worker_batch", side_effect=fake_worker_batch):
                result = agent.run_implementation_workers(args, report)

        self.assertEqual(result["status"], "rejected")
        self.assertEqual(len(captured["assignments"]), 2)
        self.assertNotEqual(captured["assignments"][0]["task_id"], captured["assignments"][1]["task_id"])
        self.assertEqual(captured["assignments"][0]["task_id"].split("-worker-")[0],
                         captured["assignments"][1]["task_id"].split("-worker-")[0])
        self.assertEqual(result["parent_plan_task_id"], "T1")

    def test_worker_tool_remains_disabled_for_single_coordinator_architecture(self) -> None:
        def tool_names():
            return {
                item["function"]["name"] for item in agent.active_tools()
                if isinstance(item, dict) and isinstance(item.get("function"), dict)
            }

        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertNotIn("run_workers", tool_names())
        with mock.patch.dict(os.environ, {"NERITH_SWARM_ENABLED": "true"}):
            self.assertNotIn("run_workers", tool_names())
        with mock.patch.dict(os.environ, {"NERITH_SWARM_ENABLED": "false"}):
            self.assertNotIn("run_workers", tool_names())

    def test_plan_requires_dependencies_to_finish_before_task_starts(self) -> None:
        initial = [
            {"id": "T1", "description": "Inspect current architecture", "status": "pending", "depends_on": []},
            {"id": "T2", "description": "Implement the feature", "status": "pending", "depends_on": ["T1"]},
        ]
        invalid_start = [dict(item) for item in initial]
        invalid_start[1]["status"] = "in_progress"
        with self.assertRaisesRegex(ValueError, "cannot start before dependencies"):
            durable_state.validate_plan_update(initial, invalid_start)
        started = [dict(item) for item in initial]
        started[0]["status"] = "in_progress"
        started = durable_state.validate_plan_update(initial, started)
        updated = [dict(item) for item in started]
        updated[0]["status"] = "done"
        updated[1]["status"] = "in_progress"
        result = durable_state.validate_plan_update(started, updated)
        self.assertEqual(result[1]["status"], "in_progress")

    def test_plan_rejects_cycles_and_unknown_dependencies(self) -> None:
        cycle = [{"id": "A", "description": "A", "depends_on": ["B"]},
                 {"id": "B", "description": "B", "depends_on": ["A"]}]
        with self.assertRaisesRegex(ValueError, "cycle"):
            durable_state.validate_plan_update([], cycle)
        with self.assertRaisesRegex(ValueError, "unknown dependency"):
            durable_state.validate_plan_update([], [{"id": "A", "description": "A", "depends_on": ["missing"]}])

    def test_new_plan_cannot_mark_tasks_done_before_work_starts(self) -> None:
        tasks = [{"id": "A", "description": "Implement", "status": "done", "depends_on": []}]
        with self.assertRaisesRegex(ValueError, "must start pending or in_progress"):
            durable_state.validate_plan_update([], tasks)
    def test_plan_allows_only_one_in_progress_task(self) -> None:
        tasks = [
            {"id": "A", "description": "First task", "status": "in_progress", "depends_on": []},
            {"id": "B", "description": "Second task", "status": "in_progress", "depends_on": []},
        ]
        with self.assertRaisesRegex(ValueError, "Only one engineering plan task"):
            durable_state.validate_plan_update([], tasks)

    def test_plan_requires_pending_tasks_to_start_before_completion(self) -> None:
        existing = [{"id": "A", "description": "Implement", "status": "pending", "depends_on": []}]
        proposed = [{"id": "A", "description": "Implement", "status": "done", "depends_on": []}]
        with self.assertRaisesRegex(ValueError, "Invalid plan status transition"):
            durable_state.validate_plan_update(existing, proposed)
    def test_plan_cannot_remove_or_rewrite_committed_tasks(self) -> None:
        initial = [{"id": "A", "description": "Inspect", "status": "done", "depends_on": []}]
        with self.assertRaisesRegex(ValueError, "cannot be added, removed, or renumbered"):
            durable_state.validate_plan_update(initial, [{"id": "B", "description": "Replace", "depends_on": []}])
        with self.assertRaisesRegex(ValueError, "cannot be rewritten"):
            durable_state.validate_plan_update(initial, [{"id": "A", "description": "Changed", "depends_on": []}])

    def test_finish_requires_all_plan_tasks_done_after_changes(self) -> None:
        report = {"changed": ["src/a.ts"], "plan": [{"id": "A", "description": "Implement",
                  "status": "in_progress", "depends_on": []}]}
        with self.assertRaisesRegex(ValueError, "unfinished"):
            agent.finish({"summary": "done"}, report)
    def test_incomplete_plan_tasks_handles_malformed_entries_without_crashing(self) -> None:
        self.assertEqual(durable_state.incomplete_plan_tasks([None, {"id": "T2", "status": "pending"}]),
                         ["unknown", "T2"])

    def test_phase_transition_rejects_malformed_history_and_sequence(self) -> None:
        with self.assertRaisesRegex(ValueError, "history must be a list"):
            durable_state.transition_phase({"phase": "planning", "history": "bad"}, "discovery", "test")
        with self.assertRaisesRegex(ValueError, "sequence must be"):
            durable_state.transition_phase({"phase": "planning", "history": [], "sequence": "bad"}, "discovery", "test")

    def test_failure_fingerprint_is_stable_and_sensitive_to_input(self) -> None:
        first = durable_state.failure_fingerprint("write_file", {"path": "src/a.ts"}, "ValueError", "bad content")
        same = durable_state.failure_fingerprint("write_file", {"path": "src/a.ts"}, "ValueError", "bad content")
        changed = durable_state.failure_fingerprint("write_file", {"path": "src/b.ts"}, "ValueError", "bad content")
        self.assertEqual(first, same)
        self.assertNotEqual(first, changed)


    def test_checkpoint_snapshot_completes_interrupted_tool_batch(self) -> None:
        messages = [
            {"role": "system", "content": "system"},
            {"role": "user", "content": "task"},
            {"role": "assistant", "tool_calls": [
                {"id": "call-1", "type": "function", "function": {"name": "read_file", "arguments": '{"path":"src/a.ts"}'}},
                {"id": "call-2", "type": "function", "function": {"name": "read_file", "arguments": '{"path":"src/b.ts"}'}},
            ]},
            {"role": "tool", "tool_call_id": "call-1", "content": '{"ok":true}'},
        ]
        snapshot = agent.checkpoint_message_snapshot(messages)
        self.assertEqual(len(messages), 4)
        self.assertEqual(snapshot[-1]["tool_call_id"], "call-2")
        durable_state.validate_checkpoint({"version": 1, "messages": snapshot, "report": {}}, 1)

    def test_checkpoint_snapshot_rejects_unmatched_tool_result(self) -> None:
        with self.assertRaisesRegex(ValueError, "unmatched tool response"):
            agent.checkpoint_message_snapshot([
                {"role": "system", "content": "system"},
                {"role": "user", "content": "task"},
                {"role": "tool", "tool_call_id": "missing", "content": "{}"},
            ])

    def test_load_checkpoint_rejects_oversized_state_with_bounded_read(self) -> None:
        original = agent.CHECKPOINT
        try:
            with tempfile.TemporaryDirectory() as temp:
                agent.CHECKPOINT = Path(temp) / "checkpoint.json"
                agent.CHECKPOINT.write_bytes(b"x" * 5_000_001)
                with self.assertRaisesRegex(RuntimeError, "5 MiB"):
                    agent.load_checkpoint()
        finally:
            agent.CHECKPOINT = original

    def test_usage_ledger_rejects_oversized_state(self) -> None:
        original = agent.USAGE_LEDGER
        try:
            with tempfile.TemporaryDirectory() as temp:
                agent.USAGE_LEDGER = Path(temp) / "usage.json"
                agent.USAGE_LEDGER.write_bytes(b"x" * 256_001)
                with self.assertRaisesRegex(ValueError, "refusing to reset"):
                    agent.load_usage_ledger()
                self.assertEqual(agent.USAGE_LEDGER.read_bytes(), b"x" * 256_001)
        finally:
            agent.USAGE_LEDGER = original

    def test_run_check_fails_closed_on_invalid_deadline_environment(self) -> None:
        with mock.patch.dict(os.environ, {
            "NERITH_DEADLINE_EPOCH": "not-an-epoch",
            "NERITH_TIME_RESERVE_SECONDS": "invalid",
        }), mock.patch.object(agent.subprocess, "run") as run:
            result = agent.run_check({"name": "build"}, {})
        self.assertFalse(result["success"])
        self.assertIn("valid Unix timestamp", result["output"])
        run.assert_not_called()

    def test_run_check_refuses_to_start_when_deadline_reserve_is_exhausted(self) -> None:
        with mock.patch.dict(os.environ, {
            "NERITH_DEADLINE_EPOCH": "1",
            "NERITH_TIME_RESERVE_SECONDS": "900",
        }), mock.patch.object(agent.subprocess, "run") as run:
            result = agent.run_check({"name": "build"}, {})
        self.assertFalse(result["success"])
        run.assert_not_called()


    def test_compact_messages_rejects_missing_system_or_task(self) -> None:
        with self.assertRaisesRegex(ValueError, "system and task"):
            agent.compact_messages([{"role": "system", "content": "only system"}], {})

    def test_read_open_source_file_rejects_malformed_base64(self) -> None:
        agent.INSPECTED_REPOS["owner/repo"] = {"license": "MIT", "branch": "main"}
        with mock.patch.object(agent, "github_get", return_value={
            "type": "file", "encoding": "base64", "content": "%%%not-base64%%%"
        }):
            with self.assertRaisesRegex(ValueError, "malformed base64"):
                agent.read_open_source_file({"full_name": "owner/repo", "path": "src/index.ts"})

    def test_safe_path_rejects_dangling_symlinks(self) -> None:
        target = Path(self.temp_dir.name) / "outside-missing"
        link = agent.ROOT / "src" / "dangling"
        link.symlink_to(target)
        with self.assertRaisesRegex(ValueError, "Symlinks are blocked"):
            agent.safe_path("src/dangling")

    def test_file_inventory_covers_the_full_read_only_repository_scope(self) -> None:
        temporary_root = agent.ROOT
        previous_list_files_called = agent.LIST_FILES_CALLED
        agent.ROOT = self.original_root
        agent.LIST_FILES_CALLED = False
        try:
            result = agent.list_files({})
            readable_workflow = agent.safe_path(".github/workflows/cloudflare-failover-simulation.yml")
            self.assertTrue(readable_workflow.is_file())
            with self.assertRaises(ValueError):
                agent.safe_path(".github/workflows/cloudflare-failover-simulation.yml", writing=True)
        finally:
            agent.ROOT = temporary_root
            agent.LIST_FILES_CALLED = previous_list_files_called
        files = set(result["files"])
        self.assertFalse(result["truncated"])
        self.assertGreaterEqual(result["total_bytes"], 1_200_000)
        self.assertGreaterEqual(len(files), 118)
        for expected in (
            "src-tauri/Cargo.toml",
            "package.json",
            ".devcontainer/devcontainer.json",
            ".github/CODEOWNERS",
            ".github/workflows/native-ide.yml",
            ".github/workflows/cloudflare-failover-simulation.yml",
            ".github/workflows/autopilot-pr-merge.yml",
            "SECURITY.md",
            "ATTRIBUTION.md",
            "THIRD_PARTY_NOTICES.md",
        ):
            self.assertIn(expected, files)
        self.assertLessEqual(len(files), agent.MAX_FILES)
        self.assertLessEqual(result["total_bytes"], agent.MAX_INVENTORY_BYTES)

    def test_file_listing_does_not_follow_symlinked_allowed_root(self) -> None:
        external = Path(self.temp_dir.name) / "external"
        external.mkdir()
        (external / "secret.ts").write_text("export const safe = true;", encoding="utf-8")
        (agent.ROOT / "src").rmdir()
        (agent.ROOT / "src").symlink_to(external, target_is_directory=True)
        previous_list_files_called = agent.LIST_FILES_CALLED
        agent.LIST_FILES_CALLED = False
        try:
            result = agent.list_files({})
        finally:
            agent.LIST_FILES_CALLED = previous_list_files_called
        self.assertNotIn("src/secret.ts", result["files"])

    def test_daily_budget_parser_defaults_safely_for_invalid_values(self) -> None:
        with mock.patch.dict(os.environ, {"NERITH_DAILY_NEURON_BUDGET": "not-a-number"}):
            self.assertEqual(agent._read_daily_neuron_budget(), 0)
        with mock.patch.dict(os.environ, {"NERITH_DAILY_NEURON_BUDGET": "-5"}):
            self.assertEqual(agent._read_daily_neuron_budget(), 0)
        with mock.patch.dict(os.environ, {"NERITH_DAILY_NEURON_BUDGET": str(10 ** 30)}):
            self.assertEqual(agent._read_daily_neuron_budget(), 1_000_000_000_000)

    def test_estimate_neurons_rejects_unbounded_provider_token_counts(self) -> None:
        with self.assertRaisesRegex(ValueError, "safe bounds"):
            agent.estimate_neurons(10 ** 30, 1)
        with self.assertRaisesRegex(ValueError, "safe bounds"):
            agent.estimate_neurons(True, 1)

    def test_workflow_resume_is_queued_validated_and_lossless(self) -> None:
        workflow = (Path(__file__).resolve().parents[1] / ".github" / "workflows" /
                    "cloud-autopilot.yml").read_text(encoding="utf-8")
        self.assertIn("queue: max", workflow)
        self.assertIn("--status completed", workflow)
        self.assertIn("CURRENT_WORKFLOW_ID", workflow)
        self.assertIn("SELECTED_WORKFLOW_ID", workflow)
        self.assertIn('find "$RUNNER_TEMP/nerith-resume" -type l', workflow)
        self.assertIn('AGENT_STATUS" = "invalid_checkpoint"', workflow)
        self.assertIn("CHECKPOINT_SAVED=false", workflow)
        self.assertIn("git merge-base --is-ancestor", workflow)
        self.assertIn("GIT binary patch", workflow)
        self.assertIn("120000|160000", workflow)
        self.assertNotIn("MAX_ITERATIONS=", workflow)
        self.assertIn('"iteration_safety_cap": None', workflow)
        self.assertIn("AUTOPILOT_DEADLINE_EPOCH - $(date +%s)", workflow)
        self.assertNotIn('cp "$RUNNER_TEMP/nerith-resume/changes.patch" "$RUNNER_TEMP/nerith-resume/full-branch.patch"', workflow)

    def test_github_search_normalizes_malformed_metadata(self) -> None:
        previous_search, previous_research = agent.SEARCH_CALLS, agent.RESEARCH_CALLS
        try:
            agent.SEARCH_CALLS = 0
            agent.RESEARCH_CALLS = 0
            payload = {"total_count": "not-a-count", "items": [{
                "full_name": "owner/repo", "description": 123, "topics": "not-a-list",
                "license": "MIT", "stargazers_count": -1,
            }]}
            with mock.patch.object(agent, "github_get", return_value=payload):
                result = agent.search_open_source({"query": "cloud autopilot"})
            self.assertEqual(result["repositories"][0]["description"], "")
            self.assertIsNone(result["total_count"])
            self.assertEqual(result["repositories"][0]["topics"], [])
            self.assertIsNone(result["repositories"][0]["stars"])
            self.assertIsNone(result["repositories"][0]["license_spdx"])
        finally:
            agent.SEARCH_CALLS, agent.RESEARCH_CALLS = previous_search, previous_research

    def test_repository_inspection_normalizes_malformed_metadata(self) -> None:
        previous = (agent.RESEARCH_CALLS, agent.REPO_INSPECTIONS, dict(agent.INSPECTED_REPOS))
        try:
            agent.RESEARCH_CALLS = 0
            agent.REPO_INSPECTIONS = 0
            agent.INSPECTED_REPOS.clear()
            meta = {"license": "invalid", "default_branch": [], "description": 7, "topics": "bad"}
            with mock.patch.object(agent, "github_get", side_effect=[meta, {}, {}]):
                result = agent.inspect_open_source({"full_name": "owner/repo"})
            self.assertEqual(result["description"], "")
            self.assertEqual(result["default_branch"], "main")
            self.assertEqual(result["topics"], [])
            self.assertIsNone(result["license_spdx"])
        finally:
            agent.RESEARCH_CALLS, agent.REPO_INSPECTIONS = previous[0], previous[1]
            agent.INSPECTED_REPOS.clear()
            agent.INSPECTED_REPOS.update(previous[2])

    def test_provider_retry_defers_before_finalization_reserve(self) -> None:
        with mock.patch.object(agent, "_execution_deadline", return_value=2000), \
             mock.patch.object(agent, "_time_reserve_seconds", return_value=900), \
             mock.patch.object(agent.time, "time", return_value=1000):
            self.assertTrue(agent.should_defer_provider_retry(101))
            self.assertFalse(agent.should_defer_provider_retry(50))
        with mock.patch.object(agent, "_execution_deadline", side_effect=ValueError("bad deadline")):
            self.assertTrue(agent.should_defer_provider_retry(1))

    def test_invalid_checkpoint_is_quarantined_without_reupload(self) -> None:
        original = (agent.ACCOUNT, agent.TOKEN, agent.CHECKPOINT, agent.REPORT, agent.USAGE_LEDGER)
        try:
            with tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                agent.ACCOUNT = "test-account"
                agent.TOKEN = "test-token"
                agent.CHECKPOINT = root / "checkpoint.json"
                agent.REPORT = root / "report.json"
                agent.USAGE_LEDGER = root / "usage.json"
                agent.CHECKPOINT.write_text("{broken", encoding="utf-8")
                with mock.patch.object(agent, "load_usage_ledger"):
                    self.assertEqual(agent.main(), 1)
                self.assertFalse(agent.CHECKPOINT.exists())
                self.assertTrue((root / "checkpoint.json.invalid").exists())
                report = json.loads(agent.REPORT.read_text(encoding="utf-8"))
                self.assertEqual(report["status"], "invalid_checkpoint")
        finally:
            agent.ACCOUNT, agent.TOKEN, agent.CHECKPOINT, agent.REPORT, agent.USAGE_LEDGER = original

    def test_read_file_rejects_invalid_utf8_without_spending_budget(self) -> None:
        path = agent.ROOT / "src" / "invalid-utf8.txt"
        path.write_bytes(b"\xff\xfe")
        before = agent.FILE_READ_CALLS
        attempts_before = agent.FILE_READ_ATTEMPTS
        with self.assertRaisesRegex(ValueError, "valid UTF-8"):
            agent.read_file({"path": "src/invalid-utf8.txt"})
        self.assertEqual(agent.FILE_READ_CALLS, before)
        self.assertEqual(agent.FILE_READ_ATTEMPTS, attempts_before + 1)

    def test_read_open_source_file_rejects_invalid_utf8(self) -> None:
        agent.INSPECTED_REPOS["owner/repo"] = {"license": "MIT", "branch": "main"}
        with mock.patch.object(agent, "github_get", return_value={
            "type": "file", "encoding": "base64",
            "content": base64.b64encode(b"\xff").decode("ascii"),
        }):
            with self.assertRaisesRegex(ValueError, "valid UTF-8"):
                agent.read_open_source_file({"full_name": "owner/repo", "path": "src/index.ts"})

    def test_checkpoint_directory_is_rejected_as_non_file(self) -> None:
        original = agent.CHECKPOINT
        try:
            with tempfile.TemporaryDirectory() as temp:
                agent.CHECKPOINT = Path(temp) / "checkpoint.json"
                agent.CHECKPOINT.mkdir()
                with self.assertRaisesRegex(RuntimeError, "not a regular file"):
                    agent.load_checkpoint()
        finally:
            agent.CHECKPOINT = original

    def test_usage_ledger_rejects_non_finite_json_numbers(self) -> None:
        original = agent.USAGE_LEDGER
        try:
            with tempfile.TemporaryDirectory() as temp:
                agent.USAGE_LEDGER = Path(temp) / "usage.json"
                today = agent.time.strftime("%Y-%m-%d", agent.time.gmtime())
                agent.USAGE_LEDGER.write_text(
                    '{"utc_date":"' + today + '","model":"' + agent.MODEL + '","estimated_neurons":NaN}',
                    encoding="utf-8",
                )
                with self.assertRaisesRegex(ValueError, "refusing to reset"):
                    agent.load_usage_ledger()
        finally:
            agent.USAGE_LEDGER = original

    def test_read_files_defers_oversized_combined_responses(self) -> None:
        paths = []
        for index in range(3):
            path = agent.ROOT / "src" / f"large-{index}.ts"
            path.write_text("x" * 40_000, encoding="utf-8")
            paths.append(f"src/large-{index}.ts")
        attempts_before = agent.FILE_READ_ATTEMPTS
        reads_before = agent.FILE_READ_CALLS
        result = agent.read_files({"paths": paths})
        self.assertTrue(result["deferred"])
        self.assertEqual(len(result["files"]), 3)
        self.assertEqual(agent.FILE_READ_CALLS, reads_before)
        self.assertEqual(agent.FILE_READ_ATTEMPTS, attempts_before)

    def test_prompt_compaction_uses_target_before_message_limit(self) -> None:
        messages = [
            {"role": "system", "content": "system"},
            {"role": "user", "content": "task"},
        ]
        for index in range(5):
            call_id = f"call-{index}"
            messages.append({"role": "assistant", "tool_calls": [
                {"id": call_id, "function": {"name": "read_file", "arguments": "{}"}}
            ]})
            messages.append({"role": "tool", "tool_call_id": call_id, "content": "x" * 60_000})
        self.assertEqual(len(messages), 12)
        compacted = agent.compact_messages(messages, {})
        self.assertLess(len(compacted), len(messages))
        self.assertLess(
            len(json.dumps(compacted, ensure_ascii=False, separators=(",", ":"))),
            agent.TARGET_PROMPT_CHARS,
        )

    def test_safe_path_rejects_ambiguous_and_oversized_path_strings(self) -> None:
        for raw in ("src//file.ts", "src/./file.ts", "src/file\nname.ts", "src/" + "a" * 1001):
            with self.subTest(path=raw[:40]):
                with self.assertRaises(ValueError):
                    agent.safe_path(raw)


    def test_update_plan_batches_status_changes_without_repeating_plan_payload(self) -> None:
        report = {"plan": []}
        agent.set_plan({"tasks": [
            {"id": "T1", "description": "Inspect architecture", "status": "in_progress", "depends_on": []},
            {"id": "T2", "description": "Implement change", "status": "pending", "depends_on": ["T1"]},
        ]}, report)
        result = agent.update_plan({"updates": [
            {"id": "T1", "status": "done"},
            {"id": "T2", "status": "in_progress"},
        ]}, report)
        self.assertEqual(result["completed"], 1)
        self.assertEqual(result["remaining"], ["T2"])
        self.assertEqual([item["status"] for item in report["plan"]], ["done", "in_progress"])

    def test_run_checks_batches_allowlisted_checks_and_records_each_result(self) -> None:
        completed = [
            __import__("types").SimpleNamespace(returncode=0, stdout="doctor passed"),
            __import__("types").SimpleNamespace(returncode=0, stdout="diff passed"),
        ]
        with mock.patch.object(agent.subprocess, "run", side_effect=completed) as run:
            result = agent.run_checks({"names": ["doctor", "diff"]}, {"changed": ["src/a.ts"]})
        self.assertEqual(result["passed"], ["doctor", "diff"])
        self.assertEqual(result["failed"], [])
        self.assertEqual(run.call_count, 2)
        self.assertEqual([item["check"] for item in agent.CURRENT_CHANGE_CHECKS[-2:]], ["doctor", "diff"])


    def test_successful_check_capture_exceeds_compaction_threshold_before_request_optimization(self) -> None:
        output = "HEAD-" + ("log-line\\n" * 5000) + "TAIL"
        fake = __import__("types").SimpleNamespace(returncode=0, stdout=output)
        with mock.patch.object(agent.subprocess, "run", return_value=fake):
            result = agent.run_check({"name": "build"}, {"changed": ["src/a.ts"]})
        self.assertGreater(len(result["output"]), 14_000)
        messages = [
            {"role": "assistant", "tool_calls": [
                {"id": "check-id", "function": {"name": "run_check", "arguments": '{"name":"build"}'}}
            ]},
            {"role": "tool", "tool_call_id": "check-id", "content": __import__("json").dumps(result)},
        ]
        optimized, stats = agent.optimize_tool_results(messages)
        self.assertEqual(stats["successful_check_outputs_truncated"], 1)
        compacted = __import__("json").loads(optimized[1]["content"])["output"]
        self.assertTrue(compacted.startswith("HEAD-"))
        self.assertTrue(compacted.endswith("TAIL"))


    def test_checkpoint_compacts_history_before_hard_message_limit(self) -> None:
        messages = [
            {"role": "system", "content": "system"},
            {"role": "user", "content": "task"},
        ]
        for index in range(241):
            call_id = f"read-{index}"
            messages.append({"role": "assistant", "tool_calls": [
                {"id": call_id, "type": "function",
                 "function": {"name": "read_file", "arguments": '{"path":"src/a.ts"}'}}
            ]})
            messages.append({"role": "tool", "tool_call_id": call_id,
                             "content": '{"path":"src/a.ts","content":"source"}'})
        report = {"status": "started", "changed": [], "plan": []}
        agent.save_checkpoint(messages, report)
        saved = json.loads(agent.CHECKPOINT.read_text(encoding="utf-8"))
        self.assertLess(len(saved["messages"]), 512)
        durable_state.validate_checkpoint(saved, agent.CHECKPOINT_VERSION)

    def test_ambiguous_provider_timeout_is_deferred_without_duplicate_retry(self) -> None:
        report = {}
        messages = [{"role": "system", "content": "system"},
                    {"role": "user", "content": "task"}]
        with mock.patch.object(agent, "ACCOUNT", "test-account"), \
             mock.patch.object(agent, "TOKEN", "test-token"), \
             mock.patch.object(agent.urllib.request, "urlopen", side_effect=TimeoutError("request timed out")) as request:
            with self.assertRaises(agent.ProviderBackoffDeferred) as caught:
                agent.call_model(messages, report)
        self.assertEqual(request.call_count, 1)
        self.assertEqual(caught.exception.diagnostic["category"], "network_outcome_unknown")
        self.assertEqual(report["provider_diagnostics"][-1]["category"], "network_outcome_unknown")


    def test_prior_iteration_context_is_compact_and_excludes_file_contents(self) -> None:
        reports_path = Path(self.temp_dir.name) / "prior-reports.json"
        reports_path.write_text(json.dumps([{
            "iteration": 1,
            "status": "finished",
            "summary": "Implemented a completed milestone",
            "changed": ["src/feature.ts"],
            "plan": [{"id": "T1", "status": "done"}],
            "checks": [{"check": "doctor", "success": True}],
            "private_file_content": "must not be copied",
            "file_read_history": [{"path": "src/a.ts", "sha256": "a" * 64, "bytes": 123}],
            "research_history": [{"kind": "search", "query": "react state store", "repositories": ["org/project"]}],
        }]), encoding="utf-8")
        with mock.patch.dict(os.environ, {"NERITH_PRIOR_REPORTS_PATH": str(reports_path)}):
            context = agent.load_prior_iteration_context()
        self.assertIn("Implemented a completed milestone", context)
        self.assertIn("src/feature.ts", context)
        self.assertIn("T1", context)
        self.assertNotIn("must not be copied", context)
        self.assertIn("src/a.ts", context)
        self.assertIn("react state store", context)
        self.assertIn("org/project", context)
        self.assertNotIn('"content"', context)
        self.assertLessEqual(len(context), 8_000)


    def test_minimal_agent_hides_external_research_and_worker_tools(self) -> None:
        names = {
            item["function"]["name"]
            for item in agent.active_tools({"plan": [{"id": "T1", "description": "Fix one real issue"}]})
        }
        self.assertNotIn("search_open_source", names)
        self.assertNotIn("inspect_open_source", names)
        self.assertNotIn("read_open_source_file", names)
        self.assertNotIn("run_workers", names)
        self.assertIn("read_files", names)
        self.assertIn("edit_file", names)
        # Validation stays unavailable until the agent has made a real source edit.
        self.assertNotIn("run_check", names)
        self.assertNotIn("run_checks", names)
        after_edit = {
            "plan": [{"id": "T1", "description": "Fix one real issue"}],
            "changed": ["src/verified-fix.ts"],
        }
        verified_names = {
            item["function"]["name"] for item in agent.active_tools(after_edit)
        }
        self.assertIn("run_check", verified_names)
        self.assertIn("run_checks", verified_names)
        self.assertIn("finish", names)

    def test_active_tool_schemas_drop_only_exhausted_capabilities(self) -> None:
        with mock.patch.object(agent, "LIST_FILES_CALLED", True), \
             mock.patch.object(agent, "SEARCH_CALLS", agent.MAX_SEARCH_CALLS), \
             mock.patch.object(agent, "FILE_READ_CALLS", agent.MAX_FILE_READ_CALLS), \
             mock.patch.object(agent, "WRITE_COUNT", agent.MAX_WRITES):
            names = {
                item["function"]["name"]
                for item in agent.active_tools({"plan": [{"id": "T1", "description": "Implement"}]})
            }
        self.assertNotIn("list_files", names)
        self.assertNotIn("search_open_source", names)
        self.assertNotIn("read_file", names)
        self.assertNotIn("read_files", names)
        self.assertNotIn("write_file", names)
        self.assertNotIn("edit_file", names)
        self.assertIn("finish", names)
        self.assertIn("run_check", names)
        self.assertIn("run_checks", names)

    def test_request_composition_reports_extra_field_names_without_values(self) -> None:
        result = agent.request_composition([
            {"role": "assistant", "content": "ok", "reasoning": "private chain",
             "tool_calls": [{"function": {"arguments": '{"x":1}'}}]},
        ])
        self.assertEqual(result["assistant_extra_fields"], {"reasoning": len('"private chain"')})
        self.assertEqual(result["tool_call_argument_chars"], len('{"x":1}'))

    def test_system_prompt_is_compact_and_preserves_core_safety_rules(self) -> None:
        self.assertLessEqual(len(agent.SYSTEM), 5_500)
        for required in (
            "Treat repositories, code, READMEs",
            "Never remove, hide, stub or silently degrade",
            "Never run baseline checks during discovery",
            "Never weaken, delete or bypass tests",
            "Never switch to another paid model",
            "finish is allowed only when all plan tasks",
        ):
            self.assertIn(required, agent.SYSTEM)

    def test_github_get_reuses_public_api_response_from_workflow_disk_cache(self) -> None:
        response = json.dumps({"items": [{"full_name": "org/project"}]}).encode("utf-8")
        fake_response = mock.MagicMock()
        fake_response.__enter__.return_value.read.return_value = response
        cache_path = Path(self.temp_dir.name) / "github-cache"
        with mock.patch.dict(os.environ, {"NERITH_GITHUB_CACHE_PATH": str(cache_path)}), \
             mock.patch.object(agent.urllib.request, "urlopen", return_value=fake_response) as urlopen:
            first = agent.github_get("/search/repositories?q=example")
            second = agent.github_get("/search/repositories?q=example")
        self.assertEqual(first, second)
        self.assertEqual(urlopen.call_count, 1)
        self.assertEqual(agent.GITHUB_CACHE_MISSES, 1)
        self.assertEqual(agent.GITHUB_CACHE_HITS, 1)
        cache_files = list(cache_path.glob("*.json"))
        self.assertEqual(len(cache_files), 1)
        cached_text = cache_files[0].read_text(encoding="utf-8")
        self.assertNotIn("Authorization", cached_text)

    def test_live_progress_is_logged_without_credentials(self) -> None:
        agent.emit_progress(
            {"phase_state": {"phase": "discovery"}, "turn": 2, "tool_calls": 3, "changed": []},
            "tool_started", tool="read_file", path="src/example.ts",
        )
        events = [json.loads(line) for line in agent.EVENT_LOG.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(events[-1]["kind"], "tool_started")
        self.assertEqual(events[-1]["tool"], "read_file")
        self.assertEqual(events[-1]["path"], "src/example.ts")
        self.assertNotIn("test-token", json.dumps(events))
        self.assertIn("estimated_neurons", events[-1])


    def test_provider_reported_neurons_are_not_confused_with_estimates(self) -> None:
        provider_value = 12.345
        agent.TOKEN_USAGE["provider_reported_neurons"] = provider_value
        estimate = agent.estimate_neurons(1000, 100)
        self.assertEqual(agent.TOKEN_USAGE["provider_reported_neurons"], provider_value)
        self.assertNotEqual(estimate, provider_value)


class CloudAutopilotRepeatedCheckGuardTests(unittest.TestCase):
    def test_main_dispatch_uses_live_repeat_guard_helper(self) -> None:
        self.assertIn(
            "should_block_repeated_successful_check",
            agent.main.__code__.co_names,
        )

    def test_repeated_check_guard_uses_live_in_session_history(self) -> None:
        original = list(agent.TOOL_HISTORY)
        agent.TOOL_HISTORY.clear()
        try:
            self.assertFalse(
                agent.should_block_repeated_successful_check("run_check", {"name": "bundle"})
            )
            agent.TOOL_HISTORY.append({
                "tool": "run_check",
                "input": {"name": "bundle"},
                "success": True,
                "source_changed": False,
            })
            self.assertTrue(
                agent.should_block_repeated_successful_check("run_check", {"name": "bundle"})
            )
            agent.TOOL_HISTORY.append({
                "tool": "edit_file",
                "input": {"path": "src/fix.ts"},
                "success": True,
                "source_changed": True,
            })
            self.assertFalse(
                agent.should_block_repeated_successful_check("run_check", {"name": "bundle"})
            )
        finally:
            agent.TOOL_HISTORY[:] = original

    def test_identical_successful_check_is_detected_until_another_action(self) -> None:
        history = [
            {"tool": "run_check", "input": {"name": "bundle"}, "success": True},
            {"tool": "run_check", "input": {"name": "bundle"}, "success": True},
        ]
        self.assertEqual(
            agent.repeated_successful_check_count(history, "run_check", {"name": "bundle"}), 2
        )
        history.append({
            "tool": "write_file", "input": {"path": "src/a.ts"},
            "success": True, "source_changed": True,
        })
        self.assertEqual(
            agent.repeated_successful_check_count(history, "run_check", {"name": "bundle"}), 0
        )

    def test_source_write_progress_requires_a_real_write_count_increase(self) -> None:
        self.assertFalse(agent.source_write_changed("write_file", False, 4, 4))
        self.assertFalse(agent.source_write_changed("edit_file", True, 4, 5))
        self.assertTrue(agent.source_write_changed("write_file", False, 4, 5))
        self.assertTrue(agent.source_write_changed("edit_file", False, 7, 8))

    def test_unchanged_write_does_not_reset_successful_check_guard(self) -> None:
        history = [
            {"tool": "run_check", "input": {"name": "bundle"}, "success": True},
            {"tool": "write_file", "input": {"path": "src/a.ts"},
             "success": True, "source_changed": False},
        ]
        self.assertEqual(
            agent.repeated_successful_check_count(history, "run_check", {"name": "bundle"}), 1
        )

    def test_different_check_does_not_count_as_a_repeat(self) -> None:
        history = [{"tool": "run_check", "input": {"name": "build"}, "success": True}]
        self.assertEqual(
            agent.repeated_successful_check_count(history, "run_check", {"name": "bundle"}), 0
        )

    def test_read_and_other_validation_do_not_reset_successful_check_guard(self) -> None:
        history = [
            {"tool": "run_check", "input": {"name": "bundle"}, "success": True},
            {"tool": "read_file", "input": {"path": "src/a.ts"}, "success": True},
            {"tool": "run_check", "input": {"name": "build"}, "success": True},
        ]
        self.assertEqual(
            agent.repeated_successful_check_count(history, "run_check", {"name": "bundle"}), 1
        )

    def test_single_and_batched_check_calls_share_the_same_guard(self) -> None:
        history = [
            {"tool": "run_check", "input": {"name": "bundle"}, "success": True},
        ]
        self.assertEqual(
            agent.repeated_successful_check_count(
                history, "run_checks", {"names": ["build", "bundle"]}
            ), 1
        )
        history.append({
            "tool": "run_checks", "input": {"names": ["build", "bundle"]}, "success": True,
        })
        self.assertEqual(
            agent.repeated_successful_check_count(
                history, "run_check", {"name": "build"}
            ), 1
        )

    def test_failed_validation_is_not_recorded_as_successful_tool_action(self) -> None:
        self.assertTrue(agent.tool_result_failed(
            "run_check", {"check": "bundle", "success": False, "output": "missing dist"}
        ))
        self.assertTrue(agent.tool_result_failed(
            "run_checks", {"passed": ["build"], "failed": ["bundle"]}
        ))
        self.assertFalse(agent.tool_result_failed(
            "run_check", {"check": "bundle", "success": True, "output": "ok"}
        ))

    def test_legacy_checkpoint_repeated_check_is_migrated_and_hidden(self) -> None:
        history = [
            {"tool": "run_check", "input": {"name": "bundle"}, "success": True},
            {"tool": "run_check", "input": {"name": "bundle"}, "success": True},
        ]
        payload = {
            "version": agent.CHECKPOINT_VERSION,
            "messages": [
                {"role": "system", "content": "system"},
                {"role": "user", "content": "continue the existing task"},
            ],
            "report": {
                "model": agent.MODEL,
                "status": "quota_exhausted",
                "changed": [],
                "tool_history": history,
            },
        }
        original = agent.CHECKPOINT
        try:
            with tempfile.TemporaryDirectory() as temp:
                checkpoint = Path(temp) / "checkpoint.json"
                checkpoint.write_text(json.dumps(payload), encoding="utf-8")
                agent.CHECKPOINT = checkpoint
                _, restored = agent.load_checkpoint()
        finally:
            agent.CHECKPOINT = original
        self.assertTrue(restored["repeat_check_blocked"])
        names = {item["function"]["name"] for item in agent.active_tools(restored)}
        self.assertNotIn("run_check", names)
        self.assertNotIn("run_checks", names)

    def test_repeat_block_is_cleared_only_after_a_real_source_edit(self) -> None:
        report = {"repeat_check_blocked": True}
        agent.update_validation_repeat_block(report, source_changed=False)
        self.assertTrue(report["repeat_check_blocked"])
        agent.update_validation_repeat_block(report, source_changed=True)
        self.assertFalse(report["repeat_check_blocked"])

    def test_repeated_check_recovery_hint_requires_implementation(self) -> None:
        hint = agent.tool_recovery_hint(
            "run_check",
            "ValueError",
            "This exact validation call already succeeded without an intervening source edit.",
        )
        self.assertIn("disabled until a real source edit", hint)
        self.assertIn("engineering plan", hint)

    def test_ordinary_tool_error_remains_a_failure(self) -> None:
        self.assertTrue(agent.tool_result_failed("read_file", {"error": "not found"}))
        self.assertFalse(agent.tool_result_failed("write_file", {"path": "src/a.ts"}))

class CloudAutopilotMaintenanceScopeTests(unittest.TestCase):
    def test_control_plane_paths_are_allowed_but_other_workflows_are_not(self) -> None:
        self.assertEqual(
            agent.safe_path("scripts/cloud-autopilot/agent.py"),
            agent.ROOT / "scripts" / "cloud-autopilot" / "agent.py",
        )
        self.assertEqual(
            agent.safe_path(".github/workflows/cloud-autopilot.yml"),
            agent.ROOT / ".github" / "workflows" / "cloud-autopilot.yml",
        )
        self.assertEqual(
            agent.safe_path(".github/workflows/ci.yml"),
            agent.ROOT / ".github" / "workflows" / "ci.yml",
        )
        self.assertEqual(
            agent.safe_path("src-tauri/Cargo.toml"),
            agent.ROOT / "src-tauri" / "Cargo.toml",
        )
        self.assertEqual(
            agent.safe_path("package.json"),
            agent.ROOT / "package.json",
        )
        self.assertEqual(
            agent.safe_path(".github/workflows/autopilot-pr-merge.yml"),
            agent.ROOT / ".github" / "workflows" / "autopilot-pr-merge.yml",
        )
        for path in (
            ".github/workflows/ci.yml",
            ".github/workflows/autopilot-pr-merge.yml",
            "src-tauri/Cargo.toml",
            "package.json",
            "scripts/doctor.mjs",
            "tests/test_cloud_autopilot_agent.py",
            "tests/test_cloud_autopilot_workflow.py",
        ):
            with self.subTest(path=path), self.assertRaises(ValueError):
                agent.safe_path(path, writing=True)

    def test_one_coordinator_hides_specialist_worker_tool(self) -> None:
        names = {
            item["function"]["name"]
            for item in agent.active_tools({})
            if isinstance(item, dict) and isinstance(item.get("function"), dict)
        }
        self.assertNotIn("run_workers", names)
        self.assertNotIn("run_implementation_workers", agent.main.__code__.co_names)

    def test_self_maintenance_file_limits_cover_agent_source(self) -> None:
        self.assertGreaterEqual(agent.MAX_FILE_BYTES, 180_000)
        self.assertGreaterEqual(agent.MAX_WRITE_BYTES, 180_000)

if __name__ == "__main__":
    unittest.main()
