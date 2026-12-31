-- Normal phone calls: pause of the recording, hold, asking a colleague, answering machines, number pools, numbers of sources, and bringing a number.

create table line_settings (
  id uuid primary key default gen_random_uuid(), account_id uuid not null unique, agency_id uuid not null, data jsonb not null default '{}', hold_sound uuid, updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
alter table media_files add unique (id, account_id);
alter table line_settings add foreign key (hold_sound, account_id) references media_files (id, account_id) on delete set null (hold_sound);
select tenant('line_settings');

/* A call that is running: which leg is the customer and which one is the person in charge. room: the call was moved to a conference. It means nothing any more when the call is over. */
create table line_calls (
  message_id uuid primary key, agency_id uuid not null, account_id uuid not null,
  cust text, person text, parent text not null default 'cust' check (parent in ('cust', 'person')), room text, conf text, moving boolean not null default false, passing boolean not null default false, part_at timestamptz,
  rec text not null default 'off' check (rec in ('off', 'on', 'paused')), own boolean not null default false, sids jsonb not null default '[]', rec_at timestamptz,
  held_at timestamptz, help jsonb, busy_until timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (message_id, account_id) references messages (id, account_id) on delete cascade);
create index on line_calls (created_at);
select tenant('line_calls', true);

/* What happened in a call: when the recording was paused, by whom, who was asked. */
create table line_log (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, message_id uuid not null, kind text not null check (kind in ('start', 'pause', 'resume', 'hold', 'unhold', 'ask', 'answer', 'join', 'back', 'pass', 'gone', 'machine', 'left')),
  user_id uuid references users on delete set null, who text, at timestamptz not null default clock_timestamp(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (message_id, account_id) references messages (id, account_id) on delete cascade);
create index on line_log (message_id, at);
select tenant('line_log');

/* Answering machines. go: only write it down. hang: hang up. drop: leave the message after the beep. */
alter table call_lists add column machine text not null default 'off' check (machine in ('off', 'go', 'hang', 'drop')), add column voicemail_sound uuid, add foreign key (voicemail_sound, account_id) references media_files (id, account_id) on delete set null (voicemail_sound);
alter table dial_calls add column machine text check (machine in ('Person', 'Machine', 'Fax', 'Unknown'));

/* Groups of numbers. Each use has at most one pool, which the program checks. */
create table line_pools (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, phones text[] not null default '{}', uses text[] not null default '{}',
  same boolean not null default true, near boolean not null default true, turns boolean not null default true, day_sms int check (day_sms > 0), day_calls int check (day_calls > 0), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on line_pools (account_id);
select tenant('line_pools');
/* How often a number was used on a day, for the limits and for taking turns. */
create table line_use (
  agency_id uuid not null, account_id uuid not null, phone text not null, day date not null, sms int not null default 0, calls int not null default 0, last_at timestamptz not null default clock_timestamp(), primary key (account_id, phone, day),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on line_use (day);
select tenant('line_use', true);
create function line_count() returns trigger language plpgsql as $$ begin
  insert into line_use as u (agency_id, account_id, phone, day, sms, calls) select new.agency_id, new.account_id, new.ours, (coalesce(new.send_at, now()) at time zone a.timezone)::date, (new.channel = 'SMS')::int, (new.channel = 'Call')::int from accounts a where a.id = new.account_id
    on conflict (account_id, phone, day) do update set sms = u.sms + excluded.sms, calls = u.calls + excluded.calls, last_at = clock_timestamp(); return null;
end $$;
create trigger line_count after insert on messages for each row when (new.is_out and new.channel in ('SMS', 'Call') and new.ours is not null and new.extra->>'via' is null) execute function line_count();

/* A number that stands in one place only: an ad, a website, a flyer. */
create table line_sources (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, phone text not null, name text not null, kind text not null check (kind in ('Ad', 'Website', 'Flyer', 'Other')), forward text,
  is_on boolean not null default true, swap boolean not null default false, site_phone text, visitors text not null default 'all', word text not null default '', shown text not null default '', created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, phone));
select tenant('line_sources');
create index messages_ours on messages (account_id, ours, at desc) where channel in ('Call', 'SMS') and not is_out;
alter table rp_touches drop constraint rp_touches_kind_check, add constraint rp_touches_kind_check check (kind in ('form', 'booking', 'chat', 'ad', 'call', 'text'));

/* A number on its way to Twilio. The PIN and the bill are passed on and never kept. */
create table line_ports (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, phone text not null, way text not null check (way in ('twilio', 'hand')), status text not null default 'Draft', kind text, country text, pin_needed boolean not null default false, note text,
  data jsonb not null default '{}', steps jsonb not null default '[]', sid text, sign_url text, port_date date, error text, checked_at timestamptz, told text, user_id uuid references users on delete set null, sent_at timestamptz, done_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on line_ports (account_id, created_at desc); create unique index on line_ports (account_id, phone) where status not in ('Completed', 'Canceled', 'Expired');
create unique index on line_ports (sid) where sid is not null; create index on line_ports (checked_at) where sid is not null and done_at is null;
select tenant('line_ports', true);
-- The phone of the person of the team who waits in the room of three lines.
alter table dial_rounds add column leg text;
