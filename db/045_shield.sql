-- Protection against bots, guessing and floods: addresses that are shut out for a while, waits after wrong passwords, puzzles that were used, what happened by the hour, and answers that look like advertising.

/* The list of blocked addresses also keeps those that the program shut out by itself. until: empty means for good. The login only asks for those that a person blocked: for the others the door in front decides, and it leaves the login a little open. */
alter table blocked add column until timestamptz, add column auto boolean not null default false, add column level int not null default 0, add column hits int not null default 0, add column agency_id uuid references agencies on delete set null;
create index on blocked (until) where until is not null;
create policy find on blocked for select using (app_scope() = 'agency' and auto and agency_id = app_agency());
create or replace function is_blocked(k text, v text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from blocked b where not b.auto and (b.until is null or b.until > now()) and case when k = 'Email' then (b.kind = 'Email' and b.value = lower(v)) or (b.kind = 'Domain' and b.value = split_part(lower(v), '@', 2)) else b.kind = k and b.value = v end) $$;

/* Addresses that are never shut out. Without an agency: on the whole platform. */
create table shield_allow (id uuid primary key default gen_random_uuid(), agency_id uuid references agencies on delete cascade, net cidr not null, note text, who text not null default '', created_at timestamptz not null default now(), unique nulls not distinct (agency_id, net));
alter table shield_allow enable row level security;
create policy own on shield_allow using ((app_scope() = 'platform' and agency_id is null) or (app_scope() = 'agency' and agency_id = app_agency()) or app_scope() = 'system');
grant select, insert, update, delete on shield_allow to nexus_app;

/* Wrong passwords: how many in a row, and until when the next try has to wait. The key holds no email address, only its fingerprint. */
create table shield_waits (key text primary key, fails int not null default 0, until timestamptz, at timestamptz not null default now(), told_at timestamptz);
create index on shield_waits (at);
/* Puzzles that were handed in. Each one counts once. */
create table shield_used (id text primary key, until timestamptz not null);
create index on shield_used (until);
do $$ declare t text; begin foreach t in array array['shield_waits', 'shield_used'] loop
  execute format('alter table %I enable row level security', t); execute format($p$create policy own on %I using (app_scope() in ('auth', 'system'))$p$, t); execute format('grant select, insert, update, delete on %I to nexus_app', t); end loop; end $$;

/* What happened, by the hour. Without an agency: at the address of the platform, or at an address that belongs to nobody. */
create table shield_hours (agency_id uuid references agencies on delete cascade, hour timestamptz not null, kind text not null, n bigint not null default 0, unique nulls not distinct (agency_id, hour, kind));
create index on shield_hours (hour);
/* Which addresses were refused most, by the day. Only the busiest ones are written down. */
create table shield_tops (agency_id uuid references agencies on delete cascade, day date not null, ip text not null, n bigint not null default 0, unique nulls not distinct (agency_id, day, ip));
/* Wrong logins, kept for 30 days. */
create table shield_logins (id bigint generated always as identity primary key, agency_id uuid references agencies on delete cascade, at timestamptz not null default now(), email text not null default '', ip text not null, agent text not null default '');
create index on shield_logins (agency_id, at desc); create index on shield_logins (at);
/* "Under attack", for one agency or (without one) for the whole platform. */
create table shield_state (agency_id uuid references agencies on delete cascade, since timestamptz not null default now(), until timestamptz not null, auto boolean not null default true, rate int not null default 0, told_at timestamptz, unique nulls not distinct (agency_id));
do $$ declare t text; begin foreach t in array array['shield_hours', 'shield_tops', 'shield_logins', 'shield_state'] loop
  execute format('alter table %I enable row level security', t); execute format($p$create policy own on %I using (app_scope() in ('platform', 'system') or (app_scope() = 'agency' and agency_id = app_agency()))$p$, t); execute format('grant select, insert, update, delete on %I to nexus_app', t); end loop; end $$;

/* Answers, chats and reviews that look like advertising by a robot. Nothing was done with them yet. One click sends them through as if they had just come in. */
create table shield_spam (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, kind text not null check (kind in ('Form', 'Chat', 'Review')), title text not null default '', body text not null default '', reasons text[] not null default '{}',
  request jsonb not null, ip text not null default '', state text not null default 'Waiting' check (state in ('Waiting', 'Working', 'Brought back')), created_at timestamptz not null default now(), done_at timestamptz, done_by text,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on shield_spam (account_id, state, created_at desc); create index on shield_spam (created_at);
select tenant('shield_spam', true);

/* The program at the front door looks people up without knowing the agency first. */
create function shield_session(h bytea, at_host text) returns boolean language sql stable security definer set search_path = public as $$ select exists (select 1 from sessions where token_hash = h and host = at_host and step = 'ok' and expires_at > now()) $$;
/* Where the owners of the platform are logged in: these places are never shut out. */
create function shield_owners() returns setof text language sql stable security definer set search_path = public as $$ select distinct host(s.ip) from sessions s join users u on u.id = s.user_id where u.is_platform and s.step = 'ok' and s.expires_at > now() and s.seen_at > now() - interval '30 days' and s.ip is not null $$;
/* People without the second step. Never says more than who and whether. */
create function shield_people(ag uuid) returns table (id uuid, name text, email text, two boolean, keys int, sessions int, role text) language sql stable security definer set search_path = public as $$
  select u.id, u.name, u.email, coalesce(s.totp_on, false), (select count(*)::int from lw_passkeys k where k.user_id = u.id), (select count(*)::int from sessions x where x.user_id = u.id and x.step = 'ok' and x.expires_at > now()), case when ag is null then 'owner' else (select min(m.role) from memberships m where m.user_id = u.id and m.agency_id = ag and m.account_id is null) end
  from users u left join user_secrets s on s.user_id = u.id where case when ag is null then u.is_platform else exists (select 1 from memberships m where m.user_id = u.id and m.agency_id = ag) end and (app_scope() = 'platform' or (app_scope() = 'agency' and ag = app_agency())) order by 4, lower(u.name) limit 500 $$;
create function shield_open(ag uuid, base text) returns table (id uuid, name text, email text, host text, ip text, agent text, seen_at timestamptz, created_at timestamptz) language sql stable security definer set search_path = public as $$
  select x.id, u.name, u.email, x.host, host(x.ip), x.agent, x.seen_at, x.created_at from sessions x join users u on u.id = x.user_id where x.step = 'ok' and x.expires_at > now() and (app_scope() = 'platform' or (app_scope() = 'agency' and ag = app_agency()))
  and case when ag is null then app_scope() = 'platform' else exists (select 1 from memberships m where m.user_id = u.id and m.agency_id = ag) and x.host in (select a.slug || '.' || base from agencies a where a.id = ag union select a.custom_domain from agencies a where a.id = ag) end order by x.seen_at desc limit 200 $$;
create function shield_close(ag uuid, ses uuid, base text) returns text language plpgsql security definer set search_path = public as $$ declare w text; begin
  delete from sessions x using users u where x.id = ses and u.id = x.user_id and x.id in (select o.id from shield_open(ag, base) o) returning u.name into w; return w; end $$;
revoke all on function shield_session(bytea, text), shield_owners(), shield_people(uuid), shield_open(uuid, text), shield_close(uuid, uuid, text) from public;
grant execute on function shield_session(bytea, text), shield_owners(), shield_people(uuid), shield_open(uuid, text), shield_close(uuid, uuid, text) to nexus_app;
