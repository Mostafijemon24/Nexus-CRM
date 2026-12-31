/* Which keys somebody made while they had a login that was not theirs. Agency keys only knew the name of the maker. */
alter table agency_keys add column user_id uuid references users on delete set null;
update agency_keys k set user_id = (select l.user_id from audit_log l join users u on u.id = l.user_id where l.agency_id = k.agency_id and l.action = 'Made an agency key' and l.item = k.name and l.at between k.created_at - interval '1 minute' and k.created_at + interval '1 minute' order by l.id desc limit 1);
alter table lg_events drop constraint lg_events_kind_check;
alter table lg_events add constraint lg_events_kind_check check (kind in ('login', 'password', 'two_off', 'passkey', 'key', 'admin', 'keys'));
/* The keys of one login that still work. Only names and the last letters, and only for the login code. */
create function lg_keys(usr uuid, since timestamptz) returns table (agency uuid, account uuid, place text, what text, name text, hint text, made timestamptz) language plpgsql stable security definer set search_path = public as $$ begin
  if app_scope() <> 'auth' then raise exception 'Only for the login'; end if;
  return query select k.* from (
    select r.agency_id, r.account_id, a.name as place, 'API key', r.name, r.hint, r.created_at from rp_keys r join accounts a on a.id = r.account_id where r.user_id = usr and r.revoked_at is null
    union all select m.agency_id, m.account_id, a.name, 'MCP key', m.name, m.hint, m.created_at from mcp_keys m join accounts a on a.id = m.account_id where m.user_id = usr
    union all select g.agency_id, null, '', 'Agency key', g.name, '…' || g.hint, g.created_at from agency_keys g where g.user_id = usr and g.status = 'Active') k
    where since is null or k.created_at >= since order by k.created_at; end $$;
revoke all on function lg_keys(uuid, timestamptz) from public; grant execute on function lg_keys(uuid, timestamptz) to nexus_app;
