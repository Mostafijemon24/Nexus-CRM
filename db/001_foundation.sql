-- Foundation: people, agencies, sub-accounts, contacts, audit log, backups.
-- Every tenant table carries agency_id and account_id, and row level security decides what a connection can see.
-- The server connects as nexus_app, which cannot bypass these rules, and sets app.scope / app.agency / app.account per transaction.
create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

create function app_scope() returns text language sql stable as $$ select coalesce(current_setting('app.scope', true), '') $$;
create function app_agency() returns uuid language sql stable as $$ select nullif(current_setting('app.agency', true), '')::uuid $$;
create function app_account() returns uuid language sql stable as $$ select nullif(current_setting('app.account', true), '')::uuid $$;

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(email)),
  name text not null,
  is_platform boolean not null default false,
  lang text not null default 'en',
  last_login timestamptz,
  created_at timestamptz not null default now());
create unique index users_email on users (email);

-- Kept apart from users so that team lists can never read a password hash.
create table user_secrets (
  user_id uuid primary key references users on delete cascade,
  password_hash text not null,
  totp_enc text,
  totp_on boolean not null default false,
  totp_last bigint not null default 0,
  recovery_hashes text[] not null default '{}');

create table agencies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique check (slug ~ '^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])$'),
  custom_domain text unique check (custom_domain = lower(custom_domain)),
  domain_token text not null default encode(gen_random_bytes(16), 'hex'),
  domain_ok boolean not null default false,
  brand jsonb not null default '{}',
  status text not null default 'Active' check (status in ('Active', 'Suspended')),
  created_at timestamptz not null default now());

create table accounts (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references agencies on delete cascade,
  name text not null,
  profile jsonb not null default '{}',
  timezone text not null default 'UTC',
  status text not null default 'Active' check (status in ('Active', 'Suspended')),
  created_at timestamptz not null default now(),
  unique (id, agency_id));
create index on accounts (agency_id);

-- account_id null = agency role (owner, admin, staff). Otherwise a role inside one sub-account (admin, user).
create table memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  agency_id uuid not null references agencies on delete cascade,
  account_id uuid,
  role text not null,
  only_assigned boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  check ((account_id is null and role in ('owner', 'admin', 'staff')) or (account_id is not null and role in ('admin', 'user'))));
create unique index memberships_one on memberships (user_id, agency_id, coalesce(account_id, '00000000-0000-0000-0000-000000000000'));
create index on memberships (agency_id, account_id);

create table sessions (
  token_hash bytea primary key,
  id uuid not null unique default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  host text not null,
  step text not null default 'ok' check (step in ('ok', 'totp')),
  ip inet, agent text,
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  expires_at timestamptz not null);
create index on sessions (user_id);

-- One table for every link that is sent out: invitations and password resets.
create table links (
  token_hash bytea primary key,
  id uuid not null unique default gen_random_uuid(),
  kind text not null check (kind in ('invite', 'reset')),
  email text not null,
  agency_id uuid references agencies on delete cascade,
  account_id uuid,
  role text, only_assigned boolean not null default false,
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);

create table attempts (key text not null, at timestamptz not null default now());
create index on attempts (key, at);

create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  agency_id uuid, account_id uuid, user_id uuid,
  who text not null default '', action text not null, item text not null default '', ip inet);
create index on audit_log (agency_id, account_id, id desc);

create table settings (key text primary key, value jsonb not null);

create table custom_fields (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,40}$'),
  label text not null,
  type text not null check (type in ('text', 'number', 'date', 'select', 'toggle')),
  options text[] not null default '{}',
  position int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (account_id, key));

create table contacts (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  name text not null,
  email text, phone text, company text, source text,
  tags text[] not null default '{}',
  owner_id uuid references users on delete set null,
  custom jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  search text generated always as (lower(name || ' ' || coalesce(email, '') || ' ' || coalesce(phone, '') || ' ' || coalesce(company, ''))) stored,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (id, account_id));
create index contacts_new on contacts (account_id, created_at desc, id) where deleted_at is null;
create index contacts_name on contacts (account_id, lower(name), id) where deleted_at is null;
create index contacts_email on contacts (account_id, lower(email));
create index contacts_phone on contacts (account_id, (regexp_replace(phone, '\D', '', 'g')));
create index contacts_search on contacts using gin (search gin_trgm_ops);
create index contacts_tags on contacts using gin (tags);

create table notes (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  contact_id uuid not null,
  user_id uuid references users on delete set null,
  body text not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on notes (contact_id, created_at desc);

-- Backups. level: platform = whole system, agency = one agency's own settings, account = one sub-account.
create table backup_settings (
  id uuid primary key default gen_random_uuid(),
  level text not null check (level in ('platform', 'agency', 'account')),
  agency_id uuid references agencies on delete cascade,
  account_id uuid,
  is_on boolean not null default true,
  every_hours int not null default 24 check (every_hours in (1, 12, 24)),
  at_time time not null default '02:10',
  timezone text not null default 'UTC',
  keep_daily int not null default 14, keep_weekly int not null default 8, keep_monthly int not null default 12,
  alert boolean not null default true,
  key_enc text not null,
  next_run timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  check ((level = 'platform' and agency_id is null and account_id is null) or (level = 'agency' and agency_id is not null and account_id is null) or (level = 'account' and account_id is not null)));
create unique index backup_settings_one on backup_settings (level, coalesce(agency_id, '00000000-0000-0000-0000-000000000000'), coalesce(account_id, '00000000-0000-0000-0000-000000000000'));

create table backup_places (
  id uuid primary key default gen_random_uuid(),
  level text not null, agency_id uuid references agencies on delete cascade, account_id uuid,
  kind text not null check (kind in ('Google Drive', 'Amazon S3', 'Cloudflare R2', 'Backblaze B2')),
  label text not null,
  config_enc text not null,
  error text,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);

-- No foreign key on purpose: the copies of a deleted account stay for 30 days, so it can be brought back.
create table backups (
  id uuid primary key default gen_random_uuid(),
  level text not null check (level in ('platform', 'agency', 'account')),
  agency_id uuid, account_id uuid,
  name text not null default '',
  key_enc text not null,
  kind text not null default 'Daily' check (kind in ('Daily', 'By hand', 'Before restore')),
  status text not null default 'Waiting' check (status in ('Waiting', 'Running', 'Completed', 'Failed')),
  size bigint, sha256 text, counts jsonb not null default '{}',
  stored jsonb not null default '[]',
  error text,
  tested_at timestamptz,
  created_at timestamptz not null default now(), finished_at timestamptz);
create index on backups (level, agency_id, account_id, created_at desc);
create index on backups (created_at) where status = 'Waiting';

create table restores (
  id uuid primary key default gen_random_uuid(),
  backup_id uuid not null references backups on delete cascade,
  level text not null, agency_id uuid, account_id uuid,
  mode text not null check (mode in ('missing', 'replace', 'copy', 'test')),
  part text,
  status text not null default 'Waiting' check (status in ('Waiting', 'Running', 'Completed', 'Failed')),
  result jsonb not null default '{}', error text,
  who text not null default '',
  created_at timestamptz not null default now(), finished_at timestamptz);

create function backup_visible(l text, ag uuid, ac uuid) returns boolean language sql stable as $$
  select case app_scope() when 'system' then true when 'platform' then l in ('platform', 'agency')
    when 'agency' then l in ('agency', 'account') and ag = app_agency()
    when 'account' then l = 'account' and ag = app_agency() and ac = app_account() else false end $$;

do $$ declare t text; begin
  foreach t in array array['users','user_secrets','agencies','accounts','memberships','sessions','links','attempts','audit_log','settings','custom_fields','contacts','notes','backup_settings','backup_places','backups','restores'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
  foreach t in array array['custom_fields','contacts','notes'] loop
    execute format($p$create policy tenant on %I using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account())$p$, t);
  end loop;
  foreach t in array array['backup_settings','backup_places','backups','restores'] loop
    execute format('create policy vis on %I using (backup_visible(level, agency_id, account_id))', t);
  end loop;
  foreach t in array array['user_secrets','sessions','attempts'] loop
    execute format($p$create policy auth_only on %I using (app_scope() = 'auth')$p$, t);
  end loop;
end $$;

create policy mem_all on memberships using (app_scope() in ('auth', 'platform') or (agency_id = app_agency() and (app_scope() = 'agency' or (app_scope() = 'account' and account_id = app_account()))));
create policy mem_agency_people on memberships for select using (app_scope() = 'account' and agency_id = app_agency() and account_id is null);
create policy mem_system on memberships for select using (app_scope() = 'system');
create policy users_rw on users using (app_scope() in ('auth', 'platform'));
create policy users_team on users for select using (app_scope() = 'system' or (app_scope() in ('agency', 'account') and exists (select 1 from memberships m where m.user_id = users.id)));
create policy ag_rw on agencies using (app_scope() in ('auth', 'platform') or (app_scope() = 'agency' and id = app_agency()));
create policy ag_read on agencies for select using (app_scope() = 'system' or id = app_agency());
create policy acc_rw on accounts using (app_scope() in ('auth', 'platform') or (agency_id = app_agency() and (app_scope() = 'agency' or (app_scope() = 'account' and id = app_account()))));
create policy acc_read on accounts for select using (app_scope() = 'system');
create policy links_rw on links using (app_scope() in ('auth', 'platform') or (kind = 'invite' and agency_id = app_agency() and (app_scope() = 'agency' or (app_scope() = 'account' and account_id = app_account()))));
create policy audit_add on audit_log for insert with check (app_scope() in ('auth', 'platform', 'system') or agency_id = app_agency());
create policy audit_read on audit_log for select using (app_scope() = 'platform' or (agency_id = app_agency() and (app_scope() = 'agency' or (app_scope() = 'account' and account_id = app_account()))));
create policy set_read on settings for select using (true);
create policy set_write on settings using (app_scope() in ('auth', 'platform'));

grant usage on schema public to nexus_app;
grant select, insert, update, delete on all tables in schema public to nexus_app;
-- The audit log can be added to and read, never changed.
revoke update, delete on audit_log from nexus_app;
