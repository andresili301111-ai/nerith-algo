import importlib.util
import sys
import unittest
from pathlib import Path

AGENT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot" / "agent.py"
sys.path.insert(0, str(AGENT_PATH.parent))
SPEC = importlib.util.spec_from_file_location("nerith_diag_agent", AGENT_PATH)
agent = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(agent)


class RequestDiagnosticsTests(unittest.TestCase):
    def test_composition_counts_sizes_without_recording_contents(self):
        messages = [
            {"role": "system", "content": "system"},
            {"role": "assistant", "content": "hello", "reasoning_content": "private" * 20,
             "tool_calls": [{"id": "1", "function": {"name": "write_file", "arguments": "x" * 300}}]},
        ]
        result = agent.request_composition(messages)
        self.assertEqual(result["assistant_text_chars"], 5)
        self.assertEqual(result["tool_call_argument_chars"], 300)
        self.assertGreater(result["assistant_extra_field_chars"], 20)
        self.assertNotIn("private", str(result))

    def test_cached_tokens_requires_valid_provider_integer(self):
        self.assertEqual(agent.provider_cached_tokens({"prompt_tokens_details": {"cached_tokens": 120}}), 120)
        for usage in ({}, {"prompt_tokens_details": None},
                      {"prompt_tokens_details": {"cached_tokens": True}},
                      {"prompt_tokens_details": {"cached_tokens": -1}}, None):
            self.assertIsNone(agent.provider_cached_tokens(usage))


if __name__ == "__main__":
    unittest.main()
