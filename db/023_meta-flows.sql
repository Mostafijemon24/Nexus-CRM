-- WhatsApp in campaigns, sequences, manual actions and automations.

/* vals: what stands for each variable of the templates: {"a": {"body.1": "{{first_name}}"}, "b": {}}. template_b: the second text of an A/B test. wa_number: the number at Meta that sends; empty: the main one.
   note: why it rests right now, although nothing is wrong (the daily limit of WhatsApp). */
alter table campaigns add column vals jsonb not null default '{}', add column template_b uuid, add column wa_number text, add column note text;

alter table manual_actions drop constraint manual_actions_kind_check, add constraint manual_actions_kind_check check (kind in ('Call', 'SMS', 'WhatsApp'));

/* Whoever wants no more WhatsApp messages leaves the sales sequences, like with texts and email. */
drop trigger selling on contacts;
create trigger selling after update on contacts for each row when ((new.no_email and not old.no_email) or (new.no_sms and not old.no_sms) or (new.no_wa and not old.no_wa) or (new.deleted_at is not null and old.deleted_at is null)) execute function on_selling_contact();

/* What an automation asks Meta to do that is not a message: blocking somebody, answering a comment. The person rests at the step until it is done. */
create table meta_jobs (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, contact_id uuid not null, run_id uuid not null references workflow_runs on delete cascade, kind text not null check (kind in ('block', 'answer', 'private')), data jsonb not null default '{}',
  status text not null default 'Waiting' check (status in ('Waiting', 'Working', 'Done', 'Failed')), tries int not null default 0, error text, next_at timestamptz not null default now(), at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade);
create index on meta_jobs (next_at) where status in ('Waiting', 'Working');
create index on messages (contact_id, at desc) where channel = 'WhatsApp' and not is_out;
create index on messages (account_id, at) where channel = 'WhatsApp' and is_out;
select tenant('meta_jobs', true);
