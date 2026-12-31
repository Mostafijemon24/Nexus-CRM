/* Runs after everything of step 10: what 040 does for all functions, also for those that came after it. */
do $$ declare f regprocedure; begin
  for f in select oid from pg_proc where prosecdef and pronamespace = 'public'::regnamespace and not coalesce(proconfig, '{}') @> array['search_path=public, pg_temp'] loop execute format('alter function %s set search_path = public, pg_temp', f); end loop;
end $$;
