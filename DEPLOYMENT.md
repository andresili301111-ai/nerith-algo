# Deployment

NERITH ALGO's web interface is a static Vite application. The workflow in
`.github/workflows/deploy.yml` builds `dist/` and publishes it to Cloudflare
Pages. Pull requests receive isolated preview deployments; commits to `main`
publish the production branch.

## One-time Cloudflare setup

1. In the Cloudflare dashboard, open **Workers & Pages** and create a **Pages**
   project named `nerith-algo`.
2. Create an API token with permission to deploy Cloudflare Pages projects
   for the intended account.
3. In the GitHub repository, open **Settings → Secrets and variables → Actions**
   and add these repository secrets:
   - `CLOUDFLARE_API_TOKEN`: the API token value.
   - `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account ID.

Do not put either value in source code, commits, or chat messages. Without
both secrets, builds still run but Cloudflare publishing is skipped.

## Workflows

- `NERITH ALGO CI`: TypeScript/production build, Chromium browser tests,
  compressed asset budget, and build/test artifacts.
- `Deploy NERITH ALGO`: Cloudflare Pages preview deployment for pull requests
  and production deployment for pushes to `main`.
- `Security checks`: Gitleaks repository-history scan and npm vulnerability audit.
- `Draft release notes`: maintains a draft release from merged pull requests.
- Dependabot: weekly npm and GitHub Actions update pull requests.

The Pages workflow logs the generated preview or production URL. A preview is
published on a PR branch such as `pr-12`; it does not replace production.

## Rollback and product limits

Cloudflare Pages retains prior deployments in its dashboard, where a previous
deployment can be promoted if a release needs to be rolled back. This repository
does not perform an automatic rollback: doing so safely requires a production
health-check endpoint and a verified rollback API flow.

The Pages site is the web version of NERITH ALGO, not the native Tauri desktop
installer. The current application still uses demo data; it does not connect
to exchanges or execute trades.
