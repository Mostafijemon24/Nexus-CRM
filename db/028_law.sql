-- Rules and access: calling and texting laws, health data (HIPAA), privacy requests, single sign-on and passkeys.

/* ---- Rules for marketing calls and texts. Kept by the owner of the platform. ----
   week: for each day of the week (1 = Monday) from and to, a missing day is closed. holidays: whether legal holidays are open.
   cap: the most calls and texts to one person in 24 hours. reg: when a registration is needed. sure: read in the law itself, not only in a description of it. */
create table lw_rules (
  id uuid primary key default gen_random_uuid(), state text not null check (state ~ '^[A-Z]{2}$'), name text not null, scope text not null default 'Both' check (scope in ('Both', 'Calls', 'Texts')),
  week jsonb not null, holidays boolean not null default true, cap int check (cap between 1 and 50), reg text not null default 'No' check (reg in ('No', 'Texts without consent', 'Calls and texts without consent')),
  source text not null, url text, checked_on date not null, sure boolean not null default true, note text, is_on boolean not null default true, updated_at timestamptz not null default now(), unique (state, scope));
select platform_table('lw_rules');
create policy see on lw_rules for select using (app_scope() in ('account', 'agency'));
/* More days on which nobody may be called, on top of the federal holidays that the program works out itself. */
create table lw_days (id uuid primary key default gen_random_uuid(), day date not null, state text check (state ~ '^[A-Z]{2}$'), name text not null, unique nulls not distinct (day, state));
select platform_table('lw_days');
create policy see on lw_days for select using (app_scope() in ('account', 'agency'));

create function lw_week(a text, b text, sat text[], sun text[]) returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object('1', jsonb_build_array(a, b), '2', jsonb_build_array(a, b), '3', jsonb_build_array(a, b), '4', jsonb_build_array(a, b), '5', jsonb_build_array(a, b), '6', to_jsonb(sat), '7', to_jsonb(sun))) $$;
insert into lw_rules (state, name, week, holidays, cap, reg, source, url, checked_on, sure, note) values
  ('US', 'United States', lw_week('08:00', '21:00', '{08:00,21:00}', '{08:00,21:00}'), true, null, 'No', '47 CFR 64.1200(c)(1)', 'https://www.ecfr.gov/current/title-47/section-64.1200', '2026-12-31', true, 'Counts everywhere in the USA. A state rule can only make it stricter. Courts do not agree yet whether the hours also count for texts to people who said yes.'),
  ('TX', 'Texas', lw_week('09:00', '21:00', '{09:00,21:00}', '{12:00,21:00}'), true, null, 'Calls and texts without consent', 'Tex. Bus. & Com. Code 301.051, 302.101, changed by SB 140 (2025)', 'https://statutes.capitol.texas.gov/Docs/BC/htm/BC.302.htm', '2026-12-31', true, 'Since 1 September 2025 texts count as telephone solicitation, and people can sue. After a settlement in November 2025 the state says that texts with consent need no registration.'),
  ('FL', 'Florida', lw_week('08:00', '20:00', '{08:00,20:00}', '{08:00,20:00}'), true, 3, 'No', 'Fla. Stat. 501.616(6), 501.059', 'https://www.flsenate.gov/Laws/Statutes/2025/501.616', '2026-12-31', true, 'At most 3 calls about the same subject in 24 hours.'),
  ('OK', 'Oklahoma', lw_week('08:00', '20:00', '{08:00,20:00}', '{08:00,20:00}'), true, 3, 'No', '15 O.S. 775C.4', 'https://law.justia.com/codes/oklahoma/title-15/section-15-775c-4/', '2026-12-31', true, null),
  ('MD', 'Maryland', lw_week('08:00', '20:00', '{08:00,20:00}', '{08:00,20:00}'), true, 3, 'No', 'Md. Code, Com. Law 14-4502', 'https://mgaleg.maryland.gov/2026RS/Statute_Web/gcl/14-4502.pdf', '2026-12-31', true, null),
  ('OR', 'Oregon', lw_week('08:00', '20:00', '{08:00,20:00}', '{08:00,20:00}'), true, 3, 'No', 'HB 3865 (2025), Oregon Laws 2025, chapter 580', 'https://www.oregonlegislature.gov/bills_laws/lawsstatutes/2025orlaw0580.pdf', '2026-12-31', false, 'Hours and number taken from descriptions of the law.'),
  ('WA', 'Washington', lw_week('08:00', '20:00', '{08:00,20:00}', '{08:00,20:00}'), true, null, 'No', 'RCW 80.36.390', 'https://app.leg.wa.gov/rcw/default.aspx?cite=80.36.390', '2026-12-31', false, 'Hours taken from descriptions of the law.'),
  ('CT', 'Connecticut', lw_week('09:00', '20:00', '{09:00,20:00}', '{09:00,20:00}'), true, null, 'No', 'Conn. Gen. Stat. 42-288a', 'https://portal.ct.gov/dcp/knowledge-base/articles/consumer-hub/telemarketing/faqs/when-can-telemarketers-call-me', '2026-12-31', true, null),
  ('MA', 'Massachusetts', lw_week('08:00', '20:00', '{08:00,20:00}', '{08:00,20:00}'), true, null, 'No', 'M.G.L. c. 159C s. 3, 201 CMR 12.02', 'https://malegislature.gov/Laws/GeneralLaws/PartI/TitleXXII/Chapter159C/Section3', '2026-12-31', true, null),
  ('MS', 'Mississippi', lw_week('08:00', '20:00', '{08:00,20:00}', null), true, null, 'No', 'Miss. Code 77-3-723', 'https://law.justia.com/codes/mississippi/2019/title-77/chapter-3/article-15/section-77-3-723/', '2026-12-31', true, 'Read in the version of 2019.'),
  ('AL', 'Alabama', lw_week('08:00', '20:00', '{08:00,20:00}', null), false, null, 'No', 'Ala. Admin. Code 770-X-5-.17', null, '2026-12-31', false, 'Taken from descriptions of the rule.'),
  ('LA', 'Louisiana', lw_week('08:00', '20:00', '{08:00,20:00}', null), false, null, 'No', 'LPSC General Order R-35852 of 10 March 2021', 'https://lpsc.louisiana.gov/DNC', '2026-12-31', false, 'Hours taken from descriptions of the order. During a state of emergency most sales calls are forbidden: add those days to the list.'),
  ('UT', 'Utah', lw_week('08:00', '21:00', '{08:00,21:00}', null), false, null, 'No', 'Utah Code 13-25a-103', 'https://le.utah.gov/xcode/Title13/Chapter25A/13-25a-S103.html', '2026-12-31', true, null),
  ('RI', 'Rhode Island', lw_week('09:00', '18:00', '{10:00,17:00}', null), false, null, 'No', 'R.I. Gen. Laws 5-61-3.6', 'https://law.justia.com/codes/rhode-island/2013/title-5/chapter-5-61/section-5-61-3.6/', '2026-12-31', true, 'Read in the version of 2013.'),
  ('KY', 'Kentucky', lw_week('10:00', '21:00', '{10:00,21:00}', '{10:00,21:00}'), true, null, 'No', 'KRS 367.46955(16)', 'https://law.justia.com/codes/kentucky/chapter-367/section-367-46955/', '2026-12-31', true, null),
  ('PA', 'Pennsylvania', lw_week('09:00', '19:00', '{09:00,19:00}', null), false, null, 'No', '73 P.S. 2245, changed by Act 47 of 2026 (SB 992)', 'https://legiscan.com/PA/bill/SB992', '2026-12-31', false, 'New hours since 18 October 2026. Taken from descriptions of the law. Texts count too.'),
  ('NV', 'Nevada', lw_week('09:00', '20:00', '{09:00,20:00}', '{09:00,20:00}'), true, null, 'No', 'NRS 599B', null, '2026-12-31', false, 'Taken from lists of other companies, not read in the law.');
insert into lw_rules (state, name, scope, week, holidays, source, url, checked_on, sure, note, is_on) values
  ('SD', 'South Dakota', 'Calls', lw_week('09:00', '21:00', null, null), true, 'SDCL 37-30-28', 'https://law.justia.com/codes/south-dakota/2015/title-37/chapter-30/section-37-30-28/', '2026-12-31', false, 'Counts for automatic dialers. Read in the version of 2015. Turn it on after a lawyer has looked at it.', false);

/* ---- What an account chose ---- */
create table lw_set (
  id uuid primary key default gen_random_uuid(), account_id uuid not null unique, agency_id uuid not null, code text not null unique default encode(gen_random_bytes(12), 'hex'), doc jsonb not null default '{}', updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
select tenant('lw_set', true);
create policy find on lw_set for select using (app_scope() in ('auth', 'agency') and (app_scope() = 'auth' or agency_id = app_agency()));
/** A new account in the USA starts with the rules on. Older ones are asked on the screen. */
insert into settings (key, value) values ('law_since', to_jsonb(now())) on conflict do nothing;
create function lw_new(ac uuid) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select a.created_at > (s.value#>>'{}')::timestamptz and a.timezone ~ '^(America/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Detroit|Boise|Juneau|Adak|Nome|Sitka|Menominee|Metlakatla|Yakutat|Indiana/.*|Kentucky/.*|North_Dakota/.*)|Pacific/Honolulu|US/.*)$' from accounts a, settings s where a.id = ac and s.key = 'law_since'), false) $$;

/* What the messages of an automation are for. No row: the program looks at what starts it. */
create table lw_purposes (
  id uuid primary key default gen_random_uuid(), workflow_id uuid not null unique, agency_id uuid not null, account_id uuid not null, purpose text not null check (purpose in ('Marketing', 'Service')),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (workflow_id, account_id) references workflows (id, account_id) on delete cascade);
create index on lw_purposes (account_id);
/* Registrations, bonds and reasons why none is needed. */
create table lw_regs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, state text not null check (state ~ '^[A-Z]{2}$'), kind text not null check (kind in ('Registration', 'Bond', 'Exemption')), number text, reason text, issued_on date, expires_on date, note text, file_name text, file_type text, file bytea, told text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on lw_regs (account_id, state);
/* Lists of numbers that must not be called. */
create table lw_lists (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, kind text not null check (kind in ('Own', 'National', 'State')), state text check (state ~ '^[A-Z]{2}$'), n int not null default 0, loaded_at timestamptz not null default now(), told_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on lw_lists (account_id);
create table lw_numbers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, list_id uuid not null, phone bigint not null, unique (list_id, phone),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (list_id, account_id) references lw_lists (id, account_id) on delete cascade);
create index on lw_numbers (account_id, phone);
/* What was held back or stopped, and why. */
create table lw_log (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, message_id uuid, what text not null check (what in ('Text', 'Call', 'AI call', 'Service')), did text not null check (did in ('Held', 'Stopped', 'Warned')), why text not null, state text, until timestamptz, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on lw_log (account_id, at desc); create index on lw_log (contact_id);
create unique index on lw_log (message_id, did, why) where message_id is not null;
select tenant('lw_purposes', true), tenant('lw_regs', true), tenant('lw_lists', true), tenant('lw_numbers', true), tenant('lw_log', true);

/* ---- Health data ---- */
create function lw_hipaa(ac uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select '{"two": true, "idle": 15, "cover": true, "exports": "admins", "per_day": 5, "baa": "block", "emergency": true, "review": 6}'::jsonb || coalesce(s.doc->'hipaa', '{}') || case when f.on then jsonb_build_object('on', true, 'forced', true, 'two', true, 'baa', 'block', 'idle', least(coalesce((s.doc#>>'{hipaa,idle}')::int, 15), coalesce((o.value->>'idle')::int, 15))) else '{}'::jsonb end
  from accounts a left join lw_set s on s.account_id = a.id left join agency_opts o on o.agency_id = a.agency_id and o.key = 'hipaa' cross join lateral (select coalesce((o.value->>'force')::boolean, false) as on) f
  where a.id = ac and (f.on or coalesce((s.doc#>>'{hipaa,on}')::boolean, false)) $$;

/* Agreements with the companies that data goes to. Without an account: it counts for all sub-accounts. */
create table lw_baa (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, account_id uuid, provider text not null check (provider ~ '^[a-z0-9_-]{1,40}$'), name text not null, state text not null check (state in ('Signed', 'Asked', 'Not needed', 'Ended')), signed_on date, expires_on date, note text, file_name text, file_type text, file bytea, by_name text, told text, updated_at timestamptz not null default now(), created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique nulls not distinct (agency_id, account_id, provider));
alter table lw_baa enable row level security;
create policy work on lw_baa using (app_scope() = 'system');
create policy own on lw_baa using (app_scope() = 'agency' and agency_id = app_agency());
create policy mine on lw_baa using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account());
create policy see on lw_baa for select using (app_scope() = 'account' and agency_id = app_agency() and account_id is null);
grant select, insert, update, delete on lw_baa to nexus_app;
create function lw_agreed(ac uuid, p text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from lw_baa b join accounts a on a.agency_id = b.agency_id where a.id = ac and b.provider = p and (b.account_id is null or b.account_id = ac) and b.state in ('Signed', 'Not needed') and (b.expires_on is null or b.expires_on >= current_date)
    and not exists (select 1 from lw_baa n where n.account_id = ac and n.provider = p and b.account_id is null)) $$;

/* Fields that not everybody may see. Their values never stand with the contact, so no list, export, form or AI can show them by accident. */
alter table custom_fields add column sensitive boolean not null default false, add column seen_role text not null default 'admins' check (seen_role in ('admins', 'team', 'chosen')), add column seen_by uuid[] not null default '{}';
create table lw_private (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, key text not null, value jsonb not null, updated_at timestamptz not null default now(), unique (contact_id, key),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on lw_private (account_id, key);
select tenant('lw_private');
create function lw_emergency(ac uuid, usr uuid) returns uuid language plpgsql stable security definer set search_path = public as $$ begin return (select id from lw_emergencies where account_id = ac and user_id = usr and until > now() order by at desc limit 1); end $$;
/** Whether this person may see the values of a protected field. */
create function lw_may(ac uuid, usr uuid, f text) returns boolean language sql stable security definer set search_path = public as $$
  select usr is not null and exists (select 1 from custom_fields c join accounts a on a.id = c.account_id where c.account_id = ac and c.key = f and (not c.sensitive or lw_emergency(ac, usr) is not null
    or (c.seen_role = 'chosen' and usr = any(c.seen_by) and exists (select 1 from memberships m where m.user_id = usr and m.agency_id = a.agency_id and (m.account_id = ac or m.account_id is null)))
    or (c.seen_role <> 'chosen' and exists (select 1 from memberships m where m.user_id = usr and m.agency_id = a.agency_id and ((m.account_id is null and m.role <> 'staff') or (m.account_id = ac and (m.role = 'admin' or c.seen_role = 'team'))))))) $$;
/* The contact must be there before its values: they are moved right after it was written. A value that is there is only replaced by somebody who may see it. */
create function lw_move() returns trigger language plpgsql security definer set search_path = public as $$
declare k text[]; begin
  select array_agg(key) into k from custom_fields where account_id = new.account_id and sensitive and new.custom ? key; if k is null then return null; end if;
  insert into lw_private (agency_id, account_id, contact_id, key, value) select new.agency_id, new.account_id, new.id, x, new.custom->x from unnest(k) x on conflict (contact_id, key) do update set value = excluded.value, updated_at = now() where lw_may(excluded.account_id, nullif(current_setting('app.user', true), '')::uuid, excluded.key);
  update contacts set custom = custom - k where id = new.id; return null; end $$;
create trigger a_lw_move_new after insert on contacts for each row when (new.custom <> '{}') execute function lw_move();
create trigger a_lw_move after update of custom on contacts for each row when (new.custom <> '{}') execute function lw_move();
create function lw_field() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if tg_op = 'DELETE' then delete from lw_private where account_id = old.account_id and key = old.key; return null; end if;
  if new.sensitive and not old.sensitive then
    insert into lw_private (agency_id, account_id, contact_id, key, value) select agency_id, account_id, id, new.key, custom->new.key from contacts where account_id = new.account_id and custom ? new.key on conflict (contact_id, key) do update set value = excluded.value;
    update contacts set custom = custom - new.key where account_id = new.account_id and custom ? new.key;
  elsif old.sensitive and not new.sensitive then
    update contacts c set custom = c.custom || jsonb_build_object(new.key, p.value) from lw_private p where p.contact_id = c.id and p.key = new.key and p.account_id = new.account_id; delete from lw_private where account_id = new.account_id and key = new.key;
  end if; return null; end $$;
create trigger lw_field after update of sensitive or delete on custom_fields for each row execute function lw_field();

/* Who looked at what. Nobody can change it: there is no policy for that. */
create table lw_views (
  id bigint generated always as identity primary key, agency_id uuid not null, account_id uuid not null, user_id uuid references users on delete set null, who text not null, what text not null check (what in ('Viewed', 'Listed', 'Exported', 'Changed')), path text not null, ref text, contact_id uuid, reason text, ip text, n int not null default 1, slot bigint not null, first_at timestamptz not null default now(), at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create unique index on lw_views (account_id, who, what, path, coalesce(ref, ''), slot);
create index on lw_views (account_id, at desc); create index on lw_views (account_id, contact_id, at desc);
alter table lw_views enable row level security;
create policy see on lw_views for select using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account());
create policy work on lw_views for select using (app_scope() = 'system');
grant select on lw_views to nexus_app;
create function lw_seen(ag uuid, ac uuid, usr uuid, w text, d text, p text, rf text, ct uuid, rs text, addr text) returns void language sql security definer set search_path = public as $$
  insert into lw_views (agency_id, account_id, user_id, who, what, path, ref, contact_id, reason, ip, slot) values (ag, ac, usr, w, d, p, rf, ct, rs, addr, floor(extract(epoch from now()) / 300)::bigint)
  on conflict (account_id, who, what, path, coalesce(ref, ''), slot) do update set n = lw_views.n + 1, at = now(), reason = coalesce(excluded.reason, lw_views.reason) $$;
/** After six years entries may go. */
create function lw_views_old() returns void language sql security definer set search_path = public as $$ delete from lw_views where at < now() - interval '6 years 1 month' $$;

create table lw_emergencies (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid references users on delete set null, who text not null, contact_id uuid, reason text not null, at timestamptz not null default now(), until timestamptz not null, reviewed_at timestamptz, reviewed_by text, verdict text check (verdict in ('Fine', 'Misuse')), note text,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id));
create index on lw_emergencies (account_id, at desc);
create table lw_reviews (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, people jsonb not null default '[]', status text not null default 'Open' check (status in ('Open', 'Done')), started_by text not null, done_by text, created_at timestamptz not null default now(), done_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create unique index on lw_reviews (account_id) where status = 'Open';
create table lw_checks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, key text not null, answer text not null check (answer in ('Done', 'Open', 'Not relevant')), note text, who text not null, at timestamptz not null default now(), unique (account_id, key),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create table lw_incidents (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, title text not null, story text not null default '', found_on date not null, people int not null default 0 check (people >= 0), one_state boolean not null default false, risk text not null default 'Not judged' check (risk in ('Not judged', 'Low, no notice needed', 'Notice needed')), risk_why text, europe boolean not null default false,
  told_people date, told_office date, told_media date, told_europe date, status text not null default 'Open' check (status in ('Open', 'Closed')), told text, who text not null default '', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on lw_incidents (account_id, found_on desc);
/* What the business does with personal data. */
create table lw_processing (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, purpose text not null default '', people text not null default '', data text not null default '', basis text not null default '', receivers text not null default '', abroad text not null default '', keep text not null default '', safety text not null default '', updated_at timestamptz not null default now(), created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on lw_processing (account_id);
select tenant('lw_emergencies', true), tenant('lw_reviews', true), tenant('lw_checks', true), tenant('lw_incidents', true), tenant('lw_processing');

/** News of an account with health data says only that there is something. */
create function lw_quiet() returns trigger language plpgsql security definer set search_path = public as $$ begin if new.body <> '' and lw_hipaa(new.account_id) is not null then new.body := ''; end if; return new; end $$;
create trigger lw_quiet before insert or update of body on notices for each row execute function lw_quiet();
/* The time of a visit stays: it is needed to say when. */
create trigger lw_quiet before insert or update of body on mb_pushes for each row when (new.kind <> 'visit') execute function lw_quiet();

/* ---- Requests of people about their data: now also from a public page ---- */
alter table rp_requests drop constraint rp_requests_kind_check, drop constraint rp_requests_status_check;
alter table rp_requests add constraint rp_requests_kind_check check (kind in ('Copy', 'Deletion', 'Correction', 'Objection')), add constraint rp_requests_status_check check (status in ('Unconfirmed', 'Open', 'Done', 'Refused')),
  add column email text, add column phone text, add column details text, add column answer text, add column source text not null default 'By hand' check (source in ('By hand', 'Page')), add column law text not null default 'GDPR' check (law in ('GDPR', 'US state', 'HIPAA', 'Other')),
  add column checked_at timestamptz, add column checked_how text, add column longer boolean not null default false, add column lang text, add column told text, add column kept jsonb;
create policy work on rp_requests using (app_scope() = 'system');

/* ---- Logging in ---- */
alter table sessions add column how text not null default 'password' check (how in ('password', 'passkey', 'sso')), add column strong boolean not null default false, add column sso_id uuid, add column active_at timestamptz not null default now();
create table lw_sso (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, account_id uuid, kind text not null check (kind in ('oidc', 'saml')), name text not null, conf jsonb not null default '{}', secret_enc text, is_on boolean not null default false, enforce boolean not null default false, covers text not null default 'Team' check (covers in ('Team', 'Everyone')), two boolean not null default false,
  make boolean not null default true, role text not null default 'user' check (role in ('admin', 'staff', 'user')), only_assigned boolean not null default false, emergency uuid references users on delete set null, tested_at timestamptz, error text, updated_at timestamptz not null default now(), created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique nulls not distinct (agency_id, account_id));
create table lw_domains (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null references agencies on delete cascade, account_id uuid, domain text not null check (domain = lower(domain)), code text not null default encode(gen_random_bytes(16), 'hex'), ok_at timestamptz, checked_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique nulls not distinct (agency_id, account_id, domain));
do $$ declare t text; begin foreach t in array array['lw_sso', 'lw_domains'] loop
  execute format('alter table %I enable row level security', t);
  execute format($p$create policy login on %I using (app_scope() = 'auth')$p$, t);
  execute format($p$create policy work on %I for select using (app_scope() = 'system')$p$, t);
  execute format($p$create policy own on %I using (app_scope() = 'agency' and agency_id = app_agency())$p$, t);
  execute format($p$create policy mine on %I using (app_scope() = 'account' and agency_id = app_agency() and account_id = app_account())$p$, t);
  execute format('grant select, insert, update, delete on %I to nexus_app', t);
end loop; end $$;
create table lw_idents (sso_id uuid not null references lw_sso on delete cascade, sub text not null, user_id uuid not null references users on delete cascade, at timestamptz not null default now(), primary key (sso_id, sub));
create index on lw_idents (user_id);
/* A login that is on its way: started here, waiting for the answer of the other side. */
create table lw_flows (hash bytea primary key, sso_id uuid not null references lw_sso on delete cascade, host text not null, nonce text, proof text, req text, test boolean not null default false, done jsonb, expires_at timestamptz not null);
create index on lw_flows (expires_at);
/* People that the login provider looks after by SCIM. */
create table lw_scim (sso_id uuid not null references lw_sso on delete cascade, user_id uuid not null references users on delete cascade, external text, active boolean not null default true, created_at timestamptz not null default now(), primary key (sso_id, user_id));
create index on lw_scim (user_id);
create table lw_passkeys (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references users on delete cascade, host text not null, cred text not null unique, key bytea not null, counter bigint not null default 0, transports text[] not null default '{}', name text not null, synced boolean not null default false, created_at timestamptz not null default now(), used_at timestamptz);
create index on lw_passkeys (user_id);
create table lw_asks (hash bytea primary key, user_id uuid references users on delete cascade, host text not null, challenge text not null, expires_at timestamptz not null);
do $$ declare t text; begin foreach t in array array['lw_idents', 'lw_scim', 'lw_flows', 'lw_passkeys', 'lw_asks'] loop execute format('alter table %I enable row level security', t); execute format($p$create policy auth_only on %I using (app_scope() = 'auth')$p$, t); execute format('grant select, insert, update, delete on %I to nexus_app', t); end loop; end $$;

/** The single sign-on that somebody has to use here, or null. ac: for this sub-account. The owner for emergencies needs two-step login instead. */
create function lw_must(ag uuid, usr uuid, ac uuid) returns uuid language plpgsql stable security definer set search_path = public as $$
declare top boolean := exists (select 1 from memberships where user_id = usr and agency_id = ag and account_id is null); x lw_sso; begin
  if ac is not null and not top then select * into x from lw_sso where agency_id = ag and account_id = ac and is_on and enforce; if found then return x.id; end if; end if;
  select * into x from lw_sso where agency_id = ag and account_id is null and is_on and enforce and (top or covers = 'Everyone'); if not found then return null; end if;
  if x.emergency = usr and exists (select 1 from memberships m where m.user_id = usr and m.agency_id = ag and m.account_id is null and m.role = 'owner') and (exists (select 1 from user_secrets s where s.user_id = usr and s.totp_on)) then return null; end if;
  return x.id; end $$;
/** For the login itself: refused when every place this person can open here asks for single sign-on. */
create function lw_must_all(ag uuid, usr uuid) returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(lw_must(ag, usr, null), (select case when count(*) > 0 and count(*) = count(lw_must(ag, usr, m.account_id)) then min(lw_must(ag, usr, m.account_id)::text)::uuid end from memberships m where m.user_id = usr and m.agency_id = ag and not exists (select 1 from memberships t where t.user_id = usr and t.agency_id = ag and t.account_id is null))) $$;
/** Why somebody may not come in: null, 'two', 'ip' or 'sso'. The same rules as agency_gate(), and those of this file. */
create function lw_gate(ag uuid, usr uuid, who inet, ses uuid, ac uuid) returns text language plpgsql stable security definer set search_path = public as $$
declare s sessions; o jsonb; t boolean; m uuid; begin
  select * into s from sessions where id = ses; select value into o from agency_opts where agency_id = ag and key = 'security'; t := coalesce((select totp_on from user_secrets where user_id = usr), false);
  -- A login of one sub-account opens only that one, and it ends with its settings.
  if s.how = 'sso' and not exists (select 1 from lw_sso x where x.id = s.sso_id and x.is_on and x.agency_id = ag and (x.account_id is null or x.account_id = ac)) then return 'sso'; end if;
  m := lw_must(ag, usr, ac); if m is not null and s.sso_id is distinct from m then return 'sso'; end if;
  if not (case when s.how = 'sso' then coalesce(s.strong, false) else t or coalesce(s.strong, false) end) and (coalesce((o->>'two')::boolean, false) or case when ac is null then coalesce((select (value->>'force')::boolean from agency_opts where agency_id = ag and key = 'hipaa'), false) else coalesce((lw_hipaa(ac)->>'two')::boolean, false) end) then return 'two'; end if;
  if jsonb_array_length(coalesce(o->'ips', '[]')) > 0 and not exists (select 1 from jsonb_array_elements_text(o->'ips') x where who <<= x::inet)
    and not ((t or coalesce(s.strong, false)) and exists (select 1 from memberships where user_id = usr and agency_id = ag and account_id is null and role = 'owner')) then return 'ip'; end if;
  return null; end $$;
/** After how many quiet minutes somebody is logged out: the shortest time of the accounts with health data that they can open. */
create function lw_idle(usr uuid) returns int language sql stable security definer set search_path = public as $$
  select min((h->>'idle')::int) from (select lw_hipaa(a.id) as h from memberships m join accounts a on a.agency_id = m.agency_id and (m.account_id = a.id or (m.account_id is null and m.role <> 'staff')) where m.user_id = usr
    and (exists (select 1 from lw_set s where s.account_id = a.id and (s.doc#>>'{hipaa,on}')::boolean) or exists (select 1 from agency_opts o where o.agency_id = a.agency_id and o.key = 'hipaa' and (o.value->>'force')::boolean))) x where h is not null $$;
do $$ declare f text; begin foreach f in array array['lw_hipaa(uuid)', 'lw_agreed(uuid, text)', 'lw_seen(uuid, uuid, uuid, text, text, text, text, uuid, text, text)', 'lw_views_old()', 'lw_must(uuid, uuid, uuid)', 'lw_must_all(uuid, uuid)', 'lw_gate(uuid, uuid, inet, uuid, uuid)', 'lw_idle(uuid)', 'lw_emergency(uuid, uuid)', 'lw_may(uuid, uuid, text)', 'lw_new(uuid)'] loop
  execute format('revoke all on function %s from public', f); execute format('grant execute on function %s to nexus_app', f); end loop; end $$;
