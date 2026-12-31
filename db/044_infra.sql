-- Health data at rest, records that outlive their account, a seal over the access log, and marks for changing the master key.

/* ---- Protected fields are encrypted ----
   The key comes with each connection of the program (app.hk, made from MASTER_KEY) and is never stored in the database, so a stolen disk or a copy of the tables does not show them.
   A closed value is {"~": "..."}. While the master key is being changed app.hk_old still opens what the one before closed. */
create function lw_try(v jsonb, k text) returns jsonb language plpgsql stable set search_path = public as $$ begin
  return pgp_sym_decrypt(decode(v->>'~', 'base64'), k)::jsonb; exception when others then return null; end $$;
create function lw_show(v jsonb) returns jsonb language plpgsql stable set search_path = public as $$
declare k text; x jsonb; begin
  if v is null or jsonb_typeof(v) <> 'object' or not v ? '~' then return v; end if;
  foreach k in array string_to_array(coalesce(current_setting('app.hk', true), '') || ',' || coalesce(current_setting('app.hk_old', true), ''), ',') loop
    if k <> '' then x := lw_try(v, k); if x is not null then return x; end if; end if; end loop;
  raise exception 'A protected field cannot be opened with this master key'; end $$;
create function lw_hide() returns trigger language plpgsql set search_path = public as $$
declare k text := nullif(current_setting('app.hk', true), ''); x jsonb := new.value; o text; begin
  if k is null then return new; end if; -- without the program there is no key: the next round of the background program closes it
  if jsonb_typeof(x) = 'object' and x ? '~' then
    if lw_try(x, k) is not null then return new; end if;
    foreach o in array string_to_array(coalesce(current_setting('app.hk_old', true), ''), ',') loop if o <> '' and lw_try(x, o) is not null then x := lw_try(x, o); exit; end if; end loop;
  end if;
  new.value := jsonb_build_object('~', replace(encode(pgp_sym_encrypt(x::text, k, 'cipher-algo=aes256, s2k-mode=1, compress-algo=0'), 'base64'), E'\n', '')); return new; end $$;
create trigger lw_hide before insert or update of value on lw_private for each row execute function lw_hide();
create function lw_hide_rest() returns int language plpgsql security definer set search_path = public as $$
declare n int; begin if coalesce(current_setting('app.hk', true), '') = '' then return 0; end if;
  update lw_private set value = value where jsonb_typeof(value) <> 'object' or not value ? '~'; get diagnostics n = row_count; return n; end $$;
create or replace function lw_field() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if tg_op = 'DELETE' then delete from lw_private where account_id = old.account_id and key = old.key; return null; end if;
  if new.sensitive and not old.sensitive then
    insert into lw_private (agency_id, account_id, contact_id, key, value) select agency_id, account_id, id, new.key, custom->new.key from contacts where account_id = new.account_id and custom ? new.key on conflict (contact_id, key) do update set value = excluded.value;
    update contacts set custom = custom - new.key where account_id = new.account_id and custom ? new.key;
  elsif old.sensitive and not new.sensitive then
    update contacts c set custom = c.custom || jsonb_build_object(new.key, lw_show(p.value)) from lw_private p where p.contact_id = c.id and p.key = new.key and p.account_id = new.account_id; delete from lw_private where account_id = new.account_id and key = new.key;
  end if; return null; end $$;

/* ---- Records that have to stay for six years, also when their account is deleted or somebody changes them ---- */
create table lw_kept (
  id bigint generated always as identity primary key, agency_id uuid not null, account_id uuid, account text not null default '', what text not null, doc jsonb not null, why text not null check (why in ('Changed', 'Deleted')), at timestamptz not null default now());
create index on lw_kept (agency_id, at desc); create index on lw_kept (account_id, at desc);
alter table lw_kept enable row level security;
create policy see on lw_kept for select using (app_scope() = 'agency' and agency_id = app_agency());
create policy mine on lw_kept for select using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account());
create policy above on lw_kept for select using (app_scope() in ('platform', 'system'));
grant select on lw_kept to nexus_app;
create function lw_keep() returns trigger language plpgsql security definer set search_path = public as $$
declare o jsonb := to_jsonb(old); begin
  if tg_op = 'UPDATE' and o - 'told' - 'updated_at' = to_jsonb(new) - 'told' - 'updated_at' then return new; end if;
  insert into lw_kept (agency_id, account_id, account, what, doc, why) values (old.agency_id, old.account_id, coalesce((select name from accounts where id = old.account_id), ''), tg_argv[0], o - 'told', case tg_op when 'DELETE' then 'Deleted' else 'Changed' end);
  return case tg_op when 'DELETE' then old else new end; end $$;
create trigger lw_keep before delete or update on lw_baa for each row execute function lw_keep('Agreement');
create trigger lw_keep before delete or update on lw_checks for each row execute function lw_keep('Risk checklist');
create trigger lw_keep before delete or update on lw_incidents for each row execute function lw_keep('Incident');
create trigger lw_keep before delete on lw_reviews for each row execute function lw_keep('Review of access');
create trigger lw_keep before delete on lw_emergencies for each row execute function lw_keep('Emergency access');
/* The account goes first and its records after it, so its name is written down while it is there. */
create function lw_keep_name() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if exists (select 1 from lw_views where account_id = old.id) or exists (select 1 from lw_baa where account_id = old.id) or exists (select 1 from lw_incidents where account_id = old.id) or exists (select 1 from lw_checks where account_id = old.id) or exists (select 1 from lw_reviews where account_id = old.id) or exists (select 1 from lw_emergencies where account_id = old.id) then
    insert into lw_kept (agency_id, account_id, account, what, doc, why) values (old.agency_id, old.id, old.name, 'Account', jsonb_build_object('name', old.name, 'timezone', old.timezone, 'created_at', old.created_at), 'Deleted'); end if; return old; end $$;
create trigger lw_keep_name before delete on accounts for each row execute function lw_keep_name();
/* The access log itself stays where it is. */
alter table lw_views drop constraint lw_views_account_id_agency_id_fkey;
create policy above on lw_views for select using (app_scope() = 'agency' and agency_id = app_agency());

/* ---- A seal over each day of the access log and the list of changes ----
   mac is made with a key that is not in the database. Whoever changes, adds or takes away a line later cannot make a new one that fits. */
create table lw_seals (
  account_id uuid not null, agency_id uuid not null, day date not null, views int not null, changes int not null, hash bytea not null, mac bytea not null, at timestamptz not null default now(), primary key (account_id, day));
create table lw_proofs (account_id uuid primary key, agency_id uuid not null, checked_at timestamptz not null default now(), days int not null default 0, bad date, told_at timestamptz);
do $$ declare t text; begin foreach t in array array['lw_seals', 'lw_proofs'] loop execute format('alter table %I enable row level security', t);
  execute format($p$create policy work on %I using (app_scope() = 'system')$p$, t); execute format($p$create policy see on %I for select using ((app_scope() = 'account' and agency_id = app_agency() and account_id = app_account()) or (app_scope() = 'agency' and agency_id = app_agency()))$p$, t); end loop; end $$;
grant select, insert, update on lw_seals, lw_proofs to nexus_app;
create index on audit_log (account_id, at); create index on lw_views (account_id, first_at);
create function lw_day(ac uuid, d date, out views int, out changes int, out hash bytea) language sql stable security definer set search_path = public as $$
  with v as (select id, jsonb_build_array(id, who, what, path, ref, contact_id, reason, ip, n, slot, extract(epoch from first_at), extract(epoch from at))::text as x from lw_views where account_id = ac and first_at >= d::timestamp at time zone 'UTC' and first_at < (d + 1)::timestamp at time zone 'UTC'),
    a as (select id, jsonb_build_array(id, who, action, item, host(ip), extract(epoch from at))::text as x from audit_log where account_id = ac and at >= d::timestamp at time zone 'UTC' and at < (d + 1)::timestamp at time zone 'UTC')
  select (select count(*)::int from v), (select count(*)::int from a), sha256(convert_to(coalesce((select string_agg(x, E'\n' order by id) from v), '') || E'\n--\n' || coalesce((select string_agg(x, E'\n' order by id) from a), ''), 'UTF8')) $$;
/** Accounts whose log is sealed, with the first day that is still to do. */
create function lw_unsealed(out account_id uuid, out agency_id uuid, out day date) returns setof record language sql stable security definer set search_path = public as $$
  select x.account_id, x.agency_id, coalesce((select max(s.day) + 1 from lw_seals s where s.account_id = x.account_id), (x.first at time zone 'UTC')::date) from (select v.account_id, min(v.agency_id::text)::uuid as agency_id, min(v.first_at) as first from lw_views v group by v.account_id) x $$;
create or replace function lw_views_old() returns void language sql security definer set search_path = public as $$
  delete from lw_views where at < now() - interval '6 years 1 month'; delete from lw_seals where day <= (now() - interval '6 years 1 month')::date; delete from lw_kept where at < now() - interval '6 years 1 month';
  delete from lw_proofs p where not exists (select 1 from lw_seals s where s.account_id = p.account_id) $$;
do $$ declare f text; begin foreach f in array array['lw_try(jsonb, text)', 'lw_show(jsonb)', 'lw_hide_rest()', 'lw_day(uuid, date)', 'lw_unsealed()', 'lw_views_old()'] loop
  execute format('revoke all on function %s from public', f); execute format('grant execute on function %s to nexus_app', f); end loop; end $$;
revoke all on function lw_keep(), lw_keep_name(), lw_hide() from public;

/* Which key a hosted website has for its emails. */
alter table wh_sites add column mail_mark text;
