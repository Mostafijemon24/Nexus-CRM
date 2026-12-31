-- Marketing and reputation: social posts, ads, search, finding businesses, campaign links, partners, reviews.

/* Settings of these screens, one row for each account. The two slugs are public addresses. */
create table grow_settings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null unique, review_slug text, partner_slug text,
  social jsonb not null default '{}', ads jsonb not null default '{}', seo jsonb not null default '{}', reviews jsonb not null default '{}', program jsonb not null default '{}', facts jsonb not null default '{}', gbp jsonb not null default '{}', picks jsonb not null default '{}',
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (agency_id, review_slug), unique (agency_id, partner_slug));

/* ---- Social posts ---- */
create table social_media (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, type text not null check (type in ('image/png', 'image/jpeg', 'video/mp4')), size int not null, sha bytea not null, data bytea not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, sha));
create table social_posts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, text text not null default '', texts jsonb not null default '{}', title text, link text, first_comment text, networks text[] not null default '{}', media uuid[] not null default '{}', extra jsonb not null default '{}',
  at timestamptz, repeat text not null default 'No' check (repeat in ('No', 'Weekly', 'Evergreen')), status text not null default 'Draft' check (status in ('Draft', 'Needs approval', 'Scheduled', 'Publishing', 'Published', 'Partly published', 'Failed')), again boolean not null default false,
  created_by uuid references users on delete set null, approved_by uuid references users on delete set null, approved_at timestamptz, deleted_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on social_posts (account_id, at) where deleted_at is null; create index on social_posts (at) where status = 'Scheduled' and deleted_at is null;
/* One row for each network. Working: a request may be on its way, so it is never sent again without a person who looked. */
create table social_targets (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, post_id uuid not null, network text not null, status text not null default 'Waiting' check (status in ('Waiting', 'Working', 'Processing', 'Published', 'Failed')), tries int not null default 0, next_at timestamptz, started_at timestamptz, state jsonb not null default '{}',
  error text, unsure boolean not null default false, remote_id text, url text, published_at timestamptz, stats jsonb not null default '{}', stats_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (post_id, account_id) references social_posts (id, account_id) on delete cascade, unique (id, account_id), unique (post_id, network));
create index on social_targets (status) where status in ('Waiting', 'Working', 'Processing'); create index on social_targets (account_id, published_at);
create table social_comments (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, target_id uuid not null, ext_id text not null, name text not null default '', text text not null default '', at timestamptz not null, reply text, replied_at timestamptz, done boolean not null default false,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (target_id, account_id) references social_targets (id, account_id) on delete cascade, unique (target_id, ext_id));
create index on social_comments (account_id, at desc) where not done;

/* ---- Ads ---- */
create table ad_campaigns (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, provider text not null check (provider in ('google', 'meta', 'linkedin')), ext_account text not null, ext_id text not null, name text not null, goal text, status text not null default 'Paused' check (status in ('Active', 'Paused', 'Ended')),
  budget bigint, budget_ref text, currency text not null default 'USD', draft jsonb not null default '{}', synced_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, provider, ext_id));
/* The numbers of one day. Money in the smallest unit of the currency. Reports read this table. */
create table ad_days (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, provider text not null, campaign_id uuid, ext_id text not null, name text not null, day date not null, spend bigint not null default 0, currency text not null, impressions bigint not null default 0, clicks bigint not null default 0, leads numeric(14, 2) not null default 0, value bigint not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (campaign_id, account_id) references ad_campaigns (id, account_id) on delete set null (campaign_id), unique (account_id, provider, ext_id, day));
create index on ad_days (account_id, day);

/* ---- Websites and search ---- */
create table prospects (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, city text, address text, website text, phone text, email text, place_id text, rating numeric(2, 1), reviews int, score int, checked_at timestamptz, status text not null default 'New' check (status in ('New', 'Sent', 'Replied', 'Client', 'No')), sent_at timestamptz, note text, contact_id uuid, source text not null default 'List', created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id), unique (account_id, place_id));
create index on prospects (account_id, created_at desc); create index on prospects (contact_id) where contact_id is not null;
create table site_checks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, prospect_id uuid, url text not null, code text not null default replace(gen_random_uuid()::text, '-', '') unique, status text not null default 'Waiting' check (status in ('Waiting', 'Running', 'Done', 'Failed')), score int, issues int, pages int, ms int, result jsonb not null default '{}', error text, started_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (prospect_id, account_id) references prospects (id, account_id) on delete cascade);
create index on site_checks (account_id, created_at desc); create index on site_checks (status) where status in ('Waiting', 'Running');
create table seo_keywords (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, page text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, name));
create table seo_ranks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, keyword_id uuid not null, day date not null, position numeric(6, 1) not null, clicks int not null default 0, impressions int not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (keyword_id, account_id) references seo_keywords (id, account_id) on delete cascade, unique (keyword_id, day));
create table seo_answers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, keyword_id uuid not null, named boolean not null, answer text not null, sources jsonb not null default '[]', at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (keyword_id, account_id) references seo_keywords (id, account_id) on delete cascade);
create index on seo_answers (keyword_id, at desc);

/* ---- Partners ---- */
create table partner_campaigns (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, url text not null, rate int check (rate between 0 and 9000), is_on boolean not null default true, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create table partners (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, email text not null check (email = lower(email)), phone text, code text not null check (code ~ '^[a-z0-9-]{3,60}$'), contact_id uuid, coupon_id uuid, campaign_id uuid, parent_id uuid, rate int check (rate between 0 and 9000), status text not null default 'Pending' check (status in ('Pending', 'Active', 'Blocked')), pay_to text, terms_at timestamptz, terms text, lang text not null default 'en', epoch int not null default 0, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (coupon_id) references coupons (id) on delete set null, foreign key (campaign_id, account_id) references partner_campaigns (id, account_id) on delete set null (campaign_id), unique (id, account_id), foreign key (parent_id, account_id) references partners (id, account_id) on delete set null (parent_id), unique (account_id, email), unique (agency_id, code), check (parent_id is distinct from id));
create index on partners (contact_id) where contact_id is not null; create index on partners (coupon_id) where coupon_id is not null; create index on partners (parent_id) where parent_id is not null;
create table partner_payouts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, partner_id uuid, name text not null, amount bigint not null check (amount > 0), currency text not null, note text, user_id uuid references users on delete set null, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (partner_id, account_id) references partners (id, account_id) on delete set null (partner_id), unique (id, account_id));
/* What a partner earned with a payment. back: taken back after it was already paid out. */
create table commissions (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, partner_id uuid, payment_id uuid, contact_id uuid, level int not null default 1 check (level between 1 and 3), rate int not null, base bigint not null, amount bigint not null, currency text not null, back boolean not null default false, status text not null default 'Waiting' check (status in ('Waiting', 'Check', 'Approved', 'Paid', 'Cancelled')), reason text, ready_at timestamptz not null, payout_id uuid, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (partner_id, account_id) references partners (id, account_id) on delete set null (partner_id), foreign key (payment_id, account_id) references payments (id, account_id) on delete set null (payment_id), foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (payout_id, account_id) references partner_payouts (id, account_id) on delete set null (payout_id));
create unique index on commissions (payment_id, partner_id, level) where not back; create index on commissions (partner_id, created_at desc); create index on commissions (status, ready_at) where status = 'Waiting'; create index on commissions (account_id, created_at desc);
create table partner_media (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, text text, asset_id uuid references assets on delete cascade, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);

/* ---- Campaign links ---- */
create table camp_links (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, code text not null check (code ~ '^[a-z0-9-]{3,60}$'), url text not null, source text not null, medium text not null, campaign text not null, content text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (agency_id, code));
create index on camp_links (account_id, created_at desc);
/* Clicks on short links. who: a hash that changes every day, so nobody can be followed with it. */
create table go_clicks (
  id bigint generated always as identity primary key, agency_id uuid not null, account_id uuid not null, link_id uuid, partner_id uuid, who bytea not null, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (link_id, account_id) references camp_links (id, account_id) on delete cascade, foreign key (partner_id, account_id) references partners (id, account_id) on delete cascade);
create index on go_clicks (link_id) where link_id is not null; create index on go_clicks (partner_id, at) where partner_id is not null; create index on go_clicks (account_id);
/* Where a contact came from, each time they sent a form, booked or paid. */
create table arrivals (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, link_id uuid, partner_id uuid, source text, medium text, campaign text, content text, click text, page text, who bytea, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (link_id, account_id) references camp_links (id, account_id) on delete set null (link_id), foreign key (partner_id, account_id) references partners (id, account_id) on delete set null (partner_id));
create index on arrivals (contact_id, at desc); create index on arrivals (link_id) where link_id is not null; create index on arrivals (account_id, at desc);
/* Payments that the background program still has to look at for commissions. */
create table grow_todo (
  id bigint generated always as identity primary key, agency_id uuid not null, account_id uuid not null, payment_id uuid not null unique, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (payment_id, account_id) references payments (id, account_id) on delete cascade);
create function grow_payment() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status <> 'Failed' and exists (select 1 from partners where account_id = new.account_id) then insert into grow_todo (agency_id, account_id, payment_id) values (new.agency_id, new.account_id, new.id) on conflict (payment_id) do update set at = clock_timestamp(); end if; return null;
end $$;
create trigger grow after insert or update of status, refunded on payments for each row execute function grow_payment();

/* ---- Reputation ---- */
create table review_requests (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, channel text not null check (channel in ('SMS', 'Email', 'Link')), message text not null, video boolean not null default false, question text, code text not null default replace(gen_random_uuid()::text, '-', '') unique, status text not null default 'Waiting' check (status in ('Waiting', 'Sent', 'Viewed', 'Completed', 'Failed')), error text, send_at timestamptz not null default now(), sent_at timestamptz, remind_at timestamptz, reminded_at timestamptz, viewed_at timestamptz, done_at timestamptz, result text, auto text, created_by uuid references users on delete set null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (id, account_id));
create index on review_requests (account_id, created_at desc); create index on review_requests (contact_id); create index on review_requests (send_at) where status = 'Waiting'; create index on review_requests (remind_at) where remind_at is not null; create unique index on review_requests (account_id, auto) where auto is not null;
create table reviews (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, site text not null check (site in ('Google', 'Facebook', 'Own')), ext_id text, reply_ref text, name text not null, stars int check (stars between 1 and 5), good boolean, text text not null default '', lang text, at timestamptz not null, contact_id uuid, request_id uuid, show boolean not null default true, may_show boolean not null default false,
  mood text check (mood in ('Positive', 'Neutral', 'Negative')), topics text[] not null default '{}', read_at timestamptz, reply text, reply_at timestamptz, auto_at timestamptz, auto_error text, told boolean not null default false, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (request_id, account_id) references review_requests (id, account_id) on delete set null (request_id), unique (account_id, site, ext_id));
create index on reviews (account_id, at desc); create index on reviews (contact_id) where contact_id is not null; create index on reviews (auto_at) where auto_at is not null; create index on reviews (created_at) where not told;
create table video_reviews (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, request_id uuid, name text not null, question text, consent text not null, consent_at timestamptz not null default now(), type text not null check (type in ('video/mp4', 'video/webm', 'video/quicktime')), size int not null, seconds int, data bytea not null, status text not null default 'New' check (status in ('New', 'Approved', 'Hidden')), key text not null default replace(gen_random_uuid()::text, '-', '') unique, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (request_id, account_id) references review_requests (id, account_id) on delete set null (request_id));
create index on video_reviews (account_id, created_at desc);
create table review_widgets (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, key text not null default replace(gen_random_uuid()::text, '-', '') unique, layout text not null default 'Grid' check (layout in ('Carousel', 'Grid', 'List', 'Badge')), min_stars int not null default 1 check (min_stars between 1 and 5), min_text int not null default 0, most int not null default 12 check (most between 1 and 50), color text not null default '#2f5bff', dark boolean not null default false, videos boolean not null default false, views int not null default 0, is_on boolean not null default true, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create table listings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, url text, found jsonb not null default '{}', checked_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, name));
create table gbp_days (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, day date not null, views int not null default 0, calls int not null default 0, directions int not null default 0, website int not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, day));
create table competitors (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, place_id text not null, address text, map text, error text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, place_id));
create table competitor_days (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, competitor_id uuid not null, day date not null, rating numeric(2, 1), reviews int not null default 0,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (competitor_id, account_id) references competitors (id, account_id) on delete cascade, unique (competitor_id, day));

select tenant('grow_settings', true, true), tenant('social_media', false, true), tenant('social_posts', true), tenant('social_targets', true), tenant('social_comments'), tenant('ad_campaigns'), tenant('ad_days'), tenant('prospects', true), tenant('site_checks', true, true), tenant('seo_keywords', true), tenant('seo_ranks'), tenant('seo_answers'),
  tenant('partner_campaigns'), tenant('partners', true, true), tenant('partner_payouts'), tenant('commissions', true), tenant('partner_media'), tenant('camp_links', false, true), tenant('go_clicks'), tenant('arrivals'), tenant('grow_todo', true),
  tenant('review_requests', true, true), tenant('reviews', true), tenant('video_reviews', false, true), tenant('review_widgets', false, true), tenant('listings'), tenant('gbp_days'), tenant('competitors', true), tenant('competitor_days');
