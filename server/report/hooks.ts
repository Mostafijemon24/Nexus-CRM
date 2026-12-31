// Outgoing webhooks: tells other systems what happened, signed, with new tries and a log.
import type { FastifyInstance } from 'fastify';
import { createHmac } from 'node:crypto';
import { call } from '../campaigns.ts';
import { barred } from '../law/hipaa.ts';
import { open, seal, token } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, id, limit, text } from '../http.ts';
import { at, type Acc } from '../crud.ts';
import { notify } from '../notify.ts';

const SYS = { scope: 'system' } as const;
/** Everything that can be sent out: the same things that can start an automation. */
export const EVENTS: Record<string, string> = { contact_new: 'A contact is added', contact_changed: 'A contact changes', tag_added: 'A tag is added', tag_removed: 'A tag is removed', opted_out: 'Somebody opts out', replied: 'The customer writes', call: 'A phone call ends', form: 'A form is sent', booked: 'A visit is booked', moved: 'A visit gets a new time', visit: 'The status of a visit changes', deal_new: 'A deal is added', deal_stage: 'A deal moves to a stage', deal_status: 'A deal is won, lost or opened', invoice: 'An invoice changes', paid: 'A payment comes in', subscription: 'A subscription changes', document: 'A document changes', note: 'A note is written', task_new: 'A task is added', task_done: 'A task is done', meta_ad: 'Somebody writes after pressing an ad', meta_tap: 'Somebody presses a button in WhatsApp, Messenger or Instagram', comment: 'Somebody comments on Facebook or Instagram', lead_form: 'A lead form on Facebook or Instagram is sent' };
/** Minutes until the next try: five more tries within 24 hours. */
const AGAIN = [1, 10, 60, 300, 1080];
export const signed = (secret: string, body: string, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const PERSON = 'id, name, email, phone, company, source, tags, custom, owner_id, created_at';
async function body(q: Q, s: any) {
  const d = s.data || {}, one = async (k: string, sql: string) => d[k] ? { [k]: await q.one(sql, [d[k]]) || null } : {};
  return JSON.stringify({ id: s.id, event: s.event, at: s.at, account: s.account_id, test: !!d.test, contact: s.contact_id ? await q.one(`select ${PERSON} from contacts where id = $1`, [s.contact_id]) || null : d.contact || null, data: { ...d, contact: undefined, test: undefined,
    ...await one('appointment', 'select id, title, starts_at, ends_at, status, calendar_id from appointments where id = $1'), ...await one('deal', 'select id, name, value::float8 as value, status, stage_id, pipeline_id, source from deals where id = $1'), ...await one('entry', 'select id, form_id, design_id, answers, page, at from form_entries where id = $1'), ...await one('invoice', 'select id, number, title, status, currency, total, paid, due_on::text as due_on from invoices where id = $1'), ...await one('task', 'select id, title, due_on::text as due_on, priority, done_at from tasks where id = $1') } });
}
export const secretFor = (h: { id: string; secret_enc: string }) => open(h.secret_enc, 'rp_hook:' + h.id);
/** Adds one and gives back its secret, which is shown only now. */
export async function addHook(q: Q, a: { agency: string; account: string }, h: { name: string; url: string; events: string[] }) {
  if (h.url.length > 1000 || !/^https?:\/\/[^\s/]+/i.test(h.url)) fail(400, 'Enter a full web address', 'url'); const ev = [...new Set(h.events)].filter(e => EVENTS[e]); if (!ev.length) fail(400, 'Choose at least one event', 'events'); if ((await q.one('select count(*)::int n from rp_hooks'))!.n >= 50) fail(409, 'There is no room for more of these');
  const s = 'whsec_' + token(), r = (await q.one('insert into rp_hooks (agency_id, account_id, name, url, events) values ($1, $2, $3, $4, $5) returning id', [a.agency, a.account, h.name, h.url, ev]))!; await q.all('update rp_hooks set secret_enc = $2 where id = $1', [r.id, seal(s, 'rp_hook:' + r.id)]); return { id: r.id as string, secret: s };
}
async function one(s: any) {
  const a = { agency: s.agency_id, account: s.account_id }, scope = { scope: 'account', ...a } as const; let error: string | null = null, code: number | null = null; const began = Date.now();
  const x = await tx(scope, async q => { const h = await q.one('select * from rp_hooks where id = $1', [s.hook_id]); if (!h) return null; const no = await barred(q, a.account, 'webhook'); if (no) { await q.all(`update rp_sends set status = 'Failed', error = $2 where id = $1`, [s.id, no]); return null } const b = s.body || await body(q, s); if (!s.body) await q.all('update rp_sends set body = $2 where id = $1', [s.id, b]); return { h, b } }); if (!x) return;
  try { const r = await call(x.h.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-nexus-event': s.event, 'x-nexus-delivery': s.id, 'x-nexus-signature': signed(secretFor(x.h), x.b) }, body: x.b, ms: 10_000 }); code = r.status; if (r.status < 200 || r.status > 299) error = `The other side answered with ${r.status}` } catch (e) { error = String((e as Error).message || 'Unknown problem').slice(0, 300) }
  const wait = error && code !== 410 && !s.data?.test ? AGAIN[s.tries - 1] : undefined;
  await tx(scope, async q => {
    await q.all(`update rp_sends set status = $2, code = $3, error = $4, ms = $5, next_at = now() + coalesce($6::int, 0) * interval '1 minute' where id = $1`, [s.id, !error ? 'Sent' : wait ? 'Waiting' : 'Failed', code, error, Date.now() - began, wait ?? null]);
    const h = (await q.one(`update rp_hooks set error = $2, bad_since = case when $2::text is null then null else coalesce(bad_since, now()) end where id = $1 returning *`, [s.hook_id, error]))!;
    // An address that has not worked for three days, or that says it is gone, is turned off, and the team hears about it.
    if (h.is_on && error && !wait && (code === 410 || +h.bad_since < Date.now() - 3 * 86400_000)) { await q.all('update rp_hooks set is_on = false where id = $1', [h.id]); await notify(q, a, { kind: 'link.broken', title: 'A webhook was turned off', text: `${h.name}: ${error}`, go: 'set-api' }) }
  });
}
export async function send() {
  const l = await tx(SYS, q => q.all(`with j as (select id from rp_sends where status in ('Waiting', 'Sending') and next_at <= now() order by next_at limit 60 for update skip locked) update rp_sends s set status = 'Sending', tries = tries + 1, next_at = now() + interval '5 minutes' from j where s.id = j.id returning s.*`)); let i = 0;
  await Promise.all(Array.from({ length: Math.min(8, l.length) }, async () => { while (i < l.length) await one(l[i++]).catch(e => console.error('webhook:', e.message)) })); return l.length;
}

export default async function (app: FastifyInstance) {
  const B = '/api/accounts/:acc/report/hooks', log = (q: Q, r: any, c: Acc, did: string, n: string) => audit(q, r, c.me, did, n, at(c));
  const own = async (q: Q, i: unknown) => await q.one('select * from rp_hooks where id = $1 for update', [id(i)]) || fail(404, 'Not found');
  app.get(B, async r => { const c = await account(r, 'admin'); return await tx(c.scope, async q => ({ events: EVENTS, rows: await q.all(`select h.id, h.name, h.url, h.events, h.is_on, h.error, h.created_at, (select count(*)::int from rp_sends s where s.hook_id = h.id and s.status = 'Sent' and s.at > now() - interval '7 days') as sent, (select count(*)::int from rp_sends s where s.hook_id = h.id and s.status = 'Failed' and s.at > now() - interval '7 days') as failed, (select max(at) from rp_sends s where s.hook_id = h.id) as last_at from rp_hooks h order by h.created_at`) })) });
  app.post(B, async r => { const c = await account(r, 'admin'), b = r.body as any; return await tx(c.scope, async q => { const x = await addHook(q, at(c), { name: text(b?.name, 'name', 80), url: text(b.url, 'an address', 1000, 1, 'url'), events: Array.isArray(b.events) ? b.events : [] }); await log(q, r, c, 'Added a webhook', b.name); return x }) });
  app.put(B + '/:id', async r => { const c = await account(r, 'admin'), b = r.body as any; return await tx(c.scope, async q => {
    const h = await own(q, (r.params as any).id), url = b.url === undefined ? h.url : text(b.url, 'an address', 1000, 1, 'url'), ev = Array.isArray(b.events) ? b.events.filter((e: string) => EVENTS[e]) : h.events; if (!/^https?:\/\/[^\s/]+/i.test(url)) fail(400, 'Enter a full web address', 'url'); if (!ev.length) fail(400, 'Choose at least one event', 'events');
    await q.all('update rp_hooks set name = $2, url = $3, events = $4, is_on = $5, bad_since = case when $5 then null else bad_since end, error = case when $5 and not is_on then null else error end where id = $1', [h.id, b.name === undefined ? h.name : text(b.name, 'name', 80), url, ev, b.on === undefined ? h.is_on : !!b.on]); let secret; if (b.fresh) { secret = 'whsec_' + token(); await q.all('update rp_hooks set secret_enc = $2 where id = $1', [h.id, seal(secret, 'rp_hook:' + h.id)]) } await log(q, r, c, 'Changed a webhook', h.name); return { secret };
  }) });
  app.delete(B + '/:id', async r => { const c = await account(r, 'admin'); await tx(c.scope, async q => { const h = await own(q, (r.params as any).id); await q.all('delete from rp_hooks where id = $1', [h.id]); await log(q, r, c, 'Deleted a webhook', h.name) }); return {} });
  /** Sends one made-up event at once and says what the other side answered. */
  app.post(B + '/:id/test', async r => { const c = await account(r, 'admin'); await limit('hooktest:' + c.account.id, 20, 10); const s = await tx(c.scope, async q => { const h = await own(q, (r.params as any).id); return (await q.one(`insert into rp_sends (agency_id, account_id, hook_id, event, data, status, tries, next_at) values ($1, $2, $3, $4, $5, 'Sending', 1, now() + interval '5 minutes') returning *`, [c.agency.id, c.account.id, h.id, h.events[0], { test: true, contact: { id: '00000000-0000-0000-0000-000000000000', name: 'Test person', email: 'test@example.com', phone: null, tags: ['test'] } }]))! }); await one(s); return (await tx(c.scope, q => q.one('select id, status, code, error, ms from rp_sends where id = $1', [s.id])))! });
  app.get(B + '/log', async r => { const c = await account(r, 'admin'), z = r.query as any, off = Math.max(0, Math.floor(Number(z.offset)) || 0), v = [z.hook ? id(z.hook) : null, ['Waiting', 'Sent', 'Failed'].includes(z.status) ? z.status : '']; return await tx(c.scope, async q => { const w = `from rp_sends s join rp_hooks h on h.id = s.hook_id where ($1::uuid is null or s.hook_id = $1) and ($2 = '' or s.status = $2)`; return { total: (await q.one(`select count(*)::int n ${w}`, v))!.n, rows: await q.all(`select s.id, s.event, s.status, s.tries, s.next_at, s.code, s.error, s.ms, s.at, s.body, h.name, h.url ${w} order by s.at desc, s.id limit 50 offset ${off}`, v) } }) });
  app.post(B + '/log/:id/again', async r => { const c = await account(r, 'admin'); await tx(c.scope, async q => { if (!(await q.all(`update rp_sends set status = 'Waiting', tries = 0, next_at = now(), error = null, code = null where id = $1 and status in ('Sent', 'Failed') returning id`, [id((r.params as any).id)])).length) fail(409, 'This one is on its way already') }); return {} });
}
