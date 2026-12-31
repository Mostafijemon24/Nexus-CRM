-- Away, working hours and closed days have an effect. Which of them, each business decides in its profile under acts; what is not there is on.

create function pf_acts(ac uuid, k text) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select profile->'acts'->>k from accounts where id = ac) is distinct from 'false', true) $$;
/** Whether the business is closed on a day. k: what asks. days: bookings. closed: answers, chat and AI. */
create function pf_shut(ac uuid, day date, k text) returns boolean language sql stable security definer set search_path = public as $$
  select pf_acts(ac, k) and exists (select 1 from accounts a, jsonb_array_elements(case jsonb_typeof(a.profile->'holidays') when 'array' then a.profile->'holidays' else '[]' end) h where a.id = ac and day::text between h->>'from' and coalesce(h->>'to', h->>'from')) $$;
/** Until when a person said that they are away. Infinity: they gave no end. Nothing: they are there. */
create function pf_gone(ac uuid, who uuid) returns timestamptz language sql stable security definer set search_path = public as $$
  select x.u from (select coalesce((p.data->'state'->>'until')::timestamptz, 'infinity') as u from pf_people p where p.user_id = who and p.data->'state'->>'kind' = 'away' and exists (select 1 from memberships m where m.user_id = who and m.account_id = ac or m.user_id = who and m.account_id is null and m.agency_id = (select agency_id from accounts where id = ac))) x where x.u > now() $$;
/** Whether now is outside the working hours that a person wrote in their profile. Without hours nobody is. On a closed day of the business everybody with hours is off. */
create function pf_rest(ac uuid, who uuid) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select pf_acts(ac, 'hours') and (pf_shut(ac, (now() at time zone a.timezone)::date, 'closed') or not exists (
      select 1 from jsonb_array_elements(coalesce(p.data->'week'->((array['MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY','SUNDAY'])[extract(isodow from n.t)::int]), '[]')) h
      where n.t::time >= (h->>0)::time and ((h->>1) = '24:00' or (case when (h->>1)::time > (h->>0)::time then n.t::time < (h->>1)::time else true end)))
      and not exists (select 1 from jsonb_array_elements(coalesce(p.data->'week'->((array['MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY','SUNDAY'])[extract(isodow from n.t - interval '1 day')::int]), '[]')) h where (h->>1) <> '24:00' and (h->>1)::time < (h->>0)::time and n.t::time < (h->>1)::time))
    from pf_people p, accounts a, lateral (select now() at time zone coalesce(nullif(p.data->>'timezone', ''), a.timezone) as t) n where p.user_id = who and a.id = ac and jsonb_typeof(p.data->'week') = 'object' and p.data->'week' <> '{}'), false) $$;
/** For work that is handed out by itself: away, or not at work now. */
create function pf_off(ac uuid, who uuid) returns boolean language sql stable security definer set search_path = public as $$ select pf_acts(ac, 'away') and pf_gone(ac, who) is not null or pf_rest(ac, who) $$;

/* open_until and open_seconds of a business: its closed days do not count. */
create function pf_parts(ac uuid, a timestamptz, days int, hours jsonb, zone text) returns table (s timestamptz, e timestamptz) language sql stable as $$
  select p.s, p.e from open_parts(a, days, case when hours = '{}' then (select jsonb_object_agg(i::text, '[["00:00","24:00"]]'::jsonb) from generate_series(1, 7) i) else hours end, zone) p where not pf_shut(ac, (p.s at time zone zone)::date, 'closed') order by 1 $$;
create function pf_until(ac uuid, a timestamptz, minutes int, hours jsonb, zone text) returns timestamptz language plpgsql stable as $$
declare r record; rest interval := make_interval(mins => minutes);
begin
  if not pf_acts(ac, 'closed') or not exists (select 1 from generate_series(0, 60) i where pf_shut(ac, (a at time zone zone)::date + i, 'closed')) then return open_until(a, minutes, hours, zone); end if;
  for r in select * from pf_parts(ac, a, 120, hours, zone) p where p.e > a loop
    if r.e - greatest(a, r.s) >= rest then return greatest(a, r.s) + rest; end if; rest := rest - (r.e - greatest(a, r.s));
  end loop; return open_until(a, minutes, hours, zone);
end $$;
create function pf_seconds(ac uuid, a timestamptz, b timestamptz, hours jsonb, zone text) returns int language sql stable as $$
  select case when not exists (select 1 from generate_series(0, least(400, b::date - a::date + 1)) i where pf_shut(ac, (a at time zone zone)::date + i, 'closed')) then open_seconds(a, b, hours, zone)
    else coalesce((select sum(extract(epoch from least(b, p.e) - greatest(a, p.s)))::int from pf_parts(ac, a, least(400, (b::date - a::date) + 1), hours, zone) p where p.e > a and p.s < b), 0) end $$;

do $$ declare f text; begin
  foreach f in array array['pf_acts(uuid, text)', 'pf_shut(uuid, date, text)', 'pf_gone(uuid, uuid)', 'pf_rest(uuid, uuid)', 'pf_off(uuid, uuid)'] loop
    execute 'revoke all on function ' || f || ' from public'; execute 'grant execute on function ' || f || ' to nexus_app';
  end loop;
end $$;

/* As before, and now also: nobody who is away or off duty by their own profile. Hours for new contacts that were set in lead routing come first. */
/** Chooses the person. Nothing is written unless take is on. The caller holds the lock on the settings. */
create or replace function route_pick(ac uuid, c contacts, but uuid[], take boolean, out who uuid, out rule int, out why text, out f text, out a text) language plpgsql security definer set search_path = public as $$
declare s route_settings; r record; pool uuid[]; tz text; n int := 0; hit boolean := false; missed boolean := false; ids uuid[]; ws int[]; cs int[];
begin
  select * into s from route_settings where account_id = ac; select timezone into tz from accounts where id = ac;
  for r in select * from route_rules where account_id = ac order by position, created_at loop
    n := n + 1; if route_fits(c, r.field, r.answer) is distinct from r.is_not then rule := n; f := r.field; a := r.answer; pool := nullif(r.people, '{}'); hit := true; exit; end if;
  end loop;
  -- First the people of the rule. When none of them is free, everybody.
  for i in 1..case when pool is null then 1 else 2 end loop
    if i = 2 then pool := null; end if;
    select array_agg(z.user_id order by z.score desc, z.last_at nulls first, z.user_id), array_agg(z.weight order by z.score desc, z.last_at nulls first, z.user_id), array_agg(z.score order by z.score desc, z.last_at nulls first, z.user_id) into ids, ws, cs from (
      select m.user_id, coalesce(p.weight, 1) as weight, coalesce(p.credit, 0) + coalesce(p.weight, 1) as score, p.last_at from (select distinct user_id from memberships where account_id = ac) m left join route_people p on p.account_id = ac and p.user_id = m.user_id
      where (pool is null and coalesce(p.is_on, true) or m.user_id = any(pool)) and m.user_id <> all(but) and (p.away_until is null or p.away_until <= now())
        and (p.day_max is null or (select count(*) from route_log l where l.account_id = ac and l.user_id = m.user_id and l.at >= (date_trunc('day', now() at time zone tz) at time zone tz)) < p.day_max)
        and (p.hours is null or p.hours = '{}' or exists (select 1 from jsonb_array_elements(p.hours -> extract(isodow from now() at time zone tz)::int::text) h where (now() at time zone tz)::time >= (h->>0)::time and ((h->>1) = '24:00' or (now() at time zone tz)::time < (h->>1)::time)))
        and not ((p.hours is null or p.hours = '{}') and pf_rest(ac, m.user_id))
        and not (coalesce(s.skip_away, true) and (pf_gone(ac, m.user_id) is not null or exists (select 1 from appointment_people x join appointments y on y.id = x.appointment_id where x.account_id = ac and x.user_id = m.user_id and x.active and y.calendar_id is null and x.busy @> now() and upper(x.busy) - lower(x.busy) >= interval '3 hours')
          or exists (select 1 from outside_events o where o.account_id = ac and o.user_id = m.user_id and o.busy @> now() and upper(o.busy) - lower(o.busy) >= interval '3 hours')))) z;
    who := ids[1]; if who is not null then exit; end if; if i = 1 and pool is not null then missed := true; end if;
  end loop;
  why := case when who is null then 'Nobody is free' when missed then 'Nobody of the rule was free' when hit then 'Rule' else 'Next in turn' end;
  if who is not null and take then
    insert into route_people (agency_id, account_id, user_id, weight, credit, last_at) select s.agency_id, ac, x.i, x.w, x.c - case when x.i = who then (select sum(y) from unnest(ws) y) else 0 end, case when x.i = who then clock_timestamp() end from unnest(ids, ws, cs) x(i, w, c)
      on conflict (account_id, user_id) do update set credit = excluded.credit, last_at = coalesce(excluded.last_at, route_people.last_at);
  end if;
end $$;
revoke all on function route_pick(uuid, contacts, uuid[], boolean) from public;
/** Gives a contact to somebody. Two that arrive together wait for each other here, so the turn is always right. first: only when nobody has it yet. Otherwise it is passed on. */
create or replace function route_contact(k uuid, first boolean default true) returns uuid language plpgsql security definer set search_path = public as $$
declare c contacts; s route_settings; p record; tz text; h jsonb; old uuid; n int := 1; tried uuid[] := '{}'; quiet boolean := coalesce(current_setting('app.quiet', true), '') = 'on';
begin
  select * into c from contacts where id = k and deleted_at is null; if not found or not (app_scope() = 'system' or app_account() = c.account_id) then return null; end if;
  select * into s from route_settings where account_id = c.account_id for update; if not found or not s.is_on or not may(c.account_id, 'deals') then return null; end if;
  select * into c from contacts where id = k for no key update; if first and c.owner_id is not null then return c.owner_id; end if;
  if not first then select array_agg(distinct user_id), count(*) + 1 into tried, n from route_log where contact_id = k and user_id is not null; tried := coalesce(tried, '{}'); end if;
  select * into p from route_pick(c.account_id, c, tried, true); select timezone into tz from accounts where id = c.account_id;
  if p.who is null then
    if first and not exists (select 1 from route_log where contact_id = k and status = 'Waiting') then insert into route_log (agency_id, account_id, contact_id, rule, why, field, answer, status) values (c.agency_id, c.account_id, k, p.rule, p.why, p.f, p.a, 'Waiting'); end if; return null;
  end if;
  select nullif(hours, '{}') into h from route_people where account_id = c.account_id and user_id = p.who;
  -- The clock of passing on runs in the working hours of the profile when lead routing has none.
  if h is null and pf_acts(c.account_id, 'hours') then select jsonb_object_agg(i::text, w.v), coalesce(max(nullif(x.data->>'timezone', '')), tz) into h, tz from pf_people x, generate_series(1, 7) i, lateral (select x.data->'week'->((array['MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY','SUNDAY'])[i]) as v) w where x.user_id = p.who and jsonb_typeof(w.v) = 'array'; end if;
  update contacts set owner_id = p.who, updated_at = now() where id = k; delete from route_log where contact_id = k and status = 'Waiting';
  insert into route_log (agency_id, account_id, contact_id, user_id, rule, why, field, answer, tries, due_at) values (c.agency_id, c.account_id, k, p.who, p.rule, case when first then p.why else 'Passed on' end, p.f, p.a, n, case when s.pass_min is not null and not quiet then pf_until(c.account_id, now(), s.pass_min, coalesce(h, '{}'), tz) end);
  if not quiet and not exists (select 1 from notice_prefs x where x.account_id = c.account_id and x.user_id = p.who and x.kind = 'lead' and not x.app and not x.mail) then
    insert into notices (agency_id, account_id, user_id, kind, title, body, go, contact_id) values (c.agency_id, c.account_id, p.who, 'lead', case when first then 'You have a new contact' else 'A contact was passed on to you' end, c.name, 'contact/' || k, k); end if;
  return p.who;
end $$;
revoke all on function route_contact(uuid, boolean) from public; grant execute on function route_contact(uuid, boolean) to nexus_app;
