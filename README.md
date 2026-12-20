# NERITH ALGO

**A native desktop platform for creating, importing, testing, running, protecting, and managing trading systems.**

> Status: development build. The dashboard still contains clearly labelled sample data. Markets can read public Bybit history without credentials; no exchange account is connected and no real orders can be placed.

## Stack

- Tauri 2 + Rust — native desktop shell and local execution services.
- React 19 + TypeScript + Vite — desktop interface.
- Recharts — portfolio and performance visualisations.
- Lucide React — interface icons.
- Zustand — application state layer.
- Playwright — frontend regression tests.

## Run the desktop app

Install Node.js (LTS), Rust stable, and the platform prerequisites listed in the [Tauri prerequisites guide](https://v2.tauri.app/start/prerequisites/).

```bash
npm ci
npm run desktop:dev
```

## Build installers locally

Generate the platform icons from the checked-in 1024×1024 SVG source icon, then build for the current operating system:

```bash
npm ci
npm run desktop:icons
npm run desktop:build
```

- macOS produces a universal `.dmg` installer for Apple Silicon and Intel Macs.
- Windows produces an x64 NSIS `-setup.exe` installer.

The installers are platform-specific. Build macOS packages on macOS and Windows packages on Windows. The GitHub Actions desktop workflow builds both platforms independently and stores the installers as downloadable workflow artifacts.

### Windows WebView2 prerequisite

The NSIS installer uses the WebView2 download bootstrapper when the Microsoft Edge WebView2 Runtime is not already present. The target computer therefore needs an internet connection during that prerequisite installation. The app does not bundle a private Chromium runtime.

### Release readiness

The CI installer build confirms that the packages compile and bundle; it is not a substitute for installing and launching each package on a clean Windows/macOS machine. Before a public release:

- Install and launch the Windows installer on a clean Windows 10/11 machine.
- Install and launch the macOS universal DMG on Apple Silicon and Intel hardware where available.
- Verify workspace open/save, terminal lifecycle, and application restart.
- Configure Windows code signing and Apple Developer ID signing/notarization when release certificates and accounts are available.

Unsigned development artifacts may trigger operating-system security warnings.

## Local validation

```bash
npm ci
npx playwright install chromium
npm run doctor
```

`doctor` runs the TypeScript + frontend build, compressed bundle budget, Playwright regression suite, and npm high/critical vulnerability audit. It does not replace native installer builds or manual desktop testing.

## Automated engineering

GitHub Actions runs frontend validation, Rust workspace checks, and native installer builds for macOS and Windows on pull requests and pushes to `main`.

- macOS artifact: universal `.dmg` (Apple Silicon + Intel).
- Windows artifact: x64 NSIS `-setup.exe`.
- Gitleaks secret scanning and npm vulnerability audits.
- Dependabot updates for npm packages and GitHub Actions.
- Automatically maintained draft release notes.

### Cloud Autopilot

NERITH also has a bounded AI coding cycle that runs on GitHub's `ubuntu-latest` hosted runner. It does not require a Mac, a local computer to remain switched on, or a paid AI fallback.

- Cloudflare Workers AI uses `@cf/zai-org/glm-4.7-flash`; the workflow supports up to nine numbered repository-secret pairs: `CF_ACCOUNT_1_ID` / `CF_ACCOUNT_1_TOKEN` through `CF_ACCOUNT_9_ID` / `CF_ACCOUNT_9_TOKEN`. Legacy single-account secrets are not supported.
- Runs once daily; manual dispatch from **Actions → NERITH Cloud Autopilot → Run workflow** accepts an optional engineering task. The repository owner can also open an issue titled exactly `[NERITH AUTOPILOT RUN]` and put the requested task in its body.
- The agent inspects the codebase, searches and compares relevant public GitHub projects, checks declared licences and activity, and can inspect small source files only from repositories with a GitHub-reported allowlisted permissive license before adapting a pattern.
- It can edit only `src/`, `tests/` and `docs/`. It cannot change workflows, dependencies, lockfiles, Rust/Tauri code, scripts, secrets, or run arbitrary shell commands. If a provider response omits whole-file write content, that tool is disabled for the resumable session and the agent may use a guarded localized edit instead.
- Each run is bounded to 40 model turns, 72 tool calls, 24 project-file read calls (48 attempts), one open-source search, two repository inspections, three open-source source-file reads, eight file writes and 450,000 bytes of total writes.
- Changed code must pass the agent's `npm run doctor` and diff checks, followed by an independent full doctor run in the workflow.
- Successful changes are published as a reviewable pull request. The agent never merges its own PR; repository checks and the established review/merge process remain in force.

The workflow is designed to stay within the free GitHub Actions and Cloudflare Workers AI allowances. Free usage is quota-limited, not guaranteed unlimited: if an allowance or rate limit is reached, the run stops rather than switching to a paid provider. The daily schedule is not a 24/7 coding session. To let the workflow publish its reviewable PRs, repository Settings → Actions → General → Workflow permissions must have **Allow GitHub Actions to create and approve pull requests** enabled. Without that setting, the workflow can push its branch but GitHub blocks PR creation.

## Product principles

- Desktop-first, dark black/grey visual system, restrained density.
- Keep the interface understandable; avoid unnecessary complexity.
- Separate UI, domain logic, exchange adapters, and execution runtime.
- Treat exchange credentials and user secrets as sensitive data.
- Never commit API keys, passwords, private keys, or `.env` files.
- Use minimum exchange API permissions; withdrawal permissions must never be enabled.
- Never claim exchange compatibility until an integration has been implemented and tested.
- Clearly distinguish sample data, simulation and real trading.

## Initial structure

```
src/
  App.tsx          # application shell, navigation, first dashboard
  main.tsx         # entry point
  styles.css       # dark design system
src-tauri/
  src/             # native Rust backend
  capabilities/    # Tauri permission boundaries
  icons/           # source and generated desktop icons
  tauri.conf.json  # desktop window and installer configuration
tests/             # Playwright regression tests
scripts/           # build and bundle validation scripts
ATTRIBUTION.md     # open-source references and acknowledgements
```

## Next engineering stages

1. Extract feature modules and typed domain models.
2. Add local persistence and secure credential storage.
3. Implement strategy import, validation, and versioning.
4. Add a sandboxed paper-trading runtime and deterministic backtesting.
5. Implement exchange adapters one by one, with explicit permission and safety checks.

## Open-source acknowledgements

See [ATTRIBUTION.md](./ATTRIBUTION.md) for projects and licenses reviewed during the initial design. Third-party dependencies retain their respective licenses.

## Strategy Lab 0.2

- **Visual Builder:** React Flow (MIT) provides the node canvas; flow definitions are saved locally. Strategy compilation and execution are not yet enabled.
- **Backtesting:** import OHLC CSV data and run a local SMA crossover simulation with next-candle-open fills, configurable fees and slippage, equity curve, drawdown, win rate, and trade export.
- **CSV format:** required columns are time/date (or timestamp), open, high, low, close; volume is optional.
- **Limitations:** long-only SMA crossover; no funding, taxes, partial fills, market impact, or exchange-specific execution model. This is a research simulation, not live trading.

## Public Markets

The Markets workspace provides a read-only Bybit V5 historical-candle adapter for spot and USDT linear markets. It supports 1m, 5m, 15m, 30m, 1h, 4h and 1d candles, bounded requests up to 5,000 candles, backward pagination, response validation and exclusion of the still-forming candle. No API key or account permission is requested. Historical candles can be exported as CSV for the existing Backtesting workflow.

This is not a live ticker, exchange account integration, paper execution feed or order API. The existing local paper exchange and bot runtime are separate components and are not connected to public market data by this feature.
