/* A login that is taken back from whoever had it: the private address of the calendar and calendars of that person's own outside accounts end with it.
   The login code cannot reach these rows by itself, and it gets no more than this one act. */
create function lg_taken(usr uuid) returns void language plpgsql security definer set search_path = public as $$ begin
  if app_scope() <> 'auth' then raise exception 'Only for the login'; end if;
  delete from calendar_feeds where user_id = usr; delete from connections where user_id = usr; end $$;
revoke all on function lg_taken(uuid) from public; grant execute on function lg_taken(uuid) to nexus_app;
