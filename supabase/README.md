# Supabase setup for WCAG Tool 2.0

The cloud schema lives in:

`supabase/migrations/20261217000000_wcga_cloud_schema.sql`

It creates:

- `profiles` linked to `auth.users` (with the automatic profile trigger)
- `audits`, `pages`, `findings`, `nodes`, `manual_checks`, `proposals`, `settings`, `audit_events`
- Row Level Security policies so authenticated users only see their own audits/data
- `claim_next_audit(worker_id)` queue helper for the audit worker
- Private Storage buckets: `evidence`, `sources`, `reports`, `project-snapshots`
  with per-user folder policies (`<user-id>/...`)

## Apply the migration

Applied to project `ncjfggoctsudysutnjhe` on 2026-12-17. For a fresh project:

1. Restore or create the Supabase project in the Supabase dashboard.
2. Apply the SQL from `supabase/migrations/20261217000000_wcga_cloud_schema.sql`
   using the Supabase SQL editor, `supabase db push`, or the Supabase MCP migration tool.
3. Copy `.env.example` to `.env` (or configure environment variables in Vercel and in the worker host).
4. Use the **publishable/anon key** for the frontend and keep the **service-role key** only in the worker/API environment.
5. Create the admin account after the migration is applied:

```powershell
$env:SUPABASE_URL='https://ncjfggoctsudysutnjhe.supabase.co'
$env:SUPABASE_SERVICE_ROLE_KEY='<service-role-key>'
$env:WCGA_ADMIN_EMAIL='fpupodesign@gmail.com'
$env:WCGA_ADMIN_PASSWORD='<chosen-password>'
node scripts/create-superuser.mjs
```

`profiles.role = 'admin'` grants the account admin RLS access across workspaces.

## Required cloud services

Supabase alone cannot run the audit engine. The hosted deployment needs:

1. **Vercel** — static frontend from `public/` (or `dist/` with the default Vite fallback).
2. **Supabase** — Auth, Postgres, Storage, and optionally Realtime.
3. **Worker/API container** — Node + Playwright/Chromium for auditing and report PDF generation.
   Suggested hosts: Railway, Render, Fly.io, or a small VPS.

The worker should claim jobs through `claim_next_audit()`, write evidence to Storage under
`<user-id>/<audit-id>/...`, and persist findings/progress to the tables above.

For live URLs, the worker scans the public URL. For local projects, support ZIP upload or a
GitHub repository connection; local filesystem paths are not available in a cloud worker.
