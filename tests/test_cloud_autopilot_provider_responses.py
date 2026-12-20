"""Exercise Cloudflare-shaped HTTP responses without network or Neuron usage."""
import io
import json
import pathlib
import sys
import unittest
import urllib.error
from email.message import Message
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot"))
import agent


class FakeResponse:
    def __init__(self, payload):
        self.headers = Message()
        self._payload = json.dumps(payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, _limit):
        return self._payload


class CloudflareResponseFailoverTests(unittest.TestCase):
    def setUp(self):
        self.original_accounts = agent.PROVIDER_ACCOUNTS
        self.original_account = agent.ACCOUNT
        self.original_token = agent.TOKEN
        self.original_usage = dict(agent.TOKEN_USAGE)
        agent.PROVIDER_ACCOUNTS = [
            agent.ProviderAccount("account-1", "test-token-1"),
            agent.ProviderAccount("account-2", "test-token-2"),
        ]
        agent.ACCOUNT, agent.TOKEN = "account-1", "test-token-1"
        agent.TOKEN_USAGE.clear()
        agent.TOKEN_USAGE.update({
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "estimated_prompt_tokens": 0,
            "estimated_neurons": 0.0,
            "requests": 0,
            "usage_source": "pending",
            "provider_quota_exhausted": False,
            "provider_quota_exhausted_accounts": [],
            "active_provider_account_id": None,
            "request_accounting": [],
        })

    def tearDown(self):
        agent.PROVIDER_ACCOUNTS = self.original_accounts
        agent.ACCOUNT, agent.TOKEN = self.original_account, self.original_token
        agent.TOKEN_USAGE.clear()
        agent.TOKEN_USAGE.update(self.original_usage)

    def _provider_patches(self, urlopen):
        return (
            mock.patch.object(agent, "load_usage_ledger"),
            mock.patch.object(agent, "save_usage_ledger"),
            mock.patch.object(agent, "compact_messages", return_value=[]),
            mock.patch.object(agent, "completion_budget", return_value=64),
            mock.patch.object(agent, "reserve_neuron_usage", return_value=1.0),
            mock.patch.object(agent, "release_neuron_reservation"),
            mock.patch.object(agent, "settle_neuron_usage"),
            mock.patch.object(agent, "save_checkpoint"),
            mock.patch.object(agent.urllib.request, "urlopen", side_effect=urlopen),
        )

    def test_daily_quota_http_429_fails_over_to_next_account(self):
        success = {
            "success": True,
            "result": {
                "choices": [{"message": {"role": "assistant", "content": "continued"},
                             "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 2},
            },
        }

        def cloudflare_response(request, timeout):
            if "/accounts/account-1/" in request.full_url:
                raise urllib.error.HTTPError(
                    request.full_url, 429, "Too Many Requests", Message(),
                    io.BytesIO(b'{"errors":[{"message":"Daily Workers AI limit exceeded"}]}'),
                )
            return FakeResponse(success)

        patches = self._provider_patches(cloudflare_response)
        with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5], patches[6], patches[7], patches[8]:
            result = agent.call_model(
                [{"role": "user", "content": "same task"}], {}
            )

        self.assertEqual(result["content"], "continued")
        self.assertEqual(agent.TOKEN_USAGE["provider_quota_exhausted_accounts"], ["account-1"])
        self.assertEqual(agent.TOKEN_USAGE["active_provider_account_id"], "account-2")

    def test_generic_rate_limit_429_does_not_switch_accounts(self):
        def rate_limited(request, timeout):
            raise urllib.error.HTTPError(
                request.full_url, 429, "Too Many Requests", Message(),
                io.BytesIO(b'{"errors":[{"message":"Rate limit exceeded; try again later"}]}'),
            )

        patches = self._provider_patches(rate_limited)
        from contextlib import ExitStack
        with ExitStack() as stack:
            for patcher in patches:
                stack.enter_context(patcher)
            stack.enter_context(mock.patch.object(agent.time, "sleep"))
            with self.assertRaises(agent.ProviderBackoffDeferred):
                agent.call_model([{"role": "user", "content": "same task"}], {})

        self.assertEqual(agent.TOKEN_USAGE["provider_quota_exhausted_accounts"], [])
        self.assertEqual(agent.ACCOUNT, "account-1")

    def test_authentication_error_does_not_switch_accounts(self):
        def unauthorized(request, timeout):
            raise urllib.error.HTTPError(
                request.full_url, 403, "Forbidden", Message(),
                io.BytesIO(b'{"errors":[{"message":"Invalid API token"}]}'),
            )

        patches = self._provider_patches(unauthorized)
        with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5], patches[6], patches[7], patches[8]:
            with self.assertRaisesRegex(RuntimeError, "authentication_or_permission"):
                agent.call_model([{"role": "user", "content": "same task"}], {})

        self.assertEqual(agent.TOKEN_USAGE["provider_quota_exhausted_accounts"], [])
        self.assertEqual(agent.ACCOUNT, "account-1")


if __name__ == "__main__":
    unittest.main()
