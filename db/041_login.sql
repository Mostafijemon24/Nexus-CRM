/* Logging in: proof of an email address, known browsers and networks, news about a login, older passwords, rules of the platform, and end dates of keys. */

/* proved_at: when somebody last showed who they are, with a password, a code, a passkey or the login of their company. */
alter table sessions add column proved_at timestamptz not null default now();
update sessions set proved_at = created_at;
/* proven_at: this person showed that they read the emails of this address. Everybody can type in the address of somebody else at a sign-up. */
alter table users add column proven_at timestamptz;
update users set proven_at = now() where is_platform;
/* mailed: nobody but the reader of the email ever saw this link. */
alter table links add column mailed boolean not null default false;

/* Browsers and networks somebody logged in from. key: the hash of a mark in the browser, or the network as text. */
create table lg_seen (user_id uuid not null references users on delete cascade, kind text not null check (kind in ('device', 'net')), key bytea not null, at timestamptz not null default now(), last_at timestamptz not null default now(), primary key (user_id, kind, key));
create index on lg_seen (last_at);
/* What a person has to know about their login. link: the hash of the link in the email, which ends all sessions. */
create table lg_events (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references users on delete cascade, kind text not null check (kind in ('login', 'password', 'two_off', 'passkey', 'key', 'admin')), item text not null default '', host text not null, ip inet, agent text not null default '', ref uuid,
  link bytea unique, at timestamptz not null default now(), seen_at timestamptz, done_at timestamptz);
create index on lg_events (user_id, at desc); create index on lg_events (at);
create table lg_old (id bigint generated always as identity primary key, user_id uuid not null references users on delete cascade, hash text not null, at timestamptz not null default now());
create index on lg_old (user_id, id desc);
do $$ declare t text; begin foreach t in array array['lg_seen', 'lg_events', 'lg_old'] loop execute format('alter table %I enable row level security', t); execute format($p$create policy auth_only on %I using (app_scope() = 'auth')$p$, t); execute format('grant select, insert, update, delete on %I to nexus_app', t); end loop; end $$;
/* Networks that are in use now are known, so that the first login after an update is no news. IPv4 counts by /16, IPv6 by /32. */
insert into lg_seen (user_id, kind, key) select distinct user_id, 'net', convert_to(host(network(set_masklen(ip, case family(ip) when 4 then 16 else 32 end))), 'UTF8') from sessions where ip is not null and step = 'ok' on conflict do nothing;

/* An end date and the places a key may be used from. Empty: everywhere. */
alter table agency_keys add column expires_at timestamptz, add column ips text[] not null default '{}', add column last_ip text;
alter table rp_keys add column expires_at timestamptz, add column ips text[] not null default '{}', add column last_ip text;
alter table mcp_keys add column expires_at timestamptz, add column ips text[] not null default '{}', add column last_ip text;

/** As before, and also: the platform can ask everybody for two-step login, and an agency can ask for it in chosen sub-accounts. */
create or replace function lw_gate(ag uuid, usr uuid, who inet, ses uuid, ac uuid) returns text language plpgsql stable security definer set search_path = public as $$
declare s sessions; o jsonb; t boolean; m uuid; begin
  select * into s from sessions where id = ses; select value into o from agency_opts where agency_id = ag and key = 'security'; t := coalesce((select totp_on from user_secrets where user_id = usr), false);
  -- A login of one sub-account opens only that one, and it ends with its settings.
  if s.how = 'sso' and not exists (select 1 from lw_sso x where x.id = s.sso_id and x.is_on and x.agency_id = ag and (x.account_id is null or x.account_id = ac)) then return 'sso'; end if;
  m := lw_must(ag, usr, ac); if m is not null and s.sso_id is distinct from m then return 'sso'; end if;
  if not (case when s.how = 'sso' then coalesce(s.strong, false) else t or coalesce(s.strong, false) end) and (coalesce((o->>'two')::boolean, false) or coalesce((select (value->>'two_all')::boolean from settings where key = 'security'), false) or (ac is not null and coalesce(o->'two_in' ? ac::text, false))
    or case when ac is null then coalesce((select (value->>'force')::boolean from agency_opts where agency_id = ag and key = 'hipaa'), false) else coalesce((lw_hipaa(ac)->>'two')::boolean, false) end) then return 'two'; end if;
  if jsonb_array_length(coalesce(o->'ips', '[]')) > 0 and not exists (select 1 from jsonb_array_elements_text(o->'ips') x where who <<= x::inet)
    and not ((t or coalesce(s.strong, false)) and exists (select 1 from memberships where user_id = usr and agency_id = ag and account_id is null and role = 'owner')) then return 'ip'; end if;
  return null; end $$;
/** Whether the platform asks this person for two-step login at its own address. */
create function lg_two(usr uuid, ses uuid) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select (value->>'two')::boolean from settings where key = 'security'), false) and not coalesce((select totp_on from user_secrets where user_id = usr), false) and not coalesce((select strong from sessions where id = ses), false) $$;
/** Whether every place that this person can open at an agency waits for two-step login. */
create function lg_wait(ag uuid, usr uuid, who inet, ses uuid) returns boolean language sql stable security definer set search_path = public as $$
  select case when exists (select 1 from memberships where user_id = usr and agency_id = ag and account_id is null) then lw_gate(ag, usr, who, ses, null) = 'two'
    else coalesce((select bool_and(coalesce(lw_gate(ag, usr, who, ses, m.account_id), '') = 'two') from memberships m where m.user_id = usr and m.agency_id = ag), false) end is true $$;
/** Ends the logins of the customers of an agency, or of all. Only for the agency itself and the platform. */
create function lg_out(ag uuid) returns int language plpgsql security definer set search_path = public as $$
declare n int; begin
  if not ((app_scope() = 'agency' and ag is not null and ag = app_agency()) or (app_scope() = 'platform' and ag is null)) then raise exception 'not allowed'; end if;
  delete from member_sessions where ag is null or agency_id = ag; get diagnostics n = row_count; return n; end $$;
do $$ declare f text; begin foreach f in array array['lg_two(uuid, uuid)', 'lg_wait(uuid, uuid, inet, uuid)', 'lg_out(uuid)'] loop execute format('revoke all on function %s from public', f); execute format('grant execute on function %s to nexus_app', f); end loop; end $$;
