-- Step 3: one inbox for email, text messages and calls, with the account's own providers.

-- What a person does not want to receive.
alter table contacts add column no_sms boolean not null default false, add column no_email boolean not null default false, add column no_calls boolean not null default false;

-- The account's own login at a provider. Secrets are encrypted; state is where reading the mailbox has got to.
create table channels (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  kind text not null check (kind in ('twilio', 'email')),
  config jsonb not null default '{}',
  secret_enc text not null,
  hook text not null unique,
  state jsonb not null default '{}',
  error text, checked_at timestamptz,
  next_check timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (account_id, kind));

create table numbers (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  channel_id uuid not null references channels on delete cascade,
  sid text not null,
  phone text not null,
  label text not null,
  sms boolean not null, voice boolean not null, mms boolean not null default false,
  is_main boolean not null default false,
  ring uuid[] not null default '{}', -- empty: everybody on the team
  ring_seconds int not null default 25 check (ring_seconds between 5 and 60),
  forward text,
  record boolean not null default false,
  notice text, greeting text, missed_text text,
  lang text not null default 'en-US',
  before jsonb not null default '{}', -- where the number pointed before, so it can be given back
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  unique (account_id, sid));

-- One conversation for each contact. It holds what the list shows, so the list stays fast.
create table conversations (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  contact_id uuid not null unique,
  channel text not null, last_text text not null default '', last_out boolean not null default false,
  last_at timestamptz not null default now(),
  unread int not null default 0,
  starred boolean not null default false,
  closed boolean not null default false,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on conversations (account_id, closed, last_at desc, id);
create index on conversations (account_id) where unread > 0;

create table messages (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  contact_id uuid not null,
  channel text not null check (channel in ('SMS', 'Email', 'Call')),
  is_out boolean not null,
  status text not null check (status in ('Scheduled', 'Waiting', 'Sending', 'Sent', 'Delivered', 'Failed', 'Cancelled', 'Received', 'Ringing', 'In progress', 'Answered', 'Missed', 'Voicemail', 'No answer', 'Busy')),
  subject text, body text not null default '',
  ours text, theirs text,
  user_id uuid references users on delete set null,
  auto text, -- what sent it, when it was not a person
  provider_id text, leg_id text, reply_to text,
  error text, error_code text, tries int not null default 0, segments int,
  send_at timestamptz not null default now(),
  seconds int, record boolean not null default false, recordings jsonb not null default '[]', note text,
  at timestamptz not null default now(),
  search text generated always as (lower(coalesce(subject, '') || ' ' || left(body, 4000))) stored,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade,
  unique (id, account_id));
create unique index messages_provider on messages (account_id, provider_id) where provider_id is not null;
create index messages_thread on messages (contact_id, at desc, id);
create index messages_calls on messages (account_id, at desc, id) where channel = 'Call';
create index messages_due on messages (send_at) where status in ('Scheduled', 'Waiting', 'Sending');
create index messages_search on messages using gin (search gin_trgm_ops);

create table files (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  message_id uuid not null,
  name text not null, type text not null, size int not null,
  data bytea not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (message_id, account_id) references messages (id, account_id) on delete cascade);
create index on files (message_id);

create table snippets (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null,
  name text not null, body text not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on snippets (account_id, lower(name));

do $$ declare t text; begin
  foreach t in array array['channels','numbers','conversations','messages','files','snippets'] loop
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy tenant on %I using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account())$p$, t);
    execute format('grant select, insert, update, delete on %I to nexus_app', t);
  end loop;
end $$;
-- Row rules keep PostgreSQL from using the index for words, so this looks inside the open account itself.
create function people_who_wrote(words text) returns setof uuid language sql stable security definer set search_path = public as
  $$ select distinct contact_id from messages where app_scope() = 'account' and agency_id = app_agency() and account_id = app_account() and search like words $$;
revoke all on function people_who_wrote(text) from public; grant execute on function people_who_wrote(text) to nexus_app;
create policy find_by_hook on channels for select using (app_scope() = 'auth');
create policy work on channels using (app_scope() = 'system');
create policy work on messages using (app_scope() = 'system');
