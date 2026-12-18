# NERITH Code Editor — IDE architecture

## Direction

NERITH keeps its existing React + TypeScript + Vite + Tauri 2 stack and visual design. The editor is being expanded into a native desktop IDE, not replaced with a browser-only mock or a branded VS Code source fork.

## Open-source research

The implementation plan was benchmarked against permissively licensed projects:

- [Lyceum](https://github.com/jake-w-liu/Lyceum) — MIT. Closest architectural match: Tauri 2, React, Monaco, PTY terminal, run profiles, generic LSP client, command/keybinding registries and native settings.
- [DCode](https://github.com/pythias/dcode) — MIT. Useful reference for a focused Tauri + React + Monaco + portable-PTY desktop integration.
- [DSCode](https://github.com/dmwarenet/dscode) — architectural reference for modular LSP, DAP, terminal and extension-host boundaries. Its Svelte frontend and broader runtime are not drop-in compatible with NERITH; no source from it is imported.
- [Monaco Editor](https://github.com/microsoft/monaco-editor) — MIT. Existing editor engine; Monaco is the VS Code editor component, not the complete VS Code workbench.

The native PTY session manager and teardown tracking are adapted from Lyceum under its MIT license; the exact notice is preserved in `docs/THIRD_PARTY_NOTICES.md`. NERITH-specific workspace trust, workspace-root confinement and session limits are added on top. The workspace filesystem layer and React workbench are NERITH implementations rather than a wholesale application-shell replacement.

## Native workspace boundary

The Rust backend owns workspace filesystem access. The user selects a folder through the native dialog; subsequent commands operate on workspace-relative paths only. Absolute paths, parent traversal, out-of-root canonical paths, symlink entries, oversized files and ignored build/dependency folders are rejected or skipped.

Current native workspace commands:

- open and restore the selected workspace for the current app session
- list project files and directories
- read and atomically save UTF-8 text files
- create files and directories
- rename and delete workspace entries
- bounded literal text search

Terminal commands are separate from file operations: create a PTY session, send bounded input, acknowledge parsed output, resize and close a session. Terminal sessions require an explicit trust action and are capped per window.

Limits are intentionally conservative: 2 MiB per editor file, 1 MiB per searched file, 5,000 scanned files and 2,000 search matches.

## Language intelligence boundary

The current editor uses Monaco's built-in TypeScript language service for JavaScript/TypeScript syntax and type diagnostics. This is not a generic LSP implementation and does not launch external language-server processes. Other languages currently receive Monaco language-mode editing only; Python, Rust, Go and other server-backed features remain gated on a separately audited LSP process manager, server installation/discovery, workspace trust, lifecycle cleanup and protocol tests.

The native Source Control panel currently reads Git branch and working-tree status using a fixed, read-only `git status` invocation. It does not stage, unstage, commit, push, pull or rewrite repository history. Git operations that mutate repository state remain a separate milestone.

## Execution and trust boundary

The integrated PTY terminal runs a local shell with the operating-system privileges of the signed-in user. It is not a security sandbox. Starting it requires explicit workspace trust; the backend confines the initial working directory to the selected workspace, caps sessions and input sizes, applies bounded output queues with acknowledgements, and closes child processes when the window or app exits. Never expose a local PTY through the web preview or a network endpoint.

Language servers, task runners, debuggers and extensions will also execute local programs and require separate trust, environment controls and lifecycle handling before they are enabled.

## Delivery sequence

1. Native project explorer, file operations, tabs, save/recovery and workspace search.
2. Trusted local PTY terminal with bounded input/output queues, acknowledgement backpressure and lifecycle cleanup.
3. Monaco TypeScript/JavaScript language service and Problems diagnostics (current incremental milestone).
4. Generic LSP client, language-server profiles and diagnostics for Python/Rust/Go and other supported languages.
5. Task/process runner and run profiles.
6. Git source control staging, unstaging, diffs, commit review and safe local commit workflows (read-only status is available now).
7. DAP debugger, breakpoints and launch configurations.
8. Settings, workspace restoration, previews, extension boundary and performance/security audit.

A feature is not complete merely because its panel renders. Each action needs an implementation, failure handling and regression tests.
