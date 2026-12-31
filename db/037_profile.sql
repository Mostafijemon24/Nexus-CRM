-- Profiles: every person with a photo, a card and an own look of the program; the public page of a business.

/* One row for each login. data: what others may see. look: how the program looks for this person. */
create table pf_people (
  user_id uuid primary key references users on delete cascade, data jsonb not null default '{}', look jsonb not null default '{}', photo uuid, cover uuid,
  card_slug text unique check (card_slug ~ '^[a-z0-9][a-z0-9-]{2,59}$'), card_on boolean not null default false, updated_at timestamptz not null default now());
alter table pf_people enable row level security;
create policy own on pf_people using (app_scope() in ('auth', 'platform'));
create policy team on pf_people for select using (app_scope() = 'system' or (app_scope() in ('agency', 'account') and exists (select 1 from memberships m where m.user_id = pf_people.user_id)));
grant select, insert, update, delete on pf_people to nexus_app;

/* Pictures of people and of agencies. Without either it belongs to the platform. Pictures of a business are in assets. */
create table pf_pics (
  id uuid primary key default gen_random_uuid(), user_id uuid references users on delete cascade, agency_id uuid references agencies on delete cascade, type text not null check (type in ('image/jpeg', 'image/png')), size int not null, data bytea not null, created_at timestamptz not null default now(), check (user_id is null or agency_id is null));
create index on pf_pics (user_id); create index on pf_pics (agency_id);
alter table pf_pics enable row level security;
create policy own on pf_pics using (app_scope() in ('auth', 'platform') or (app_scope() = 'agency' and agency_id = app_agency()));
create policy see on pf_pics for select using (app_scope() = 'system' or (app_scope() = 'agency' and user_id is not null and exists (select 1 from memberships m where m.user_id = pf_pics.user_id)));
grant select, insert, update, delete on pf_pics to nexus_app;
alter table pf_people add foreign key (photo) references pf_pics on delete set null, add foreign key (cover) references pf_pics on delete set null;

/* The public page of a business. What stands on it comes from the business profile; here is only the address and what is shown. */
create table pf_pages (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null unique, slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,79}$'), is_on boolean not null default false, show jsonb not null default '{}', created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (agency_id, slug));
select tenant('pf_pages', true, true);
/** Whether another account of the same agency already uses this address. An account does not see the pages of others. */
create function pf_slug(ag uuid, s text, acc uuid) returns boolean language sql security definer set search_path = public as $$ select exists (select 1 from pf_pages where agency_id = ag and slug = s and account_id <> acc) $$;
revoke all on function pf_slug(uuid, text, uuid) from public; grant execute on function pf_slug(uuid, text, uuid) to nexus_app;
/* The menu of a sub-account can show its own logo, which stands on its default brand board. */
create policy find on brands for select using (app_scope() in ('auth', 'system'));
