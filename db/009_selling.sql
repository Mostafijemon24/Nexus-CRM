-- Selling: sequences, goals, lead routing, approvals, playbooks, commissions. Calendar: services, rentals, rooms, and the calendars at Google and Microsoft.

/* ---- Approvals ---- */
create table approval_rules (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null unique,
  discount int check (discount between 0 and 10000), -- in hundredths of a percent. Empty: no limit
  refund bigint check (refund >= 0), campaign int check (campaign >= 0), deal numeric(14, 2) check (deal >= 0),
  people uuid[] not null default '{}', -- who decides. Empty: every admin of the account
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create table approvals (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  kind text not null check (kind in ('Discount', 'Refund', 'Campaign', 'Deal')), ref uuid not null, -- the invoice, payment, campaign or deal
  size numeric(16, 2) not null, about text not null default '', amount bigint, currency text, contact_id uuid,
  opts jsonb not null default '{}', -- how it goes on after a yes
  status text not null default 'Waiting' check (status in ('Waiting', 'Approved', 'Declined', 'Taken back')), used_at timestamptz,
  user_id uuid references users on delete set null, decided_by uuid references users on delete set null, note text, error text,
  created_at timestamptz not null default now(), decided_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id));
create unique index approvals_once on approvals (account_id, kind, ref) where status = 'Waiting';
create index on approvals (account_id, status, created_at desc); create index on approvals (ref);

/* ---- Lead routing ---- */
create table route_settings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null unique,
  is_on boolean not null default false, pass_min int check (pass_min between 1 and 10080), skip_away boolean not null default true, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create table route_rules (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  field text not null, is_not boolean not null default false, answer text not null, people uuid[] not null default '{}', position double precision not null default 0, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on route_rules (account_id, position);
create table route_people (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid references users on delete cascade, -- empty after a restore, when that person is not in the team any more
  is_on boolean not null default true, weight int not null default 1 check (weight between 1 and 10), day_max int check (day_max between 1 and 1000), hours jsonb not null default '{}', away_until timestamptz,
  credit int not null default 0, -- whose turn it is: everybody free gets their share added, and whoever is chosen pays all of it
  last_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, user_id));
create table route_log (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, user_id uuid references users on delete set null,
  rule int, why text not null, field text, answer text, -- the rule as it was then
  tries int not null default 1, status text not null default 'Given' check (status in ('Given', 'Waiting', 'Answered', 'Passed on', 'Changed', 'Nobody')), due_at timestamptz, answered_at timestamptz, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id));
create index on route_log (account_id, at desc); create index on route_log (contact_id, at desc); create index on route_log (user_id, at);
create index on route_log (due_at) where status = 'Given'; create index on route_log (at) where status = 'Waiting';

/* ---- Sequences ---- */
create table sequences (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, steps jsonb not null default '[]', sender text not null default 'owner' check (sender in ('owner', 'people')), people uuid[] not null default '{}',
  on_reply boolean not null default true, on_booking boolean not null default true, workdays boolean not null default true, status text not null default 'Draft' check (status in ('Draft', 'Active', 'Paused')),
  created_by uuid references users on delete set null, created_at timestamptz not null default now(), deleted_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create table sequence_people (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, sequence_id uuid not null, contact_id uuid not null,
  user_id uuid references users on delete set null, -- who writes
  step int not null default 0, status text not null default 'Active' check (status in ('Active', 'Done', 'Replied', 'Booked', 'Unsubscribed', 'Stopped')), why text,
  next_at timestamptz not null default now(), replied_at timestamptz, booked_at timestamptz, ended_at timestamptz, created_by uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (sequence_id, account_id) references sequences (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (id, account_id));
create unique index sequence_once on sequence_people (sequence_id, contact_id) where status = 'Active';
create index on sequence_people (next_at) where status = 'Active'; create index on sequence_people (sequence_id, created_at desc); create index on sequence_people (contact_id);
create table sequence_log (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, sequence_id uuid not null, person_id uuid not null, step text not null,
  status text not null check (status in ('Done', 'Skipped')), note text, message_id uuid, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (sequence_id, account_id) references sequences (id, account_id) on delete cascade, foreign key (person_id, account_id) references sequence_people (id, account_id) on delete cascade,
  foreign key (message_id, account_id) references messages (id, account_id) on delete set null (message_id));
create index on sequence_log (sequence_id, step); create index on sequence_log (person_id, at); create index on sequence_log (message_id);

/* ---- Goals ---- */
create table goals (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, metric text not null, target numeric(16, 2) not null check (target > 0), period text not null default 'month' check (period in ('week', 'month', 'quarter', 'year')),
  people uuid[] not null default '{}', -- whose work counts. Empty: the whole team
  told_on date, -- the start of the period in which the team heard that it was reached
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on goals (account_id, created_at);

/* ---- Playbooks ---- */
create table playbooks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, about text, pipeline_id uuid, stage_id uuid, lines jsonb not null default '[]', position double precision not null default 0, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (pipeline_id, account_id) references pipelines (id, account_id) on delete set null (pipeline_id),
  foreign key (stage_id) references stages (id) on delete set null, unique (id, account_id));
create index on playbooks (account_id, position); create index on playbooks (stage_id); create index on playbooks (pipeline_id);
create table playbook_ticks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, playbook_id uuid not null, deal_id uuid, -- without a deal: the ticks of one person during a call
  line text not null, user_id uuid references users on delete cascade, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (playbook_id, account_id) references playbooks (id, account_id) on delete cascade, foreign key (deal_id, account_id) references deals (id, account_id) on delete cascade);
create unique index on playbook_ticks (deal_id, playbook_id, line) where deal_id is not null; create unique index on playbook_ticks (playbook_id, user_id, line) where deal_id is null;

/* ---- Commissions ---- */
create table commission_rules (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  user_id uuid references users on delete cascade, one boolean not null default false, -- one: only for this person. Without the person the rule counts for nobody
  basis text not null default 'Deals' check (basis in ('Deals', 'Payments')), pipeline_id uuid, product_id uuid,
  rate numeric(5, 2) not null check (rate > 0 and rate <= 100), starts_on date, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (pipeline_id, account_id) references pipelines (id, account_id) on delete cascade, foreign key (product_id, account_id) references products (id, account_id) on delete cascade);
create index on commission_rules (account_id); create index on commission_rules (pipeline_id); create index on commission_rules (product_id);
create table commission_statements (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid references users on delete set null, name text not null, -- the name stays when somebody leaves
  month date not null check (extract(day from month) = 1), currency text not null, income bigint not null, earned bigint not null, deals int not null default 0, status text not null default 'Approved' check (status in ('Approved', 'Paid')),
  approved_by uuid references users on delete set null, approved_at timestamptz not null default now(), paid_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, user_id, month, currency));
create table commission_lines (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, statement_id uuid, user_id uuid references users on delete set null, month date not null, currency text not null,
  kind text not null check (kind in ('Deal', 'Payment', 'Refund', 'Correction', 'Extra')), deal_id uuid, payment_id uuid, text text not null, base bigint not null default 0, rate numeric(5, 2), earned bigint not null, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (statement_id, account_id) references commission_statements (id, account_id) on delete cascade,
  foreign key (deal_id, account_id) references deals (id, account_id) on delete set null (deal_id), foreign key (payment_id, account_id) references payments (id, account_id) on delete set null (payment_id));
create index on commission_lines (statement_id); create index on commission_lines (deal_id); create index on commission_lines (payment_id); create index on commission_lines (account_id, month) where statement_id is null;

/* ---- Rooms ---- */
create table rooms (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, seats int not null default 4 check (seats between 1 and 10000), gear text[] not null default '{}', place text, link text, color int not null default 1 check (color between 1 and 6), is_on boolean not null default true, created_at timestamptz not null default now(), deleted_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on rooms (account_id);
create table room_bookings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, room_id uuid not null, title text not null, starts_at timestamptz not null, ends_at timestamptz not null check (ends_at > starts_at),
  user_id uuid references users on delete set null, appointment_id uuid, -- a service that needs this room
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (room_id, account_id) references rooms (id, account_id) on delete cascade, foreign key (appointment_id, account_id) references appointments (id, account_id) on delete cascade,
  constraint one_meeting_at_a_time exclude using gist (room_id with =, tstzrange(starts_at, ends_at) with &&));
create index on room_bookings (account_id, starts_at); create unique index on room_bookings (appointment_id);

/* ---- Services ---- */
create table services (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, category text, about text, minutes int not null check (minutes between 5 and 1440), price bigint not null default 0 check (price >= 0), currency text not null,
  people uuid[] not null default '{}', room_id uuid, addons jsonb not null default '[]', -- [{id, name, minutes, price}]
  package boolean not null default false, items jsonb not null default '[]', -- a package: the numbers of the services in it
  pay_first boolean not null default false, is_on boolean not null default true, created_at timestamptz not null default now(), deleted_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (room_id, account_id) references rooms (id, account_id) on delete set null (room_id), unique (id, account_id));
create index on services (account_id, category); create index on services (room_id);
/* The calendar that holds the services: its hours, reminders and texts. Its public page is /meet/<slug>. */
alter table calendars add column services boolean not null default false;
create unique index calendars_services on calendars (account_id) where services and deleted_at is null;
create table service_bookings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, appointment_id uuid not null, contact_id uuid,
  items jsonb not null, people uuid[] not null default '{}', room_id uuid, total bigint not null default 0, currency text not null, order_id uuid, hold_until timestamptz, -- not paid by then: the time is free again
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (appointment_id, account_id) references appointments (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id),
  foreign key (room_id, account_id) references rooms (id, account_id) on delete set null (room_id), foreign key (order_id, account_id) references orders (id, account_id) on delete set null (order_id));
create unique index on service_bookings (appointment_id); create index on service_bookings (order_id); create index on service_bookings (hold_until) where hold_until is not null; create index on service_bookings (account_id, created_at desc); create index on service_bookings (contact_id); create index on service_bookings (room_id);

/* ---- Rentals ---- */
create table rentals (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, slug text not null, category text, about text, units int not null default 1 check (units between 1 and 10000), rate bigint not null check (rate >= 0), per text not null default 'day' check (per in ('day', 'hour')), deposit bigint not null default 0 check (deposit >= 0), currency text not null,
  least int not null default 1 check (least between 1 and 365), most int not null default 30 check (most between 1 and 365), pay_first boolean not null default false, is_on boolean not null default true, created_at timestamptz not null default now(), deleted_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (agency_id, slug));
create index on rentals (account_id);
create table rental_bookings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, rental_id uuid not null, contact_id uuid, qty int not null default 1 check (qty > 0), starts_at timestamptz not null, ends_at timestamptz not null check (ends_at > starts_at),
  price bigint not null, deposit bigint not null default 0, currency text not null, status text not null default 'Booked' check (status in ('Waiting for payment', 'Booked', 'Out', 'Returned', 'Cancelled')), deposit_state text not null default 'Open' check (deposit_state in ('Open', 'Held', 'Given back', 'Kept')),
  order_id uuid, hold_until timestamptz, note text, source text not null default 'By hand', code text not null default replace(gen_random_uuid()::text, '-', '') unique, created_by uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (rental_id, account_id) references rentals (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (order_id, account_id) references orders (id, account_id) on delete set null (order_id));
create index on rental_bookings (rental_id, starts_at); create index on rental_bookings (account_id, starts_at desc); create index on rental_bookings (order_id); create index on rental_bookings (contact_id); create index on rental_bookings (hold_until) where hold_until is not null;
/** The most units that are gone at any moment of this time. */
create function rental_gone(r uuid, a timestamptz, b timestamptz, but uuid default null) returns int language sql stable as $$
  with l as (select starts_at, ends_at, qty from rental_bookings where rental_id = r and id is distinct from but and status not in ('Returned', 'Cancelled') and starts_at < b and case when status = 'Out' then greatest(ends_at, now()) else ends_at end > a)
  select coalesce(max(n), 0)::int from (select (select sum(y.qty) from l y where y.starts_at <= greatest(x.starts_at, a) and y.ends_at > greatest(x.starts_at, a)) as n from l x) z $$;

/* ---- Calendars at Google and Microsoft ---- */
create table outside_events ( -- busy times of one person that come from outside
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, connection_id uuid not null references connections on delete cascade, user_id uuid not null references users on delete cascade,
  ext_id text not null, title text, busy tstzrange, all_day boolean not null default false, seen_at timestamptz not null default now(), -- without a time: the head of a series, or marked as free
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (connection_id, ext_id));
create index on outside_events using gist (user_id, busy); create index on outside_events (account_id);
create table outside_links ( -- our bookings that stand in the calendar outside
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, connection_id uuid not null references connections on delete cascade, appointment_id uuid not null, -- no link to the table: a deleted booking must still be taken away outside
  ext_id text, sent text, starts_at timestamptz, ends_at timestamptz, tries int not null default 0, next_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (connection_id, appointment_id));
create index on outside_links (connection_id, ext_id); create index on outside_links (account_id);

select tenant(t, true) from unnest(array['approvals', 'route_settings', 'route_rules', 'route_people', 'route_log', 'sequences', 'sequence_people', 'sequence_log', 'goals', 'commission_rules', 'commission_statements', 'commission_lines', 'service_bookings', 'rental_bookings', 'outside_events', 'outside_links', 'room_bookings']) t;
select tenant('approval_rules'), tenant('playbooks'), tenant('playbook_ticks'), tenant('rooms'), tenant('services'), tenant('rentals', true, true);

/* ---- Who gets a new contact ---- */
/** Whether what a contact is fits a rule. field: source, tag, area (how the phone number starts), email (how the address ends), company, or custom:<key>. */
create function route_fits(c contacts, f text, a text) returns boolean language sql immutable as $$
  select coalesce(case when f = 'source' then lower(c.source) = lower(a) when f = 'tag' then exists (select 1 from unnest(c.tags) t where lower(t) = lower(a)) when f = 'area' then regexp_replace(c.phone, '\D', '', 'g') like nullif(regexp_replace(a, '\D', '', 'g'), '') || '%'
    when f = 'email' then lower(c.email) like '%' || replace(replace(lower(a), '%', ''), '_', '\_') when f = 'company' then lower(c.company) = lower(a)
    when f like 'custom:%' then case jsonb_typeof(c.custom -> substr(f, 8)) when 'array' then exists (select 1 from jsonb_array_elements_text(c.custom -> substr(f, 8)) t where lower(t) = lower(a)) else lower(c.custom ->> substr(f, 8)) = lower(a) end end, false) $$;
/** Chooses the person. Nothing is written unless take is on. The caller holds the lock on the settings. */
create function route_pick(ac uuid, c contacts, but uuid[], take boolean, out who uuid, out rule int, out why text, out f text, out a text) language plpgsql security definer set search_path = public as $$
declare s route_settings; r record; pool uuid[]; tz text; n int := 0; hit boolean := false; missed boolean := false; ids uuid[]; ws int[]; cs int[];
begin
  select * into s from route_settings where account_id = ac; select timezone into tz from accounts where id = ac;
  for r in select * from route_rules where account_id = ac order by position, created_at loop
    n := n + 1; if route_fits(c, r.field, r.answer) is distinct from r.is_not then rule := n; f := r.field; a := r.answer; pool := nullif(r.people, '{}'); hit := true; exit; end if;
  end loop;
  -- First the people of the rule. When none of them is free, everybody.
  for i in 1..case when pool is null then 1 else 2 end loop
    if i = 2 then pool := null; end if;
    select array_agg(z.user_id order by z.score desc, z.last_at nulls first, z.user_id), array_agg(z.weight order by z.score desc, z.last_at nulls first, z.user_id), array_agg(z.score order by z.score desc, z.last_at nulls first, z.user_id) into ids, ws, cs from (
      select m.user_id, coalesce(p.weight, 1) as weight, coalesce(p.credit, 0) + coalesce(p.weight, 1) as score, p.last_at from (select distinct user_id from memberships where account_id = ac) m left join route_people p on p.account_id = ac and p.user_id = m.user_id
      where (pool is null and coalesce(p.is_on, true) or m.user_id = any(pool)) and m.user_id <> all(but) and (p.away_until is null or p.away_until <= now())
        and (p.day_max is null or (select count(*) from route_log l where l.account_id = ac and l.user_id = m.user_id and l.at >= (date_trunc('day', now() at time zone tz) at time zone tz)) < p.day_max)
        and (p.hours is null or p.hours = '{}' or exists (select 1 from jsonb_array_elements(p.hours -> extract(isodow from now() at time zone tz)::int::text) h where (now() at time zone tz)::time >= (h->>0)::time and ((h->>1) = '24:00' or (now() at time zone tz)::time < (h->>1)::time)))
        and not (coalesce(s.skip_away, true) and (exists (select 1 from appointment_people x join appointments y on y.id = x.appointment_id where x.account_id = ac and x.user_id = m.user_id and x.active and y.calendar_id is null and x.busy @> now() and upper(x.busy) - lower(x.busy) >= interval '3 hours')
          or exists (select 1 from outside_events o where o.account_id = ac and o.user_id = m.user_id and o.busy @> now() and upper(o.busy) - lower(o.busy) >= interval '3 hours')))) z;
    who := ids[1]; if who is not null then exit; end if; if i = 1 and pool is not null then missed := true; end if;
  end loop;
  why := case when who is null then 'Nobody is free' when missed then 'Nobody of the rule was free' when hit then 'Rule' else 'Next in turn' end;
  if who is not null and take then
    insert into route_people (agency_id, account_id, user_id, weight, credit, last_at) select s.agency_id, ac, x.i, x.w, x.c - case when x.i = who then (select sum(y) from unnest(ws) y) else 0 end, case when x.i = who then clock_timestamp() end from unnest(ids, ws, cs) x(i, w, c)
      on conflict (account_id, user_id) do update set credit = excluded.credit, last_at = coalesce(excluded.last_at, route_people.last_at);
  end if;
end $$;
revoke all on function route_pick(uuid, contacts, uuid[], boolean) from public;
/** Gives a contact to somebody. Two that arrive together wait for each other here, so the turn is always right. first: only when nobody has it yet. Otherwise it is passed on. */
create function route_contact(k uuid, first boolean default true) returns uuid language plpgsql security definer set search_path = public as $$
declare c contacts; s route_settings; p record; tz text; h jsonb; old uuid; n int := 1; tried uuid[] := '{}'; quiet boolean := coalesce(current_setting('app.quiet', true), '') = 'on';
begin
  select * into c from contacts where id = k and deleted_at is null; if not found or not (app_scope() = 'system' or app_account() = c.account_id) then return null; end if;
  select * into s from route_settings where account_id = c.account_id for update; if not found or not s.is_on or not may(c.account_id, 'deals') then return null; end if;
  select * into c from contacts where id = k for no key update; if first and c.owner_id is not null then return c.owner_id; end if;
  if not first then select array_agg(distinct user_id), count(*) + 1 into tried, n from route_log where contact_id = k and user_id is not null; tried := coalesce(tried, '{}'); end if;
  select * into p from route_pick(c.account_id, c, tried, true); select timezone into tz from accounts where id = c.account_id;
  if p.who is null then
    if first and not exists (select 1 from route_log where contact_id = k and status = 'Waiting') then insert into route_log (agency_id, account_id, contact_id, rule, why, field, answer, status) values (c.agency_id, c.account_id, k, p.rule, p.why, p.f, p.a, 'Waiting'); end if; return null;
  end if;
  select hours into h from route_people where account_id = c.account_id and user_id = p.who;
  update contacts set owner_id = p.who, updated_at = now() where id = k; delete from route_log where contact_id = k and status = 'Waiting';
  insert into route_log (agency_id, account_id, contact_id, user_id, rule, why, field, answer, tries, due_at) values (c.agency_id, c.account_id, k, p.who, p.rule, case when first then p.why else 'Passed on' end, p.f, p.a, n, case when s.pass_min is not null and not quiet then open_until(now(), s.pass_min, coalesce(h, '{}'), tz) end);
  if not quiet and not exists (select 1 from notice_prefs x where x.account_id = c.account_id and x.user_id = p.who and x.kind = 'lead' and not x.app and not x.mail) then
    insert into notices (agency_id, account_id, user_id, kind, title, body, go, contact_id) values (c.agency_id, c.account_id, p.who, 'lead', case when first then 'You have a new contact' else 'A contact was passed on to you' end, c.name, 'contact/' || k, k); end if;
  return p.who;
end $$;
revoke all on function route_contact(uuid, boolean) from public; grant execute on function route_contact(uuid, boolean) to nexus_app;
/** "Try it": who would get somebody like this now. Changes nothing. */
create function route_try(source text, tag text, phone text, email text, company text, custom jsonb) returns table (who uuid, rule int, why text) language plpgsql security definer set search_path = public as $$
declare c contacts; begin
  c.account_id := app_account(); c.source := source; c.tags := array_remove(array[tag], null); c.phone := phone; c.email := email; c.company := company; c.custom := coalesce(custom, '{}'); return query select p.who, p.rule, p.why from route_pick(app_account(), c, '{}', false) p;
end $$;
revoke all on function route_try(text, text, text, text, text, jsonb) from public; grant execute on function route_try(text, text, text, text, text, jsonb) to nexus_app;
/* Runs at the very end of the transaction, when the tags and the answers of a form are there and a booking has given the contact to somebody. What comes back from a copy has an old date and is left alone. */
create function on_new_contact() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if exists (select 1 from route_settings where account_id = new.account_id and is_on) then perform route_contact(new.id); end if; return null; end $$;
create constraint trigger routing after insert on contacts deferrable initially deferred for each row when (new.owner_id is null and new.created_at >= now()) execute function on_new_contact();

/* ---- What ends a sequence, and what counts as an answer to a lead ---- */
create function on_selling_message() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if current_setting('app.quiet', true) = 'on' and not new.is_out then return null; end if;
  if new.is_out then
    if new.user_id is not null and new.auto is null then update route_log set status = 'Answered', answered_at = now(), due_at = null where contact_id = new.contact_id and status = 'Given' and answered_at is null; end if; return null;
  end if;
  update sequence_people p set replied_at = coalesce(p.replied_at, now()), status = case when p.status = 'Active' and s.on_reply then 'Replied' else p.status end, ended_at = case when p.status = 'Active' and s.on_reply then now() else p.ended_at end
    from sequences s where s.id = p.sequence_id and p.contact_id = new.contact_id and (p.status = 'Active' or p.status = 'Done' and p.ended_at > now() - interval '14 days'); return null;
end $$;
create trigger selling after insert on messages for each row when (new.at > now() - interval '1 day') execute function on_selling_message();
create function on_selling_appointment() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if tg_op = 'INSERT' then
    if new.contact_id is not null and new.calendar_id is not null and new.created_at >= now() then
      update sequence_people p set booked_at = coalesce(p.booked_at, now()), status = case when p.status = 'Active' and s.on_booking then 'Booked' else p.status end, ended_at = case when p.status = 'Active' and s.on_booking then now() else p.ended_at end
        from sequences s where s.id = p.sequence_id and p.contact_id = new.contact_id and (p.status = 'Active' or p.status = 'Done' and p.ended_at > now() - interval '14 days');
    end if; return null;
  end if;
  -- The room moves with the booking, and is free again when it is cancelled.
  if new.status = 'Cancelled' and old.status <> 'Cancelled' then delete from room_bookings where appointment_id = new.id;
  elsif old.status = 'Cancelled' and new.status <> 'Cancelled' then insert into room_bookings (agency_id, account_id, room_id, title, starts_at, ends_at, appointment_id) select b.agency_id, b.account_id, b.room_id, new.title, new.starts_at, new.ends_at, new.id from service_bookings b where b.appointment_id = new.id and b.room_id is not null on conflict (appointment_id) do nothing;
  elsif new.starts_at <> old.starts_at or new.ends_at <> old.ends_at then update room_bookings set starts_at = new.starts_at, ends_at = new.ends_at where appointment_id = new.id; end if; return null;
end $$;
create trigger selling after insert or update on appointments for each row execute function on_selling_appointment();
create function on_selling_contact() returns trigger language plpgsql security definer set search_path = public as $$ begin
  update sequence_people set status = case when new.deleted_at is not null then 'Stopped' else 'Unsubscribed' end, why = case when new.deleted_at is not null then 'The contact was deleted' end, ended_at = now() where contact_id = new.id and status = 'Active'; return null; end $$;
create trigger selling after update on contacts for each row when ((new.no_email and not old.no_email) or (new.no_sms and not old.no_sms) or (new.deleted_at is not null and old.deleted_at is null)) execute function on_selling_contact();
