/* Support access, groups in video meetings, tours on websites, the browser extension, and services with a key of one's own. */

/* ---- Working as somebody of the team, to help them ----
   support: this owner or admin of the agency may do it. Nobody has the right by itself. */
alter table memberships add column support boolean not null default false, add constraint memberships_support check (not support or (account_id is null and role in ('owner', 'admin')));
create function m2_support_off() returns trigger language plpgsql as $$ begin if new.account_id is not null or new.role not in ('owner', 'admin') then new.support := false; end if; return new; end $$;
create trigger m2_support_off before insert or update on memberships for each row execute function m2_support_off();
alter table lg_events drop constraint lg_events_kind_check, add constraint lg_events_kind_check check (kind in ('login', 'password', 'two_off', 'passkey', 'key', 'admin', 'support', 'keys'));
/* A visit hangs on the login of the person who helps. While it runs, that login acts as somebody else. When it ends, it is the old login again. */
create table m2_visits (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, session_id uuid references sessions (id) on delete set null,
  by_id uuid references users on delete set null, by_name text not null, user_id uuid references users on delete set null, user_name text not null, user_email text not null, role text not null, accounts uuid[] not null default '{}',
  reason text not null check (length(btrim(reason)) >= 5), told boolean not null default false, at timestamptz not null default now(), until timestamptz not null, ended_at timestamptz, why text check (why in ('Ended', 'Time was over', 'Right was taken away', 'Logged out')), seen_at timestamptz,
  unique (id, agency_id), check (until <= at + interval '1 hour'));
create unique index on m2_visits (session_id) where ended_at is null; create index on m2_visits (agency_id, at desc); create index on m2_visits (user_id) where seen_at is null; create index on m2_visits using gin (accounts);
select agency_table('m2_visits');
create policy login on m2_visits using (app_scope() = 'auth');
create policy place on m2_visits for select using (app_scope() = 'account' and agency_id = app_agency() and app_account() = any(accounts));
/* What was opened and changed. */
create table m2_steps (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, visit_id uuid not null, account_id uuid, method text not null, path text not null, n int not null default 1, at timestamptz not null default now(), last_at timestamptz not null default now(),
  foreign key (visit_id, agency_id) references m2_visits (id, agency_id) on delete cascade, foreign key (account_id, agency_id) references accounts (id, agency_id) on delete set null (account_id), unique (visit_id, method, path));
select agency_table('m2_steps');
create policy login on m2_steps using (app_scope() = 'auth');
create policy place on m2_steps for select using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account());
/* What a sub-account says about support. No row: allowed, except where health data is kept. */
create table m2_support (account_id uuid primary key, agency_id uuid not null, allow boolean not null, health boolean not null default false, until timestamptz, by_name text not null, at timestamptz not null default now(), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('m2_support', true, true);
create policy login on m2_support for select using (app_scope() = 'auth');
alter table audit_log add column by_id uuid, add column visit_id uuid;

create function m2_rank(ag uuid, usr uuid) returns int language sql stable security definer set search_path = public, pg_temp as $$
  select max(case when account_id is null then case role when 'owner' then 4 when 'admin' then 3 else 2 end when role = 'admin' then 1 else 0 end) from memberships where agency_id = ag and user_id = usr $$;
/** Why this person may not work as that one, or null. Asked again at every request. */
create function m2_no(ag uuid, helper uuid, usr uuid) returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare mine int; theirs int; begin
  if helper is null or usr is null then return 'gone'; end if; if helper = usr then return 'self'; end if;
  if not exists (select 1 from memberships where agency_id = ag and user_id = helper and account_id is null and role in ('owner', 'admin') and support) then return 'right'; end if;
  mine := m2_rank(ag, helper); theirs := m2_rank(ag, usr); if theirs is null then return 'gone'; end if;
  if exists (select 1 from users where id = usr and is_platform) or theirs >= mine then return 'role'; end if;
  if exists (select 1 from memberships where user_id = usr and agency_id <> ag) then return 'elsewhere'; end if;
  return null; end $$;
/** Whether support may open this account. */
create function m2_open(ac uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select s.allow and (s.until is null or s.until > now()) and (s.health or lw_hipaa(ac) is null) from m2_support s where s.account_id = ac), lw_hipaa(ac) is null) $$;
do $$ declare f text; begin foreach f in array array['m2_rank(uuid, uuid)', 'm2_no(uuid, uuid, uuid)', 'm2_open(uuid)'] loop execute format('revoke all on function %s from public', f); execute format('grant execute on function %s to nexus_app', f); end loop; end $$;

/* Groups in a video meeting. Each group is a room of its own on the video server, with the id of the group as its name. They are there until everybody is called back. */
create table m2_groups (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, meeting_id uuid not null, run int not null, n int not null, name text not null check (length(name) between 1 and 60), created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), foreign key (meeting_id, account_id) references vr_meetings (id, account_id) on delete cascade);
create index on m2_groups (meeting_id, run); select tenant('m2_groups', true);
alter table vr_meetings add column split_at timestamptz, add column split_until timestamptz;
create index on vr_meetings (split_until) where split_at is not null;
alter table vr_people add column group_id uuid, add foreign key (group_id, account_id) references m2_groups (id, account_id) on delete set null (group_id);
create index on vr_people (group_id);
-- What was written in a group stays there. to_all: a word of the host to every group.
alter table vr_chat add column group_id uuid, add column to_all boolean not null default false, add foreign key (group_id, account_id) references m2_groups (id, account_id) on delete set null (group_id);
create index on vr_chat (group_id);

/* Tours on websites: guided steps, hints and checklists. What a visitor has seen stays in their own browser; here are only counts. */
alter table sites add unique (id, account_id);
alter table sites add column user_key_enc text not null default '';
create table m2_tours (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, site_id uuid not null, kind text not null check (kind in ('tour', 'hints', 'list')), name text not null check (length(name) between 1 and 120),
  is_on boolean not null default false, doc jsonb not null default '{}', rev int not null default 1, position int not null default 0, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), foreign key (site_id, account_id) references sites (id, account_id) on delete cascade);
create index on m2_tours (site_id, is_on); create index on m2_tours (account_id);
create table m2_tour_counts (
  agency_id uuid not null, account_id uuid not null, tour_id uuid not null, day date not null default current_date, step text not null default '', what text not null check (what in ('started', 'step', 'closed', 'done', 'missed')), n int not null default 1,
  primary key (tour_id, day, step, what), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (tour_id, account_id) references m2_tours (id, account_id) on delete cascade);
create index on m2_tour_counts (account_id);
/* A place on a page that somebody of the team points at. Kept for a quarter of an hour. */
create table m2_picks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, site_id uuid not null, user_id uuid not null references users (id) on delete cascade, place jsonb, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (site_id, account_id) references sites (id, account_id) on delete cascade);
create index on m2_picks (account_id); create index on m2_picks (site_id); create index on m2_picks (user_id);
select tenant('m2_tours', true), tenant('m2_tour_counts', true), tenant('m2_picks', true);

/* The browser extension. Its key is a login of its own that opens only a few addresses (server/more2/ext.ts), so everything that ends logins ends it too. */
alter table sessions add column ext text;
create table m2_ext_codes (code_hash bytea primary key, session_id uuid not null references sessions (id) on delete cascade, expires_at timestamptz not null default now() + interval '10 minutes');
create index on m2_ext_codes (session_id); alter table m2_ext_codes enable row level security; create policy auth_only on m2_ext_codes using (app_scope() = 'auth'); grant select, insert, update, delete on m2_ext_codes to nexus_app;

/* Services of other companies with the account's own key: letters, company facts, spam callers, domains and news about a name (server/more2/outside.ts). */
create table m2_set (
  id uuid primary key default gen_random_uuid(), account_id uuid not null unique, agency_id uuid not null, spam text not null default 'off' check (spam in ('off', 'warn', 'block')), addon text not null default 'nomorobo_spamscore' check (addon in ('nomorobo_spamscore', 'marchex_cleancall', 'ekata_phone_valid')),
  letter numeric(10, 2) check (letter >= 0), card numeric(10, 2) check (card >= 0), most int not null default 50 check (most between 0 and 100000), sender jsonb not null default '{}',
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create table m2_mail (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, user_id uuid references users (id) on delete set null, kind text not null check (kind in ('letter', 'postcard')), once uuid not null,
  sent_to jsonb not null, doc jsonb not null, price numeric(10, 2) not null, trial boolean not null default false, status text not null default 'Sending' check (status in ('Sending', 'Handed over', 'Not sent', 'Checking', 'Stopped')), ref text, due date, error text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (id, account_id), unique (account_id, once));
create index on m2_mail (account_id, created_at desc); create index on m2_mail (contact_id); create index on m2_mail (user_id); create index on m2_mail (status) where status in ('Sending', 'Checking');
create table m2_facts (
  id uuid primary key default gen_random_uuid(), company_id uuid not null unique, agency_id uuid not null, account_id uuid not null, data jsonb not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (company_id, account_id) references companies (id, account_id) on delete cascade);
create index on m2_facts (account_id);
create table m2_callers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, phone text not null, bad boolean not null, blocked int not null default 0, checked_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, phone));
create table m2_domains (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid references users (id) on delete set null, name text not null, price numeric(12, 2) not null, renewal numeric(12, 2), state text not null default 'Ordering' check (state in ('Ordering', 'Checking', 'In progress', 'Registered', 'Not bought')), ref text, error text, pages boolean not null default false, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create unique index on m2_domains (account_id, name) where state <> 'Not bought'; create index on m2_domains (user_id); create index on m2_domains (state) where state in ('Ordering', 'Checking', 'In progress');
create table m2_watch (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, term text not null, skip text[] not null default '{}', every text not null default 'week' check (every in ('day', 'week')), is_on boolean not null default true, next_at timestamptz not null default now(), last_at timestamptz, error text, credits int not null default 0, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create unique index on m2_watch (account_id, lower(term)); create index on m2_watch (next_at) where is_on;
create table m2_finds (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, watch_id uuid not null, url text not null, title text not null, body text not null default '', said_at timestamptz, is_new boolean not null default true, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (watch_id, account_id) references m2_watch (id, account_id) on delete cascade, unique (watch_id, url));
create index on m2_finds (account_id, created_at desc);
select tenant(t, true) from unnest(array['m2_set', 'm2_mail', 'm2_facts', 'm2_callers', 'm2_domains', 'm2_watch', 'm2_finds']) t;
