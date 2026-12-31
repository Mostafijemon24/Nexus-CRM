/* What the modules of 008 to 017 need from each other. */
-- The list of points is only ever added to, but when two contacts become one it has to follow.
grant update (contact_id) on loyalty_moves to nexus_app;

/* Big files lie on the disk of the server, not in the database: videos, sound, papers of courses. Each one is locked and sent to the connected places once. */
create table file_copies (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, dir text not null check (dir in ('media', 'courses')), file uuid not null, size bigint not null, key_enc text not null,
  stored jsonb not null default '[]', error text, seen_at timestamptz not null default now(), created_at timestamptz not null default now(), unique (account_id, dir, file));
create index on file_copies (dir, file);
select tenant('file_copies', true, true);

/* Finishing a course asks the surveys that wait for it. */
create function on_course_done() returns trigger language plpgsql security definer set search_path = public as $$ begin perform survey_ask(new.agency_id, new.account_id, 'course', new.contact_id, new.id); return null; end $$;
create trigger course_asks after update of done_at on member_access for each row when (new.done_at is not null and old.done_at is null and new.course_id is not null) execute function on_course_done();
