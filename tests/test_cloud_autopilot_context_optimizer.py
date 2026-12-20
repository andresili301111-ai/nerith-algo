import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts" / "cloud-autopilot"))

from context_optimizer import optimize_tool_results


class ContextOptimizerTests(unittest.TestCase):
    def test_collapses_json_with_reordered_keys_and_whitespace(self):
        first = '{"alpha": "one", "beta": [1, 2, 3], "padding": "' + ('x' * 700) + '"}'
        second = '{"padding":"' + ('x' * 700) + '","beta":[1,2,3],"alpha":"one"}'
        messages = [
            {"role": "tool", "tool_call_id": "a", "content": first},
            {"role": "assistant", "content": "continue"},
            {"role": "tool", "tool_call_id": "b", "content": second},
        ]

        optimized, stats = optimize_tool_results(messages, min_bytes=100)

        self.assertIn("exact duplicate tool result", optimized[0]["content"])
        self.assertEqual(optimized[2]["content"], second)
        self.assertEqual(stats["normalized_json_duplicates"], 1)
        self.assertGreater(stats["chars_saved"], 0)
        self.assertEqual(messages[0]["content"], first)

    def test_keeps_non_json_and_different_json_untouched(self):
        messages = [
            {"role": "tool", "content": "plain output " + ("a" * 600)},
            {"role": "tool", "content": "plain output " + ("b" * 600)},
            {"role": "tool", "content": '{"value":1,"padding":"' + ('x' * 600) + '"}'},
            {"role": "tool", "content": '{"value":2,"padding":"' + ('x' * 600) + '"}'},
        ]

        optimized, stats = optimize_tool_results(messages, min_bytes=100)

        self.assertEqual(optimized, messages)
        self.assertEqual(stats["duplicate_tool_results"], 0)
        self.assertEqual(stats["chars_saved"], 0)

    def test_exact_duplicates_still_collapse(self):
        body = '{"large":"' + ('z' * 700) + '"}'
        messages = [
            {"role": "tool", "content": body},
            {"role": "tool", "content": body},
        ]

        optimized, stats = optimize_tool_results(messages, min_bytes=100)

        self.assertIn("exact duplicate tool result", optimized[0]["content"])
        self.assertEqual(optimized[1]["content"], body)
        self.assertEqual(stats["duplicate_tool_results"], 1)


if __name__ == "__main__":
    unittest.main()
