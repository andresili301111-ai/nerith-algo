# Repository context builder

Phase 2 adds a bounded, read-only repository inventory and context packager. It is the input-preparation layer for a future model adapter; it does not call an AI provider or execute model output.

## Run

```bash
npm run autonomous:context
node --test scripts/autonomous-engine/context.test.mjs
```

To write a context snapshot, pass an output path outside the scanned repository:

```bash
node scripts/autonomous-engine/context-run.mjs /path/to/repository --output /tmp/nerith-context.json
```

Without `--output`, the JSON snapshot is written to stdout. The output is deterministic except for `generatedAt`.

## Safety and limits

- Read-only scan: source files are never modified.
- Symlinks are not followed; resolved paths are checked to remain inside the repository.
- Known secret files, private-key formats, credential-like content, binary files, generated directories, and unsupported file types are excluded.
- Files and total context are bounded (defaults: 250 files, 48 KiB per file, 384 KiB total).
- Hard limits prevent callers from raising budgets without bound.
- Files that look like they contain credentials are omitted entirely rather than copied into the model context.
- This is defense-in-depth, not a guarantee that every secret format is detected. Do not treat repository context as safe for an external provider until provider data-handling and retention terms are reviewed.
- Context output must be written outside the scanned repository to avoid recursively ingesting its own output.

The inventory includes content hashes for change detection. It does not claim semantic understanding, perform code review, or make edits.
