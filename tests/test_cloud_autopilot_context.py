from __future__ import annotations

import copy
import hashlib
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"))
from context_optimizer import optimize_tool_results
import agent as cloud_agent


class ContextOptimizerTests(unittest.TestCase):
    def test_exact_duplicate_tool_result_keeps_latest_full_copy(self) -> None:
        payload = "compiler output: " + ("same diagnostic line\n" * 80)
        messages = [
            {"role": "assistant", "tool_calls": [{"id": "call-1", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "call-1", "content": payload},
            {"role": "assistant", "tool_calls": [{"id": "call-2", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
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

    def test_duplicate_threshold_is_measured_in_utf8_bytes(self) -> None:
        payload = "é" * 250  # 500 UTF-8 bytes
        messages = [
            {"role": "assistant", "tool_calls": [{"id": "a", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "a", "content": payload},
            {"role": "assistant", "tool_calls": [{"id": "b", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "b", "content": payload},
        ]
        default_result, default_stats = optimize_tool_results(messages)
        lower_threshold_result, lower_threshold_stats = optimize_tool_results(messages, min_bytes=400)
        self.assertEqual(default_result, messages)
        self.assertEqual(default_stats["duplicate_tool_results"], 0)
        self.assertEqual(lower_threshold_stats["duplicate_tool_results"], 1)
        self.assertNotEqual(lower_threshold_result[1]["content"], payload)

    def test_near_duplicates_are_never_collapsed(self) -> None:
        first = "A" * 700
        second = "A" * 699 + "B"
        messages = [
            {"role": "assistant", "tool_calls": [{"id": "a", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "a", "content": first},
            {"role": "assistant", "tool_calls": [{"id": "b", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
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
            {"role": "assistant", "tool_calls": [{"id": "a", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "a", "content": payload},
            {"role": "assistant", "tool_calls": [{"id": "b", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "b", "content": payload},
        ]
        original = copy.deepcopy(messages)
        optimized, _ = optimize_tool_results(messages)
        self.assertEqual(messages, original)
        self.assertNotEqual(optimized[0]["content"], payload)
        self.assertEqual(optimized[1]["content"], payload)

    def test_large_short_history_compacts_at_target_threshold(self) -> None:
        messages = [
            {"role": "system", "content": "system"},
            {"role": "user", "content": "original task"},
        ]
        for index in range(4):
            messages.append({
                "role": "assistant",
                "tool_calls": [{"id": f"call-{index}", "type": "function",
                                "function": {"name": "read_file", "arguments": "{}"}}],
            })
            messages.append({
                "role": "tool", "tool_call_id": f"call-{index}",
                "content": f"tool output {index}: " + ("detail " * 3000),
            })
        original = copy.deepcopy(messages)
        report = {"changed": [], "plan": [], "phase_state": {"phase": "implementation", "sequence": 1}}
        compacted = cloud_agent.compact_messages(messages, report)

        self.assertEqual(compacted[0], messages[0])
        self.assertEqual(compacted[1], messages[1])
        self.assertLess(len(compacted), len(messages))
        self.assertEqual(messages, original)
        self.assertNotIn("tool output 0:", json.dumps(compacted, ensure_ascii=False))
        self.assertIn("tool output 3:", json.dumps(compacted, ensure_ascii=False))
        self.assertEqual(sum(1 for item in compacted if item.get("role") == "tool"), 3)

    def test_non_saving_unicode_replacement_is_reverted(self) -> None:
        payload = "🧪" * 130  # 520 UTF-8 bytes, but fewer serialized characters than the marker
        messages = [
            {"role": "assistant", "tool_calls": [{"id": "a", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "a", "content": payload},
            {"role": "assistant", "tool_calls": [{"id": "b", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "b", "content": payload},
        ]
        optimized, stats = optimize_tool_results(messages)
        self.assertEqual(optimized, messages)
        self.assertEqual(stats["duplicate_tool_results"], 0)
        self.assertEqual(stats["chars_saved"], 0)

    def test_non_list_input_is_passed_through_safely(self) -> None:
        value = {"unexpected": "shape"}
        optimized, stats = optimize_tool_results(value)  # type: ignore[arg-type]
        self.assertIs(optimized, value)
        self.assertEqual(stats["duplicate_tool_results"], 0)

    def test_metrics_are_consistent(self) -> None:
        payload = "x" * 900
        messages = [
            {"role": "assistant", "tool_calls": [{"id": "a", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "a", "content": payload},
            {"role": "assistant", "tool_calls": [{"id": "b", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]},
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
