-- People: companies, duplicates, website visitors, bulk work, own record types, custom values, tags, data rules, lead scores, team chat, tracked links, manual actions, moving in.

/* ---- Settings of these screens. Made when somebody changes one. ---- */
create table people_settings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null unique,
  track text not null default 'off' check (track in ('off', 'ask', 'on')), keep_days int not null default 90 check (keep_days between 1 and 730),
  twins jsonb not null default '{}', tidy jsonb not null default '{}', objects_off text[] not null default '{}',
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('people_settings', true);
create policy find_by_token on people_settings for select using (app_scope() = 'auth');

/* ---- Companies ---- */
create table companies (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, industry text, city text, address text, website text, phone text, email text, owner_id uuid references users on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on companies (account_id, lower(name)); create index on companies (owner_id);
create table company_notes (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, company_id uuid not null, user_id uuid references users on delete set null, body text not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (company_id, account_id) references companies (id, account_id) on delete cascade);
create index on company_notes (company_id, created_at desc);
select tenant('companies', true), tenant('company_notes');
alter table contacts add company_id uuid, add score int not null default 0, add foreign key (company_id, account_id) references companies (id, account_id) on delete set null (company_id);
create index contacts_company on contacts (company_id) where company_id is not null; create index contacts_score on contacts (account_id, score desc) where deleted_at is null;
create index contacts_company_name on contacts (account_id, lower(company)) where company is not null;
create index contacts_names on contacts using gin (lower(name) gin_trgm_ops); create index contacts_phone_end on contacts (account_id, right(regexp_replace(phone, '\D', '', 'g'), 9));
/** The name of the company stays a text. When a company has that name, the contact belongs to it. */
create function link_company() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if nullif(btrim(new.company), '') is null then new.company_id := null;
  elsif (tg_op = 'INSERT' and new.company_id is null) or (tg_op = 'UPDATE' and new.company is distinct from old.company and new.company_id is not distinct from old.company_id) then
    new.company_id := (select id from companies c where c.account_id = new.account_id and lower(c.name) = lower(btrim(new.company)) order by created_at limit 1);
  end if; return new;
end $$;
create trigger company before insert or update of company on contacts for each row execute function link_company();
create function on_company() returns trigger language plpgsql security definer set search_path = public as $$
declare q text := coalesce(current_setting('app.quiet', true), '');
begin
  perform set_config('app.quiet', 'on', true); -- a new name for the company is not news about each of its people
  if tg_op = 'INSERT' then update contacts set company_id = new.id where account_id = new.account_id and company_id is null and lower(btrim(company)) = lower(new.name);
  elsif new.name is distinct from old.name then update contacts set company = new.name where company_id = new.id;
    update contacts set company_id = new.id where account_id = new.account_id and company_id is null and lower(btrim(company)) = lower(new.name); end if;
  perform set_config('app.quiet', q, true); return null;
end $$;
create trigger people after insert or update of name on companies for each row execute function on_company();

/* ---- Duplicates ---- */
create table not_same (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, a_id uuid not null, b_id uuid not null, user_id uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (a_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (b_id, account_id) references contacts (id, account_id) on delete cascade);
create unique index on not_same (least(a_id, b_id), greatest(a_id, b_id)); create index on not_same (b_id);
/* What a merge did, so that it can be taken back. */
create table merges (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, name text not null, gone jsonb not null, was jsonb not null, moved jsonb not null, dropped jsonb not null, user_id uuid references users on delete set null, auto boolean not null default false, undone_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id));
create index on merges (account_id, created_at desc); create index on merges (contact_id);
select tenant('not_same'), tenant('merges', true);

/* ---- Website visitors. The number is made by the browser and kept there, for one website only. ---- */
create table visitors (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, code uuid not null, contact_id uuid, came text, place text, pages int not null default 0, created_at timestamptz not null default now(), seen_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id), unique (account_id, code));
create index on visitors (account_id, seen_at desc); create index on visitors (contact_id);
create table visits (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, visitor_id uuid not null, url text not null, title text, seconds int not null default 0, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (visitor_id, account_id) references visitors (id, account_id) on delete cascade);
create index on visits (visitor_id, created_at desc);
select tenant('visitors', true), tenant('visits', true);

/* ---- Bulk work. An import is one too. ---- */
create table bulk_jobs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, kind text not null, data jsonb not null default '{}',
  status text not null default 'Running' check (status in ('Scheduled', 'Running', 'Paused', 'Stopped', 'Completed', 'Failed')), error text, state jsonb not null default '{}',
  total int not null default 0, done int not null default 0, failed int not null default 0, skipped int not null default 0, size int not null default 200, gap int not null default 0,
  created_by uuid references users on delete set null, next_at timestamptz not null default now(), finished_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on bulk_jobs (account_id, created_at desc); create index on bulk_jobs (next_at) where status in ('Scheduled', 'Running');
create table bulk_items (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, job_id uuid not null, n int not null, contact_id uuid, name text, item jsonb, status text not null default 'Waiting' check (status in ('Waiting', 'Done', 'Failed', 'Skipped')), error text,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (job_id, account_id) references bulk_jobs (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id));
create index on bulk_items (job_id, n) where status = 'Waiting'; create index on bulk_items (job_id, status, n); create index on bulk_items (contact_id);
create table bulk_files (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, job_id uuid not null unique, name text not null, data bytea not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (job_id, account_id) references bulk_jobs (id, account_id) on delete cascade);
/* Which row here belongs to which number in the other system, so that a second import does not make things twice. */
create table outside_ids (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, source text not null, kind text not null, outside text not null, here uuid not null,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, source, kind, outside));
create index on outside_ids (here);
select tenant('bulk_jobs', true), tenant('bulk_items'), tenant('bulk_files', true), tenant('outside_ids');

/* ---- Own record types ---- */
create table objects (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, one text not null, icon text not null default 'box', fields jsonb not null default '[]', links text[] not null default '{}', is_on boolean not null default true, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create unique index on objects (account_id, lower(name));
create table records (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, object_id uuid not null, name text not null, vals jsonb not null default '{}', search text not null default '', created_by uuid references users on delete set null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (object_id, account_id) references objects (id, account_id) on delete cascade, unique (id, account_id));
create index on records (object_id, created_at desc); create index on records using gin (search gin_trgm_ops);
create table record_links (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, record_id uuid not null, contact_id uuid, company_id uuid, deal_id uuid, created_at timestamptz not null default now(), check (num_nonnulls(contact_id, company_id, deal_id) = 1),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (record_id, account_id) references records (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (company_id, account_id) references companies (id, account_id) on delete cascade, foreign key (deal_id, account_id) references deals (id, account_id) on delete cascade,
  unique (record_id, contact_id), unique (record_id, company_id), unique (record_id, deal_id));
create index on record_links (contact_id); create index on record_links (company_id); create index on record_links (deal_id);
select tenant('objects'), tenant('records'), tenant('record_links');

/* ---- Custom values, tags, data rules ---- */
create table custom_values (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, key text not null check (key ~ '^[a-z][a-z0-9_]{0,60}$'), value text not null default '', created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, key));
/* Tags stand in the contacts themselves. This keeps those that nobody has yet. */
create table tags (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, name));
create table data_rules (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, field text not null, rule text not null check (rule in ('filled', 'email', 'phone', 'number', 'unique')), moment text not null default 'always', stage_id uuid, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (stage_id) references stages (id) on delete cascade, unique nulls not distinct (account_id, field, rule, moment, stage_id));
select tenant('custom_values'), tenant('tags'), tenant('data_rules');

/* ---- Tracked links ---- */
create table trigger_links (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, url text not null, code text not null unique, key text not null, tags text[] not null default '{}', clicks int not null default 0, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on trigger_links (account_id);
create table link_clicks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, link_id uuid not null, contact_id uuid, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (link_id, account_id) references trigger_links (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id));
create index on link_clicks (link_id, created_at desc); create index on link_clicks (contact_id, created_at desc);
select tenant('trigger_links', false, true), tenant('link_clicks');

/* ---- Things that a person does by hand ---- */
create table manual_actions (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, kind text not null check (kind in ('Call', 'SMS')), text text not null default '', assignee_id uuid references users on delete set null, due_at timestamptz not null default now(), status text not null default 'Pending' check (status in ('Pending', 'Completed', 'Skipped')),
  workflow_id uuid, run_id uuid, done_by uuid references users on delete set null, done_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (workflow_id) references workflows (id) on delete set null);
create index on manual_actions (account_id, status, due_at); create index on manual_actions (contact_id); create index on manual_actions (assignee_id) where status = 'Pending';
select tenant('manual_actions');

/* ---- Team chat ---- */
create table chat_rooms (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null default '', kind text not null check (kind in ('group', 'direct')), pair text, created_by uuid references users on delete set null, last_at timestamptz not null default now(), created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, pair));
create table room_people (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, room_id uuid not null, user_id uuid references users on delete cascade, read_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (room_id, account_id) references chat_rooms (id, account_id) on delete cascade, unique (room_id, user_id));
create index on room_people (user_id);
create table room_messages (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, room_id uuid not null, user_id uuid references users on delete set null, body text not null default '', deleted_at timestamptz, created_at timestamptz not null default clock_timestamp(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (room_id, account_id) references chat_rooms (id, account_id) on delete cascade, unique (id, account_id));
create index on room_messages (room_id, created_at desc);
create table room_files (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, message_id uuid not null, name text not null, type text not null, size int not null, data bytea not null,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (message_id, account_id) references room_messages (id, account_id) on delete cascade);
create index on room_files (message_id);
select tenant('chat_rooms'), tenant('room_people'), tenant('room_messages'), tenant('room_files');

/* ---- Lead scores ---- */
create table score_rules (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, kind text not null check (kind in ('form', 'replied', 'opened', 'clicked', 'booked', 'no_show', 'link', 'page', 'tag', 'paid', 'quiet')), points int not null check (points between -1000 and 1000), what text not null default '', days int not null default 60 check (days between 1 and 3650), once boolean not null default false, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on score_rules (account_id, kind);
create table score_log (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, rule_id uuid, kind text not null, points int not null, note text not null default '', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (rule_id, account_id) references score_rules (id, account_id) on delete set null (rule_id));
create index on score_log (contact_id, created_at desc); create index on score_log (rule_id, contact_id);
select tenant('score_rules', true), tenant('score_log');

/** Adds points to a contact and tells automations. */
create function add_score(ag uuid, ac uuid, contact uuid, p int, k text, rule uuid default null, why text default '') returns int language plpgsql security definer set search_path = public as $$
declare s int; begin
  update contacts set score = score + p where id = contact and account_id = ac and agency_id = ag returning score into s; if s is null or p = 0 then return s; end if;
  insert into score_log (agency_id, account_id, contact_id, rule_id, kind, points, note) values (ag, ac, contact, rule, k, p, left(coalesce(why, ''), 200));
  perform emit(ag, ac, 'score', contact, jsonb_build_object('score', s, 'from', s - p)); return s;
end $$;
revoke all on function add_score(uuid, uuid, uuid, int, text, uuid, text) from public; grant execute on function add_score(uuid, uuid, uuid, int, text, uuid, text) to nexus_app;
create function score_for(ag uuid, ac uuid, k text, contact uuid, d jsonb) returns void language plpgsql security definer set search_path = public as $$
declare r record; m text := case k when 'visit' then case when d->>'status' = 'No-show' then 'no_show' end when 'tag_added' then 'tag' when 'link' then 'link' when 'page' then 'page' when 'form' then 'form' when 'replied' then 'replied' when 'opened' then 'opened' when 'clicked' then 'clicked' when 'booked' then 'booked' when 'paid' then 'paid' end;
begin
  if m is null or contact is null or current_setting('app.quiet', true) = 'on' or coalesce(nullif(current_setting('app.depth', true), '')::int, 0) > 8 then return; end if;
  for r in select * from score_rules where account_id = ac and kind = m order by created_at loop
    if r.what <> '' and not (case m when 'form' then r.what in (coalesce(d->>'form', ''), coalesce(d->>'page', '')) when 'link' then r.what = d->>'link' when 'tag' then exists (select 1 from jsonb_array_elements_text(d->'tags') t where lower(t) = lower(r.what)) when 'page' then position(lower(r.what) in lower(coalesce(d->>'url', ''))) > 0 when 'clicked' then position(lower(r.what) in lower(coalesce(d->>'url', ''))) > 0 else true end) then continue; end if;
    if r.once and exists (select 1 from score_log where rule_id = r.id and contact_id = contact) then continue; end if;
    perform add_score(ag, ac, contact, r.points, m, r.id, case m when 'tag' then r.what when 'page' then d->>'url' when 'link' then d->>'name' else '' end);
  end loop;
end $$;
revoke all on function score_for(uuid, uuid, text, uuid, jsonb) from public; grant execute on function score_for(uuid, uuid, text, uuid, jsonb) to nexus_app;
/** What gives points. These triggers stand beside those that start automations: emit() writes nothing when no automation listens, and points count anyway. */
create function on_score() returns trigger language plpgsql security definer set search_path = public as $$
declare k text; c uuid; d jsonb := '{}';
begin
  if not exists (select 1 from score_rules r where r.account_id = new.account_id) then return null; end if;
  case tg_table_name
    when 'contacts' then k := 'tag_added'; c := new.id; d := jsonb_build_object('tags', case when tg_op = 'INSERT' then to_jsonb(new.tags) else to_jsonb(array(select unnest(new.tags) except select unnest(old.tags))) end); if d->'tags' = '[]' then return null; end if;
    when 'messages' then k := case when tg_op = 'INSERT' then 'replied' else 'opened' end; c := new.contact_id;
    when 'clicks' then k := 'clicked'; select contact_id into c from messages where id = new.message_id; d := jsonb_build_object('url', new.url);
    when 'appointments' then k := case when tg_op = 'INSERT' then 'booked' else 'visit' end; c := new.contact_id; d := jsonb_build_object('status', new.status);
    when 'form_entries' then k := 'form'; c := new.contact_id; d := jsonb_build_object('form', new.form_id, 'page', new.design_id);
    when 'payments' then k := 'paid'; c := new.contact_id;
  end case;
  perform score_for(new.agency_id, new.account_id, k, c, d); return null;
end $$;
create trigger scores_new after insert on contacts for each row when (cardinality(new.tags) > 0) execute function on_score();
create trigger scores after update of tags on contacts for each row when (new.tags is distinct from old.tags) execute function on_score();
create trigger scores_new after insert on messages for each row when (not new.is_out and new.channel <> 'Call') execute function on_score();
create trigger scores after update of opened_at on messages for each row when (new.opened_at is not null and old.opened_at is null) execute function on_score();
create trigger scores after insert on clicks for each row execute function on_score();
create trigger scores_new after insert on appointments for each row when (new.calendar_id is not null) execute function on_score();
create trigger scores after update of status on appointments for each row when (new.calendar_id is not null and new.status is distinct from old.status) execute function on_score();
create trigger scores after insert on form_entries for each row execute function on_score();
create trigger scores after insert on payments for each row when (new.status = 'Paid') execute function on_score();
