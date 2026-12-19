# Cloud Autopilot context and quota discipline

NERITH sends the Cloudflare Workers AI model the current working conversation on each inference. Context management therefore matters even when the agent's local checkpoint is durable.

## Safety invariants

- The complete conversation remains in the checkpoint. Request compaction creates a separate list and never mutates the durable history.
- The system message and original task remain pinned.
- History compaction keeps recent complete tool-call cycles and includes a compact progress record with the engineering plan, changed files, successful checks and phase.
- Exact duplicate tool outputs are collapsed only when the same complete UTF-8 payload also remains later in the same request. The latest copy remains verbatim; earlier copies become digest-bearing markers.
- Near-duplicates, non-tool messages and short outputs are not rewritten. No code or log is semantically summarized; an exact duplicate payload may be stubbed only when its full identical copy remains later in the same request.
- No model call, embedding call, paid provider, alternate model or external compression service is introduced.
- The 80,000-character target triggers history compaction; it never truncates an individual live tool result. If the newest retained cycle alone exceeds the target, that cycle remains intact.

## Measurement

Each inference records message counts, serialized character counts, exact duplicate count and bytes saved under `report.context_optimization`. Cloudflare-reported prompt/completion token usage remains the authoritative token measurement when present; the existing byte-based estimate is only a fallback.

Character savings are not advertised as equivalent neuron savings. Actual neuron impact must be measured from provider usage across comparable engineering tasks, and correctness must be checked by the existing tests and review process.

## Why the optimizer is deliberately conservative

The agent reads source files, build output and test failures. A lossy summary can silently remove the one line that explains a failure. Exact duplicate collapse has a much smaller correctness surface: the full identical result is still present in the request. Older non-duplicate history is omitted only from the model request; it remains in the checkpoint and can be re-read from the repository when needed.
