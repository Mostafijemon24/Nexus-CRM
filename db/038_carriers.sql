-- Other phone companies next to Twilio: Telnyx, Plivo and Vonage. The connection with kind 'twilio' is the one the account uses now, whatever its company.
-- The others wait as 'phone-<company>', and their numbers go on working.
alter table channels add column company text not null default 'twilio' check (company in ('twilio', 'telnyx', 'plivo', 'vonage'));
do $$ declare d text; begin
  select pg_get_constraintdef(oid) into d from pg_constraint where conrelid = 'channels'::regclass and conname = 'channels_kind_check';
  execute 'alter table channels drop constraint channels_kind_check'; execute format('alter table channels add constraint channels_kind_check check ((%s) or kind = ''phone-'' || company)', regexp_replace(d, '^CHECK\s*', ''));
end $$;
create unique index channels_one_company on channels (account_id, company) where kind = 'twilio' or kind like 'phone-%';

-- Which company a text or call went over. Empty: Twilio. It stays when the number is removed.
alter table messages add column company text;
create function ca_mark() returns trigger language plpgsql as $$ begin
  if new.company is null and new.ours is not null then select nullif(c.company, 'twilio') into new.company from numbers n join channels c on c.id = n.channel_id where n.account_id = new.account_id and n.phone = new.ours limit 1; end if; return new; end $$;
create trigger ca_mark before insert on messages for each row when (new.channel in ('SMS', 'Call')) execute function ca_mark();

-- The name of each person of the team at the company, so that calls find the browser.
create table ca_people (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, channel_id uuid not null references channels on delete cascade,
  user_id uuid not null references users on delete cascade, name text not null, ref text not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (channel_id, user_id), unique (channel_id, name));
-- What a browser is about to call, and what is about to ring in a browser. Both are only good for some minutes.
create table ca_calls (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, channel_id uuid not null references channels on delete cascade, user_id uuid not null references users on delete cascade,
  is_out boolean not null, phone text not null, data jsonb not null default '{}', used boolean not null default false, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on ca_calls (channel_id, user_id, at desc);
-- What has to be remembered about a running call: rooms, second names of a call, the next steps.
create table ca_notes (
  agency_id uuid not null, account_id uuid not null, channel_id uuid not null references channels on delete cascade, k text not null, v jsonb not null, at timestamptz not null default now(),
  primary key (channel_id, k), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on ca_notes (at);
select tenant('ca_people', true), tenant('ca_calls', true), tenant('ca_notes', true);
