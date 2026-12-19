# NERITH AUTONOMOUS ENGINE

## Phase 1 — Safe orchestration core

The first implementation is deliberately read-only. It validates a task queue, deterministically selects the next eligible task, and emits a machine-readable dry-run report. It does not call an AI provider, modify repository files, execute task-supplied commands, create branches, or open pull requests.

## Run locally or in CI

```bash
node scripts/autonomous-engine/run.mjs
node --test scripts/autonomous-engine/core.test.mjs
```

An optional queue path may be passed as the first argument.

## Task format

Each task must contain only the supported fields:

- `schemaVersion`: currently `1`
- `id`: unique lowercase slug
- `objective`: bounded human-readable goal
- `allowedPaths`: non-empty list of safe POSIX relative paths
- `forbiddenPaths`: list of safe POSIX relative paths
- `acceptanceCriteria`: one or more testable criteria
- `riskLevel`: `low`, `medium`, or `high`
- `maxAttempts`: integer from 1 to 3
- `attemptCount`: integer from 0 to 3, not greater than maxAttempts
- `status`: `queued`, `in_progress`, `blocked`, `done`, or `failed`

Duplicate IDs invalidate the entire queue. Tasks with a non-queued status or exhausted attempts are not selected. Unknown task or queue properties are rejected.

## Safety boundary

- Dry-run is the only supported mode in this phase.
- Task text is data, never executable shell input.
- Path validation rejects absolute paths, parent traversal, backslash separators, and overlapping allow/deny paths (case-insensitive).
- `.git`, `.github`, `node_modules`, `.env`, and `secrets` are protected from being included in allowed paths.
- These path checks validate task declarations; they are not yet a filesystem write sandbox. Any future executor must independently enforce canonical paths, symlink containment, protected-path rules, and forbidden paths at every write.
- No AI provider credentials or secrets are required.
- No workflow permissions are changed by this phase.
- No automatic merge or direct push to `main` is implemented.
- Model output and repository content must be treated as untrusted input in later phases.

## Zero-cost policy

The engine must never enable billing or silently fall back to a paid API or runner. Provider adapters are out of scope until each provider's free quota, terms, age eligibility, data handling, and secret requirements have been verified. If no eligible provider is available, tasks must remain queued.

## Next phases

1. Read-only repository inventory and context packaging.
2. Provider interface and local inference feasibility benchmark on GitHub-hosted runners.
3. Free-tier cloud provider adapters, each with explicit quota and spend guards.
4. Isolated developer execution and patch review.
5. QA, security review, and draft PR creation.

No phase may weaken the repository's existing branch protection or required checks.
