/* Selling: online shops, blogs, webinars, events and restaurant orders. Money always runs through orders and payments of 006. */
/* part: which module looks after an order and writes the confirmation itself. on_site: paid at the counter or on delivery, so it is not a purchase that somebody left. */
alter table orders add column part text, add column on_site boolean not null default false;

/* An online shop. Products come from the list of products. */
create table sh_stores (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, slug text not null, about text, look jsonb not null default '{}', every_product boolean not null default true, sh_ids jsonb not null default '[]', -- the collections that are shown when not every product is
  seo_title text, seo_about text, terms text, on_site boolean not null default false, on_site_text text, ship_taxed boolean not null default true, reviews boolean not null default true, review_days int check (review_days between 1 and 90),
  remind boolean not null default false, remind_hours int not null default 3 check (remind_hours between 1 and 168), remind_subject text, remind_text text, is_on boolean not null default false, updated_at timestamptz not null default now(), deleted_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (agency_id, slug));
create index on sh_stores (account_id, created_at desc);
select tenant('sh_stores', true, true);
create table sh_collections (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, slug text not null, about text, picture text, position int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, slug));
select tenant('sh_collections');

/* What a product needs in a shop beyond the price: pictures, a longer text, the weight in grams, sizes and colours. */
create table sh_goods (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  product_id uuid not null, slug text not null, pictures jsonb not null default '[]', details text, options jsonb not null default '[]', was bigint check (was > 0), weight int not null default 0 check (weight >= 0), low int not null default 0, shown boolean not null default true, seo_title text, seo_about text, updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (product_id, account_id) references products (id, account_id) on delete cascade, unique (id, account_id), unique (product_id), unique (account_id, slug));
select tenant('sh_goods');

/* One size or colour. Without a price of its own it costs what the product costs. Without a number in stock there are always enough. */
create table sh_variants (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  product_id uuid not null, name text not null, picks jsonb not null default '[]', price bigint check (price >= 0), stock int check (stock >= 0), sku text, picture text, position int not null default 0, is_on boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (product_id, account_id) references products (id, account_id) on delete cascade, unique (id, account_id));
create index on sh_variants (product_id, position);
select tenant('sh_variants');
create table sh_in_collection (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  product_id uuid not null, collection_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (product_id, account_id) references products (id, account_id) on delete cascade, foreign key (collection_id, account_id) references sh_collections (id, account_id) on delete cascade, unique (product_id, collection_id));
create index on sh_in_collection (collection_id);
select tenant('sh_in_collection');

/* What sending costs. No country means everywhere. */
create table sh_rates (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  store_id uuid not null, name text not null, about text, countries jsonb not null default '[]', pickup boolean not null default false, price bigint not null default 0 check (price >= 0), min_total bigint, max_total bigint, min_weight int, max_weight int, position int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (store_id, account_id) references sh_stores (id, account_id) on delete cascade, unique (id, account_id));
create index on sh_rates (store_id, position);
select tenant('sh_rates');
create table sh_carts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  store_id uuid not null, contact_id uuid, order_id uuid, code text not null default replace(gen_random_uuid()::text, '-', '') unique, lines jsonb not null default '[]', name text, email text, phone text, address jsonb not null default '{}', coupon text, state text not null default 'Open' check (state in ('Open', 'Left', 'Ordered', 'Won back')), left_at timestamptz, mailed_at timestamptz, updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (store_id, account_id) references sh_stores (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (order_id, account_id) references orders (id, account_id) on delete set null (order_id), unique (id, account_id));
create index on sh_carts (store_id, updated_at desc);
create index on sh_carts (updated_at) where state in ('Open', 'Left');
create index on sh_carts (contact_id);
create index on sh_carts (order_id);
select tenant('sh_carts', true);

/* The part of an order that is about sending. Waiting: not paid yet. Problem: paid after the last one was sold to somebody else. */
create table sh_orders (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  store_id uuid, order_id uuid not null, contact_id uuid, state text not null default 'Waiting' check (state in ('Waiting', 'Paid', 'Problem', 'Packed', 'Sent', 'Returned', 'Cancelled')), ship jsonb not null default '{}', goods boolean not null default true, weight int not null default 0, carrier text, tracking text, track_url text, note text, packed_at timestamptz, sent_at timestamptz, returned_at timestamptz, told_at timestamptz, asked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (store_id, account_id) references sh_stores (id, account_id) on delete set null (store_id), foreign key (order_id, account_id) references orders (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id), unique (order_id));
create index on sh_orders (account_id, created_at desc);
create index on sh_orders (store_id);
create index on sh_orders (contact_id);
create index on sh_orders (created_at) where told_at is null;
create index on sh_orders (sent_at) where asked_at is null;
select tenant('sh_orders', true);

/* Stock that is set aside while somebody pays. It is taken from the stock at once and goes back when nobody pays in time. */
create table sh_holds (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  order_id uuid not null, product_id uuid not null, variant_id uuid, qty int not null check (qty > 0), state text not null default 'Held' check (state in ('Held', 'Taken', 'Free', 'Missing', 'Back')), until timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (order_id, account_id) references orders (id, account_id) on delete cascade, foreign key (product_id, account_id) references products (id, account_id) on delete cascade, foreign key (variant_id, account_id) references sh_variants (id, account_id) on delete cascade);
create index on sh_holds (order_id);
create index on sh_holds (until) where state = 'Held';
create index on sh_holds (product_id);
select tenant('sh_holds', true);

/* Only people who bought the product can write one. */
create table sh_reviews (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  product_id uuid not null, contact_id uuid, order_id uuid, name text not null, stars int not null check (stars between 1 and 5), body text not null default '', state text not null default 'Waiting' check (state in ('Waiting', 'Shown', 'Hidden')), answer text, answered_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (product_id, account_id) references products (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (order_id, account_id) references orders (id, account_id) on delete set null (order_id), unique (id, account_id), unique (order_id, product_id));
create index on sh_reviews (product_id) where state = 'Shown';
create index on sh_reviews (account_id, created_at desc);
create index on sh_reviews (contact_id);
select tenant('sh_reviews');

/* Blogs */
create table sh_blogs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, slug text not null, about text, look jsonb not null default '{}', seo_title text, seo_about text, is_on boolean not null default true, updated_at timestamptz not null default now(), deleted_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (agency_id, slug));
create index on sh_blogs (account_id);
select tenant('sh_blogs', false, true);
create table sh_authors (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, about text, picture text, user_id uuid references users on delete set null,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on sh_authors (account_id);
select tenant('sh_authors');
create table sh_topics (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  blog_id uuid not null, name text not null, slug text not null, about text, position int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (blog_id, account_id) references sh_blogs (id, account_id) on delete cascade, unique (id, account_id), unique (blog_id, slug));
select tenant('sh_topics');
create table sh_posts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  blog_id uuid not null, topic_id uuid, author_id uuid, title text not null, slug text not null, intro text, picture text, blocks jsonb not null default '[]', words int not null default 0, seo_title text, seo_about text, tags text[] not null default '{}', state text not null default 'Draft' check (state in ('Draft', 'Planned', 'Published')), publish_at timestamptz, views int not null default 0, updated_at timestamptz not null default now(), deleted_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (blog_id, account_id) references sh_blogs (id, account_id) on delete cascade, foreign key (topic_id, account_id) references sh_topics (id, account_id) on delete set null (topic_id), foreign key (author_id, account_id) references sh_authors (id, account_id) on delete set null (author_id), unique (id, account_id), unique (blog_id, slug));
create index on sh_posts (blog_id, publish_at desc);
create index on sh_posts (account_id, updated_at desc);
create index on sh_posts (publish_at) where state = 'Planned';
select tenant('sh_posts', true);

/* Webinars. recorded: a video plays at the fixed time, and the page says that it is a recording. */
create table sh_webinars (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, slug text not null, about text, picture text, kind text not null default 'Live' check (kind in ('Live', 'Recurring', 'On demand')), minutes int not null default 60 check (minutes between 5 and 600), recorded boolean not null default false, join_url text, video_url text, repeat jsonb not null default '{}', hosts jsonb not null default '[]', look jsonb not null default '{}',
  remind jsonb not null default '[24, 1]', remind_sms boolean not null default false, offer jsonb not null default '{}', questions boolean not null default true, replay_url text, replay_days int not null default 0 check (replay_days between 0 and 365), ask_phone boolean not null default false, seo_title text, seo_about text, is_on boolean not null default false, updated_at timestamptz not null default now(), deleted_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (agency_id, slug));
create index on sh_webinars (account_id, created_at desc);
create index on sh_webinars (id) where kind = 'Recurring' and is_on;
select tenant('sh_webinars', true, true);
create table sh_sessions (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  webinar_id uuid not null, starts_at timestamptz not null, ends_at timestamptz not null, off boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (webinar_id, account_id) references sh_webinars (id, account_id) on delete cascade, unique (id, account_id), unique (webinar_id, starts_at));
create index on sh_sessions (starts_at);
select tenant('sh_sessions', true);

/* Who registered. watched and furthest are seconds of the video. */
create table sh_guests (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  webinar_id uuid not null, session_id uuid, contact_id uuid, code text not null default replace(gen_random_uuid()::text, '-', '') unique, name text not null, email text, phone text, lang text, joined_at timestamptz, seen_at timestamptz, watched int not null default 0, furthest int not null default 0, clicked_at timestamptz, replay_at timestamptz, reminded jsonb not null default '[]', gone_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (webinar_id, account_id) references sh_webinars (id, account_id) on delete cascade, foreign key (session_id, account_id) references sh_sessions (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id), unique (webinar_id, session_id, contact_id));
create index on sh_guests (session_id);
create index on sh_guests (contact_id);
create index on sh_guests (webinar_id, created_at desc);
select tenant('sh_guests', true);
create table sh_questions (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  webinar_id uuid not null, guest_id uuid not null, body text not null, answer text, answered_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (webinar_id, account_id) references sh_webinars (id, account_id) on delete cascade, foreign key (guest_id, account_id) references sh_guests (id, account_id) on delete cascade);
create index on sh_questions (webinar_id, created_at desc);
create index on sh_questions (guest_id);
select tenant('sh_questions');

/* Events. taken counts seats that are sold or set aside. The checks make it impossible to sell more than there are. */
create table sh_events (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, slug text not null, about text, picture text, kind text not null default 'In person' check (kind in ('In person', 'Online', 'Both')), starts_at timestamptz not null, ends_at timestamptz not null, place text, address text, online_url text, capacity int check (capacity > 0), taken int not null default 0 check (taken >= 0), look jsonb not null default '{}', note text, waiting boolean not null default true, remind jsonb not null default '[24]', remind_sms boolean not null default false,
  seo_title text, seo_about text, state text not null default 'Draft' check (state in ('Draft', 'On sale', 'Closed', 'Cancelled')), give_back boolean not null default false, updated_at timestamptz not null default now(), deleted_at timestamptz, check (ends_at > starts_at), check (capacity is null or taken <= capacity),
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (agency_id, slug));
create index on sh_events (account_id, starts_at desc);
create index on sh_events (starts_at);
select tenant('sh_events', true, true);

/* The kinds of tickets of an event. */
create table sh_seats (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  event_id uuid not null, name text not null, about text, price bigint not null default 0 check (price >= 0), taxed boolean not null default true, quantity int check (quantity > 0), taken int not null default 0 check (taken >= 0), most int not null default 10 check (most between 1 and 50), opens_at timestamptz, closes_at timestamptz, position int not null default 0, is_on boolean not null default true, check (quantity is null or taken <= quantity),
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (event_id, account_id) references sh_events (id, account_id) on delete cascade, unique (id, account_id));
create index on sh_seats (event_id, position);
select tenant('sh_seats');
create table sh_tickets (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  event_id uuid not null, seat_id uuid not null, order_id uuid, contact_id uuid, name text not null, email text, code text not null unique, state text not null default 'Held' check (state in ('Held', 'Valid', 'Free', 'Missing', 'Refunded', 'Cancelled')), until timestamptz, checked_at timestamptz, checked_by uuid references users on delete set null, reminded jsonb not null default '[]', told_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (event_id, account_id) references sh_events (id, account_id) on delete cascade, foreign key (seat_id, account_id) references sh_seats (id, account_id) on delete cascade, foreign key (order_id, account_id) references orders (id, account_id) on delete set null (order_id), foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (id, account_id));
create index on sh_tickets (event_id, created_at);
create index on sh_tickets (order_id);
create index on sh_tickets (contact_id);
create index on sh_tickets (until) where state = 'Held';
create index on sh_tickets (created_at) where told_at is null and state in ('Valid', 'Missing');
select tenant('sh_tickets', true);
create table sh_waiting (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  event_id uuid not null, contact_id uuid, name text not null, email text not null, qty int not null default 1, told_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (event_id, account_id) references sh_events (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (event_id, email));
create index on sh_waiting (contact_id);
select tenant('sh_waiting', true);
create table sh_partners (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  event_id uuid not null, contact_id uuid, invoice_id uuid, kind text not null check (kind in ('Exhibitor', 'Sponsor')), name text not null, about text, level text, booth text, logo text, url text, fee bigint not null default 0 check (fee >= 0), shown boolean not null default true, position int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (event_id, account_id) references sh_events (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (invoice_id, account_id) references invoices (id, account_id) on delete set null (invoice_id));
create index on sh_partners (event_id, position);
create index on sh_partners (contact_id);
create index on sh_partners (invoice_id);
select tenant('sh_partners');

/* A restaurant with its opening hours. hours: day of the week (1 is Monday) to a list of [from, to]. */
create table sh_places (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  name text not null, slug text not null, about text, look jsonb not null default '{}', address text, phone text, hours jsonb not null default '{}', closed jsonb not null default '[]', lead int not null default 20 check (lead between 0 and 600), days_ahead int not null default 2 check (days_ahead between 0 and 30), pickup boolean not null default true, delivery boolean not null default false, at_table boolean not null default false, areas jsonb not null default '[]', pay_online boolean not null default false, pay_site boolean not null default true, tips boolean not null default false,
  paused_until timestamptz, book boolean not null default false, seats int not null default 20 check (seats between 1 and 2000), book_most int not null default 8 check (book_most between 1 and 100), book_minutes int not null default 90 check (book_minutes between 15 and 600), book_sure boolean not null default true, day_no int not null default 0, day_of date, seo_title text, seo_about text, is_on boolean not null default false, updated_at timestamptz not null default now(), deleted_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (agency_id, slug));
create index on sh_places (account_id);
select tenant('sh_places', true, true);
create table sh_tables (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  place_id uuid not null, name text not null, seats int not null default 2, code text not null default substr(replace(gen_random_uuid()::text, '-', ''), 1, 12), position int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (place_id, account_id) references sh_places (id, account_id) on delete cascade, unique (id, account_id), unique (code));
create index on sh_tables (place_id, position);
select tenant('sh_tables');

/* Part of a menu, such as lunch from 11:00 to 15:00. */
create table sh_sections (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  place_id uuid not null, name text not null, about text, days jsonb not null default '[]', from_at time, to_at time, position int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (place_id, account_id) references sh_places (id, account_id) on delete cascade, unique (id, account_id));
create index on sh_sections (place_id, position);
select tenant('sh_sections');

/* extras: groups of choices, each with least, most and items with a price. */
create table sh_dishes (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  place_id uuid not null, section_id uuid not null, name text not null, about text, picture text, price bigint not null check (price >= 0), taxed boolean not null default true, marks jsonb not null default '[]', allergens text, extras jsonb not null default '[]', is_on boolean not null default true, out_on date, position int not null default 0,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (place_id, account_id) references sh_places (id, account_id) on delete cascade, foreign key (section_id, account_id) references sh_sections (id, account_id) on delete cascade, unique (id, account_id));
create index on sh_dishes (place_id, position);
create index on sh_dishes (section_id);
select tenant('sh_dishes');
create table sh_food (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  place_id uuid, order_id uuid, contact_id uuid, table_id uuid, code text not null default replace(gen_random_uuid()::text, '-', '') unique, no int not null, day date not null, kind text not null check (kind in ('Pickup', 'Delivery', 'Table')), state text not null default 'New' check (state in ('Unpaid', 'New', 'In progress', 'Ready', 'Done', 'Cancelled')), name text not null, phone text, email text, address text, area text, note text, items jsonb not null default '[]', ready_at timestamptz not null, soon boolean not null default true, late boolean not null default false, times jsonb not null default '{}', told_at timestamptz, reason text,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (place_id, account_id) references sh_places (id, account_id) on delete set null (place_id), foreign key (order_id, account_id) references orders (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (table_id, account_id) references sh_tables (id, account_id) on delete set null (table_id), unique (id, account_id));
create index on sh_food (place_id, created_at desc);
create index on sh_food (place_id, ready_at) where state in ('New', 'In progress', 'Ready');
create index on sh_food (order_id);
create index on sh_food (contact_id);
create index on sh_food (created_at) where told_at is null;
create index on sh_food (table_id);
select tenant('sh_food', true);
create table sh_bookings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null,
  place_id uuid not null, contact_id uuid, table_id uuid, code text not null default replace(gen_random_uuid()::text, '-', '') unique, name text not null, phone text, email text, people int not null check (people > 0), at timestamptz not null, ends_at timestamptz not null, state text not null default 'New' check (state in ('New', 'Confirmed', 'Seated', 'Done', 'No-show', 'Cancelled')), note text, reminded_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (place_id, account_id) references sh_places (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (table_id, account_id) references sh_tables (id, account_id) on delete set null (table_id));
create index on sh_bookings (place_id, at);
create index on sh_bookings (contact_id);
create index on sh_bookings (table_id);
create index on sh_bookings (at) where reminded_at is null;
select tenant('sh_bookings', true);

/* Taking and giving back stock and seats. Each one locks the row, so two people can never get the last one. */
create function sh_take(p uuid, v uuid, n int) returns boolean language plpgsql as $$ begin
  if v is not null then perform 1 from sh_variants where id = v and stock is null; if found then return true; end if; update sh_variants set stock = stock - n where id = v and stock >= n; return found; end if;
  perform 1 from products where id = p and stock is null; if found then return true; end if; update products set stock = stock - n where id = p and stock >= n; return found;
end $$;
create function sh_give(p uuid, v uuid, n int) returns void language sql as $$
  update sh_variants set stock = stock + n where id = v and v is not null; update products set stock = stock + n where id = p and v is null $$;
create function sh_sit(s uuid, n int) returns boolean language plpgsql as $$ declare e uuid; begin
  select event_id into e from sh_seats where id = s; perform 1 from sh_events where id = e for update; perform 1 from sh_seats where id = s for update;
  if exists (select 1 from sh_events where id = e and capacity is not null and taken + n > capacity) or exists (select 1 from sh_seats where id = s and quantity is not null and taken + n > quantity) then return false; end if;
  update sh_events set taken = taken + n where id = e; update sh_seats set taken = taken + n where id = s; return true;
end $$;
create function sh_stand(s uuid, n int) returns void language plpgsql as $$ begin
  update sh_events set taken = greatest(0, taken - n) where id = (select event_id from sh_seats where id = s); update sh_seats set taken = greatest(0, taken - n) where id = s;
end $$;
/* Follows an order wherever its money comes from: online, by hand, free, late or given back. When it is paid, the payment itself takes the products from the stock, so what was set aside goes back one moment before. */
create function sh_order_moved() returns trigger language plpgsql security definer set search_path = public as $$
declare h record; ok boolean; bad boolean := false;
begin
  if new.part is null or new.status = old.status or current_setting('app.quiet', true) = 'on' then return null; end if;
  if new.status = 'Paid' then
    for h in select * from sh_holds where order_id = new.id and state in ('Held', 'Free', 'Back') order by product_id, variant_id for update loop
      ok := h.state = 'Held' or sh_take(h.product_id, h.variant_id, h.qty); bad := bad or not ok; update sh_holds set state = case when ok then 'Taken' else 'Missing' end where id = h.id;
      if old.status <> 'Refunded' then update products set stock = stock + h.qty where id = h.product_id; end if;
    end loop;
    for h in select * from sh_tickets where order_id = new.id and state in ('Held', 'Free', 'Refunded') order by seat_id, id for update loop
      ok := h.state = 'Held' or sh_sit(h.seat_id, 1); update sh_tickets set state = case when ok then 'Valid' else 'Missing' end, until = null where id = h.id;
    end loop;
    update sh_orders set state = case when bad then 'Problem' else 'Paid' end where order_id = new.id and state in ('Waiting', 'Cancelled');
    update sh_food set late = state = 'Cancelled' or ready_at < now(), state = case when state in ('Unpaid', 'Cancelled') then 'New' else state end where order_id = new.id;
    update sh_carts set state = case when left_at is null then 'Ordered' else 'Won back' end, updated_at = now() where order_id = new.id;
  elsif new.status in ('Left', 'Cancelled') then
    for h in update sh_holds set state = 'Free' where order_id = new.id and state = 'Held' returning * loop perform sh_give(h.product_id, h.variant_id, h.qty); end loop;
    for h in update sh_tickets set state = 'Free' where order_id = new.id and state = 'Held' returning * loop perform sh_stand(h.seat_id, 1); end loop;
    update sh_food set state = 'Cancelled' where order_id = new.id and state = 'Unpaid'; update sh_orders set state = 'Cancelled' where order_id = new.id and state = 'Waiting';
  elsif new.status = 'Refunded' then
    if exists (select 1 from sh_orders where order_id = new.id and state in ('Paid', 'Problem', 'Packed')) then
      for h in update sh_holds set state = 'Back' where order_id = new.id and state = 'Taken' returning * loop perform sh_give(h.product_id, h.variant_id, h.qty); end loop;
      update sh_orders set state = 'Cancelled' where order_id = new.id;
    end if;
    for h in update sh_tickets set state = 'Refunded' where order_id = new.id and state = 'Valid' returning * loop perform sh_stand(h.seat_id, 1); end loop;
    update sh_food set state = 'Cancelled' where order_id = new.id and state in ('New', 'In progress', 'Ready');
  end if; return null;
end $$;
create trigger shop after update of status on orders for each row execute function sh_order_moved();
/* Somebody marked the order as fulfilled in the list of all orders. */
create function sh_order_done() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if new.part = 'shop' and new.fulfilled_at is not null and old.fulfilled_at is null and coalesce(current_setting('app.quiet', true), '') <> 'on' then update sh_orders set state = 'Sent', sent_at = now() where order_id = new.id and goods and state in ('Paid', 'Packed'); end if; return null;
end $$;
create trigger shop_done after update of fulfilled_at on orders for each row execute function sh_order_done();
revoke all on function sh_take(uuid, uuid, int), sh_give(uuid, uuid, int), sh_sit(uuid, int), sh_stand(uuid, int), sh_order_moved(), sh_order_done() from public; grant execute on function sh_take(uuid, uuid, int), sh_give(uuid, uuid, int), sh_sit(uuid, int), sh_stand(uuid, int) to nexus_app;
