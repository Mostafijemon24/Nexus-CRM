/* WordPress websites on the own servers of the platform. The websites themselves live with the service in hoster/; here is what the CRM knows about them. */

/* Servers that carry websites. Only the platform sees them. */
create table wh_servers (
  id uuid primary key default gen_random_uuid(), name text not null, url text not null unique, zone text not null unique, key_enc text not null default '', is_local boolean not null default false, is_on boolean not null default true, max_sites int check (max_sites > 0),
  state jsonb not null default '{}', error text, seen_at timestamptz, told_at timestamptz,
  join_hash bytea unique, join_until timestamptz, -- the command that sets up a new server works once
  created_at timestamptz not null default now());
alter table wh_servers enable row level security;
create policy own on wh_servers using (app_scope() in ('platform', 'system'));
grant select, insert, update, delete on wh_servers to nexus_app;

create table wh_sites (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, ref text not null unique check (ref ~ '^[0-9a-f]{16}$'), -- the number of the website on its server
  server_id uuid not null references wh_servers on delete restrict, name text not null, host text not null, parent_id uuid, -- a work copy belongs to a website
  status text not null default 'Setting up' check (status in ('Setting up', 'Online', 'Stopped', 'Paused', 'Failed', 'Deleted')), php text not null default '', memory int not null, disk int not null, -- megabytes
  size bigint not null default 0, db_size bigint not null default 0, is_full boolean not null default false, info jsonb not null default '{}', info_at timestamptz, maintenance text, xmlrpc boolean not null default false,
  backup_daily boolean not null default true, keep_days int not null default 7 check (keep_days between 1 and 60), auto_update text not null default 'none' check (auto_update in ('none', 'plugins', 'all')), updated_on date,
  site_id uuid, connection_id uuid, link_at timestamptz, fails int not null default 0, down_at timestamptz, checked_at timestamptz, delete_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), foreign key (parent_id, account_id) references wh_sites (id, account_id) on delete cascade);
create index on wh_sites (account_id); create index on wh_sites (server_id);
select tenant('wh_sites', true, true);
create policy see on wh_sites for select using (app_scope() = 'platform');
create policy change on wh_sites for update using (app_scope() = 'platform');

/* Addresses. The free one is there from the start; an own one counts only after its DNS was checked, and then only for one website. */
create table wh_hosts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, site_id uuid not null, host text not null, is_free boolean not null default false, ok boolean not null default false, token text not null, error text, checked_at timestamptz, created_at timestamptz not null default now(),
  foreign key (site_id, account_id) references wh_sites (id, account_id) on delete cascade, unique (site_id, host));
create unique index on wh_hosts (host) where ok;
select tenant('wh_hosts', true);

/* Work on a website that takes longer. The number is also the number of the work on the server. */
create table wh_jobs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, site_id uuid not null, kind text not null, title text not null, status text not null default 'Running' check (status in ('Running', 'Done', 'Failed')), step text not null default '', error text, input jsonb not null default '{}', result jsonb not null default '{}', who uuid, who_name text not null default '',
  created_at timestamptz not null default now(), ended_at timestamptz, foreign key (site_id, account_id) references wh_sites (id, account_id) on delete cascade);
create index on wh_jobs (site_id, created_at desc); create unique index on wh_jobs (site_id) where status = 'Running'; -- one thing at a time on each website
select tenant('wh_jobs', true);

create table wh_backups (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, site_id uuid not null, kind text not null check (kind in ('Daily', 'By hand', 'Before a change')), note text not null default '', status text not null default 'Running' check (status in ('Running', 'Completed', 'Failed')), size bigint not null default 0, on_server boolean not null default true,
  stored jsonb not null default '[]', tries int not null default 0, error text, created_at timestamptz not null default now(), foreign key (site_id, account_id) references wh_sites (id, account_id) on delete cascade);
create index on wh_backups (site_id, created_at desc);
select tenant('wh_backups', true);

/* How often a website answered, for each day. */
create table wh_days (site_id uuid not null, agency_id uuid not null, account_id uuid not null, day date not null, checks int not null default 0, fails int not null default 0, ms bigint not null default 0, primary key (site_id, day), foreign key (site_id, account_id) references wh_sites (id, account_id) on delete cascade);
select tenant('wh_days', true);

/* A website that is moving in with the plugin. */
create table wh_moves (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, site_id uuid not null, status text not null default 'Waiting' check (status in ('Waiting', 'Receiving', 'Received', 'Moving in', 'Done', 'Failed')), source text, got bigint not null default 0, total bigint, error text, until timestamptz not null, created_at timestamptz not null default now(),
  foreign key (site_id, account_id) references wh_sites (id, account_id) on delete cascade);
select tenant('wh_moves', true);

/* What is still on a server after the website is gone here, also when a whole client was deleted. The server deletes it when the time has come. */
create table wh_gone (ref text primary key, server_id uuid not null references wh_servers on delete cascade, due timestamptz not null, stopped boolean not null default false, copies jsonb not null default '[]', tries int not null default 0, error text);
alter table wh_gone enable row level security;
create policy work on wh_gone using (app_scope() in ('system', 'platform'));
grant select, insert, update, delete on wh_gone to nexus_app;
create function wh_leave() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$ begin
  insert into wh_gone (ref, server_id, due, copies) values (old.ref, old.server_id, case when old.delete_at <= now() or old.status in ('Setting up', 'Failed') then now() else now() + interval '7 days' end, coalesce((select jsonb_agg(x) from wh_backups b, jsonb_array_elements(b.stored) x where b.site_id = old.id), '[]')) on conflict do nothing;
  return old; end $$;
create trigger leave before delete on wh_sites for each row execute function wh_leave();
revoke all on function wh_leave() from public;
/* The background program changes the entry in "Connect a website" together with the hosted website. */
create policy wh_work on sites using (app_scope() = 'system');
