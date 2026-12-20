# NERITH agent-swarm engineering research and adoption record

## Research snapshot

This design was informed by public open-source engineering-agent projects:

- OpenHands / Software Agent SDK (MIT): separates agent runtime, tool/workspace layer, and orchestration API; supports ephemeral workspaces for independent conversations. Lesson: isolate execution environments rather than letting agents mutate one checkout. https://github.com/OpenHands/software-agent-sdk
- SWE-agent / mini-SWE-agent (MIT): uses a bounded tool interface and task-oriented agent loop to change real repositories. Its maintainers currently recommend mini-SWE-agent for a simpler implementation. Lesson: keep the action surface small, explicit, and testable. https://github.com/SWE-agent/SWE-agent
- MetaGPT (MIT): structures software work as roles, artifacts, and hand-offs rather than free-form group chat. Lesson: require explicit deliverables and acceptance criteria at each stage. https://github.com/FoundationAgents/MetaGPT
- Open SWE (LangChain): demonstrates an asynchronous coding-agent workflow from investigation through implementation, validation, and PR delivery. It is marked active-development and has deployment dependencies, so it is a pattern reference rather than a dependency recommendation. https://github.com/langchain-ai/open-swe

## NERITH adoption decisions

We are not copying or installing these frameworks wholesale. NERITH has a Cloudflare Workers AI provider contract, a GitHub Actions runtime, and an existing usage ledger; adding another full agent framework would increase dependency, sandbox, and model-compatibility risk.

Adopted design patterns:
1. Role-specific tasks with explicit outputs and acceptance criteria.
2. One accountable owner per file scope; overlapping scopes require a dependency/serialization decision.
3. Independent ephemeral workspaces are the target for parallel implementation. Until implemented and tested, workers must not concurrently mutate a shared checkout.
4. Proposed patches are untrusted input and must pass path, size, ownership, and conflict validation before application.
5. QA and Security are independent gates, not self-certification by implementers.
6. All model calls continue through one shared nine-account provider pool and one auditable usage ledger. Nine credentials do not imply nine independent quotas can be combined or that inference is parallel-safe.
7. No automatic merge; branch protection and required CI remain authoritative.

## Current implementation boundary

worker_contracts.py adds fail-closed task-graph, file-scope, patch, and collision validation with unit tests. It is a safety foundation, not a claim that independent coding workers are fully operational. The current dispatcher still runs advisory specialist contexts; the coordinator remains the only production writer until isolated worker execution, patch application, review gates, checkpoint/resume, and end-to-end tests are integrated.

## Next required milestones

- Add a worker execution loop that uses the existing call_model and tool protocol with per-agent scoped tools.
- Persist task graph, worker state, patch artifacts, and account/Neuron usage in resumable checkpoints.
- Add isolated worktrees or per-worker sandboxes; do not simulate isolation with prompt instructions.
- Apply patches only after ownership/path validation and deterministic conflict arbitration.
- Add independent QA/Security review contexts and enforce veto on failed evidence.
- Add no-inference mocked end-to-end tests, then a tightly budgeted live smoke test.
