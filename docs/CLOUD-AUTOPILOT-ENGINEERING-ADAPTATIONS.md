# Cloud Autopilot: durable-engine adaptations

This document records the engineering patterns adapted for NERITH Cloud Autopilot.
The implementation remains native to the existing Python runner, Cloudflare
Workers AI endpoint, GitHub Actions workflow, and required repository checks.

## Open-source references

- **Sudarshan Superharness** — MIT License:
  https://github.com/Suraj1235/sudarshan-superharness
  Studied: durable state outside model context, atomic state replacement,
  append-only event history, bounded retry policy, HTTP-date Retry-After
  parsing, checkpoint validation, and completion as an executable gate.
- **Dodo** — MIT License:
  https://github.com/jonnyparris/dodo
  Studied: separating workflow lifecycle from conversational state, persisting
  workflow transitions, and finalizing a repository run only after branch
  verification and CI results.
- **LangChain Open SWE**:
  https://github.com/langchain-ai/open-swe
  Studied at the architecture level for isolated execution, explicit workflow
  stages, and independent verification. No Open SWE runtime or dependencies
  are introduced by this change.

The new `durable_state.py` primitives are an independent implementation,
not a wholesale copy of third-party source. The links above document the
inspiration and source review. The source repositories' MIT notices remain
available in their original repositories.

## Changes in NERITH

### 1. Action-level durability

Previously, the agent persisted its transcript at quota, time, turn, or
tool-loop boundaries. It now writes a validated checkpoint after every
completed tool transition, before asking the model for its next action.
This reduces the amount of work lost if the runner exits between model turns.

### 2. Atomic state replacement

Checkpoint and usage-ledger writes use a same-directory temporary file,
flush and file `fsync`, atomic replacement, and best-effort directory
`fsync`. Readers therefore see either the prior complete JSON document or
the new complete document, rather than a partially written file.

### 3. Append-only event journal

Every checkpoint transition appends a compact JSONL lifecycle record and
flushes it to disk. The workflow carries this journal in the resumable
checkpoint artifact, so the event history survives a new GitHub Actions
runner. Completed runs also publish a separate short-retention event artifact
for post-run diagnosis. The journal contains operational metadata, not prompts,
credentials, or raw tool output.

### 4. Cross-session failure circuit breaker

The fingerprint of the last failed tool call and its consecutive-failure
count are now stored in the checkpoint report. A restart no longer resets
the identical-error detector, so the same failing action cannot be retried
indefinitely by repeatedly resuming the workflow.

### 5. Provider-aware retry semantics

The Cloudflare adapter now accepts both delta-seconds and HTTP-date forms of
`Retry-After`. Short waits are honored directly; if the provider requests more
than five minutes, the agent checkpoints and defers the next inference rather
than retrying early or occupying the runner. When the provider does not supply
a valid value, bounded exponential backoff is used. Daily quota classification
remains separate from temporary HTTP 429 rate limiting. The model and provider
are unchanged.

### 6. Exact-match source editing

The agent now has an `edit_file` tool for localized changes. It requires the exact
source SHA-256, a non-empty old-text span, and an expected replacement count.
Zero or ambiguous matches are rejected. The edit then passes through the same
path, secret, size, compare-before-write, and atomic replacement protections as
whole-file writes. This reduces unnecessary full-file rewrites and helps keep
model output smaller without weakening write validation.

### 7. Dependency-aware engineering plan

Adapted from the explicit task graph in Sudarshan's `autonomous_engine.py` and
the durable goal-state separation in Dodo's `goal-state-store.ts`, NERITH now
stores a bounded plan in the checkpoint/report. Each task has a stable ID,
acceptance-oriented description, status and dependency list. The validator
rejects duplicate IDs, unknown dependencies, cycles, multiple active tasks,
premature task starts, new tasks marked complete at creation, skipped
pending-to-done transitions, rewrites/removals of committed tasks and invalid
status regressions. After source changes,
`finish` is blocked until every planned task is marked done.
This is a model-independent consistency gate; it complements rather than
replaces code tests and the existing doctor/diff gate.

### 8. Explicit lifecycle state machine and completion gate

The agent now records validated phase transitions across planning, discovery,
implementation, verification, repair, blocked, and completed states. The phase
and bounded transition history are included in each checkpoint and journal
entry. Tool outcomes move the run forward; read-only investigation does not
regress an implementation or verification phase.

The model cannot call `finish` after source changes until both operator-required
checks (`doctor` and `diff`) have succeeded for the current change set. A new
write invalidates the current-change check set, so stale green checks cannot
authorize completion. The outer workflow still independently validates the
report and runs its own final checks.

### 9. Strict resume validation

Checkpoint structure is validated before resuming. Unsupported versions,
invalid message entries, missing system context, and malformed report state
fail closed rather than being silently repaired or interpreted as an empty
conversation.

## Deliberately unchanged

- Model: `@cf/zai-org/glm-4.7-flash`.
- Provider: Cloudflare Workers AI.
- Existing turn, tool, file, context, write, and workflow time limits.
- Existing security scanner, permitted source roots, compare-before-write,
  and secret protections.
- Existing GitHub Actions CI, security checks, native IDE checks,
  desktop installer checks, and Squash-and-merge-only process.
- No automatic merge, no direct push to `main`, no paid fallback provider.

## Verification

The regression suite covers numeric and HTTP-date retry headers, invalid
headers, retry caps, atomic JSON state, append-only events, checkpoint
validation, stable failure fingerprints, lifecycle transitions, non-regressing
phase mapping, dependency-aware plan validation, exact-match edit safety, the finish gate, and the integrated agent checkpoint path. The repository CI remains the authority for the final result.
