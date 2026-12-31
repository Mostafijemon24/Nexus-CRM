-- The page builder: parts that are saved once and used on many pages, and the talks people have with the AI while they build.

/* A part of a page or an email. is_global: every page that uses it shows the same one. draft is what the builder shows, live what visitors see. */
create table page_parts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, kind text not null default 'page' check (kind in ('page', 'email')), sort text not null default 'section' check (sort in ('section', 'block')), is_global boolean not null default false,
  draft jsonb not null, live jsonb, rev int not null default 1, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on page_parts (account_id, kind, updated_at desc);

/* What one person and the AI said about one design. ref: the page, email or form it is about. */
create table build_chats (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid not null references users on delete cascade, ref text not null check (length(ref) between 1 and 160), lines jsonb not null default '[]', updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, user_id, ref));
create index on build_chats (updated_at);
select tenant('page_parts'), tenant('build_chats', true);
