/* Who brought somebody into a team, and when they got their role. Accounts with health data let the agency in only when somebody says so whom the agency did not bring in a moment ago.
   Without a word about it, it was the agency: the careful answer. */
alter table memberships add column given_at timestamptz, add column by_agency boolean not null default true;
update memberships set given_at = created_at; alter table memberships alter column given_at set default now(), alter column given_at set not null;
alter table links add column by_agency boolean not null default true;
create function m2_given() returns trigger language plpgsql as $$ begin new.given_at := now(); return new; end $$;
create trigger m2_given before update of role on memberships for each row when (new.role is distinct from old.role) execute function m2_given();
/** Does an invitation by this person come from the agency? Also when the agency brought that person in less than 7 days ago. */
create function m2_from_agency(ag uuid, ac uuid, usr uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select ac is null or usr is null or exists (select 1 from memberships where user_id = usr and agency_id = ag and account_id is null)
    or not exists (select 1 from memberships where user_id = usr and account_id = ac and role = 'admin' and not (by_agency and given_at > now() - interval '7 days')) $$;
revoke all on function m2_from_agency(uuid, uuid, uuid) from public; grant execute on function m2_from_agency(uuid, uuid, uuid) to nexus_app;
