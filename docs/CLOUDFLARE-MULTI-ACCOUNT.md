# NERITH Cloudflare AI account pool

The Cloud Autopilot workflow supports **up to nine** numbered Cloudflare Workers AI
credential pairs. Configure them as GitHub Actions repository secrets:

- `CF_ACCOUNT_1_ID` and `CF_ACCOUNT_1_TOKEN`
- `CF_ACCOUNT_2_ID` and `CF_ACCOUNT_2_TOKEN`
- `CF_ACCOUNT_3_ID` and `CF_ACCOUNT_3_TOKEN`
- `CF_ACCOUNT_4_ID` and `CF_ACCOUNT_4_TOKEN`
- `CF_ACCOUNT_5_ID` and `CF_ACCOUNT_5_TOKEN`
- `CF_ACCOUNT_6_ID` and `CF_ACCOUNT_6_TOKEN`
- `CF_ACCOUNT_7_ID` and `CF_ACCOUNT_7_TOKEN`
- `CF_ACCOUNT_8_ID` and `CF_ACCOUNT_8_TOKEN`
- `CF_ACCOUNT_9_ID` and `CF_ACCOUNT_9_TOKEN`

Each configured slot must contain both values. Empty slots are allowed; duplicate
Account IDs and incomplete pairs fail fast before an AI request is sent. Slot 10
is explicitly rejected. Tokens are read only from the Actions environment and
are never written to reports, checkpoints, or logs.

Legacy `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` credentials are no
longer supported. If numbered credentials are absent but legacy secrets remain,
configuration fails with migration guidance instead of silently running a
single-account agent.

The agent switches accounts only after Cloudflare's response confirms
account-specific quota exhaustion. Transient rate limits, authentication errors,
malformed requests, network timeouts, and ambiguous outcomes do not trigger a
credential switch. Exhaustion is tracked per Account ID in the usage ledger.
When every configured account is confirmed exhausted, the agent checkpoints
and stops for the normal resume schedule.

A successful token/model-catalog check does not prove that inference or
failover works on every account. Those are separate runtime behaviours and
must not be reported as verified unless their corresponding tests were run.

Configure and use multiple accounts only where permitted by Cloudflare's
applicable terms and account limits. This feature does not combine or guarantee
separate free quotas.
