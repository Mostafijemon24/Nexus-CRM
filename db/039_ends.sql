-- Small ends of many areas: closed days in more places, expenses, ads at Microsoft, prices for websites, films.

/** The closed days of a business between two days. k: what asks (see pf_acts), nothing: whatever the switches say. */
create function pf_days(ac uuid, k text, a date, b date) returns setof text language sql stable security definer set search_path = public as $$
  select distinct to_char(d, 'YYYY-MM-DD') from accounts x, jsonb_array_elements(case jsonb_typeof(x.profile->'holidays') when 'array' then x.profile->'holidays' else '[]' end) h,
    lateral generate_series(greatest(a, (h->>'from')::date)::timestamp, least(b, coalesce(nullif(h->>'to', ''), h->>'from')::date)::timestamp, interval '1 day') d
  where x.id = ac and (k is null or pf_acts(ac, k)) order by 1 $$;
revoke all on function pf_days(uuid, text, date, date) from public; grant execute on function pf_days(uuid, text, date, date) to nexus_app;

/* Money that was spent. amount holds the tax, tax is the part of it. Deleted ones stay as a row, so that the accounting program hears about it. */
create table expenses (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, day date not null, supplier text not null, category text not null default 'Other', amount bigint not null check (amount > 0), tax bigint not null default 0 check (tax >= 0 and tax <= amount), currency text not null,
  paid text not null default 'Bank' check (paid in ('Bank', 'Card', 'Cash')), note text, contact_id uuid, project_id uuid, user_id uuid references users on delete set null, deleted_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (project_id, account_id) references projects (id, account_id) on delete set null (project_id), unique (id, account_id));
create index on expenses (account_id, day desc) where deleted_at is null; create index on expenses (contact_id); create index on expenses (project_id);
create table expense_files (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, expense_id uuid not null unique, name text not null, type text not null, size int not null, data bytea not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (expense_id, account_id) references expenses (id, account_id) on delete cascade);
select tenant('expenses'), tenant('expense_files');
alter table bk_jobs drop constraint bk_jobs_kind_check, add constraint bk_jobs_kind_check check (kind in ('customer', 'product', 'invoice', 'payment', 'sale', 'refund', 'expense'));
alter table bk_links drop constraint bk_links_kind_check, add constraint bk_links_kind_check check (kind in ('customer', 'product', 'invoice', 'payment', 'credit', 'expense'));

/* Microsoft Advertising beside the other ad networks. Adds a word to a check and keeps what is allowed already. */
do $$ declare x record; d text; begin
  for x in select * from (values ('ad_campaigns', 'ad_campaigns_provider_check', 'microsoft'), ('ax_clicks', 'ax_clicks_kind_check', 'msclkid'), ('ax_rules', 'ax_rules_net_check', 'microsoft')) v (t, c, w) loop
    select pg_get_constraintdef(oid) into strict d from pg_constraint where conname = x.c and conrelid = x.t::regclass; if d not like '%ARRAY[%' then raise exception 'check % has another shape', x.c; end if;
    execute format('alter table %I drop constraint %I, add constraint %I %s', x.t, x.c, x.c, regexp_replace(d, 'ARRAY\[', 'ARRAY[' || quote_literal(x.w) || '::text, '));
  end loop;
end $$;

/* ---- WordPress websites: a price of the agency, and a look from outside ----
   The price stands with the other prices of the agency (resell.margins and plan_subs.extra), key wp_site: US dollars for one website and one month. */
alter table usage drop constraint usage_kind_check, add constraint usage_kind_check check (kind in ('sms', 'call', 'email', 'ai', 'voice', 'other', 'whatsapp', 'website'));
create function wp_price(ag uuid, ac uuid) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select coalesce((s.extra->'margin'->>'wp_site')::numeric, (r.margins->>'wp_site')::numeric) from resell r left join plan_subs s on s.agency_id = r.agency_id and s.account_id = ac where r.agency_id = ag and r.is_on), 0) $$;
/* One line in the ledger for each website and month. The first one counts only the days that are left of the month. */
create function wp_book(site uuid) returns boolean language plpgsql security definer set search_path = public as $$
declare w wh_sites; i uuid; p numeric; name_ text; d date := (now() at time zone 'UTC')::date; m date := date_trunc('month', d)::date; days int := extract(day from (m + interval '1 month' - interval '1 day')); part numeric := 1;
begin
  if app_scope() <> 'system' then raise exception 'wrong scope'; end if; select * into w from wh_sites where id = site and parent_id is null and status in ('Online', 'Stopped'); if not found then return false; end if;
  p := wp_price(w.agency_id, w.account_id); if p <= 0 then return false; end if;
  if not exists (select 1 from usage where agency_id = w.agency_id and source = 'WordPress' and sid = w.id || ':' || to_char(m - 1, 'YYYY-MM')) then part := (days - extract(day from d) + 1) / days; end if;
  select name into name_ from accounts where id = w.account_id; p := round(p * part, 2);
  insert into usage (agency_id, account_id, account_name, at, kind, qty, unit, cost, price, currency, payer, source, sid, ref, note) values (w.agency_id, w.account_id, coalesce(name_, ''), now(), 'website', round(part, 3), 'months', 0, p, 'USD', 'own', 'WordPress', w.id || ':' || to_char(m, 'YYYY-MM'), w.id, left(w.name || ' (' || w.host || ')', 200)) on conflict do nothing returning id into i;
  if i is null then return false; end if; if p > 0 then perform wallet_put(w.agency_id, w.account_id, 'Used', -p, null, i, null, null); end if; return true;
end $$;
revoke all on function wp_price(uuid, uuid), wp_book(uuid) from public; grant execute on function wp_price(uuid, uuid), wp_book(uuid) to nexus_app;
/* What the CRM itself sees when it opens a website like a visitor. */
alter table wh_sites add column out_at timestamptz, add column out_ok_at timestamptz, add column out_fails int not null default 0, add column out_error text, add column out_down_at timestamptz;
alter table wh_days add column out_checks int not null default 0, add column out_fails int not null default 0;

/* Films that are cut from other films: shortened, joined, with a title and a logo on top. */
alter table md_videos drop constraint md_videos_how_check, add constraint md_videos_how_check check (how in ('ai', 'slides', 'edit'));
