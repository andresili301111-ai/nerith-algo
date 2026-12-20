import json
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts" / "cloud-autopilot"))
from context_optimizer import optimize_tool_results


def assistant_call(call_id, tool_name):
    return {"role": "assistant", "content": None, "tool_calls": [
        {"id": call_id, "type": "function", "function": {"name": tool_name, "arguments": "{}"}}
    ]}


def tool_result(call_id, content):
    return {"role": "tool", "tool_call_id": call_id, "content": content}


class ContextOptimizerTests(unittest.TestCase):
    def test_collapses_json_with_reordered_keys_for_same_tool(self):
        first = '{"alpha": "one", "beta": [1, 2, 3], "padding": "' + ('x' * 700) + '"}'
        second = '{"padding":"' + ('x' * 700) + '","beta":[1,2,3],"alpha":"one"}'
        messages = [
            assistant_call("a", "read_file"), tool_result("a", first),
            assistant_call("b", "read_file"), tool_result("b", second),
        ]
        optimized, stats = optimize_tool_results(messages, min_bytes=100)
        self.assertIn("duplicate result from the same tool", optimized[1]["content"])
        self.assertEqual(optimized[3]["content"], second)
        self.assertEqual(stats["normalized_json_duplicates"], 1)
        self.assertGreater(stats["chars_saved"], 0)
        self.assertEqual(messages[1]["content"], first)

    def test_keeps_non_json_and_different_json_untouched(self):
        contents = [
            "plain output " + ("a" * 600), "plain output " + ("b" * 600),
            '{"value":1,"padding":"' + ('x' * 600) + '"}',
            '{"value":2,"padding":"' + ('x' * 600) + '"}',
        ]
        messages = []
        for i, content in enumerate(contents):
            messages.extend([assistant_call(str(i), "read_file"), tool_result(str(i), content)])
        optimized, stats = optimize_tool_results(messages, min_bytes=100)
        self.assertEqual(optimized, messages)
        self.assertEqual(stats["duplicate_tool_results"], 0)
        self.assertEqual(stats["chars_saved"], 0)

    def test_exact_duplicates_still_collapse(self):
        body = '{"large":"' + ('z' * 700) + '"}'
        messages = [
            assistant_call("a", "read_file"), tool_result("a", body),
            assistant_call("b", "read_file"), tool_result("b", body),
        ]
        optimized, stats = optimize_tool_results(messages, min_bytes=100)
        self.assertIn("duplicate result from the same tool", optimized[1]["content"])
        self.assertEqual(optimized[3]["content"], body)
        self.assertEqual(stats["duplicate_tool_results"], 1)

    def test_equal_payload_from_different_tools_is_not_collapsed(self):
        body = '{"large":"' + ('z' * 700) + '"}'
        messages = [
            assistant_call("a", "read_file"), tool_result("a", body),
            assistant_call("b", "read_files"), tool_result("b", body),
        ]
        optimized, stats = optimize_tool_results(messages, min_bytes=100)
        self.assertEqual(optimized, messages)
        self.assertEqual(stats["duplicate_tool_results"], 0)

    def test_tool_result_without_matching_call_is_not_compacted(self):
        body = '{"large":"' + ('z' * 700) + '"}'
        messages = [
            tool_result("missing-a", body), tool_result("missing-b", body),
        ]
        optimized, stats = optimize_tool_results(messages, min_bytes=100)
        self.assertEqual(optimized, messages)
        self.assertEqual(stats["duplicate_tool_results"], 0)


if __name__ == "__main__":
    unittest.main()
