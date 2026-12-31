-- What a CRM usually has and this one did not: waiting in line, results of calls, blocked callers, and more. Tables start with gp_.

/* What an account has set up for these parts. One key for each part. */
create table gp_settings (
  id uuid primary key default gen_random_uuid(), account_id uuid not null unique, agency_id uuid not null, data jsonb not null default '{}', updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('gp_settings');

/* Calls. Somebody of the team who listens in: { k, state, sid, user, name, how }. */
alter table line_calls add watch jsonb;
alter table line_log drop constraint line_log_kind_check, add constraint line_log_kind_check check (kind in ('start', 'pause', 'resume', 'hold', 'unhold', 'ask', 'answer', 'join', 'back', 'pass', 'gone', 'machine', 'left', 'drop', 'ear-listen', 'ear-whisper', 'ear-talk'));
/** Phone numbers whose calls and texts are refused. */
create table gp_blocked (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, phone text not null check (phone ~ '^\+\d{7,15}$'), note text, user_id uuid references users on delete set null, hits int not null default 0, last_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, phone));
/** Callers who wait in the line of a call menu. */
create table gp_waiting (
  message_id uuid primary key, agency_id uuid not null, account_id uuid not null, menu_id uuid not null, block text not null, since timestamptz not null default now(), moved_at timestamptz not null default now(), ended_at timestamptz,
  state text not null default 'waiting' check (state in ('waiting', 'ringing', 'taken', 'left', 'late', 'callback')), users uuid[] not null default '{}', rings int not null default 0, told int,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (message_id, account_id) references messages (id, account_id) on delete cascade, foreign key (menu_id, account_id) references call_menus (id, account_id) on delete cascade);
create index on gp_waiting (account_id, since desc); create index on gp_waiting (menu_id, block) where ended_at is null;
select tenant('gp_blocked'), tenant('gp_waiting', true);
create index messages_outcome on messages (account_id, at desc) where channel = 'Call' and extra ? 'outcome';

/* What customers own or have in use: machines, cars, implants, systems. */
create table gp_assets (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, name text not null, kind text, serial text, place text, note text, bought_on date, warranty_until date, next_on date, every_months int check (every_months between 1 and 120), serviced_on date, told_next date, told_warranty date, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (id, account_id));
create index on gp_assets (contact_id); create index on gp_assets (next_on) where next_on is not null;
/* Buying: who from, what was ordered, what arrived. lines: [{ product_id, name, qty, cost, got }]. */
create table gp_suppliers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, person text, email text, phone text, website text, number text, note text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create table gp_orders (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, supplier_id uuid, number int not null, status text not null default 'Draft' check (status in ('Draft', 'Ordered', 'Partly received', 'Received', 'Cancelled')), lines jsonb not null default '[]', currency text not null, total bigint not null default 0, expected_on date, note text, ordered_at timestamptz, received_at timestamptz, user_id uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (supplier_id, account_id) references gp_suppliers (id, account_id) on delete set null (supplier_id), unique (account_id, number), unique (id, account_id));
/* Contracts with an end, so that nobody forgets to renew or to end them. */
create table gp_contracts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, document_id uuid, user_id uuid references users on delete set null, name text not null, side text not null default 'Customer' check (side in ('Customer', 'Supplier')), value bigint not null default 0 check (value >= 0), currency text not null, every text not null default 'Year' check (every in ('Month', 'Year', 'Once')), starts_on date not null, ends_on date, notice_days int not null default 30 check (notice_days between 0 and 730), renews int check (renews between 1 and 120), status text not null default 'Active' check (status in ('Active', 'Ended', 'Cancelled')), link text, note text, told_for date, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (document_id, account_id) references documents (id, account_id) on delete set null (document_id), unique (id, account_id));
create index on gp_contracts (contact_id); create index on gp_contracts (ends_on) where status = 'Active';
select tenant('gp_assets', true), tenant('gp_suppliers'), tenant('gp_orders'), tenant('gp_contracts', true);

/* Finding a time together. slots: ISO times. A vote names the times that suit somebody. */
create table gp_polls (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid references users on delete set null, title text not null, about text, place text, minutes int not null default 30 check (minutes between 5 and 1440), slots jsonb not null default '[]', lang text not null default 'en', chosen timestamptz, appointment_id uuid, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (appointment_id, account_id) references appointments (id, account_id) on delete set null (appointment_id), unique (id, account_id));
create table gp_votes (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, poll_id uuid not null, name text not null, email text not null, picks jsonb not null default '[]', note text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (poll_id, account_id) references gp_polls (id, account_id) on delete cascade);
create unique index on gp_votes (poll_id, lower(email));
/* A link that books once. */
create table gp_once (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, calendar_id uuid not null, contact_id uuid, user_id uuid references users on delete set null, until date, used_at timestamptz, appointment_id uuid, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (calendar_id, account_id) references calendars (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (appointment_id, account_id) references appointments (id, account_id) on delete set null (appointment_id));
create index on gp_once (contact_id);
/* A page for one customer: files, links, texts, and the steps of both sides. items: [{ id, t, title, text, url }]. steps: [{ id, title, who, on, done }]. */
create table gp_rooms (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, user_id uuid references users on delete set null, name text not null, about text, items jsonb not null default '[]', steps jsonb not null default '[]', is_on boolean not null default true, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (id, account_id));
create index on gp_rooms (contact_id);
create table gp_looks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, room_id uuid not null, item text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (room_id, account_id) references gp_rooms (id, account_id) on delete cascade);
create index on gp_looks (room_id, at desc);
select tenant('gp_polls'), tenant('gp_votes'), tenant('gp_once'), tenant('gp_rooms'), tenant('gp_looks');

/* Paying an invoice in instalments. due_on of the invoice is always the day of the next one, so that reminders work as before. */
create table gp_parts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, invoice_id uuid not null, no int not null, amount bigint not null check (amount > 0), due_on date not null, told_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (invoice_id, account_id) references invoices (id, account_id) on delete cascade, unique (invoice_id, no));
select tenant('gp_parts', true);
create function gp_parts_go() returns trigger language plpgsql as $$ declare n bigint; d date; begin
  select sum(amount) into n from gp_parts where invoice_id = new.id; if n is null then return new; end if;
  if n <> new.total then delete from gp_parts where invoice_id = new.id; return new; end if;
  select due_on into d from (select due_on, no, sum(amount) over (order by no) as upto from gp_parts where invoice_id = new.id) x where upto > new.paid order by no limit 1;
  if d is not null and d is distinct from new.due_on then new.due_on := d; new.late := false; new.reminded := '{}'; end if; return new;
end $$;
create trigger gp_parts_go before update of paid, total on invoices for each row execute function gp_parts_go();

/* Who else of the team wants the news of a contact. */
create table gp_follow (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, user_id uuid not null references users on delete cascade, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (contact_id, user_id));
alter table tags add column color smallint check (color between 1 and 6);
/* Filters of the inbox that were kept. Without a user everybody sees them. */
create table gp_views (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid references users on delete cascade, name text not null, data jsonb not null default '{}', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('gp_follow', true), tenant('gp_views');

/* What an agency tells its clients, and words to sort the clients by. */
alter table accounts add column tags text[] not null default '{}';
create table gp_news (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, title text not null, body text, kind text not null default 'News' check (kind in ('News', 'Maintenance', 'Important')), url text, button text, tags text[] not null default '{}', admins boolean not null default false, from_at timestamptz not null default now(), until_at timestamptz, created_at timestamptz not null default now(), unique (id, agency_id));
create index on gp_news (agency_id, from_at desc);
create table gp_news_seen (news_id uuid not null, agency_id uuid not null references agencies on delete cascade, user_id uuid not null references users on delete cascade, at timestamptz not null default now(), primary key (news_id, user_id), foreign key (news_id, agency_id) references gp_news (id, agency_id) on delete cascade);
select agency_table('gp_news', true), agency_table('gp_news_seen');
create policy mine on gp_news_seen using (app_scope() = 'account' and agency_id = app_agency());

/* A field that is worked out from two others: numbers with + - * /, or the days between two dates. The value stands with the contact like any other, so lists, exports and automations can use it. */
alter table custom_fields add column calc jsonb check (calc is null or type = 'number');
create function gp_calc_part(c jsonb, k text) returns numeric language plpgsql immutable as $$ declare v text; begin
  if k ~ '^-?\d{1,12}(\.\d{1,6})?$' then return k::numeric; end if; v := c->>k; if v ~ '^-?\d{1,15}(\.\d{1,10})?$' then return v::numeric; end if; return null; end $$;
create function gp_calc_day(c jsonb, k text) returns date language plpgsql immutable as $$ begin return case when c->>k ~ '^\d{4}-\d\d-\d\d$' then (c->>k)::date end; exception when others then return null; end $$;
create function gp_calc() returns trigger language plpgsql as $$ declare f record; a numeric; b numeric; r numeric; begin
  for f in select key, calc from custom_fields where account_id = new.account_id and calc is not null and not sensitive loop
    if f.calc->>'op' = 'days' then r := gp_calc_day(new.custom, f.calc->>'b') - gp_calc_day(new.custom, f.calc->>'a');
    else a := gp_calc_part(new.custom, f.calc->>'a'); b := gp_calc_part(new.custom, f.calc->>'b');
      r := case f.calc->>'op' when '+' then a + b when '-' then a - b when '*' then a * b when '/' then a / nullif(b, 0) end; end if;
    new.custom := case when r is null then new.custom - f.key else new.custom || jsonb_build_object(f.key, trim_scale(round(r, 2))) end;
  end loop; return new; end $$;
create trigger gp_calc_new before insert on contacts for each row when (new.custom <> '{}') execute function gp_calc();
create trigger gp_calc before update of custom on contacts for each row when (new.custom <> '{}') execute function gp_calc();

/* The front desk: who is here, and who waits for a time that becomes free. */
alter table appointments add column arrived_at timestamptz;
create table gp_wait (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, calendar_id uuid not null, contact_id uuid not null, from_on date not null, to_on date not null check (to_on >= from_on), part text not null default 'Any' check (part in ('Any', 'Morning', 'Afternoon')), way text not null default 'Email' check (way in ('Email', 'SMS')), note text, status text not null default 'Waiting' check (status in ('Waiting', 'Booked')), offers timestamptz[] not null default '{}', told_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (calendar_id, account_id) references calendars (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create unique index on gp_wait (calendar_id, contact_id) where status = 'Waiting';
create table gp_free (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, calendar_id uuid not null, starts_at timestamptz not null, next_at timestamptz not null default now(), unique (calendar_id, starts_at),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (calendar_id, account_id) references calendars (id, account_id) on delete cascade);
select tenant('gp_wait', true), tenant('gp_free', true);
create function gp_freed() returns trigger language plpgsql as $$ begin
  if tg_op = 'INSERT' then update gp_wait set status = 'Booked' where calendar_id = new.calendar_id and contact_id = new.contact_id and status = 'Waiting'; return null; end if;
  if old.status = 'Confirmed' and old.starts_at > now() and (new.status = 'Cancelled' or new.starts_at <> old.starts_at) and exists (select 1 from gp_wait w where w.calendar_id = old.calendar_id and w.status = 'Waiting') then
    insert into gp_free (agency_id, account_id, calendar_id, starts_at) values (old.agency_id, old.account_id, old.calendar_id, old.starts_at) on conflict (calendar_id, starts_at) do update set next_at = now(); end if; return null; end $$;
create trigger gp_freed_new after insert on appointments for each row when (new.calendar_id is not null and new.contact_id is not null) execute function gp_freed();
create trigger gp_freed after update of status, starts_at on appointments for each row when (old.calendar_id is not null) execute function gp_freed();

/* Small steps inside a task, the day it starts, and the task that has to be finished before. */
alter table tasks add column steps jsonb not null default '[]', add column start_on date, add column after_id uuid;
alter table tasks add constraint tasks_after foreign key (after_id, account_id) references tasks (id, account_id) on delete set null (after_id); create index on tasks (after_id) where after_id is not null;
create function gp_steps_on() returns trigger language plpgsql as $$ begin -- the next one of a task that repeats begins with open steps
  update tasks set steps = (select coalesce(jsonb_agg(s || '{"done":false}'), '[]') from jsonb_array_elements(new.steps) s) where id = new.next_id and steps = '[]'; return null; end $$;
create trigger gp_steps_on after update of next_id on tasks for each row when (new.next_id is not null and new.steps <> '[]') execute function gp_steps_on();
create table gp_begin ( -- tasks that can begin now, until the person has heard it
  task_id uuid primary key, agency_id uuid not null, account_id uuid not null,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (task_id, account_id) references tasks (id, account_id) on delete cascade);
select tenant('gp_begin', true);
create function gp_begin_on() returns trigger language plpgsql as $$ begin
  if new.done_at is null then delete from gp_begin b using tasks t where t.id = b.task_id and t.after_id = new.id;
  else insert into gp_begin (task_id, agency_id, account_id) select id, agency_id, account_id from tasks where after_id = new.id and done_at is null on conflict do nothing; end if; return null; end $$;
create trigger gp_begin_on after update of done_at on tasks for each row when ((old.done_at is null) <> (new.done_at is null)) execute function gp_begin_on();
