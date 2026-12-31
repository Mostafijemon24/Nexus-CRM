/* Ads, results sent back to ad networks, audiences, directories and messages on TikTok. */

/* Adds one more allowed word to a check, and keeps what other parts of the program allow. */
do $$ declare x record; d text; begin
  for x in select * from (values ('channels', 'channels_kind_check', 'tiktok'), ('messages', 'messages_channel_check', 'TikTok'), ('ai_talks', 'ai_talks_channel_check', 'TikTok'), ('net_people', 'net_people_channel_check', 'TikTok'), ('ad_campaigns', 'ad_campaigns_provider_check', 'tiktok'), ('rp_consents', 'rp_consents_what_check', 'Ads')) v (t, c, w) loop
    select pg_get_constraintdef(oid) into strict d from pg_constraint where conname = x.c and conrelid = x.t::regclass; if d not like '%ARRAY[%' then raise exception 'check % has another shape', x.c; end if;
    execute format('alter table %I drop constraint %I, add constraint %I %s', x.t, x.c, x.c, regexp_replace(d, 'ARRAY\[', 'ARRAY[' || quote_literal(x.w) || '::text, '));
  end loop;
end $$;
/* TikTok answers go to a conversation, not to a person. */
alter table net_people add column talk text;
/* Lead forms of LinkedIn stand beside those of Facebook. page is the ad account there. */
alter table lead_forms add column net text not null default 'Facebook' check (net in ('Facebook', 'LinkedIn'));

/* share: who may be sent to ad networks. Empty: nobody has decided yet, so nothing is sent. place: the address in parts, for directories. */
create table ax_settings (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null unique, share text check (share in ('asked', 'all')), yes_tag text, place jsonb not null default '{}',
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
/* What one person said about being passed on to ad networks. */
create table ax_people (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null unique, may boolean not null, how text not null, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
/* The number of the click on an ad, as the network put it into the address of the page. */
create table ax_clicks (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, kind text not null check (kind in ('gclid', 'gbraid', 'wbraid', 'fbc', 'fbp', 'li_fat_id', 'ttclid')), value text not null, page text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (contact_id, kind, value));

alter table stages add unique (id, account_id);
/* Which happening is reported to which conversion at which network. */
create table ax_rules (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, net text not null check (net in ('google', 'meta', 'linkedin', 'tiktok')), ext_account text not null, target text not null, target_name text not null, source text not null default 'web' check (source in ('web', 'offline', 'crm')), event text not null check (event in ('lead', 'booked', 'showed', 'stage', 'won', 'paid')), stage_id uuid, name text not null default '', worth text not null default 'real' check (worth in ('real', 'fixed', 'none')), value bigint, currency text, is_on boolean not null default true, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), foreign key (stage_id, account_id) references stages (id, account_id) on delete cascade);
create index on ax_rules (account_id, event) where is_on; create index on ax_rules (stage_id) where stage_id is not null;
/* What was reported or could not be. subject says what it is about, so the same thing is never reported twice. */
create table ax_sends (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, rule_id uuid, contact_id uuid, net text not null, target text not null, target_name text not null, event text not null, name text not null default '', subject text not null, at timestamptz not null default now(), value bigint, currency text, status text not null default 'Waiting' check (status in ('Waiting', 'Sending', 'Sent', 'Skipped', 'Failed')), why text, used text[] not null default '{}', tries int not null default 0, next_at timestamptz not null default now(), request text, checked_at timestamptz, sent_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (rule_id, account_id) references ax_rules (id, account_id) on delete set null (rule_id), foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (account_id, net, target, event, subject));
create index on ax_sends (account_id, created_at desc); create index on ax_sends (next_at) where status in ('Waiting', 'Sending'); create index on ax_sends (contact_id) where contact_id is not null; create index on ax_sends (sent_at) where request is not null and checked_at is null;

/* Groups of people at an ad network that follow the contacts here. filter: the same as in the list of contacts. */
create table ax_audiences (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, net text not null check (net in ('google', 'meta', 'linkedin')), ext_account text not null, ext_id text, name text not null, filter jsonb not null default '{}', is_on boolean not null default true, status text not null default 'Waiting' check (status in ('Waiting', 'Up to date', 'Failed')), error text, people int not null default 0, left_out int not null default 0, next_at timestamptz not null default now(), synced_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));
create index on ax_audiences (next_at) where is_on;
/* Who is in it now. The hashes stay when a contact is deleted here, because they are needed to take the person out there. */
create table ax_members (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, audience_id uuid not null, contact_id uuid, mail text, phone text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (audience_id, account_id) references ax_audiences (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id));
create unique index on ax_members (audience_id, contact_id) where contact_id is not null; create index on ax_members (contact_id) where contact_id is not null; create index on ax_members (audience_id);

/* The entry of the business at a provider that updates many directories. rows: what it says about each directory. */
create table ax_places (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, provider text not null check (provider in ('uberall', 'yext')), ext_id text not null, config jsonb not null default '{}', rows jsonb not null default '[]', sent_at timestamptz, read_at timestamptz, error text, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (account_id, provider));

select tenant('ax_settings', true), tenant('ax_people', true), tenant('ax_clicks', true), tenant('ax_rules', true), tenant('ax_sends', true), tenant('ax_audiences', true), tenant('ax_members', true), tenant('ax_places', true);

/* Puts a line down for every rule that listens. A restore or an import of old things is quiet. */
create function ax_happened(ag uuid, ac uuid, ev text, who uuid, what text, t timestamptz, stage uuid default null) returns void language plpgsql security definer set search_path = public as $$
begin
  if who is null or current_setting('app.quiet', true) = 'on' then return; end if;
  insert into ax_sends (agency_id, account_id, rule_id, contact_id, net, target, target_name, event, name, subject, at)
    select ag, ac, r.id, who, r.net, r.target, r.target_name, ev, r.name, what, t from ax_rules r where r.account_id = ac and r.agency_id = ag and r.is_on and r.event = ev and (r.stage_id is null or r.stage_id = stage) order by r.created_at on conflict do nothing;
end $$;
revoke all on function ax_happened(uuid, uuid, text, uuid, text, timestamptz, uuid) from public;
create function ax_deal() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.stage_id is distinct from old.stage_id then perform ax_happened(new.agency_id, new.account_id, 'stage', new.contact_id, 'deal:' || new.id || ':' || new.stage_id, now(), new.stage_id); end if;
  if new.status = 'Won' and (tg_op = 'INSERT' or old.status <> 'Won') then perform ax_happened(new.agency_id, new.account_id, 'won', new.contact_id, 'deal:' || new.id, now()); end if; return null;
end $$;
create trigger ax_deal after insert or update of stage_id, status on deals for each row execute function ax_deal();
create function ax_visit() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.status <> 'Cancelled' then perform ax_happened(new.agency_id, new.account_id, 'booked', new.contact_id, 'visit:' || new.id, now()); end if;
  if new.status = 'Showed' and (tg_op = 'INSERT' or old.status <> 'Showed') then perform ax_happened(new.agency_id, new.account_id, 'showed', new.contact_id, 'visit:' || new.id, now()); end if; return null;
end $$;
create trigger ax_visit after insert or update of status on appointments for each row execute function ax_visit();
create function ax_paid() returns trigger language plpgsql security definer set search_path = public as $$
begin if new.status = 'Paid' and new.live and (tg_op = 'INSERT' or old.status <> 'Paid') then perform ax_happened(new.agency_id, new.account_id, 'paid', new.contact_id, 'payment:' || new.id, now()); end if; return null; end $$;
create trigger ax_paid after insert or update of status on payments for each row execute function ax_paid();
create function ax_lead() returns trigger language plpgsql security definer set search_path = public as $$
begin if new.contact_id is not null and not new.test and new.how <> 'Import' and (tg_op = 'INSERT' or old.contact_id is null) then perform ax_happened(new.agency_id, new.account_id, 'lead', new.contact_id, 'lead:' || new.id, new.at); end if; return null; end $$;
create trigger ax_lead after insert or update of contact_id on leads for each row execute function ax_lead();
