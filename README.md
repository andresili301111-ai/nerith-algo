# NERITH ALGO

**A desktop-first platform for creating, importing, testing, running, protecting, and managing trading systems.**

> Status: foundation scaffold. The current dashboard is a UI prototype with clearly labelled sample data. No exchange is connected and no real orders can be placed.

## Stack

- Tauri 2 + Rust — native desktop shell and future local execution services.
- React 19 + TypeScript + Vite — desktop UI and development preview.
- Recharts — portfolio and performance visualisations.
- Lucide React — interface icons.
- Zustand — planned application state layer; add stores as real modules are implemented.

## Run in GitHub Codespaces

```bash
npm install
npm run dev
```

Open forwarded port **5173** to preview the interface.

Check the frontend production build:

```bash
npm run build
```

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
ATTRIBUTION.md     # open-source references and acknowledgements
```

## Next engineering stages

1. Validate the scaffold and create a repeatable build.
2. Extract feature modules and typed domain models.
3. Add local persistence and secure credential storage.
4. Implement strategy import, validation, and versioning.
5. Add a sandboxed paper-trading runtime and deterministic backtesting.
6. Implement exchange adapters one by one, with explicit permission and safety checks.

## Open-source acknowledgements

See [ATTRIBUTION.md](./ATTRIBUTION.md) for projects and licenses reviewed during the initial design. Third-party dependencies retain their respective licenses.
