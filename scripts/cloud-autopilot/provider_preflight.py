"""No-inference Cloudflare Workers AI preflight for NERITH Cloud Autopilot.

Verifies token activity and access to the exact configured model before the
agent can spend Neurons. Only verified account IDs are passed to the runner.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Mapping

API_BASE = "https://api.cloudflare.com/client/v4"
DEFAULT_MODEL_ID = "@cf/zai-org/glm-4.7-flash"
MAX_ACCOUNTS = 9
ACCOUNT_ID_PATTERN = re.compile(r"^[0-9a-fA-F]{32}$")


@dataclass(frozen=True)
class AccountCredential:
    slot: int
    account_id: str
    token: str


def collect_accounts(environ: Mapping[str, str]) -> list[AccountCredential]:
    """Validate numbered secret pairs without ever printing their values."""
    if any(str(environ.get(f"CF_ACCOUNT_10_{key}", "")).strip() for key in ("ID", "TOKEN")):
        raise ValueError("Only nine Cloudflare account slots (1-9) are supported.")

    accounts: list[AccountCredential] = []
    seen: set[str] = set()
    for slot in range(1, MAX_ACCOUNTS + 1):
        account_id = str(environ.get(f"CF_ACCOUNT_{slot}_ID", "")).strip()
        token = str(environ.get(f"CF_ACCOUNT_{slot}_TOKEN", "")).strip()
        if bool(account_id) != bool(token):
            raise ValueError(f"Cloudflare account slot {slot} is incomplete.")
        if not account_id:
            continue
        if not ACCOUNT_ID_PATTERN.fullmatch(account_id):
            raise ValueError(f"Cloudflare account slot {slot} has an invalid account ID format.")
        if account_id in seen:
            raise ValueError("Duplicate Cloudflare account IDs are not allowed.")
        seen.add(account_id)
        accounts.append(AccountCredential(slot, account_id, token))

    if not accounts:
        raise ValueError("No complete Cloudflare account pairs are configured in slots 1-9.")
    return accounts


def request_json(path: str, token: str, *, timeout: float = 15.0) -> tuple[int, dict[str, Any]]:
    """Issue a bounded GET request and return only parsed JSON metadata."""
    request = urllib.request.Request(
        API_BASE + path,
        method="GET",
        headers={
            "Authorization": "Bearer " + token,
            "Accept": "application/json",
            "User-Agent": "NERITH-Cloud-Autopilot-Preflight",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read(128_001)
            if len(raw) > 128_000:
                return response.status, {}
            payload = json.loads(raw.decode("utf-8"))
            return response.status, payload if isinstance(payload, dict) else {}
    except urllib.error.HTTPError as error:
        try:
            raw = error.read(128_001)
            payload = json.loads(raw.decode("utf-8")) if len(raw) <= 128_000 else {}
        except (OSError, UnicodeDecodeError, ValueError):
            payload = {}
        return error.code, payload if isinstance(payload, dict) else {}
    except (OSError, TimeoutError, urllib.error.URLError, UnicodeDecodeError, ValueError):
        return 0, {}


def _active_token(payload: dict[str, Any]) -> bool:
    result = payload.get("result")
    return (
        payload.get("success") is True
        and isinstance(result, dict)
        and result.get("status") == "active"
    )


def verify_account(
    account: AccountCredential,
    *,
    model_id: str,
    request: Callable[[str, str], tuple[int, dict[str, Any]]] = request_json,
) -> tuple[bool, str]:
    """Verify active token status and permission to read the exact model catalog entry."""
    status, payload = request(f"/accounts/{account.account_id}/tokens/verify", account.token)
    token_valid = status == 200 and _active_token(payload)

    if not token_valid:
        status, payload = request("/user/tokens/verify", account.token)
        token_valid = status == 200 and _active_token(payload)

    if not token_valid:
        return False, "token_not_active_or_not_verifiable"

    if not re.fullmatch(r"@cf/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+", model_id):
        return False, "configured_model_id_is_invalid"
    # Cloudflare's documented list endpoint returns result as an ARRAY.
    # Search by the model slug, then require an exact canonical model_id match.
    # This avoids treating the detail route's object response as the list schema
    # and gives the preflight a stable, documented catalog contract.
    model_slug = model_id.rsplit("/", 1)[-1]
    query = urllib.parse.urlencode({"search": model_slug, "per_page": 100})
    model_path = f"/accounts/{account.account_id}/ai/models?{query}"
    status, payload = request(model_path, account.token)
    result = payload.get("result")
    if status == 200 and payload.get("success") is True and isinstance(result, list):
        if any(
            isinstance(item, dict) and item.get("model_id") == model_id
            for item in result
        ):
            return True, "verified"
        return False, "configured_model_not_available_in_account_catalog"
    if status == 403:
        return False, "workers_ai_model_metadata_read_permission_missing"
    if status == 404:
        return False, "workers_ai_model_catalog_endpoint_not_found"
    if status == 200:
        return False, "model_catalog_returned_an_unexpected_response"
    return False, f"model_catalog_check_failed_http_{status or 'network'}"


def write_github_environment(valid_ids: list[str], environ: Mapping[str, str]) -> None:
    """Pass only verified account IDs to subsequent workflow steps."""
    github_env = str(environ.get("GITHUB_ENV", "")).strip()
    if github_env:
        with open(github_env, "a", encoding="utf-8") as handle:
            handle.write("NERITH_PROVIDER_VALID_ACCOUNT_IDS=" + ",".join(valid_ids) + "\n")

    github_output = str(environ.get("GITHUB_OUTPUT", "")).strip()
    if github_output:
        with open(github_output, "a", encoding="utf-8") as handle:
            handle.write(f"verified_account_count={len(valid_ids)}\n")


def main() -> int:
    environ = os.environ
    try:
        accounts = collect_accounts(environ)
    except ValueError as error:
        print(f"Cloudflare preflight: FAIL — {error}")
        return 1

    model_id = str(environ.get("NERITH_MODEL", DEFAULT_MODEL_ID)).strip()
    valid_ids: list[str] = []
    failures: list[str] = []
    print(
        f"Cloudflare preflight: checking {len(accounts)} configured account(s) "
        f"against model {model_id}; no inference requests will be sent."
    )

    for account in accounts:
        valid, reason = verify_account(account, model_id=model_id)
        if valid:
            valid_ids.append(account.account_id)
            print(f"Account slot {account.slot}: PASS — token active and exact model catalog access verified.")
        else:
            failures.append(f"slot {account.slot}: {reason}")
            print(f"Account slot {account.slot}: SKIP — {reason}.")

    if not valid_ids:
        print("Cloudflare preflight: FAIL — no account passed token and model-access checks.")
        return 1

    try:
        write_github_environment(valid_ids, environ)
    except OSError as error:
        print(f"Cloudflare preflight: FAIL — could not persist verified account allowlist ({type(error).__name__}).")
        return 1

    print(
        f"Cloudflare preflight: PASS — {len(valid_ids)}/{len(accounts)} account(s) verified; "
        "only verified accounts will be available to the agent."
    )
    if failures:
        print(f"Cloudflare preflight: {len(failures)} account(s) excluded from failover.")
    print("This check uses Cloudflare metadata GET requests only; it does not test inference or consume Neurons.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
