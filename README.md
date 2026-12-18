# NERITH ALGO

**A desktop-first platform for creating, importing, testing, running, protecting, and managing trading systems.**

> Status: foundation scaffold. The current dashboard is a UI prototype with clearly labelled sample data. No exchange is connected and no real orders can be placed.

## Stack

- Tauri 2 + Rust — native desktop shell and future local execution services.
- React 19 + TypeScript + Vite — desktop UI and development preview.
- Recharts — portfolio and performance visualisations.
- Lucide React — interface icons.
- Zustand — planned application state layer; add stores as real modules are implemented.
- Playwright — browser-level regression tests.

## Run in GitHub Codespaces

```bash
npm install
npm run dev
```

Open forwarded port **5173** to preview the interface.

## Local validation

```bash
npm run build
npx playwright install chromium
npm run test:e2e
npm run check:bundle
npm audit --audit-level=high
```

## Automated engineering

GitHub Actions runs the production build, Chromium smoke tests and compressed
asset-size budget on pull requests and pushes to `main`. Test evidence and the
production build are retained as workflow artifacts.

Additional automation includes:
- Cloudflare Pages preview deployments for pull requests and production deploys from `main`.
- Gitleaks secret scanning and npm vulnerability audits.
- Dependabot updates for npm packages and GitHub Actions.
- Automatically maintained draft release notes.
- A pull request checklist for tests, security, and product-safety disclosures.

See [DEPLOYMENT.md](./DEPLOYMENT.md) for Cloudflare setup and workflow details.

## Desktop build

The Tauri shell is scaffolded in `src-tauri/`. Native packaging is intentionally disabled in the initial Codespaces setup; desktop packaging and platform-specific dependencies will be configured and tested separately for macOS, Windows, and Linux.

## Product principles

- Desktop-first, dark black/grey visual system, restrained density.
- Keep the interface understandable; avoid unnecessary complexity.
- Separate UI, domain logic, exchange adapters, and execution runtime.
- Treat exchange credentials and user secrets as sensitive data.
- Never commit API keys, passwords, private keys, or `.env` files.
- Use minimum exchange API permissions; withdrawal permissions must never be enabled.
- Never claim exchange compatibility until an integration has been implemented and tested.
- Clearly distinguish sample data, paper trading, and live trading.

## Initial structure

```
src/
  App.tsx          # application shell, navigation, first dashboard
  main.tsx         # React entry point
  styles.css       # dark design system
src-tauri/
  src/
    lib.rs         # Tauri application entry point
    main.rs        # desktop binary entry point
  capabilities/    # Tauri permission boundaries
  tauri.conf.json  # desktop window and build configuration
tests/             # Playwright browser smoke tests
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


## Code Editor (in development)

- **Python editor:** CodeMirror with Python language highlighting, line numbers, bracket matching, and local file organization.
- **Local storage:** editor files are saved in the current browser profile on the current device.
- **Safe mode:** user code is not executed and cannot access exchange credentials or place orders.
- **Limitations:** the basic check only checks delimiters and quoted strings; it is not a full Python parser or runtime. Files are not yet connected to Backtesting or synced across devices.
