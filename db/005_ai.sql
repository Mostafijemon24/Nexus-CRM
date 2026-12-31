-- Step 5: AI. Agents that answer messages and calls, what they know, live chat on websites, and a ledger of every answer with its price.

/* The key for the AI service and the limits. One row without an account for the agency, one row for each account. */
create table ai_settings (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references agencies on delete cascade, account_id uuid,
  key_enc text, key_end text, -- encrypted, and the last characters so people recognise it
  shared boolean not null default false, -- agency: its accounts may use the agency's key
  model text not null default 'claude-opus-5-6',
  limit_usd numeric(12, 2) not null default 20 check (limit_usd >= 0), -- for one month. Agency: everything on its key together
  each_usd numeric(12, 2) not null default 5 check (each_usd >= 0), -- agency: for one account on its key, unless ai_caps says otherwise
  error text, warned text not null default '',
  updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique nulls not distinct (agency_id, account_id));
/* What the agency allows one account to spend on the agency's key. The account itself can read it and never change it. */
create table ai_caps (
  account_id uuid primary key, agency_id uuid not null, cap_usd numeric(12, 2) not null check (cap_usd >= 0),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);

/* Every request to the AI service. Rows can be added and read, never changed and never removed, not even when the account is deleted. */
create table ai_usage (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, account_name text not null,
  at timestamptz not null default now(),
  feature text not null, model text not null, key text not null check (key in ('own', 'agency')),
  tokens_in int not null default 0, tokens_out int not null default 0, cache_read int not null default 0, cache_write int not null default 0,
  cost numeric(14, 6) not null check (cost >= 0),
  status text not null check (status in ('Done', 'Refused', 'Failed', 'Interrupted')), note text,
  ms int, ref uuid, user_id uuid);
create index on ai_usage (account_id, at desc);
create index on ai_usage (agency_id, at desc);
create function never() returns trigger language plpgsql as $$ begin raise exception 'The AI ledger cannot be changed'; end $$;
create trigger fixed before update or delete on ai_usage for each row execute function never();
create trigger fixed_all before truncate on ai_usage for each statement execute function never();

/* Money that is set aside while an answer is being written, so that many requests at once cannot pass the limit together. */
create table ai_holds (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  feature text not null, model text not null, key text not null, est numeric(14, 6) not null, ref uuid, user_id uuid,
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on ai_holds (agency_id);

/* Agents. draft is what somebody is working on, live is what customers talk to. */
create table ai_agents (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  kind text not null check (kind in ('chat', 'voice')),
  name text not null, draft jsonb not null, live jsonb, rev int not null default 1, version int not null default 0,
  is_on boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), live_at timestamptz, deleted_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (id, account_id));
create index on ai_agents (account_id, kind);
alter table versions drop constraint versions_kind_check, add constraint versions_kind_check check (kind in ('workflow', 'design', 'form', 'agent'));

/* What the agents know: texts, questions with answers, tables, files, pages of a website. It is cut into short parts that can be searched. */
create table ai_sources (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  kind text not null check (kind in ('text', 'faq', 'table', 'file', 'website')),
  name text not null, config jsonb not null default '{}', data jsonb not null default '{}',
  status text not null default 'Ready' check (status in ('Waiting', 'Reading', 'Ready', 'Failed')), error text,
  size int not null default 0, next_at timestamptz, lease_until timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (id, account_id));
create index on ai_sources (account_id);
create table ai_chunks (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, source_id uuid not null,
  n int not null, title text not null default '', url text, body text not null,
  words tsvector generated always as (to_tsvector('simple', title || ' ' || body)) stored,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (source_id, account_id) references ai_sources (id, account_id) on delete cascade);
create index on ai_chunks (source_id, n);
create index on ai_chunks (account_id);
create index on ai_chunks using gin (words);
/* Questions that no agent could answer. Whoever writes the answer teaches all agents. */
create table ai_gaps (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  question text not null, contact_id uuid, asked int not null default 1,
  status text not null default 'Open' check (status in ('Open', 'Answered', 'Ignored')),
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id));
create index on ai_gaps (account_id, status, at desc);

/* Somebody who opened the chat window on a website. The browser holds a secret word; only that browser sees what was said. */
create table chat_visitors (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, contact_id uuid not null,
  token bytea not null unique, site_id uuid, page text, lang text not null default 'en',
  created_at timestamptz not null default now(), seen_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade,
  unique (id, account_id));
create index on chat_visitors (contact_id, seen_at desc);
alter table messages add column visitor_id uuid references chat_visitors on delete set null, drop constraint messages_channel_check, add constraint messages_channel_check check (channel in ('SMS', 'Email', 'Call', 'Chat'));
create index messages_visitor on messages (visitor_id, at) where visitor_id is not null;

/* One agent in one conversation, or on one call. seq counts what the customer said: an answer to older words is thrown away. */
create table ai_talks (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  agent_id uuid not null, contact_id uuid not null, channel text not null check (channel in ('SMS', 'Email', 'Chat', 'Call')),
  visitor_id uuid references chat_visitors on delete cascade,
  message_id uuid, -- the call
  status text not null default 'On' check (status in ('On', 'Handed over', 'Paused', 'Goal reached', 'Off', 'Ended')), reason text,
  seq int not null default 0, due_at timestamptz, lease uuid, lease_until timestamptz, tries int not null default 0,
  sent int not null default 0, follow int not null default 0, resume_at timestamptz,
  ours text, theirs text, reply_to text, subject text,
  draft text, draft_at timestamptz, -- a suggestion that waits for a person
  lines jsonb not null default '[]', out boolean not null default false, data jsonb not null default '{}',
  collected jsonb not null default '{}', summary text, flows uuid[] not null default '{}',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (agent_id, account_id) references ai_agents (id, account_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade,
  foreign key (message_id, account_id) references messages (id, account_id) on delete cascade,
  unique (id, account_id));
create unique index ai_talks_one on ai_talks (contact_id, channel, coalesce(visitor_id, '00000000-0000-0000-0000-000000000000')) where channel <> 'Call';
create unique index ai_talks_call on ai_talks (message_id) where message_id is not null;
create index on ai_talks (account_id, updated_at desc);
create index ai_talks_due on ai_talks (due_at) where due_at is not null;
/* What an agent did: booked, changed a field, handed over. */
create table ai_steps (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, talk_id uuid not null,
  what text not null, detail text not null default '',
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (talk_id, account_id) references ai_talks (id, account_id) on delete cascade);
create index on ai_steps (talk_id, at);
create index on ai_steps (account_id);

/* AI work for automations, and the summary after a call. */
create table ai_jobs (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  kind text not null check (kind in ('write', 'decide', 'call', 'after')),
  run_id uuid references workflow_runs on delete cascade, step text, talk_id uuid references ai_talks on delete cascade,
  data jsonb not null default '{}', result jsonb, error text,
  status text not null default 'Waiting' check (status in ('Waiting', 'Working', 'Done', 'Failed')),
  tries int not null default 0, due_at timestamptz not null default now(), lease_until timestamptz,
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index ai_jobs_due on ai_jobs (due_at) where status in ('Waiting', 'Working');
create index on ai_jobs (run_id);
create index on ai_jobs (talk_id);

do $$ declare t text; begin
  foreach t in array array['ai_agents','ai_sources','ai_chunks','ai_gaps','chat_visitors','ai_talks','ai_steps','ai_jobs'] loop
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy tenant on %I using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account())$p$, t);
    execute format('grant select, insert, update, delete on %I to nexus_app', t);
  end loop;
  foreach t in array array['ai_sources','ai_talks','ai_jobs'] loop execute format($p$create policy work on %I using (app_scope() = 'system')$p$, t); end loop;
end $$;
create policy find_by_token on chat_visitors for select using (app_scope() = 'auth');

alter table ai_settings enable row level security; alter table ai_caps enable row level security; alter table ai_usage enable row level security; alter table ai_holds enable row level security;
create policy own on ai_settings using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account());
create policy above on ai_settings for select using (app_scope() = 'account' and agency_id = app_agency() and account_id is null);
create policy agency on ai_settings using (app_scope() = 'agency' and agency_id = app_agency() and account_id is null);
create policy agency on ai_caps using (app_scope() = 'agency' and agency_id = app_agency());
create policy own on ai_caps for select using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account());
create policy own on ai_usage for select using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account());
create policy agency on ai_usage for select using (app_scope() = 'agency' and agency_id = app_agency());
grant select, insert, update, delete on ai_settings, ai_caps to nexus_app; grant select on ai_usage to nexus_app;
-- ai_holds has no rights at all: only the functions below touch it, and only they write in the ledger.

/* ---- Limits ----
   The month is counted in UTC, so that it is the same for every account of an agency. */
create function ai_month() returns timestamptz language sql stable as $$ select date_trunc('month', now() at time zone 'utc') at time zone 'utc' $$;
create function ai_spent() returns table (own numeric, shared numeric, all_shared numeric, set_aside numeric) language sql stable security definer set search_path = public as $$
  select coalesce(sum(cost) filter (where account_id = app_account()), 0), coalesce(sum(cost) filter (where account_id = app_account() and key = 'agency'), 0), coalesce(sum(cost) filter (where key = 'agency'), 0),
    coalesce((select sum(est) from ai_holds where account_id = app_account()), 0)
  from ai_usage where agency_id = app_agency() and at >= ai_month() and app_scope() = 'account' $$;
/* Sets the highest possible price of one answer aside. Returns its number, or which limit is in the way: account, cap or agency. */
create function ai_hold(p_feature text, p_model text, p_key text, p_est numeric, p_ref uuid, p_user uuid) returns text language plpgsql security definer set search_path = public as $$
declare s record; me record; up record; cap numeric; i uuid;
begin
  if app_scope() <> 'account' then raise exception 'wrong scope'; end if;
  perform pg_advisory_xact_lock(hashtext('ai:' || app_agency()));
  /* One statement, so one moment: an answer that ends right now moves its money from set aside to spent, and must not be missed in between. */
  select x.own, x.shared, x.all_shared, y.mine, y.mine_shared, y.shared as held into s from ai_spent() x, (select coalesce(sum(est) filter (where account_id = app_account()), 0) as mine, coalesce(sum(est) filter (where account_id = app_account() and key = 'agency'), 0) as mine_shared, coalesce(sum(est) filter (where key = 'agency'), 0) as shared from ai_holds where agency_id = app_agency()) y;
  select limit_usd into me from ai_settings where agency_id = app_agency() and account_id = app_account();
  select limit_usd, each_usd, shared into up from ai_settings where agency_id = app_agency() and account_id is null;
  if s.own + s.mine + p_est > coalesce(me.limit_usd, 20) then return 'account'; end if;
  if p_key = 'agency' then
    if up is null or not up.shared then return 'agency'; end if;
    select cap_usd into cap from ai_caps where account_id = app_account();
    if s.shared + s.mine_shared + p_est > coalesce(cap, up.each_usd) then return 'cap'; end if;
    if s.all_shared + s.held + p_est > up.limit_usd then return 'agency'; end if;
  end if;
  insert into ai_holds (agency_id, account_id, feature, model, key, est, ref, user_id) values (app_agency(), app_account(), p_feature, p_model, p_key, p_est, p_ref, p_user) returning id into i;
  return i::text;
end $$;
/* Writes the real price in the ledger and lets go of the money that was set aside. */
create function ai_done(p_hold uuid, p_status text, p_note text, p_model text, p_in int, p_out int, p_read int, p_write int, p_cost numeric, p_ms int) returns void language plpgsql security definer set search_path = public as $$
declare h record;
begin
  delete from ai_holds where id = p_hold and account_id = app_account() and app_scope() = 'account' returning * into h; if not found then return; end if;
  insert into ai_usage (agency_id, account_id, account_name, feature, model, key, tokens_in, tokens_out, cache_read, cache_write, cost, status, note, ms, ref, user_id)
    select h.agency_id, h.account_id, a.name, h.feature, p_model, h.key, p_in, p_out, p_read, p_write, p_cost, p_status, left(p_note, 300), p_ms, h.ref, h.user_id from accounts a where a.id = h.account_id;
end $$;
/* What was set aside for one request, when nobody knows what it really cost. */
create function ai_estimate(p_hold uuid) returns numeric language sql stable security definer set search_path = public as $$ select coalesce((select est from ai_holds where id = p_hold and account_id = app_account() and app_scope() = 'account'), 0) $$;
/* The server stopped while these were being written. Nobody knows whether they were charged, so the highest price counts. */
create function ai_sweep() returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if app_scope() <> 'system' then raise exception 'wrong scope'; end if;
  with h as (delete from ai_holds where at < now() - interval '15 minutes' returning *)
  insert into ai_usage (agency_id, account_id, account_name, feature, model, key, cost, status, note, ref, user_id) select h.agency_id, h.account_id, a.name, h.feature, h.model, h.key, h.est, 'Interrupted', 'The server stopped. The highest possible price was counted.', h.ref, h.user_id from h join accounts a on a.id = h.account_id;
  get diagnostics n = row_count; return n;
end $$;
revoke all on function ai_spent(), ai_hold(text, text, text, numeric, uuid, uuid), ai_done(uuid, text, text, text, int, int, int, int, numeric, int), ai_estimate(uuid), ai_sweep() from public;
grant execute on function ai_spent(), ai_hold(text, text, text, numeric, uuid, uuid), ai_done(uuid, text, text, text, int, int, int, int, numeric, int), ai_estimate(uuid), ai_sweep() to nexus_app;

