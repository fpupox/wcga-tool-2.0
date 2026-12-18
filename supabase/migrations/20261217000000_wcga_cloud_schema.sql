-- WCAG Tool 2.0 cloud schema
-- Mirrors src/db.js (SQLite) for Supabase Postgres with user scoping and RLS.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Profiles (one row per auth user)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  owner_name text not null default '',
  email text,
  phone text,
  avatar text,
  role text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, owner_name)
  values (
    new.id,
    new.email,
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(coalesce(new.email, ''), '@', 1))
  )
  on conflict (id) do update set email = excluded.email;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

grant execute on function public.is_admin() to authenticated;

-- ---------------------------------------------------------------------------
-- Audits
-- ---------------------------------------------------------------------------
create table if not exists public.audits (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  project_key text,
  created_at bigint not null,
  updated_at bigint not null,
  status text not null default 'queued',
  source_type text not null,
  source text not null,
  source_root text,
  project_name text,
  base_url text,
  standard text not null default 'wcag22aa',
  profile text,
  options jsonb not null default '{}'::jsonb,
  progress jsonb not null default '[]'::jsonb,
  summary jsonb,
  error text,
  verification_of text,
  worker_id text,
  started_at bigint,
  completed_at bigint
);

create index if not exists idx_audits_user_created on public.audits(user_id, created_at desc);
create index if not exists idx_audits_status on public.audits(status) where status = 'queued';
create index if not exists idx_audits_project_key on public.audits(user_id, project_key);

-- ---------------------------------------------------------------------------
-- Pages
-- ---------------------------------------------------------------------------
create table if not exists public.pages (
  id text primary key,
  audit_id text not null references public.audits(id) on delete cascade,
  url text not null,
  route text,
  title text,
  viewport text not null default 'desktop',
  width integer,
  height integer,
  screenshot text,
  annotated_screenshot text,
  meta jsonb,
  created_at bigint not null
);

create index if not exists idx_pages_audit on public.pages(audit_id);

-- ---------------------------------------------------------------------------
-- Findings
-- ---------------------------------------------------------------------------
create table if not exists public.findings (
  id text primary key,
  audit_id text not null references public.audits(id) on delete cascade,
  page_id text not null references public.pages(id) on delete cascade,
  layer text not null,
  rule_id text not null,
  impact text,
  severity text not null,
  title text not null,
  description text,
  help_url text,
  wcag jsonb not null default '[]'::jsonb,
  tags jsonb not null default '[]'::jsonb,
  node_count integer not null default 0,
  recipe_id text,
  meta jsonb,
  created_at bigint not null
);

create index if not exists idx_findings_audit on public.findings(audit_id);
create index if not exists idx_findings_rule on public.findings(audit_id, rule_id);
create index if not exists idx_findings_severity on public.findings(audit_id, severity);

-- ---------------------------------------------------------------------------
-- Nodes
-- ---------------------------------------------------------------------------
create table if not exists public.nodes (
  id text primary key,
  finding_id text not null references public.findings(id) on delete cascade,
  page_id text not null references public.pages(id) on delete cascade,
  selector text,
  html text,
  bbox jsonb,
  failure_summary text,
  crop text,
  marker integer,
  created_at bigint not null
);

create index if not exists idx_nodes_finding on public.nodes(finding_id);

-- ---------------------------------------------------------------------------
-- Manual review checks
-- ---------------------------------------------------------------------------
create table if not exists public.manual_checks (
  audit_id text not null references public.audits(id) on delete cascade,
  criterion_id text not null,
  status text not null,
  note text,
  updated_at bigint not null,
  primary key (audit_id, criterion_id)
);

-- ---------------------------------------------------------------------------
-- Proposals / change history
-- ---------------------------------------------------------------------------
create table if not exists public.proposals (
  id text primary key,
  audit_id text not null references public.audits(id) on delete cascade,
  status text not null default 'draft',
  mode text not null,
  summary text,
  patches jsonb not null default '[]'::jsonb,
  snippets jsonb not null default '[]'::jsonb,
  warnings jsonb not null default '[]'::jsonb,
  target jsonb not null default '[]'::jsonb,
  verification_audit_id text references public.audits(id) on delete set null,
  verification jsonb,
  apply jsonb,
  model text,
  created_at bigint not null,
  updated_at bigint not null
);

create index if not exists idx_proposals_audit on public.proposals(audit_id, created_at desc);

-- ---------------------------------------------------------------------------
-- User settings (agent config, preferences)
-- ---------------------------------------------------------------------------
create table if not exists public.settings (
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null,
  value jsonb not null default '{}'::jsonb,
  updated_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  primary key (user_id, key)
);

-- ---------------------------------------------------------------------------
-- Audit event log
-- ---------------------------------------------------------------------------
create table if not exists public.audit_events (
  id text primary key,
  audit_id text not null references public.audits(id) on delete cascade,
  time bigint not null,
  level text not null default 'info',
  message text not null
);

create index if not exists idx_events_audit on public.audit_events(audit_id, time);

-- ---------------------------------------------------------------------------
-- Worker queue helper: claim one queued audit without races
-- ---------------------------------------------------------------------------
create or replace function public.claim_next_audit(p_worker_id text)
returns setof public.audits
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.audits
  set status = 'running',
      worker_id = p_worker_id,
      started_at = (extract(epoch from now()) * 1000)::bigint,
      updated_at = (extract(epoch from now()) * 1000)::bigint,
      error = null
  where id = (
    select id from public.audits
    where status = 'queued'
    order by created_at
    for update skip locked
    limit 1
  )
  returning *;
end;
$$;

revoke all on function public.claim_next_audit(text) from public;
grant execute on function public.claim_next_audit(text) to service_role;

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.audits enable row level security;
alter table public.pages enable row level security;
alter table public.findings enable row level security;
alter table public.nodes enable row level security;
alter table public.manual_checks enable row level security;
alter table public.proposals enable row level security;
alter table public.settings enable row level security;
alter table public.audit_events enable row level security;

drop policy if exists profiles_self_select on public.profiles;
create policy profiles_self_select on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_admin());

drop policy if exists profiles_self_update on public.profiles;
create policy profiles_self_update on public.profiles
  for update to authenticated using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());

drop policy if exists audits_owner_all on public.audits;
create policy audits_owner_all on public.audits
  for all to authenticated
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());

drop policy if exists pages_owner_all on public.pages;
create policy pages_owner_all on public.pages
  for all to authenticated
  using (public.is_admin() or exists (select 1 from public.audits a where a.id = pages.audit_id and a.user_id = auth.uid()))
  with check (public.is_admin() or exists (select 1 from public.audits a where a.id = pages.audit_id and a.user_id = auth.uid()));

drop policy if exists findings_owner_all on public.findings;
create policy findings_owner_all on public.findings
  for all to authenticated
  using (public.is_admin() or exists (select 1 from public.audits a where a.id = findings.audit_id and a.user_id = auth.uid()))
  with check (public.is_admin() or exists (select 1 from public.audits a where a.id = findings.audit_id and a.user_id = auth.uid()));

drop policy if exists nodes_owner_all on public.nodes;
create policy nodes_owner_all on public.nodes
  for all to authenticated
  using (public.is_admin() or exists (
    select 1 from public.findings f
    join public.audits a on a.id = f.audit_id
    where f.id = nodes.finding_id and a.user_id = auth.uid()
  ))
  with check (public.is_admin() or exists (
    select 1 from public.findings f
    join public.audits a on a.id = f.audit_id
    where f.id = nodes.finding_id and a.user_id = auth.uid()
  ));

drop policy if exists manual_checks_owner_all on public.manual_checks;
create policy manual_checks_owner_all on public.manual_checks
  for all to authenticated
  using (public.is_admin() or exists (select 1 from public.audits a where a.id = manual_checks.audit_id and a.user_id = auth.uid()))
  with check (public.is_admin() or exists (select 1 from public.audits a where a.id = manual_checks.audit_id and a.user_id = auth.uid()));

drop policy if exists proposals_owner_all on public.proposals;
create policy proposals_owner_all on public.proposals
  for all to authenticated
  using (public.is_admin() or exists (select 1 from public.audits a where a.id = proposals.audit_id and a.user_id = auth.uid()))
  with check (public.is_admin() or exists (select 1 from public.audits a where a.id = proposals.audit_id and a.user_id = auth.uid()));

drop policy if exists settings_owner_all on public.settings;
create policy settings_owner_all on public.settings
  for all to authenticated
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());

drop policy if exists audit_events_owner_all on public.audit_events;
create policy audit_events_owner_all on public.audit_events
  for all to authenticated
  using (public.is_admin() or exists (select 1 from public.audits a where a.id = audit_events.audit_id and a.user_id = auth.uid()))
  with check (public.is_admin() or exists (select 1 from public.audits a where a.id = audit_events.audit_id and a.user_id = auth.uid()));

-- ---------------------------------------------------------------------------
-- Storage buckets and user-scoped object policies
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('evidence', 'evidence', false, 52428800, null),
  ('sources', 'sources', false, 104857600, null),
  ('reports', 'reports', false, 52428800, null),
  ('project-snapshots', 'project-snapshots', false, 104857600, null)
on conflict (id) do nothing;

drop policy if exists wcga_storage_select on storage.objects;
create policy wcga_storage_select on storage.objects
  for select to authenticated
  using (
    bucket_id in ('evidence', 'sources', 'reports', 'project-snapshots')
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists wcga_storage_insert on storage.objects;
create policy wcga_storage_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id in ('evidence', 'sources', 'reports', 'project-snapshots')
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists wcga_storage_update on storage.objects;
create policy wcga_storage_update on storage.objects
  for update to authenticated
  using (
    bucket_id in ('evidence', 'sources', 'reports', 'project-snapshots')
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id in ('evidence', 'sources', 'reports', 'project-snapshots')
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists wcga_storage_delete on storage.objects;
create policy wcga_storage_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id in ('evidence', 'sources', 'reports', 'project-snapshots')
    and (storage.foldername(name))[1] = auth.uid()::text
  );
