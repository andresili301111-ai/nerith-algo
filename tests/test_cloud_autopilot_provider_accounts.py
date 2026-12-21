"""Tests for Cloudflare multi-account credential configuration."""
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"))
from provider_accounts import load_provider_accounts


class ProviderAccountConfigurationTests(unittest.TestCase):
    def test_loads_nine_account_pairs_in_order(self):
        env = {}
        for index in range(1, 10):
            env[f"CF_ACCOUNT_{index}_ID"] = f"account-{index}"
            env[f"CF_ACCOUNT_{index}_TOKEN"] = f"token-{index}"
        accounts = load_provider_accounts(env)
        self.assertEqual(len(accounts), 9)
        self.assertEqual(accounts[0].account_id, "account-1")
        self.assertEqual(accounts[-1].api_token, "token-9")

    def test_rejects_a_configured_tenth_account_slot(self):
        with self.assertRaisesRegex(ValueError, "Only nine"):
            load_provider_accounts({
                "CF_ACCOUNT_10_ID": "account-10",
                "CF_ACCOUNT_10_TOKEN": "token-10",
            })

    def test_ignores_empty_optional_slots(self):
        accounts = load_provider_accounts({
            "CF_ACCOUNT_1_ID": "account-1", "CF_ACCOUNT_1_TOKEN": "token-1",
            "CF_ACCOUNT_3_ID": "account-3", "CF_ACCOUNT_3_TOKEN": "token-3",
        })
        self.assertEqual([item.account_id for item in accounts], ["account-1", "account-3"])

    def test_rejects_partial_pair_instead_of_silently_skipping(self):
        with self.assertRaisesRegex(ValueError, "incomplete"):
            load_provider_accounts({"CF_ACCOUNT_2_ID": "account-2"})

    def test_rejects_duplicate_account_ids(self):
        env = {
            "CF_ACCOUNT_1_ID": "same", "CF_ACCOUNT_1_TOKEN": "token-1",
            "CF_ACCOUNT_2_ID": "same", "CF_ACCOUNT_2_TOKEN": "token-2",
        }
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            load_provider_accounts(env)

    def test_account_ids_are_case_insensitive_for_duplicate_detection(self):
        env = {
            "CF_ACCOUNT_1_ID": "ABCDEF0123456789ABCDEF0123456789",
            "CF_ACCOUNT_1_TOKEN": "token-1",
            "CF_ACCOUNT_2_ID": "abcdef0123456789abcdef0123456789",
            "CF_ACCOUNT_2_TOKEN": "token-2",
        }
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            load_provider_accounts(env)

    def test_verified_allowlist_matches_account_ids_case_insensitively(self):
        accounts = load_provider_accounts({
            "CF_ACCOUNT_1_ID": "ABCDEF0123456789ABCDEF0123456789",
            "CF_ACCOUNT_1_TOKEN": "token-1",
            "NERITH_PROVIDER_VALID_ACCOUNT_IDS": "abcdef0123456789abcdef0123456789",
        })
        self.assertEqual(len(accounts), 1)
        self.assertEqual(accounts[0].account_id, "abcdef0123456789abcdef0123456789")

    def test_rejects_legacy_single_account_instead_of_silent_single_account_mode(self):
        with self.assertRaisesRegex(ValueError, "Legacy single-account.*no longer supported"):
            load_provider_accounts({
                "CLOUDFLARE_ACCOUNT_ID": "legacy-account",
                "CLOUDFLARE_API_TOKEN": "legacy-token",
            })

    def test_rejects_partial_legacy_pair_with_migration_guidance(self):
        with self.assertRaisesRegex(ValueError, "Legacy single-account.*no longer supported"):
            load_provider_accounts({"CLOUDFLARE_API_TOKEN": "legacy-token"})


    def test_filters_provider_pool_to_verified_account_ids(self):
        env = {
            "CF_ACCOUNT_1_ID": "account-1", "CF_ACCOUNT_1_TOKEN": "token-1",
            "CF_ACCOUNT_2_ID": "account-2", "CF_ACCOUNT_2_TOKEN": "token-2",
            "CF_ACCOUNT_3_ID": "account-3", "CF_ACCOUNT_3_TOKEN": "token-3",
            "NERITH_PROVIDER_VALID_ACCOUNT_IDS": "account-3,account-1",
        }
        accounts = load_provider_accounts(env)
        self.assertEqual([item.account_id for item in accounts], ["account-1", "account-3"])

    def test_rejects_empty_verified_account_allowlist(self):
        with self.assertRaisesRegex(ValueError, "allowlist is empty"):
            load_provider_accounts({
                "CF_ACCOUNT_1_ID": "account-1", "CF_ACCOUNT_1_TOKEN": "token-1",
                "NERITH_PROVIDER_VALID_ACCOUNT_IDS": "",
            })

    def test_rejects_unconfigured_id_in_verified_account_allowlist(self):
        with self.assertRaisesRegex(ValueError, "unconfigured account"):
            load_provider_accounts({
                "CF_ACCOUNT_1_ID": "account-1", "CF_ACCOUNT_1_TOKEN": "token-1",
                "NERITH_PROVIDER_VALID_ACCOUNT_IDS": "account-2",
            })

    def test_rejects_duplicate_ids_in_verified_account_allowlist(self):
        with self.assertRaisesRegex(ValueError, "duplicates"):
            load_provider_accounts({
                "CF_ACCOUNT_1_ID": "account-1", "CF_ACCOUNT_1_TOKEN": "token-1",
                "NERITH_PROVIDER_VALID_ACCOUNT_IDS": "account-1,account-1",
            })
