# External architecture audit: NERITH Cloud Autopilot

Audit date: 2026-12-20

This review compares the current NERITH implementation with six public coding-agent
and software-factory projects. It is an architecture review, not a claim that any
third-party system has been proven production-safe for NERITH's Cloudflare quota,
security, or repository constraints.

## Projects reviewed

| Project | Useful design pattern | NERITH decision |
| --- | --- | --- |
| [OpenHands Software Agent SDK](https://github.com/OpenHands/software-agent-sdk) | Explicit boundaries between agent reasoning, typed tools, workspace execution, conversation state, and automation lifecycle; security policy is a first-class concern. | Keep the current Cloudflare/GitHub Actions runtime. Preserve narrow tool contracts and workspace/path boundaries. Do not import the full SDK or its execution server. |
| [Tencent LoopForge](https://github.com/Tencent/LoopForge) | Deterministic workflow definitions, explicit approval gates, executor selection, run history, and isolated execution environments. | Keep GitHub Actions as the deterministic outer workflow and the Python agent as the reasoning engine. Avoid introducing a self-hosted Docker/MySQL platform. |
| [AutoPR](https://github.com/nk-droid/AutoPR) | Separate intake, durable run state, orchestration, QA gates, PR publication, and merge governance. | Preserve the existing checkpoint/report/PR stages. Keep PR publication separate from protected-branch merge authority. Avoid Redis, Ray, and PostgreSQL for this small runner. |
| [SWE-AF](https://github.com/Agent-Field/SWE-AF) | Dependency-aware issue DAGs, bounded coder/QA loops, escalation/replanning, and resumable long-running builds. | Retain the small capped specialist pool and dependency-aware plan. Do not fan out to 20+ paid agents; shared provider accounting is currently sequential by design. |
| [Archon](https://github.com/dcodedtech/Archon-project) | Deterministic workflow stages, explicit dependencies, fresh-context implementation loops, and machine-run validation steps. | Continue enforcing plan/phase transitions and executable checks outside the model. Do not add a second workflow engine beside GitHub Actions. |
| [Repoach](https://github.com/repoachhq/repoach) | Evidence-first review: re-check findings, CI state, and the exact HEAD immediately before merge; agents cannot approve their own work. | Keep the Autopilot PR-only. Human/ChatGPT merge uses GitHub's expected-head-SHA guard after required checks pass. Do not give the agent direct merge authority. |

No third-party source files or runtime dependencies are copied by this audit. Before
any future code-level reuse, inspect the exact pinned revision's license, notices,
dependency licenses, security posture, and compatibility. Architectural similarity
does not grant permission to copy code.

## NERITH implementation already present

The current codebase already contains several patterns that these projects demonstrate:

- durable_state.py: atomic checkpoint writes, append-only event journal, strict
  checkpoint validation, provider error classification, retry timing, and phase
  transitions.
- agent.py: bounded tool and file budgets, source-write progress tracking,
  repeated-error/no-progress circuit breakers, dependency-aware plan validation,
  per-change doctor/diff gates, and checkpoint-after-tool behavior.
- worker_contracts.py and worker_runtime.py: bounded task DAGs, path-scoped
  patch proposals, strict diff parsing, independent QA/Security review, and rollback
  when a patch application fails.
- cloud-autopilot.yml: isolated run branches, constrained source roots, checkpoint
  artifacts, independent final validation, and PR-only delivery.
- Repository protection and CI: the agent cannot push directly to main; protected
  branch changes go through PR checks.

These are real code paths, not merely roadmap items. However, their existence does
not prove successful live inference, real account failover, or every future run.

## Gap found and change made in this branch

Before this change, the Autopilot workflow checked only that numbered Cloudflare
secret pairs were present and complete. The separate manual smoke-test workflow
could verify credentials, but the Autopilot itself could still spend inference
requests before discovering an inactive token or missing Workers AI model access.

This branch adds a no-inference preflight before the agent starts:

1. Validate account ID/token pairs and reject partial, duplicate, or malformed IDs.
2. Verify that each token is active (account token endpoint, with user-token
   verification fallback).
3. Verify access to the exact configured model
   (@cf/zai-org/glm-4.7-flash) through the account model catalog.
4. Write only the IDs of verified accounts to GITHUB_ENV; never write tokens.
5. Filter the provider pool to verified accounts before the first inference call.
6. Fail before model inference if no account passes.

The preflight performs metadata GET requests only. It does not send a model prompt,
does not prove inference POST permission, and does not consume Neurons. A successful
preflight is therefore a stronger startup check, not proof that quota is available
or that the model will accept every future request.

## Remaining risks and limits

1. Live inference and failover remain unproven until an explicitly authorized
   inference probe or real Autopilot run succeeds. The existing failover simulation
   is not a live Cloudflare test.
2. No scheduled auto-resume is configured. Checkpoint recovery is available
   through workflow dispatch; a quota reset does not itself start a new run.
3. Worker inference is sequential. The usage ledger and provider-account state
   are process-global. Parallel inference would race accounting and account rotation.
4. The coordinator module remains large. agent.py is a large single module.
   A future modularization should be behavior-preserving and split by stable
   contracts (provider client, tool execution, orchestration, reporting), with
   focused regression tests at each step.
5. External services can still fail. Cloudflare, GitHub Actions, network
   availability, model-side output limits, and quota resets are outside local code
   guarantees. The correct goal is bounded failure, useful diagnostics, and safe
   recovery—not a promise of zero errors.

## Acceptance checks for this change

- Preflight validates token activity and the exact model catalog entry.
- Invalid accounts are excluded from the provider pool; no valid accounts means
  the run stops before inference.
- Unit tests cover account validation, token fallback, permission denial, model
  mismatch, and secret-free allowlist propagation.
- The normal Autopilot regression suite, Doctor validation, repository CI, and
  security checks must pass before merge.
- No Cloudflare inference probe is run as part of CI.
