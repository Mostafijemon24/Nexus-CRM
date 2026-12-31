/* Live lessons of courses: a planned lesson has a room of its own. data of the lesson: starts, length in minutes, need in percent, remind, replay. */
alter table lessons drop constraint lessons_kind_check;
alter table lessons add constraint lessons_kind_check check (kind in ('Text', 'Video', 'Audio', 'Download', 'Quiz', 'Assignment', 'Live'));
create index on lessons (account_id) where kind = 'Live';
alter table vr_meetings add column lesson_id uuid, add column told jsonb not null default '[]', -- told: which reminders went out
  add constraint vr_meetings_lesson foreign key (lesson_id, account_id) references lessons (id, account_id) on delete set null (lesson_id);
create unique index on vr_meetings (lesson_id);
create policy vr_look on lessons for select using (app_scope() = 'system');

/* Recordings are sent to the backup places like other big files. */
alter table vr_recordings add column sound_size bigint not null default 0;
alter table file_copies drop constraint file_copies_dir_check;
alter table file_copies add constraint file_copies_dir_check check (dir in ('media', 'courses', 'video', 'video-sound'));
