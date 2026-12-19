from __future__ import annotations

import copy
import hashlib
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"))
from context_optimizer import optimize_tool_results


class ContextOptimizerTests(unittest.TestCase):
    def test_exact_duplicate_tool_result_keeps_latest_full_copy(self) -> None:
        payload = "compiler output: " + ("same diagnostic line\n" * 80)
        messages = [
            {"role": "assistant", "tool_calls": [{"id": "call-1"}]},
            {"role": "tool", "tool_call_id": "call-1", "content": payload},
            {"role": "assistant", "tool_calls": [{"id": "call-2"}]},
            {"role": "tool", "tool_call_id": "call-2", "content": payload},
        ]

        optimized, stats = optimize_tool_results(messages)

        self.assertIn("exact duplicate", optimized[1]["content"])
        self.assertIn(hashlib.sha256(payload.encode()).hexdigest(), optimized[1]["content"])
        self.assertEqual(optimized[3]["content"], payload)
        self.assertEqual(optimized[1]["tool_call_id"], "call-1")
        self.assertEqual(optimized[3]["tool_call_id"], "call-2")
        self.assertEqual(stats["duplicate_tool_results"], 1)
        self.assertGreater(stats["chars_saved"], 0)
        self.assertEqual(len(optimized), len(messages))

    def test_near_duplicates_are_never_collapsed(self) -> None:
        first = "A" * 700
        second = "A" * 699 + "B"
        messages = [
            {"role": "tool", "tool_call_id": "a", "content": first},
            {"role": "tool", "tool_call_id": "b", "content": second},
        ]
        optimized, stats = optimize_tool_results(messages)
        self.assertEqual(optimized, messages)
        self.assertEqual(stats["duplicate_tool_results"], 0)

    def test_short_results_and_non_tool_messages_are_untouched(self) -> None:
        short = "same short output"
        long = "Z" * 700
        messages = [
            {"role": "user", "content": long},
            {"role": "tool", "tool_call_id": "a", "content": short},
            {"role": "tool", "tool_call_id": "b", "content": short},
            {"role": "assistant", "content": long},
        ]
        optimized, stats = optimize_tool_results(messages)
        self.assertEqual(optimized, messages)
        self.assertEqual(stats["duplicate_tool_results"], 0)

    def test_original_conversation_is_never_mutated(self) -> None:
        payload = "same" * 300
        messages = [
            {"role": "tool", "tool_call_id": "a", "content": payload},
            {"role": "tool", "tool_call_id": "b", "content": payload},
        ]
        original = copy.deepcopy(messages)
        optimized, _ = optimize_tool_results(messages)
        self.assertEqual(messages, original)
        self.assertNotEqual(optimized[0]["content"], payload)
        self.assertEqual(optimized[1]["content"], payload)

    def test_non_list_input_is_passed_through_safely(self) -> None:
        value = {"unexpected": "shape"}
        optimized, stats = optimize_tool_results(value)  # type: ignore[arg-type]
        self.assertIs(optimized, value)
        self.assertEqual(stats["duplicate_tool_results"], 0)

    def test_metrics_are_consistent(self) -> None:
        payload = "x" * 900
        messages = [
            {"role": "tool", "tool_call_id": "a", "content": payload},
            {"role": "tool", "tool_call_id": "b", "content": payload},
        ]
        optimized, stats = optimize_tool_results(messages)
        before = len(json.dumps(messages, ensure_ascii=False, separators=(",", ":")))
        after = len(json.dumps(optimized, ensure_ascii=False, separators=(",", ":")))
        self.assertEqual(stats["chars_before"], before)
        self.assertEqual(stats["chars_after"], after)
        self.assertEqual(stats["chars_saved"], before - after)


if __name__ == "__main__":
    unittest.main()
