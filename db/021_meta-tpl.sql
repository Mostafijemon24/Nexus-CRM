-- WhatsApp templates and WhatsApp forms: what people write before Meta has seen it, and the answers to forms.

/* title: the name for people. draft: changes that Meta has not seen yet, as the editor knows them. place: where the header with a map leads. sent_kind: the category that Meta knows. edits: when an approved template was changed, because Meta counts that. */
alter table wa_templates add title text not null default '', add place jsonb, add ttl int, add draft jsonb, add rev int not null default 1, add edits timestamptz[] not null default '{}', add tip text, add sent_kind text, add next_kind text, add next_at timestamptz;
/* after: what happens with an answer ({"tags": []}). live: the questions as Meta has them now, so that answers to them can still be read. own: false when it was made at Meta. */
alter table wa_flows add cats text[] not null default '{OTHER}', add after jsonb not null default '{}', add live jsonb, add rev int not null default 1, add own boolean not null default true, add preview text, add preview_until timestamptz, add synced_at timestamptz, add created_by uuid references users on delete set null;
create unique index on wa_templates (account_id, ext_id) where ext_id is not null;
create unique index on wa_flows (account_id, ext_id) where ext_id is not null;

create table wa_answers (
  id uuid primary key default gen_random_uuid(), agency_id uuid not null, account_id uuid not null, flow_id uuid, contact_id uuid, message_id uuid, form text not null default '', -- the name of the form at that time
  answers jsonb not null default '[]', -- [{"id": "k3f9", "q": "Your question", "a": "Yes"}]
  at timestamptz not null default now(),
  foreign key (account_id, agency_id) references accounts (id, agency_id) on delete cascade, foreign key (flow_id, account_id) references wa_flows (id, account_id) on delete set null (flow_id), foreign key (contact_id, account_id) references contacts (id, account_id) on delete cascade, foreign key (message_id, account_id) references messages (id, account_id) on delete set null (message_id), unique (id, account_id), unique (account_id, message_id));
create index on wa_answers (flow_id, at desc); create index on wa_answers (contact_id, at desc);
select tenant('wa_answers', true);

/* How often each template was sent and read. */
create index messages_template on messages ((extra->'template'->>'id'), at) where extra ? 'template';

/* Headers of templates can be a video or a PDF. */
alter table assets drop constraint assets_type_check, add constraint assets_type_check check (type in ('image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'application/pdf'));
