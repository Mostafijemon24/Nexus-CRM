-- Calls over WhatsApp. The sound goes straight between the browser and Meta; here is who rings, who answered, and recordings that a browser made.

/* call_set: what was chosen here: { hours: always|open|own, own, days: [{date, from, to}], callback, voice: {on, after, words, lang}, record, notice }. call_state: what Meta said when it was last asked. */
alter table wa_numbers add column call_set jsonb not null default '{}', add column call_state jsonb, add column call_seen timestamptz;

/* A call while it runs, and for two days after, because news can come twice and in the wrong order. offer, answer: the technical description that both sides exchange.
   ring: who may answer. no: who does not want this one. seen: whose browser has shown it. tab: the one browser that has the call; beat_at: its last sign of life. ext_id: the ID at Meta, unknown until it has answered. */
create table wa_calls (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, message_id uuid, contact_id uuid, ours text not null, ext_id text, is_out boolean not null, state text not null check (state in ('ringing', 'taken', 'live', 'ended')),
  offer text, answer text, ring uuid[] not null default '{}', no uuid[] not null default '{}', seen uuid[] not null default '{}', user_id uuid references users on delete set null, tab text, shown boolean not null default false, -- it rings at the other side
  record boolean not null default false, why text, beat_at timestamptz, live_at timestamptz, ended_at timestamptz, at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (message_id, account_id) references messages (id, account_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, unique (id, account_id), unique (account_id, ext_id));
create index on wa_calls (account_id) where state <> 'ended'; create index on wa_calls (message_id);

/* Recordings made in the browser. key: how messages.recordings names it: {"sid": "own:<key>"}. data: empty as long as the pieces come in. */
create table wa_sounds (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, message_id uuid not null, key text not null, type text not null, seconds int not null default 0, data bytea, beat_at timestamptz not null default now(), at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (message_id, account_id) references messages (id, account_id) on delete cascade, unique (id, account_id), unique (message_id, key));
create table wa_sound_parts (
  sound_id uuid not null, agency_id uuid not null, account_id uuid not null, n int not null, data bytea not null, primary key (sound_id, n),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (sound_id, account_id) references wa_sounds (id, account_id) on delete cascade);
create index on wa_sounds (beat_at) where data is null;
select tenant('wa_calls', true), tenant('wa_sounds', true), tenant('wa_sound_parts', true);

/* Browsers wait for this. Only what they show counts, not every sign of life. */
create function on_wa_call() returns trigger language plpgsql as $$ begin perform pg_notify('wa_calls', new.account_id::text); return null; end $$;
create trigger wa_call_new after insert on wa_calls for each row execute function on_wa_call();
create trigger wa_call_new2 after update on wa_calls for each row when (new.state <> old.state or new.no <> old.no or new.shown <> old.shown or new.answer is distinct from old.answer or new.ext_id is distinct from old.ext_id) execute function on_wa_call();

/* When a message does not name a recording any more, whoever took it away, the sound goes too. */
create function on_sound_gone() returns trigger language plpgsql as $$ begin delete from wa_sounds s where s.message_id = new.id and s.data is not null and not new.recordings @> jsonb_build_array(jsonb_build_object('sid', 'own:' || s.key)); return null; end $$;
create trigger sound_gone after update of recordings on messages for each row when (old.recordings is distinct from new.recordings and old.channel = 'Call') execute function on_sound_gone();

/* Voicemail comes as a voice message that carries the ID of the call. The missed call says so. Nothing starts twice because of it. */
create function on_wa_voicemail() returns trigger language plpgsql as $$ declare q text := current_setting('app.quiet', true); begin
  perform set_config('app.quiet', 'on', true); update messages m set status = 'Voicemail' from wa_calls c where c.account_id = new.account_id and c.ext_id = new.provider_id and m.id = c.message_id and m.status = 'Missed'; perform set_config('app.quiet', coalesce(q, ''), true); return null; end $$;
create trigger wa_voicemail after insert on messages for each row when (new.channel = 'WhatsApp' and not new.is_out and new.provider_id is not null) execute function on_wa_voicemail();
