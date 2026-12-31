-- Calls over WhatsApp that run through our own sound service (server/voice-bridge): AI agents, passing on, holding, several people, recording on the server.

/* bridged: the sound goes through our service and not straight to a browser. plan: the AI agent that takes the call: { agent, after }: after so many seconds, 0 at once.
   held: the caller hears music. rec: a recording runs, or waits. */
alter table wa_calls add column bridged boolean not null default false, add column plan jsonb, add column held boolean not null default false, add column rec text check (rec in ('on', 'paused'));

/* Everybody of the team in a call that runs through our service, and everybody who is asked to come in. how: now (the call is handed over at once), ask (they talk first), join (all together), take (answered it or started it).
   by_id: who asked them; empty: the AI agent did. beat_at: the last sign of life of the browser. They go with the call, two days after it. */
create table wv_legs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, call_id uuid not null, user_id uuid not null references users on delete cascade, by_id uuid references users on delete set null,
  how text not null check (how in ('take', 'now', 'ask', 'join')), state text not null check (state in ('ringing', 'on', 'left', 'no')), tab text, beat_at timestamptz not null default now(), at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (call_id, account_id) references wa_calls (id, account_id) on delete cascade, unique (id, account_id));
create index on wv_legs (call_id); create index on wv_legs (account_id, user_id) where state = 'ringing';
select tenant('wv_legs', true);

/* The same line that browsers wait on for calls. */
create trigger wv_leg_new after insert on wv_legs for each row execute function on_wa_call();
create trigger wv_leg_new2 after update on wv_legs for each row when (new.state <> old.state) execute function on_wa_call();
create trigger wv_call_new after update on wa_calls for each row when (new.held <> old.held or new.rec is distinct from old.rec or new.plan is distinct from old.plan or new.user_id is distinct from old.user_id) execute function on_wa_call();
