/* A booking that is new or changed goes into the calendars of its people at the next round, not only when that calendar is asked for news anyway. */
create function bt_calendar_due() returns trigger language plpgsql as $$
declare a uuid; ac uuid; begin
  if tg_table_name = 'appointments' then a := new.id; ac := new.account_id; elsif tg_op = 'DELETE' then a := old.appointment_id; ac := old.account_id; else a := new.appointment_id; ac := new.account_id; end if;
  if tg_table_name = 'appointments' then update connections c set state = c.state - 'sync_at' where c.account_id = ac and c.kind like '%-calendar' and c.state ? 'sync_at' and c.error is null and c.user_id in (select p.user_id from appointment_people p where p.appointment_id = a);
  elsif tg_op = 'DELETE' then update connections c set state = c.state - 'sync_at' where c.account_id = ac and c.kind like '%-calendar' and c.state ? 'sync_at' and c.error is null and c.user_id = old.user_id;
  else update connections c set state = c.state - 'sync_at' where c.account_id = ac and c.kind like '%-calendar' and c.state ? 'sync_at' and c.error is null and c.user_id = new.user_id; end if;
  return null; end $$;
create trigger bt_calendar_due after update of starts_at, ends_at, status, title, note, guest_note, calendar_id on appointments for each row when (old.* is distinct from new.*) execute function bt_calendar_due();
create trigger bt_calendar_due after insert or delete or update of active, user_id on appointment_people for each row execute function bt_calendar_due();

/* ---- The login of customers with Google and by phone ---- */
/** The way back from Google to the address of the client: used once, in the same browser, within two minutes. */
create table portal_google (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, key_hash bytea not null unique, browser_hash bytea not null, host text not null, email text not null, name text not null default '', sub text not null, sure boolean not null, want jsonb not null default '{}', expires_at timestamptz not null default now() + interval '2 minutes',
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on portal_google (account_id); create index on portal_google (expires_at);
select tenant('portal_google', true);
alter table members add column google_sub text, add column google_email text, add column phone_ok text; -- phone_ok: the digits of a number that this person has shown to be theirs
alter table member_codes add column google_sub text, add column phone text;

/* ---- Old chats from the WhatsApp Business app ---- */
/** How far the import of one number is. Meta allows each half of it once, within 24 hours after the number was connected. */
create table wa_old (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, number text not null, state text not null default 'Asked' check (state in ('Asked', 'Running', 'Done', 'Declined', 'Failed')), progress int not null default 0, people int not null default 0, messages int not null default 0, error text, requests jsonb not null default '{}', asked_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (account_id, number), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('wa_old');
/** The names from the address book of the app. A person is only made here when there is a chat. */
create table wa_book (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, number text not null, who text not null, name text not null, updated_at timestamptz not null default now(),
  unique (account_id, number, who), foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('wa_book');

/* ---- WhatsApp counts among what makes sending risky ---- */
drop function sending_signals(uuid, int, text[]);
create function sending_signals(ag uuid, days int, words text[]) returns table (agency_id uuid, account_id uuid, sms bigint, sms_failed bigint, stops bigint, mails bigint, bounced bigint, worded bigint, ai numeric, wa bigint, wa_failed bigint, wa_stops bigint) language sql stable security definer set search_path = public as $$
  select x.agency_id, x.id, m.sms, m.sms_failed, m.stops, m.mails, m.bounced, m.worded, coalesce((select sum(cost) from ai_usage u where u.account_id = x.id and u.at >= date_trunc('day', now())), 0), m.wa, m.wa_failed, m.wa_stops
  from accounts x cross join lateral (select count(*) filter (where channel = 'SMS' and is_out and status in ('Sent', 'Delivered', 'Failed')) as sms, count(*) filter (where channel = 'SMS' and is_out and status = 'Failed') as sms_failed,
      count(*) filter (where channel = 'SMS' and not is_out and upper(regexp_replace(trim(body), '[.!]+$', '')) in ('STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT')) as stops,
      count(*) filter (where channel = 'Email' and is_out and status in ('Sent', 'Delivered', 'Failed')) as mails, count(*) filter (where channel = 'Email' and is_out and status = 'Failed' and error like 'The mail came back%') as bounced,
      count(*) filter (where is_out and exists (select 1 from unnest(words) w where strpos(t.search, w) > 0)) as worded,
      count(*) filter (where channel = 'WhatsApp' and auto is distinct from 'WhatsApp Business app' and is_out and status in ('Sent', 'Delivered', 'Failed')) as wa, count(*) filter (where channel = 'WhatsApp' and auto is distinct from 'WhatsApp Business app' and is_out and status = 'Failed') as wa_failed,
      count(*) filter (where channel = 'WhatsApp' and not is_out and extra->>'old' is null and upper(regexp_replace(trim(body), '[.!]+$', '')) in ('STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT')) as wa_stops
    from messages t where t.agency_id = x.agency_id and t.account_id = x.id and t.at >= now() - days * interval '1 day') m
  where (ag is null and app_scope() = 'system') or (x.agency_id = ag and my_agency(ag)) $$;
revoke all on function sending_signals(uuid, int, text[]) from public; grant execute on function sending_signals(uuid, int, text[]) to nexus_app;
