"""Tests for token-only, no-inference Cloudflare preflight."""
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"))
from provider_preflight import (
    AccountCredential, collect_accounts, model_candidates, select_model,
    verify_account, write_github_environment,
)

MODEL = "@cf/zai-org/glm-4.7-flash"
ACCOUNT_ID = "a" * 32
TOKEN = "never-print-this-token"


class ProviderPreflightTests(unittest.TestCase):
    def test_collects_complete_pairs_and_ignores_empty_optional_slots(self):
        accounts = collect_accounts({
            "CF_ACCOUNT_1_ID": ACCOUNT_ID, "CF_ACCOUNT_1_TOKEN": TOKEN,
            "CF_ACCOUNT_3_ID": "b" * 32, "CF_ACCOUNT_3_TOKEN": "second-token",
        })
        self.assertEqual([item.slot for item in accounts], [1, 3])

    def test_rejects_partial_pair_and_invalid_account_id(self):
        with self.assertRaisesRegex(ValueError, "incomplete"):
            collect_accounts({"CF_ACCOUNT_1_ID": ACCOUNT_ID})
        with self.assertRaisesRegex(ValueError, "invalid account ID"):
            collect_accounts({"CF_ACCOUNT_1_ID": "not-an-account", "CF_ACCOUNT_1_TOKEN": TOKEN})

    def test_requires_at_least_one_account_and_rejects_duplicate_ids(self):
        with self.assertRaisesRegex(ValueError, "No complete"):
            collect_accounts({})
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            collect_accounts({
                "CF_ACCOUNT_1_ID": ACCOUNT_ID, "CF_ACCOUNT_1_TOKEN": TOKEN,
                "CF_ACCOUNT_2_ID": ACCOUNT_ID, "CF_ACCOUNT_2_TOKEN": "other-token",
            })

    def test_collect_accounts_normalizes_hex_account_ids(self):
        accounts = collect_accounts({
            "CF_ACCOUNT_1_ID": "ABCDEF0123456789ABCDEF0123456789",
            "CF_ACCOUNT_1_TOKEN": TOKEN,
        })
        self.assertEqual(accounts[0].account_id, "abcdef0123456789abcdef0123456789")

    def test_active_token_passes_without_any_model_catalog_request(self):
        calls = []
        def request(path, token):
            calls.append(path)
            self.assertEqual(token, TOKEN)
            return 200, {"success": True, "result": {"status": "active"}}

        ok, reason = verify_account(
            AccountCredential(1, ACCOUNT_ID, TOKEN), model_id=MODEL, request=request
        )
        self.assertTrue(ok)
        self.assertEqual(reason, "active_token_inference_will_verify_model_access")
        self.assertEqual(calls, [f"/accounts/{ACCOUNT_ID}/tokens/verify"])

    def test_falls_back_to_user_token_verification(self):
        calls = []
        def request(path, token):
            calls.append(path)
            if path.startswith("/accounts/"):
                return 403, {}
            return 200, {"success": True, "result": {"status": "active"}}

        ok, reason = verify_account(
            AccountCredential(2, ACCOUNT_ID, TOKEN), model_id=MODEL, request=request
        )
        self.assertTrue(ok)
        self.assertEqual(reason, "active_token_inference_will_verify_model_access")
        self.assertEqual(calls, [
            f"/accounts/{ACCOUNT_ID}/tokens/verify", "/user/tokens/verify",
        ])

    def test_rejects_inactive_token(self):
        calls = []
        def request(path, token):
            calls.append(path)
            return 200, {"success": True, "result": {"status": "inactive"}}

        ok, reason = verify_account(
            AccountCredential(1, ACCOUNT_ID, TOKEN), model_id=MODEL, request=request
        )
        self.assertFalse(ok)
        self.assertEqual(reason, "token_not_active_or_not_verifiable")
        self.assertEqual(len(calls), 2)

    def test_rejects_invalid_model_id_locally_without_api_calls(self):
        def unexpected(*_args):
            raise AssertionError("No API request should be made for an invalid model ID")

        ok, reason = verify_account(
            AccountCredential(1, ACCOUNT_ID, TOKEN),
            model_id="https://example.invalid/model", request=unexpected,
        )
        self.assertFalse(ok)
        self.assertEqual(reason, "configured_model_id_is_invalid")

    def test_model_candidates_prioritize_configured_model_and_deduplicate_fallbacks(self):
        candidates = model_candidates({
            "NERITH_MODEL": MODEL,
            "NERITH_MODEL_FALLBACKS": "@cf/qwen/qwen3.8-27b,@cf/zai-org/glm-5.3," + MODEL,
        })
        self.assertEqual(candidates, [
            MODEL, "@cf/qwen/qwen3.8-27b", "@cf/zai-org/glm-5.3",
        ])

    def test_model_candidates_reject_invalid_ids(self):
        with self.assertRaisesRegex(ValueError, "model ID is invalid"):
            model_candidates({"NERITH_MODEL": "https://example.invalid/model"})

    def test_select_model_keeps_all_active_accounts_and_does_not_query_catalogs(self):
        accounts = [
            AccountCredential(1, "a" * 32, "token-a"),
            AccountCredential(2, "b" * 32, "token-b"),
        ]
        calls = []
        def request(path, token):
            calls.append((path, token))
            return 200, {"success": True, "result": {"status": "active"}}

        selected, valid_ids, failures = select_model(
            accounts, [MODEL, "@cf/qwen/qwen3.8-27b"], request=request
        )
        self.assertEqual(selected, MODEL)
        self.assertEqual(valid_ids, ["a" * 32, "b" * 32])
        self.assertEqual(failures, [])
        self.assertEqual(len(calls), 2)
        self.assertTrue(all(path.endswith("/tokens/verify") for path, _ in calls))

    def test_writes_selected_model_and_active_token_ids_to_github_environment(self):
        with tempfile.TemporaryDirectory() as directory:
            env_path = pathlib.Path(directory) / "github-env"
            output_path = pathlib.Path(directory) / "github-output"
            write_github_environment([ACCOUNT_ID], MODEL, {
                "GITHUB_ENV": str(env_path), "GITHUB_OUTPUT": str(output_path),
            })
            self.assertEqual(
                env_path.read_text(encoding="utf-8"),
                f"NERITH_PROVIDER_VALID_ACCOUNT_IDS={ACCOUNT_ID}\nNERITH_MODEL={MODEL}\n",
            )
            self.assertEqual(
                output_path.read_text(encoding="utf-8"),
                f"verified_account_count=1\nselected_model={MODEL}\n",
            )
            self.assertNotIn(TOKEN, env_path.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
