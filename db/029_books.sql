/* Accounting (QuickBooks Online, Xero) and shops of others (Shopify, WooCommerce). */

/* ---- Accounting ----
   What was sent to an accounting program belongs to the login there, so none of this is part of a backup. Links do not go away with a deleted invoice: when it comes back from a backup it is not sent twice. */
create table bk_books (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  kind text not null check (kind in ('QuickBooks', 'Xero')), connection_id uuid references connections on delete set null,
  org text not null, name text not null default '', country text, currency text, sandbox boolean not null default false, -- org: the company there
  is_on boolean not null default false, two_way boolean not null default true, fresh boolean not null default false, start_on date not null default current_date, everybody boolean not null default false, goods boolean not null default false,
  map jsonb not null default '{}', -- which account, tax and item there belongs to what here
  cursor_at timestamptz, poll_at timestamptz not null default now(), wait_until timestamptz, busy_until timestamptz, error text, told_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, kind));
create index on bk_books (org);
create table bk_links (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, books_id uuid not null,
  kind text not null check (kind in ('customer', 'product', 'invoice', 'payment', 'credit')), here uuid, contact_id uuid, there text not null, extra jsonb not null default '{}', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (books_id, account_id) references bk_books (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade,
  check ((kind = 'customer') = (here is null)), unique (books_id, contact_id), unique (books_id, kind, here));
create unique index on bk_links (books_id, kind, there) where kind <> 'customer';
create index on bk_links (books_id, there); create index on bk_links (contact_id);
create table bk_jobs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, books_id uuid not null,
  kind text not null check (kind in ('customer', 'product', 'invoice', 'payment', 'sale', 'refund')), here uuid not null, contact_id uuid, label text not null default '', amount bigint, currency text,
  state text not null default 'Waiting' check (state in ('Waiting', 'Sending', 'Sent', 'Check', 'Failed', 'Left out')), why text, was text, tries int not null default 0, turn int not null default 0, sig text, seen_at timestamptz, next_at timestamptz not null default now(), sent_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (books_id, account_id) references bk_books (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id),
  unique (books_id, kind, here));
create index on bk_jobs (books_id, next_at) where state in ('Waiting', 'Sending'); create index on bk_jobs (books_id, created_at desc); create index on bk_jobs (contact_id);
create table bk_news (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, books_id uuid not null,
  kind text not null, there text not null, key text not null, doc jsonb, label text not null default '', amount bigint, currency text, contact_id uuid,
  state text not null default 'Waiting' check (state in ('Waiting', 'Done', 'Nothing', 'Failed')), why text, tries int not null default 0, next_at timestamptz not null default now(), at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (books_id, account_id) references bk_books (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id),
  unique (books_id, key));
create index on bk_news (books_id, next_at) where state = 'Waiting'; create index on bk_news (books_id, at desc); create index on bk_news (contact_id);
select tenant('bk_books', true), tenant('bk_links'), tenant('bk_jobs', true), tenant('bk_news', true);
alter table payments drop constraint payments_provider_check;
alter table payments add constraint payments_provider_check check (provider in ('Stripe', 'PayPal', 'Manual', 'Gift card', 'QuickBooks', 'Xero'));

/* ---- Shops ----
   What a shop knows is kept apart from the orders and payments of this program, so that nothing is counted twice. */
create table bk_shops (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  kind text not null check (kind in ('Shopify', 'WooCommerce')), domain text not null, name text not null, currency text not null default 'USD', cart_after int not null default 60 check (cart_after between 15 and 1440), make_contacts boolean not null default true, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, kind, domain));
create index on bk_shops (domain);
/* The way into a shop: the login and how far reading has come. Not part of a backup. */
create table bk_doors (
  shop_id uuid primary key, agency_id uuid not null, account_id uuid not null, app uuid, secret_enc text not null, state text not null default 'Importing' check (state in ('Importing', 'On', 'Paused', 'Lost')), step text, page text, seen int not null default 0, hooks_at timestamptz,
  since timestamptz not null default now(), read_at timestamptz, poll_at timestamptz not null default now(), busy_until timestamptz, tries int not null default 0, error text, told_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (shop_id, account_id) references bk_shops (id, account_id) on delete cascade);
create index on bk_doors (poll_at);
create table bk_calls (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, shop_id uuid not null, topic text not null, there text not null default '', key text not null, body jsonb, tries int not null default 0, next_at timestamptz not null default now(), done_at timestamptz, why text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (shop_id, account_id) references bk_shops (id, account_id) on delete cascade, unique (shop_id, key));
create index on bk_calls (next_at) where done_at is null; create index on bk_calls (at);
create table bk_people (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, shop_id uuid not null, there text not null, contact_id uuid, made boolean not null default false, agreed boolean, orders int not null default 0, spent bigint not null default 0, updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (shop_id, account_id) references bk_shops (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (shop_id, there));
create index on bk_people (contact_id);
create table bk_goods (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, shop_id uuid not null, there text not null, name text not null, sku text, price bigint, currency text not null, state text not null default '', url text, picture text, stock int, updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (shop_id, account_id) references bk_shops (id, account_id) on delete cascade, unique (shop_id, there));
create table bk_orders (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, shop_id uuid not null, there text not null, person text, contact_id uuid, name text, email text, phone text,
  number text not null, currency text not null, total bigint not null default 0, tax bigint not null default 0, shipping bigint not null default 0, discount bigint not null default 0, refunded bigint not null default 0, items jsonb not null default '[]',
  money text not null default 'Open' check (money in ('Open', 'Paid', 'Partly refunded', 'Refunded', 'Cancelled')), goods text not null default 'To send' check (goods in ('To send', 'Partly sent', 'Sent')), tracking jsonb not null default '[]', came jsonb not null default '{}', test boolean not null default false, url text,
  placed_at timestamptz not null, sent_at timestamptz, changed_at timestamptz not null default now(), created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (shop_id, account_id) references bk_shops (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id), unique (shop_id, there));
create index on bk_orders (account_id, placed_at desc); create index on bk_orders (contact_id, placed_at desc);
create table bk_refunds (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, order_id uuid not null, there text not null, amount bigint not null, reason text, at timestamptz not null,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (order_id, account_id) references bk_orders (id, account_id) on delete cascade, unique (order_id, there));
create table bk_carts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, shop_id uuid not null, there text not null, person text, contact_id uuid, name text, email text, phone text, currency text not null, total bigint not null default 0, items jsonb not null default '[]', url text,
  state text not null default 'Open' check (state in ('Open', 'Left', 'Bought')), started_at timestamptz not null, changed_at timestamptz not null, left_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (shop_id, account_id) references bk_shops (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (shop_id, there));
create index on bk_carts (contact_id); create index on bk_carts (changed_at) where state = 'Open'; create index on bk_carts (account_id, changed_at desc);
select tenant('bk_shops', true, true), tenant('bk_doors', true), tenant('bk_calls', true), tenant('bk_people'), tenant('bk_goods'), tenant('bk_orders', false, true), tenant('bk_refunds'), tenant('bk_carts', true);
