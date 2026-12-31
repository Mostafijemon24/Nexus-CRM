-- What all further modules share: keys of outside services, connections, news for the team, and one function that locks a new table to its account.

/** Locks a table to its account. work: the background program may read and change it too. find: also readable by the whole agency, for public addresses that look something up by a code. */
create function tenant(t text, work boolean default false, find boolean default false) returns void language plpgsql as $$ begin
  execute format('alter table %I enable row level security', t);
  execute format($p$create policy tenant on %I using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account())$p$, t);
  if work then execute format($p$create policy work on %I using (app_scope() = 'system')$p$, t); end if;
  if find then execute format($p$create policy find on %I for select using (app_scope() = 'agency' and agency_id = app_agency())$p$, t); end if;
  execute format('grant select, insert, update, delete on %I to nexus_app', t);
end $$;
revoke all on function tenant(text, boolean, boolean) from public;

/* The program that an agency (or the platform, without a number) registered at Google, Microsoft and so on. */
create table app_keys (
  id uuid primary key default gen_random_uuid(), agency_id uuid references agencies on delete cascade, provider text not null, client_id text not null, secret_enc text not null, extra jsonb not null default '{}', created_at timestamptz not null default now(), unique nulls not distinct (agency_id, provider));
alter table app_keys enable row level security;
create policy own on app_keys using ((app_scope() = 'agency' and agency_id = app_agency()) or (app_scope() = 'platform' and agency_id is null));
create policy see on app_keys for select using (app_scope() = 'system' or (app_scope() in ('account', 'agency') and (agency_id = app_agency() or agency_id is null)));
grant select, insert, update, delete on app_keys to nexus_app;

/* A login at an outside service. Without an account it belongs to the agency itself. */
create table connections (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, account_id uuid, kind text not null, label text not null default '', config jsonb not null default '{}', secret_enc text not null, state jsonb not null default '{}',
  user_id uuid references users on delete cascade, -- a login of one person, such as their own calendar
  error text, checked_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique nulls not distinct (agency_id, account_id, kind, user_id, label));
create index on connections (account_id, kind);
alter table connections enable row level security;
create policy level on connections using (case app_scope() when 'account' then agency_id = app_agency() and account_id = app_account() when 'agency' then agency_id = app_agency() and account_id is null when 'system' then true else false end);
grant select, insert, update, delete on connections to nexus_app;

/* What somebody of the team should know. */
create table notices (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid not null references users on delete cascade, kind text not null, title text not null, body text not null default '', go text, contact_id uuid, read_at timestamptz, mailed_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on notices (user_id, account_id, created_at desc); create index on notices (created_at) where mailed_at is null;
create table notice_prefs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid not null references users on delete cascade, kind text not null, app boolean not null default true, mail boolean not null default false,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, user_id, kind));
select tenant('notices', true), tenant('notice_prefs', true);

/* Plans that were made before these modules existed keep everything they had, and the new parts are added. */
update plans set features = features || array['members', 'marketing', 'reputation', 'care'];
