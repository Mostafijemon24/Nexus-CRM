/* A row can only point to rows of the same place. Until now some links named only the number of the other row, so the program alone had to look whose it is.
   key: what both rows must share. With agency_id where the other table also has rows of the agency itself. Links that are wrong already are taken away first. */
create function same_place(t text, col text, r text, key text) returns void language plpgsql as $$
declare k record; n text; begin
  select c.conname, c.confdeltype, a.attnotnull into k from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.conrelid = t::regclass and c.confrelid = r::regclass and cardinality(c.conkey) = 1 and a.attname = col;
  if not exists (select 1 from pg_constraint c where c.conrelid = r::regclass and c.contype in ('p', 'u') and (select array_agg(a.attname::text order by a.attname) from pg_attribute a where a.attrelid = c.conrelid and a.attnum = any (c.conkey)) = (select array_agg(x order by x) from unnest(array['id', key]) x)) then
    execute format('alter table %I add unique (id, %I)', r, key); end if;
  if k.attnotnull then execute format('delete from %I x using %I y where y.id = x.%I and y.%I <> x.%I', t, r, col, key, key);
  else execute format('update %I x set %I = null from %I y where y.id = x.%I and y.%I <> x.%I', t, col, r, col, key, key); end if;
  if k.conname is not null then execute format('alter table %I drop constraint %I', t, k.conname); end if;
  execute format('alter table %I add constraint %I foreign key (%I, %I) references %I (id, %I) on delete %s', t, t || '_' || col || '_place', col, key, r, key, case k.confdeltype when 'c' then 'cascade' when 'n' then format('set null (%I)', col) else 'no action' end);
end $$;
do $$ declare x text; w text[]; begin
  foreach x in array array[
    'ai_jobs run_id workflow_runs account_id', 'ai_jobs talk_id ai_talks account_id', 'ai_talks visitor_id chat_visitors account_id', 'ca_calls channel_id channels account_id', 'ca_notes channel_id channels account_id', 'ca_people channel_id channels account_id',
    'data_rules stage_id stages account_id', 'lead_forms stage_id stages account_id', 'leads deal_id deals account_id', 'loyalty_codes coupon_id coupons account_id', 'manual_actions workflow_id workflows account_id', 'mb_pushes notice_id notices account_id',
    'messages visitor_id chat_visitors account_id', 'meta_jobs run_id workflow_runs account_id', 'meta_news channel_id channels account_id', 'numbers channel_id channels account_id', 'partner_media asset_id assets account_id', 'partners coupon_id coupons account_id',
    'playbooks stage_id stages account_id', 'post_comments dm_id messages account_id', 'wa_numbers channel_id channels account_id',
    'bk_books connection_id connections agency_id', 'md_videos connection_id connections agency_id', 'outside_events connection_id connections agency_id', 'outside_links connection_id connections agency_id', 'nt_readers login_id pay_logins agency_id',
    'restores backup_id backups agency_id'] loop
    w := string_to_array(x, ' '); perform same_place(w[1], w[2], w[3], w[4]); end loop;
end $$;
drop function same_place;

/* Functions that work with the rights of the owner: a temporary table of the caller must never stand in for a real one. */
do $$ declare f regprocedure; begin
  for f in select oid from pg_proc where prosecdef and pronamespace = 'public'::regnamespace loop execute format('alter function %s set search_path = public, pg_temp', f); end loop;
end $$;
revoke insert, update, delete, truncate on migrations from nexus_app;

/* A name that somebody only typed holds nothing. Only one agency can have shown that it is theirs. */
alter table agencies drop constraint agencies_custom_domain_key;
create unique index agencies_domain on agencies (custom_domain) where domain_ok;
create policy work_hosts on page_domains for update using (app_scope() = 'system');

/* The address of a deleted agency stays closed for half a year: its customers still have links to it. Only the owner of the platform can give it away before. */
alter table old_hosts alter agency_id drop not null, drop constraint old_hosts_agency_id_fkey, add foreign key (agency_id) references agencies on delete set null;
create or replace function keep_slug() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$ begin
  if tg_op = 'DELETE' then insert into old_hosts values (old.slug, null, now() + interval '180 days') on conflict (slug) do update set agency_id = null, until = excluded.until; return null; end if;
  if app_scope() = 'platform' then delete from old_hosts where slug = new.slug and agency_id is null; end if;
  if exists (select 1 from old_hosts where slug = new.slug and agency_id is distinct from new.id and until > now()) then raise exception 'This address belonged to another agency' using errcode = '23505'; end if;
  if tg_op = 'UPDATE' and old.slug <> new.slug then delete from old_hosts where slug = new.slug; insert into old_hosts values (old.slug, new.id, now() + interval '180 days') on conflict (slug) do update set agency_id = excluded.agency_id, until = excluded.until; end if;
  return new; end $$;
create trigger keep_slug_after after delete on agencies for each row execute function keep_slug();
