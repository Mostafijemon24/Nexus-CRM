-- Calls and AI: scripts, call lists, call menus, reports about calls, agents that work in the background, tests for agents, texts made by AI, keys for other AI programs.

create table call_scripts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, used_for text not null default 'Outbound' check (used_for in ('Inbound', 'Outbound', 'Both')), steps jsonb not null default '[]', is_on boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
/* What somebody said in a call to the questions of a script. */
create table call_answers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  contact_id uuid not null, script_id uuid, message_id uuid, user_id uuid references users on delete set null, answers jsonb not null default '[]', at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade,
  foreign key (script_id, account_id) references call_scripts (id, account_id) on delete set null (script_id),
  foreign key (message_id, account_id) references messages (id, account_id) on delete set null (message_id), unique (message_id, script_id));
create index on call_answers (contact_id, at desc);

create table call_lists (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, script_id uuid, phone text, -- the number that is shown; a text, because numbers can be connected again
  hours jsonb not null default '{}', voicemail text not null default '', lang text not null default 'en-US', lines int not null default 1 check (lines in (1, 3)), record boolean not null default false, tries int not null default 3 check (tries between 1 and 10),
  created_by uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (script_id, account_id) references call_scripts (id, account_id) on delete set null (script_id), unique (id, account_id));
create table call_items (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, list_id uuid not null, contact_id uuid not null,
  position int not null default 0, status text not null default 'Waiting' check (status in ('Waiting', 'Calling', 'Done', 'Skipped')), tries int not null default 0, outcome text, note text, message_id uuid, user_id uuid references users on delete set null, locked_at timestamptz, next_at timestamptz not null default now(), done_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (list_id, account_id) references call_lists (id, account_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade,
  foreign key (message_id, account_id) references messages (id, account_id) on delete set null (message_id), unique (id, account_id), unique (list_id, contact_id));
create index on call_items (list_id, status, position); create index on call_items (contact_id);
/* One line for every call that a list has made. result: what the phone company said, outcome: what the person of the team said. */
create table dial_calls (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, list_id uuid not null, contact_id uuid not null, message_id uuid, user_id uuid references users on delete set null,
  round uuid, result text not null default 'Ringing' check (result in ('Ringing', 'Connected', 'Abandoned', 'Ended')), outcome text, dropped boolean not null default false, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (list_id, account_id) references call_lists (id, account_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade,
  foreign key (message_id, account_id) references messages (id, account_id) on delete set null (message_id));
create unique index on dial_calls (message_id) where message_id is not null; create index on dial_calls (account_id, at desc); create index on dial_calls (list_id, at desc); create index on dial_calls (round) where round is not null;
/* Three people ring at once: the first one who answers is the winner. */
create table dial_rounds (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, list_id uuid not null, user_id uuid not null references users on delete cascade, winner uuid, started boolean not null default false, ended boolean not null default false, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (list_id, account_id) references call_lists (id, account_id) on delete cascade);

create table call_menus (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, phones text[] not null default '{}',
  draft jsonb not null, live jsonb, rev int not null default 1, is_on boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), live_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create table menu_visits (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, menu_id uuid not null, message_id uuid not null, path jsonb not null default '[]', at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (menu_id, account_id) references call_menus (id, account_id) on delete cascade,
  foreign key (message_id, account_id) references messages (id, account_id) on delete cascade, unique (message_id));
create index on menu_visits (menu_id, at desc);
/* Sentences of a menu read by a voice of ElevenLabs. They are made when a menu is published. */
create table menu_sounds (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, voice text not null, hash text not null, type text not null, data bytea not null, used_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, voice, hash));

create table call_reports (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, message_id uuid not null, contact_id uuid not null, user_id uuid references users on delete set null,
  status text not null default 'Waiting' check (status in ('Waiting', 'Working', 'Done', 'Failed')), provider text, lines jsonb not null default '[]', words text not null default '', result jsonb not null default '{}', score numeric(4, 1), mood text, error text,
  tries int not null default 0, due_at timestamptz not null default now(), at timestamptz not null default now(), done_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (message_id, account_id) references messages (id, account_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (message_id));
create index on call_reports (account_id, at desc); create index on call_reports (due_at) where status in ('Waiting', 'Working'); create index on call_reports (contact_id); create index on call_reports using gin (words gin_trgm_ops);
/* One line for each account: score card, business details, brand voice, which provider does what. */
create table talk_settings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, data jsonb not null default '{}', since timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id));

/* Agents that work in the background. job: one task in plain words. flow: exact steps. */
create table work_agents (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, kind text not null check (kind in ('job', 'flow')), name text not null,
  draft jsonb not null, live jsonb, rev int not null default 1, version int not null default 0, is_on boolean not null default false, next_at timestamptz, error text,
  created_by uuid references users on delete set null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), live_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on work_agents (account_id, kind);
create table work_versions (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, agent_id uuid not null, version int not null, data jsonb not null, user_id uuid references users on delete set null, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (agent_id, account_id) references work_agents (id, account_id) on delete cascade, unique (agent_id, version));
create table work_runs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, agent_id uuid not null, contact_id uuid, key text not null, -- the same thing never starts an agent twice
  version int not null default 0, doc jsonb not null, status text not null default 'Waiting' check (status in ('Waiting', 'Running', 'Needs approval', 'Done', 'Failed', 'Stopped')), node text, data jsonb not null default '{}', chat jsonb not null default '[]', ask jsonb, result text, error text,
  cost numeric(12, 6) not null default 0, turns int not null default 0, tries int not null default 0, test boolean not null default false, user_id uuid references users on delete set null, lease uuid, due_at timestamptz not null default now(), at timestamptz not null default now(), ended_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (agent_id, account_id) references work_agents (id, account_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id), unique (agent_id, key));
create index on work_runs (agent_id, at desc); create index on work_runs (account_id, at desc); create index on work_runs (due_at) where status in ('Waiting', 'Running'); create index on work_runs (contact_id);
create table work_steps (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, run_id uuid not null, n int not null, what text not null, detail text not null default '', state text not null default 'Done', at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (run_id, account_id) references work_runs (id, account_id) on delete cascade);
create index on work_steps (run_id, n);

create table agent_tests (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, ai_agent_id uuid, work_agent_id uuid, cases jsonb not null default '[]', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (ai_agent_id, account_id) references ai_agents (id, account_id) on delete cascade, foreign key (work_agent_id, account_id) references work_agents (id, account_id) on delete cascade, unique (id, account_id), check (num_nonnulls(ai_agent_id, work_agent_id) = 1));
create table test_runs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, test_id uuid not null, version text not null, doc jsonb not null, cases jsonb not null, status text not null default 'Waiting' check (status in ('Waiting', 'Running', 'Completed', 'Needs review', 'Failed')),
  results jsonb not null default '[]', passed int not null default 0, total int not null default 0, tip text, applied boolean not null default false, cost numeric(12, 6) not null default 0, error text, user_id uuid references users on delete set null, lease_until timestamptz, at timestamptz not null default now(), ended_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (test_id, account_id) references agent_tests (id, account_id) on delete cascade);
create index on test_runs (test_id, at desc); create index on test_runs (at) where status in ('Waiting', 'Running');

alter table assets add unique (id, account_id);
create table made_texts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, kind text not null, about text not null, tone text not null default '', lang text not null default 'en', texts jsonb not null default '[]', asset_id uuid, user_id uuid references users on delete set null, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (asset_id, account_id) references assets (id, account_id) on delete set null (asset_id));
create index on made_texts (account_id, at desc);

/* Keys with which other AI programs work in one account. Only the hash is kept. */
create table mcp_keys (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, hash text not null unique, hint text not null, perms text[] not null default '{}', user_id uuid references users on delete set null, uses int not null default 0, used_at timestamptz, used_by text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
/* How much of an outside service was used in a month, for the limit that was set. */
create table provider_use (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, kind text not null, month text not null, n numeric(14, 2) not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, kind, month));

select tenant(t) from unnest(array['call_scripts', 'call_answers', 'call_lists', 'call_items', 'dial_calls', 'dial_rounds', 'call_menus', 'menu_visits', 'menu_sounds', 'talk_settings', 'work_versions', 'work_steps', 'agent_tests', 'made_texts', 'mcp_keys', 'provider_use']) t;
select tenant(t, true) from unnest(array['call_reports', 'work_agents', 'work_runs', 'test_runs']) t;
create policy work on talk_settings for select using (app_scope() = 'system');
create policy enter on mcp_keys for select using (app_scope() = 'auth');
