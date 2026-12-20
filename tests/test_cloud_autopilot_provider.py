from __future__ import annotations

import io
import json
import sys
import ssl
import tempfile
import unittest
from email.message import Message
from pathlib import Path
from unittest import mock
import urllib.error

AGENT_DIR = Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"
sys.path.insert(0, str(AGENT_DIR))
import durable_state
import agent

# Provider calls are mocked in this suite; use an inert test-only credential pair.
if not agent.PROVIDER_ACCOUNTS:
    agent.PROVIDER_ACCOUNTS = [agent.ProviderAccount("test-account", "test-token")]
    agent.ACCOUNT, agent.TOKEN = "test-account", "test-token"


class ProviderClassificationTests(unittest.TestCase):
    def test_http_429_is_transient_unless_body_proves_daily_quota(self) -> None:
        self.assertEqual(durable_state.classify_provider_error(429, "Too many requests"), "transient")
        self.assertEqual(durable_state.classify_provider_error(429, "quota exceeded"), "transient")
        self.assertEqual(
            durable_state.classify_provider_error(429, "Daily Workers AI neuron quota exceeded"),
            "daily_quota",
        )
        # Cloudflare's Workers AI free-tier response uses "daily free allocation",
        # not the word "quota". It must trigger account failover, not transient
        # same-account retries.
        cloudflare_daily_allocation = (
            "you have used up your daily free allocation of 10,000 neurons"
        )
        self.assertEqual(
            durable_state.classify_provider_error(429, cloudflare_daily_allocation),
            "daily_quota",
        )
        nested_error = json.dumps({
            "success": False,
            "errors": [{"code": 429, "message": cloudflare_daily_allocation}],
        })
        extracted = durable_state.extract_provider_error_detail(nested_error)
        self.assertEqual(
            durable_state.classify_provider_error(429, extracted),
            "daily_quota",
        )
        self.assertEqual(
            durable_state.classify_provider_error(403, "insufficient credits"),
            "account_quota",
        )
        self.assertEqual(durable_state.classify_provider_error(503, "upstream unavailable"), "transient")
        self.assertEqual(durable_state.classify_provider_error(401, "invalid token"), "authentication_or_permission")
        self.assertEqual(durable_state.classify_provider_error(400, "invalid request schema"), "fatal")

    def test_error_detail_extracts_nested_cloudflare_errors_and_redacts_secrets(self) -> None:
        body = json.dumps({
            "success": False,
            "errors": [{"code": 4290, "message": "Too many requests; token=secret-value"}],
        })
        detail = durable_state.extract_provider_error_detail(body)
        self.assertIn("4290", detail)
        self.assertIn("Too many requests", detail)
        self.assertNotIn("secret-value", detail)
        self.assertIn("[REDACTED]", detail)

    def test_only_diagnostic_headers_are_retained(self) -> None:
        headers = Message()
        headers["Retry-After"] = "30"
        headers["CF-Ray"] = "abc123"
        headers["Authorization"] = "Bearer do-not-store"
        selected = durable_state.selected_provider_headers(headers)
        self.assertEqual(selected["retry-after"], "30")
        self.assertEqual(selected["cf-ray"], "abc123")
        self.assertNotIn("authorization", selected)

    def test_repeated_transient_429_is_deferred_with_a_persisted_resume_time(self) -> None:
        body = json.dumps({"errors": [{"code": 1015, "message": "Too many requests"}]}).encode()

        def make_error(_request, timeout):
            headers = Message()
            headers["Retry-After"] = "2"
            headers["CF-Ray"] = "test-ray"
            raise urllib.error.HTTPError(
                "https://api.cloudflare.com/client/v4/test", 429,
                "Too Many Requests", headers, io.BytesIO(body),
            )

        report: dict = {}
        original_usage_ledger = agent.USAGE_LEDGER
        original_usage = dict(agent.TOKEN_USAGE)
        try:
            with tempfile.TemporaryDirectory() as temp:
                agent.USAGE_LEDGER = Path(temp) / "usage.json"
                with mock.patch.object(agent, "ACCOUNT", "test-account"), \
                     mock.patch.object(agent, "TOKEN", "test-token"), \
                     mock.patch.object(agent, "load_usage_ledger"), \
                     mock.patch.object(agent, "compact_messages", return_value=[]), \
                     mock.patch.object(agent, "completion_budget", return_value=64), \
                     mock.patch.object(agent, "save_checkpoint"), \
                     mock.patch.object(agent.time, "sleep"), \
                     mock.patch.object(agent.urllib.request, "urlopen", side_effect=make_error) as request:
                    with self.assertRaises(agent.ProviderBackoffDeferred) as raised:
                        agent.call_model([{"role": "system", "content": "s"}], report)
        finally:
            agent.USAGE_LEDGER = original_usage_ledger
        recorded_attempts = agent.TOKEN_USAGE["requests"] - original_usage["requests"]
        agent.TOKEN_USAGE.clear()
        agent.TOKEN_USAGE.update(original_usage)

        self.assertEqual(request.call_count, agent.MAX_PROVIDER_ATTEMPTS)
        self.assertEqual(recorded_attempts, agent.MAX_PROVIDER_ATTEMPTS)
        self.assertEqual(raised.exception.diagnostic["category"], "transient")
        self.assertEqual(report["provider_diagnostics"][-1]["http_status"], 429)
        self.assertGreater(report["provider_not_before_epoch"], 0)
        self.assertGreaterEqual(report["provider_retry"]["delay_seconds"], 60)

    def test_http_200_provider_error_honors_long_retry_after_without_retrying_early(self) -> None:
        payload = json.dumps({
            "success": False,
            "errors": [{"code": 1015, "message": "Too many requests"}],
        }).encode()

        class FakeResponse:
            def __init__(self):
                self.headers = Message()
                self.headers["Retry-After"] = "3600"

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def read(self, _limit):
                return payload

        report: dict = {}
        checkpoints: list[str | None] = []
        original_usage_ledger = agent.USAGE_LEDGER
        try:
            with tempfile.TemporaryDirectory() as temp:
                agent.USAGE_LEDGER = Path(temp) / "usage.json"
                with mock.patch.object(agent, "ACCOUNT", "test-account"), \
                     mock.patch.object(agent, "TOKEN", "test-token"), \
                     mock.patch.object(agent, "load_usage_ledger"), \
                     mock.patch.object(agent, "compact_messages", return_value=[]), \
                     mock.patch.object(agent, "completion_budget", return_value=64), \
                     mock.patch.object(agent, "save_checkpoint", side_effect=lambda _m, _r, event_kind=None: checkpoints.append(event_kind)), \
                     mock.patch.object(agent.time, "sleep") as sleep, \
                     mock.patch.object(agent.urllib.request, "urlopen", return_value=FakeResponse()) as request:
                    with self.assertRaises(agent.ProviderBackoffDeferred) as raised:
                        agent.call_model([{"role": "system", "content": "s"}], report)
        finally:
            agent.USAGE_LEDGER = original_usage_ledger

        self.assertEqual(request.call_count, 1)
        sleep.assert_not_called()
        self.assertEqual(raised.exception.delay_seconds, 3600)
        self.assertEqual(checkpoints, ["provider_retry_deferred"])
        self.assertGreater(report["provider_not_before_epoch"], 0)

    def test_short_retry_wait_is_checkpointed_before_sleep(self) -> None:
        body = json.dumps({"errors": [{"code": 1015, "message": "Too many requests"}]}).encode()
        completion = json.dumps({
            "success": True,
            "result": {
                "choices": [{"message": {"role": "assistant", "content": "recovered"}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5},
            },
        }).encode()

        class FakeResponse:
            headers = Message()

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def read(self, _limit):
                return completion

        calls = 0

        def fake_urlopen(_request, timeout):
            nonlocal calls
            calls += 1
            if calls == 1:
                headers = Message()
                headers["Retry-After"] = "2"
                raise urllib.error.HTTPError(
                    "https://api.cloudflare.com/client/v4/test", 429,
                    "Too Many Requests", headers, io.BytesIO(body),
                )
            return FakeResponse()

        report: dict = {}
        checkpoints: list[tuple[str | None, float | None]] = []
        original_usage = dict(agent.TOKEN_USAGE)

        def save_checkpoint(_messages, saved_report, event_kind=None):
            checkpoints.append((
                event_kind,
                saved_report.get("provider_not_before_epoch"),
            ))

        def sleep_and_assert(delay):
            self.assertEqual(delay, 2.0)
            self.assertGreater(report.get("provider_not_before_epoch", 0), time.time())

        import time
        try:
            with mock.patch.object(agent, "ACCOUNT", "test-account"), \
                 mock.patch.object(agent, "TOKEN", "test-token"), \
                 mock.patch.object(agent, "load_usage_ledger"), \
                 mock.patch.object(agent, "save_usage_ledger"), \
                 mock.patch.object(agent, "compact_messages", side_effect=lambda messages, _report: messages), \
                 mock.patch.object(agent, "completion_budget", return_value=64), \
                 mock.patch.object(agent, "save_checkpoint", side_effect=save_checkpoint), \
                 mock.patch.object(agent.time, "sleep", side_effect=sleep_and_assert), \
                 mock.patch.object(agent.urllib.request, "urlopen", side_effect=fake_urlopen):
                message = agent.call_model([{"role": "system", "content": "s"}], report)
        finally:
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update(original_usage)

        self.assertEqual(calls, 2)
        self.assertEqual(message["content"], "recovered")
        self.assertTrue(checkpoints)
        self.assertIsNotNone(checkpoints[0][1])
        self.assertGreater(checkpoints[0][1], time.time())

    def test_usage_ledger_rejects_non_object_and_invalid_counters(self) -> None:
        original_usage = dict(agent.TOKEN_USAGE)
        original_path = agent.USAGE_LEDGER
        try:
            with tempfile.TemporaryDirectory() as temp:
                agent.USAGE_LEDGER = Path(temp) / "usage.json"
                today = agent.time.strftime("%Y-%m-%d", agent.time.gmtime())
                for payload in (
                    "[]",
                    json.dumps({"utc_date": today, "model": agent.MODEL, "requests": -1}),
                ):
                    agent.USAGE_LEDGER.write_text(payload, encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "refusing to reset"):
                        agent.load_usage_ledger()
        finally:
            agent.USAGE_LEDGER = original_path
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update(original_usage)

    def test_malformed_success_response_is_rejected_and_checkpointed(self) -> None:
        class FakeResponse:
            headers = Message()
            def __enter__(self): return self
            def __exit__(self, *_args): return False
            def read(self, _limit): return b"[]"
        with mock.patch.object(agent, "load_usage_ledger"), \
             mock.patch.object(agent, "compact_messages", return_value=[]), \
             mock.patch.object(agent, "completion_budget", return_value=64), \
             mock.patch.object(agent, "save_checkpoint") as checkpoint, \
             mock.patch.object(agent.urllib.request, "urlopen", return_value=FakeResponse()):
            with self.assertRaisesRegex(RuntimeError, "top-level JSON value is not an object"):
                agent.call_model(
                    [{"role": "system", "content": "s"}, {"role": "user", "content": "task"}], {}
                )
            checkpoint.assert_called_once()

    def test_rate_limit_reset_epoch_is_parsed_as_a_delay(self) -> None:
        headers = Message()
        headers["X-RateLimit-Reset"] = "1700000060"
        self.assertEqual(
            durable_state.provider_retry_after(headers, now=1700000000),
            60.0,
        )

    def test_explicit_long_retry_after_is_not_clamped_or_retried_early(self) -> None:
        delay = durable_state.retry_delay(0, "3600", base_seconds=5, max_seconds=300)
        self.assertEqual(delay, 3600)


    def test_retry_delay_rejects_non_finite_and_wrongly_typed_bounds(self) -> None:
        for kwargs in (
            {"base_seconds": float("nan")},
            {"max_seconds": float("inf")},
            {"base_seconds": "fast"},
            {"max_seconds": True},
        ):
            with self.subTest(kwargs=kwargs):
                with self.assertRaises(ValueError):
                    durable_state.retry_delay(0, **kwargs)

    def test_retry_after_rejects_invalid_clock_values(self) -> None:
        self.assertIsNone(durable_state.parse_retry_after(
            "Wed, 21 Oct 2015 07:28:00 GMT", now=float("nan")
        ))
        headers = Message()
        headers["X-RateLimit-Reset"] = "1700000060"
        self.assertIsNone(durable_state.provider_retry_after(headers, now=float("inf")))

    def test_error_detail_redacts_url_credentials_and_jwt(self) -> None:
        body = json.dumps({"errors": [{
            "message": "GET https://example.invalid/?access_token=private123&ok=yes eyJabcdefghijk.abcdefghijk.abcdefghijk"
        }]})
        detail = durable_state.extract_provider_error_detail(body)
        self.assertNotIn("private123", detail)
        self.assertNotIn("eyJabcdefghijk", detail)
        self.assertIn("[REDACTED]", detail)

    def test_checkpoint_rejects_unanswered_and_duplicate_tool_calls(self) -> None:
        base_messages = [
            {"role": "system", "content": "system"},
            {"role": "user", "content": "task"},
            {"role": "assistant", "tool_calls": [
                {"id": "same", "function": {"name": "read_file", "arguments": "{}"}},
                {"id": "same", "function": {"name": "read_file", "arguments": "{}"}},
            ]},
        ]
        with self.assertRaisesRegex(ValueError, "malformed assistant tool calls"):
            durable_state.validate_checkpoint(
                {"version": 1, "messages": base_messages, "report": {}}, 1
            )
        base_messages[2]["tool_calls"] = [
            {"id": "pending", "function": {"name": "read_file", "arguments": "{}"}}
        ]
        with self.assertRaisesRegex(ValueError, "unanswered tool calls"):
            durable_state.validate_checkpoint(
                {"version": 1, "messages": base_messages, "report": {}}, 1
            )

    def test_checkpoint_rejects_unsafe_changed_paths_and_bad_phase_types(self) -> None:
        messages = [{"role": "system", "content": "system"}, {"role": "user", "content": "task"}]
        for report, message in (
            ({"changed": ["src/../.env"]}, "changed paths"),
            ({"phase_state": {"phase": []}}, "lifecycle phase"),
        ):
            with self.subTest(report=report):
                with self.assertRaisesRegex(ValueError, message):
                    durable_state.validate_checkpoint(
                        {"version": 1, "messages": messages, "report": report}, 1
                    )


    def test_negative_retry_after_is_treated_as_invalid(self) -> None:
        self.assertIsNone(durable_state.parse_retry_after("-10", now=100))

    def test_malformed_json_response_is_checkpointed(self) -> None:
        class FakeResponse:
            headers = Message()
            def __enter__(self): return self
            def __exit__(self, *_args): return False
            def read(self, _limit): return b"{not-json"
        with mock.patch.object(agent, "load_usage_ledger"), \
             mock.patch.object(agent, "compact_messages", return_value=[]), \
             mock.patch.object(agent, "completion_budget", return_value=64), \
             mock.patch.object(agent, "save_checkpoint") as checkpoint, \
             mock.patch.object(agent.urllib.request, "urlopen", return_value=FakeResponse()):
            with self.assertRaisesRegex(RuntimeError, "invalid response"):
                agent.call_model(
                    [{"role": "system", "content": "s"}, {"role": "user", "content": "task"}], {}
                )
            checkpoint.assert_called_once()

    def test_multiple_tool_calls_are_rejected_in_sequential_mode(self) -> None:
        payload = json.dumps({"success": True, "result": {"choices": [{
            "message": {"role": "assistant", "content": None, "tool_calls": [
                {"id": "one", "function": {"name": "read_file", "arguments": "{}"}},
                {"id": "two", "function": {"name": "read_file", "arguments": "{}"}},
            ]}
        }]}}).encode()
        class FakeResponse:
            headers = Message()
            def __enter__(self): return self
            def __exit__(self, *_args): return False
            def read(self, _limit): return payload
        with mock.patch.object(agent, "load_usage_ledger"), \
             mock.patch.object(agent, "compact_messages", return_value=[]), \
             mock.patch.object(agent, "completion_budget", return_value=64), \
             mock.patch.object(agent, "save_checkpoint") as checkpoint, \
             mock.patch.object(agent.urllib.request, "urlopen", return_value=FakeResponse()):
            with self.assertRaisesRegex(RuntimeError, "multiple tool calls"):
                agent.call_model(
                    [{"role": "system", "content": "s"}, {"role": "user", "content": "task"}], {}
                )
            checkpoint.assert_called_once()

    def test_fatal_authentication_error_preserves_checkpoint(self) -> None:
        error = urllib.error.HTTPError(
            "https://api.cloudflare.com/client/v4/test", 401, "Unauthorized",
            Message(), io.BytesIO(b'{"errors":[{"message":"Invalid token"}]}'),
        )
        with mock.patch.object(agent, "load_usage_ledger"), \
             mock.patch.object(agent, "compact_messages", return_value=[]), \
             mock.patch.object(agent, "completion_budget", return_value=64), \
             mock.patch.object(agent, "save_checkpoint") as checkpoint, \
             mock.patch.object(agent.urllib.request, "urlopen", side_effect=error):
            with self.assertRaisesRegex(RuntimeError, "authentication_or_permission"):
                agent.call_model(
                    [{"role": "system", "content": "s"}, {"role": "user", "content": "task"}], {}
                )
            checkpoint.assert_called_once()

    def test_checkpoint_rejects_inconsistent_phase_history(self) -> None:
        messages = [{"role": "system", "content": "s"}, {"role": "user", "content": "task"}]
        report = {"phase_state": {
            "phase": "repair", "sequence": 2,
            "history": [{"sequence": 2, "from": "planning", "to": "repair",
                         "reason": "invalid skipped phase", "timestamp": "2026-12-19T00:00:00Z"}],
        }}
        with self.assertRaisesRegex(ValueError, "transitions are inconsistent"):
            durable_state.validate_checkpoint(
                {"version": 1, "messages": messages, "report": report}, 1
            )

    def test_tls_certificate_failure_is_fatal_and_checkpointed(self) -> None:
        error = urllib.error.URLError(ssl.SSLCertVerificationError("CERTIFICATE_VERIFY_FAILED"))
        with mock.patch.object(agent, "load_usage_ledger"), \
             mock.patch.object(agent, "compact_messages", return_value=[]), \
             mock.patch.object(agent, "completion_budget", return_value=64), \
             mock.patch.object(agent, "save_checkpoint") as checkpoint, \
             mock.patch.object(agent.urllib.request, "urlopen", side_effect=error), \
             mock.patch.object(agent.time, "sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "transport configuration failed"):
                agent.call_model(
                    [{"role": "system", "content": "s"}, {"role": "user", "content": "task"}], {}
                )
            checkpoint.assert_called_once()
            sleep.assert_not_called()

    def test_transient_network_error_defers_before_finalization_reserve(self) -> None:
        error = urllib.error.URLError("temporary network outage")
        with mock.patch.object(agent, "load_usage_ledger"), \
             mock.patch.object(agent, "compact_messages", return_value=[]), \
             mock.patch.object(agent, "completion_budget", return_value=64), \
             mock.patch.object(agent, "_execution_deadline", return_value=1800), \
             mock.patch.object(agent, "_time_reserve_seconds", return_value=900), \
             mock.patch.object(agent.time, "time", return_value=1000), \
             mock.patch.object(agent, "save_checkpoint") as checkpoint, \
             mock.patch.object(agent.urllib.request, "urlopen", side_effect=error), \
             mock.patch.object(agent.time, "sleep") as sleep:
            with self.assertRaises(agent.ProviderBackoffDeferred):
                agent.call_model(
                    [{"role": "system", "content": "s"}, {"role": "user", "content": "task"}], {}
                )
            checkpoint.assert_called_once()
            sleep.assert_not_called()

    def test_event_journal_is_bounded_and_rejects_symlinks(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            journal = root / "events.jsonl"
            journal.write_bytes(b"x" * durable_state.MAX_EVENT_LOG_BYTES)
            with self.assertRaisesRegex(ValueError, "retention limit"):
                durable_state.append_jsonl(journal, {"kind": "test"})
            link = root / "events-link.jsonl"
            link.symlink_to(journal)
            with self.assertRaisesRegex(ValueError, "symlinks"):
                durable_state.append_jsonl(link, {"kind": "test"})

    def test_checkpoint_rejects_non_finite_tool_arguments(self) -> None:
        messages = [
            {"role": "system", "content": "s"},
            {"role": "user", "content": "task"},
            {"role": "assistant", "tool_calls": [
                {"id": "call", "function": {"name": "read_file", "arguments": '{"path":NaN}'}}
            ]},
            {"role": "tool", "tool_call_id": "call", "content": "{}"},
        ]
        with self.assertRaisesRegex(ValueError, "invalid tool-call JSON"):
            durable_state.validate_checkpoint(
                {"version": 1, "messages": messages, "report": {}}, 1
            )

    def test_error_detail_parser_handles_deeply_nested_json(self) -> None:
        body = "[" * 1500 + "0" + "]" * 1500
        detail = durable_state.extract_provider_error_detail(body)
        self.assertEqual(detail, "Provider returned an unstructured error response")

    def test_error_detail_redacts_more_secret_families(self) -> None:
        stripe_fixture = "sk_" + "live_" + "12345678901234567890"
        github_fixture = "ghs_" + "12345678901234567890"
        aws_fixture = "AKIA" + "1234567890ABCDEF"
        discord_fixture = "mfa." + "abcdefghijklmnopqrstuvwx"
        secrets = [
            "key=private-value-123",
            stripe_fixture,
            github_fixture,
            aws_fixture,
            discord_fixture,
        ]
        detail = durable_state.extract_provider_error_detail(
            json.dumps({"message": " ".join(secrets)})
        )
        for secret in secrets:
            with self.subTest(secret=secret):
                self.assertNotIn(secret, detail)

    def test_checkpoint_rejects_malformed_tool_and_retry_diagnostics(self) -> None:
        messages = [{"role": "system", "content": "s"}, {"role": "user", "content": "task"}]
        bad_history = {
            "version": 1, "messages": messages,
            "report": {"tool_history": [{"tool": "read_file", "success": True, "input": {"path": ["bad"]}}]},
        }
        with self.assertRaisesRegex(ValueError, "tool history entry"):
            durable_state.validate_checkpoint(bad_history, 1)
        bad_retry = {
            "version": 1, "messages": messages,
            "report": {"provider_retry": {"delay_seconds": float("nan"), "not_before_utc": "bad"}},
        }
        with self.assertRaisesRegex(ValueError, "provider retry state is invalid"):
            durable_state.validate_checkpoint(bad_retry, 1)

    def test_checkpoint_total_size_is_bounded_before_write(self) -> None:
        messages = [{"role": "system", "content": "s"}]
        messages.extend({"role": "user", "content": "x" * 1_300_000} for _ in range(4))
        with self.assertRaisesRegex(ValueError, "5 MiB total size limit"):
            durable_state.validate_checkpoint(
                {"version": 1, "messages": messages, "report": {}}, 1
            )

    def test_provider_rejects_non_function_tool_call_type(self) -> None:
        payload = json.dumps({"success": True, "result": {"choices": [{
            "message": {"role": "assistant", "content": None, "tool_calls": [
                {"id": "call", "type": "custom", "function": {
                    "name": "read_file", "arguments": "{}"
                }}
            ]}
        }]}}).encode()
        class FakeResponse:
            headers = Message()
            def __enter__(self): return self
            def __exit__(self, *_args): return False
            def read(self, _limit): return payload
        with mock.patch.object(agent, "load_usage_ledger"), \
             mock.patch.object(agent, "compact_messages", return_value=[]), \
             mock.patch.object(agent, "completion_budget", return_value=64), \
             mock.patch.object(agent, "save_checkpoint") as checkpoint, \
             mock.patch.object(agent.urllib.request, "urlopen", return_value=FakeResponse()):
            with self.assertRaisesRegex(RuntimeError, "tool call structure or ID is invalid"):
                agent.call_model(
                    [{"role": "system", "content": "s"}, {"role": "user", "content": "task"}], {}
                )
            checkpoint.assert_called_once()

if __name__ == "__main__":
    unittest.main()


class ProviderFailoverConfirmationTests(unittest.TestCase):
    def test_unconfirmed_quota_exception_does_not_exhaust_the_account_pool(self) -> None:
        original_accounts = agent.PROVIDER_ACCOUNTS
        original_account, original_token = agent.ACCOUNT, agent.TOKEN
        original_usage = dict(agent.TOKEN_USAGE)
        accounts = [
            agent.ProviderAccount("account-one", "token-one"),
            agent.ProviderAccount("account-two", "token-two"),
        ]
        try:
            agent.PROVIDER_ACCOUNTS = accounts
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update({"provider_quota_exhausted_accounts": []})
            report: dict = {}
            with mock.patch.object(agent, "load_usage_ledger"), \
                 mock.patch.object(agent, "save_usage_ledger"), \
                 mock.patch.object(agent, "_call_model_single", side_effect=agent.QuotaExhausted("unconfirmed")) as call:
                with self.assertRaisesRegex(RuntimeError, "without a persisted account-specific quota confirmation"):
                    agent.call_model([{"role": "user", "content": "test"}], report)
            self.assertEqual(call.call_count, 1)
            self.assertFalse(agent.TOKEN_USAGE.get("provider_quota_exhausted", False))
            self.assertEqual(report["provider_account"]["confirmed_exhausted_accounts"], 0)
        finally:
            agent.PROVIDER_ACCOUNTS = original_accounts
            agent.ACCOUNT, agent.TOKEN = original_account, original_token
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update(original_usage)

    def test_pool_exhaustion_requires_confirmation_for_every_configured_account(self) -> None:
        original_accounts = agent.PROVIDER_ACCOUNTS
        original_account, original_token = agent.ACCOUNT, agent.TOKEN
        original_usage = dict(agent.TOKEN_USAGE)
        accounts = [
            agent.ProviderAccount("account-one", "token-one"),
            agent.ProviderAccount("account-two", "token-two"),
        ]
        def confirmed_quota(_messages, _report):
            exhausted = agent.TOKEN_USAGE.setdefault("provider_quota_exhausted_accounts", [])
            if agent.ACCOUNT not in exhausted:
                exhausted.append(agent.ACCOUNT)
            raise agent.QuotaExhausted("confirmed daily quota")
        try:
            agent.PROVIDER_ACCOUNTS = accounts
            # Match the first configured credential so call_model exercises the
            # full two-account pool rather than its legacy single-account override.
            agent.ACCOUNT, agent.TOKEN = "account-one", "token-one"
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update({"provider_quota_exhausted_accounts": []})
            with mock.patch.object(agent, "load_usage_ledger"), \
                 mock.patch.object(agent, "save_usage_ledger"), \
                 mock.patch.object(agent, "_call_model_single", side_effect=confirmed_quota):
                with self.assertRaisesRegex(agent.QuotaExhausted, "returned confirmed quota exhaustion"):
                    agent.call_model([{"role": "user", "content": "test"}], {})
            self.assertEqual(set(agent.TOKEN_USAGE["provider_quota_exhausted_accounts"]),
                             {"account-one", "account-two"})
            self.assertTrue(agent.TOKEN_USAGE["provider_quota_exhausted"])
        finally:
            agent.PROVIDER_ACCOUNTS = original_accounts
            agent.ACCOUNT, agent.TOKEN = original_account, original_token
            agent.TOKEN_USAGE.clear()
            agent.TOKEN_USAGE.update(original_usage)
