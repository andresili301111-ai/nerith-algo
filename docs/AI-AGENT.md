# NERITH AI engineering agent

## Runtime and provider

The desktop app embeds the Rust components from Goose Open Intelligence Kit (oi-kit), pinned to version 0.1.0-alpha.16. NERITH owns its Tauri integration, session handling, prompt policy, workspace tools and UI.

The first provider is Ollama at http://127.0.0.1:11434. The HTTP client is restricted to loopback HTTP. This keeps inference on the user's machine and avoids API keys, cloud uploads, paid requests and silent provider fallback. Ollama must be installed separately and at least one model must already be downloaded. NERITH does not download models automatically.

## Available tools

- list_files: bounded source-file listing; skips protected paths and symlinks.
- read_file: reads one UTF-8 text file up to 512 KiB and returns its SHA-256.
- write_file: available only when the user explicitly enables file edits for that run. It is limited to 1 MiB, requires an expected SHA-256 for existing files, and uses a temporary file before replacement. New files require an existing parent directory.
- run_check: only fixed allowlisted commands are exposed: frontend build, Playwright tests, Rust tests, Rust check, Rust formatting and git diff --check. No arbitrary shell command or model-supplied arguments are accepted.
- git_diff: read-only preview of tracked changes plus files created during the current run. Protected paths and files containing potential credentials are omitted; the task report includes the filtered diff for user review.

The agent cannot delete files, run arbitrary shell commands, create commits, push branches, change GitHub settings or modify protected directories. The task is limited to 12 model turns. Check execution has a 180-second timeout and returned output is truncated.

## Safety boundary

- File edits are disabled by default and require an explicit per-task user toggle.
- The model sees only the files exposed by the workspace tools; credentials, .env files, secret/token/credential paths, .git, .github, dependency folders and build outputs are excluded.
- File writes are constrained to the canonical selected workspace, reject symlinks and path traversal, and use compare-before-write SHA-256 checks.
- Model output and repository contents are untrusted. Prompt instructions are not a security boundary; the tool implementation is.
- Validation commands are a fixed allowlist, not a general command runner.
- No cloud provider, API key, automatic billing or paid fallback is configured.
- The current run session is in memory; conversation history is not yet persisted between app restarts.
- This is a coding assistant runtime, not an unrestricted autonomous operator. Review the diff and run relevant checks before accepting changes.

## Known limitations in this first integration

- oi-kit is alpha software; the dependency version is pinned and should only be upgraded with API, security and regression review.
- Ollama model quality and speed depend on the user's local hardware and the model they install. NERITH does not claim that every machine can run a coding model.
- The first version uses Ollama only. Cloud providers and direct in-process local inference backends are not enabled.
- Tool approvals are currently represented by the per-run file-edit permission. A per-operation approval queue and persisted sessions are future work.
- The fixed check runner does not provide an OS-level sandbox. Commands are constrained by the allowlist and timeouts, but still execute with the desktop user's permissions. Only run checks in a workspace you trust.

## Local setup

1. Install Ollama from its official distribution.
2. Download a code-capable model that supports tool calling.
3. Start the Ollama service on its default local endpoint.
4. Open a NERITH workspace, select an installed model in the AI Agent section, and run a read-only task first.
5. Enable file edits only when you want the agent to modify files. Review the changed-file report and validation output.

No model download, cloud API setup or account connection is performed by NERITH.
