"""Tests for no-inference Cloudflare account preflight."""
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"))
from provider_preflight import (AccountCredential, collect_accounts, diagnose_account_catalog, model_candidates, select_model, verify_account, write_github_environment)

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

    def test_collect_accounts_normalizes_hex_account_ids(self):
        accounts = collect_accounts({
            "CF_ACCOUNT_1_ID": "ABCDEF0123456789ABCDEF0123456789",
            "CF_ACCOUNT_1_TOKEN": TOKEN,
        })
        self.assertEqual(accounts[0].account_id, "abcdef0123456789abcdef0123456789")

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

    def test_metadata_read_denial_does_not_block_inference_capable_account(self):
        account = AccountCredential(1, ACCOUNT_ID, TOKEN)
        calls = []
        def metadata_denied(path, token):
            calls.append(path)
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            return 403, {}

        self.assertEqual(
            verify_account(account, model_id=MODEL, request=metadata_denied),
            (True, "model_metadata_unavailable_inference_will_verify_access"),
        )
        self.assertEqual(len(calls), 2)

    def test_rejects_wrong_model(self):
        account = AccountCredential(1, ACCOUNT_ID, TOKEN)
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


    def test_diagnostics_distinguish_missing_catalog_permission(self):
        def denied(path, token):
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            return 403, {"success": False, "errors": [{"code": 10000}]}

        reason, models = diagnose_account_catalog(AccountCredential(4, ACCOUNT_ID, TOKEN), request=denied)
        self.assertEqual(reason, "workers_ai_catalog_permission_missing")
        self.assertEqual(models, [])

    def test_diagnostics_list_visible_models_and_follow_catalog_pages(self):
        calls = []
        def catalog(path, token):
            calls.append(path)
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            if "?page=1&" in path:
                return 200, {
                    "success": True,
                    "result": [{"model_id": "@cf/vendor/model-a"}],
                    "result_info": {"page": 1, "per_page": 1, "total_count": 2},
                }
            return 200, {
                "success": True,
                "result": [{"model_id": "@cf/vendor/model-b"}],
                "result_info": {"page": 2, "per_page": 1, "total_count": 2},
            }

        reason, models = diagnose_account_catalog(AccountCredential(5, ACCOUNT_ID, TOKEN), request=catalog)
        self.assertEqual(reason, "account_catalog_readable")
        self.assertEqual(models, ["@cf/vendor/model-a", "@cf/vendor/model-b"])
        self.assertTrue(any("page=2" in path for path in calls))
        self.assertNotIn(TOKEN, repr((reason, models)))

    def test_diagnostics_fall_back_to_public_catalog_when_account_catalog_is_empty(self):
        calls = []
        def catalog(path, token):
            calls.append(path)
            if path.endswith("/tokens/verify"):
                return 200, {"success": True, "result": {"status": "active"}}
            if path.startswith(f"/accounts/{ACCOUNT_ID}/ai/models"):
                return 200, {
                    "success": True,
                    "result": [],
                    "result_info": {"page": 1, "per_page": 100, "total_count": 0},
                }
            if path.startswith("/ai/catalog/models"):
                return 200, {
                    "success": True,
                    "result": [
                        {"model_id": "@cf/vendor/tool-capable-model"},
                        {"model_id": "google/non-workers-model"},
                    ],
                    "result_info": {"page": 1, "per_page": 100, "total_count": 2},
                }
            raise AssertionError(f"Unexpected request path: {path}")

        reason, models = diagnose_account_catalog(
            AccountCredential(7, ACCOUNT_ID, TOKEN), request=catalog
        )
        self.assertEqual(reason, "account_catalog_empty; public_catalog_readable")
        self.assertEqual(models, ["@cf/vendor/tool-capable-model"])
        self.assertTrue(any(path.startswith("/ai/catalog/models?") for path in calls))
        self.assertNotIn(TOKEN, repr((reason, models)))

    def test_diagnostics_do_not_confuse_invalid_token_with_missing_model(self):
        def invalid(path, token):
            return 401, {"success": False}

        reason, models = diagnose_account_catalog(AccountCredential(6, ACCOUNT_ID, TOKEN), request=invalid)
        self.assertEqual(reason, "token_invalid_or_token_verify_permission_missing")
        self.assertEqual(models, [])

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
