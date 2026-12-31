-- Facebook and Instagram: posts with comments, rules for comments, and what forms in ads are made into.

/* is_out: written by the page itself. gone: deleted there. how: how we heard of it. */
alter table post_comments add column is_out boolean not null default false, add column gone boolean not null default false, add column edited boolean not null default false, add column pic boolean not null default false, add column live boolean not null default false,
  add column owner_id uuid references users on delete set null, add column user_id uuid references users on delete set null, add column auto text, add column dm_id uuid, add column how text not null default 'News' check (how in ('News', 'Poll', 'Import', 'Ours')),
  add foreign key (dm_id) references messages on delete set null;
create index on post_comments (account_id, post, at); create index on post_comments (account_id, parent) where parent is not null; create index on post_comments (account_id) where not (done or is_out or gone or hidden); create index on post_comments (dm_id) where dm_id is not null;

/* The posts, Reels and ads under which people write. pic: the address of the picture at Meta; it changes, so it is only used to fetch the picture. */
create table net_posts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, channel text not null check (channel in ('Facebook', 'Instagram')), ours text not null, ext_id text not null, text text not null default '', pic text, url text, ad text, ad_name text, at timestamptz, seen_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, ext_id));
create index on net_posts (account_id, at desc);

/* What happens by itself with a new comment. words: one of them must be in it; empty means every comment. posts: numbers of posts at Meta; empty means all. */
create table comment_rules (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, name text not null, is_on boolean not null default true, channel text check (channel in ('Facebook', 'Instagram')), posts text[] not null default '{}', words text[] not null default '{}',
  hide boolean not null default false, likes boolean not null default false, finish boolean not null default true, answers text[] not null default '{}', dm text, dm_link jsonb, tag text, position double precision not null default 0, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
/* Once for each person under each post. The unique key decides when two comments arrive at the same moment. */
create table comment_hits (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, rule_id uuid not null, comment_id uuid, person text not null, post text not null, note text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (rule_id, account_id) references comment_rules (id, account_id) on delete cascade, unique (rule_id, person, post));
alter table post_comments add unique (id, account_id); alter table comment_hits add foreign key (comment_id, account_id) references post_comments (id, account_id) on delete set null (comment_id);
create index on comment_hits (comment_id) where comment_id is not null; create index on comment_hits (account_id, at desc);

/* What has to be done at Meta with a comment: written down first, done a moment later. */
create table comment_acts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, comment_id uuid not null, what text not null check (what in ('answer', 'hide', 'show', 'like', 'unlike', 'delete')), text text, user_id uuid references users on delete set null, auto text,
  status text not null default 'Waiting' check (status in ('Waiting', 'Working', 'Done', 'Failed')), tries int not null default 0, next_at timestamptz not null default now(), error text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (comment_id, account_id) references post_comments (id, account_id) on delete cascade);
create index on comment_acts (next_at) where status in ('Waiting', 'Working'); create index on comment_acts (comment_id);

/* map: question of the form -> field of the contact. checks: the boxes for consent: [{"key", "text", "what"}]. polled_at: up to when we have asked Meta ourselves. */
alter table lead_forms add column owner_id uuid references users on delete set null, add column stage_id uuid, add column value numeric(14, 2) not null default 0, add column checks jsonb not null default '[]', add column note boolean not null default true, add column tell boolean not null default true, add column polled_at timestamptz, add column tried_at timestamptz, add column error text, add column test_id text, add column mapped boolean not null default false,
  add foreign key (stage_id) references stages on delete set null;
create index on lead_forms (stage_id) where stage_id is not null;
alter table leads add column channel text not null default 'Facebook', add column ad_id text, add column campaign_id text, add column checks jsonb not null default '[]', add column fresh boolean not null default false, add column test boolean not null default false, add column how text not null default 'News' check (how in ('News', 'Poll', 'Import')), add column deal_id uuid,
  add foreign key (deal_id) references deals on delete set null;
create index on leads (form_id, at desc); create index on leads (deal_id) where deal_id is not null; create index on leads (account_id, ad_id) where ad_id is not null;

select tenant('net_posts', true), tenant('comment_rules', true), tenant('comment_hits', true), tenant('comment_acts', true);
