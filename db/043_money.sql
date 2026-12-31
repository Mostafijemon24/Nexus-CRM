/* A code that may be used a certain number of times is set aside for an order at once, like the money of a gift card. */
alter table orders add column coupon_held boolean not null default false;
create index orders_held on orders (created_at) where (gift_held or coupon_held) and status in ('Left', 'Cancelled');
/* As in 012_shop.sql. New: products that are sold with a payment link, a form or on a page are set aside too, not only those of the shop. */
create or replace function sh_order_moved() returns trigger language plpgsql security definer set search_path = public as $$
declare h record; ok boolean; bad boolean := false;
begin
  if new.status = old.status or current_setting('app.quiet', true) = 'on' or (new.part is null and not exists (select 1 from sh_holds where order_id = new.id)) then return null; end if;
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
/* An address that somebody only said, in a chat, on the phone, in a shop or in an ad, for a contact who was known by a phone number. It is good for writing to, but nobody gets into the customer page of this contact with it before the team invites them. */
alter table contacts add column email_said text;
/* How often one number got a text or a WhatsApp message that no person wrote. */
create index messages_auto_to on messages (account_id, theirs, at) where is_out and auto is not null;
/* Whether an agency has started as many calls as it may. The numbers come from the platform, for everybody or for this agency. */
create function calls_over() returns boolean language plpgsql stable security definer set search_path = public as $$
declare h numeric; d numeric; begin
  select coalesce((l.limits->>'calls_hour')::numeric, (s.value->>'calls_hour')::numeric), coalesce((l.limits->>'calls_day')::numeric, (s.value->>'calls_day')::numeric) into h, d
    from (select 1) one left join settings s on s.key = 'limits' left join agency_limits l on l.agency_id = app_agency();
  return (h is not null and (select count(*) from messages where agency_id = app_agency() and channel = 'Call' and is_out and at > now() - interval '1 hour') >= h)
      or (d is not null and (select count(*) from messages where agency_id = app_agency() and channel = 'Call' and is_out and at > now() - interval '1 day') >= d);
end $$;
revoke all on function calls_over() from public; grant execute on function calls_over() to nexus_app;
/* A "no" belongs to the address, not to one entry in the list. Whoever said STOP and is added again, by a form, an import, the API or a second entry, stays on "no". A deleted entry counts too. */
create function same_phone(a text, b text) returns boolean language sql immutable as $$
  select case when a is null or b is null or length(x) < 7 or length(y) < 7 then false when length(x) < 9 or length(y) < 9 then x = y else right(x, 9) = right(y, 9) and (x like '%' || y or y like '%' || x) end
    from (select ltrim(regexp_replace(a, '\D', '', 'g'), '0') as x, ltrim(regexp_replace(b, '\D', '', 'g'), '0') as y) z
$$;
/* Only those who said no are looked up, so adding many contacts at once stays fast. */
create index contacts_no_mail on contacts (account_id, lower(email)) where no_email;
create index contacts_no_phone on contacts (account_id, right(regexp_replace(phone, '\D', '', 'g'), 9)) where no_sms or no_calls or no_wa;
create function keep_no() returns trigger language plpgsql security definer set search_path = public set enable_seqscan = off as $$
declare e boolean; s boolean; c boolean; w boolean; begin
  if new.email is not null and (tg_op = 'INSERT' or lower(new.email) is distinct from lower(old.email)) then
    select bool_or(no_email) into e from contacts where account_id = new.account_id and lower(email) = lower(new.email) and no_email and id <> new.id; new.no_email := new.no_email or coalesce(e, false);
  end if;
  if new.phone is not null and (tg_op = 'INSERT' or new.phone is distinct from old.phone) then
    select bool_or(no_sms), bool_or(no_calls), bool_or(no_wa) into s, c, w from contacts where account_id = new.account_id and right(regexp_replace(phone, '\D', '', 'g'), 9) = right(regexp_replace(new.phone, '\D', '', 'g'), 9) and same_phone(phone, new.phone) and (no_sms or no_calls or no_wa) and id <> new.id;
    new.no_sms := new.no_sms or coalesce(s, false); new.no_calls := new.no_calls or coalesce(c, false); new.no_wa := new.no_wa or coalesce(w, false);
  end if; return new;
end $$;
create trigger a_keep_no before insert or update of email, phone on contacts for each row execute function keep_no();
/* And what one entry says from now on, yes or no, the others with the same address say too. */
create function spread_no() returns trigger language plpgsql security definer set search_path = public as $$ begin
  if pg_trigger_depth() > 1 then return null; end if;
  if new.email is not null and new.no_email <> old.no_email then update contacts set no_email = new.no_email where account_id = new.account_id and lower(email) = lower(new.email) and id <> new.id and no_email <> new.no_email; end if;
  if new.phone is not null and (new.no_sms <> old.no_sms or new.no_calls <> old.no_calls or new.no_wa <> old.no_wa) then
    update contacts set no_sms = case when new.no_sms <> old.no_sms then new.no_sms else no_sms end, no_calls = case when new.no_calls <> old.no_calls then new.no_calls else no_calls end, no_wa = case when new.no_wa <> old.no_wa then new.no_wa else no_wa end
      where account_id = new.account_id and right(regexp_replace(phone, '\D', '', 'g'), 9) = right(regexp_replace(new.phone, '\D', '', 'g'), 9) and same_phone(phone, new.phone) and id <> new.id;
  end if; return null;
end $$;
create trigger z_spread_no after update of no_email, no_sms, no_calls, no_wa on contacts for each row when (new.no_email <> old.no_email or new.no_sms <> old.no_sms or new.no_calls <> old.no_calls or new.no_wa <> old.no_wa) execute function spread_no();
