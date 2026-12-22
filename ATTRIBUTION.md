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

The desktop application now includes CCXT-backed public market data and gated account-read endpoints for the four compiled exchanges documented in `docs/INTEGRATIONS-ARCHITECTURE.md`. No real-money order execution, transfers or withdrawals are implemented. Dashboard figures remain clearly marked as sample data.
- Superalgos: https://github.com/Superalgos/Superalgos — Apache-2.0. Reviewed trading-engine, trading-bot and strategy-workspace architecture. Its runtime is tightly coupled to a large Node.js/Electron/Vue system; no source files have been copied into NERITH at this stage.
- Jesse: https://github.com/jesse-ai/jesse — MIT. Reviewed its backtest analytics and risk-metric methodology. NERITH's `analytics.ts` implementation is newly authored TypeScript; no Jesse source code is copied.
- FreqUI: https://github.com/freqtrade/frequi — GPL-3.0. Reviewed backtest result breakdowns and KPI coverage only. No source code or components are incorporated because NERITH is intended to remain proprietary.
- OctoBot: https://github.com/Drakkar-Software/OctoBot — GPL-3.0. Reviewed its strategy, exchange-adapter and backtesting architecture only. No source code is incorporated because of the copyleft obligations and NERITH's proprietary-product direction.
- Freqtrade Desktop: repository URL previously reviewed could not be resolved as a public repository during the current audit; excluded from code reuse until its identity, source and license can be verified.

- Trading Terminal: https://github.com/IliaMerkurev/trading-terminal — MIT. Adapted the public Bybit V5 historical-candle pagination, closed-candle filtering and response-validation approach from `terminal/data.py` and `terminal/live_data.py` into NERITH's independent TypeScript read-only provider. No NautilusTrader runtime, Python service, live socket, paper-execution engine or order-submission code was copied. Original copyright and MIT terms are preserved in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

- CCXT Rust (`ccxt` and `ccxt-pro` crates): https://github.com/ccxt/ccxt — MIT. Integrated as a dependency for Binance, Bybit, OKX and Kraken REST/public WebSocket market-data and account-read methods. The Rust port is documented by its maintainers as work in progress; see `docs/INTEGRATIONS-ARCHITECTURE.md` for the supported surface and limitations.
- `keyring` crate: https://github.com/open-source-cooperative/keyring-rs — MIT OR Apache-2.0. Used with the MIT license option and the native macOS Keychain / Windows Credential Manager backends for API credential storage.
