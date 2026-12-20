from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path

AGENT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot" / "agent.py"
sys.path.insert(0, str(AGENT_PATH.parent))
SPEC = importlib.util.spec_from_file_location("nerith_quota_efficiency_agent", AGENT_PATH)
assert SPEC and SPEC.loader
agent = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(agent)


class CloudAutopilotQuotaEfficiencyTests(unittest.TestCase):
    def test_prompt_estimate_uses_utf8_bytes_not_unicode_character_count(self) -> None:
        payload = "тестовый запрос".encode("utf-8")
        self.assertEqual(agent.estimate_prompt_tokens(payload), (len(payload) + 2) // 3)
        self.assertGreater(agent.estimate_prompt_tokens(payload), len(payload.decode("utf-8")) // 4)

    def test_prompt_estimate_rejects_empty_or_non_bytes_payload(self) -> None:
        for payload in (b"", "", None):
            with self.subTest(payload=payload):
                with self.assertRaises(ValueError):
                    agent.estimate_prompt_tokens(payload)

    def test_completion_fallback_uses_conservative_utf8_estimate(self) -> None:
        message = {"role": "assistant", "content": "Исправление готово"}
        encoded_size = len(__import__("json").dumps(
            message, ensure_ascii=False, separators=(",", ":")
        ).encode("utf-8"))
        self.assertEqual(agent.estimate_completion_tokens(message), (encoded_size + 2) // 3)

    def test_budget_preflight_reserves_input_and_caps_output(self) -> None:
        original_budget = agent.DAILY_NEURON_BUDGET
        original_usage = dict(agent.TOKEN_USAGE)
        try:
            agent.DAILY_NEURON_BUDGET = 1000
            agent.TOKEN_USAGE["estimated_neurons"] = 900.0
            allowed = agent.completion_budget(1000)
            self.assertGreaterEqual(allowed, 64)
            self.assertLess(allowed, agent.MAX_COMPLETION_TOKENS)
            agent.TOKEN_USAGE["estimated_neurons"] = 999.0
            with self.assertRaises(agent.QuotaBudgetReached):
                agent.completion_budget(1000)
        finally:
            agent.DAILY_NEURON_BUDGET = original_budget
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update(original_usage)


if __name__ == "__main__":
    unittest.main()
