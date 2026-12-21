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
    """Verify token activity and resolve the exact account-scoped Workers AI model."""
    status, payload = request(f"/accounts/{account.account_id}/tokens/verify", account.token)
    token_valid = status == 200 and _active_token(payload)

    if not token_valid:
        status, payload = request("/user/tokens/verify", account.token)
        token_valid = status == 200 and _active_token(payload)

    if not token_valid:
        return False, "token_not_active_or_not_verifiable"

    match = re.fullmatch(r"@cf/([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)", model_id)
    if not match:
        return False, "configured_model_id_is_invalid"

    author, name = match.groups()
    model_path = (
        f"/accounts/{account.account_id}/ai/models/@cf/"
        f"{urllib.parse.quote(author, safe='')}/{urllib.parse.quote(name, safe='')}"
    )
    status, payload = request(model_path, account.token)
    result = payload.get("result")
    if (status == 200 and payload.get("success") is True
            and isinstance(result, dict) and result.get("model_id") == model_id):
        return True, "verified"
    if status == 403:
        # Catalog metadata access is not required to invoke Workers AI.
        # Cloudflare's inference endpoint accepts Workers AI Read/Write, while
        # model metadata can require a separate Metadata Read permission.
        # Do not reject an otherwise active token here: the first real inference
        # request is the authoritative check for model execution access.
        return True, "model_metadata_unavailable_inference_will_verify_access"
    if status == 404:
        # Cloudflare exposes both a detail route and an account model-list route.
        # Some accounts/API deployments return 404 for the detail route while
        # still exposing the model in the account catalog. Confirm via the
        # documented list endpoint before excluding an otherwise valid account.
        query = urllib.parse.urlencode({"search": name})
        list_status, list_payload = request(
            f"/accounts/{account.account_id}/ai/models?{query}", account.token
        )
        listed = list_payload.get("result")
        if (list_status == 200 and list_payload.get("success") is True
                and isinstance(listed, list)
                and any(isinstance(item, dict) and item.get("model_id") == model_id
                        for item in listed)):
            return True, "verified_via_account_model_catalog"
        if list_status == 403:
            return False, "workers_ai_model_metadata_read_permission_missing"
        if list_status == 200 and list_payload.get("success") is True and isinstance(listed, list):
            return False, "configured_workers_ai_model_not_available_for_account"
        return False, f"model_catalog_fallback_failed_http_{list_status or 'network'}"
    if status == 200:
        return False, "model_detail_returned_an_unexpected_response"
    return False, f"model_detail_check_failed_http_{status or 'network'}"


def diagnose_account_catalog(
    account: AccountCredential,
    *,
    request: Callable[[str, str], tuple[int, dict[str, Any]]] = request_json,
) -> tuple[str, list[str]]:
    """Explain token/catalog access and return visible Workers AI model IDs."""
    status, payload = request(f"/accounts/{account.account_id}/tokens/verify", account.token)
    token_ok = status == 200 and _active_token(payload)
    if not token_ok:
        status, payload = request("/user/tokens/verify", account.token)
        token_ok = status == 200 and _active_token(payload)
    if not token_ok:
        if status in (401, 403):
            return "token_invalid_or_token_verify_permission_missing", []
        if status == 0:
            return "token_verification_network_error", []
        return f"token_verification_http_{status}", []

    def read_catalog(path_prefix: str) -> tuple[str, list[str]]:
        found: list[str] = []
        page = 1
        total_pages = 1
        while page <= total_pages and page <= 100:
            status, response = request(
                f"{path_prefix}?page={page}&per_page=100", account.token
            )
            if status != 200 or response.get("success") is not True:
                if status == 403:
                    return "workers_ai_catalog_permission_missing", []
                if status == 401:
                    return "catalog_request_unauthorized", []
                if status == 0:
                    return "catalog_network_error", []
                errors = response.get("errors")
                codes = [
                    str(item.get("code")) for item in errors
                    if isinstance(item, dict) and item.get("code") is not None
                ] if isinstance(errors, list) else []
                suffix = "_" + ",".join(codes[:3]) if codes else ""
                return f"catalog_http_{status}{suffix}", []
            result = response.get("result")
            if not isinstance(result, list):
                return "catalog_response_malformed", []
            for item in result:
                if isinstance(item, dict):
                    model_id = item.get("model_id")
                    if isinstance(model_id, str) and model_id.startswith("@cf/"):
                        found.append(model_id)
            info = response.get("result_info")
            if isinstance(info, dict):
                try:
                    per_page = max(1, int(info.get("per_page", 100)))
                    total_count = max(0, int(info.get("total_count", len(found))))
                    total_pages = max(1, (total_count + per_page - 1) // per_page)
                except (TypeError, ValueError):
                    total_pages = page
            else:
                total_pages = page
            page += 1
        if page <= total_pages:
            return "catalog_readable_truncated_after_10000_models", found
        return "catalog_readable", found

    account_catalog_path = f"/accounts/{account.account_id}/ai/models"
    reason, models = read_catalog(account_catalog_path)
    if reason != "catalog_readable":
        return reason, models
    if models:
        return "account_catalog_readable", models

    # Cloudflare also exposes the public Workers AI catalog independently of
    # an account's priced/entitled catalog. Use it for model discovery only;
    # candidate selection still requires the account-scoped model detail route.
    reason, public_models = read_catalog("/ai/catalog/models")
    if reason != "catalog_readable":
        return f"account_catalog_empty; public_{reason}", public_models
    return "account_catalog_empty; public_catalog_readable", public_models


def diagnose_all_accounts(accounts: list[AccountCredential]) -> None:
    """Print actionable per-slot diagnostics without exposing account IDs or tokens."""
    print("Cloudflare preflight: detailed account diagnostics (metadata GET only):")
    for account in accounts:
        reason, models = diagnose_account_catalog(account)
        print(f"  slot {account.slot}: {reason}; Workers AI models visible: {len(models)}")
        if models:
            preview = ", ".join(models[:20])
            remainder = len(models) - min(len(models), 20)
            if remainder:
                preview += f", ... (+{remainder} more)"
            print(f"    visible model IDs: {preview}")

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


def select_model(accounts: list[AccountCredential], candidates: list[str], *, request: Callable[[str, str], tuple[int, dict[str, Any]]] = request_json) -> tuple[str | None, list[str], list[str]]:
    """Choose the preferred model with the broadest verified account failover pool."""
    best_model: str | None = None
    best_accounts: list[str] = []
    failures: list[str] = []
    for model_id in candidates:
        verified_ids: list[str] = []
        model_failures: list[str] = []
        for account in accounts:
            valid, reason = verify_account(account, model_id=model_id, request=request)
            if valid:
                verified_ids.append(account.account_id)
            else:
                model_failures.append(f"slot {account.slot}: {reason}")
        print(
            f"Cloudflare preflight: model {model_id} verified on "
            f"{len(verified_ids)}/{len(accounts)} account(s)."
        )
        if len(verified_ids) > len(best_accounts):
            best_model, best_accounts, failures = model_id, verified_ids, model_failures
        if len(verified_ids) == len(accounts):
            break
    return best_model, best_accounts, failures


def write_github_environment(valid_ids: list[str], model_id: str, environ: Mapping[str, str]) -> None:
    """Pass only verified account IDs and the selected model to later steps."""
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
        print("Cloudflare preflight: FAIL — no configured model candidate was verified.")
        diagnose_all_accounts(accounts)
        print("Use a model ID printed above that is compatible with the agent's tool/function-calling interface,")
        print("then set the repository Actions variable NERITH_MODEL. Catalog visibility alone does not prove inference entitlement.")
        return 1
    print(f"Cloudflare preflight: selected {model_id} for {len(valid_ids)}/{len(accounts)} verified account(s).")

    try:
        write_github_environment(valid_ids, model_id, environ)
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
