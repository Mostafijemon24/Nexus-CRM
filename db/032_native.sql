-- Cards held to a phone or a reader, phones that ring while the app is closed, and the programs for Windows, Mac and Linux.

/* Where a sub-account takes cards in person. Stripe wants a place with an address for every reader and every phone. */
create table nt_terminal (
  id uuid primary key default gen_random_uuid(), account_id uuid not null unique, agency_id uuid not null, login_id uuid, location text, name text not null, address jsonb not null, tips boolean not null default true, updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('nt_terminal');
/* Card readers that stand on the counter. */
create table nt_readers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, login_id uuid not null references pay_logins on delete cascade, provider_id text not null, label text not null, kind text not null default '', serial text not null default '', online boolean not null default false, seen_at timestamptz, busy uuid, created_at timestamptz not null default now(),
  unique (account_id, provider_id), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('nt_readers');

/* A phone on which calls ring although the app is closed. It belongs to one login: when that ends, this phone is not called any more. code: the end of its name at Twilio. */
create table nt_rings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid not null references users on delete cascade, session_id uuid not null references sessions (id) on delete cascade, kind text not null check (kind in ('fcm', 'apns')), code text not null unique, name text not null default '', ok_at timestamptz, error text, created_at timestamptz not null default now(),
  unique (session_id, account_id), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on nt_rings (account_id, user_id);
select tenant('nt_rings');
create policy login on nt_rings using (app_scope() in ('auth', 'system'));
/* The key with which Twilio may wake up the app. It is made once in the Twilio account of each sub-account. mark: which key and which Twilio account it was made from. */
create table nt_push (
  agency_id uuid not null, account_id uuid not null, kind text not null check (kind in ('fcm', 'apns')), sid text not null, mark text not null, created_at timestamptz not null default now(), primary key (account_id, kind), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('nt_push');
/* The certificate with which Twilio may wake up the iPhone app. */
alter table mb_keys drop constraint mb_keys_kind_check;
alter table mb_keys add constraint mb_keys_kind_check check (kind in ('fcm', 'apns', 'voip'));
/* The app on this phone can ring by itself when it is told about a call. */
alter table mb_devices add column can_ring boolean not null default false;

/* Finished installers of the desktop app. The files are on the disk of the server. */
create table nt_builds (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, system text not null check (system in ('windows', 'mac', 'linux')), version text not null, name text not null, size bigint not null, sha512 text not null, disk uuid not null, down bigint not null default 0, created_at timestamptz not null default now(), unique (agency_id, name));
create index on nt_builds (agency_id, system, created_at desc);
select agency_table('nt_builds', true);
/* What an agency said about its desktop app, and the hash of the key with which finished installers are sent. */
create table nt_desk (agency_id uuid primary key references agencies on delete cascade, data jsonb not null default '{}');
select agency_table('nt_desk');
