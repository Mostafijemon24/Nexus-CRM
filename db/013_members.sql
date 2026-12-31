-- Memberships: the login of customers, courses, communities, certificates, points and rewards, and the marketplace.

/* ---- The portal of an account. Without a row the usual settings count. data: portal, app and loyalty settings. ---- */
create table member_settings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null unique, slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,60}$'), data jsonb not null default '{}', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (agency_id, slug));

create table members (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null,
  status text not null default 'Invited' check (status in ('Invited', 'Active', 'Blocked')), shown_name text, -- how others see them in a community
  mail jsonb not null default '{}', first_at timestamptz, last_at timestamptz, invited_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (id, account_id), unique (account_id, contact_id));
create index on members (account_id, last_at desc nulls last);

/* Logins. None of this goes into a backup. */
create table member_passwords (
  member_id uuid primary key, agency_id uuid not null, account_id uuid not null, hash text not null, set_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (member_id, account_id) references members (id, account_id) on delete cascade);
create table member_sessions (
  token_hash bytea primary key, agency_id uuid not null, account_id uuid not null, member_id uuid not null, host text not null, agent text, created_at timestamptz not null default now(), seen_at timestamptz not null default now(), expires_at timestamptz not null default now() + interval '60 days',
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (member_id, account_id) references members (id, account_id) on delete cascade);
create index on member_sessions (member_id); create index on member_sessions (expires_at);
/* One request for a login. The same row is written for an address that nobody knows, so the answer is always the same. */
create table member_codes (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, email text not null, name text, code_hash bytea not null, link_hash bytea not null unique, want jsonb not null default '{}', known boolean not null default false, tries int not null default 0, used_at timestamptz, expires_at timestamptz not null default now() + interval '20 minutes', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on member_codes (expires_at);

/* ---- Certificates ---- */
create table cert_designs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, kind text not null default 'Certificate' check (kind in ('Certificate', 'Badge')), design jsonb not null default '{}', months int check (months between 1 and 120), is_on boolean not null default true, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));

/* ---- Courses ---- */
create table courses (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, slug text not null, access text not null default 'Free' check (access in ('Free', 'Paid', 'Private')),
  product_id uuid, refund_ends boolean not null default true, release text not null default 'All' check (release in ('All', 'Weekly', 'Own')), in_order boolean not null default false, cert_id uuid, comments boolean not null default true,
  data jsonb not null default '{}', is_on boolean not null default false, deleted_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (agency_id, slug),
  foreign key (product_id, account_id) references products (id, account_id) on delete set null (product_id), foreign key (cert_id, account_id) references cert_designs (id, account_id) on delete set null (cert_id));
create index on courses (account_id, created_at desc); create index on courses (product_id);
create table course_parts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, course_id uuid not null, name text not null, pos int not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (course_id, account_id) references courses (id, account_id) on delete cascade, unique (id, account_id));
create index on course_parts (course_id, pos);
/* The file itself lies on the disk under the name in "place". Two rows may share one file: a copy of a course does. */
create table course_files (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, type text not null, size bigint not null, place text not null check (place ~ '^[0-9a-f-]{36}$'), contact_id uuid, folder text not null default 'Course' check (folder in ('Course', 'Answer', 'Team', 'Member')), created_at timestamptz not null default now(), -- Team: shared with one customer, Member: sent by a customer
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (id, account_id), check ((folder = 'Course') = (contact_id is null)));
create index on course_files (place); create index on course_files (account_id); create index on course_files (contact_id) where contact_id is not null;
create table lessons (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, course_id uuid not null, part_id uuid not null, name text not null, kind text not null default 'Text' check (kind in ('Text', 'Video', 'Audio', 'Download', 'Quiz', 'Assignment')),
  file_id uuid, data jsonb not null default '{}', wait_days int not null default 0 check (wait_days between 0 and 3650), opens_on date, is_free boolean not null default false, pos int not null default 0, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (course_id, account_id) references courses (id, account_id) on delete cascade, foreign key (part_id, account_id) references course_parts (id, account_id) on delete cascade, foreign key (file_id, account_id) references course_files (id, account_id) on delete set null (file_id), unique (id, account_id));
create index on lessons (course_id, pos); create index on lessons (part_id); create index on lessons (file_id);
create table lesson_progress (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, course_id uuid not null, lesson_id uuid not null, contact_id uuid not null, state text not null default 'Open' check (state in ('Open', 'Waiting', 'Again', 'Done')), score int, tries int not null default 0, data jsonb not null default '{}', file_id uuid, done_at timestamptz, updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (course_id, account_id) references courses (id, account_id) on delete cascade, foreign key (lesson_id, account_id) references lessons (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (file_id, account_id) references course_files (id, account_id) on delete set null (file_id), unique (lesson_id, contact_id));
create index on lesson_progress (course_id, contact_id); create index on lesson_progress (contact_id); create index on lesson_progress (account_id, updated_at) where state = 'Waiting';
create table lesson_comments (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, course_id uuid not null, lesson_id uuid not null, contact_id uuid, user_id uuid references users on delete set null, body text not null, hidden boolean not null default false, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (course_id, account_id) references courses (id, account_id) on delete cascade, foreign key (lesson_id, account_id) references lessons (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on lesson_comments (lesson_id, created_at); create index on lesson_comments (course_id, created_at desc);

/* ---- Communities ---- */
create table communities (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, slug text not null, access text not null default 'Public' check (access in ('Public', 'Private', 'Paid')), product_id uuid, refund_ends boolean not null default true, leaderboard boolean not null default true,
  data jsonb not null default '{}', is_on boolean not null default true, deleted_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (product_id, account_id) references products (id, account_id) on delete set null (product_id), unique (id, account_id), unique (agency_id, slug));
create index on communities (account_id, created_at desc); create index on communities (product_id);
create table community_channels (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, community_id uuid not null, name text not null, team_only boolean not null default false, pos int not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (community_id, account_id) references communities (id, account_id) on delete cascade, unique (id, account_id));
create index on community_channels (community_id, pos);
create table community_posts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, community_id uuid not null, channel_id uuid not null, contact_id uuid, user_id uuid references users on delete set null, kind text not null default 'Post' check (kind in ('Post', 'Poll', 'Event')),
  body text not null, data jsonb not null default '{}', starts_at timestamptz, ends_at timestamptz, pinned boolean not null default false, hidden boolean not null default false, told_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (community_id, account_id) references communities (id, account_id) on delete cascade, foreign key (channel_id, account_id) references community_channels (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id));
create index on community_posts (community_id, created_at desc); create index on community_posts (created_at) where told_at is null; create index on community_posts (contact_id);
create table community_comments (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, post_id uuid not null, contact_id uuid, user_id uuid references users on delete set null, body text not null, hidden boolean not null default false, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (post_id, account_id) references community_posts (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id));
create index on community_comments (post_id, created_at); create index on community_comments (contact_id);
create table community_marks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, post_id uuid not null, comment_id uuid, contact_id uuid not null, kind text not null check (kind in ('Like', 'Vote', 'Going', 'Report')), value text not null default '', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (post_id, account_id) references community_posts (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (comment_id, account_id) references community_comments (id, account_id) on delete cascade, unique nulls not distinct (post_id, comment_id, contact_id, kind));
create index on community_marks (account_id, created_at) where kind = 'Report';

/* ---- Who may open what: one row for each person and course or community ---- */
create table member_access (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, course_id uuid, community_id uuid,
  status text not null default 'Active' check (status in ('Active', 'Waiting', 'Ended', 'Blocked')), source text not null default 'Hand' check (source in ('Hand', 'Free', 'Paid', 'Reward', 'Automation')), role text not null default 'Member' check (role in ('Member', 'Moderator')), mail text not null default 'Daily' check (mail in ('All', 'Daily', 'None')),
  order_id uuid, subscription_id uuid, ends_at timestamptz, started_at timestamptz not null default now(), done_at timestamptz, seen_at timestamptz, told_at timestamptz, digest_at timestamptz not null default now(), created_at timestamptz not null default now(), check ((course_id is null) <> (community_id is null)),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (course_id, account_id) references courses (id, account_id) on delete cascade, foreign key (community_id, account_id) references communities (id, account_id) on delete cascade, foreign key (order_id, account_id) references orders (id, account_id) on delete set null (order_id), foreign key (subscription_id, account_id) references subscriptions (id, account_id) on delete set null (subscription_id), unique (id, account_id), unique (course_id, contact_id), unique (community_id, contact_id));
create index on member_access (contact_id); create index on member_access (order_id); create index on member_access (subscription_id); create index on member_access (ends_at) where status = 'Active' and ends_at is not null; create index on member_access (created_at) where told_at is null;

create table certificates (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, cert_id uuid, course_id uuid, contact_id uuid, number text not null, name text not null, data jsonb not null default '{}', issued_at timestamptz not null default now(), ends_on date, revoked_at timestamptz, reason text,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (cert_id, account_id) references cert_designs (id, account_id) on delete set null (cert_id), foreign key (course_id, account_id) references courses (id, account_id) on delete set null (course_id), foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id), unique (agency_id, number));
create index on certificates (account_id, issued_at desc); create index on certificates (contact_id); create unique index on certificates (cert_id, course_id, contact_id) where course_id is not null and revoked_at is null;

/* ---- Points ---- */
create table loyalty_cards (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, balance bigint not null default 0 check (balance >= 0), total bigint not null default 0, tier text not null default '', tier_hand text, code text not null, from_id uuid, from_state text check (from_state in ('Waiting', 'Done')), is_on boolean not null default true, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (from_id, account_id) references contacts (id, account_id) on delete set null (from_id), unique (id, account_id), unique (account_id, contact_id), unique (agency_id, code));
create index on loyalty_cards (from_id); create index on loyalty_cards (account_id, total desc);
create table loyalty_moves (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, points bigint not null check (points <> 0), after bigint not null check (after >= 0), kind text not null, note text not null default '', key text not null, user_id uuid references users on delete set null, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (account_id, key));
create index on loyalty_moves (contact_id, at desc);
create table loyalty_rewards (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, about text not null default '', points bigint not null check (points > 0), kind text not null default 'Gift' check (kind in ('Gift', 'Percent', 'Amount', 'Course')), value bigint not null default 0 check (value >= 0), course_id uuid, stock int check (stock >= 0), days int not null default 90 check (days between 1 and 730), is_on boolean not null default true, created_at timestamptz not null default now(), check (kind <> 'Percent' or value between 1 and 100),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (course_id, account_id) references courses (id, account_id) on delete set null (course_id), unique (id, account_id));
create table loyalty_codes (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, reward_id uuid, coupon_id uuid, name text not null, points bigint not null, code text not null, status text not null default 'Open' check (status in ('Open', 'Used', 'Cancelled', 'Expired')), ends_at timestamptz not null, used_at timestamptz, user_id uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (reward_id, account_id) references loyalty_rewards (id, account_id) on delete set null (reward_id), foreign key (coupon_id) references coupons on delete set null, unique (account_id, code));
create index on loyalty_codes (contact_id, created_at desc); create index on loyalty_codes (ends_at) where status = 'Open';

/* ---- The marketplace: what is public here can be read from every account ---- */
create table market_listings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, course_id uuid, community_id uuid, name text not null, about text not null default '', topic text not null check (topic in ('Business', 'Health', 'Fitness', 'Food', 'Hobby')), business text not null default '', color int not null default 0, members int not null default 0, free boolean not null default true, price bigint not null default 0, currency text not null default 'USD', every int not null default 1, unit text, url text not null default '', wants boolean not null default true, live boolean not null default false,
  status text not null default 'Waiting' check (status in ('Waiting', 'Public', 'Refused')), note text not null default '', checked_at timestamptz, created_at timestamptz not null default now(), check ((course_id is null) <> (community_id is null)),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (course_id, account_id) references courses (id, account_id) on delete cascade, foreign key (community_id, account_id) references communities (id, account_id) on delete cascade, unique (id, account_id), unique (course_id), unique (community_id));
create index on market_listings (topic, members desc) where status = 'Public' and wants and live; create index on market_listings (agency_id) where status = 'Waiting';
/* Which offers a person of the team has joined, so that the button says so. */
create table market_joins (listing_id uuid not null references market_listings on delete cascade, user_id uuid not null references users on delete cascade, at timestamptz not null default now(), primary key (listing_id, user_id));

select tenant('member_settings', true, true), tenant('members', true, true), tenant('member_passwords'), tenant('member_sessions', true, true), tenant('member_codes', true, true), tenant('cert_designs'), tenant('courses', true, true), tenant('course_parts'), tenant('course_files', true), tenant('lessons'), tenant('lesson_progress'), tenant('lesson_comments'), tenant('communities', true, true), tenant('community_channels'), tenant('community_posts', true), tenant('community_comments'), tenant('community_marks'), tenant('member_access', true), tenant('certificates', true, true), tenant('loyalty_cards', true, true), tenant('loyalty_moves'), tenant('loyalty_rewards'), tenant('loyalty_codes', true), tenant('market_listings', true, true);
create policy open on market_listings for select using (app_scope() in ('agency', 'auth') and status = 'Public' and wants and live);
create policy verdict on market_listings for update using (app_scope() = 'agency' and agency_id = app_agency()) with check (app_scope() = 'agency' and agency_id = app_agency());
create policy above on market_listings using (app_scope() = 'platform');
alter table market_joins enable row level security;
create policy mine on market_joins using (app_scope() in ('account', 'agency'));
grant select, insert, delete on market_joins to nexus_app;
/* The ledger is only written by the function below. Nobody changes or deletes a line; a deleted contact only leaves it. */
revoke update, delete on loyalty_moves from nexus_app;

/* ---- Points: one line in the ledger and the new balance, together ---- */
create function loyalty_tier(rules jsonb, pts bigint) returns text language sql immutable as $$
  select coalesce((select t->>'name' from jsonb_array_elements(coalesce(rules->'tiers', '[]')) t where (t->>'from')::bigint <= pts order by (t->>'from')::bigint desc limit 1), '') $$;
create function loyalty_code() returns text language sql volatile as $$ select upper(substr(translate(replace(gen_random_uuid()::text, '-', ''), '01', 'xy'), 1, 8)) $$;
/** Returns the new balance, or null when this key was booked before. least: take what is there when it is not enough. */
create function loyalty_add(ag uuid, ac uuid, who uuid, pts bigint, k text, txt text, mark text, by_user uuid default null, take_less boolean default false) returns bigint language plpgsql security definer set search_path = public as $$
declare c loyalty_cards; n bigint := pts; r jsonb; t text; begin
  if app_scope() = 'account' and ac is distinct from app_account() then raise exception 'wrong account'; end if;
  if not exists (select 1 from contacts where id = who and account_id = ac) then return null; end if;
  insert into loyalty_cards (agency_id, account_id, contact_id, code) values (ag, ac, who, loyalty_code()) on conflict (account_id, contact_id) do nothing;
  select * into c from loyalty_cards where account_id = ac and contact_id = who for update;
  if exists (select 1 from loyalty_moves where account_id = ac and key = mark) then return null; end if;
  if take_less and c.balance + n < 0 then n := -c.balance; end if; if n = 0 then return c.balance; end if;
  if c.balance + n < 0 then raise exception 'not enough points' using errcode = 'P0001'; end if;
  insert into loyalty_moves (agency_id, account_id, contact_id, points, after, kind, note, key, user_id) values (ag, ac, who, n, c.balance + n, k, left(txt, 300), mark, by_user);
  select data->'loyalty' into r from member_settings where account_id = ac;
  -- What was spent still counts for the level. What was taken back does not.
  t := coalesce(c.tier_hand, loyalty_tier(r, c.total + case when k in ('Reward', 'Given back') then 0 else n end));
  update loyalty_cards set balance = balance + n, total = greatest(0, total + case when k in ('Reward', 'Given back') then 0 else n end), tier = t where id = c.id;
  if t <> c.tier and t <> '' and n > 0 then perform emit(ag, ac, 'loyalty_tier', who, jsonb_build_object('tier', t)); end if;
  return c.balance + n;
end $$;
/** The friend that somebody brought has paid or come: both get their points, once. */
create function loyalty_friend(ag uuid, ac uuid, who uuid) returns void language plpgsql security definer set search_path = public as $$
declare c loyalty_cards; r jsonb; begin
  select * into c from loyalty_cards where account_id = ac and contact_id = who and from_state = 'Waiting' for update; if not found or c.from_id is null then return; end if;
  select data->'loyalty' into r from member_settings where account_id = ac; update loyalty_cards set from_state = 'Done' where id = c.id;
  if coalesce((r->>'referrer')::bigint, 0) > 0 then perform loyalty_add(ag, ac, c.from_id, (r->>'referrer')::bigint, 'Referral', '', 'friend:' || who); end if;
  if coalesce((r->>'friend')::bigint, 0) > 0 then perform loyalty_add(ag, ac, who, (r->>'friend')::bigint, 'Welcome', '', 'welcome:' || who); end if;
end $$;
create function on_loyalty_pay() returns trigger language plpgsql security definer set search_path = public as $$
declare r jsonb; per numeric; unit int := case when new.currency in ('BIF','CLP','DJF','GNF','JPY','KMF','KRW','MGA','PYG','RWF','UGX','VND','VUV','XAF','XOF','XPF') then 1 when new.currency in ('BHD','JOD','KWD','OMR','TND') then 1000 else 100 end; was bigint; back bigint; begin
  if new.contact_id is null or current_setting('app.quiet', true) = 'on' then return null; end if; select data->'loyalty' into r from member_settings where account_id = new.account_id; if r is null or coalesce((r->>'on')::boolean, false) = false then return null; end if;
  per := coalesce((r->>'spent')::numeric, 0);
  if new.status = 'Paid' and (tg_op = 'INSERT' or old.status = 'Failed') and new.amount > 0 and new.provider <> 'Gift card' then
    if per > 0 and floor((new.amount - new.tip) * per / unit) > 0 then perform loyalty_add(new.agency_id, new.account_id, new.contact_id, floor((new.amount - new.tip) * per / unit)::bigint, 'Payment', '', 'pay:' || new.id); end if;
    perform loyalty_friend(new.agency_id, new.account_id, new.contact_id);
  elsif tg_op = 'UPDATE' and new.refunded > old.refunded then
    select points into was from loyalty_moves where account_id = new.account_id and key = 'pay:' || new.id;
    if was is not null then back := floor(was * new.refunded / new.amount::numeric) - floor(was * old.refunded / new.amount::numeric); if back > 0 then perform loyalty_add(new.agency_id, new.account_id, new.contact_id, -back, 'Refund', '', 'refund:' || new.id || ':' || new.refunded, null, true); end if; end if;
  end if; return null;
end $$;
create trigger loyalty_pay after insert or update of status, refunded on payments for each row execute function on_loyalty_pay();
create function on_loyalty_visit() returns trigger language plpgsql security definer set search_path = public as $$
declare r jsonb; begin
  if new.status <> 'Showed' or new.contact_id is null or (tg_op = 'UPDATE' and old.status = 'Showed') or current_setting('app.quiet', true) = 'on' then return null; end if; select data->'loyalty' into r from member_settings where account_id = new.account_id;
  if r is null or coalesce((r->>'on')::boolean, false) = false then return null; end if;
  if coalesce((r->>'visit')::bigint, 0) > 0 then perform loyalty_add(new.agency_id, new.account_id, new.contact_id, (r->>'visit')::bigint, 'Visit', '', 'visit:' || new.id); end if; perform loyalty_friend(new.agency_id, new.account_id, new.contact_id); return null;
end $$;
create trigger loyalty_visit after insert or update of status on appointments for each row execute function on_loyalty_visit();

/* ---- What was bought opens by itself, and closes when the money goes back or the subscription ends ---- */
create function member_open(ag uuid, ac uuid, who uuid, course uuid, comm uuid, src text, ord uuid default null, sub uuid default null) returns void language plpgsql security definer set search_path = public as $$ begin
  if app_scope() = 'account' and ac is distinct from app_account() then raise exception 'wrong account'; end if;
  insert into members (agency_id, account_id, contact_id) values (ag, ac, who) on conflict do nothing;
  if course is not null then insert into member_access as a (agency_id, account_id, contact_id, course_id, source, order_id, subscription_id) values (ag, ac, who, course, src, ord, sub) on conflict (course_id, contact_id) do update set status = 'Active', source = src, order_id = ord, subscription_id = sub, ends_at = null, told_at = null, started_at = case when a.status = 'Active' then a.started_at else now() end where a.status <> 'Blocked' and (a.status <> 'Active' or a.source = 'Paid');
  else insert into member_access as a (agency_id, account_id, contact_id, community_id, source, order_id, subscription_id) values (ag, ac, who, comm, src, ord, sub) on conflict (community_id, contact_id) do update set status = 'Active', source = src, order_id = ord, subscription_id = sub, ends_at = null, told_at = null where a.status <> 'Blocked' and (a.status <> 'Active' or a.source = 'Paid'); end if;
end $$;
create function on_member_order() returns trigger language plpgsql security definer set search_path = public as $$
declare ids text[]; s record; begin
  if current_setting('app.quiet', true) = 'on' or new.contact_id is null then return null; end if;
  if new.status = 'Paid' and (tg_op = 'INSERT' or old.status is distinct from 'Paid') then
    ids := array(select i->>'product' from jsonb_array_elements(new.items) i where i->>'product' is not null); if cardinality(ids) = 0 then return null; end if; select id into s from subscriptions where order_id = new.id limit 1;
    perform member_open(new.agency_id, new.account_id, new.contact_id, id, null, 'Paid', new.id, s.id) from courses where account_id = new.account_id and product_id::text = any(ids) and deleted_at is null;
    perform member_open(new.agency_id, new.account_id, new.contact_id, null, id, 'Paid', new.id, s.id) from communities where account_id = new.account_id and product_id::text = any(ids) and deleted_at is null;
  elsif tg_op = 'UPDATE' and new.status = 'Refunded' and old.status is distinct from 'Refunded' then
    update member_access a set status = 'Ended' where a.order_id = new.id and a.source = 'Paid' and a.status = 'Active' and coalesce((select refund_ends from courses where id = a.course_id), (select refund_ends from communities where id = a.community_id), true);
  end if; return null;
end $$;
create trigger member_order after insert or update of status on orders for each row execute function on_member_order();
create function on_member_sub() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if current_setting('app.quiet', true) = 'on' then return null; end if;
  if new.order_id is not null then update member_access set subscription_id = new.id where order_id = new.order_id and source = 'Paid' and subscription_id is distinct from new.id; end if;
  if new.status in ('Cancelled', 'Paused') then update member_access set status = 'Ended' where subscription_id = new.id and source = 'Paid' and status = 'Active';
  elsif tg_op = 'UPDATE' and old.status in ('Cancelled', 'Paused') then update member_access set status = 'Active' where subscription_id = new.id and source = 'Paid' and status = 'Ended'; end if; return null;
end $$;
create trigger member_sub after insert or update of status, order_id on subscriptions for each row execute function on_member_sub();

/* ---- What automations hear ---- */
create function on_member_access() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if new.status = 'Active' and (tg_op = 'INSERT' or old.status <> 'Active') then perform emit(new.agency_id, new.account_id, case when new.course_id is null then 'group_joined' else 'course_open' end, new.contact_id, jsonb_build_object('course', new.course_id, 'group', new.community_id)); end if;
  if tg_op = 'UPDATE' and new.done_at is not null and old.done_at is null and new.course_id is not null then perform emit(new.agency_id, new.account_id, 'course_done', new.contact_id, jsonb_build_object('course', new.course_id)); end if; return null;
end $$;
create trigger member_said after insert or update of status, done_at on member_access for each row execute function on_member_access();

revoke all on function loyalty_tier(jsonb, bigint), loyalty_code(), loyalty_add(uuid, uuid, uuid, bigint, text, text, text, uuid, boolean), loyalty_friend(uuid, uuid, uuid), on_loyalty_pay(), on_loyalty_visit(), member_open(uuid, uuid, uuid, uuid, uuid, text, uuid, uuid), on_member_order(), on_member_sub(), on_member_access() from public;
grant execute on function loyalty_tier(jsonb, bigint), loyalty_code(), loyalty_add(uuid, uuid, uuid, bigint, text, text, text, uuid, boolean), member_open(uuid, uuid, uuid, uuid, uuid, text, uuid, uuid) to nexus_app;
