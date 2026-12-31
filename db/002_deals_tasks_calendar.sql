-- Deals, tasks and the calendar.
create extension if not exists btree_gist;

create table pipelines (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  name text not null,
  position double precision not null default 0,
  reasons text[] not null default '{}', -- why a deal was lost
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (id, account_id));
create index on pipelines (account_id, position);

create table stages (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  pipeline_id uuid not null,
  name text not null,
  position int not null default 0,
  chance int not null default 50 check (chance between 0 and 100),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (pipeline_id, account_id) references pipelines (id, account_id) on delete cascade,
  unique (id, pipeline_id, account_id));
create index on stages (pipeline_id, position);

create table deals (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  pipeline_id uuid not null, stage_id uuid not null,
  contact_id uuid,
  name text not null,
  value numeric(14, 2) not null default 0 check (value >= 0),
  status text not null default 'Open' check (status in ('Open', 'Won', 'Lost')),
  lost_reason text, source text, note text,
  owner_id uuid references users on delete set null,
  close_on date, -- when somebody expects it to be decided
  position double precision not null default 0,
  stage_at timestamptz not null default now(), -- in this stage since
  closed_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (stage_id, pipeline_id, account_id) references stages (id, pipeline_id, account_id), -- a stage with deals cannot disappear
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id),
  unique (id, account_id));
create index deals_board on deals (stage_id, position) where status = 'Open';
create index on deals (account_id, status, created_at desc);
create index on deals (contact_id);
create index on deals (owner_id);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  title text not null, note text,
  due_on date, due_time time, -- in the time zone of the account
  priority text not null default 'Medium' check (priority in ('Low', 'Medium', 'High')),
  repeats text not null default 'No' check (repeats in ('No', 'Daily', 'Weekly', 'Monthly')),
  assignee_id uuid references users on delete set null,
  created_by uuid references users on delete set null,
  contact_id uuid, deal_id uuid,
  done_at timestamptz, done_by uuid references users on delete set null,
  next_id uuid, -- the task that a repeating one made when it was done
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id),
  foreign key (deal_id, account_id) references deals (id, account_id) on delete set null (deal_id));
create index on tasks (account_id, due_on) where done_at is null;
create index on tasks (account_id, done_at desc);
create index on tasks (contact_id);
create index on tasks (deal_id);

create table calendars (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  name text not null, slug text not null, about text, place text, thanks text,
  color int not null default 1,
  kind text not null default 'any' check (kind in ('any', 'all', 'group')), -- one free person, everybody together, or many guests at once
  people uuid[] not null default '{}',
  seats int not null default 1 check (seats between 1 and 1000),
  minutes int not null default 30 check (minutes between 5 and 1440),
  step int not null default 30 check (step between 5 and 1440),
  before_min int not null default 0 check (before_min between 0 and 240), after_min int not null default 0 check (after_min between 0 and 240),
  notice_min int not null default 60 check (notice_min >= 0), ahead_days int not null default 60 check (ahead_days between 1 and 366),
  hours jsonb not null default '{}', -- {"1": [["09:00", "17:00"]]}, 1 is Monday
  closed date[] not null default '{}',
  is_on boolean not null default true, phone_needed boolean not null default false,
  mails boolean not null default true, remind int[] not null default '{24,1}', -- hours before
  lang text not null default 'en',
  created_at timestamptz not null default now(), deleted_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (id, account_id), unique (agency_id, slug));
create index on calendars (account_id);

-- Without a calendar it is time that somebody blocked.
create table appointments (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  calendar_id uuid, contact_id uuid,
  title text not null,
  starts_at timestamptz not null, ends_at timestamptz not null check (ends_at > starts_at),
  status text not null default 'Confirmed' check (status in ('Confirmed', 'Showed', 'No-show', 'Cancelled')),
  source text not null default 'By hand', note text, guest_note text,
  lang text not null default 'en', guest_zone text,
  created_by uuid references users on delete set null,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (calendar_id, account_id) references calendars (id, account_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade,
  unique (id, account_id));
create index on appointments (account_id, starts_at);
create index on appointments (calendar_id, starts_at);
create index on appointments (contact_id);

-- Who is busy when. The database itself refuses a second booking for the same person at the same time.
-- Guests of one group meeting share its session, so only they may overlap.
create table appointment_people (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  appointment_id uuid not null,
  user_id uuid not null references users on delete cascade,
  busy tstzrange not null, -- with the free time before and after
  session uuid not null,
  active boolean not null default true,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (appointment_id, account_id) references appointments (id, account_id) on delete cascade,
  constraint one_place_at_a_time exclude using gist (account_id with =, user_id with =, busy with &&, session with <>) where (active));
create index on appointment_people (appointment_id);
create index on appointment_people (user_id);

-- Emails about bookings that still have to go out. Not in backups: a restored copy must never write to customers by itself.
create table booking_mails (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  appointment_id uuid not null,
  kind text not null check (kind in ('booked', 'moved', 'cancelled', 'reminder', 'team booked', 'team moved', 'team cancelled')),
  to_user uuid references users on delete cascade,
  send_at timestamptz not null default now(),
  tries int not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (appointment_id, account_id) references appointments (id, account_id) on delete cascade);
create index on booking_mails (send_at);
create index on booking_mails (appointment_id);

-- A private address that Google Calendar, Outlook or a phone can read somebody's bookings from.
create table calendar_feeds (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  user_id uuid not null references users on delete cascade,
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (account_id, user_id));

do $$ declare t text; begin
  foreach t in array array['pipelines','stages','deals','tasks','calendars','appointments','appointment_people','booking_mails','calendar_feeds'] loop
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy tenant on %I using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account())$p$, t);
    execute format('grant select, insert, update, delete on %I to nexus_app', t);
  end loop;
end $$;
create policy find_by_address on calendars for select using (app_scope() = 'agency' and agency_id = app_agency()); -- a booking page is found by its address
create policy post on booking_mails using (app_scope() = 'system');
create policy find_by_token on calendar_feeds for select using (app_scope() = 'auth');
