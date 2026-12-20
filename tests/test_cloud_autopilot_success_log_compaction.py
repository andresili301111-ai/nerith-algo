"""Regression tests for bounded successful check-log context compaction."""
import json
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts" / "cloud-autopilot"))
from context_optimizer import optimize_tool_results


def messages_for_check(success, output):
    return [
        {"role": "assistant", "content": None, "tool_calls": [
            {"id": "check-1", "type": "function",
             "function": {"name": "run_check", "arguments": "{}"}}
        ]},
        {"role": "tool", "tool_call_id": "check-1",
         "content": json.dumps({"check": "tests", "success": success,
                                "exit_code": 0 if success else 1, "output": output})},
    ]


class SuccessfulCheckLogCompactionTests(unittest.TestCase):
    def test_large_success_log_keeps_head_tail_and_metadata(self):
        output = "HEAD-" + ("middle-" * 3000) + "-TAIL"
        messages = messages_for_check(True, output)
        original = json.loads(messages[1]["content"])
        optimized, stats = optimize_tool_results(messages)
        compacted = json.loads(optimized[1]["content"])
        self.assertTrue(compacted["output"].startswith("HEAD-"))
        self.assertTrue(compacted["output"].endswith("-TAIL"))
        self.assertIn("omitted", compacted["output"])
        self.assertEqual(compacted["check"], "tests")
        self.assertEqual(compacted["success"], True)
        self.assertEqual(len(compacted["output"]), 14_000)
        self.assertEqual(stats["successful_check_outputs_truncated"], 1)
        self.assertGreater(stats["successful_check_chars_saved"], 0)
        self.assertEqual(json.loads(messages[1]["content"]), original)

    def test_failed_check_log_is_never_truncated(self):
        output = "FAILURE-DIAGNOSTIC-" + ("x" * 30_000)
        messages = messages_for_check(False, output)
        optimized, stats = optimize_tool_results(messages)
        self.assertEqual(json.loads(optimized[1]["content"])["output"], output)
        self.assertEqual(stats["successful_check_outputs_truncated"], 0)

    def test_small_success_log_is_unchanged(self):
        messages = messages_for_check(True, "short successful output")
        optimized, stats = optimize_tool_results(messages)
        self.assertEqual(optimized, messages)
        self.assertEqual(stats["successful_check_outputs_truncated"], 0)


if __name__ == "__main__":
    unittest.main()
