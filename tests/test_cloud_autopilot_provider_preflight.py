"""Tests for no-inference Cloudflare account preflight."""
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"))
from provider_preflight import (AccountCredential, collect_accounts, model_candidates, select_model, verify_account, write_github_environment)

MODEL = "@cf/zai-org/glm-4.7-flash"
ACCOUNT_ID = "a" * 32
TOKEN = "never-print-this-token"


class ProviderPreflightTests(unittest.TestCase):
    def test_collects_complete_pairs_and_ignores_empty_optional_slots(self):
        accounts = collect_accounts({
            "CF_ACCOUNT_1_ID": ACCOUNT_ID,
            "CF_ACCOUNT_1_TOKEN": TOKEN,
            "CF_ACCOUNT_3_ID": "b" * 32,
            "CF_ACCOUNT_3_TOKEN": "second-token",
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

    def test_verifies_active_token_and_exact_model_without_inference(self):
        calls = []
        def request(path, token):
            calls.append((path, token))
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            return 200, {"success": True, "result": {"model_id": MODEL}}

        account = AccountCredential(1, ACCOUNT_ID, TOKEN)
        self.assertEqual(verify_account(account, model_id=MODEL, request=request), (True, "verified"))
        self.assertEqual(len(calls), 2)
        self.assertEqual(
            calls[1][0],
            f"/accounts/{ACCOUNT_ID}/ai/models/@cf/zai-org/glm-4.7-flash",
        )
        self.assertTrue(all(token == TOKEN for _path, token in calls))

    def test_falls_back_to_user_token_verification(self):
        calls = []
        def request(path, token):
            calls.append(path)
            if path.startswith("/accounts/") and path.endswith("/tokens/verify"):
                return 403, {}
            if path == "/user/tokens/verify":
                return 200, {"success": True, "result": {"status": "active"}}
            return 200, {"success": True, "result": {"model_id": MODEL}}

        ok, reason = verify_account(AccountCredential(2, ACCOUNT_ID, TOKEN), model_id=MODEL, request=request)
        self.assertTrue(ok)
        self.assertEqual(reason, "verified")
        self.assertEqual(calls, [
            f"/accounts/{ACCOUNT_ID}/tokens/verify",
            "/user/tokens/verify",
            f"/accounts/{ACCOUNT_ID}/ai/models/@cf/zai-org/glm-4.7-flash",
        ])

    def test_rejects_inactive_token_without_model_request(self):
        calls = []
        def request(path, token):
            calls.append(path)
            return 200, {"success": True, "result": {"status": "inactive"}}

        ok, reason = verify_account(AccountCredential(1, ACCOUNT_ID, TOKEN), model_id=MODEL, request=request)
        self.assertFalse(ok)
        self.assertEqual(reason, "token_not_active_or_not_verifiable")
        self.assertEqual(len(calls), 2)

    def test_rejects_missing_model_permission_and_wrong_model(self):
        account = AccountCredential(1, ACCOUNT_ID, TOKEN)
        def denied(path, token):
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            return 403, {}
        self.assertEqual(
            verify_account(account, model_id=MODEL, request=denied),
            (False, "workers_ai_model_metadata_read_permission_missing"),
        )

        def wrong_model(path, token):
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            return 200, {"success": True, "result": {"model_id": "@cf/other/model"}}
        self.assertEqual(
            verify_account(account, model_id=MODEL, request=wrong_model),
            (False, "model_detail_returned_an_unexpected_response"),
        )


    def test_model_detail_must_match_exact_model_id(self):
        account = AccountCredential(1, ACCOUNT_ID, TOKEN)
        def missing(path, token):
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            return 200, {"success": True, "result": {"model_id": "@cf/zai-org/glm-5.3"}}
        self.assertEqual(
            verify_account(account, model_id=MODEL, request=missing),
            (False, "model_detail_returned_an_unexpected_response"),
        )

    def test_model_detail_requires_object_response(self):
        account = AccountCredential(1, ACCOUNT_ID, TOKEN)
        def malformed(path, token):
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            return 200, {"success": True, "result": [{"model_id": MODEL}]}
        self.assertEqual(
            verify_account(account, model_id=MODEL, request=malformed),
            (False, "model_detail_returned_an_unexpected_response"),
        )

    def test_rejects_model_missing_from_account(self):
        account = AccountCredential(1, ACCOUNT_ID, TOKEN)
        def missing(path, token):
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            if "/ai/models/@cf/" in path:
                return 404, {"success": False, "result": None}
            return 200, {"success": True, "result": []}
        self.assertEqual(
            verify_account(account, model_id=MODEL, request=missing),
            (False, "configured_workers_ai_model_not_available_for_account"),
        )
    def test_falls_back_to_account_model_catalog_when_detail_route_returns_404(self):
        account = AccountCredential(1, ACCOUNT_ID, TOKEN)
        calls = []
        def catalog_fallback(path, token):
            calls.append(path)
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            if "/ai/models/@cf/" in path:
                return 404, {"success": False, "errors": [{"code": 1001, "message": "route unavailable"}]}
            return 200, {"success": True, "result": [
                {"model_id": MODEL},
                {"model_id": "@cf/other/model"},
            ]}
        self.assertEqual(
            verify_account(account, model_id=MODEL, request=catalog_fallback),
            (True, "verified_via_account_model_catalog"),
        )
        self.assertEqual(calls[-1], f"/accounts/{ACCOUNT_ID}/ai/models?search=glm-4.7-flash")

    def test_catalog_fallback_rejects_model_not_listed(self):
        account = AccountCredential(1, ACCOUNT_ID, TOKEN)
        def catalog_missing(path, token):
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            if "/ai/models/@cf/" in path:
                return 404, {"success": False, "result": None}
            return 200, {"success": True, "result": [{"model_id": "@cf/other/model"}]}
        self.assertEqual(
            verify_account(account, model_id=MODEL, request=catalog_missing),
            (False, "configured_workers_ai_model_not_available_for_account"),
        )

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

    def test_select_model_chooses_candidate_with_widest_verified_account_pool(self):
        accounts = [
            AccountCredential(1, "a" * 32, "token-a"),
            AccountCredential(2, "b" * 32, "token-b"),
        ]
        preferred = MODEL
        fallback = "@cf/qwen/qwen3.8-27b"

        def request(path, token):
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            if fallback in path:
                return 200, {"success": True, "result": {"model_id": fallback}}
            return 404, {"success": False, "result": None}

        selected, valid_ids, failures = select_model(accounts, [preferred, fallback], request=request)
        self.assertEqual(selected, fallback)
        self.assertEqual(valid_ids, ["a" * 32, "b" * 32])
        self.assertEqual(failures, [])

    def test_writes_selected_model_and_only_verified_ids_to_github_environment(self):
        with tempfile.TemporaryDirectory() as directory:
            env_path = pathlib.Path(directory) / "github-env"
            output_path = pathlib.Path(directory) / "github-output"
            write_github_environment([ACCOUNT_ID], MODEL, {
                "GITHUB_ENV": str(env_path),
                "GITHUB_OUTPUT": str(output_path),
            })
            self.assertEqual(
                env_path.read_text(encoding="utf-8"),
                f"NERITH_PROVIDER_VALID_ACCOUNT_IDS={ACCOUNT_ID}\nNERITH_MODEL={MODEL}\n",
            )
            self.assertEqual(output_path.read_text(encoding="utf-8"), f"verified_account_count=1\nselected_model={MODEL}\n")
            self.assertNotIn(TOKEN, env_path.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
