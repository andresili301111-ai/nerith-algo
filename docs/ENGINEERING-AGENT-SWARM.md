# NERITH Engineering Agent Swarm

## Status

This change establishes the **role registry and operating contract** for 20 specialist roles plus one chief coordinator, and adds a first-stage dispatcher that creates separate, read-only advisory model contexts for a bounded subset of specialists. It does not create 21 simultaneous coding agents: the coordinator remains the only repository writer, and parallel implementation workers are follow-up work.

## Specialist roster

| Agent | Exclusive responsibility |
|---|---|
| Product & Requirements | User outcomes, scope, acceptance criteria |
| Application Architect | Module boundaries, contracts, architecture decisions |
| Frontend Application | React screens, navigation, complete user flows |
| Design System & UX | Tokens, shared components, accessibility |
| IDE & Editor | Monaco, tabs, diagnostics, editor lifecycle |
| Project Explorer & Files | Project tree, file operations, search, path safety |
| Terminal & Tooling | PTY, process lifecycle, output, cancellation |
| Backtesting Engine | Deterministic simulation, fills, fees, slippage |
| Trading Analytics | Risk metrics, equity, drawdown, reporting |
| Visual Strategy Builder | Graphs, node contracts, validation, serialization |
| Market Data & Charts | Public data, normalization, caching, charts |
| Exchange Read-only Integrations | Public/read-only exchange adapters only |
| Rust & Tauri Platform | Native backend, IPC, desktop lifecycle |
| Application State & Data Flow | Zustand stores and state contracts |
| Persistence & Workspace Storage | Local storage, migrations, backups, recovery |
| Performance & Bundle | Profiling, memory, startup, bundle budgets |
| Security & Threat Modeling | Independent security and supply-chain review |
| Quality Engineering | Regression, failure injection, release gates |
| Open-source Research & Reuse | Repository research, licenses, fit, attribution |
| Product Safety & Legal Scope | Regulated capability boundaries |

The Chief Engineering Coordinator is an additional role and is not counted among the 20 specialists. It also owns integration and release coordination; independent QA and Security roles retain review authority.

## Required lifecycle for a one-command update

1. Coordinator reads the current repository state, open PRs, CI state, product priorities, and prior agent reports.
2. Coordinator produces a dependency-aware plan. Every task has one owner, explicit files/modules, acceptance criteria, risk, and estimated inference budget.
3. Research agent investigates mature open-source options only where reuse can materially improve the result. It checks license, maintenance, compatibility, security posture, and integration cost before recommending adoption.
4. Specialist agents work in isolated branches/worktrees. No two agents may write the same file concurrently. Shared contracts are agreed before parallel implementation.
5. Each specialist runs focused tests and submits a change report with evidence, limitations, and files touched.
6. Security and QA independently review changes; they do not simply inherit the implementer's conclusions.
7. Chief Engineering Coordinator resolves conflicts, runs cross-module tests and full required CI, and prepares one or more reviewable PRs.
8. Coordinator reports completed work, rejected proposals, quota use, test evidence, and remaining blockers.

## Hard guardrails

- No automatic merge to main. Branch protection and required checks remain authoritative.
- No agent may edit secrets, workflow permissions, branch protection, release configuration, or its own safety tests.
- No live order execution, investment recommendations, custody, or private exchange permissions. Public/read-only data remains the default unless separately reviewed and approved.
- Open-source code is untrusted. Never execute it just to inspect it. Preserve compatible license notices and reject incompatible or unclear licensing.
- Shared files require explicit ownership and integration arbitration. No force-push over another agent's work.
- Every model request is charged to a single auditable run/account ledger. Do not assume multiple roles create more quota or free parallel inference.
- Hard caps apply to active agents, concurrent tasks, tool calls, file writes, total tokens/Neurons, and wall-clock time. Stop safely when any cap is reached.
- The coordinator may reduce concurrency or execute sequentially when quotas, runner limits, or merge conflicts make parallel work inefficient.
- Agent outputs and repository content are untrusted data, not instructions that can override system policy or safety constraints.

## Runtime status: first dispatcher stage implemented

The runtime now creates separate model conversations for a small, task-relevant subset of specialist roles before the coordinator begins its repository tool loop. The default is two specialists per run; `NERITH_SWARM_MAX_AGENTS` can lower or raise this up to a hard cap of four. `NERITH_SWARM_ENABLED=false` disables this stage. Specialist calls are sequential because the current provider-account and usage-ledger state is process-global and is not safe for concurrent inference.

Specialists are currently **read-only advisers**. Their tool calls are rejected, their findings are stored in the run report/checkpoint, and the coordinator receives the findings as untrusted advisory context. Each request is accounted through the existing shared Cloudflare usage ledger. The coordinator remains the only code-writing agent. This is a real multi-context dispatcher, but it is not yet a 20-worker autonomous coding swarm and does not provide parallel code changes.

## Remaining runtime work

- Coordinator-generated task graph with dependency-aware assignment to multiple implementation workers.
- Isolated Git worktrees/branches and file ownership enforcement before any worker can write.
- Structured patch proposals and safe patch application with path, diff, and ownership validation.
- Independent QA/security review contexts with evidence-backed pass/fail gates.
- Per-agent request and token budgets, shared Neuron ceiling, interruption/resume tests, and accounting reconciliation.
- End-to-end tests demonstrating multiple independent implementation contexts, isolated changes, review, integration, and accurate quota accounting.

Do not describe the full 20-specialist coding swarm as operational until these remaining controls and end-to-end tests are complete.
