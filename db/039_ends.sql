-- Small ends of many areas: closed days in more places, expenses, ads at Microsoft, prices for websites, films.

/** The closed days of a business between two days. k: what asks (see pf_acts), nothing: whatever the switches say. */
create function pf_days(ac uuid, k text, a date, b date) returns setof text language sql stable security definer set search_path = public as $$
  select distinct to_char(d, 'YYYY-MM-DD') from accounts x, jsonb_array_elements(case jsonb_typeof(x.profile->'holidays') when 'array' then x.profile->'holidays' else '[]' end) h,
    lateral generate_series(greatest(a, (h->>'from')::date)::timestamp, least(b, coalesce(nullif(h->>'to', ''), h->>'from')::date)::timestamp, interval '1 day') d
  where x.id = ac and (k is null or pf_acts(ac, k)) order by 1 $$;
revoke all on function pf_days(uuid, text, date, date) from public; grant execute on function pf_days(uuid, text, date, date) to nexus_app;

/* Money that was spent. amount holds the tax, tax is the part of it. Deleted ones stay as a row, so that the accounting program hears about it. */
create table expenses (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, day date not null, supplier text not null, category text not null default 'Other', amount bigint not null check (amount > 0), tax bigint not null default 0 check (tax >= 0 and tax <= amount), currency text not null,
  paid text not null default 'Bank' check (paid in ('Bank', 'Card', 'Cash')), note text, contact_id uuid, project_id uuid, user_id uuid references users on delete set null, deleted_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete set null (contact_id), foreign key (project_id, account_id) references projects (id, account_id) on delete set null (project_id), unique (id, account_id));
create index on expenses (account_id, day desc) where deleted_at is null; create index on expenses (contact_id); create index on expenses (project_id);
create table expense_files (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, expense_id uuid not null unique, name text not null, type text not null, size int not null, data bytea not null, created_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (expense_id, account_id) references expenses (id, account_id) on delete cascade);
select tenant('expenses'), tenant('expense_files');
alter table bk_jobs drop constraint bk_jobs_kind_check, add constraint bk_jobs_kind_check check (kind in ('customer', 'product', 'invoice', 'payment', 'sale', 'refund', 'expense'));
alter table bk_links drop constraint bk_links_kind_check, add constraint bk_links_kind_check check (kind in ('customer', 'product', 'invoice', 'payment', 'credit', 'expense'));
