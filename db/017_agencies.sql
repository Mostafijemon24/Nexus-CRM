-- Agency and platform level: settings, selling to new clients, templates, training, partners, reports, keys, stops and limits, health of the server.

/** Locks a table to its agency. acc: people of a sub-account may read it. The background program may do everything. */
create function agency_table(t text, acc boolean default false) returns void language plpgsql as $$ begin
  execute format('alter table %I enable row level security', t);
  execute format($p$create policy own on %I using ((app_scope() = 'agency' and agency_id = app_agency()) or app_scope() = 'system')$p$, t);
  if acc then execute format($p$create policy see on %I for select using (app_scope() = 'account' and agency_id = app_agency())$p$, t); end if;
  execute format('grant select, insert, update, delete on %I to nexus_app', t);
end $$;
/** Only for the platform owner and the background program. */
create function platform_table(t text) returns void language plpgsql as $$ begin
  execute format('alter table %I enable row level security', t);
  execute format($p$create policy own on %I using (app_scope() in ('platform', 'system'))$p$, t);
  execute format('grant select, insert, update, delete on %I to nexus_app', t);
end $$;
revoke all on function agency_table(text, boolean), platform_table(text) from public;

/* Settings of an agency, one row for each subject: company, security, phone, email, compliance, desktop, labs. */
create table agency_opts (agency_id uuid not null references agencies on delete cascade, key text not null check (key ~ '^[a-z]{2,20}$'), value jsonb not null default '{}', updated_at timestamptz not null default now(), primary key (agency_id, key));
select agency_table('agency_opts', true);
create policy find on agency_opts for select using (app_scope() = 'auth');

/* Which outside services the sub-accounts may use. No row: allowed. Without an account: for all. */
create table agency_apps (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, account_id uuid, kind text not null, is_on boolean not null,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique nulls not distinct (agency_id, account_id, kind));
select agency_table('agency_apps');
create policy see on agency_apps for select using (app_scope() = 'account' and agency_id = app_agency() and (account_id is null or account_id = app_account()));

/* Businesses that an agency wants to win. */
create table ag_prospects (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, name text not null, city text, website text, email text, phone text, industry text, note text,
  status text not null default 'New' check (status in ('New', 'Sent', 'Replied', 'Won', 'Lost')), contacted_at timestamptz, score int, audit jsonb, audited_at timestamptz, code text not null unique default encode(gen_random_bytes(18), 'hex'), seen_at timestamptz, seen int not null default 0, account_id uuid, source text not null default 'By hand', place text, created_at timestamptz not null default now(), unique (agency_id, place));
create index on ag_prospects (agency_id, created_at desc, id);
select agency_table('ag_prospects');

/* Parts that can be put into any sub-account. data has the same shape as a snapshot. */
create table agency_templates (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, name text not null, about text, kind text not null check (kind in ('Page', 'Funnel', 'Email', 'Form', 'Workflow', 'Set-up')), industry text, status text not null default 'Draft' check (status in ('Draft', 'Published')),
  from_name text not null default '', counts jsonb not null default '{}', look jsonb, data bytea not null, size int not null, used int not null default 0, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index on agency_templates (agency_id, updated_at desc);
select agency_table('agency_templates');

/* Lessons for clients and for the own team, and who has finished which. lesson: the number of a lesson, or the name of one that comes with the program. */
create table ag_lessons (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, title text not null, kind text not null check (kind in ('Video', 'Article')), url text, body text not null default '', minutes int check (minutes between 1 and 600), audience text not null check (audience in ('Client staff', 'Agency team')), status text not null default 'Draft' check (status in ('Draft', 'Published')), position int not null default 0, created_at timestamptz not null default now());
create index on ag_lessons (agency_id, position);
select agency_table('ag_lessons', true);
create table lesson_done (agency_id uuid not null references agencies on delete cascade, user_id uuid not null references users on delete cascade, lesson text not null, at timestamptz not null default now(), primary key (agency_id, user_id, lesson));
select agency_table('lesson_done');
create policy mine on lesson_done using (app_scope() = 'account' and agency_id = app_agency());

/* Partners who bring clients. partner_moves is a ledger: the balance is the sum. */
create table ag_partners (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, name text not null, email text, code text not null check (code ~ '^[a-z0-9][a-z0-9-]{1,38}$'), percent numeric(5, 2) not null check (percent > 0 and percent <= 100), months int check (months between 1 and 120), note text, status text not null default 'Active' check (status in ('Active', 'Paused')), clicks int not null default 0, created_at timestamptz not null default now(), unique (agency_id, code), unique (id, agency_id));
select agency_table('ag_partners');
create policy find on ag_partners for select using (app_scope() = 'auth');
create table partner_refs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, partner_id uuid not null, account_id uuid not null unique, account_name text not null, at timestamptz not null default now(),
  foreign key (partner_id, agency_id) references ag_partners (id, agency_id) on delete cascade);
create index on partner_refs (partner_id);
select agency_table('partner_refs');
create table partner_moves (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, partner_id uuid not null, kind text not null check (kind in ('Commission', 'Refund', 'Payout')), amount bigint not null, currency text not null, payment_id uuid, note text, who text, at timestamptz not null default now(),
  foreign key (partner_id, agency_id) references ag_partners (id, agency_id) on delete cascade, unique (payment_id, kind));
create index on partner_moves (partner_id, at desc);
select agency_table('partner_moves');

/* The monthly report of a client. */
create table client_reports (
  account_id uuid primary key, agency_id uuid not null, is_on boolean not null default true, emails text[] not null, day int not null default 1 check (day between 1 and 28), note text, lang text not null default 'en',
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select agency_table('client_reports');
create table client_report_runs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, month date not null, data jsonb not null, code text not null unique default encode(gen_random_bytes(18), 'hex'), sent_to text[] not null default '{}', sent_at timestamptz, error text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, month));
select agency_table('client_report_runs');

/* Keys with which another program works for the agency. Only a hash is kept. */
create table agency_keys (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, name text not null, perm text not null check (perm in ('Sub-accounts: create', 'Users: manage', 'Read only')), hash bytea not null unique, hint text not null, status text not null default 'Active' check (status in ('Active', 'Revoked')), used_at timestamptz, created_by text not null default '', created_at timestamptz not null default now());
select agency_table('agency_keys');
create policy find on agency_keys for select using (app_scope() = 'auth');

/* Domains that emails come from. sent_from: the day on which the warm-up began. */
create table mail_domains (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, domain text not null, selector text, checks jsonb, checked_at timestamptz, warm_from date, created_at timestamptz not null default now(), unique (agency_id, domain));
select agency_table('mail_domains');
/* What Twilio said about the registration of each sub-account. */
create table a2p_checks (
  account_id uuid primary key, agency_id uuid not null, data jsonb not null default '{}', error text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select agency_table('a2p_checks');
create policy work on numbers for select using (app_scope() = 'system');
create policy work on page_domains for select using (app_scope() = 'system');

/* Sending that is paused, by the agency or the platform. Rows stay as a history. */
create table send_stops (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, account_id uuid, reason text not null, by_platform boolean not null, who text not null default 'System', created_at timestamptz not null default now(), ended_at timestamptz, ended_by text,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create unique index on send_stops (agency_id, coalesce(account_id, '00000000-0000-0000-0000-000000000000')) where ended_at is null;
alter table send_stops enable row level security;
create policy work on send_stops using (app_scope() in ('platform', 'system'));
create policy see on send_stops for select using (agency_id = app_agency() and (app_scope() = 'agency' or (app_scope() = 'account' and (account_id is null or account_id = app_account()))));
create policy own on send_stops using (app_scope() = 'agency' and agency_id = app_agency() and not by_platform and account_id is not null);
grant select, insert, update, delete on send_stops to nexus_app;
create table agency_limits (agency_id uuid primary key references agencies on delete cascade, limits jsonb not null default '{}');
alter table agency_limits enable row level security;
create policy own on agency_limits using (app_scope() in ('platform', 'system'));
create policy see on agency_limits for select using (app_scope() = 'agency' and agency_id = app_agency());
grant select, insert, update, delete on agency_limits to nexus_app;
create table blocked (id uuid primary key default gen_random_uuid(), kind text not null check (kind in ('Email', 'Domain', 'Phone', 'IP address')), value text not null, note text, who text not null default '', created_at timestamptz not null default now(), unique (kind, value));
select platform_table('blocked');
create function is_blocked(k text, v text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from blocked b where case when k = 'Email' then (b.kind = 'Email' and b.value = lower(v)) or (b.kind = 'Domain' and b.value = split_part(lower(v), '@', 2)) else b.kind = k and b.value = v end) $$;

/** Why somebody may not come in: null, 'two' (two-step login is missing) or 'ip'. An owner with two-step login always comes in, so nobody can lock out everybody. */
create function agency_gate(ag uuid, usr uuid, who inet) returns text language sql stable security definer set search_path = public as $$
  select case when coalesce((o.value->>'two')::boolean, false) and not coalesce(s.totp_on, false) then 'two'
    when jsonb_array_length(coalesce(o.value->'ips', '[]')) > 0 and not exists (select 1 from jsonb_array_elements_text(o.value->'ips') x where who <<= x::inet)
      and not (coalesce(s.totp_on, false) and exists (select 1 from memberships m where m.user_id = usr and m.agency_id = ag and m.account_id is null and m.role = 'owner')) then 'ip' end
  from agency_opts o left join user_secrets s on s.user_id = usr where o.agency_id = ag and o.key = 'security' $$;

/* Addresses that an agency had before. They lead to the new one, and nobody else can take them in that time. */
create table old_hosts (slug text primary key, agency_id uuid not null references agencies on delete cascade, until timestamptz not null);
select platform_table('old_hosts');
create policy find on old_hosts for select using (app_scope() = 'auth');
create function keep_slug() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if exists (select 1 from old_hosts where slug = new.slug and agency_id <> new.id and until > now()) then raise exception 'This address belonged to another agency' using errcode = '23505'; end if;
  if tg_op = 'UPDATE' and old.slug <> new.slug then delete from old_hosts where slug = new.slug; insert into old_hosts values (old.slug, new.id, now() + interval '180 days') on conflict (slug) do update set agency_id = excluded.agency_id, until = excluded.until; end if;
  return new; end $$;
create trigger keep_slug before insert or update of slug on agencies for each row execute function keep_slug();
create table host_checks (host text primary key, ok boolean not null, dns text, cert_until timestamptz, issuer text, error text, at timestamptz not null default now());
select platform_table('host_checks');

/* Health of the server. One row a minute, and the last sign of life of each program. */
create table beats (name text primary key, at timestamptz not null default now(), info jsonb not null default '{}');
create table health_checks (at timestamptz primary key default now(), ok boolean not null, parts jsonb not null);
create table web_minutes (at timestamptz primary key, n int not null, errors int not null, avg int not null, p95 int not null);
create table web_errors (id bigint generated always as identity primary key, at timestamptz not null default now(), method text not null, path text not null, message text not null);
create index on web_errors (at);
select platform_table('beats'), platform_table('health_checks'), platform_table('web_minutes'), platform_table('web_errors');

/* ---- Numbers across the sub-accounts of one agency. Only counts leave these functions, never what is inside. ---- */
create index messages_day on messages (agency_id, account_id, at);
create function my_agency(ag uuid) returns boolean language sql stable as $$ select app_scope() = 'system' or (app_scope() = 'agency' and ag = app_agency()) $$;
create function agency_numbers(ag uuid, a timestamptz, b timestamptz) returns table (account_id uuid, leads bigint, booked bigint, showed bigint, calls bigint, missed bigint, msgs_in bigint, msgs_out bigint, failed bigint, income jsonb, reply double precision, last_at timestamptz)
language sql stable security definer set search_path = public as $$
  select x.id, (select count(*) from contacts c where c.account_id = x.id and c.created_at >= a and c.created_at < b and c.deleted_at is null), p.booked, p.showed, m.calls, m.missed, m.ins, m.outs, m.failed,
    (select coalesce(jsonb_object_agg(currency, total), '{}') from (select currency, sum(amount - refunded) as total from payments y where y.account_id = x.id and y.at >= a and y.at < b and y.live and y.status in ('Paid', 'Partly refunded') and y.provider <> 'Gift card' group by currency) z),
    (select percentile_cont(0.5) within group (order by extract(epoch from o.at - i.at)) from messages i cross join lateral (select at from messages o where o.contact_id = i.contact_id and o.is_out and o.channel <> 'Call' and o.at > i.at order by at limit 1) o where i.agency_id = ag and i.account_id = x.id and i.at >= a and i.at < b and not i.is_out and i.channel <> 'Call'),
    greatest((select max(at) from messages l where l.agency_id = ag and l.account_id = x.id), (select max(created_at) from contacts c where c.account_id = x.id and c.deleted_at is null))
  from accounts x
  cross join lateral (select count(*) as booked, count(*) filter (where status = 'Showed') as showed from appointments t where t.account_id = x.id and t.created_at >= a and t.created_at < b) p
  cross join lateral (select count(*) filter (where channel = 'Call') as calls, count(*) filter (where channel = 'Call' and not is_out and status in ('Missed', 'Voicemail')) as missed, count(*) filter (where channel <> 'Call' and not is_out) as ins, count(*) filter (where channel <> 'Call' and is_out and status in ('Sent', 'Delivered')) as outs, count(*) filter (where channel <> 'Call' and is_out and status = 'Failed') as failed from messages t where t.agency_id = ag and t.account_id = x.id and t.at >= a and t.at < b) m
  where x.agency_id = ag and my_agency(ag) $$;
create function agency_weeks(ag uuid, n int) returns table (week date, leads bigint, booked bigint) language sql stable security definer set search_path = public as $$
  select w::date, (select count(*) from contacts c join accounts x on x.id = c.account_id where x.agency_id = ag and c.created_at >= w and c.created_at < w + interval '7 days' and c.deleted_at is null), (select count(*) from appointments t join accounts x on x.id = t.account_id where x.agency_id = ag and t.created_at >= w and t.created_at < w + interval '7 days')
  from generate_series(date_trunc('week', now()) - (n - 1) * interval '7 days', date_trunc('week', now()), interval '7 days') w where my_agency(ag) $$;
/** What makes sending risky, for each sub-account. ag null: all agencies, only for the background program. */
create function sending_signals(ag uuid, days int, words text[]) returns table (agency_id uuid, account_id uuid, sms bigint, sms_failed bigint, stops bigint, mails bigint, bounced bigint, worded bigint, ai numeric) language sql stable security definer set search_path = public as $$
  select x.agency_id, x.id, m.sms, m.sms_failed, m.stops, m.mails, m.bounced, m.worded, coalesce((select sum(cost) from ai_usage u where u.account_id = x.id and u.at >= date_trunc('day', now())), 0)
  from accounts x cross join lateral (select count(*) filter (where channel = 'SMS' and is_out and status in ('Sent', 'Delivered', 'Failed')) as sms, count(*) filter (where channel = 'SMS' and is_out and status = 'Failed') as sms_failed,
      count(*) filter (where channel = 'SMS' and not is_out and upper(regexp_replace(trim(body), '[.!]+$', '')) in ('STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT')) as stops,
      count(*) filter (where channel = 'Email' and is_out and status in ('Sent', 'Delivered', 'Failed')) as mails, count(*) filter (where channel = 'Email' and is_out and status = 'Failed' and error like 'The mail came back%') as bounced,
      count(*) filter (where is_out and exists (select 1 from unnest(words) w where strpos(t.search, w) > 0)) as worded
    from messages t where t.agency_id = x.agency_id and t.account_id = x.id and t.at >= now() - days * interval '1 day') m
  where (ag is null and app_scope() = 'system') or (x.agency_id = ag and my_agency(ag)) $$;
/** Finds one person by email in all sub-accounts of an agency, for a request about their data. */
create function find_person(ag uuid, mail text) returns table (account_id uuid, contact_id uuid, name text, created_at timestamptz) language sql stable security definer set search_path = public as $$
  select c.account_id, c.id, c.name, c.created_at from contacts c join accounts x on x.id = c.account_id where x.agency_id = ag and my_agency(ag) and lower(c.email) = lower(mail) $$;
/** Use of each agency, for the owner of the platform: only sums. */
create function platform_use(a timestamptz) returns table (agency_id uuid, name text, accounts bigint, emails bigint, texts bigint, answers bigint, minutes numeric, files numeric, costs jsonb) language sql stable security definer set search_path = public as $$
  select g.id, g.name, (select count(*) from accounts x where x.agency_id = g.id), m.emails, m.texts, (select count(*) from ai_usage u where u.agency_id = g.id and u.at >= a and u.status = 'Done'), (select coalesce(sum(qty), 0) from usage u where u.agency_id = g.id and u.at >= a and u.kind = 'call'),
    (select coalesce(sum(size), 0) from files f where f.agency_id = g.id) + (select coalesce(sum(size), 0) from assets f where f.agency_id = g.id) + (select coalesce(sum(size), 0) from entry_files f where f.agency_id = g.id), (select coalesce(jsonb_object_agg(currency, c), '{}') from (select currency, sum(cost) as c from usage u where u.agency_id = g.id and u.at >= a group by currency) z)
  from agencies g cross join lateral (select count(*) filter (where channel = 'Email') as emails, count(*) filter (where channel = 'SMS') as texts from messages t where t.agency_id = g.id and t.at >= a and is_out and status in ('Sent', 'Delivered')) m where app_scope() = 'system' order by m.emails + m.texts desc, g.name limit 200 $$;
revoke all on function platform_use(timestamptz), is_blocked(text, text), agency_gate(uuid, uuid, inet), agency_numbers(uuid, timestamptz, timestamptz), agency_weeks(uuid, int), sending_signals(uuid, int, text[]), find_person(uuid, text) from public;
grant execute on function platform_use(timestamptz), is_blocked(text, text), agency_gate(uuid, uuid, inet), agency_numbers(uuid, timestamptz, timestamptz), agency_weeks(uuid, int), sending_signals(uuid, int, text[]), find_person(uuid, text) to nexus_app;
