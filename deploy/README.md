# WCAG Tool 2.0 cloud deployment

## Live endpoints

- **Functional app (Oracle + Caddy HTTPS):** https://150-136-123-209.sslip.io
- **Vercel frontend:** https://wcag-audit-daxsoft.vercel.app — proxies `/api/*` and `/evidence/*` to the Oracle API. The previous Vercel alias remains active for compatibility. (The exact name `wcag-audit.vercel.app` is already owned by another Vercel team, so the project uses the DAX team subdomain.)
- **VM:** Oracle Cloud Always Free `VM.Standard.E2.1.Micro` (Ubuntu 24.04, AD-3, 1 GB RAM + 2 GB swap), public IP `150.136.123.209`.
- **SSH:** `ubuntu@150.136.123.209` with the generated key pair.

## What runs on the VM

- `/opt/wcga/app` — Node 24 API, static frontend, audit worker, SQLite data under `/opt/wcga/app/data`.
- `/opt/wcga/wcga.env` — `WCGA_HOST=0.0.0.0`, `WCGA_PORT=4747`, `NODE_ENV=production`.
- `wcga.service` — systemd unit running `node src/server.js` as `ubuntu`.
- `caddy.service` — reverse proxy at `https://150-136-123-209.sslip.io` (`/etc/caddy/Caddyfile`).
- Chromium — Playwright headless shell installed under `/home/ubuntu/.cache/ms-playwright`; discovered automatically by `src/config.js`.
- 2 GB `/swapfile` to support Chromium on the 1 GB Micro.
- iptables + OCI Security List allow inbound TCP 22, 80, 443.

## First-time bootstrap

Run from this repository on the Ubuntu VM (or upload the script and run it):

```bash
bash deploy/oracle-bootstrap.sh
```

The script adds swap, installs Node 24 and Chromium dependencies, clones the app, installs production dependencies, writes systemd + Caddy configs, and starts both services.

## Update the deployed app

```bash
ssh -i <private-key> ubuntu@150.136.123.209 '
  cd /opt/wcga/app &&
  git fetch origin main &&
  git reset --hard origin/main &&
  npm ci --omit=dev --no-audit --no-fund &&
  sudo systemctl restart wcga
'
```

Health checks:

```bash
curl https://150-136-123-209.sslip.io/api/health
curl https://150-136-123-209.sslip.io/api/system/capabilities
```

Logs:

```bash
sudo journalctl -u wcga -f
sudo journalctl -u caddy -f
```

## Later: migrate to Ampere A1

When Oracle frees Ampere capacity, create a `VM.Standard.A1.Flex` instance with the same Ubuntu image and public key, then run `deploy/oracle-bootstrap.sh` with `DOMAIN=<new-ip-with-dashes>.sslip.io`. The app and data directory can be copied or restored separately.

## Supabase

Project: `https://ncjfggoctsudysutnjhe.supabase.co`

Completed:

- Migration `supabase/migrations/20261217000000_wcga_cloud_schema.sql` applied (profiles, audits, pages, findings, nodes, manual checks, proposals, settings, audit events, RLS, `claim_next_audit`, and private Storage buckets).
- Admin account `fpupodesign@gmail.com` created with `profiles.role = 'admin'` via `scripts/create-superuser.mjs`.
- Frontend real email sign-in/sign-up wired to Supabase Auth (`public/config.js` holds the public URL + publishable key; `public/app.js` handles sessions and refresh).
- Oracle API verifies Supabase access tokens, enforces `WCGA_REQUIRE_AUTH=1`, scopes normal users to their own audits/proposals, and gives admins cross-user access.
- `src/cloud-sync.js` mirrors completed audit data (audits, pages, findings, nodes, manual checks, proposals, events) into Supabase Postgres and uploads evidence/source artifacts to the private `evidence` and `sources` Storage buckets. The Oracle SQLite database remains the low-latency working store on the VM; Supabase Postgres/Storage is the cloud system of record for auth, backups, and direct RLS-scoped access.
- Signup email confirmation is disabled in Supabase Auth so new accounts can sign in immediately.

Server-only environment (kept in `/opt/wcga/wcga.env`, never in Git or the frontend):

```env
WCGA_REQUIRE_AUTH=1
SUPABASE_URL=https://ncjfggoctsudysutnjhe.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
```
