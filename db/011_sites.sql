-- Websites and funnels made of designed pages, surveys and quizzes, QR codes, visits, redirects, media, brands, timers and the creator studio.

alter table page_domains add unique (id, account_id);
/* A survey and a quiz are forms with other results. */
alter table forms add column kind text not null default 'form' check (kind in ('form', 'survey', 'quiz'));
alter table form_entries add column outcome text; -- the ending a quiz gave, or 'Not suitable' when a rule ended it

/* A website: several pages with one menu, header and footer. live is what visitors see: the settings and the list of pages as they were put online. */
create table web_sites (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, slug text not null, domain_id uuid, draft jsonb not null default '{}', live jsonb, is_on boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), live_at timestamptz, deleted_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (domain_id, account_id) references page_domains (id, account_id) on delete set null (domain_id),
  unique (id, account_id), unique (agency_id, slug));
create index on web_sites (account_id, updated_at desc); create index on web_sites (domain_id);
create table web_pages (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  site_id uuid not null, design_id uuid not null, path text not null, position int not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (site_id, account_id) references web_sites (id, account_id) on delete cascade, foreign key (design_id, account_id) references designs (id, account_id) on delete cascade,
  unique (site_id, path), unique (design_id));

/* A funnel is a page design with several steps. What a step sells stands in the design itself, so versions and split tests keep it. */
create table web_funnels (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, design_id uuid not null unique, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (design_id, account_id) references designs (id, account_id) on delete cascade);
create index on web_funnels (account_id);
create table web_sales (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, design_id uuid not null, order_id uuid not null unique, step int not null, role text not null check (role in ('order', 'offer')), at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (design_id, account_id) references designs (id, account_id) on delete cascade, foreign key (order_id, account_id) references orders (id, account_id) on delete cascade);
create index on web_sales (design_id, at desc);

create table web_templates (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, kind text not null check (kind in ('page', 'email', 'form', 'survey', 'quiz', 'site', 'funnel')), name text not null, data jsonb not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on web_templates (account_id, kind, created_at desc);

create table web_redirects (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, from_path text not null, to_url text not null, code int not null default 301 check (code in (301, 302)), is_on boolean not null default true, hits int not null default 0, last_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, from_path));

/* Visits. who is a hash that changes every day; what it was made with is thrown away, so nobody can be followed or found again. */
create table web_visits (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, at timestamptz not null default now(),
  kind text not null check (kind in ('page', 'form', 'website')), ref uuid not null, path text not null, source text not null default '', campaign text not null default '', device text not null, browser text not null, country text not null default '', who bytea not null, sent boolean not null default false,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on web_visits (account_id, at); create index on web_visits (account_id, who, at desc); create index on web_visits (at);
create table visit_salts (day date primary key, salt bytea not null default uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()));
alter table visit_salts enable row level security; create policy work on visit_salts using (app_scope() = 'system'); grant select, insert, delete on visit_salts to nexus_app;

create table qr_codes (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, code text not null, kind text not null check (kind in ('Booking page', 'Google review', 'Form', 'Payment link', 'Contact card', 'Web address')), target jsonb not null default '{}', style jsonb not null default '{}', is_on boolean not null default true, scans int not null default 0, last_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (agency_id, code));
create index on qr_codes (account_id, created_at desc);
create table qr_scans (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, qr_id uuid not null, day date not null, n int not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (qr_id, account_id) references qr_codes (id, account_id) on delete cascade, unique (qr_id, day));

/* Media. Pictures up to 8 MB stay in assets. Everything else is here: small files in data, big ones on the disk of the server under the name in disk. */
create table media_folders (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, name));
alter table assets add column folder_id uuid, add column alt text not null default '', add foreign key (folder_id, account_id) references media_folders (id, account_id) on delete set null (folder_id);
create table media_files (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, folder_id uuid, name text not null, alt text not null default '', type text not null, size bigint not null, data bytea, disk uuid, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (folder_id, account_id) references media_folders (id, account_id) on delete set null (folder_id));
create index on media_files (account_id, created_at desc); create index on media_files (disk) where disk is not null;

create table brands (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, data jsonb not null default '{}', is_default boolean not null default false, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on brands (account_id);

create table timers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, kind text not null check (kind in ('Fixed date', 'Per contact', 'Daily repeat')), ends_at timestamptz, hours int not null default 48 check (hours between 1 and 2160), daily time not null default '18:00', after text not null default 'Hide timer' check (after in ('Hide timer', 'Show message', 'Redirect')), message text not null default '', url text not null default '', style jsonb not null default '{}', is_on boolean not null default true, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on timers (account_id, created_at desc);
/* When a timer of 48 hours began for one contact: the first time they opened the email. */
create table timer_starts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, timer_id uuid not null, contact_id uuid not null, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (timer_id, account_id) references timers (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (timer_id, contact_id));

create table creations (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, kind text not null check (kind in ('Graphic', 'Image', 'Video', 'Carousel')), size text not null, about text not null default '', data jsonb not null default '{}', created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on creations (account_id, updated_at desc);

select tenant('web_sites', false, true), tenant('web_pages', false, true), tenant('web_funnels'), tenant('web_sales'), tenant('web_templates'), tenant('web_redirects'), tenant('web_visits', true), tenant('qr_codes', false, true), tenant('qr_scans'), tenant('media_folders'), tenant('media_files', true, true), tenant('brands'), tenant('timers', false, true), tenant('timer_starts'), tenant('creations');
