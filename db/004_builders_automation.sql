-- Designed pages and emails, forms, automations, campaigns, forwarding, connected websites and the target for answering.

/* Pictures in pages and emails. Everybody who has the address may see them. */
create table assets (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  name text not null, type text not null check (type in ('image/png', 'image/jpeg', 'image/gif', 'image/webp')),
  size int not null, wide int, high int, sha bytea not null, data bytea not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (account_id, sha));
create index on assets (account_id, created_at desc);

/* draft is what somebody is working on, live is what visitors see. */
create table designs (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  kind text not null check (kind in ('page', 'email')),
  name text not null, slug text,
  draft jsonb not null, live jsonb, rev int not null default 1,
  is_on boolean not null default false,
  password text, -- hashed
  split_id uuid, split_share int not null default 50 check (split_share between 1 and 99), -- a second version of the page, and how many visitors see it
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), live_at timestamptz, deleted_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (id, account_id), unique (agency_id, slug));
create index on designs (account_id, kind, updated_at desc);

create table forms (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  name text not null, slug text not null,
  draft jsonb not null, live jsonb, rev int not null default 1,
  is_on boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), live_at timestamptz, deleted_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (id, account_id), unique (agency_id, slug));
create index on forms (account_id, updated_at desc);

create table form_entries (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  form_id uuid, design_id uuid, contact_id uuid, -- from a form, or from a short form on a page
  answers jsonb not null, -- [{"id", "q", "a"}] with the question as it was asked
  score int, total numeric(14, 2), lang text, page text,
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (form_id, account_id) references forms (id, account_id) on delete cascade,
  foreign key (design_id, account_id) references designs (id, account_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade,
  unique (id, account_id));
create index on form_entries (form_id, at desc);
create index on form_entries (design_id, at desc);
create index on form_entries (contact_id, at desc);
create table entry_files (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  entry_id uuid not null, question text not null,
  name text not null, type text not null, size int not null, data bytea not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (entry_id, account_id) references form_entries (id, account_id) on delete cascade);
create index on entry_files (entry_id);

/* How often a page or a form was seen, started and sent, one row for each day. */
create table hits (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  ref uuid not null, step int not null default 0, day date not null,
  seen int not null default 0, started int not null default 0, sent int not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (ref, step, day));
create index on hits (account_id);

/* A web address of a client that shows their pages. */
create table page_domains (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  host text not null, home_id uuid,
  token text not null, ok boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (home_id, account_id) references designs (id, account_id) on delete set null (home_id));
create unique index on page_domains (host) where ok;
create unique index on page_domains (account_id, host);

/* A website somewhere else that has our short piece of code on it. */
create table sites (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  name text not null, url text not null, key text not null unique,
  config jsonb not null default '{}',
  seen_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on sites (account_id);

/* Automations. kind 'emails' is a row of emails; it is turned into the same steps. */
create table workflows (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  kind text not null default 'flow' check (kind in ('flow', 'emails')),
  name text not null,
  draft jsonb not null, rev int not null default 1,
  version int not null default 0, -- the one that runs; 0 was never turned on
  is_on boolean not null default false,
  listens text[] not null default '{}', -- the events it wants to hear about: to start, and for the people who are in it
  clock jsonb not null default '{}', -- the last day each timed start was looked at
  hook text not null unique, -- the address for data from other programs
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), live_at timestamptz, deleted_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (id, account_id));
create index on workflows (account_id, kind, updated_at desc);
create index workflows_live on workflows (account_id) where listens <> '{}';

create table versions (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  kind text not null check (kind in ('workflow', 'design', 'form')), ref uuid not null, version int not null,
  data jsonb not null,
  user_id uuid references users on delete set null,
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (ref, version));
create index on versions (account_id);

-- What happened, until the worker has looked at it. Written in the same transaction as the change itself, so nothing is lost.
create table events (
  id bigint primary key generated always as identity,
  agency_id uuid not null, account_id uuid not null,
  kind text not null, contact_id uuid not null, data jsonb not null default '{}',
  depth int not null default 0, tries int not null default 0,
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on events (account_id);

/* One person on the way through one automation. "at" is the step that comes next. A step, its log line and the new "at" are saved together. */
create table workflow_runs (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  workflow_id uuid not null, version int not null, contact_id uuid not null,
  about text not null default '', -- the booking or the deal it is about: two bookings of one person are two runs
  status text not null default 'Active' check (status in ('Active', 'Done', 'Stopped', 'Failed')),
  step text, wait jsonb, wake_at timestamptz not null default now(),
  data jsonb not null default '{}', doc jsonb, -- doc: only for a test of something that is not turned on yet
  n int not null default 0, tries int not null default 0, depth int not null default 0,
  test boolean not null default false, fast boolean not null default false, reason text,
  started_at timestamptz not null default now(), ended_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (workflow_id, account_id) references workflows (id, account_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade,
  unique (id, account_id));
create unique index one_run_at_a_time on workflow_runs (workflow_id, contact_id, about) where status = 'Active' and not test;
create index runs_due on workflow_runs (wake_at) where status = 'Active';
create index on workflow_runs (contact_id, started_at desc);
create index on workflow_runs (workflow_id, started_at desc);
create table run_logs (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  run_id uuid not null, n int not null, step text, kind text not null,
  status text not null check (status in ('Done', 'Waiting', 'Skipped', 'Failed')), text text, message_id uuid,
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (run_id, account_id) references workflow_runs (id, account_id) on delete cascade,
  unique (run_id, n)); -- the same step cannot be written down twice

/* Things for the world outside that are not messages to a customer: emails to the team, forwarded mail, webhooks. */
create table deliveries (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  kind text not null check (kind in ('mail', 'webhook')), key text,
  payload jsonb not null, files jsonb, run_id uuid,
  status text not null default 'Waiting' check (status in ('Waiting', 'Sending', 'Sent', 'Failed')),
  tries int not null default 0, next_at timestamptz not null default now(), error text,
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (account_id, key));
create index deliveries_due on deliveries (next_at) where status in ('Waiting', 'Sending');

/* The design of an email that was sent, kept once however many people got it. */
create table mail_bodies (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  sha bytea not null, html text not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (account_id, sha), unique (id, account_id));
alter table messages add column mail_id uuid, add column vars jsonb, add column bulk boolean not null default false,
  add column flow_id uuid, add column step text, add column run_id uuid, add column campaign_id uuid, add column variant text,
  add column opened_at timestamptz, add column opens int not null default 0, add column clicked_at timestamptz, add column clicks int not null default 0,
  add column answer_sec int, add column answer_late boolean, -- how long the customer waited, counted in opening hours
  add foreign key (mail_id, account_id) references mail_bodies (id, account_id) on delete set null (mail_id);
create index on messages (flow_id, step) where flow_id is not null;
create index on messages (campaign_id) where campaign_id is not null;
create index on messages (mail_id) where mail_id is not null;
create table clicks (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  message_id uuid not null, url text not null, n int not null default 1,
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (message_id, account_id) references messages (id, account_id) on delete cascade);
create unique index on clicks (message_id, md5(url));

create table campaigns (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  name text not null, channel text not null check (channel in ('SMS', 'Email')),
  subject text, subject_b text, body text not null default '', design jsonb,
  audience jsonb not null default '{}', per_hour int not null default 200 check (per_hour between 1 and 100000),
  number_id uuid,
  status text not null default 'Draft' check (status in ('Draft', 'Scheduled', 'Sending', 'Paused', 'Done', 'Cancelled')),
  send_at timestamptz, next_at timestamptz, error text,
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), started_at timestamptz, done_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (id, account_id));
create index on campaigns (account_id, created_at desc);
create table campaign_people (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  campaign_id uuid not null, contact_id uuid not null, n int not null,
  status text not null default 'Waiting' check (status in ('Waiting', 'Sent', 'Skipped')), reason text,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (campaign_id, account_id) references campaigns (id, account_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade,
  unique (campaign_id, contact_id)); -- nobody gets the same campaign twice
create index on campaign_people (campaign_id, n) where status = 'Waiting';

create table mail_rules (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  position int not null default 0, is_on boolean not null default true,
  what text not null check (what in ('to', 'from', 'subject', 'text')), words text not null,
  action text not null check (action in ('forward', 'give', 'task', 'tag', 'flow', 'drop')), target text not null default '',
  keep boolean not null default true, attach boolean not null default true,
  hits int not null default 0, hit_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on mail_rules (account_id, position);

create table keywords (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  word text not null, whole boolean not null default true, answer text, tag text, flow_id uuid, is_on boolean not null default true,
  hits int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (account_id, word));

/* How fast customers should get an answer. */
create table targets (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null unique,
  is_on boolean not null default false, minutes int not null default 15 check (minutes between 1 and 10080),
  hours jsonb not null default '{"1":[["09:00","17:00"]],"2":[["09:00","17:00"]],"3":[["09:00","17:00"]],"4":[["09:00","17:00"]],"5":[["09:00","17:00"]]}',
  tell uuid[] not null default '{}', -- who gets an email when an answer is late, besides the owner of the contact
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
alter table conversations add column waiting_since timestamptz, add column answer_by timestamptz, add column late_told boolean not null default false;
create index conversations_waiting on conversations (answer_by) where waiting_since is not null and not late_told;

/* Opening hours: how long between two moments, and when so many minutes are over. Without hours, every minute counts. */
create function open_parts(a timestamptz, days int, hours jsonb, zone text) returns table (s timestamptz, e timestamptz) language sql stable as $$
  select (d + (h->>0)::time) at time zone zone, (d + (h->>1)::time) at time zone zone from generate_series((a at time zone zone)::date::timestamp, ((a at time zone zone)::date + days)::timestamp, interval '1 day') d, jsonb_array_elements(hours -> extract(isodow from d)::int::text) h order by 1 $$;
create function open_seconds(a timestamptz, b timestamptz, hours jsonb, zone text) returns int language sql stable as $$
  select case when hours = '{}' then extract(epoch from b - a)::int else coalesce((select sum(extract(epoch from least(b, e) - greatest(a, s)))::int from open_parts(a, least(400, (b::date - a::date) + 1), hours, zone) where e > a and s < b), 0) end $$;
create function open_until(a timestamptz, minutes int, hours jsonb, zone text) returns timestamptz language plpgsql stable as $$
declare r record; rest interval := make_interval(mins => minutes);
begin
  if hours = '{}' then return a + rest; end if;
  for r in select * from open_parts(a, 60, hours, zone) where e > a loop
    if r.e - greatest(a, r.s) >= rest then return greatest(a, r.s) + rest; end if; rest := rest - (r.e - greatest(a, r.s));
  end loop; return a + make_interval(mins => minutes);
end $$;

do $$ declare t text; begin
  foreach t in array array['assets','designs','forms','form_entries','entry_files','hits','page_domains','sites','workflows','versions','events','workflow_runs','run_logs','deliveries','mail_bodies','clicks','campaigns','campaign_people','mail_rules','keywords','targets'] loop
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy tenant on %I using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account())$p$, t);
    execute format('grant select, insert, update, delete on %I to nexus_app', t);
  end loop;
  foreach t in array array['workflows','events','workflow_runs','run_logs','deliveries','campaigns','campaign_people','conversations'] loop execute format($p$create policy work on %I using (app_scope() = 'system')$p$, t); end loop;
  foreach t in array array['designs','forms'] loop execute format($p$create policy find_by_address on %I for select using (app_scope() = 'agency' and agency_id = app_agency())$p$, t); end loop;
  foreach t in array array['assets','sites','page_domains','workflows'] loop execute format($p$create policy find_by_token on %I for select using (app_scope() = 'auth')$p$, t); end loop;
end $$;
-- A domain may be connected by one account only, wherever that account is.
create policy see_taken on page_domains for select using (app_scope() = 'agency' and agency_id = app_agency());

/* ---- What happened ----
   Written by the database itself, so no part of the program can forget it. It is only kept when an automation of this account listens.
   app.quiet = on: this change is not news (an import, a restore, an automatic answer). app.depth: how many automations led to this change. */
create function emit(ag uuid, ac uuid, k text, contact uuid, d jsonb default '{}') returns void language plpgsql security definer set search_path = public as $$
declare deep int := coalesce(nullif(current_setting('app.depth', true), '')::int, 0);
begin
  if contact is null or current_setting('app.quiet', true) = 'on' or deep > 8 then return; end if;
  if not exists (select 1 from workflows w where w.account_id = ac and w.listens @> array[k]) then return; end if;
  insert into events (agency_id, account_id, kind, contact_id, data, depth) values (ag, ac, k, contact, coalesce(d, '{}'), deep);
end $$;
revoke all on function emit(uuid, uuid, text, uuid, jsonb) from public; grant execute on function emit(uuid, uuid, text, uuid, jsonb) to nexus_app;

create function on_contact() returns trigger language plpgsql security definer set search_path = public as $$
declare plus text[]; minus text[]; f text[];
begin
  if tg_op = 'INSERT' then
    perform emit(new.agency_id, new.account_id, 'contact_new', new.id, jsonb_build_object('source', new.source));
    if cardinality(new.tags) > 0 then perform emit(new.agency_id, new.account_id, 'tag_added', new.id, jsonb_build_object('tags', new.tags)); end if; return null;
  end if;
  if new.tags is distinct from old.tags then
    plus := array(select unnest(new.tags) except select unnest(old.tags)); minus := array(select unnest(old.tags) except select unnest(new.tags));
    if cardinality(plus) > 0 then perform emit(new.agency_id, new.account_id, 'tag_added', new.id, jsonb_build_object('tags', plus)); end if;
    if cardinality(minus) > 0 then perform emit(new.agency_id, new.account_id, 'tag_removed', new.id, jsonb_build_object('tags', minus)); end if;
  end if;
  if (new.no_sms and not old.no_sms) or (new.no_email and not old.no_email) then perform emit(new.agency_id, new.account_id, 'opted_out', new.id, jsonb_build_object('channel', case when new.no_sms and not old.no_sms then 'SMS' else 'Email' end)); end if;
  f := array_remove(array[case when new.name is distinct from old.name then 'name' end, case when new.email is distinct from old.email then 'email' end, case when new.phone is distinct from old.phone then 'phone' end, case when new.company is distinct from old.company then 'company' end, case when new.source is distinct from old.source then 'source' end, case when new.owner_id is distinct from old.owner_id then 'owner' end], null)
    || array(select 'custom.' || k from (select jsonb_object_keys(new.custom || old.custom) k) x where new.custom -> k is distinct from old.custom -> k);
  if cardinality(f) > 0 then perform emit(new.agency_id, new.account_id, 'contact_changed', new.id, jsonb_build_object('fields', f)); end if;
  return null;
end $$;
create trigger news after insert or update on contacts for each row execute function on_contact();

create function on_message() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if not new.is_out and new.channel <> 'Call' then
      perform emit(new.agency_id, new.account_id, 'replied', new.contact_id, jsonb_build_object('message', new.id, 'channel', new.channel, 'text', left(coalesce(new.subject || ' ', '') || new.body, 2000)));
    end if; return null;
  end if;
  if new.channel = 'Call' and new.status is distinct from old.status and new.status in ('Missed', 'Voicemail', 'Answered', 'No answer', 'Busy') then
    perform emit(new.agency_id, new.account_id, 'call', new.contact_id, jsonb_build_object('message', new.id, 'status', new.status, 'out', new.is_out));
  end if;
  if new.is_out and new.channel <> 'Call' and new.status = 'Failed' and old.status <> 'Failed' then perform emit(new.agency_id, new.account_id, 'not_delivered', new.contact_id, jsonb_build_object('message', new.id, 'channel', new.channel, 'flow', new.flow_id)); end if;
  if new.opened_at is not null and old.opened_at is null then perform emit(new.agency_id, new.account_id, 'opened', new.contact_id, jsonb_build_object('message', new.id, 'campaign', new.campaign_id, 'flow', new.flow_id)); end if;
  return null;
end $$;
create trigger news after insert or update on messages for each row execute function on_message();

create function on_click() returns trigger language plpgsql security definer set search_path = public as $$
begin perform emit(new.agency_id, new.account_id, 'clicked', m.contact_id, jsonb_build_object('message', new.message_id, 'url', new.url, 'campaign', m.campaign_id, 'flow', m.flow_id)) from messages m where m.id = new.message_id; return null; end $$;
create trigger news after insert on clicks for each row execute function on_click();

create function on_appointment() returns trigger language plpgsql security definer set search_path = public as $$
declare d jsonb := jsonb_build_object('appointment', new.id, 'calendar', new.calendar_id, 'status', new.status);
begin
  if new.calendar_id is null then return null; end if;
  if tg_op = 'INSERT' then perform emit(new.agency_id, new.account_id, 'booked', new.contact_id, d); return null; end if;
  if new.status is distinct from old.status then perform emit(new.agency_id, new.account_id, 'visit', new.contact_id, d); end if;
  if new.starts_at is distinct from old.starts_at then perform emit(new.agency_id, new.account_id, 'moved', new.contact_id, d); end if;
  return null;
end $$;
create trigger news after insert or update on appointments for each row execute function on_appointment();

create function on_deal() returns trigger language plpgsql security definer set search_path = public as $$
declare d jsonb := jsonb_build_object('deal', new.id, 'pipeline', new.pipeline_id, 'stage', new.stage_id, 'status', new.status, 'value', new.value);
begin
  if tg_op = 'INSERT' then perform emit(new.agency_id, new.account_id, 'deal_new', new.contact_id, d); return null; end if;
  if new.stage_id is distinct from old.stage_id then perform emit(new.agency_id, new.account_id, 'deal_stage', new.contact_id, d || jsonb_build_object('from', old.stage_id)); end if;
  if new.status is distinct from old.status then perform emit(new.agency_id, new.account_id, 'deal_status', new.contact_id, d); end if;
  return null;
end $$;
create trigger news after insert or update on deals for each row execute function on_deal();

create function on_task() returns trigger language plpgsql security definer set search_path = public as $$
declare k uuid := coalesce(new.contact_id, (select contact_id from deals where id = new.deal_id)); d jsonb := jsonb_build_object('task', new.id, 'title', new.title);
begin
  if tg_op = 'INSERT' then perform emit(new.agency_id, new.account_id, 'task_new', k, d); elsif new.done_at is not null and old.done_at is null then perform emit(new.agency_id, new.account_id, 'task_done', k, d); end if; return null;
end $$;
create trigger news after insert or update on tasks for each row execute function on_task();

create function on_note() returns trigger language plpgsql security definer set search_path = public as $$
begin perform emit(new.agency_id, new.account_id, 'note', new.contact_id, jsonb_build_object('note', new.id, 'text', left(new.body, 500))); return null; end $$;
create trigger news after insert on notes for each row execute function on_note();

create function on_entry() returns trigger language plpgsql security definer set search_path = public as $$
begin perform emit(new.agency_id, new.account_id, 'form', new.contact_id, jsonb_build_object('entry', new.id, 'form', new.form_id, 'page', new.design_id, 'score', new.score)); return null; end $$;
create trigger news after insert on form_entries for each row execute function on_entry();
