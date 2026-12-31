-- WhatsApp, Messenger and Instagram everywhere a customer hears from a business: notices, consent, links, and what a WhatsApp message costs a client.

alter table invoice_plans drop constraint invoice_plans_send_by_check, add constraint invoice_plans_send_by_check check (send_by in ('Email', 'SMS', 'WhatsApp', 'Facebook', 'Instagram', 'Draft'));
alter table manual_actions drop constraint manual_actions_kind_check, add constraint manual_actions_kind_check check (kind in ('Call', 'SMS', 'WhatsApp'));
alter table review_requests drop constraint review_requests_channel_check, add constraint review_requests_channel_check check (channel in ('SMS', 'Email', 'WhatsApp', 'Facebook', 'Instagram', 'Link'));
alter table tickets drop constraint tickets_channel_check, add constraint tickets_channel_check check (channel in ('Email', 'SMS', 'WhatsApp', 'Facebook', 'Instagram'));
alter table surveys drop constraint surveys_by_check, add constraint surveys_by_check check (by in ('Email', 'SMS', 'WhatsApp'));

/* How each kind of notice goes out on WhatsApp. Outside of 24 hours WhatsApp only takes an approved template, so an account chooses one for each purpose.
   vals: what stands for each variable, such as {"body.1": "{{first_name}}"}. mode: for notices whose usual way is fixed. fallback: what is used when WhatsApp was chosen and is not possible. */
create table mt_uses (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, use text not null, mode text not null default 'Off' check (mode in ('Off', 'Instead', 'Also')), template_id uuid, vals jsonb not null default '{}',
  fallback text not null default 'Email' check (fallback in ('Email', 'SMS', 'None')), updated_at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (template_id, account_id) references wa_templates (id, account_id) on delete set null (template_id), unique (account_id, use));
create index on mt_uses (template_id);

/* What became of each notice. key: the same notice never goes out twice. again: what is sent another way when Meta reports later that it did not arrive; it is emptied as soon as the message arrived. */
create table mt_notices (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid, use text not null, key text, channel text not null, message_id uuid, went text, why text, again jsonb, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (account_id, key));
create index on mt_notices (account_id, at desc); create index on mt_notices (contact_id); create index on mt_notices (message_id) where again is not null; create index on mt_notices (at);
select tenant('mt_uses'), tenant('mt_notices', true);

/* ---- What a client pays for a WhatsApp message ----
   Meta sends its bill to the business itself. An agency may put its own price on each delivered message, by category. Its keys in the list of prices: wa_marketing, wa_utility, wa_authentication, wa_service, in US dollars for one message. */
alter table usage drop constraint usage_kind_check, add constraint usage_kind_check check (kind in ('sms', 'call', 'email', 'ai', 'voice', 'other', 'whatsapp'));
create function mt_price(ag uuid, ac uuid, cat text) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select coalesce((s.extra->'margin'->>('wa_' || cat))::numeric, (r.margins->>('wa_' || cat))::numeric) from resell r left join plan_subs s on s.agency_id = r.agency_id and s.account_id = ac where r.agency_id = ag and r.is_on), 0) $$;
/* One line in the ledger for each message, however often Meta reports it. */
create function mt_book(m uuid, cat text) returns boolean language plpgsql security definer set search_path = public as $$
declare x messages; i uuid; p numeric; name_ text; k text := regexp_replace(split_part(lower(coalesce(cat, '')), '-', 1), '_lite$', '');
begin
  select * into x from messages where id = m and channel = 'WhatsApp' and is_out; if not found then return false; end if;
  if app_scope() <> 'system' and not (app_scope() = 'account' and x.account_id = app_account()) then raise exception 'wrong scope'; end if;
  select name into name_ from accounts where id = x.account_id; p := round(mt_price(x.agency_id, x.account_id, k), 6);
  insert into usage (agency_id, account_id, account_name, at, kind, way, qty, unit, cost, price, currency, payer, source, sid, ref, note) values (x.agency_id, x.account_id, coalesce(name_, ''), now(), 'whatsapp', 'out', 1, 'messages', 0, p, 'USD', 'own', 'Meta', x.id::text, x.id, nullif(k, '')) on conflict do nothing returning id into i;
  if i is null then return false; end if; if p > 0 then perform wallet_put(x.agency_id, x.account_id, 'Used', -p, null, i, null, null); end if; return true;
end $$;
/* Whether WhatsApp may still go out: only a price of the agency can use up a wallet here. */
create function mt_open(ac uuid) returns boolean language sql stable security definer set search_path = public as $$
  select wallet_open(ac) or not exists (select 1 from accounts a, unnest(array['marketing', 'utility', 'authentication', 'service']) c where a.id = ac and mt_price(a.agency_id, a.id, c) > 0) $$;
revoke all on function mt_price(uuid, uuid, text), mt_book(uuid, text), mt_open(uuid) from public; grant execute on function mt_book(uuid, text), mt_open(uuid) to nexus_app;

/* The limit of a month also counts WhatsApp. */
create or replace function rp_used(ac uuid, what text) returns numeric language plpgsql stable security definer set search_path = public as $$
declare z text; m timestamptz; r numeric;
begin
  if ac is distinct from app_account() and app_scope() <> 'system' then return 0; end if;
  select timezone into z from accounts where id = ac; m := date_trunc('month', now() at time zone z) at time zone z;
  if what in ('sms', 'email', 'whatsapp') then select count(*) into r from messages where account_id = ac and at >= m and is_out and channel = case what when 'sms' then 'SMS' when 'email' then 'Email' else 'WhatsApp' end and status not in ('Waiting', 'Scheduled', 'Sending', 'Failed');
  elsif what = 'calls' then select ceil(coalesce(sum(seconds), 0) / 60.0) into r from messages where account_id = ac and at >= m and channel = 'Call';
  elsif what in ('ai', 'voice') then select coalesce(sum(cost), 0) into r from ai_usage where account_id = ac and at >= m and (feature in ('Phone agent', 'Call summary')) = (what = 'voice'); end if;
  return coalesce(r, 0);
end $$;

alter table rp_wishes add column news_dm boolean not null default true; -- news_wa is only for WhatsApp now, this one for Messenger and Instagram
/* When the account wants it, a no in one channel counts for all of them. */
drop trigger rp_no on contacts;
create or replace function rp_no() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.quiet', true), '') <> 'on' and ((new.no_sms and not old.no_sms) or (new.no_email and not old.no_email) or (new.no_wa and not old.no_wa) or (new.no_dm and not old.no_dm)) and exists (select 1 from rp_settings s where s.account_id = new.account_id and (s.doc->'rules'->>'across')::boolean) then
    new.no_sms := true; new.no_email := true; new.no_wa := true; new.no_dm := true;
  end if; return new;
end $$;
create trigger rp_no before update of no_sms, no_email, no_wa, no_dm on contacts for each row execute function rp_no();
/* A trigger for some columns only looks at what the command itself names, so these two listen to all of them. */
drop trigger rp_consent on contacts; drop trigger meta_out on contacts;
create trigger rp_consent after update of no_sms, no_email, no_calls, no_wa, no_dm on contacts for each row when (new.no_sms <> old.no_sms or new.no_email <> old.no_email or new.no_calls <> old.no_calls) execute function rp_consent();
create trigger meta_out after update of no_sms, no_email, no_wa, no_dm on contacts for each row when (new.no_wa <> old.no_wa or new.no_dm <> old.no_dm) execute function on_meta_out();

/* An answer on WhatsApp, Messenger or Instagram also belongs to its ticket. */
drop trigger care_in on messages;
create trigger care_in after insert on messages for each row when (not new.is_out and new.channel in ('Email', 'SMS', 'WhatsApp', 'Facebook', 'Instagram')) execute function care_in();

/* The booking page can ask whether it may write on WhatsApp. The answer is kept as proof. */
alter table calendars add column wa_ask boolean not null default false;

/* Where somebody came from who wrote after pressing an ad on Facebook or Instagram. The reports about sources read this table. */
alter table rp_touches drop constraint rp_touches_kind_check, add constraint rp_touches_kind_check check (kind in ('form', 'booking', 'chat', 'ad'));
create function mt_ad() returns trigger language plpgsql security definer set search_path = public as $$
declare a jsonb := new.extra->'ad';
begin
  if coalesce(current_setting('app.quiet', true), '') = 'on' or a->>'id' is null then return new; end if;
  insert into rp_touches (agency_id, account_id, contact_id, kind, source, medium, campaign, term, content, class, page, at)
    values (new.agency_id, new.account_id, new.contact_id, 'ad', case when new.channel = 'Instagram' or a->>'url' ~* 'instagram|ig\.me' then 'Instagram' else 'Facebook' end, case when (a->>'post')::boolean then 'social' else 'cpc' end,
      nullif(left(coalesce(nullif(a->>'title', ''), 'Ad ' || (a->>'id')), 120), ''), null, left(a->>'id', 120), case when (a->>'post')::boolean then 'Social' else 'Paid' end, null, new.at);
  return new;
end $$;
create trigger mt_ad after insert on messages for each row when (not new.is_out and new.extra ? 'ad') execute function mt_ad();

alter table qr_codes drop constraint qr_codes_kind_check, add constraint qr_codes_kind_check check (kind in ('Booking page', 'Google review', 'Form', 'Payment link', 'Contact card', 'Web address', 'WhatsApp chat'));
