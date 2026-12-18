# Deployment

NERITH ALGO's web interface is a static Vite application. The workflow in
`.github/workflows/deploy.yml` builds `dist/` and publishes it to Cloudflare
Pages whenever a commit reaches `main`.

## One-time Cloudflare setup

1. In the Cloudflare dashboard, open **Workers & Pages** and create a **Pages**
   project named `nerith-algo`.
2. Create an API token with permission to deploy Cloudflare Pages projects
   for the intended account.
3. In the GitHub repository, open **Settings → Secrets and variables → Actions**
   and add these repository secrets:
   - `CLOUDFLARE_API_TOKEN`: the API token value.
   - `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account ID.

Do not put either value in source code, commits, or chat messages.

## Deploy

After the setup above and after changes are merged into `main`, the
**Deploy NERITH ALGO** GitHub Actions workflow builds and deploys the site.
It can also be started manually from the Actions tab with **Run workflow**.

The Pages site is the web preview of NERITH ALGO. It is not the native
Tauri desktop installer, and the current application still uses demo data;
it does not connect to exchanges or execute trades.
