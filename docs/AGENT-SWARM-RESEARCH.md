# NERITH agent-swarm engineering research and adoption record

## Research snapshot

This design was informed by public open-source engineering-agent projects:

- OpenHands / Software Agent SDK (MIT): separates the agent runtime, tools, orchestration, and workspace lifecycle; it supports isolated local or remote/ephemeral workspaces. NERITH adopts the separation of agent reasoning from privileged execution, but does not embed the SDK. https://github.com/OpenHands/software-agent-sdk
- SWE-agent / mini-SWE-agent (MIT): demonstrates task-specific coding loops and a deliberately small tool interface; the SWE-agent maintainers point users toward mini-SWE-agent as the simpler current starting point. NERITH adopts the narrow action surface and explicit task loop, not its shell-based execution model. https://github.com/SWE-agent/SWE-agent
- MetaGPT (MIT): organizes work around typed roles, artifacts, and hand-offs rather than unconstrained group chat. NERITH adopts role ownership, dependencies, and acceptance criteria. https://github.com/FoundationAgents/MetaGPT
- Open SWE (LangChain): demonstrates an issue-to-PR lifecycle with delegated agents, sandboxed execution, review, and CI. It is an architecture reference, not a dependency recommendation. https://github.com/langchain-ai/open-swe

## NERITH adoption decisions

NERITH does not copy or install these frameworks wholesale. The project already has a Cloudflare Workers AI provider contract, a GitHub Actions runtime, guarded repository tools, and a shared usage ledger. Adding another full agent framework or its transitive dependencies would increase dependency, sandbox, model-compatibility, and operational risk.

Adopted design patterns:
1. Role-specific tasks with explicit outputs, acceptance criteria, and stable plan IDs.
2. One accountable owner per file scope; ambiguous overlapping scopes are rejected.
3. Delegated workers do not receive filesystem, shell, GitHub, or credential tools. They receive a small read-only set of source excerpts and return text-only unified diffs.
4. Proposed diffs are parsed and checked against their declared files, task identity, role scope, safe repository roots, file modes, size limits, and cross-worker conflicts before they can be applied.
5. QA and Security receive separate review contexts and must both explicitly approve the complete patch bundle. Any malformed review or finding vetoes application.
6. Only the coordinator applies approved patches with Git's apply --check followed by apply. Failed partial application triggers reverse-apply rollback; an unverified rollback blocks completion.
7. All inference continues through the existing shared Cloudflare account pool and usage ledger. Requests are sequential; nine configured credentials do not prove nine independent quotas, parallel capacity, or inference availability on every account.
8. No automatic merge. The repository's PR and required-check process remains authoritative.

## Current implementation boundary

The repository now has a patch-only worker runtime in scripts/cloud-autopilot/worker_runtime.py, connected to the coordinator through the run_workers tool in agent.py.

- The registry contains 20 specialist roles, but a run selects only one to four relevant roles; the configured default is two. All 20 do not run on every task.
- Worker model contexts are separate, but the worker processes do not have their own operating-system worktrees or sandboxes. They cannot directly inspect or mutate files; they work only from coordinator-supplied source excerpts.
- One active plan milestone can be split into up to four file-disjoint specialist sub-tasks; this preserves the plan's single-in-progress invariant. The coordinator invokes workers sequentially through the existing provider pool. Parallel inference is intentionally disabled while quota accounting and provider selection are process-global.
- Each worker returns one strict JSON patch proposal. The runtime validates actual unified-diff paths and rejects binary patches, renames, deletions, unsafe paths, executable/symlink modes, out-of-scope writes, and conflicts.
- Separate QA and Security model contexts review the complete patch bundle. No patch is applied unless both return a valid approval with no findings.
- The coordinator applies approved patches, records task/review outcomes and usage estimates in the workflow report/checkpoint, then requires repository validation (including Doctor and diff) before completion and PR preparation.
- Workers cannot modify Cloud Autopilot safety tests. Worker patches are bounded to approved text files under src/, tests/, and docs/; native Tauri/Rust backend work is not yet in the permitted worker write roots.
- This is a conservative patch-proposal swarm, not 20 fully autonomous shell agents or parallel sandboxes. The regular coordinator remains available for repository work through its existing guarded tools.

## Remaining milestones before broad production use

- Add a dedicated isolated workspace/sandbox per worker before enabling any worker-side tool execution or parallel mutation.
- Add checkpoint/resume at individual worker and reviewer boundaries, including durable patch artifacts and idempotent application state.
- Add native backend write scopes only after separate path, permission, and build-gate design.
- Run a mocked end-to-end workflow and all applicable Doctor/build/E2E/security gates; then perform a single deliberately bounded live inference smoke test after human approval.
