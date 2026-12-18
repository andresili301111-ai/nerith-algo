# NERITH Code Editor — IDE architecture

## Direction

NERITH keeps its existing React + TypeScript + Vite + Tauri 2 stack and visual design. The editor is being expanded into a native desktop IDE, not replaced with a browser-only mock or a branded VS Code source fork.

## Open-source research

The implementation plan was benchmarked against permissively licensed projects:

- [Lyceum](https://github.com/jake-w-liu/Lyceum) — MIT. Closest architectural match: Tauri 2, React, Monaco, PTY terminal, run profiles, generic LSP client, command/keybinding registries and native settings.
- [DCode](https://github.com/pythias/dcode) — MIT. Useful reference for a focused Tauri + React + Monaco + portable-PTY desktop integration.
- [DSCode](https://github.com/dmwarenet/dscode) — MIT. Reference for modular LSP, DAP, terminal and extension-host boundaries. Its Svelte frontend and broader runtime are not drop-in compatible with NERITH.
- [Monaco Editor](https://github.com/microsoft/monaco-editor) — MIT. Existing editor engine; Monaco is the VS Code editor component, not the complete VS Code workbench.

No third-party application source is copied in this initial native workspace layer. Its API boundaries and safety approach are implemented for NERITH's existing codebase. Any later source reuse must retain the upstream license and notices.

## Native workspace boundary

The Rust backend owns workspace filesystem access. The user selects a folder through the native dialog; subsequent commands operate on workspace-relative paths only. Absolute paths, parent traversal, out-of-root canonical paths, symlink entries, oversized files and ignored build/dependency folders are rejected or skipped.

Current native workspace commands:

- open and restore the selected workspace for the current app session
- list project files and directories
- read and atomically save UTF-8 text files
- create files and directories
- rename and delete workspace entries
- bounded literal text search

Limits are intentionally conservative: 2 MiB per editor file, 1 MiB per searched file, 5,000 scanned files and 2,000 search matches.

## Execution and trust boundary

A future integrated terminal and debugger will run local processes with the operating-system privileges of the signed-in user. They are not a security sandbox. Before enabling arbitrary process execution, NERITH must add explicit user confirmation, workspace-scoped working directories, environment-variable controls, process lifecycle management, clear trust warnings and platform-specific testing. Never expose a local PTY through the web preview or a network endpoint.

Language servers and extensions also execute local programs and require separate trust and lifecycle controls.

## Delivery sequence

1. Native project explorer, file operations, tabs, save/recovery and workspace search.
2. Integrated PTY terminal and process/task runner.
3. Generic LSP client, language-server profiles and diagnostics.
4. Git source control and diff workflows.
5. DAP debugger, breakpoints and launch configurations.
6. Settings, workspace restoration, previews, extension boundary and performance/security audit.

A feature is not complete merely because its panel renders. Each action needs an implementation, failure handling and regression tests.
