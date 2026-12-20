# NERITH Cloud Autopilot

NERITH Cloud Autopilot runs on GitHub-hosted runners and calls Cloudflare Workers AI.
It does not use the desktop app, a local model, or a computer that must remain
powered on.

## Runtime

- Scheduler: GitHub Actions, once daily, plus manual workflow dispatch.
- Compute: GitHub-hosted Ubuntu runner.
- Model: Cloudflare Workers AI `@cf/zai-org/glm-4.7-flash`.
- Credentials: up to nine numbered `CF_ACCOUNT_1_ID` / `CF_ACCOUNT_1_TOKEN`
  through `CF_ACCOUNT_9_ID` / `CF_ACCOUNT_9_TOKEN` repository secrets.
- Legacy single-account secrets are not supported.
- Output: a reviewable pull request only after the agent's completion gates and
  workflow validation pass. The agent does not merge its own PR.

See [CLOUDFLARE-MULTI-ACCOUNT.md](./CLOUDFLARE-MULTI-ACCOUNT.md) for credential
configuration and the strict per-account quota failover rules.

## Setup

An account owner with authority to manage the Cloudflare and GitHub accounts
should enable Workers AI, create narrowly scoped API tokens for inference, and
add the numbered account ID/token pairs under GitHub **Settings → Secrets and
variables → Actions**. Keep all values private; never put them in source code,
workflow YAML, issue comments, or chat. Do not enable billing or a paid fallback.
GitHub Actions must be allowed to create pull requests if repository workflow
permissions otherwise block PR creation. Follow Cloudflare's account age and
terms requirements; do not bypass provider rules.

## Quota and retry behaviour

Cloudflare Workers AI has provider-enforced usage limits. The workflow does not
treat every HTTP 429 as daily quota exhaustion and does not switch accounts for
transient throttling, authentication errors, malformed requests, timeouts, or
ambiguous outcomes. Failover requires account-specific quota confirmation.
When all configured accounts are confirmed exhausted, the agent saves a
checkpoint and stops; it does not switch to a paid model or enable billing.

Neuron usage written to reports is a computed estimate from token counts, not
an account-level provider invoice. Account usage may be shared outside this
workflow, so the estimate must not be presented as exact billing.

## Agent safety and scope

The agent can list and read bounded UTF-8 files and create or compare-and-replace
files only under `src/`, `tests/` and `docs/`. It cannot access `.github/`,
`.env`, credentials, keys, dependencies, build output, the Git directory, or
the Rust/Tauri backend. Existing-file writes require the exact SHA-256 from the
read tool.

The model can request only fixed validation checks: Doctor, frontend build,
Playwright E2E, bundle budget, and diff validation. No arbitrary shell command
is exposed. The workflow performs independent validation before publishing a
branch. The agent cannot modify workflows, package manifests, dependencies,
secrets, branch protection, or release configuration, and cannot merge its PR.

Whole-file writes require non-empty UTF-8 text. If the provider returns a
malformed null/missing write payload, the whole-file write tool is disabled for
the remainder of that resumable session; localized `edit_file` remains
available. If a safe edit cannot be formed from inspected source, the agent
must stop and preserve its checkpoint rather than retrying the same malformed
call indefinitely.

This is a bounded engineering assistant, not a guarantee of perfect code,
unlimited work, or continuous operation. Every proposed change remains subject
to required CI checks and human review.

## Data handling

Repository source files selected by the agent are sent to Cloudflare Workers AI
for inference. Secret-like content is excluded with path rules and defensive
content checks, but automated secret detection is not perfect. Do not store
credentials or personal data in source files. Review the current provider terms
before sending private or sensitive code.
