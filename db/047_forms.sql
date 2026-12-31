/* Forms: who may open them, spam, notes on answers, answers that were not finished, and where people stop. */
alter table forms add column password text;
alter table form_entries add column state text not null default 'ok' check (state in ('ok', 'spam')), add column why text, add column star boolean not null default false, add column note text, add column secs int,
  add column edited_at timestamptz, add column edited_by uuid references users (id) on delete set null, add column mail text;
create index on form_entries (form_id, mail) where mail is not null;

/* Spam is kept to look at, but it starts nothing. When somebody says it is no spam, the automations start then. */
create or replace function on_entry() returns trigger language plpgsql security definer set search_path = public as $$
begin if new.state = 'spam' then return null; end if; perform emit(new.agency_id, new.account_id, 'form', new.contact_id, jsonb_build_object('entry', new.id, 'form', new.form_id, 'page', new.design_id, 'score', new.score)); return null; end $$;
create trigger news_ok after update of state on form_entries for each row when (old.state = 'spam' and new.state = 'ok') execute function on_entry();
drop trigger scores on form_entries;
create trigger scores after insert on form_entries for each row when (new.state = 'ok') execute function on_score();
create trigger scores_ok after update of state on form_entries for each row when (old.state = 'spam' and new.state = 'ok') execute function on_score();

/* The news "somebody sent a form" is told once, not again when an answer is changed. */
drop trigger rp_news on form_entries;
create trigger rp_news after insert on form_entries for each row when (new.state = 'ok') execute function rp_news();
create trigger rp_news_ok after update of state on form_entries for each row when (old.state = 'spam' and new.state = 'ok') execute function rp_news();

/* Answers of people who are not done: kept only when they agreed or asked for a link to go on. Files and signatures are never kept here. */
create table form_parts (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null, account_id uuid not null, form_id uuid not null, contact_id uuid,
  code bytea not null unique, answers jsonb not null, page int not null default 0, mail text, lang text, later boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), expires_at timestamptz not null,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (form_id, account_id) references forms (id, account_id) on delete cascade,
  foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on form_parts (form_id, updated_at desc);
create index on form_parts (expires_at);
create index on form_parts (contact_id) where contact_id is not null;

/* How far each visit came, without anything about the person. */
create table form_visits (
  id uuid primary key,
  agency_id uuid not null, account_id uuid not null, form_id uuid not null,
  page int not null default 0, pages int not null default 1, last text, started boolean not null default false, sent boolean not null default false, secs int not null default 0, phone boolean not null default false,
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade,
  foreign key (form_id, account_id) references forms (id, account_id) on delete cascade);
create index on form_visits (form_id, at desc);
create index on form_visits (at);
select tenant('form_parts', true), tenant('form_visits', true);
