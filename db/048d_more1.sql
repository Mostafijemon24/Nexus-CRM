/* Barcodes, exchange rates, link pages, click maps, Google Sheets, cards for phones. */

/* A code to scan on a product, or on one size or colour of it. */
alter table products add column barcode text; alter table sh_variants add column barcode text;
create index on products (account_id, barcode) where barcode is not null; create index on sh_variants (account_id, barcode) where barcode is not null;
/* What was sold at the till leaves the stock when the invoice is paid, once. */
create function mz_till() returns trigger language plpgsql as $$ declare i jsonb; begin
  for i in select x from jsonb_array_elements(new.doc->'items') x where x ? 'product' and jsonb_typeof(x->'product') = 'string' order by x->>'product', x->>'variant' loop
    if i ? 'variant' then update sh_variants set stock = greatest(0, stock - ceil((i->>'qty')::numeric)::int) where id = (i->>'variant')::uuid and stock is not null; end if;
    update products set sold = sold + ceil((i->>'qty')::numeric)::int, stock = case when stock is null or i ? 'variant' then stock else greatest(0, stock - ceil((i->>'qty')::numeric)::int) end where id = (i->>'product')::uuid;
  end loop; new.doc := new.doc || '{"till":"done"}'; return new; end $$;
create trigger mz_till before update of status on invoices for each row when (new.status = 'Paid' and old.status <> 'Paid' and new.doc->>'till' = 'open') execute function mz_till();

/* Exchange rates of an agency: 1 base = rate quote. Typed by hand, or fetched once a day. */
create table mz_rate_set (
  agency_id uuid primary key references agencies on delete cascade, mode text not null default 'Typed' check (mode in ('Typed', 'Fetched')), base text not null default 'USD' check (base ~ '^[A-Z]{3}$'), source text not null default 'open' check (source in ('open', 'ecb', 'own')),
  url text, head text, key_enc text, error text, tried_at timestamptz, got_at timestamptz, updated_at timestamptz not null default now());
create table mz_rates (
  agency_id uuid not null references agencies on delete cascade, base text not null check (base ~ '^[A-Z]{3}$'), quote text not null check (quote ~ '^[A-Z]{3}$' and quote <> base), day date not null, rate numeric not null check (rate > 0), source text not null default 'Typed', at timestamptz not null default now(),
  primary key (agency_id, base, quote, day));
create index on mz_rates (agency_id, quote, day desc);
select agency_table('mz_rate_set'), agency_table('mz_rates', true);
create function mz_dec(c text) returns int language sql immutable as $$ select case when c in ('BIF','CLP','DJF','GNF','ISK','JPY','KMF','KRW','MGA','PYG','RWF','UGX','VND','VUV','XAF','XOF','XPF') then 0 when c in ('BHD','JOD','KWD','OMR','TND') then 3 else 2 end $$;
/* The rate of a day: of that day, else the newest one before it, else the first one after it. Straight, turned round, or through a third currency. */
create function mz_rate(ag uuid, f text, t text, d date) returns table (rate numeric, day date, source text) language sql stable as $$
  with r as (select distinct on (base, quote) base, quote, x.rate, x.day, x.source from mz_rates x where agency_id = ag and x.quote in (f, t) order by base, quote, x.day > d, case when x.day > d then x.day - d else d - x.day end)
  select 1::numeric, d, 'Same' where f = t
  union all (select y.rate, y.day, y.source from (
    select 1 as o, r.rate, r.day, r.source from r where base = f and quote = t union all select 1, 1 / r.rate, r.day, r.source from r where base = t and quote = f
    union all select 2, b.rate / a.rate, least(a.day, b.day), a.source from r a join r b on b.base = a.base and b.quote = t where a.quote = f) y where f <> t order by abs(y.day - d), y.o limit 1) $$;
/* An amount in the smallest unit of f, in the smallest unit of t. Empty when no rate is known. */
create function mz_in(n numeric, f text, t text, d date) returns numeric language sql stable as $$ select case when f = t then n else round(n * (select rate from mz_rate(app_agency(), f, t, d)) * power(10::numeric, mz_dec(t) - mz_dec(f))) end $$;
/* A deal agreed in another currency keeps what was agreed; value stays in the currency of the account. */
alter table deals add column own_value numeric(16, 3) check (own_value >= 0), add column own_currency text check (own_currency ~ '^[A-Z]{3}$'), add column own_rate numeric check (own_rate > 0), add column own_day date;
alter table deals add constraint deals_own check ((own_currency is null) = (own_value is null) and (own_currency is null) = (own_rate is null) and (own_currency is null) = (own_day is null));
/* Who writes a new value in the currency of the account (an automation, an import, another program) replaces what was agreed in the other one. */
create function mz_deal() returns trigger language plpgsql as $$ begin
  if new.own_currency is not null and new.value is distinct from old.value and (new.own_value, new.own_currency, new.own_rate, new.own_day) is not distinct from (old.own_value, old.own_currency, old.own_rate, old.own_day) then new.own_value := null; new.own_currency := null; new.own_rate := null; new.own_day := null; end if; return new; end $$;
create trigger mz_deal before update of value on deals for each row execute function mz_deal();

/* How often each link of a page was pressed. Only sums, nothing about people. */
create table mz_links (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, design_id uuid not null, link text not null check (link ~ '^[A-Za-z0-9_-]{1,40}$'), day date not null, device text not null check (device in ('Phone', 'Tablet', 'Computer')), n int not null default 1,
  unique (design_id, link, day, device), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (design_id, account_id) references designs (id, account_id) on delete cascade);
/* Where people press and how far they scroll. click: a place inside a block in steps of a twentieth. depth: the tenth of the page that was reached. */
create table mz_heat (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, design_id uuid not null, step int not null, device text not null check (device in ('Phone', 'Tablet', 'Computer')), day date not null, kind text not null check (kind in ('click', 'depth')), block text not null default '', x smallint not null default 0 check (x between 0 and 20), y smallint not null default 0 check (y between 0 and 20), n int not null default 1,
  unique (design_id, step, device, day, kind, block, x, y), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (design_id, account_id) references designs (id, account_id) on delete cascade);
create index on mz_heat (day); create index on mz_links (day);
select tenant('mz_links', true), tenant('mz_heat', true);

/* Work for Google Sheets that an automation waits for. */
create table mz_sheet_jobs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, run_id uuid not null, step text not null, data jsonb not null, status text not null default 'Queued' check (status in ('Queued', 'Working', 'Done', 'Failed')), result jsonb, error text, tries int not null default 0, due_at timestamptz not null default now(), created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (run_id, account_id) references workflow_runs (id, account_id) on delete cascade);
create index on mz_sheet_jobs (due_at) where status in ('Queued', 'Working');
/* Sheets that are watched for new rows, one for each start of an automation. */
create table mz_sheet_watch (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, workflow_id uuid not null, node text not null, place text not null, seen int, error text, due_at timestamptz not null default now(), unique (workflow_id, node),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (workflow_id, account_id) references workflows (id, account_id) on delete cascade);
/* Answers of a form or page go into a sheet. */
create table mz_sheet_forms (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, form_id uuid, design_id uuid, sheet text not null, title text not null default '', tab text not null, is_on boolean not null default true, error text, sent int not null default 0, last_at timestamptz, since timestamptz not null default now(), created_at timestamptz not null default now(),
  check (num_nonnulls(form_id, design_id) = 1), unique (id, account_id), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (form_id, account_id) references forms (id, account_id) on delete cascade, foreign key (design_id, account_id) references designs (id, account_id) on delete cascade);
create table mz_sheet_sent (
  link_id uuid not null, entry_id uuid not null, agency_id uuid not null, account_id uuid not null, state text not null default 'Queued' check (state in ('Queued', 'Working', 'Done', 'Failed')), tries int not null default 0, due_at timestamptz not null default now(), primary key (link_id, entry_id),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (link_id, account_id) references mz_sheet_forms (id, account_id) on delete cascade, foreign key (entry_id, account_id) references form_entries (id, account_id) on delete cascade);
create index on mz_sheet_sent (due_at) where state in ('Queued', 'Working');
select tenant('mz_sheet_jobs', true), tenant('mz_sheet_watch', true), tenant('mz_sheet_forms', true), tenant('mz_sheet_sent', true);
create function mz_entry() returns trigger language plpgsql as $$ begin
  insert into mz_sheet_sent (link_id, entry_id, agency_id, account_id) select f.id, new.id, new.agency_id, new.account_id from mz_sheet_forms f where f.account_id = new.account_id and f.is_on and (f.form_id = new.form_id or f.design_id = new.design_id) on conflict do nothing; return null; end $$;
create trigger mz_entry after insert on form_entries for each row when (new.state = 'ok') execute function mz_entry();
create trigger mz_entry_ok after update of state on form_entries for each row when (new.state = 'ok' and old.state is distinct from 'ok') execute function mz_entry();

/* Cards for Apple Wallet and Google Wallet. Without an account the keys are those of the agency, for all its clients. */
create table mz_wallets (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, account_id uuid, kind text not null check (kind in ('Apple', 'Google')), secret_enc text, info jsonb not null default '{}', error text, updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique nulls not distinct (agency_id, account_id, kind));
alter table mz_wallets enable row level security;
create policy own on mz_wallets using (case app_scope() when 'account' then agency_id = app_agency() and account_id = app_account() when 'agency' then agency_id = app_agency() when 'system' then true else false end);
create policy see on mz_wallets for select using (app_scope() = 'account' and agency_id = app_agency() and account_id is null);
grant select, insert, update, delete on mz_wallets to nexus_app;
create table mz_wallet_look (id uuid primary key default gen_random_uuid(), account_id uuid not null unique, agency_id uuid not null, doc jsonb not null default '{}', foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create table mz_passes (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, what text not null check (what in ('loyalty', 'ticket', 'gift')), ref uuid not null, place text not null check (place in ('Apple', 'Google')), token text not null default encode(gen_random_bytes(24), 'hex'), mark text not null default '', changed_at timestamptz not null default now(), looked_at timestamptz not null default now(), tries int not null default 0, error text, created_at timestamptz not null default now(),
  unique (account_id, what, ref, place), unique (id, account_id), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on mz_passes (looked_at);
create table mz_pass_phones (
  pass_id uuid not null, device text not null, agency_id uuid not null, account_id uuid not null, push text not null, created_at timestamptz not null default now(), primary key (pass_id, device),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (pass_id, account_id) references mz_passes (id, account_id) on delete cascade);
create index on mz_pass_phones (device);
select tenant('mz_wallet_look', false, true), tenant('mz_passes', true, true), tenant('mz_pass_phones', true, true);
/* What changed is looked at next, everything else once a day. */
create function mz_pass_news() returns trigger language plpgsql as $$ begin
  if tg_table_name = 'sh_events' then update mz_passes set looked_at = 'epoch' where what = 'ticket' and ref in (select id from sh_tickets where event_id = new.id);
  else update mz_passes set looked_at = 'epoch' where ref = new.id and what = case tg_table_name when 'loyalty_cards' then 'loyalty' when 'gift_cards' then 'gift' else 'ticket' end; end if; return null; end $$;
create trigger mz_pass after update of balance, tier, is_on on loyalty_cards for each row execute function mz_pass_news();
create trigger mz_pass after update of balance, is_on, ends_on on gift_cards for each row execute function mz_pass_news();
create trigger mz_pass after update of state, name on sh_tickets for each row execute function mz_pass_news();
create trigger mz_pass after update of name, starts_at, ends_at, place, address, state on sh_events for each row execute function mz_pass_news();

/* Drawings that move (Lottie), kept as the checked text of the file. */
create table mz_lottie (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, w int not null, h int not null, seconds numeric not null default 0, size int not null, doc text not null, user_id uuid references users on delete set null, created_at timestamptz not null default now(),
  unique (id, account_id), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on mz_lottie (account_id, created_at desc);
select tenant('mz_lottie', false, true);
