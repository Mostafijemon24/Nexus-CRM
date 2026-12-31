-- The app on the phone: devices that get push news, messages written without a connection, places of field jobs, and the keys for the app stores.

/* A device of somebody of the team. It belongs to one login: when the login ends, no more news goes there. */
create table mb_devices (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references users on delete cascade, session_id uuid not null references sessions (id) on delete cascade, agency_id uuid references agencies on delete cascade,
  kind text not null check (kind in ('web', 'fcm', 'apns')), address text not null, address_hash bytea not null unique, p256dh text, auth text, topic text,
  name text not null default '', hide boolean not null default false, is_on boolean not null default true, sent_at timestamptz, error text, created_at timestamptz not null default now(),
  check (kind <> 'web' or (p256dh is not null and auth is not null)));
create index on mb_devices (user_id); create index on mb_devices (session_id);
alter table mb_devices enable row level security;
create policy login on mb_devices using (app_scope() in ('auth', 'system'));
grant select, insert, update, delete on mb_devices to nexus_app;

/* A device of a customer, for the client portal. kinds: what the person agreed to. */
create table mb_members (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, member_id uuid not null, contact_id uuid not null, session bytea not null references member_sessions (token_hash) on delete cascade,
  kind text not null check (kind in ('web', 'fcm', 'apns')), address text not null, address_hash bytea not null, p256dh text, auth text, topic text, base text not null, lang text not null default 'en',
  name text not null default '', kinds text[] not null default '{}', hide boolean not null default false, agreed_at timestamptz not null default now(), sent_at timestamptz, error text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (member_id, account_id) references members (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (account_id, address_hash));
create index on mb_members (contact_id); create index on mb_members (session);
select tenant('mb_members', true);

/* What still has to be pushed. Empty again after some seconds, except in quiet hours. */
create table mb_pushes (
  id bigserial primary key, agency_id uuid not null, account_id uuid not null, user_id uuid references users on delete cascade, contact_id uuid, notice_id uuid references notices on delete cascade,
  kind text not null, title text not null, body text not null default '', go text, tag text, tries int not null default 0, due_at timestamptz not null default now(), created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, check ((user_id is null) <> (contact_id is null)));
create index on mb_pushes (due_at); create unique index on mb_pushes (notice_id) where notice_id is not null;
select tenant('mb_pushes', true);
grant usage on sequence mb_pushes_id_seq to nexus_app;

/* The phone sends a message again when it is not sure that it arrived. It is taken only once. */
create table mb_once (
  agency_id uuid not null, account_id uuid not null, user_id uuid not null references users on delete cascade, key text not null, answer jsonb, created_at timestamptz not null default now(), primary key (account_id, user_id, key),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on mb_once (created_at);
select tenant('mb_once', true);

/* Where somebody was when they said that they are at the job. Only when they press the button. */
create table mb_places (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, job_id uuid not null, user_id uuid references users on delete set null, lat double precision not null check (lat between -90 and 90), lng double precision not null check (lng between -180 and 180), accuracy int not null default 0, away int, mark text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (job_id, account_id) references field_jobs (id, account_id) on delete cascade, unique (job_id, mark));
create index on mb_places (job_id, at desc);
select tenant('mb_places');

/* The keys of an agency for its own apps: a service account of Firebase and a push key of Apple. The secret part is sealed. */
create table mb_keys (
  agency_id uuid not null references agencies on delete cascade, kind text not null check (kind in ('fcm', 'apns')), doc jsonb not null default '{}', secret_enc text not null, error text, checked_at timestamptz, created_at timestamptz not null default now(), primary key (agency_id, kind));
select agency_table('mb_keys');

/* A third way to hear about something, beside the program and email. Who turned an event off in the program does not get it on the phone either. */
alter table notice_prefs add column push boolean not null default true;
update notice_prefs set push = app;

create function mb_notice() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if new.read_at is not null or not exists (select 1 from mb_devices d where d.user_id = new.user_id and d.agency_id = new.agency_id and d.is_on)
    or exists (select 1 from notice_prefs p where p.account_id = new.account_id and p.user_id = new.user_id and p.kind = new.kind and not p.push) then return null; end if;
  insert into mb_pushes (agency_id, account_id, user_id, notice_id, kind, title, body, go, tag) values (new.agency_id, new.account_id, new.user_id, new.id, new.kind, new.title, new.body, new.go, coalesce(new.kind || ':' || new.contact_id, new.id::text))
    on conflict (notice_id) where notice_id is not null do update set body = excluded.body, title = excluded.title, due_at = now(), tries = 0;
  return null;
end $$;
create trigger mb_notice after insert or update of body, created_at on notices for each row execute function mb_notice();

/* News for customers who agreed to it on their phone. */
create function mb_tell(ag uuid, ac uuid, contact uuid, k text, t text, b text, g text, tg text) returns void language sql security definer set search_path = public as $$
  insert into mb_pushes (agency_id, account_id, contact_id, kind, title, body, go, tag) select ag, ac, contact, k, t, left(coalesce(b, ''), 400), g, tg
    where coalesce(current_setting('app.quiet', true), '') <> 'on' and exists (select 1 from mb_members d where d.account_id = ac and d.contact_id = contact and d.kinds @> array[k]) $$;
create function mb_member_news() returns trigger language plpgsql security definer set search_path = public as $$
declare n jsonb := to_jsonb(new); o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}' end; c uuid := nullif(n->>'contact_id', '')::uuid; r record;
begin
  if tg_table_name = 'messages' then
    if (tg_op = 'INSERT' or o->>'status' = 'Scheduled') and c is not null and (n->>'is_out')::boolean and n->>'channel' = 'Chat' and n->>'status' <> 'Scheduled' then perform mb_tell(new.agency_id, new.account_id, c, 'message', 'New message', n->>'body', 'messages', 'message'); end if;
  elsif tg_table_name = 'appointments' then
    if c is null or (n->>'starts_at')::timestamptz < now() then return null; end if;
    if tg_op = 'INSERT' then perform mb_tell(new.agency_id, new.account_id, c, 'visit', 'Your visit is booked', n->>'starts_at', 'appointments', n->>'id');
    elsif n->>'status' = 'Cancelled' and o->>'status' <> 'Cancelled' then perform mb_tell(new.agency_id, new.account_id, c, 'visit', 'Your visit is cancelled', n->>'starts_at', 'appointments', n->>'id');
    elsif n->>'starts_at' is distinct from o->>'starts_at' and n->>'status' = 'Confirmed' then perform mb_tell(new.agency_id, new.account_id, c, 'visit', 'Your visit has a new time', n->>'starts_at', 'appointments', n->>'id'); end if;
  elsif tg_table_name = 'invoices' then
    if c is not null and n->>'kind' = 'Invoice' and n->>'status' = 'Sent' and o->>'status' is distinct from 'Sent' then perform mb_tell(new.agency_id, new.account_id, c, 'invoice', 'You have a new invoice', coalesce(nullif(n->>'title', ''), n->>'number'), 'invoices', n->>'id'); end if;
  elsif tg_table_name = 'member_access' then
    if n->>'course_id' is not null and n->>'status' = 'Active' and o->>'status' is distinct from 'Active' then perform mb_tell(new.agency_id, new.account_id, c, 'course', 'A course is open for you', (select name from courses where id = (n->>'course_id')::uuid), 'courses/' || (n->>'course_id'), n->>'course_id'); end if;
  elsif tg_table_name = 'lessons' then
    for r in select a.contact_id, x.name from member_access a join courses x on x.id = a.course_id where a.course_id = (n->>'course_id')::uuid and a.status = 'Active' and (a.ends_at is null or a.ends_at > now()) and x.is_on and x.deleted_at is null and exists (select 1 from mb_members d where d.contact_id = a.contact_id) loop
      perform mb_tell(new.agency_id, new.account_id, r.contact_id, 'course', 'A new lesson is there', r.name, 'courses/' || (n->>'course_id'), n->>'course_id'); end loop;
  end if; return null;
end $$;
do $$ declare t text; begin
  foreach t in array array['messages', 'appointments', 'invoices', 'member_access'] loop execute format('create trigger mb_member_news after insert or update on %I for each row execute function mb_member_news()', t); end loop;
  create trigger mb_member_news after insert on lessons for each row execute function mb_member_news();
end $$;
revoke all on function mb_tell(uuid, uuid, uuid, text, text, text, text, text), mb_notice(), mb_member_news() from public;
