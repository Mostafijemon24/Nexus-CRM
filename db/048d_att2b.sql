/* What a client has used but what the phone company has not priced yet: texts on their way and calls that run now. */
/* The price of one unit for this client: what the last ones cost, or a usual price with the margin of the agency. */
create function wallet_unit(ag uuid, ac uuid, k text, usual numeric) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select sum(x.price) / nullif(sum(x.qty), 0) from (select price, qty from usage where account_id = ac and kind = k and (k <> 'sms' or way = 'out') and payer = 'agency' and qty > 0 and at > now() - interval '30 days' order by at desc limit 100) x),
    usual * coalesce((select (extra->'margin'->>k)::numeric from plan_subs where agency_id = ag and account_id = ac), (select (margins->>k)::numeric from resell where agency_id = ag), 1)) $$;
/* Calls that run now, and those of the last day whose price is not known. Every minute that has begun counts. */
create function wallet_calls(ac uuid) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when m.status = 'In progress' or m.status = 'Ringing' then ceil(extract(epoch from now() - m.at) / 60) else ceil(m.seconds / 60.0) end), 0) * wallet_unit((select agency_id from accounts where id = ac), ac, 'call', 0.014)
  from messages m where (coalesce(app_scope(), '') <> 'account' or ac = app_account()) and m.account_id = ac and m.channel = 'Call' and m.at > now() - interval '1 day' and (m.status = 'In progress' or m.status = 'Ringing' and not m.is_out or m.status in ('Answered', 'Voicemail') and m.seconds > 0)
    and not exists (select 1 from wa_calls w where w.message_id = m.id) and not exists (select 1 from usage u where u.account_id = ac and u.at > now() - interval '3 days' and u.kind = 'call' and u.sid in (m.provider_id, m.leg_id))
    and exists (select 1 from channels c where c.account_id = ac and c.config->>'payer' = 'agency' and (c.kind = 'twilio' or c.kind like 'phone-%') and (exists (select 1 from numbers n where n.channel_id = c.id and n.phone = m.ours) or not exists (select 1 from numbers n where n.account_id = ac and n.phone = m.ours))) $$;
/* What is left after the calls. Without a stop at zero it is endless. */
create function wallet_left(ac uuid) returns numeric language plpgsql stable security definer set search_path = public as $$
declare bal numeric;
begin
  if app_scope() = 'account' and ac <> app_account() then raise exception 'wrong scope'; end if;
  select coalesce(w.balance, 0) + coalesce(w.credit, 0) into bal from accounts a join resell r on r.agency_id = a.agency_id and r.is_on and r.stop_empty left join wallets w on w.account_id = a.id where a.id = ac;
  if not found then return 1e12; end if; return bal - wallet_calls(ac);
end $$;
/* As before, but texts that are being sent this moment count as well, and so do the calls. */
create or replace function wallet_texts(ac uuid, n int) returns boolean language plpgsql stable security definer set search_path = public as $$
declare bal numeric; one numeric; parts bigint;
begin
  if not wallet_open(ac) then return false; end if;
  bal := wallet_left(ac); if bal >= 1e12 then return true; end if; one := wallet_unit((select agency_id from accounts where id = ac), ac, 'sms', 0.01); if one <= 0 then return true; end if;
  select coalesce(sum(coalesce(m.segments, 1)), 0) into parts from messages m where m.account_id = ac and m.is_out and m.at > now() - interval '1 day' and m.channel = 'SMS' and (m.status in ('Sent', 'Delivered') and m.provider_id is not null or m.status = 'Sending' and m.segments is not null)
    and not exists (select 1 from usage u where u.account_id = ac and u.at > now() - interval '3 days' and u.kind = 'sms' and u.sid = m.provider_id);
  return bal >= (parts + n) * one;
end $$;
/* Takes the room for one text before it goes out. One after the other, so that two queues cannot both use the last cent. */
create function wallet_hold(ac uuid, m uuid, n int) returns boolean language plpgsql security definer set search_path = public as $$
begin
  if app_scope() <> 'account' or ac <> app_account() then raise exception 'wrong scope'; end if;
  if not exists (select 1 from accounts a join resell r on r.agency_id = a.agency_id and r.is_on and r.stop_empty where a.id = ac) then return true; end if;
  perform pg_advisory_xact_lock(hashtext('wallet'), hashtext(ac::text)); update messages set segments = null where id = m and account_id = ac and status = 'Sending' and segments is not null;
  if not wallet_texts(ac, n) then return false; end if; update messages set segments = n where id = m and account_id = ac and status = 'Sending'; return true;
end $$;
revoke all on function wallet_unit(uuid, uuid, text, numeric), wallet_calls(uuid), wallet_left(uuid), wallet_hold(uuid, uuid, int) from public;
grant execute on function wallet_calls(uuid), wallet_left(uuid), wallet_hold(uuid, uuid, int) to nexus_app;
