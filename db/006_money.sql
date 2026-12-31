/* Money: what a business sells, asks for and receives; what an agency sells to its clients and the platform to its agencies; and the ledger of what was used.
   Amounts that people pay are whole numbers in the smallest unit of their currency (cents). Costs of providers are far smaller than a cent and are kept with six decimals. */

/* ---- What a sub-account sells ---- */
create table products (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  name text not null, about text, kind text not null default 'Service' check (kind in ('Physical', 'Digital', 'Service', 'Subscription')),
  price bigint not null check (price >= 0), currency text not null check (currency ~ '^[A-Z]{3}$'),
  every int not null default 1 check (every between 1 and 12), unit text check (unit in ('week', 'month', 'year')), trial int not null default 0 check (trial between 0 and 365),
  stock int, sold int not null default 0, taxed boolean not null default true, collection text, link text, sku text,
  is_on boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), deleted_at timestamptz,
  check ((kind = 'Subscription') = (unit is not null)),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on products (account_id, created_at desc);
create table taxes (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  name text not null, rate numeric(7, 4) not null check (rate >= 0 and rate <= 100), region text, included boolean not null default false, usual boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on taxes (account_id);
create table coupons (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  code text not null check (code ~ '^[A-Z0-9_-]{2,40}$'), kind text not null check (kind in ('percent', 'amount')), value bigint not null check (value > 0), -- percent: hundredths of a percent
  currency text, always boolean not null default false, -- a subscription: every payment, or only the first
  used int not null default 0, max_uses int, starts_on date, ends_on date, products uuid[] not null default '{}', is_on boolean not null default true,
  created_at timestamptz not null default now(), check (kind = 'amount' or value <= 10000),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, code));
create table gift_cards (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, contact_id uuid,
  code text not null, value bigint not null check (value > 0), balance bigint not null check (balance >= 0), currency text not null, name text, email text, message text, ends_on date, is_on boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (account_id, code), check (balance <= value));

/* ---- How a sub-account asks for money ---- */
create table money_settings (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null unique, data jsonb not null default '{}', next_invoice int not null default 1001, next_estimate int not null default 1, next_order int not null default 1001,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create table invoice_plans (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, contact_id uuid not null,
  doc jsonb not null, currency text not null, total bigint not null, every int not null default 1 check (every between 1 and 12), unit text not null check (unit in ('week', 'month', 'year')), next_on date not null, start_on date not null, n int not null default 0, ends_on date, send_by text not null default 'Email' check (send_by in ('Email', 'SMS', 'Draft')), is_on boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (id, account_id));
create index on invoice_plans (next_on) where is_on;
/* Invoices and estimates. doc holds what is written on it: { items: [{ product, name, about, qty, price, taxed }], discount: { k, v }, taxes: [{ name, rate, included }], notes, terms } */
create table invoices (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, contact_id uuid,
  code text not null default replace(gen_random_uuid()::text, '-', '') unique, -- the public address
  kind text not null default 'Invoice' check (kind in ('Invoice', 'Estimate')), number text not null, title text not null default '', doc jsonb not null default '{}',
  status text not null default 'Draft' check (status in ('Draft', 'Sent', 'Partial', 'Paid', 'Void', 'Accepted', 'Declined')),
  currency text not null, subtotal bigint not null default 0, discount bigint not null default 0, tax bigint not null default 0, total bigint not null default 0, paid bigint not null default 0 check (paid >= 0),
  issued_on date not null default current_date, due_on date, partial boolean not null default false, tips boolean not null default false,
  plan_id uuid, estimate_id uuid, document_id uuid, user_id uuid references users on delete set null,
  sent_at timestamptz, sent_by text, viewed_at timestamptz, paid_at timestamptz, decided_at timestamptz, decided_note text, late boolean not null default false, reminded int[] not null default '{}',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id), unique (account_id, kind, number),
  check (kind = 'Estimate' or status not in ('Accepted', 'Declined')), check (kind = 'Invoice' or status not in ('Partial', 'Paid')));
create index on invoices (account_id, kind, created_at desc);
create index on invoices (contact_id);
create index on invoices (due_on) where kind = 'Invoice' and status in ('Sent', 'Partial');
/* Contracts and proposals. body: a list of blocks. Once it was sent, text is frozen: sha is the fingerprint of exactly what people signed. */
create table documents (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, contact_id uuid,
  name text not null, template boolean not null default false, body jsonb not null default '[]', status text not null default 'Draft' check (status in ('Draft', 'Sent', 'Viewed', 'Signed', 'Declined', 'Expired')),
  currency text not null, total bigint not null default 0, pay boolean not null default false, invoice_id uuid, ordered boolean not null default false, ends_on date, sha text, log jsonb not null default '[]', user_id uuid references users on delete set null,
  sent_at timestamptz, done_at timestamptz, archived_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id));
create index on documents (account_id, created_at desc);
create table signers (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, document_id uuid not null, contact_id uuid, code text not null default replace(gen_random_uuid()::text, '-', '') unique,
  n int not null default 1, name text not null, email text, phone text, status text not null default 'Waiting' check (status in ('Waiting', 'Sent', 'Viewed', 'Signed', 'Declined')),
  answers jsonb not null default '{}', sign_name text, drawing text, ip inet, agent text, note text, viewed_at timestamptz, signed_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (document_id, account_id) references documents (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id));
create index on signers (document_id, n);
create table pay_links (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  name text not null, slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,60}$'), about text, currency text not null, items jsonb not null default '[]', -- [{ product, qty, choose }]
  own_amount boolean not null default false, least bigint not null default 0, tips boolean not null default false, codes boolean not null default true, ask_phone boolean not null default false, ask_address boolean not null default false, thanks text, next_url text, max_uses int, is_on boolean not null default true,
  created_at timestamptz not null default now(), deleted_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (agency_id, slug));
create table orders (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, contact_id uuid, link_id uuid, entry_id uuid, code text not null default replace(gen_random_uuid()::text, '-', '') unique,
  number text not null, items jsonb not null default '[]', currency text not null, subtotal bigint not null default 0, discount bigint not null default 0, tax bigint not null default 0, tip bigint not null default 0, gift bigint not null default 0, total bigint not null default 0,
  coupon_id uuid, gift_id uuid, gift_held boolean not null default false, source text, address text, status text not null default 'Open' check (status in ('Open', 'Left', 'Paid', 'Refunded', 'Cancelled')), fulfilled_at timestamptz,
  created_at timestamptz not null default now(), paid_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id));
create index on orders (account_id, created_at desc);
create index on orders (contact_id);
create index on orders (created_at) where status = 'Open';
create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, contact_id uuid, order_id uuid,
  name text not null, amount bigint not null, currency text not null, every int not null default 1, unit text not null, provider text not null, provider_id text not null, customer text,
  status text not null check (status in ('Trial', 'Active', 'Paused', 'Failed', 'Cancelled')), next_at timestamptz, tries int not null default 0, retry_at timestamptz, ends boolean not null default false,
  created_at timestamptz not null default now(), cancelled_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id), unique (account_id, provider_id));
create index on subscriptions (contact_id);
create table payments (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, contact_id uuid, invoice_id uuid, order_id uuid, subscription_id uuid,
  provider text not null check (provider in ('Stripe', 'PayPal', 'Manual', 'Gift card')), provider_id text, method text, currency text not null,
  amount bigint not null check (amount >= 0), tip bigint not null default 0, refunded bigint not null default 0,
  status text not null check (status in ('Paid', 'Failed', 'Refunded', 'Partly refunded', 'Disputed')), error text, note text, items jsonb not null default '[]', live boolean not null default true, user_id uuid references users on delete set null,
  at timestamptz not null default now(), check (refunded >= 0 and refunded <= amount),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id), unique (account_id, provider, provider_id));
create index on payments (account_id, at desc);
create index on payments (contact_id);
create index on payments (invoice_id);
create index on payments (order_id);
create table refunds (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, payment_id uuid not null,
  amount bigint not null check (amount > 0), status text not null default 'Done' check (status in ('Waiting', 'Done', 'Failed')), provider_id text, reason text, error text, user_id uuid references users on delete set null, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (payment_id, account_id) references payments (id, account_id) on delete cascade, unique (account_id, provider_id));

/* ---- Logins at Stripe and PayPal, on three levels ----
   With an account: that business gets the money. Without: the agency gets it from its clients. Without an agency: the platform gets it from the agencies. */
create table pay_logins (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid references agencies on delete cascade, account_id uuid,
  kind text not null check (kind in ('Stripe', 'PayPal')), config jsonb not null default '{}', secret_enc text not null, hook text not null unique, error text, seen_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, check (account_id is null or agency_id is not null));
create unique index on pay_logins (coalesce(agency_id, '00000000-0000-0000-0000-000000000000'), coalesce(account_id, '00000000-0000-0000-0000-000000000000'), kind);
/* One visit to the payment page of a provider. What comes back is believed only when it belongs to one of these. */
create table pay_tries (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid references agencies on delete cascade, account_id uuid,
  what text not null check (what in ('invoice', 'order', 'subscription', 'plan', 'topup', 'signup', 'card')), ref uuid, provider text not null, provider_id text, amount bigint not null default 0, tip bigint not null default 0, currency text not null, status text not null default 'Open' check (status in ('Open', 'Done', 'Failed')), data jsonb not null default '{}', check_at timestamptz not null default now() + interval '2 minutes', created_at timestamptz not null default now(), done_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create unique index on pay_tries (provider, provider_id) where provider_id is not null;
create index on pay_tries (check_at) where status = 'Open';
/* News from a provider that was handled already. They send the same thing again when they are not sure. */
create table pay_news (login_id uuid not null references pay_logins on delete cascade, event text not null, at timestamptz not null default now(), primary key (login_id, event));

/* ---- What agencies and the platform sell ----
   A plan with an agency is for sub-accounts. A plan without one is for agencies. */
create table plans (
  id uuid primary key default gen_random_uuid(), agency_id uuid references agencies on delete cascade,
  name text not null, about text, currency text not null default 'USD', month bigint not null check (month >= 0), year bigint check (year >= 0), features text[] not null default '{}', limits jsonb not null default '{}', credit numeric(14, 6) not null default 0 check (credit >= 0),
  trial int not null default 14 check (trial between 0 and 365), card_first boolean not null default true, snapshot_id uuid, is_public boolean not null default true, position int not null default 0, created_at timestamptz not null default now(), deleted_at timestamptz);
create index on plans (agency_id);
/* Who has which plan. No row: everything is allowed and nothing is billed. */
create table plan_subs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, account_id uuid,
  plan_id uuid references plans on delete set null, unit text not null default 'month' check (unit in ('month', 'year')), status text not null default 'Active' check (status in ('Trial', 'Active', 'Late', 'Paused', 'Cancelled')),
  free boolean not null default false, extra jsonb not null default '{}', -- { on: [], off: [], limits: {}, margin: {} } for this client only
  customer text, card text, provider_id text, until timestamptz, ends boolean not null default false, late_at timestamptz, told int[] not null default '{}', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create unique index on plan_subs (agency_id, coalesce(account_id, '00000000-0000-0000-0000-000000000000'));
create unique index on plan_subs (provider_id) where provider_id is not null;
/* What an agency or the platform received. Rows are only added. */
create table plan_payments (
  id uuid primary key default gen_random_uuid(), seller uuid, agency_id uuid not null, account_id uuid, name text not null, what text not null, amount bigint not null, currency text not null, status text not null, provider_id text, url text, live boolean not null default true, at timestamptz not null default now());
create unique index on plan_payments (coalesce(seller, '00000000-0000-0000-0000-000000000000'), provider_id, status) where provider_id is not null;
create index on plan_payments (agency_id, at desc);
create table resell (
  agency_id uuid primary key references agencies on delete cascade, is_on boolean not null default false, margins jsonb not null default '{}', stop_empty boolean not null default true, updated_at timestamptz not null default now());
create table wallets (
  account_id uuid primary key, agency_id uuid not null, balance numeric(14, 6) not null default 0, credit numeric(14, 6) not null default 0, credit_on date, low numeric(14, 6) not null default 5, low_told boolean not null default false, auto jsonb not null default '{}', auto_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create table wallet_moves (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, account_name text not null, at timestamptz not null default now(),
  what text not null check (what in ('Added', 'Used', 'Plan credit', 'Plan credit ended', 'Given', 'Taken')), amount numeric(14, 6) not null, balance numeric(14, 6) not null, credit numeric(14, 6) not null, note text, usage_id uuid, ref text, who text);
create unique index on wallet_moves (account_id, ref) where ref is not null;
create index on wallet_moves (account_id, at desc);
create index on wallet_moves (agency_id, at desc);

/* ---- The ledger of what was used ----
   One line for each text, call, email and AI answer, when its price is known. A line is never changed: a correction is a new line. Without a foreign key, so that it outlives the account. */
create table usage (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid, account_name text not null default '', at timestamptz not null, booked_at timestamptz not null default now(),
  kind text not null check (kind in ('sms', 'call', 'email', 'ai', 'voice', 'other')), way text, qty numeric(14, 3) not null default 1, unit text not null,
  cost numeric(14, 6) not null, price numeric(14, 6) not null default 0, currency text not null default 'USD', payer text not null check (payer in ('agency', 'own')),
  source text not null, login text, sid text, ref uuid, note text);
create unique index on usage (agency_id, source, sid) where sid is not null;
create index on usage (account_id, at desc);
create index on usage (agency_id, at desc);
create index on usage (agency_id, source, login, at);
/* Each day of a provider's bill next to what stands in the ledger. */
create table usage_days (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, account_id uuid, source text not null, login text not null, day date not null, currency text not null default 'USD',
  bill numeric(14, 6), items numeric(14, 6) not null default 0, other numeric(14, 6) not null default 0, parts jsonb not null default '{}', checks int not null default 0, checked_at timestamptz,
  unique (agency_id, source, login, day));
create function fixed() returns trigger language plpgsql as $$ begin raise exception 'A ledger cannot be changed'; end $$;
create trigger fixed before update or delete on usage for each row execute function fixed();
create trigger fixed_all before truncate on usage for each statement execute function fixed();
create trigger fixed before update or delete on wallet_moves for each row execute function fixed();
create trigger fixed_all before truncate on wallet_moves for each statement execute function fixed();
create trigger fixed before update or delete on plan_payments for each row execute function fixed();
create trigger fixed_all before truncate on plan_payments for each statement execute function fixed();

/* ---- Copies of a set-up, licences, sign-ups ---- */
create table snapshots (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, name text not null, about text, from_name text not null default '', parts text[] not null, counts jsonb not null default '{}', size int not null default 0, data bytea, version int not null default 1, used int not null default 0, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index on snapshots (agency_id);
create table licences (
  id uuid primary key default gen_random_uuid(), name text not null, email text, key_hash bytea not null unique, hint text not null, servers int not null default 1 check (servers between 1 and 1000), price bigint not null default 0, currency text not null default 'USD', until date, updates_until date, is_on boolean not null default true, note text, created_at timestamptz not null default now());
create table licence_seen (licence_id uuid not null references licences on delete cascade, server text not null, version text, ip inet, first_at timestamptz not null default now(), last_at timestamptz not null default now(), primary key (licence_id, server));
create table sign_ups (
  id uuid primary key default gen_random_uuid(), agency_id uuid references agencies on delete cascade, plan_id uuid references plans on delete cascade, unit text not null default 'month', data jsonb not null, password_hash text, status text not null default 'Open' check (status in ('Open', 'Done')), made uuid, created_at timestamptz not null default now());

/* ---- Who may see what ---- */
do $$ declare t text; begin
  foreach t in array array['products','taxes','coupons','gift_cards','money_settings','invoice_plans','invoices','documents','signers','pay_links','orders','subscriptions','payments','refunds'] loop
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy tenant on %I using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account())$p$, t);
    execute format('grant select, insert, update, delete on %I to nexus_app', t);
  end loop;
  foreach t in array array['invoices','invoice_plans','orders','documents'] loop execute format($p$create policy work on %I using (app_scope() = 'system')$p$, t); end loop;
  foreach t in array array['pay_logins','pay_tries','pay_news','plans','plan_subs','plan_payments','resell','wallets','wallet_moves','usage','usage_days','snapshots','licences','licence_seen','sign_ups'] loop execute format('alter table %I enable row level security', t); end loop;
  /* The same three levels for logins and visits: the account, the agency for itself, the platform for itself. */
  foreach t in array array['pay_logins','pay_tries'] loop
    execute format($p$create policy level on %I using (case app_scope() when 'account' then agency_id = app_agency() and account_id = app_account() when 'agency' then agency_id = app_agency() and account_id is null when 'platform' then agency_id is null when 'system' then true else false end)$p$, t);
    execute format('grant select, insert, update, delete on %I to nexus_app', t);
  end loop;
end $$;
create policy find_hook on pay_logins for select using (app_scope() = 'auth');
create policy work on pay_news using (app_scope() = 'system');
create policy find_link on pay_links for select using (app_scope() = 'agency' and agency_id = app_agency());
create policy find_code on invoices for select using (app_scope() = 'agency' and agency_id = app_agency()); create policy find_code on signers for select using (app_scope() = 'agency' and agency_id = app_agency()); create policy find_code on orders for select using (app_scope() = 'agency' and agency_id = app_agency());
create policy own on plans using ((app_scope() = 'agency' and agency_id = app_agency()) or (app_scope() = 'platform' and agency_id is null));
create policy see on plans for select using (app_scope() in ('auth', 'system') or (app_scope() in ('account', 'agency') and (agency_id = app_agency() or agency_id is null)));
create policy own on plan_subs using ((app_scope() = 'agency' and agency_id = app_agency() and account_id is not null) or (app_scope() = 'platform' and account_id is null) or app_scope() = 'system');
create policy see on plan_subs for select using (app_scope() = 'auth' or (app_scope() = 'agency' and agency_id = app_agency()) or (app_scope() = 'account' and agency_id = app_agency() and (account_id = app_account() or account_id is null)));
create policy add on plan_payments for insert with check (app_scope() = 'system');
create policy see on plan_payments for select using (app_scope() = 'system' or (app_scope() = 'platform' and seller is null) or (app_scope() = 'agency' and agency_id = app_agency()) or (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account()));
create policy own on resell using ((app_scope() = 'agency' and agency_id = app_agency()) or app_scope() = 'system');
create policy see on resell for select using (app_scope() = 'account' and agency_id = app_agency());
create policy see on wallets for select using ((app_scope() = 'agency' and agency_id = app_agency()) or (app_scope() = 'account' and account_id = app_account()) or app_scope() = 'system');
create policy see on wallet_moves for select using ((app_scope() = 'agency' and agency_id = app_agency()) or (app_scope() = 'account' and account_id = app_account()));
create policy see on usage for select using ((app_scope() = 'agency' and agency_id = app_agency()) or (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account()) or app_scope() = 'system');
create policy own on usage_days using ((app_scope() = 'agency' and agency_id = app_agency()) or (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account()) or app_scope() = 'system');
create policy own on snapshots using ((app_scope() = 'agency' and agency_id = app_agency()) or app_scope() = 'system');
create policy own on licences using (app_scope() in ('platform', 'auth')); create policy own on licence_seen using (app_scope() in ('platform', 'auth'));
create policy own on sign_ups using (app_scope() in ('auth', 'system'));
create policy work_accounts on accounts using (app_scope() = 'system'); create policy work_agencies on agencies for update using (app_scope() = 'system');
grant select, insert, update, delete on pay_news, plans, plan_subs, resell, usage_days, snapshots, licences, licence_seen, sign_ups to nexus_app; grant select, insert on plan_payments to nexus_app; grant select on wallets, wallet_moves, usage to nexus_app;

/* ---- Moving money in a wallet ----
   Only these functions write in the wallet and in the ledger. */
create function wallet_put(ag uuid, ac uuid, w text, a numeric, n text, u uuid, r text, p text) returns boolean language plpgsql security definer set search_path = public as $$
declare x wallets; name_ text; from_credit numeric := 0;
begin
  select name into name_ from accounts where id = ac and agency_id = ag; if not found then return false; end if;
  insert into wallets (account_id, agency_id) values (ac, ag) on conflict do nothing; select * into x from wallets where account_id = ac for update;
  if r is not null and exists (select 1 from wallet_moves where account_id = ac and ref = r) then return false; end if;
  if w = 'Used' and a < 0 then from_credit := least(greatest(x.credit, 0), -a); elsif w like 'Plan credit%' then from_credit := -a; end if;
  update wallets set credit = credit - from_credit, balance = balance + a + from_credit, low_told = low_told and balance + a + from_credit < low where account_id = ac returning * into x;
  insert into wallet_moves (agency_id, account_id, account_name, what, amount, balance, credit, note, usage_id, ref, who) values (ag, ac, name_, w, a, x.balance, x.credit, n, u, r, p); return true;
end $$;
revoke all on function wallet_put(uuid, uuid, text, numeric, text, uuid, text, text) from public;
/* Writes one line in the ledger and takes its price out of the wallet when the agency paid the provider and sells on. Returns false when it stands there already. */
create function use_put(ag uuid, ac uuid, k text, w text, q numeric, un text, c numeric, cur text, pays text, src text, l text, s text, r uuid, t timestamptz, n text) returns boolean language plpgsql security definer set search_path = public as $$
declare i uuid; m numeric; p numeric := 0; o jsonb; rs resell; name_ text := '';
begin
  if s is not null and exists (select 1 from usage where agency_id = ag and source = src and sid = s) then return false; end if;
  if ac is not null then select name into name_ from accounts where id = ac and agency_id = ag; if not found then ac := null; name_ := ''; end if; end if;
  if ac is not null and pays = 'agency' and upper(cur) = 'USD' then
    select * into rs from resell where agency_id = ag; select extra->'margin' into o from plan_subs where agency_id = ag and account_id = ac;
    if rs.is_on then m := coalesce((o->>k)::numeric, (rs.margins->>k)::numeric, 1); p := case when k = 'email' then coalesce((o->>k)::numeric, (rs.margins->>k)::numeric, 0) / 1000 * q else c * m end; end if;
  end if;
  insert into usage (agency_id, account_id, account_name, at, kind, way, qty, unit, cost, price, currency, payer, source, login, sid, ref, note) values (ag, ac, coalesce(name_, ''), t, k, w, q, un, c, round(p, 6), upper(cur), pays, src, l, s, r, n) on conflict do nothing returning id into i;
  if i is null then return false; end if; if round(p, 6) <> 0 then perform wallet_put(ag, ac, 'Used', -round(p, 6), null, i, null, null); end if; return true;
end $$;
revoke all on function use_put(uuid, uuid, text, text, numeric, text, numeric, text, text, text, text, text, uuid, timestamptz, text) from public;
create function book_use(ag uuid, ac uuid, k text, w text, q numeric, un text, c numeric, cur text, pays text, src text, l text, s text, r uuid, t timestamptz, n text) returns boolean language plpgsql security definer set search_path = public as $$
begin if app_scope() <> 'system' then raise exception 'wrong scope'; end if; return use_put(ag, ac, k, w, q, un, c, cur, pays, src, l, s, r, t, n); end $$;
create function wallet_move(ac uuid, w text, a numeric, n text, r text, p text) returns boolean language plpgsql security definer set search_path = public as $$
begin
  if app_scope() = 'system' then return wallet_put((select agency_id from accounts where id = ac), ac, w, a, n, null, r, p); end if;
  if app_scope() = 'agency' and w in ('Given', 'Taken') then return wallet_put(app_agency(), ac, w, a, n, null, r, p); end if; raise exception 'wrong scope';
end $$;
create function wallet_set(ac uuid, l numeric, au jsonb) returns void language plpgsql security definer set search_path = public as $$
begin
  if app_scope() not in ('agency', 'account') or (app_scope() = 'account' and ac <> app_account()) or not exists (select 1 from accounts where id = ac and agency_id = app_agency()) then raise exception 'wrong scope'; end if;
  insert into wallets (account_id, agency_id) values (ac, app_agency()) on conflict do nothing; update wallets set low = coalesce(l, low), auto = coalesce(au, auto), auto_at = null where account_id = ac;
end $$;
create function wallet_mark(ac uuid, t boolean, a timestamptz, d date) returns void language plpgsql security definer set search_path = public as $$
begin if app_scope() <> 'system' then raise exception 'wrong scope'; end if; update wallets set low_told = coalesce(t, low_told), auto_at = coalesce(a, auto_at), credit_on = coalesce(d, credit_on) where account_id = ac; end $$;
create function wallet_card(ac uuid, j jsonb) returns void language plpgsql security definer set search_path = public as $$
begin if app_scope() <> 'system' then raise exception 'wrong scope'; end if; insert into wallets (account_id, agency_id) select id, agency_id from accounts where id = ac on conflict do nothing; update wallets set auto = auto || j where account_id = ac; end $$;
revoke all on function wallet_card(uuid, jsonb) from public; grant execute on function wallet_card(uuid, jsonb) to nexus_app;
/* Whether this account may still use what the agency pays for. */
create function wallet_open(ac uuid) returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from resell r join accounts a on a.agency_id = r.agency_id left join wallets w on w.account_id = a.id where a.id = ac and r.is_on and r.stop_empty and coalesce(w.balance, 0) + coalesce(w.credit, 0) <= 0) $$;
revoke all on function book_use(uuid, uuid, text, text, numeric, text, numeric, text, text, text, text, text, uuid, timestamptz, text), wallet_move(uuid, text, numeric, text, text, text), wallet_set(uuid, numeric, jsonb), wallet_mark(uuid, boolean, timestamptz, date), wallet_open(uuid) from public;
grant execute on function book_use(uuid, uuid, text, text, numeric, text, numeric, text, text, text, text, text, uuid, timestamptz, text), wallet_move(uuid, text, numeric, text, text, text), wallet_set(uuid, numeric, jsonb), wallet_mark(uuid, boolean, timestamptz, date), wallet_open(uuid) to nexus_app;
/* Every AI answer goes straight from the AI ledger into this one. */
create function on_ai_usage() returns trigger language plpgsql security definer set search_path = public as $$
begin perform use_put(new.agency_id, new.account_id, case when new.feature ~* 'phone' then 'voice' else 'ai' end, null, 1, 'answers', new.cost, 'USD', case new.key when 'agency' then 'agency' else 'own' end, 'AI', null, new.id::text, new.ref, new.at, new.model); return null; end $$;
create trigger ledger after insert on ai_usage for each row execute function on_ai_usage();
/* Every email that went out. The mailbox is paid as a whole, so one email costs nothing by itself. */
create function on_mail_use() returns trigger language plpgsql security definer set search_path = public as $$
begin perform use_put(new.agency_id, new.account_id, 'email', 'out', 1, 'emails', 0, 'USD', coalesce((select config->>'payer' from channels where account_id = new.account_id and kind = 'email'), 'own'), 'Mailbox', null, new.id::text, new.id, now(), null); return null; end $$;
create trigger ledger after update of status on messages for each row when (new.channel = 'Email' and new.is_out and new.status = 'Sent' and old.status is distinct from 'Sent') execute function on_mail_use();
/* What was used before this version goes in as it was. */
insert into usage (agency_id, account_id, account_name, at, kind, qty, unit, cost, payer, source, sid, ref, note) select agency_id, account_id, account_name, at, case when feature ~* 'phone' then 'voice' else 'ai' end, 1, 'answers', cost, case key when 'agency' then 'agency' else 'own' end, 'AI', id::text, ref, model from ai_usage;

/* What an account may use. null: no plan, so everything. */
create function plan_of(ag uuid, ac uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', s.id, 'plan', p.id, 'name', p.name, 'status', s.status, 'late_at', s.late_at, 'until', s.until, 'free', s.free,
    'features', case when p.id is null then null else to_jsonb(array(select distinct f from unnest(p.features || array(select jsonb_array_elements_text(coalesce(s.extra->'on', '[]')))) f where not coalesce(s.extra->'off', '[]') ? f)) end, 'off', coalesce(s.extra->'off', '[]'), 'limits', coalesce(p.limits, '{}') || coalesce(s.extra->'limits', '{}'))
  from plan_subs s left join plans p on p.id = s.plan_id where s.agency_id = ag and s.account_id is not distinct from ac $$;
revoke all on function plan_of(uuid, uuid) from public; grant execute on function plan_of(uuid, uuid) to nexus_app;

/* ---- News for automations ---- */
alter table messages add column priced boolean not null default false;
create function on_invoice() returns trigger language plpgsql security definer set search_path = public as $$
declare d jsonb := jsonb_build_object('invoice', new.id, 'status', new.status, 'kind', new.kind);
begin
  if new.kind = 'Estimate' then
    if tg_op = 'INSERT' then if new.status <> 'Draft' then perform emit(new.agency_id, new.account_id, 'estimate', new.contact_id, d); end if;
    elsif new.status is distinct from old.status and new.status <> 'Draft' then perform emit(new.agency_id, new.account_id, 'estimate', new.contact_id, d);
    elsif new.viewed_at is not null and old.viewed_at is null then perform emit(new.agency_id, new.account_id, 'estimate', new.contact_id, d || '{"status":"Viewed"}'); end if; return null;
  end if;
  if tg_op = 'INSERT' then if new.status = 'Sent' then perform emit(new.agency_id, new.account_id, 'invoice', new.contact_id, d); end if; return null; end if;
  if new.status is distinct from old.status and new.status in ('Sent', 'Partial', 'Paid') and not (new.status = 'Sent' and old.status in ('Partial', 'Paid')) then perform emit(new.agency_id, new.account_id, 'invoice', new.contact_id, d); end if;
  if new.viewed_at is not null and old.viewed_at is null then perform emit(new.agency_id, new.account_id, 'invoice', new.contact_id, d || '{"status":"Viewed"}'); end if;
  if new.late and not old.late then perform emit(new.agency_id, new.account_id, 'invoice', new.contact_id, d || '{"status":"Overdue"}'); end if; return null;
end $$;
create trigger news after insert or update on invoices for each row execute function on_invoice();
create function on_payment() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'Paid' then perform emit(new.agency_id, new.account_id, 'paid', new.contact_id, jsonb_build_object('payment', new.id, 'invoice', new.invoice_id, 'order', new.order_id, 'subscription', new.subscription_id, 'amount', new.amount, 'products', coalesce((select jsonb_agg(x->'product') from jsonb_array_elements(new.items) x where x->>'product' is not null), '[]')));
  elsif new.status = 'Failed' then perform emit(new.agency_id, new.account_id, 'pay_failed', new.contact_id, jsonb_build_object('payment', new.id, 'invoice', new.invoice_id, 'order', new.order_id, 'subscription', new.subscription_id)); end if; return null;
end $$;
create trigger news after insert on payments for each row execute function on_payment();
create function on_order() returns trigger language plpgsql security definer set search_path = public as $$
begin if new.status = 'Left' and old.status = 'Open' then perform emit(new.agency_id, new.account_id, 'left_order', new.contact_id, jsonb_build_object('order', new.id)); end if; return null; end $$;
create trigger news after update on orders for each row execute function on_order();
create function on_subscription() returns trigger language plpgsql security definer set search_path = public as $$
begin if tg_op = 'INSERT' or new.status is distinct from old.status then perform emit(new.agency_id, new.account_id, 'subscription', new.contact_id, jsonb_build_object('subscription', new.id, 'status', new.status)); end if; return null; end $$;
create trigger news after insert or update on subscriptions for each row execute function on_subscription();
create function on_document() returns trigger language plpgsql security definer set search_path = public as $$
begin if not new.template and new.status is distinct from old.status and new.status <> 'Draft' then perform emit(new.agency_id, new.account_id, 'document', new.contact_id, jsonb_build_object('document', new.id, 'status', new.status)); end if; return null; end $$;
create trigger news after update on documents for each row execute function on_document();
/* Whether the plan of an account has a part of the program. No plan: everything. */
create function may(ac uuid, f text) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select (p.features @> array[f] or coalesce(s.extra->'on', '[]') ? f) and not coalesce(s.extra->'off', '[]') ? f and s.status not in ('Paused', 'Cancelled') from plan_subs s join plans p on p.id = s.plan_id where s.account_id = ac), true) $$;
revoke all on function may(uuid, text) from public; grant execute on function may(uuid, text) to nexus_app;
create or replace function emit(ag uuid, ac uuid, k text, contact uuid, d jsonb default '{}') returns void language plpgsql security definer set search_path = public as $$
declare deep int := coalesce(nullif(current_setting('app.depth', true), '')::int, 0);
begin
  if contact is null or current_setting('app.quiet', true) = 'on' or deep > 8 then return; end if;
  if not exists (select 1 from workflows w where w.account_id = ac and w.listens @> array[k]) or not may(ac, 'flows') then return; end if;
  insert into events (agency_id, account_id, kind, contact_id, data, depth) values (ag, ac, k, contact, coalesce(d, '{}'), deep);
end $$;
