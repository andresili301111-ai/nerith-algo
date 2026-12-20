"""Fail-closed tests for the Cloud Autopilot daily Neuron usage ledger."""
import json
import pathlib
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"))
import agent


class UsageLedgerFailClosedTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.ledger = pathlib.Path(self.temp.name) / "usage-ledger.json"
        self.today = time.strftime("%Y-%m-%d", time.gmtime())
        self.original_usage = agent.TOKEN_USAGE.copy()
        self.addCleanup(setattr, agent, "TOKEN_USAGE", self.original_usage)

    def call_loader(self):
        with patch.object(agent, "USAGE_LEDGER", self.ledger), patch.object(agent, "save_usage_ledger"):
            agent.load_usage_ledger()

    def test_restores_valid_same_day_ledger(self):
        self.ledger.write_text(json.dumps({
            "utc_date": self.today, "model": agent.MODEL,
            "prompt_tokens": 123, "completion_tokens": 45,
            "estimated_prompt_tokens": 123, "estimated_neurons": 7.5,
            "requests": 2, "provider_reported_neurons": 18.625,
            "usage_source": "provider_token_usage",
            "provider_quota_exhausted": False, "request_accounting": [],
            "provider_quota_exhausted_accounts": ["account-1"],
            "active_provider_account_id": "account-2",
        }), encoding="utf-8")
        agent.TOKEN_USAGE = {}
        self.call_loader()
        self.assertEqual(agent.TOKEN_USAGE["estimated_neurons"], 7.5)
        self.assertEqual(agent.TOKEN_USAGE["provider_reported_neurons"], 18.625)
        self.assertEqual(agent.TOKEN_USAGE["provider_quota_exhausted_accounts"], ["account-1"])
        self.assertEqual(agent.TOKEN_USAGE["active_provider_account_id"], "account-2")

    def test_invalid_provider_neuron_total_fails_closed(self):
        self.ledger.write_text(json.dumps({
            "utc_date": self.today, "model": agent.MODEL,
            "prompt_tokens": 10, "completion_tokens": 5,
            "provider_reported_neurons": float("nan"),
        }), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "refusing to reset"):
            self.call_loader()

    def test_corrupt_json_stops_instead_of_resetting_accounting(self):
        self.ledger.write_text("{broken", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "refusing to reset"):
            self.call_loader()

    def test_invalid_same_day_counter_stops_instead_of_resetting(self):
        self.ledger.write_text(json.dumps({
            "utc_date": self.today, "model": agent.MODEL,
            "prompt_tokens": -1,
        }), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "refusing to reset"):
            self.call_loader()

    def test_missing_ledger_identity_stops_instead_of_treating_as_stale(self):
        self.ledger.write_text(json.dumps({"prompt_tokens": 100}), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "refusing to reset"):
            self.call_loader()

    def test_symlink_ledger_stops_instead_of_overwriting_target(self):
        target = pathlib.Path(self.temp.name) / "target.json"
        target.write_text("{}", encoding="utf-8")
        try:
            self.ledger.symlink_to(target)
        except (OSError, NotImplementedError):
            self.skipTest("Symlinks are unavailable on this runner")
        with self.assertRaisesRegex(ValueError, "symbolic link"):
            self.call_loader()
        self.assertEqual(target.read_text(encoding="utf-8"), "{}")

    def test_well_formed_previous_day_ledger_is_stale_and_resets(self):
        self.ledger.write_text(json.dumps({
            "utc_date": "2000-01-01", "model": agent.MODEL,
            "prompt_tokens": 1,
        }), encoding="utf-8")
        agent.TOKEN_USAGE = {"estimated_neurons": 99.0}
        self.call_loader()
        self.assertEqual(agent.TOKEN_USAGE["estimated_neurons"], 0.0)
        self.assertEqual(agent.TOKEN_USAGE["provider_reported_neurons"], 0.0)


if __name__ == "__main__":
    unittest.main()
