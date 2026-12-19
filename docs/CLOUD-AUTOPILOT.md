# NERITH Cloud Autopilot

NERITH Cloud Autopilot runs on GitHub-hosted runners and calls Cloudflare Workers AI. It does not use the desktop app, Ollama, a local model, or a computer that must remain powered on.

## Runtime

- Scheduler: GitHub Actions, once daily at 06:17 UTC, plus manual workflow_dispatch.
- Compute: GitHub-hosted Ubuntu runner. Standard runners are free for public repositories.
- Model: Cloudflare Workers AI @cf/zai-org/glm-4.7-flash.
- Inference: Cloudflare Workers AI REST API.
- Output: a new branch and a reviewable pull request only after the agent's bounded changes pass npm run build and git diff --check.
- No automatic merge, paid fallback, third-party model fallback, or automatic billing.

## Free-tier boundary

Cloudflare Workers AI currently includes 10,000 Neurons per day on the Free plan. This is a hard daily quota, not unlimited inference. The selected model is available on Workers Free according to Cloudflare's model availability documentation, but capacity, model availability, rate limits, and quota can change. If the quota is exhausted or the service is unavailable, the run stops; it does not switch to a paid model or plan.

GitHub Actions standard runners are free for public repositories. Scheduled workflows can be delayed and may be disabled by GitHub after 60 days without repository activity. This is a daily scheduled agent, not a continuously running 24/7 process.

## One-time setup

An account owner with authority to manage the Cloudflare and GitHub accounts must:

1. Enable Workers AI on a Cloudflare Free account.
2. Create a Cloudflare API token with only the Workers AI Read permission needed for inference. Keep it private.
3. Copy the Cloudflare Account ID.
4. In the GitHub repository, open Settings → Secrets and variables → Actions → New repository secret.
5. Add these two repository secrets: CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.
6. In Settings → Actions → General, allow GitHub Actions to create pull requests if the repository blocks GITHUB_TOKEN pull-request creation.
7. Open Actions → NERITH Cloud Autopilot → Run workflow for the first run.

Do not put either value in source code, workflow YAML, issue comments, or chat. Do not enable billing or a paid fallback. If an account's age or terms require an adult account holder, a parent or guardian must handle account setup; do not bypass provider age rules.

## Agent safety and scope

The model can list and read bounded UTF-8 files and create or compare-and-replace files only under src/, tests/, and docs/. It cannot access .github, .env, credentials, keys, dependencies, build output, the Git directory, or the Rust/Tauri backend. Existing-file writes require the exact SHA-256 from the read tool.

The model has no shell, arbitrary network, git, or GitHub tool. It can request only two fixed checks: npm run build and git diff --check. The workflow runs those checks again before publishing a branch. It cannot modify its own runner or any workflow, package manifests, dependencies, secrets, branch protection, or release configuration. It cannot merge its own PR.

This is deliberately a limited first cloud-autonomy stage. It is not a guarantee of perfect code, unlimited work, or continuous operation. Every proposed change remains subject to the repository's required CI checks and review.

## Data handling

Repository source files selected by the agent are sent to Cloudflare Workers AI for inference. Secret-like content is excluded with path rules and defensive content checks, but automated secret detection is not perfect. Do not store credentials or personal data in source files. Cloudflare identifies this model as zero-data-retention; review the current provider terms before using private or sensitive code.
