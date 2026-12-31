-- Reports, news for the team, the API, outgoing webhooks, rules about consent and keeping data, and settings of an account.

/* Everything about an account that is only a choice: limits, rules, languages, own menu links, parts in trial. */
create table rp_settings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null unique, doc jsonb not null default '{}', updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('rp_settings', true);

/* How a contact came to us: every visit that we could connect to a person. */
create table rp_touches (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, kind text not null check (kind in ('form', 'booking', 'chat')),
  source text, medium text, campaign text, term text, content text, class text not null default 'Direct', page text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on rp_touches (contact_id, at); create index on rp_touches (account_id, at desc);
select tenant('rp_touches', true);

/* News on its way to people of the team. Written by the database itself, sent on by the background program. */
create table rp_outbox (
  id bigint generated always as identity primary key, agency_id uuid not null, account_id uuid not null, kind text not null, contact_id uuid, user_id uuid, data jsonb not null default '{}', at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on rp_outbox (account_id);
select tenant('rp_outbox', true);
/* Things that must be told only once, such as "80 percent of the limit in May". */
create table rp_once (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, key text not null, at timestamptz not null default now(), unique (account_id, key),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on rp_once (at);
select tenant('rp_once', true);
/* Quiet hours and the daily summary of one person. */
create table rp_mine (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid not null references users on delete cascade, doc jsonb not null default '{}', learn text[] not null default '{}', unique (account_id, user_id),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('rp_mine', true);

/* The API. A key is shown once; only its hash is kept. */
create table rp_keys (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, hint text not null, hash bytea not null unique, can text[] not null default '{}', test boolean not null default false,
  user_id uuid references users on delete set null, last_at timestamptz, revoked_at timestamptz, created_at timestamptz not null default now(), unique (id, account_id),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on rp_keys (account_id);
create table rp_calls (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, key_id uuid not null, method text not null, path text not null, status int not null, error text, ms int not null default 0, ip text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (key_id, account_id) references rp_keys (id, account_id) on delete cascade);
create index on rp_calls (account_id, at desc); create index on rp_calls (at); create index on rp_calls (key_id, at);
create table rp_idem (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, key_id uuid not null, key text not null, hash bytea not null, status int, body jsonb, at timestamptz not null default now(), unique (key_id, key),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (key_id, account_id) references rp_keys (id, account_id) on delete cascade);
create index on rp_idem (account_id); create index on rp_idem (at);
select tenant('rp_keys', false, true), tenant('rp_calls', true), tenant('rp_idem', true);

/* Outgoing webhooks. */
create table rp_hooks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, url text not null, events text[] not null default '{}', secret_enc text not null default '', is_on boolean not null default true, error text, bad_since timestamptz, created_at timestamptz not null default now(), unique (id, account_id),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on rp_hooks (account_id);
create table rp_sends (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, hook_id uuid not null, event text not null, contact_id uuid, data jsonb not null default '{}', body text,
  status text not null default 'Waiting' check (status in ('Waiting', 'Sending', 'Sent', 'Failed')), tries int not null default 0, next_at timestamptz not null default now(), code int, error text, ms int, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (hook_id, account_id) references rp_hooks (id, account_id) on delete cascade);
create index on rp_sends (next_at) where status in ('Waiting', 'Sending'); create index on rp_sends (account_id, at desc); create index on rp_sends (hook_id, at desc);
select tenant('rp_hooks', true), tenant('rp_sends', true);

/* Own reports, and the marketing audit. code: part of the link to share, a new one makes old links useless. */
create table rp_reports (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, doc jsonb not null default '{"w":[]}', days int not null default 30, every text not null default '' check (every in ('', 'week', 'month')), day int not null default 1, hour int not null default 8,
  mails text[] not null default '{}', code text not null unique default encode(sha256(gen_random_uuid()::text::bytea), 'hex'), shared boolean not null default false, next_at timestamptz, sent_at timestamptz, error text, created_by uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on rp_reports (account_id); create index on rp_reports (next_at) where next_at is not null;
create table rp_audits (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, score int not null, doc jsonb not null, code text not null unique default encode(sha256(gen_random_uuid()::text::bytea), 'hex'), shared boolean not null default false, created_by uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on rp_audits (account_id, created_at desc);
select tenant('rp_reports', true, true), tenant('rp_audits', false, true);

/* Who agreed to what, or took it back. Nothing here is ever changed. */
create table rp_consents (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, person text not null default '', what text not null check (what in ('Email', 'SMS', 'Calls', 'Form')), given boolean not null, how text not null, words text, page text, ip text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id));
create index on rp_consents (account_id, at desc); create index on rp_consents (contact_id, what, at desc);
/* What a customer chose on the page with their wishes. */
create table rp_wishes (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null unique, reminders boolean not null default true, news_email boolean not null default true, news_sms boolean not null default true, often text not null default 'all' check (often in ('all', 'month')), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on rp_wishes (account_id);
/* Somebody asks for a copy of their data, or to be deleted. */
create table rp_requests (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, person text not null, kind text not null check (kind in ('Copy', 'Deletion')), note text, due_on date not null, status text not null default 'Open' check (status in ('Open', 'Done', 'Refused')), done_at timestamptz, done_by uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id));
create index on rp_requests (account_id, created_at desc); create index on rp_requests (contact_id);
select tenant('rp_consents', true), tenant('rp_wishes', true), tenant('rp_requests');

/* ---- What happened: also for webhooks ---- */
create or replace function emit(ag uuid, ac uuid, k text, contact uuid, d jsonb default '{}') returns void language plpgsql security definer set search_path = public as $$
declare deep int := coalesce(nullif(current_setting('app.depth', true), '')::int, 0);
begin
  if contact is null or current_setting('app.quiet', true) = 'on' or deep > 8 then return; end if;
  insert into rp_sends (agency_id, account_id, hook_id, event, contact_id, data) select ag, ac, h.id, k, contact, coalesce(d, '{}') from rp_hooks h where h.account_id = ac and h.is_on and h.events @> array[k];
  if not exists (select 1 from workflows w where w.account_id = ac and w.listens @> array[k]) or not may(ac, 'flows') then return; end if;
  insert into events (agency_id, account_id, kind, contact_id, data, depth) values (ag, ac, k, contact, coalesce(d, '{}'), deep);
end $$;

/* ---- News for the team ----
   app.user: who is doing this right now, so that nobody is told about their own work. */
create function rp_tell(ag uuid, ac uuid, k text, contact uuid, d jsonb) returns void language sql security definer set search_path = public as $$
  insert into rp_outbox (agency_id, account_id, kind, contact_id, user_id, data) select ag, ac, k, contact, nullif(current_setting('app.user', true), '')::uuid, coalesce(d, '{}') where coalesce(current_setting('app.quiet', true), '') <> 'on' $$;
create function rp_news() returns trigger language plpgsql security definer set search_path = public as $$
declare n jsonb := to_jsonb(new); o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}' end;
  t text := tg_table_name; c uuid := nullif(n->>'contact_id', '')::uuid; k text; d jsonb := '{}';
begin
  if t = 'messages' then
    if tg_op = 'INSERT' and not (n->>'is_out')::boolean and n->>'channel' <> 'Call' then k := 'message.new'; d := jsonb_build_object('text', left(coalesce(nullif(n->>'body', ''), n->>'subject', ''), 300), 'channel', n->>'channel');
    elsif n->>'channel' = 'Call' and not (n->>'is_out')::boolean and n->>'status' in ('Missed', 'Voicemail') and n->>'status' is distinct from o->>'status' then k := 'call.missed'; d := jsonb_build_object('status', n->>'status'); end if;
  elsif t = 'appointments' and n->>'calendar_id' is not null then
    if tg_op = 'INSERT' then k := 'booking.new'; elsif n->>'status' = 'Cancelled' and o->>'status' <> 'Cancelled' then k := 'booking.cancelled'; end if;
    d := jsonb_build_object('id', n->>'id', 'at', n->>'starts_at', 'title', n->>'title');
  elsif t = 'form_entries' then k := 'form.new'; d := jsonb_build_object('form', n->>'form_id', 'design', n->>'design_id');
  elsif t = 'deals' and n->>'status' = 'Won' and o->>'status' is distinct from 'Won' then k := 'deal.won'; d := jsonb_build_object('id', n->>'id', 'name', n->>'name', 'value', n->'value', 'owner', n->>'owner_id');
  elsif t = 'payments' and n->>'status' = 'Paid' and o->>'status' is distinct from 'Paid' then k := 'payment.in'; d := jsonb_build_object('amount', n->'amount', 'currency', n->>'currency');
  elsif t = 'invoices' and n->>'kind' = 'Invoice' and (n->>'late')::boolean and not coalesce((o->>'late')::boolean, false) then k := 'invoice.late'; d := jsonb_build_object('id', n->>'id', 'number', n->>'number', 'total', n->'total', 'paid', n->'paid', 'currency', n->>'currency');
  elsif t = 'tasks' and n->>'assignee_id' is not null and n->>'assignee_id' is distinct from o->>'assignee_id' and n->>'done_at' is null then k := 'task.given'; d := jsonb_build_object('title', n->>'title', 'to', n->>'assignee_id');
  elsif t = 'workflow_runs' and n->>'status' = 'Failed' and o->>'status' is distinct from 'Failed' and not (n->>'test')::boolean then k := 'flow.failed'; d := jsonb_build_object('run', n->>'id', 'flow', n->>'workflow_id', 'reason', n->>'reason');
  elsif t in ('connections', 'channels') and n->>'account_id' is not null and n->>'error' is not null and o->>'error' is null then k := 'link.broken'; d := jsonb_build_object('kind', n->>'kind', 'label', n->>'label', 'error', left(n->>'error', 200), 'to', n->>'user_id'); c := null;
  end if;
  if k is not null then perform rp_tell(new.agency_id, new.account_id, k, c, d); end if; return null;
end $$;
do $$ declare t text; begin
  foreach t in array array['messages', 'appointments', 'form_entries', 'deals', 'payments', 'invoices', 'tasks', 'workflow_runs', 'connections', 'channels'] loop execute format('create trigger rp_news after insert or update on %I for each row execute function rp_news()', t); end loop;
end $$;

/* ---- Consent ----
   Every change is written down. When the account wants it, saying no in one channel counts for the other one too. */
create function rp_no() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.quiet', true), '') <> 'on' and ((new.no_sms and not old.no_sms) <> (new.no_email and not old.no_email)) and exists (select 1 from rp_settings s where s.account_id = new.account_id and (s.doc->'rules'->>'across')::boolean) then
    if new.no_sms and not old.no_sms then new.no_email := true; else new.no_sms := true; end if;
  end if; return new;
end $$;
create trigger rp_no before update of no_sms, no_email on contacts for each row execute function rp_no();
create function rp_consent() returns trigger language plpgsql security definer set search_path = public as $$
declare how text := coalesce(nullif(current_setting('app.how', true), ''), case when nullif(current_setting('app.user', true), '') is not null then 'Changed by the team' else 'Changed by the customer or an automation' end);
begin
  if current_setting('app.quiet', true) = 'on' then return null; end if;
  insert into rp_consents (agency_id, account_id, contact_id, person, what, given, how) select new.agency_id, new.account_id, new.id, coalesce(new.email, new.phone, new.name), x.w, x.g, how from (values ('SMS', not new.no_sms, old.no_sms), ('Email', not new.no_email, old.no_email), ('Calls', not new.no_calls, old.no_calls)) x (w, g, before) where x.g = x.before;
  return null;
end $$;
create trigger rp_consent after update of no_sms, no_email, no_calls on contacts for each row when (new.no_sms <> old.no_sms or new.no_email <> old.no_email or new.no_calls <> old.no_calls) execute function rp_consent();

/* ---- Limits of one account in this month ---- */
create function rp_used(ac uuid, what text) returns numeric language plpgsql stable security definer set search_path = public as $$
declare z text; m timestamptz; r numeric;
begin
  if ac is distinct from app_account() and app_scope() <> 'system' then return 0; end if;
  select timezone into z from accounts where id = ac; m := date_trunc('month', now() at time zone z) at time zone z;
  if what in ('sms', 'email') then select count(*) into r from messages where account_id = ac and at >= m and is_out and channel = case what when 'sms' then 'SMS' else 'Email' end and status not in ('Waiting', 'Scheduled', 'Sending', 'Failed');
  elsif what = 'calls' then select ceil(coalesce(sum(seconds), 0) / 60.0) into r from messages where account_id = ac and at >= m and channel = 'Call';
  elsif what in ('ai', 'voice') then select coalesce(sum(cost), 0) into r from ai_usage where account_id = ac and at >= m and (feature in ('Phone agent', 'Call summary')) = (what = 'voice'); end if;
  return coalesce(r, 0);
end $$;
/* True when nothing more of this may go out this month. */
create function rp_over(ac uuid, what text) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select rp_used(ac, what) >= (s.doc->'limits'->what->>'max')::numeric from rp_settings s where s.account_id = ac and s.doc->'limits'->what->>'max' is not null and coalesce(s.doc->'limits'->what->>'act', 'stop') = 'stop'), false) $$;
revoke all on function rp_tell(uuid, uuid, text, uuid, jsonb), rp_used(uuid, text), rp_over(uuid, text) from public;
grant execute on function rp_used(uuid, text), rp_over(uuid, text) to nexus_app;
create index if not exists rp_msg_month on messages (account_id, at) where is_out; create index if not exists rp_ai_month on ai_usage (account_id, at);
create index if not exists rp_runs_at on workflow_runs (account_id, started_at desc);

