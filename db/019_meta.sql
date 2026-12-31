-- WhatsApp, Messenger and Instagram: numbers, templates, forms, people outside, comments and leads.

/* One WhatsApp business account and one sign-in for Facebook pages for each account. app: the keys (app_keys) it was connected with; null when the account typed its own. */
alter table channels drop constraint channels_kind_check, add constraint channels_kind_check check (kind in ('twilio', 'email', 'whatsapp', 'meta')), add column app uuid references app_keys on delete set null;
/* no_dm: Messenger and Instagram. */
alter table contacts add column no_wa boolean not null default false, add column no_dm boolean not null default false;
/* extra: what is special about a message: buttons, a template, an answer to a button, a reaction, a place, the ad it came from. The other side has read it: opened_at. */
alter table messages add column extra jsonb, drop constraint messages_channel_check, add constraint messages_channel_check check (channel in ('SMS', 'Email', 'Call', 'Chat', 'WhatsApp', 'Facebook', 'Instagram'));
alter table campaigns drop constraint campaigns_channel_check, add constraint campaigns_channel_check check (channel in ('SMS', 'Email', 'WhatsApp')), add column template_id uuid;
alter table ai_talks drop constraint ai_talks_channel_check, add constraint ai_talks_channel_check check (channel in ('SMS', 'Email', 'Chat', 'Call', 'WhatsApp', 'Facebook', 'Instagram'));

/* Who somebody is at the other company. theirs: the ID there (WhatsApp: the ID of the person for this business, or the phone number as long as that is all we know). ours: our number, page or Instagram account.
   in_at: their last message. Free answers are possible for some time after it; until: when that ends. */
create table net_people (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, channel text not null check (channel in ('WhatsApp', 'Facebook', 'Instagram')),
  ours text not null, theirs text not null, phone text, username text, name text, in_at timestamptz, until timestamptz,
  no_ads boolean not null default false, -- they stopped marketing at WhatsApp itself
  call_until timestamptz, call_asked timestamptz, call_no boolean not null default false, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (account_id, channel, ours, theirs));
create index on net_people (contact_id, channel); create index on net_people (account_id, phone) where phone is not null;

create table wa_numbers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, channel_id uuid not null references channels on delete cascade, ext_id text not null, phone text not null, name text not null default '', name_state text, quality text, tier text, state text, is_main boolean not null default false,
  hours jsonb, away text, -- answers only in opening hours, and what is said outside of them
  careful boolean not null default true, -- stop bulk messages when the quality is low
  calls boolean not null default false, icon boolean not null default true, ring uuid[] not null default '{}', missed_text text,
  profile jsonb not null default '{}', hello jsonb not null default '{}', checked_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, ext_id));
create table wa_templates (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, ext_id text, name text not null, lang text not null, kind text not null check (kind in ('UTILITY', 'MARKETING', 'AUTHENTICATION')),
  parts jsonb not null default '[]', -- as Meta knows them
  fills jsonb not null default '{}', -- what stands for each variable: {"body.1": "{{first_name}}"}
  status text not null default 'DRAFT', reason text, quality text, asset_id uuid, sent_at timestamptz, synced_at timestamptz, created_by uuid references users on delete set null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, name, lang));
/* Forms that open inside WhatsApp. form_id: one of our own forms whose questions it asks. */
create table wa_flows (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, ext_id text, name text not null, form_id uuid, doc jsonb not null default '{}', status text not null default 'DRAFT', health jsonb, errors jsonb not null default '[]', button text not null default 'Open', created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id));

/* Comments under posts of the page and of the Instagram account, as they come in. */
create table post_comments (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, channel text not null check (channel in ('Facebook', 'Instagram')), ours text not null, ext_id text not null, post text, parent text, from_id text, name text not null default '', text text not null default '', url text, ad text, contact_id uuid,
  at timestamptz not null default now(), reply text, reply_at timestamptz, dm_at timestamptz, hidden boolean not null default false, liked boolean not null default false, done boolean not null default false, error text,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (account_id, ext_id));
create index on post_comments (account_id, at desc); create index on post_comments (contact_id) where contact_id is not null;

/* Forms inside ads on Facebook and Instagram. */
create table lead_forms (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, page text not null, ext_id text not null, name text not null, status text, questions jsonb not null default '[]', map jsonb not null default '{}', tag text, is_on boolean not null default true, seen_at timestamptz, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id), unique (account_id, ext_id));
create table leads (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, form_id uuid, ext_id text not null, contact_id uuid, answers jsonb not null default '[]', ad text, campaign text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (form_id, account_id) references lead_forms (id, account_id) on delete set null (form_id), foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), unique (account_id, ext_id));
create index on leads (account_id, at desc); create index on leads (contact_id) where contact_id is not null;

/* What Meta has told us and what is not worked off yet. It is stored before it is answered, so nothing is lost when the server stops. */
create table meta_news (
  id bigint generated always as identity primary key, agency_id uuid not null, account_id uuid not null, channel_id uuid not null references channels on delete cascade, what text not null, ours text not null, body jsonb not null, tries int not null default 0, next_at timestamptz not null default now(), error text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade);
create index on meta_news (next_at);

select tenant('net_people', true), tenant('wa_numbers', true), tenant('wa_templates', true), tenant('wa_flows', true), tenant('post_comments', true), tenant('lead_forms', true), tenant('leads', true), tenant('meta_news', true);

alter table rp_consents drop constraint rp_consents_what_check, add constraint rp_consents_what_check check (what in ('Email', 'SMS', 'Calls', 'Form', 'WhatsApp', 'Messenger'));
alter table rp_wishes add column news_wa boolean not null default true;
/* STOP on these channels is an opt-out like any other: automations hear about it and the proof is kept. */
create function on_meta_out() returns trigger language plpgsql security definer set search_path = public as $$
declare how text := coalesce(nullif(current_setting('app.how', true), ''), case when nullif(current_setting('app.user', true), '') is not null then 'Changed by the team' else 'Changed by the customer or an automation' end);
begin
  if current_setting('app.quiet', true) = 'on' then return null; end if;
  if new.no_wa and not old.no_wa then perform emit(new.agency_id, new.account_id, 'opted_out', new.id, '{"channel": "WhatsApp"}'); end if;
  if new.no_dm and not old.no_dm then perform emit(new.agency_id, new.account_id, 'opted_out', new.id, '{"channel": "Messenger"}'); end if;
  insert into rp_consents (agency_id, account_id, contact_id, person, what, given, how) select new.agency_id, new.account_id, new.id, coalesce(new.email, new.phone, new.name), x.w, x.g, how from (values ('WhatsApp', not new.no_wa, old.no_wa), ('Messenger', not new.no_dm, old.no_dm)) x (w, g, before) where x.g = x.before; return null;
end $$;
create trigger meta_out after update of no_wa, no_dm on contacts for each row when (new.no_wa <> old.no_wa or new.no_dm <> old.no_dm) execute function on_meta_out();
