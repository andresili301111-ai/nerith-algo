"""Integration tests for Cloudflare account quota failover."""
import pathlib
import sys
import unittest
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"))
import agent


class ProviderAccountFailoverTests(unittest.TestCase):
    def setUp(self):
        self.original_accounts = agent.PROVIDER_ACCOUNTS
        self.original_account = agent.ACCOUNT
        self.original_token = agent.TOKEN
        self.original_usage = dict(agent.TOKEN_USAGE)
        agent.PROVIDER_ACCOUNTS = [
            agent.ProviderAccount("account-1", "token-1"),
            agent.ProviderAccount("account-2", "token-2"),
            agent.ProviderAccount("account-3", "token-3"),
        ]
        agent.ACCOUNT, agent.TOKEN = "account-1", "token-1"
        agent.TOKEN_USAGE.clear()
        agent.TOKEN_USAGE.update({
            "provider_quota_exhausted": False,
            "provider_quota_exhausted_accounts": [],
            "active_provider_account_id": None,
        })

    def tearDown(self):
        agent.PROVIDER_ACCOUNTS = self.original_accounts
        agent.ACCOUNT, agent.TOKEN = self.original_account, self.original_token
        agent.TOKEN_USAGE.clear()
        agent.TOKEN_USAGE.update(self.original_usage)

    def test_confirmed_quota_exhaustion_fails_over_and_preserves_task(self):
        calls = []
        def inference(messages, report):
            calls.append(agent.ACCOUNT)
            if agent.ACCOUNT == "account-1":
                agent.mark_provider_account_quota_exhausted(agent.ACCOUNT)
                raise agent.QuotaExhausted("daily quota")
            return {"role": "assistant", "content": "continued"}

        with mock.patch.object(agent, "load_usage_ledger"), \
             mock.patch.object(agent, "save_usage_ledger"), \
             mock.patch.object(agent, "_call_model_single", side_effect=inference):
            report = {}
            result = agent.call_model([{"role": "user", "content": "same task"}], report)

        self.assertEqual(calls, ["account-1", "account-2"])
        self.assertEqual(result["content"], "continued")
        self.assertEqual(report["provider_account"]["selected_account"], "account-2")
        self.assertEqual(agent.TOKEN_USAGE["provider_quota_exhausted_accounts"], ["account-1"])

    def test_already_exhausted_accounts_are_skipped(self):
        agent.TOKEN_USAGE["provider_quota_exhausted_accounts"] = ["account-1", "account-2"]
        calls = []
        def inference(messages, report):
            calls.append(agent.ACCOUNT)
            return {"role": "assistant", "content": "ok"}

        with mock.patch.object(agent, "load_usage_ledger"), \
             mock.patch.object(agent, "save_usage_ledger"), \
             mock.patch.object(agent, "_call_model_single", side_effect=inference):
            agent.call_model([], {})

        self.assertEqual(calls, ["account-3"])

    def test_quota_state_survives_usage_ledger_reload(self):
        import tempfile
        from pathlib import Path

        original_ledger = agent.USAGE_LEDGER
        try:
            with tempfile.TemporaryDirectory() as temp:
                agent.USAGE_LEDGER = Path(temp) / "usage.json"
                agent.TOKEN_USAGE["provider_quota_exhausted_accounts"] = ["account-1"]
                agent.TOKEN_USAGE["active_provider_account_id"] = "account-2"
                agent.save_usage_ledger()
                agent.TOKEN_USAGE.clear()
                agent.load_usage_ledger()
                self.assertEqual(agent.TOKEN_USAGE["provider_quota_exhausted_accounts"], ["account-1"])
                self.assertEqual(agent.TOKEN_USAGE["active_provider_account_id"], "account-2")
        finally:
            agent.USAGE_LEDGER = original_ledger

    def test_all_accounts_exhausted_returns_bounded_quota_error(self):
        def inference(messages, report):
            agent.mark_provider_account_quota_exhausted(agent.ACCOUNT)
            raise agent.QuotaExhausted("daily quota")

        with mock.patch.object(agent, "load_usage_ledger"), \
             mock.patch.object(agent, "save_usage_ledger"), \
             mock.patch.object(agent, "_call_model_single", side_effect=inference):
            with self.assertRaisesRegex(agent.QuotaExhausted, "All 3 configured"):
                agent.call_model([], {})

        self.assertTrue(agent.TOKEN_USAGE["provider_quota_exhausted"])
        self.assertEqual(
            set(agent.TOKEN_USAGE["provider_quota_exhausted_accounts"]),
            {"account-1", "account-2", "account-3"},
        )


if __name__ == "__main__":
    unittest.main()
