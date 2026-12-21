# Cloud Autopilot: provider recovery audit

## Scope

This review inspected the Cloud Autopilot implementation in NERITH and the relevant execution, retry, checkpoint, and workflow code in the following public projects. The review was focused on mechanisms applicable to NERITH's single-provider GitHub Actions runtime; it was not a line-by-line audit of every unrelated UI, integration, and application file in these larger repositories.

No third-party source code was copied into NERITH by this change. The implementation remains native Python and preserves the existing Cloudflare Workers AI contract.

## External implementation review

| Project | Relevant source reviewed | Useful engineering lesson | Why its full implementation was not transplanted |
| --- | --- | --- | --- |
| [Grinta](https://github.com/josephsenior/Grinta-Coding-Agent) (MIT) | `backend/inference/retry_mixin.py`, `backend/orchestration/agent/circuit_breaker.py`, retry tests | Classify rate limits by kind (request, token, daily, concurrency), honor provider retry hints, expose retry telemetry, and stop retrying known non-recoverable usage quotas. | Grinta is a local-first multi-provider agent with a broader execution stack. NERITH needs a narrow Cloudflare-specific transport recovery layer, not its full runtime. |
| [AutoHelix](https://github.com/awslabs/AutoHelix) (Apache-2.0) | `src/autohelix/harness.py`, `iteration.py`, `checks.py`, `tests/test_runner.py` | Treat each engineering attempt as a candidate; record rejected attempts; retain changes only after deterministic gates pass; keep iteration evidence separate from the next attempt. | AutoHelix delegates to external coding-agent CLIs and has a different experiment/worktree model. NERITH already has its own guarded tool loop and PR workflow. |
| [EvoAgent](https://github.com/mingbo-yang/EvoAgent) (MIT) | `evoagent/core/react.py`, `core/checkpoint.py`, `models/openai_compatible.py`, checkpoint tests | Atomic checkpoints, crash-safe resume, provider-safe message history, explicit handling of 429/5xx, and parsing both `Retry-After` and reset headers. | Its provider abstraction and agent framework are broader than the fixed Cloudflare endpoint used by NERITH. |
| [DeepCode](https://github.com/aimlapi/DeepCode-aimlapi) | `app_server/protocol/retry.py`, `app_server/state_backup.py`, `core/agent_runtime/runner.py` | Retry policy should be explicit about which operations are safe to replay; interrupted restore should be journaled and resumed rather than silently restarted. | Its retry contract is primarily for idempotent application HTTP methods. Replaying an inference POST blindly can consume additional provider usage and is not safe to treat as an ordinary read retry. |
| [AutoSWE](https://github.com/autonomus-swe/autoswe) | `gateway/openai_compat_provider.py`, `orchestrator/checkpoint.py`, `orchestrator/runner.py`, provider tests | Parse reset timestamps (including millisecond epochs), checkpoint at durable phase boundaries, and distinguish temporary provider failures from terminal task failures. | Its Postgres/Redis/worker/sandbox infrastructure is much heavier than NERITH's GitHub Actions deployment. License/source reuse was not relied on. |
| [Jiffy](https://github.com/Jiffy-Agnet/gateway) | `jobs/execution/agent.py`, project architecture | Queue work for isolated workers and report task lifecycle separately from request intake. | It expects self-hosted Docker, Redis and Celery infrastructure; Telegram is listed as planned rather than current. |
| [AutoPR](https://github.com/nk-droid/AutoPR) | `core/orchestrator/coordinator.py`, `resume.py`, state machine and architecture docs | Persist run transitions and resume from explicit stage boundaries; separate pipeline policy from model execution. | Its Redis, Postgres, Ray and observability stack would add disproportionate operational cost and complexity to NERITH. |
| [Archon](https://github.com/latentsec/archon) | `packages/workflows/src/executor.ts`, `packages/core/src/orchestrator/orchestrator.ts`, DAG loop/retry schemas | Model multi-stage workflows as explicit transitions and make retries/resume visible in run history. | Archon is a broader multi-provider workflow platform, not a small Cloudflare inference runner. |

## NERITH findings

1. **Transient 429 became a terminal agent error.** After four attempts, `call_model` raised a generic `RuntimeError`. The workflow consequently classified a temporary provider rejection as `agent_error`, even when the agent had not received a model response and the account's daily allowance had not been proven exhausted.
2. **Provider evidence was discarded.** The previous error path retained only a generic message. It did not preserve the response body detail or useful rate-limit/request headers needed to distinguish quota, throttling, permission, and upstream conditions.
3. **Resume did not enforce the previous wait.** A checkpoint did not carry a durable not-before timestamp that was checked before the next inference request.
4. **Manual resume was unnecessarily fragile.** A manual workflow dispatch restored state only when the operator supplied a prior run ID, even though the workflow already knew how to locate the latest checkpoint.
5. **New provider regression tests were not included in the workflow test command.** The workflow selected only the original agent test file.
6. **Reset metadata was only partially understood.** Delta-seconds and HTTP-date `Retry-After` values were supported, but common `RateLimit-Reset` / `X-RateLimit-Reset` timestamps were not.

## Changes in this update

- Classify provider failures into daily quota, transient, authentication/permission, and fatal categories. A bare HTTP 429 is treated as transient; it is not reported as daily quota without explicit quota evidence.
- Preserve a small, bounded provider diagnostic history: status, sanitized error detail, attempt number, and an allowlist of non-secret headers such as `Retry-After`, `CF-Ray`, and rate-limit reset/remaining values.
- Discover a configured Workers AI model against each account before inference. Prefer the configured model, then try the documented Qwen 3.8 27B function-calling fallback; select the candidate with the widest verified account pool and pass that exact model to the agent through `GITHUB_ENV`.
- Allow the preferred model to be overridden with the repository Actions variable `NERITH_MODEL`; optional comma-separated `NERITH_MODEL_FALLBACKS` can be supplied to the preflight environment for operator-controlled alternatives. Authorization and other credential headers are never persisted.
- Honor `Retry-After` as seconds or HTTP-date and parse common rate-limit reset values as seconds, epoch seconds, or epoch milliseconds.
- Increase the bounded transient attempt window to five attempts with exponential waits when the provider supplies no hint. If the provider continues refusing requests, or asks for a wait longer than the runner should occupy, save a checkpoint and defer rather than mark the agent as broken.
- Persist `provider_not_before_epoch` before every retry sleep and refuse to issue another inference request before that time, including after a crash or manual resume.
- Defer transient 5xx and transport failures after bounded retries instead of treating them as a completed engineering failure.
- Let a manual workflow dispatch restore a checkpoint from the immediately preceding Cloud Autopilot run when no new task is supplied. This avoids reviving stale artifacts from older runs. An explicit `resume_run_id` remains supported; a non-empty new task starts a fresh run unless a run ID is explicitly supplied.
- Run all `test_cloud_autopilot_*.py` regression suites in the workflow, including the new provider-classification, redaction, reset-header, and deferral tests.

## Preserved constraints and limitations

- Cloudflare Workers AI remains the only inference provider. The model is selected from the account catalog before inference; no model is assumed to exist on every configured account.
- Catalog visibility is a metadata check, not a guarantee of inference entitlement, plan eligibility, or available Neurons. The first actual model request can still be rejected by Cloudflare; that failure must remain checkpointed and must not silently switch to a paid provider.
- No provider switch, paid fallback, alternate account, new runtime dependency, or local neuron cap was introduced.
- Explicit daily quota evidence still stops the run and preserves the checkpoint; it does not retry repeatedly or bypass the provider allowance.
- This update cannot guarantee Cloudflare availability. If the account has actually exhausted its shared daily allowance, a new run will remain blocked until Cloudflare restores capacity. If the 429 is a short-lived request/concurrency limit, the new classification, bounded retry, and enforced resume delay give the next attempt a materially better chance of starting.
- The exact response headers/body from the earlier failed run were not available in its compact report, so the original 429 cannot retrospectively be classified more precisely than the evidence permits.

## Regression evidence from the first post-change observation

The manual Cloud Autopilot run 50517134986 was started from `main` before this recovery change was merged. Its logs show five HTTP 429 responses ending in the old terminal error `Temporary Cloudflare AI rate limit persisted after bounded retries`, with zero completed iterations and no source changes. This run therefore does not exercise the implementation in this pull request. The provider regression tests in `tests/test_cloud_autopilot_provider.py` cover repeated transient 429 responses, checkpointing the not-before timestamp, honoring `Retry-After`, and successful recovery after a short wait. The fix must be merged before a new Autopilot run can validate it end to end.
