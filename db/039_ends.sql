-- Small ends of many areas: closed days in more places, expenses, ads at Microsoft, prices for websites, films.

/** The closed days of a business between two days. k: what asks (see pf_acts), nothing: whatever the switches say. */
create function pf_days(ac uuid, k text, a date, b date) returns setof text language sql stable security definer set search_path = public as $$
  select distinct to_char(d, 'YYYY-MM-DD') from accounts x, jsonb_array_elements(case jsonb_typeof(x.profile->'holidays') when 'array' then x.profile->'holidays' else '[]' end) h,
    lateral generate_series(greatest(a, (h->>'from')::date)::timestamp, least(b, coalesce(nullif(h->>'to', ''), h->>'from')::date)::timestamp, interval '1 day') d
  where x.id = ac and (k is null or pf_acts(ac, k)) order by 1 $$;
revoke all on function pf_days(uuid, text, date, date) from public; grant execute on function pf_days(uuid, text, date, date) to nexus_app;
