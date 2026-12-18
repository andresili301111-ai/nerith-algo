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