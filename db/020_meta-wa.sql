-- WhatsApp in the settings: names for numbers, their PIN, what changed at Meta, and blocked people.

/* pin_enc: the PIN of the two-step check at Meta, sealed. biz_app: the number also runs in the WhatsApp Business app, so it is never registered from here. low_at: since when its quality has been low. */
alter table wa_numbers add column label text, add column pin_enc text, add column biz_app boolean not null default false, add column low_at timestamptz;
alter table net_people add column blocked_at timestamptz;

/* What changed at Meta: quality, limit, state, name of a number, and news about the whole account. */
create table wa_marks (
  id bigint generated always as identity primary key, agency_id uuid not null, account_id uuid not null, number_id uuid, kind text not null check (kind in ('quality', 'tier', 'state', 'name_state', 'account')), was text, now text, text text, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (number_id, account_id) references wa_numbers (id, account_id) on delete cascade);
create index on wa_marks (account_id, id desc); create index on wa_marks (number_id) where number_id is not null;
select tenant('wa_marks', true);

/* Whether another account in this system already uses this WhatsApp business account. Says only yes or no. */
create function wa_taken(waba text, mine uuid) returns boolean language sql stable security definer set search_path = public as $$ select exists (select 1 from channels where kind = 'whatsapp' and config->>'waba' = waba and account_id <> mine) $$;
revoke all on function wa_taken(text, uuid) from public; grant execute on function wa_taken(text, uuid) to nexus_app;
