# NERITH Cloudflare AI account pool

The Cloud Autopilot workflow accepts up to ten optional Cloudflare Workers AI
credential pairs. Add them as GitHub Actions repository secrets:

- `CF_ACCOUNT_1_ID` and `CF_ACCOUNT_1_TOKEN`
- ...
- `CF_ACCOUNT_10_ID` and `CF_ACCOUNT_10_TOKEN`

Each configured slot must contain both values. Empty slots are allowed; duplicate
Account IDs and incomplete pairs fail fast before an AI request is sent. Tokens
are read only from the Actions environment and are never written to reports,
checkpoints, or logs.

The legacy `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` pair remains
supported when no numbered slots are configured. Numbered slots take precedence
when present.

The agent switches accounts only after Cloudflare's response is classified as a
confirmed daily/account quota exhaustion. Ordinary rate limits, authentication
errors, malformed requests, network timeouts, and ambiguous outcomes do not
trigger a credential switch. Quota exhaustion is tracked per Account ID in the
existing usage ledger; once every configured account is exhausted, the agent
checkpoints and exits for the normal resume schedule.

Configure and use multiple accounts only where permitted by Cloudflare's
applicable terms and account limits. This feature does not combine or guarantee
separate free quotas.
