# NERITH ALGO

**A desktop-first platform for creating, importing, running, protecting, and managing trading bots.**

> Project status: early development. Planned features are not considered implemented until they are present, tested, and documented in this repository.

## Development workflow

The repository is the source of truth. Development is planned around GitHub Codespaces, with the option to attach the VS Code desktop app to the same Codespace.

1. Open this repository on GitHub.
2. Select Code → Codespaces → Create codespace on main.
3. Wait for the development container to finish building.
4. Use the Codespaces terminal to install dependencies and run the project once its application scaffold is added.
5. Open the forwarded preview port to inspect the running application.

The development container currently provides Node.js 22 and common VS Code formatting/linting extensions. The actual application stack and run commands will be added with the first application scaffold.

## Product principles

- Desktop-first, with a clear and restrained interface.
- Dark visual system using black and grey tones.
- Keep the interface understandable; avoid unnecessary complexity.
- Treat exchange credentials and user secrets as sensitive data.
- Never commit API keys, passwords, private keys, or .env files.
- Do not claim exchange compatibility until an integration has been implemented and tested.

## Repository structure

The structure will be introduced incrementally as the architecture is confirmed. Avoid adding placeholder modules that do not serve an implemented feature.

## Security

- Store local secrets in ignored .env files or an appropriate OS-backed secret store.
- Use exchange API keys with the minimum permissions required; withdrawal permissions should not be enabled.
- Never paste real credentials into source code, issues, commits, or chat messages.

## Current setup

- [x] Private GitHub repository
- [x] Codespaces development container
- [x] Baseline .gitignore
- [ ] Confirm application architecture and desktop framework
- [ ] Add the first runnable application scaffold
- [ ] Add automated checks and build workflow
