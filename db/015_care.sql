-- Customer care: help desk, help centre, satisfaction, health, projects, field service, timesheets.

/* Choices of the account and its counters. data: what is not here has the first choice of the program. */
create table care_settings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null unique, data jsonb not null default '{}', tickets int not null default 0, jobs int not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);

alter table tasks add unique (id, account_id);

/* ---- Help desk ---- */
create table tickets (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid,
  number int not null, subject text not null, status text not null default 'Open' check (status in ('Open', 'Waiting', 'Solved')), priority text not null default 'Medium' check (priority in ('Low', 'Medium', 'High', 'Urgent')),
  type text, team text, assignee_id uuid references users on delete set null, source text not null default 'By hand', channel text not null default 'Email' check (channel in ('Email', 'SMS')), fields jsonb not null default '{}',
  first_due timestamptz, first_at timestamptz, solve_due timestamptz, held_at timestamptz, -- held_at: the clock stands still while we wait for the customer
  solved_at timestamptz, told boolean not null default false, merged_into uuid, last_at timestamptz not null default now(), last_in boolean not null default true, created_by uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id),
  unique (id, account_id), unique (account_id, number), foreign key (merged_into, account_id) references tickets (id, account_id) on delete set null (merged_into));
create index on tickets (account_id, status, last_at desc); create index on tickets (contact_id); create index on tickets (first_due) where first_at is null and not told and status = 'Open'; create index on tickets (solve_due) where not told and status = 'Open';
/* in: from the customer. out: our answer. note: only the team. event: what changed. */
create table ticket_posts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, ticket_id uuid not null, kind text not null check (kind in ('in', 'out', 'note', 'event')), body text not null default '',
  user_id uuid references users on delete set null, message_id uuid, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (ticket_id, account_id) references tickets (id, account_id) on delete cascade, foreign key (message_id, account_id) references messages (id, account_id) on delete set null (message_id), unique (id, account_id));
create index on ticket_posts (ticket_id, created_at); create unique index on ticket_posts (message_id) where message_id is not null;
create table ticket_files (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, post_id uuid not null, name text not null, type text not null, size int not null, data bytea not null,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (post_id, account_id) references ticket_posts (id, account_id) on delete cascade);
create index on ticket_files (post_id);
create table ticket_links (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, ticket_id uuid not null, other_id uuid not null check (other_id <> ticket_id),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (ticket_id, account_id) references tickets (id, account_id) on delete cascade, foreign key (other_id, account_id) references tickets (id, account_id) on delete cascade, unique (ticket_id, other_id));
create index on ticket_links (other_id);
create table ticket_macros (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, body text not null default '', status text, priority text, assignee_id uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on ticket_macros (account_id);
create table ticket_views (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, filter jsonb not null default '{}', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on ticket_views (account_id);
/* Emails and texts that came in and may belong to a ticket. The background program takes them out again within seconds. */
create table care_mail (
  message_id uuid primary key, agency_id uuid not null, account_id uuid not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (message_id, account_id) references messages (id, account_id) on delete cascade);

/* ---- Help centre ---- */
create table help_centers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null unique, slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,80}$'), title text not null, about text, color text, lang text not null default 'en', langs text[] not null default '{}',
  is_on boolean not null default false, ask boolean not null default true, for_ai boolean not null default true, source_id uuid, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (source_id, account_id) references ai_sources (id, account_id) on delete set null (source_id), unique (agency_id, slug));
create table help_topics (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, about text, names jsonb not null default '{}', position double precision not null default 0, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on help_topics (account_id, position);
/* title, body: what is being written. live: what visitors read. first_id: the article that this one is a translation of. */
create table help_articles (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, topic_id uuid, first_id uuid, lang text not null default 'en', slug text not null check (slug ~ '^[\w-]{1,100}$'),
  title text not null, body text not null default '', live jsonb, plain text not null default '', status text not null default 'Draft' check (status in ('Draft', 'Published')), position double precision not null default 0,
  reads int not null default 0, yes int not null default 0, no int not null default 0, user_id uuid references users on delete set null, live_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  search text generated always as (lower(coalesce(live->>'title', '') || ' ' || plain)) stored,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (topic_id, account_id) references help_topics (id, account_id) on delete set null (topic_id),
  unique (id, account_id), unique (account_id, slug), foreign key (first_id, account_id) references help_articles (id, account_id) on delete cascade, unique (first_id, lang));
create index on help_articles (account_id, updated_at desc); create index on help_articles (topic_id);
create table help_versions (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, article_id uuid not null, title text not null, body text not null, user_id uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (article_id, account_id) references help_articles (id, account_id) on delete cascade);
create index on help_versions (article_id, created_at desc);
/* What visitors looked for. found: how many articles the last search brought. */
create table help_searches (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, words text not null, n int not null default 1, found int not null default 0, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, words));

/* ---- Satisfaction ---- */
create table surveys (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, kind text not null check (kind in ('NPS', 'CSAT', 'CES')), question text not null, after text not null default 'none' check (after in ('none', 'visit', 'ticket', 'paid', 'booked', 'job', 'course')),
  by text not null default 'Email' check (by in ('Email', 'SMS')), wait int not null default 120 check (wait between 0 and 43200), low int not null default 6, rest_days int not null default 30 check (rest_days between 0 and 365), task boolean not null default true, is_on boolean not null default false, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on surveys (account_id);
create table survey_answers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, survey_id uuid not null, contact_id uuid not null, about uuid, -- the visit, ticket or payment that it asks about
  status text not null default 'Waiting' check (status in ('Waiting', 'Sent', 'Skipped', 'Answered')), reason text, send_at timestamptz not null default now(), sent_at timestamptz, by text,
  score int, comment text, answered_at timestamptz, task_id uuid, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (survey_id, account_id) references surveys (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (task_id, account_id) references tasks (id, account_id) on delete set null (task_id), unique (id, account_id), unique (survey_id, contact_id, about));
create index on survey_answers (task_id);
create index on survey_answers (send_at) where status = 'Waiting'; create index on survey_answers (account_id, answered_at desc); create index on survey_answers (contact_id);

/* ---- Health of a customer: 0 to 100 ---- */
create table health_scores (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null unique, score int not null check (score between 0 and 100), status text not null check (status in ('Healthy', 'Watch', 'At risk')), parts jsonb not null default '{}', why jsonb not null default '[]',
  value bigint not null default 0, renews_on date, told_at timestamptz, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on health_scores (account_id, score);
create table health_days (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, day date not null, score int not null,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (contact_id, day));

/* ---- Projects ---- */
create table projects (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, folder text, about text, contact_id uuid, deal_id uuid, owner_id uuid references users on delete set null, color int not null default 1 check (color between 1 and 4),
  status text not null default 'Active' check (status in ('Active', 'On hold', 'Done')), template boolean not null default false, starts_on date, due_on date, budget bigint, hours numeric(9, 2), rate bigint, currency text, shared boolean not null default false,
  done_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (deal_id, account_id) references deals (id, account_id) on delete set null (deal_id), unique (id, account_id));
create index on projects (account_id, template, status); create index on projects (contact_id); create index on projects (deal_id);
create table project_stages (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, project_id uuid not null, name text not null, position int not null default 0, done boolean not null default false,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (project_id, account_id) references projects (id, account_id) on delete cascade, unique (id, account_id));
create index on project_stages (project_id, position);
create table milestones (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, project_id uuid not null, name text not null, due_on date, days int, owner_id uuid references users on delete set null, done_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (project_id, account_id) references projects (id, account_id) on delete cascade, unique (id, account_id));
create index on milestones (project_id);
/* Where a task stands in a project. days: in a template, how many days after the start it is due. */
create table project_tasks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, task_id uuid not null unique, project_id uuid not null, stage_id uuid, milestone_id uuid, position double precision not null default 0, hours numeric(7, 2), days int, shared boolean not null default false,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (task_id, account_id) references tasks (id, account_id) on delete cascade, foreign key (project_id, account_id) references projects (id, account_id) on delete cascade,
  foreign key (stage_id, account_id) references project_stages (id, account_id) on delete set null (stage_id), foreign key (milestone_id, account_id) references milestones (id, account_id) on delete set null (milestone_id));
create index on project_tasks (project_id, stage_id, position); create index on project_tasks (milestone_id);
create table project_notes (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, project_id uuid not null, task_id uuid, body text not null, user_id uuid references users on delete set null, theirs boolean not null default false, shared boolean not null default false, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (project_id, account_id) references projects (id, account_id) on delete cascade, foreign key (task_id, account_id) references tasks (id, account_id) on delete cascade);
create index on project_notes (project_id, created_at); create index on project_notes (task_id);
create table project_files (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, project_id uuid not null, name text not null, type text not null, size int not null, data bytea not null, shared boolean not null default false, user_id uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (project_id, account_id) references projects (id, account_id) on delete cascade);
create index on project_files (project_id);

/* ---- Field service ---- */
create table field_areas (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, places text not null default '', user_id uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on field_areas (account_id);
create table field_jobs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, number int not null, title text not null, contact_id uuid, area_id uuid, assignee_id uuid references users on delete set null, project_id uuid,
  status text not null default 'New' check (status in ('New', 'Scheduled', 'On the way', 'In progress', 'Done', 'Cancelled')), address text, lat double precision, lng double precision, starts_at timestamptz, ends_at timestamptz, value bigint, currency text not null, note text, report text,
  checks jsonb not null default '[]', signed_by text, signed_at timestamptz, estimate_id uuid, invoice_id uuid, repeats text not null default 'No' check (repeats in ('No', 'Weekly', 'Every 2 weeks', 'Monthly', 'Every 3 months', 'Every 6 months', 'Yearly')), next_id uuid,
  way_at timestamptz, started_at timestamptz, done_at timestamptz, created_by uuid references users on delete set null, created_at timestamptz not null default now(), check (ends_at > starts_at),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (area_id, account_id) references field_areas (id, account_id) on delete set null (area_id), foreign key (project_id, account_id) references projects (id, account_id) on delete set null (project_id),
  foreign key (estimate_id, account_id) references invoices (id, account_id) on delete set null (estimate_id), foreign key (invoice_id, account_id) references invoices (id, account_id) on delete set null (invoice_id), unique (id, account_id), unique (account_id, number));
create index on field_jobs (account_id, starts_at); create index on field_jobs (account_id, status, created_at desc); create index on field_jobs (contact_id); create index on field_jobs (assignee_id, starts_at);
create table field_parts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, job_id uuid not null, product_id uuid, name text not null, qty numeric(12, 3) not null default 1 check (qty > 0), price bigint not null default 0 check (price >= 0), taxed boolean not null default true, position int not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (job_id, account_id) references field_jobs (id, account_id) on delete cascade, foreign key (product_id, account_id) references products (id, account_id) on delete set null (product_id));
create index on field_parts (job_id);
create table field_files (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, job_id uuid not null, kind text not null check (kind in ('before', 'after', 'signature')), name text not null, type text not null, size int not null, data bytea not null, mark text, user_id uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (job_id, account_id) references field_jobs (id, account_id) on delete cascade, unique (job_id, mark));
create index on field_files (job_id);

/* ---- Time ---- */
create table time_people (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid references users on delete cascade, hours numeric(5, 2) not null default 40 check (hours between 0 and 168), rate bigint,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, user_id));
/* Without an end the clock is running. seconds counts then from the start. */
create table time_entries (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid references users on delete set null, day date not null, started_at timestamptz, ended_at timestamptz, seconds int not null default 0 check (seconds between 0 and 86400), running boolean not null default false,
  note text, project_id uuid, task_id uuid, job_id uuid, contact_id uuid, billable boolean not null default true, rate bigint, invoice_id uuid, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (project_id, account_id) references projects (id, account_id) on delete set null (project_id), foreign key (task_id, account_id) references tasks (id, account_id) on delete set null (task_id), foreign key (job_id, account_id) references field_jobs (id, account_id) on delete set null (job_id),
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (invoice_id, account_id) references invoices (id, account_id) on delete set null (invoice_id));
create unique index one_clock on time_entries (account_id, user_id) where running;
create index on time_entries (account_id, day); create index on time_entries (user_id, day); create index on time_entries (project_id); create index on time_entries (job_id); create index on time_entries (task_id); create index on time_entries (contact_id); create index on time_entries (invoice_id);
/* week: its Monday. Approved weeks cannot be changed. */
create table time_weeks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid references users on delete cascade, week date not null check (extract(isodow from week) = 1), status text not null default 'Pending' check (status in ('Pending', 'Approved', 'Sent back')), note text, by_name text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, user_id, week));

do $$ declare t text; begin
  foreach t in array array['help_topics', 'help_articles', 'help_versions', 'help_searches', 'ticket_files', 'ticket_links', 'ticket_macros', 'ticket_views', 'health_scores', 'health_days', 'project_stages', 'milestones', 'project_tasks', 'project_notes', 'project_files', 'field_areas', 'field_parts', 'field_files', 'time_people', 'time_weeks', 'projects', 'surveys', 'ticket_posts'] loop perform tenant(t); end loop;
  foreach t in array array['care_settings', 'tickets', 'care_mail', 'survey_answers', 'field_jobs', 'time_entries'] loop perform tenant(t, true); end loop;
end $$;
select tenant('help_centers', false, true);

/* ---- What happens by itself ---- */
create function care_in() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if current_setting('app.quiet', true) = 'on' then return null; end if;
  insert into care_mail (message_id, agency_id, account_id) values (new.id, new.agency_id, new.account_id) on conflict do nothing; return null;
end $$;
create trigger care_in after insert on messages for each row when (not new.is_out and new.channel in ('Email', 'SMS')) execute function care_in();

/* Puts one person in line for every survey of that kind. Any module may call it. Nobody is asked twice about the same thing. */
create function survey_ask(ag uuid, ac uuid, what text, contact uuid, thing uuid) returns void language plpgsql security definer set search_path = public as $$ begin
  if contact is null or current_setting('app.quiet', true) = 'on' then return; end if;
  insert into survey_answers (agency_id, account_id, survey_id, contact_id, about, send_at) select ag, ac, s.id, contact, thing, now() + s.wait * interval '1 minute' from surveys s where s.agency_id = ag and s.account_id = ac and s.is_on and s.after = what and exists (select 1 from contacts where id = contact and account_id = ac) on conflict do nothing;
end $$;
revoke all on function survey_ask(uuid, uuid, text, uuid, uuid) from public; grant execute on function survey_ask(uuid, uuid, text, uuid, uuid) to nexus_app;
create function care_ask() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if tg_table_name = 'appointments' then
    if tg_op = 'INSERT' then perform survey_ask(new.agency_id, new.account_id, 'booked', new.contact_id, new.id); end if;
    if new.status = 'Showed' and (tg_op = 'INSERT' or old.status <> 'Showed') then perform survey_ask(new.agency_id, new.account_id, 'visit', new.contact_id, new.id); end if;
  elsif new.status = 'Paid' and (tg_op = 'INSERT' or old.status <> 'Paid') then perform survey_ask(new.agency_id, new.account_id, 'paid', new.contact_id, new.id); end if; return null;
end $$;
create trigger care_ask after insert or update of status on appointments for each row when (new.calendar_id is not null) execute function care_ask();
create trigger care_ask after insert or update of status on payments for each row execute function care_ask();
/* What comes back from a copy never writes to customers. */
create function care_quiet() returns trigger language plpgsql as $$ begin if current_setting('app.quiet', true) = 'on' and new.status = 'Waiting' then new.status := 'Skipped'; new.reason := 'Brought back from a copy'; end if; return new; end $$;
create trigger care_quiet before insert on survey_answers for each row execute function care_quiet();

/* Two contacts become one: what may exist only once stays with the one that already has it. */
create function care_once() returns trigger language plpgsql security definer set search_path = public as $$ declare n int; begin
  if new.contact_id is distinct from old.contact_id then
    if tg_table_name = 'health_scores' then select 1 into n from health_scores where contact_id = new.contact_id; elsif tg_table_name = 'health_days' then select 1 into n from health_days where contact_id = new.contact_id and day = new.day; else select 1 into n from survey_answers where contact_id = new.contact_id and survey_id = new.survey_id and about = new.about; end if;
    if n is not null then return null; end if; end if; return new;
end $$;
create trigger care_once before update on health_scores for each row execute function care_once(); create trigger care_once before update on health_days for each row execute function care_once(); create trigger care_once before update of contact_id on survey_answers for each row execute function care_once();

create function care_news() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if tg_table_name = 'tickets' then
    if tg_op = 'INSERT' then perform emit(new.agency_id, new.account_id, 'ticket_new', new.contact_id, jsonb_build_object('ticket', new.id, 'priority', new.priority, 'source', new.source, 'text', new.subject));
    elsif new.status is distinct from old.status and new.merged_into is null then
      perform emit(new.agency_id, new.account_id, 'ticket_status', new.contact_id, jsonb_build_object('ticket', new.id, 'status', new.status, 'text', new.subject));
      if new.status = 'Solved' then perform survey_ask(new.agency_id, new.account_id, 'ticket', new.contact_id, new.id); end if; end if;
  elsif tg_table_name = 'field_jobs' then
    if tg_op = 'INSERT' or new.status is distinct from old.status then
      perform emit(new.agency_id, new.account_id, 'job_status', new.contact_id, jsonb_build_object('job', new.id, 'status', new.status, 'text', new.title));
      if new.status = 'Done' then perform survey_ask(new.agency_id, new.account_id, 'job', new.contact_id, new.id); end if; end if;
  elsif tg_table_name = 'projects' then
    if not new.template and (tg_op = 'INSERT' or new.status is distinct from old.status) then perform emit(new.agency_id, new.account_id, 'project_status', new.contact_id, jsonb_build_object('project', new.id, 'status', new.status, 'text', new.name)); end if;
  elsif new.answered_at is not null and old.answered_at is null then perform emit(new.agency_id, new.account_id, 'rated', new.contact_id, jsonb_build_object('answer', new.id, 'survey', new.survey_id, 'score', new.score, 'kind', (select kind from surveys where id = new.survey_id), 'low', new.score <= (select low from surveys where id = new.survey_id), 'text', new.comment)); end if; return null;
end $$;
create trigger care_news after insert or update of status on tickets for each row execute function care_news();
create trigger care_news after insert or update of status on field_jobs for each row execute function care_news();
create trigger care_news after insert or update of status on projects for each row execute function care_news();
create trigger care_news after update of answered_at on survey_answers for each row execute function care_news();

/* A task that is done anywhere also moves on in its project. The next one of a repeating task takes the same place, at the beginning. */
create function care_task() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if new.done_at is not null and old.done_at is null then
    update project_tasks p set stage_id = coalesce((select id from project_stages s where s.project_id = p.project_id and s.done order by position limit 1), p.stage_id) where p.task_id = new.id and not exists (select 1 from project_stages s where s.id = p.stage_id and s.done);
  elsif new.done_at is null and old.done_at is not null then
    update project_tasks p set stage_id = coalesce((select id from project_stages s where s.project_id = p.project_id and not s.done order by position limit 1), p.stage_id) where p.task_id = new.id and exists (select 1 from project_stages s where s.id = p.stage_id and s.done);
  end if;
  if new.next_id is not null and old.next_id is null then
    insert into project_tasks (agency_id, account_id, task_id, project_id, stage_id, milestone_id, position, hours, shared) select p.agency_id, p.account_id, new.next_id, p.project_id, (select id from project_stages s where s.project_id = p.project_id and not s.done order by position limit 1), p.milestone_id, p.position, p.hours, p.shared from project_tasks p where p.task_id = new.id on conflict do nothing;
  end if; return null;
end $$;
create trigger care_task after update of done_at, next_id on tasks for each row execute function care_task();
