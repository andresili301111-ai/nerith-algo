# Open-source foundations and acknowledgements

NERITH ALGO is an independent project. Its initial application scaffold follows the official Tauri v2 project structure and uses the React + TypeScript + Vite ecosystem.

Reference projects and documentation reviewed during setup:

- Tauri official project generator and framework documentation: https://github.com/tauri-apps/create-tauri-app — MIT / Apache-2.0 where applicable.
- Tauri v2 + React starter patterns: https://github.com/code-chimp/tauri2-react-starter — BSD-3-Clause. Reviewed as an architectural reference; its source files were not copied wholesale.
- Open-source fintech dashboard patterns: https://github.com/Viprasol/react-fintech-dashboard — MIT. Reviewed for dashboard information architecture; its source files were not copied wholesale.
- QuantNova: https://github.com/yashvardhancse/QuantNova — MIT. Reviewed for quantitative strategy and indicator architecture; no source files copied into NERITH in this stage.
- React Flow (`@xyflow/react`): https://github.com/xyflow/xyflow — MIT. Integrated as the visual strategy graph editor.
- Papa Parse: https://github.com/mholt/PapaParse — MIT. Integrated for CSV candle import and trade export.
- BacktestJS: https://github.com/backtestjs/framework — Apache-2.0. Reviewed as a reference for candle/strategy/result workflows; not embedded because its documented persistence and runtime rely on Prisma/SQLite and Node-specific facilities that do not directly fit the browser preview.
- OpenAlgo: https://github.com/marketcalls/openalgo — AGPL-3.0. Reviewed only; source code is not incorporated due to its copyleft obligations and our proprietary-product direction.
- Recharts: https://github.com/recharts/recharts — MIT.
- Lucide: https://github.com/lucide-icons/lucide — ISC.
- Lyceum: https://github.com/jake-w-liu/Lyceum — MIT. Adapted the Monaco editor worker initialization and editor lifecycle approach for NERITH's local Code Editor. The Lyceum terminal, process execution, LSP, filesystem backend, previews and workspace permissions were not incorporated. Monaco Editor: https://github.com/microsoft/monaco-editor — MIT.

Third-party dependencies retain their respective licenses. This file is an acknowledgement, not a substitute for preserving license and copyright notices when third-party source code is incorporated in the future.

No live exchange integration, real account balance, order execution, or trading result is implemented in this foundation. Dashboard figures are clearly marked as sample data.
- Superalgos: https://github.com/Superalgos/Superalgos — Apache-2.0. Reviewed trading-engine, trading-bot and strategy-workspace architecture. Its runtime is tightly coupled to a large Node.js/Electron/Vue system; no source files have been copied into NERITH at this stage.
- Jesse: https://github.com/jesse-ai/jesse — MIT. Reviewed its backtest analytics and risk-metric methodology. NERITH's `analytics.ts` implementation is newly authored TypeScript; no Jesse source code is copied.
- FreqUI: https://github.com/freqtrade/frequi — GPL-3.0. Reviewed backtest result breakdowns and KPI coverage only. No source code or components are incorporated because NERITH is intended to remain proprietary.
- OctoBot: https://github.com/Drakkar-Software/OctoBot — GPL-3.0. Reviewed its strategy, exchange-adapter and backtesting architecture only. No source code is incorporated because of the copyleft obligations and NERITH's proprietary-product direction.
- Freqtrade Desktop: repository URL previously reviewed could not be resolved as a public repository during the current audit; excluded from code reuse until its identity, source and license can be verified.

## Engineering diagnostics and quality tooling

- Fallow: https://github.com/fallow-rs/fallow — MIT. Integrated as a pinned external static-analysis tool for unused code, dependency hygiene, circular imports, duplication, complexity and architecture diagnostics. No Fallow source code is copied into NERITH.
- Arbitre: https://github.com/jdx/arbitre — MIT. Integrated as a pinned external GitHub Actions workflow linter and security-policy checker. No Arbitre source code is copied into NERITH.
- RustSec cargo-audit: https://github.com/RustSec/rustsec — Apache-2.0 OR MIT. Integrated as a pinned external Rust dependency advisory scanner. No source code is copied into NERITH.
- cargo-deny: https://github.com/EmbarkStudios/cargo-deny — MIT OR Apache-2.0. Integrated as a pinned external Rust dependency policy checker. No source code is copied into NERITH.
- Playwright: https://github.com/microsoft/playwright — Apache-2.0. Used for browser regression testing through its published package; no Playwright source code is copied into NERITH.
- Oxlint: https://github.com/oxc-project/oxc — MIT. Integrated as a pinned external JavaScript/TypeScript linter. No Oxlint source code is copied into NERITH.


## Embedded AI engineering agent

- Goose Open Intelligence Kit (oi-kit): https://github.com/aaif-goose/goose — Apache-2.0. NERITH links the published Rust crates `oi-kit-agent`, `oi-kit-provider-types`, and `oi-kit-providers` (pinned to `0.1.0-alpha.16`) for the agent state machine, tool dispatch, provider abstraction, streaming inference and Ollama integration. NERITH supplies its own workspace tools, task policy, Tauri commands, session lifecycle and interface; Goose's desktop UI and unrestricted shell tool are not embedded.
- Aider: https://github.com/Aider-AI/aider — Apache-2.0. Reviewed for the read-map-edit-lint-test-repair workflow. No Aider source code is copied into NERITH.
- mini-SWE-agent: https://github.com/SWE-agent/mini-swe-agent — MIT. Reviewed for a compact, bounded tool-loop design. No mini-SWE-agent source code is copied into NERITH.
