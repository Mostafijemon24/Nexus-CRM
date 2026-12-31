/* What came out of an attack on step 10. */

/* One mailbox, however it is written: no part after a plus sign, and no dots at Gmail. For free days, which are given once. */
create function trial_mail(m text) returns text language sql immutable set search_path = public as $$
  select case when d in ('gmail.com', 'googlemail.com') then replace(n, '.', '') || '@gmail.com' else n || '@' || d end
  from (select regexp_replace(split_part(lower(trim(m)), '@', 1), '\+.*$', '') as n, split_part(lower(trim(m)), '@', 2) as d) x $$;
revoke all on function trial_mail(text) from public; grant execute on function trial_mail(text) to nexus_app;

/* The phone company says minutes or hours later what a text has cost. Until then the wallet counts with what a part of a text has cost here lately,
   so that a wallet with one dollar in it cannot send ten thousand texts. n: how many parts want to leave now. */
create function wallet_texts(ac uuid, n int) returns boolean language plpgsql stable security definer set search_path = public as $$
declare ag uuid; bal numeric; one numeric; parts bigint;
begin
  if not wallet_open(ac) then return false; end if;
  select a.agency_id, coalesce(w.balance, 0) + coalesce(w.credit, 0) into ag, bal from accounts a join resell r on r.agency_id = a.agency_id and r.is_on and r.stop_empty left join wallets w on w.account_id = a.id where a.id = ac;
  if not found then return true; end if;
  select sum(x.price) / nullif(sum(x.qty), 0) into one from (select price, qty from usage where account_id = ac and kind = 'sms' and way = 'out' and payer = 'agency' and at > now() - interval '30 days' order by at desc limit 100) x;
  one := coalesce(one, 0.01 * coalesce((select (extra->'margin'->>'sms')::numeric from plan_subs where agency_id = ag and account_id = ac), (select (margins->>'sms')::numeric from resell where agency_id = ag), 1));
  if one <= 0 then return true; end if;
  select coalesce(sum(coalesce(m.segments, 1)), 0) into parts from messages m where m.account_id = ac and m.is_out and m.at > now() - interval '1 day' and m.channel = 'SMS' and m.status in ('Sent', 'Delivered') and m.provider_id is not null;
  if bal >= (parts + n) * one then return true; end if;
  select coalesce(sum(coalesce(m.segments, 1)), 0) into parts from messages m where m.account_id = ac and m.is_out and m.at > now() - interval '1 day' and m.channel = 'SMS' and m.status in ('Sent', 'Delivered') and m.provider_id is not null and not exists (select 1 from usage u where u.account_id = ac and u.at > now() - interval '3 days' and u.kind = 'sms' and u.sid = m.provider_id);
  return bal >= (parts + n) * one;
end $$;
revoke all on function wallet_texts(uuid, int) from public; grant execute on function wallet_texts(uuid, int) to nexus_app;
