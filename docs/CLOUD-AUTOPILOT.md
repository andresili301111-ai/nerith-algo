# NERITH Cloud Autopilot

NERITH Cloud Autopilot runs on GitHub-hosted runners and calls Cloudflare Workers AI.
It does not use the desktop app, a local model, or a computer that must remain
powered on.

## Runtime

- Trigger: manual GitHub Actions dispatch and a six-hour scheduled recovery check.
- Manual default: `execute` — starts the engineering agent and may consume Cloudflare Workers AI Neurons.
- Optional `preflight`: runs syntax, regression and checkpoint checks only; it does not call model inference.
- Scheduled runs only resume a valid, unconsumed checkpoint. They do not start unrelated maintenance work when no checkpoint exists.
- Compute: GitHub-hosted Ubuntu runner.
- Preferred model: Cloudflare Workers AI `@cf/zai-org/glm-4.7-flash`; the no-inference provider preflight may select a configured, verified fallback model when the preferred model is unavailable.
- Credentials: up to nine numbered `CF_ACCOUNT_1_ID` / `CF_ACCOUNT_1_TOKEN`
  through `CF_ACCOUNT_9_ID` / `CF_ACCOUNT_9_TOKEN` repository secrets.
- Legacy single-account secrets are not supported.
- Output: a reviewable pull request only after the agent's completion gates and
  workflow validation pass. The agent does not merge its own PR.

See `CLOUDFLARE-MULTI-ACCOUNT.md` for credential configuration and the strict
per-account quota failover rules.

## Setup

An account owner with authority to manage the Cloudflare and GitHub accounts
should enable Workers AI, create narrowly scoped API tokens for inference, and
add the numbered account ID/token pairs under GitHub Settings → Secrets and
variables → Actions. Keep all values private; never put them in source code,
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
checkpoint and stops; a later scheduled run can resume it after quota becomes
available. It does not switch to a paid model or enable billing.

Neuron usage written to reports is a computed estimate from token counts, not
an account-level provider invoice. Account usage may be shared outside this
workflow, so the estimate must not be presented as exact billing. Configuring
nine credential pairs does not establish nine additive quotas or confirm that
all nine can complete inference requests.

## Agent execution

The coordinator is the default and only required implementation path. Specialist
workers are disabled by default because they add inference requests and
coordination overhead; they must not be required for a normal engineering task.

The coordinator inspects a bounded amount of repository context, creates a
durable plan, implements directly, runs allowlisted checks, and preserves a
checkpoint when execution is interrupted. Each completed iteration is
validated and committed to an isolated run branch. The workflow opens or updates
a reviewable PR; it never pushes directly to `main` or merges its own PR.

## Agent safety and scope

The coordinator can list and read bounded UTF-8 files and create or
compare-and-replace files only under `src/`, `tests/` and `docs/`. It cannot
access `.github/`, `.env`, credentials, keys, dependencies, build output, the
Git directory, or the Rust/Tauri backend. Existing-file writes require the exact
SHA-256 from the read tool.

The coordinator can request only fixed validation checks: Doctor, frontend
build, Playwright E2E, bundle budget, and diff validation. No arbitrary shell
command is exposed to the model. The workflow performs independent validation
before publishing a branch.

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
