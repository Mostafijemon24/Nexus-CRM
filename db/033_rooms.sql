/* Own video rooms: where the video server is, meetings, who was there, chat, polls, recordings. The picture and sound themselves only pass through the video server. */

/* The video server of the whole platform. One row. Empty address: the one that runs beside this program, when it was turned on. */
create table vr_platform (
  one boolean primary key default true check (one), is_on boolean not null default true, url text, api_key text, secret_enc text, store_enc text, record boolean not null default false,
  most int not null default 25 check (most between 2 and 1000), viewers int not null default 200 check (viewers between 10 and 10000), minutes int not null default 0 check (minutes >= 0), -- minutes of all people of one account in a month; 0: no limit
  checked_at timestamptz, error text, heard_at timestamptz, updated_at timestamptz not null default now());
insert into vr_platform default values;
alter table vr_platform enable row level security;
create policy own on vr_platform using (app_scope() = 'platform');
create policy work on vr_platform using (app_scope() = 'system');
create policy see on vr_platform for select using (app_scope() in ('account', 'agency'));
grant select, update on vr_platform to nexus_app;

create table vr_settings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null unique,
  waiting text not null default 'Everyone' check (waiting in ('Everyone', 'Unknown', 'Nobody')), -- who has to be let in: all guests, only those without a link of their own, or nobody
  chat boolean not null default true, share boolean not null default true, marks boolean not null default false, -- marks: bookings become showed or no-show by themselves
  record boolean not null default false, keep_days int not null default 30 check (keep_days between 1 and 3650), words boolean not null default false, welcome text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('vr_settings', true);

alter table calendars add column video boolean not null default false;
alter table services add column video boolean not null default false;
alter table sh_webinars add column video boolean not null default false; -- live on our own server instead of a link to somewhere else

/* One link. keep: a room that can be used again and again. run: how often it was used; the people, the chat and the recordings belong to one run. server: where it runs, chosen when the first person comes in. */
create table vr_meetings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  code text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 16), title text not null, kind text not null default 'Meeting' check (kind in ('Meeting', 'Booking', 'Room', 'Chat', 'Webinar', 'Lesson')), keep boolean not null default false,
  user_id uuid references users on delete set null, contact_id uuid, appointment_id uuid, calendar_id uuid, session_id uuid, chat_id uuid, room_id uuid,
  starts_at timestamptz, ends_at timestamptz, waiting text check (waiting in ('Everyone', 'Unknown', 'Nobody')), chat boolean not null default true, share boolean not null default true, files jsonb not null default '[]', note text,
  run int not null default 1, server text, opened_at timestamptz, live_at timestamptz, quiet_at timestamptz, ended_at timestamptz, off boolean not null default false, locked boolean not null default false, offer jsonb, closed_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (appointment_id), unique (session_id),
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (appointment_id, account_id) references appointments (id, account_id) on delete cascade, foreign key (calendar_id, account_id) references calendars (id, account_id) on delete cascade,
  foreign key (session_id, account_id) references sh_sessions (id, account_id) on delete cascade, foreign key (chat_id, account_id) references chat_rooms (id, account_id) on delete cascade, foreign key (room_id, account_id) references rooms (id, account_id) on delete cascade);
create index on vr_meetings (account_id, starts_at desc); create index on vr_meetings (contact_id); create index on vr_meetings (chat_id); create unique index on vr_meetings (room_id);
create unique index on vr_meetings (calendar_id, starts_at) where appointment_id is null and calendar_id is not null; -- a group booking: everybody of one time in one room
create index on vr_meetings (id) where opened_at is not null; create index on vr_meetings (ends_at) where closed_at is null;
select tenant('vr_meetings', true, true);

/* Who was invited, waits, is there or was there. key: the secret of this one person in their link and their browser. seconds: how long they were really in the room. */
create table vr_people (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, meeting_id uuid not null, run int not null default 1,
  key text not null unique default replace(gen_random_uuid()::text, '-', ''), name text not null default '', role text not null default 'Guest' check (role in ('Host', 'Speaker', 'Guest', 'Viewer')), state text not null default 'Invited' check (state in ('Invited', 'Waiting', 'Allowed', 'In', 'Left', 'Removed', 'Refused')),
  contact_id uuid, user_id uuid references users on delete set null, guest_id uuid, appointment_id uuid, device text, lang text,
  joined_at timestamptz, in_since timestamptz, seen_at timestamptz, left_at timestamptz, seconds int not null default 0, hand_at timestamptz, agreed_at timestamptz, told jsonb not null default '[]', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (appointment_id),
  foreign key (meeting_id, account_id) references vr_meetings (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (guest_id, account_id) references sh_guests (id, account_id) on delete cascade, foreign key (appointment_id, account_id) references appointments (id, account_id) on delete cascade);
create index on vr_people (meeting_id, run); create index on vr_people (contact_id); create unique index on vr_people (guest_id); create index on vr_people (seen_at) where state in ('In', 'Waiting'); create index on vr_people (account_id, joined_at);
select tenant('vr_people', true);

create table vr_chat (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, meeting_id uuid not null, run int not null default 1, person_id uuid, name text not null default '', body text not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (meeting_id, account_id) references vr_meetings (id, account_id) on delete cascade, foreign key (person_id, account_id) references vr_people (id, account_id) on delete set null (person_id));
create index on vr_chat (meeting_id, run, created_at); create index on vr_chat (person_id);
select tenant('vr_chat');

create table vr_polls (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, meeting_id uuid not null, question text not null, options jsonb not null, state text not null default 'Ready' check (state in ('Ready', 'Open', 'Closed')), created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), foreign key (meeting_id, account_id) references vr_meetings (id, account_id) on delete cascade);
create index on vr_polls (meeting_id);
select tenant('vr_polls');

/* An answer in a poll, or "I want to know this too" for a question of a webinar. */
alter table sh_questions add constraint sh_questions_own unique (id, account_id);
create table vr_votes (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, person_id uuid not null, poll_id uuid, question_id uuid, pick int not null default 0, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (person_id, account_id) references vr_people (id, account_id) on delete cascade, foreign key (poll_id, account_id) references vr_polls (id, account_id) on delete cascade, foreign key (question_id, account_id) references sh_questions (id, account_id) on delete cascade,
  unique nulls not distinct (person_id, poll_id, question_id), check (num_nonnulls(poll_id, question_id) = 1));
create index on vr_votes (poll_id); create index on vr_votes (question_id);
select tenant('vr_votes');

/* file and sound are names of files in the video folder of the server. lines: what was said. result: the summary. */
create table vr_recordings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, meeting_id uuid not null, run int not null default 1, server text not null, job text, job_sound text,
  state text not null default 'Starting' check (state in ('Starting', 'Running', 'Saving', 'Ready', 'Failed')), file text, sound text, size bigint not null default 0, seconds int not null default 0, by_name text not null default '', error text,
  words text check (words in ('Waiting', 'Working', 'Done', 'Failed')), words_error text, lines jsonb not null default '[]', result jsonb, tries int not null default 0, due_at timestamptz not null default now(), started_at timestamptz, ended_at timestamptz, gone_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), foreign key (meeting_id, account_id) references vr_meetings (id, account_id) on delete cascade);
create index on vr_recordings (meeting_id); create index on vr_recordings (account_id, created_at desc); create index on vr_recordings (due_at) where state in ('Starting', 'Running', 'Saving') or words in ('Waiting', 'Working'); create index on vr_recordings (gone_at) where file is not null; create index on vr_recordings (job); create index on vr_recordings (job_sound);
create unique index on vr_recordings (meeting_id) where state in ('Starting', 'Running'); -- one recording at a time
select tenant('vr_recordings', true);

alter table sh_sessions add column vr_recording uuid;

/* The background program looks which bookings still need a room. It only reads here; every change happens within the account. */
do $$ declare t text; begin foreach t in array array['appointments', 'calendars', 'services', 'service_bookings'] loop
  if not exists (select 1 from pg_policies where tablename = t and policyname = 'work') then execute format($p$create policy vr_look on %I for select using (app_scope() = 'system')$p$, t); end if; end loop; end $$;
