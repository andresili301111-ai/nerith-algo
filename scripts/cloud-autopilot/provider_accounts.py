"""Configuration loader for the NERITH Cloudflare Workers AI account pool."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Mapping

MAX_PROVIDER_ACCOUNTS = 9

@dataclass(frozen=True)
class ProviderAccount:
    account_id: str
    api_token: str


def load_provider_accounts(environ: Mapping[str, str]) -> list[ProviderAccount]:
    """Load up to nine explicitly configured account/token pairs.

    Numbered CF_ACCOUNT_n_* variables take precedence when present. Partial
    pairs and duplicate account IDs fail fast. A configured tenth slot is
    rejected instead of being silently ignored. Legacy single-account variables
    remain supported when no numbered configuration is supplied.
    """
    if any(
        str(environ.get(f"CF_ACCOUNT_10_{suffix}", "")).strip()
        for suffix in ("ID", "TOKEN")
    ):
        raise ValueError("Only nine Cloudflare provider accounts are supported (slots 1-9).")
    accounts: list[ProviderAccount] = []
    numbered_present = any(
        str(environ.get(f"CF_ACCOUNT_{index}_{suffix}", "")).strip()
        for index in range(1, MAX_PROVIDER_ACCOUNTS + 1)
        for suffix in ("ID", "TOKEN")
    )
    if numbered_present:
        for index in range(1, MAX_PROVIDER_ACCOUNTS + 1):
            account_id = str(environ.get(f"CF_ACCOUNT_{index}_ID", "")).strip()
            api_token = str(environ.get(f"CF_ACCOUNT_{index}_TOKEN", "")).strip()
            if bool(account_id) != bool(api_token):
                raise ValueError(
                    f"Cloudflare account {index} is incomplete: both "
                    f"CF_ACCOUNT_{index}_ID and CF_ACCOUNT_{index}_TOKEN are required."
                )
            if not account_id:
                continue
            if any(existing.account_id == account_id for existing in accounts):
                raise ValueError("Duplicate Cloudflare Account ID in numbered account configuration.")
            accounts.append(ProviderAccount(account_id, api_token))
        return accounts
    account_id = str(environ.get("CLOUDFLARE_ACCOUNT_ID", "")).strip()
    api_token = str(environ.get("CLOUDFLARE_API_TOKEN", "")).strip()
    if bool(account_id) != bool(api_token):
        raise ValueError("Legacy Cloudflare credentials require both account ID and API token.")
    return [ProviderAccount(account_id, api_token)] if account_id else []
