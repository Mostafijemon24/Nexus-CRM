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
