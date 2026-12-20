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

    def test_neuron_reservation_is_charged_before_outbound_attempt(self) -> None:
        original_budget = agent.DAILY_NEURON_BUDGET
        original_usage = dict(agent.TOKEN_USAGE)
        try:
            agent.DAILY_NEURON_BUDGET = 1000
            agent.TOKEN_USAGE["estimated_neurons"] = 0.0
            expected = agent.estimate_neurons(10_000, 1200)
            reserved = agent.reserve_neuron_usage(10_000, 1200)
            self.assertAlmostEqual(reserved, expected)
            self.assertAlmostEqual(agent.TOKEN_USAGE["estimated_neurons"], expected)
        finally:
            agent.DAILY_NEURON_BUDGET = original_budget
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update(original_usage)

    def test_unknown_network_outcome_reservation_can_be_settled_or_released(self) -> None:
        original_usage = dict(agent.TOKEN_USAGE)
        try:
            agent.TOKEN_USAGE["estimated_neurons"] = 0.0
            reserved = agent.reserve_neuron_usage(10_000, 1200)
            actual = agent.estimate_neurons(8_000, 100)
            agent.settle_neuron_usage(reserved, 8_000, 100)
            self.assertAlmostEqual(agent.TOKEN_USAGE["estimated_neurons"], actual)
            agent.TOKEN_USAGE["estimated_neurons"] = reserved
            agent.release_neuron_reservation(reserved)
            self.assertEqual(agent.TOKEN_USAGE["estimated_neurons"], 0.0)
        finally:
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update(original_usage)

    def test_neuron_reservation_cannot_cross_daily_budget(self) -> None:
        original_budget = agent.DAILY_NEURON_BUDGET
        original_usage = dict(agent.TOKEN_USAGE)
        try:
            agent.DAILY_NEURON_BUDGET = 10
            agent.TOKEN_USAGE["estimated_neurons"] = 9.0
            with self.assertRaises(agent.QuotaBudgetReached):
                agent.reserve_neuron_usage(100_000, 1200)
        finally:
            agent.DAILY_NEURON_BUDGET = original_budget
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update(original_usage)

    def test_daily_provider_quota_lock_persists_and_resets_on_utc_day_change(self) -> None:
        import json
        import tempfile
        original_path = agent.USAGE_LEDGER
        original_usage = dict(agent.TOKEN_USAGE)
        try:
            with tempfile.TemporaryDirectory() as temp:
                agent.USAGE_LEDGER = Path(temp) / "usage-ledger.json"
                agent.TOKEN_USAGE["provider_quota_exhausted"] = True
                agent.save_usage_ledger()
                agent.TOKEN_USAGE["provider_quota_exhausted"] = False
                agent.load_usage_ledger()
                self.assertTrue(agent.TOKEN_USAGE["provider_quota_exhausted"])
                ledger = json.loads(agent.USAGE_LEDGER.read_text(encoding="utf-8"))
                ledger["utc_date"] = "2000-01-01"
                agent.USAGE_LEDGER.write_text(json.dumps(ledger), encoding="utf-8")
                agent.load_usage_ledger()
                self.assertFalse(agent.TOKEN_USAGE["provider_quota_exhausted"])
        finally:
            agent.USAGE_LEDGER = original_path
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update(original_usage)

    def test_known_daily_quota_lock_stops_before_network_request(self) -> None:
        from unittest import mock
        original_usage = dict(agent.TOKEN_USAGE)
        original_accounts = agent.PROVIDER_ACCOUNTS
        original_account, original_token = agent.ACCOUNT, agent.TOKEN
        try:
            agent.PROVIDER_ACCOUNTS = [agent.ProviderAccount("test-account", "test-token")]
            agent.ACCOUNT, agent.TOKEN = "test-account", "test-token"
            agent.TOKEN_USAGE["provider_quota_exhausted"] = True
            with mock.patch.object(agent, "load_usage_ledger"), \
                 mock.patch.object(agent.urllib.request, "urlopen") as urlopen:
                with self.assertRaises(agent.QuotaExhausted):
                    agent.call_model([{"role": "system", "content": "s"},
                                      {"role": "user", "content": "task"}], {})
                urlopen.assert_not_called()
        finally:
            agent.PROVIDER_ACCOUNTS = original_accounts
            agent.ACCOUNT, agent.TOKEN = original_account, original_token
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update(original_usage)

    def test_budget_preflight_reserves_input_and_caps_output(self) -> None:
        original_budget = agent.DAILY_NEURON_BUDGET
        original_usage = dict(agent.TOKEN_USAGE)
        try:
            agent.DAILY_NEURON_BUDGET = 1000
            agent.TOKEN_USAGE["estimated_neurons"] = 970.0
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
