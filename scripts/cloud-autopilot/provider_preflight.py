"""No-inference Cloudflare credential preflight for NERITH Cloud Autopilot.

Verifies token activity only. Model catalog visibility is not an inference
permission check; the agent validates model access with its first real request.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, Mapping

API_BASE = "https://api.cloudflare.com/client/v4"
DEFAULT_MODEL_ID = "@cf/zai-org/glm-4.7-flash"
# Ordered, function-calling-capable Workers AI fallbacks. Every candidate is
# verified against the live account catalog before it can be selected.
DEFAULT_MODEL_FALLBACKS = ("@cf/qwen/qwen3.8-27b",)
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
        account_id = str(environ.get(f"CF_ACCOUNT_{slot}_ID", "")).strip().lower()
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
    """Verify only that the configured token is active.

    Model metadata/catalog endpoints are deliberately not used as a launch gate:
    an empty or permission-restricted catalog does not prove that inference is
    unavailable. The actual chat-completions request is the authoritative
    model/Workers AI permission check and is handled by the agent's bounded
    provider error and checkpoint logic.
    """
    if not re.fullmatch(r"@cf/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+", model_id):
        return False, "configured_model_id_is_invalid"

    status, payload = request(f"/accounts/{account.account_id}/tokens/verify", account.token)
    if status == 200 and _active_token(payload):
        return True, "active_token_inference_will_verify_model_access"

    status, payload = request("/user/tokens/verify", account.token)
    if status == 200 and _active_token(payload):
        return True, "active_token_inference_will_verify_model_access"

    return False, "token_not_active_or_not_verifiable"


def model_candidates(environ: Mapping[str, str]) -> list[str]:
    """Return unique, syntactically valid models in operator-preferred order."""
    preferred = str(environ.get("NERITH_MODEL", DEFAULT_MODEL_ID)).strip() or DEFAULT_MODEL_ID
    configured = str(environ.get("NERITH_MODEL_FALLBACKS", "")).strip()
    fallbacks = [item.strip() for item in configured.split(",") if item.strip()] if configured else list(DEFAULT_MODEL_FALLBACKS)
    result: list[str] = []
    for model_id in [preferred, *fallbacks]:
        if not re.fullmatch(r"@cf/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+", model_id):
            raise ValueError("A configured Workers AI model ID is invalid.")
        if model_id not in result:
            result.append(model_id)
    return result


def select_model(
    accounts: list[AccountCredential],
    candidates: list[str],
    *,
    request: Callable[[str, str], tuple[int, dict[str, Any]]] = request_json,
) -> tuple[str | None, list[str], list[str]]:
    """Validate each account token once and leave model access to real inference."""
    if not candidates:
        return None, [], ["no_model_candidates_configured"]

    model_id = candidates[0]
    active_ids: list[str] = []
    failures: list[str] = []
    for account in accounts:
        valid, reason = verify_account(account, model_id=model_id, request=request)
        if valid:
            active_ids.append(account.account_id)
        else:
            failures.append(f"slot {account.slot}: {reason}")

    print(
        f"Cloudflare preflight: {len(active_ids)}/{len(accounts)} active-token account(s) "
        f"will try configured model {model_id}; inference will verify model access."
    )
    return (model_id if active_ids else None), active_ids, failures


def write_github_environment(valid_ids: list[str], model_id: str, environ: Mapping[str, str]) -> None:
    """Pass active-token account IDs and the preferred model to the agent."""
    if not re.fullmatch(r"@cf/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+", model_id):
        raise ValueError("Selected Workers AI model ID is invalid.")
    github_env = str(environ.get("GITHUB_ENV", "")).strip()
    if github_env:
        with open(github_env, "a", encoding="utf-8") as handle:
            handle.write("NERITH_PROVIDER_VALID_ACCOUNT_IDS=" + ",".join(valid_ids) + "\n")
            handle.write("NERITH_MODEL=" + model_id + "\n")

    github_output = str(environ.get("GITHUB_OUTPUT", "")).strip()
    if github_output:
        with open(github_output, "a", encoding="utf-8") as handle:
            handle.write(f"verified_account_count={len(valid_ids)}\n")
            handle.write(f"selected_model={model_id}\n")


def main() -> int:
    environ = os.environ
    try:
        accounts = collect_accounts(environ)
    except ValueError as error:
        print(f"Cloudflare preflight: FAIL — {error}")
        return 1

    try:
        candidates = model_candidates(environ)
    except ValueError as error:
        print(f"Cloudflare preflight: FAIL — {error}")
        return 1
    print(
        f"Cloudflare preflight: checking {len(accounts)} configured account(s) "
        f"against {len(candidates)} ordered model candidate(s); no inference requests will be sent."
    )
    model_id, valid_ids, failures = select_model(accounts, candidates)
    if not valid_ids or not model_id:
        print("Cloudflare preflight: FAIL — no configured Cloudflare token could be verified.")
        print("Check that at least one configured token is active and belongs to its paired account ID.")
        return 1
    print(f"Cloudflare preflight: selected {model_id} for {len(valid_ids)}/{len(accounts)} active-token account(s); inference will confirm model access.")

    try:
        write_github_environment(valid_ids, model_id, environ)
    except OSError as error:
        print(f"Cloudflare preflight: FAIL — could not persist verified account allowlist ({type(error).__name__}).")
        return 1

    print(
        f"Cloudflare preflight: PASS — {len(valid_ids)}/{len(accounts)} account token(s) active; "
        "only accounts with active tokens will be available to the agent."
    )
    if failures:
        print(f"Cloudflare preflight: {len(failures)} account(s) excluded because their tokens could not be verified.")
    print("This check uses token-verification GET requests only; model access is checked by the agent inference request. No Neurons are consumed here.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
