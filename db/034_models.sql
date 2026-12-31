-- More AI companies than one: which model does which job, prices of models, and videos made with AI or from slides.

/* model stays the first choice for everything. A model of another company is written as company:model. */
alter table ai_settings
  add column other text, -- answers when the first one does not
  add column jobs jsonb not null default '{}', -- {"chat": {"model": "...", "other": "..."}}
  add column facts jsonb not null default '{}', -- models that were added: name, price for a million tokens, what they can do
  add column rules jsonb not null default '{}'; -- agency: {"off": ["groq"]}, companies that its accounts may not use

/* The keys that an account may use: its own, and what the agency shares. Other rows of the agency stay hidden. */
create function md_keys() returns table (id uuid, account_id uuid, kind text, label text, config jsonb, secret_enc text, error text) language sql stable security definer set search_path = public as $$
  select c.id, c.account_id, c.kind, c.label, c.config, c.secret_enc, c.error from connections c
  where c.agency_id = app_agency() and c.user_id is null and c.kind in ('openai', 'gemini', 'openrouter', 'mistral', 'deepseek', 'groq', 'aiserver', 'runway')
    and case app_scope() when 'account' then c.account_id = app_account() or (c.account_id is null and coalesce((c.config->>'shared')::boolean, false)) when 'agency' then c.account_id is null else false end
  order by c.created_at desc $$;
/* What went wrong with a key. An account may say this about the key of its agency, and nothing else. */
create function md_told(p_id uuid, p_error text) returns void language sql security definer set search_path = public as $$
  update connections set error = left(p_error, 300), checked_at = now() where id = p_id and agency_id = app_agency() and (account_id is null or account_id = app_account()) and app_scope() in ('account', 'agency') and error is distinct from left(p_error, 300) $$;
revoke all on function md_keys(), md_told(uuid, text) from public; grant execute on function md_keys(), md_told(uuid, text) to nexus_app;

/* Videos. how: ai = filmed by the model of a company, slides = put together on this server from pictures, words and sound. */
alter table media_files add constraint md_media_one unique (id, account_id); alter table creations add constraint md_creation_one unique (id, account_id);
create table md_videos (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, user_id uuid references users on delete set null,
  how text not null check (how in ('ai', 'slides')), name text not null, about text not null default '', model text, key text check (key in ('own', 'agency')), connection_id uuid references connections on delete set null,
  data jsonb not null default '{}', -- ai: shape, seconds, quality, sound, picture. slides: size, slides, music, voice
  est numeric(14, 6), cost numeric(14, 6), hold_id uuid, ext text,
  status text not null default 'Waiting' check (status in ('Preparing', 'Waiting', 'Working', 'Done', 'Failed', 'Stopped')), part int not null default 0, error text,
  media_id uuid, creation_id uuid, tries int not null default 0, due_at timestamptz not null default now(), lease_until timestamptz, created_at timestamptz not null default now(), began_at timestamptz, done_at timestamptz,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, unique (id, account_id),
  foreign key (media_id, account_id) references media_files (id, account_id) on delete set null (media_id),
  foreign key (creation_id, account_id) references creations (id, account_id) on delete set null (creation_id));
create index on md_videos (account_id, created_at desc); create index on md_videos (due_at) where status in ('Waiting', 'Working'); create index on md_videos (media_id); create index on md_videos (creation_id); create index on md_videos (connection_id);
select tenant('md_videos', true);
/* The drawn pictures of a slide video, only until the video is made. */
create table md_parts (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, video_id uuid not null, slide int not null, kind text not null check (kind in ('pic', 'over', 'sub')), n int not null default 0, data bytea not null,
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (video_id, account_id) references md_videos (id, account_id) on delete cascade, unique (video_id, slide, kind, n));
create index on md_parts (account_id);
select tenant('md_parts', true);

/* A video takes longer than an answer, so its money stays set aside longer. */
create or replace function ai_sweep() returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if app_scope() <> 'system' then raise exception 'wrong scope'; end if;
  with h as (delete from ai_holds where at < now() - case when feature = 'Video with AI' then interval '4 hours' else interval '15 minutes' end returning *)
  insert into ai_usage (agency_id, account_id, account_name, feature, model, key, cost, status, note, ref, user_id) select h.agency_id, h.account_id, a.name, h.feature, h.model, h.key, h.est, 'Interrupted', 'The server stopped. The highest possible price was counted.', h.ref, h.user_id from h join accounts a on a.id = h.account_id;
  get diagnostics n = row_count; return n;
end $$;
