-- What a CRM usually has and this one did not: waiting in line, results of calls, blocked callers, and more. Tables start with gp_.

/* What an account has set up for these parts. One key for each part. */
create table gp_settings (
  id uuid primary key default gen_random_uuid(), account_id uuid not null unique, agency_id uuid not null, data jsonb not null default '{}', updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('gp_settings');

/* Calls. Somebody of the team who listens in: { k, state, sid, user, name, how }. */
alter table line_calls add watch jsonb;
alter table line_log drop constraint line_log_kind_check, add constraint line_log_kind_check check (kind in ('start', 'pause', 'resume', 'hold', 'unhold', 'ask', 'answer', 'join', 'back', 'pass', 'gone', 'machine', 'left', 'drop', 'ear-listen', 'ear-whisper', 'ear-talk'));
/** Phone numbers whose calls and texts are refused. */
create table gp_blocked (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, phone text not null check (phone ~ '^\+\d{7,15}$'), note text, user_id uuid references users on delete set null, hits int not null default 0, last_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, phone));
/** Callers who wait in the line of a call menu. */
create table gp_waiting (
  message_id uuid primary key, agency_id uuid not null, account_id uuid not null, menu_id uuid not null, block text not null, since timestamptz not null default now(), moved_at timestamptz not null default now(), ended_at timestamptz,
  state text not null default 'waiting' check (state in ('waiting', 'ringing', 'taken', 'left', 'late', 'callback')), users uuid[] not null default '{}', rings int not null default 0, told int,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (message_id, account_id) references messages (id, account_id) on delete cascade, foreign key (menu_id, account_id) references call_menus (id, account_id) on delete cascade);
create index on gp_waiting (account_id, since desc); create index on gp_waiting (menu_id, block) where ended_at is null;
select tenant('gp_blocked'), tenant('gp_waiting', true);
create index messages_outcome on messages (account_id, at desc) where channel = 'Call' and extra ? 'outcome';

/* What customers own or have in use: machines, cars, implants, systems. */
create table gp_assets (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, name text not null, kind text, serial text, place text, note text, bought_on date, warranty_until date, next_on date, every_months int check (every_months between 1 and 120), serviced_on date, told_next date, told_warranty date, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (id, account_id));
create index on gp_assets (contact_id); create index on gp_assets (next_on) where next_on is not null;
/* Buying: who from, what was ordered, what arrived. lines: [{ product_id, name, qty, cost, got }]. */
create table gp_suppliers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, person text, email text, phone text, website text, number text, note text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create table gp_orders (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, supplier_id uuid, number int not null, status text not null default 'Draft' check (status in ('Draft', 'Ordered', 'Partly received', 'Received', 'Cancelled')), lines jsonb not null default '[]', currency text not null, total bigint not null default 0, expected_on date, note text, ordered_at timestamptz, received_at timestamptz, user_id uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (supplier_id, account_id) references gp_suppliers (id, account_id) on delete set null (supplier_id), unique (account_id, number), unique (id, account_id));
/* Contracts with an end, so that nobody forgets to renew or to end them. */
create table gp_contracts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, document_id uuid, user_id uuid references users on delete set null, name text not null, side text not null default 'Customer' check (side in ('Customer', 'Supplier')), value bigint not null default 0 check (value >= 0), currency text not null, every text not null default 'Year' check (every in ('Month', 'Year', 'Once')), starts_on date not null, ends_on date, notice_days int not null default 30 check (notice_days between 0 and 730), renews int check (renews between 1 and 120), status text not null default 'Active' check (status in ('Active', 'Ended', 'Cancelled')), link text, note text, told_for date, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (document_id, account_id) references documents (id, account_id) on delete set null (document_id), unique (id, account_id));
create index on gp_contracts (contact_id); create index on gp_contracts (ends_on) where status = 'Active';
select tenant('gp_assets', true), tenant('gp_suppliers'), tenant('gp_orders'), tenant('gp_contracts', true);
