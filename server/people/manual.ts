// Calls and texts that an automation or a person has put down for somebody to do by hand.
import type { FastifyInstance } from 'fastify';
import { at, crud } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, id, isId, maybe, oneOf } from '../http.ts';
import { notify } from '../notify.ts';
import { merge } from '../fill.ts';
import { contactOf, personOf, PEOPLE } from '../routes/deals.ts';
import type { Card, Place } from '../registry.ts';
import { local } from './bulk.ts';

type New = { contact: string; kind: 'Call' | 'SMS' | 'WhatsApp'; text: string; who: string | null; due: Date; flow?: string; run?: string; by?: string };
export async function add(q: Q, a: Place, m: New) {
  const i = (await q.one('insert into manual_actions (agency_id, account_id, contact_id, kind, text, assignee_id, due_at, workflow_id, run_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id', [a.agency, a.account, m.contact, m.kind, m.text, m.who, m.due, m.flow || null, m.run || null]))!.id as string;
  if (m.who || m.flow) await notify(q, a, { kind: 'manual', title: m.kind === 'Call' ? 'Somebody is waiting for your call' : m.kind === 'WhatsApp' ? 'Somebody is waiting for a WhatsApp message from you' : 'Somebody is waiting for a text message from you', text: (await q.one('select name from contacts where id = $1', [m.contact]))!.name, go: 'manual', contact: m.contact, to: [m.who], but: m.by }); return i;
}
/** The step of an automation. It can wait until a person has done it. */
export async function step({ q, at: a, r, n, v }: any) {
  if (r.wait?.for === 'manual') { const x = await q.one('select status from manual_actions where id = $1', [r.wait.id]); if (x?.status === 'Pending' && new Date(r.wait.until) > new Date()) return { wait: r.wait, wake: new Date(r.wait.until) }; return { log: { status: x?.status === 'Completed' ? 'Done' : 'Skipped', text: x?.status === 'Completed' ? 'It was done' : 'It was not done' }, data: { waited: x?.status === 'Completed' ? 'yes' : 'no' } } }
  const own = (await q.one('select owner_id from contacts where id = $1', [r.contact_id])).owner_id, who = isId(n.who) && await q.one('select 1 from memberships where user_id = $1', [n.who]) ? n.who : own, i = await add(q, a, { contact: r.contact_id, kind: n.kind === 'SMS' || n.kind === 'WhatsApp' ? n.kind : 'Call', text: merge(n.text || '', await v()).trim().slice(0, 1600), who, due: new Date(Date.now() + Math.min(Math.max(Number(n.hours) || 0, 0), 8760) * 3600_000), flow: r.workflow_id, run: r.id });
  const log = { status: n.hold && !r.fast ? 'Waiting' : 'Done', text: n.kind === 'WhatsApp' ? 'Put down a WhatsApp message for a person to send' : n.kind === 'SMS' ? 'Put down a text message for a person to send' : 'Put down a call for a person to make' }; if (!n.hold || r.fast) return { log }; const until = new Date(Date.now() + Math.min(Math.max(Number(n.days) || 7, 1), 365) * 86400_000); return { log, wait: { for: 'manual', id: i, until }, wake: until };
}
export async function card(q: Q, _a: Place, contact: string): Promise<Card | null> { const l = await q.all(`select kind, text, due_at from manual_actions where contact_id = $1 and status = 'Pending' order by due_at limit 5`, [contact]); return l.length ? { title: 'Waiting for a person', icon: 'list-checks', go: 'manual', rows: l.map(x => ({ text: x.kind === 'SMS' ? 'Text message' : x.kind === 'WhatsApp' ? 'WhatsApp message' : 'Call', note: x.due_at.toISOString(), tr: true as const })) } : null }
export default async function (app: FastifyInstance) {
  crud(app, {
    path: 'manual', table: 'manual_actions', what: 'a manual action', own: 'x.assignee_id', search: ['k.name', 'k.phone', 'x.text'], join: 'join contacts k on k.id = x.contact_id and k.deleted_at is null left join users u on u.id = x.assignee_id left join workflows w on w.id = x.workflow_id left join users b on b.id = x.done_by', select: 'x.*, k.name, k.phone, k.email, k.no_sms, k.no_calls, k.no_wa, u.name as assignee, w.name as flow, b.name as done_name',
    order: `x.status = 'Pending' desc, case when x.status = 'Pending' then x.due_at end, x.done_at desc nulls last, x.id`, filter: { status: 'x.status = ?', kind: 'x.kind = ?', assignee: 'x.assignee_id = ?::uuid' },
    read: async (b, q, c, old) => { const k = await contactOf(q, c, b.contact_id), due = b.due_at ? await local(q, c, b.due_at) : new Date(); if (!k) fail(400, 'Choose a contact from the list', 'contact_id'); if (isNaN(+due)) fail(400, 'Enter a full date', 'due_at'); if (old && old.status !== 'Pending') fail(409, 'This is already done'); return { contact_id: k!.id, kind: oneOf(b.kind, ['Call', 'SMS', 'WhatsApp'] as const, 'what to do'), text: maybe(b.text, 'text', 1600) || '', assignee_id: await personOf(q, c, b.assignee_id, 'assignee_id'), due_at: due } },
    saved: async (q, c, _i, d, old) => { if (d.assignee_id && d.assignee_id !== old?.assignee_id) await notify(q, at(c), { kind: 'manual', title: d.kind === 'Call' ? 'Somebody is waiting for your call' : d.kind === 'WhatsApp' ? 'Somebody is waiting for a WhatsApp message from you' : 'Somebody is waiting for a text message from you', text: (await q.one('select name from contacts where id = $1', [d.contact_id]))!.name, go: 'manual', contact: d.contact_id as string, to: [d.assignee_id as string], but: c.me.id }) },
    extra: async (q, c) => ({ people: await q.all(PEOPLE), waiting: (await q.one(`select count(*)::int n from manual_actions x join contacts k on k.id = x.contact_id and k.deleted_at is null where x.status = 'Pending' and ($1::uuid is null or x.assignee_id = $1)`, [c.onlyMine ? c.me.id : null]))!.n }),
  });
  app.post('/api/accounts/:acc/manual/:id/status', async r => {
    const c = await account(r), s = oneOf((r.body as any)?.status, ['Pending', 'Completed', 'Skipped'] as const, 'a status'); await tx(c.scope, async q => {
      const x = await q.one('select * from manual_actions where id = $1 and ($2::uuid is null or assignee_id = $2) for update', [id((r.params as any).id), c.onlyMine ? c.me.id : null]) || fail(404, 'Not found'); if (x.status === s) return;
      await q.all(`update manual_actions set status = $2, done_by = case when $2 = 'Pending' then null else $3::uuid end, done_at = case when $2 = 'Pending' then null else now() end where id = $1`, [x.id, s, c.me.id]);
      if (s !== 'Pending' && x.run_id) await q.all(`update workflow_runs set wake_at = now() where id = $1 and status = 'Active' and wait->>'for' = 'manual' and wait->>'id' = $2`, [x.run_id, x.id]); await audit(q, r, c.me, s === 'Completed' ? 'Did a manual action' : s === 'Skipped' ? 'Skipped a manual action' : 'Opened a manual action again', x.kind, { agency: c.agency.id, account: c.account.id });
    }); return {};
  });
}
