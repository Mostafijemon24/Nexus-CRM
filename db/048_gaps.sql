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
