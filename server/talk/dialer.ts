// Call lists: one contact after the other, only when it is a decent time for them, never somebody who does not want calls. And the scripts for it.
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { crud, at as atOf, j, type Acc } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { audience, start } from '../flows.ts';
import { merge, values } from '../fill.ts';
import { account, fail, id, isId, limit, maybe, oneOf, text } from '../http.ts';
import { channel, phoneOf, type At } from '../talk.ts';
import { tell } from '../pay/money.ts';
import { api, e164, say, twiml, TwilioError } from '../twilio.ts';
import { loginOf } from '../routes/channels.ts';
import { MINE, mineOf } from '../routes/inbox.ts';
import { callable, clock, hours, zonesOf } from './zones.ts';
import { VOICE } from './menus.ts';
import { callCheck, check, closed, lawOf, whereIs } from '../law/tele.ts';
import { machineFrom, message } from '../line/machine.ts';
import { pick, pooled } from '../line/pools.ts';
import { sounds } from '../line/settings.ts';

export type Step = { id: string; kind: 'say' | 'ask'; text: string; options?: { text: string; to: string }[]; field?: string; to?: string };
const str = (v: unknown, n: number) => typeof v === 'string' ? v.replace(/\0/g, '').trim().slice(0, n) : '', ref = (v: unknown) => /^[\w-]{1,20}$/.test(String(v)) ? String(v) : '';
/** Reads the lines of a script. A line is said, or it is a question whose answer can lead to another line. */
export function scriptSteps(v: unknown): Step[] {
  const l = (Array.isArray(v) ? v : []).slice(0, 100).map((x: any): Step => ({ id: ref(x?.id) || randomBytes(4).toString('hex'), kind: x?.kind === 'ask' ? 'ask' : 'say', text: str(x?.text, 2000), ...(ref(x?.to) ? { to: ref(x.to) } : {}), ...(x?.kind === 'ask' ? { options: (Array.isArray(x.options) ? x.options : []).slice(0, 12).map((o: any) => ({ text: str(o?.text, 200), to: ref(o?.to) })).filter((o: any) => o.text), field: /^[a-z0-9_]{1,60}$/.test(x.field) ? x.field : '' } : {}) })).filter(x => x.text), have = new Set(l.map(x => x.id)); if (have.size !== l.length) fail(400, 'Two lines have the same number');
  for (const s of l) { if (s.to && s.to !== 'end' && !have.has(s.to)) delete s.to; for (const o of s.options || []) if (o.to && o.to !== 'end' && !have.has(o.to)) o.to = '' } return l;
}
export const OUTCOMES = ['Appointment booked', 'Follow up later', 'Question answered', 'Left voicemail', 'Wrong number', 'Not interested', 'No answer', 'Do not call again'];
/** After how many hours somebody is tried again. Everything else ends the matter. */
const AGAIN: Record<string, number> = { 'No answer': 4, 'Left voicemail': 24, 'Follow up later': 24 };
/** What a call with this result means for the place in the list. */
export const settle = async (q: Q, item: string, outcome: string, note: string | null = null) => {
  const i = await q.one(`update call_items i set outcome = $2, note = coalesce($3, i.note), locked_at = null, status = case when $4::int > 0 and i.tries < l.tries then 'Waiting' else 'Done' end, user_id = case when $4::int > 0 and i.tries < l.tries then null else i.user_id end, next_at = now() + $4::int * interval '1 hour', done_at = case when $4::int > 0 and i.tries < l.tries then null else now() end from call_lists l where l.id = i.list_id and i.id = $1 returning i.*`, [item, outcome, note, AGAIN[outcome] || 0]);
  if (i?.message_id) await q.all(`update messages set extra = coalesce(extra, '{}') || jsonb_build_object('outcome', $2::text) where id = $1`, [i.message_id, outcome]); return i;
};

const zoneOf = (phone: string | null, dial: string, own: string) => zonesOf(e164(phone, dial), own);
const free = (q: Q, list: string) => q.all(`update call_items set status = 'Waiting', user_id = null, locked_at = null where list_id = $1 and status = 'Calling' and locked_at < now() - interval '30 minutes'`, [list]);
/** Takes the next people for whom it is a decent time. Two people of the team never get the same one. */
export async function claim(q: Q, c: Acc, l: any, dial: string, many: number): Promise<string[]> {
  await free(q, l.id); const h = hours(l.hours), got: string[] = [], cand = await q.all(`select i.id, c.phone, c.id as contact, c.custom from call_items i join contacts c on c.id = i.contact_id where i.list_id = $2 and i.status = 'Waiting' and i.next_at <= now() and c.deleted_at is null and not c.no_calls and coalesce(c.phone, '') <> '' and ${MINE} order by i.position, i.id limit 20000`, [mineOf(c), l.id]), law = await lawOf(q, c.account.id);
  for (const x of cand) { const p = e164(x.phone, dial); if (!p || !callable(zonesOf(p, c.account.timezone), h)) continue; if (law) { const w = whereIs(law, p, x.custom); if (w && closed(law, w, 'Call', new Date())) continue; const v = await callCheck(q, atOf(c), law, { contact: x.contact, phone: p, kind: 'Call' }); if (v.stop || v.wait) continue } if (await q.one(`update call_items set status = 'Calling', user_id = $2, locked_at = now() where id = $1 and status = 'Waiting' returning id`, [x.id, c.me.id])) got.push(x.id); if (got.length >= many) break } return got;
}
/** Why the calling laws forbid a call right now. */
async function lawful(q: Q, c: Acc, dial: string, rows: any[]) { const law = await lawOf(q, c.account.id); if (law) for (const x of rows) { const p = x.status === 'Waiting' && !x.no_calls && e164(x.phone, dial); if (!p) continue; const v = await check(q, law, { contact: x.contact_id, phone: p, kind: 'Call' }); if (v.stop || v.wait) { x.ok = false; x.why = v.stop || v.why } } return rows }
const listOf = async (q: Q, r: any) => await q.one('select * from call_lists where id = $1', [id(r.params.id)]) || fail(404, 'Not found');
const dialOf = async (q: Q) => (await channel(q, 'twilio'))?.config.dial || '';
/** Everything the screen shows about the person who is called. */
export async function itemView(q: Q, c: Acc, i: string) {
  const at = atOf(c), x = await q.one(`select i.id, i.status, i.tries, i.outcome, i.note, i.message_id, c.id as contact_id, c.name, c.phone, c.email, c.company, c.tags, c.custom, c.no_calls, c.no_sms, c.no_wa, (select max(m.at) from messages m where m.contact_id = c.id) as seen, (select note from messages m where m.contact_id = c.id and m.channel = 'Call' and coalesce(m.note, '') <> '' order by m.at desc limit 1) as last_note, l.script_id, (l.voicemail <> '' or l.voicemail_sound is not null) as can_drop from call_items i join contacts c on c.id = i.contact_id join call_lists l on l.id = i.list_id where i.id = $1`, [i]); if (!x) return null;
  const z = zoneOf(x.phone, await dialOf(q), c.account.timezone); return { ...x, custom: undefined, time: clock(z[0]!).time, zone: z[0], script: x.script_id ? await scriptFor(q, at, x.script_id, x.contact_id) : null };
}
export async function scriptFor(q: Q, at: At, script: string, contact: string | null) {
  const s = await q.one('select id, name, steps from call_scripts where id = $1', [script]); if (!s) return null; const v = contact ? await values(q, at, contact) : {}; return { ...s, steps: s.steps.map((x: Step) => ({ ...x, text: contact ? merge(x.text, v) : x.text })) };
}
/** People for a list: with tags, from a source, of one person, or chosen one by one. */
async function add(q: Q, c: Acc, list: string, b: any) {
  const ids = Array.isArray(b?.contacts) ? b.contacts.filter(isId).slice(0, 20000) : b?.who ? await audience(q, b.who) : []; if (!ids.length) return 0;
  return (await q.all(`insert into call_items (agency_id, account_id, list_id, contact_id, position) select $1, $2, $3, k.id, (select coalesce(max(position), 0) from call_items where list_id = $3) + row_number() over (order by k.created_at, k.id) from contacts k where k.id = any($4::uuid[]) and k.deleted_at is null and coalesce(k.phone, '') <> '' on conflict do nothing returning id`, [c.agency.id, c.account.id, list, ids])).length;
}
const PICK = `(select count(*)::int from call_items i where i.list_id = x.id)`;

export async function dialRoutes(app: FastifyInstance) {
  crud(app, { path: 'call-scripts', table: 'call_scripts', what: 'a call script', own: 'all', need: 'admin', search: ['x.name'], order: 'x.updated_at desc', max: 500, filter: { used: `x.used_for in ('Both', ?) and x.is_on` },
    read: b => ({ name: text(b.name, 'name', 120), used_for: oneOf(b.used_for || 'Outbound', ['Inbound', 'Outbound', 'Both'], 'a use'), steps: j(scriptSteps(b.steps)), is_on: b.is_on !== false, updated_at: new Date() }), show: x => ({ ...x, questions: x.steps.filter((s: Step) => s.kind === 'ask').length }) });
  const S = '/api/accounts/:acc/call-scripts', L = '/api/accounts/:acc/call-lists';
  const mine = async (q: Q, c: Acc, contact: unknown) => await q.one(`select c.id from contacts c where ${MINE} and c.id = $2 and c.deleted_at is null`, [mineOf(c), id(contact)]) || fail(404, 'Not found');
  /** A script with the words of one contact, and what was already answered in this call. */
  app.get(S + '/:id/for/:contact', async r => { const c = await account(r), p = r.params as any, m = (r.query as any).message; return await tx(c.scope, async q => { await mine(q, c, p.contact); const s = await scriptFor(q, atOf(c), id(p.id), p.contact); if (!s) return fail(404, 'Not found'); return { ...s, answers: isId(m) ? (await q.one('select answers from call_answers where script_id = $1 and message_id = $2 and contact_id = $3', [s.id, m, p.contact]))?.answers || [] : [] } }) });
  /** Keeps what was said. The answer also goes into a field of the contact when the question has one. */
  app.post(S + '/:id/answers', async r => {
    const c = await account(r), b = r.body as any; return await tx(c.scope, async q => {
      const s = await q.one('select id, steps from call_scripts where id = $1', [id((r.params as any).id)]); if (!s) return fail(404, 'Not found'); await mine(q, c, b?.contact_id); const m = isId(b?.message_id) ? (await q.one('select id from messages where id = $1 and contact_id = $2', [b.message_id, b.contact_id]))?.id || null : null, l: any[] = [], set: Record<string, string> = {};
      for (const a of Array.isArray(b?.answers) ? b.answers.slice(0, 100) : []) { const st = s.steps.find((x: Step) => x.id === a?.id && x.kind === 'ask'), v = str(a?.a, 1000); if (!st || !v) continue; l.push({ id: st.id, q: st.text, a: v }); if (st.field) set[st.field] = v }
      if (!l.length) return { saved: 0 }; const known = (await q.all('select key, type, options from custom_fields where key = any($1)', [Object.keys(set)])).filter(f => f.type === 'text' || f.type === 'select' && f.options.includes(set[f.key])).map(f => f.key as string), custom = Object.fromEntries(known.map(k => [k, set[k]]));
      if (m) await q.all('insert into call_answers (agency_id, account_id, contact_id, script_id, message_id, user_id, answers) values ($1, $2, $3, $4, $5, $6, $7) on conflict (message_id, script_id) do update set answers = excluded.answers, at = now()', [c.agency.id, c.account.id, b.contact_id, s.id, m, c.me.id, j(l)]); else await q.all('insert into call_answers (agency_id, account_id, contact_id, script_id, user_id, answers) values ($1, $2, $3, $4, $5, $6)', [c.agency.id, c.account.id, b.contact_id, s.id, c.me.id, j(l)]);
      if (known.length) await q.all('update contacts set custom = custom || $2, updated_at = now() where id = $1', [b.contact_id, j(custom)]); return { saved: l.length };
    });
  });

  crud(app, { path: 'call-lists', table: 'call_lists', what: 'a call list', own: 'all', search: ['x.name'], max: 1000,
    select: `x.*, s.name as script, ${PICK} as total, (select count(*)::int from call_items i where i.list_id = x.id and i.status = 'Done') as done, (select count(*)::int from call_items i join contacts k on k.id = i.contact_id where i.list_id = x.id and i.status = 'Waiting' and not k.no_calls and k.deleted_at is null) as waiting`, join: 'left join call_scripts s on s.id = x.script_id',
    read: async (b, q, c) => {
      if (c.onlyMine) fail(403, 'You do not have access to this'); const s = isId(b.script_id) ? await q.one('select id from call_scripts where id = $1', [b.script_id]) : null, n = b.phone ? await q.one('select phone from numbers where voice and phone = $1', [String(b.phone)]) : null, h = hours(b.hours); if (h.from >= h.to) fail(400, 'The end must be later than the start', 'to'); if (!h.days.length) fail(400, 'Choose at least one day', 'days');
      return { name: text(b.name, 'name', 120), script_id: s?.id || null, phone: n?.phone || null, hours: j(h), voicemail: maybe(b.voicemail, 'voicemail', 1000) || '', lang: VOICE[b.lang] ? b.lang : 'en-US', lines: Number(b.lines) === 3 ? 3 : 1, record: !!b.record, tries: Math.min(10, Math.max(1, Math.round(Number(b.tries)) || 3)), ...await machineFrom(q, b) };
    },
    saved: async (q, c, i, _row, old, b) => { if (!old) { await q.all('update call_lists set created_by = $2 where id = $1', [i, c.me.id]); if (!await add(q, c, i, b)) fail(400, 'Nobody with a phone number fits this choice', 'tags') } }, gone: async (_q, c) => { if (c.onlyMine) fail(403, 'You do not have access to this') },
    extra: async q => ({ numbers: await q.all('select phone, label, record from numbers where voice order by is_main desc, created_at'), scripts: await q.all(`select id, name from call_scripts where is_on and used_for <> 'Inbound' order by lower(name)`), tags: (await q.all('select distinct unnest(tags) t from contacts where deleted_at is null order by 1 limit 200')).map(x => x.t), langs: VOICE, pool: (await pooled(q)).dialer || null, sounds: await sounds(q) }) });
  app.post(L + '/:id/contacts', async r => { const c = await account(r); if (c.onlyMine) fail(403, 'You do not have access to this'); return await tx(c.scope, async q => { const l = await listOf(q, r), n = await add(q, c, l.id, r.body); if (!n) fail(400, 'Nobody new with a phone number fits this choice', 'tags'); return { added: n } }) });
  app.get(L + '/:id/queue', async r => {
    const c = await account(r), z = r.query as any, off = Math.max(0, Math.floor(Number(z.offset)) || 0), st = ['Waiting', 'Done', 'Skipped'].includes(z.show) ? z.show : ''; return await tx(c.scope, async q => {
      const l = await listOf(q, r), dial = await dialOf(q), h = hours(l.hours), rows = await q.all(`select i.id, i.status, i.tries, i.outcome, i.next_at, i.done_at, c.id as contact_id, c.name, c.phone, c.no_calls, u.name as who, (select d.machine from dial_calls d where d.message_id = i.message_id) as machine from call_items i join contacts c on c.id = i.contact_id left join users u on u.id = i.user_id where i.list_id = $2 and c.deleted_at is null and ${MINE} and ($3 = '' or i.status = $3) order by array_position(array['Calling', 'Waiting', 'Skipped', 'Done'], i.status), case when i.status = 'Waiting' then i.position end, i.done_at desc nulls last, i.id limit 50 offset $4`, [mineOf(c), l.id, st, off]);
      return { list: { ...l, script: l.script_id ? (await q.one('select name from call_scripts where id = $1', [l.script_id]))?.name : null }, rows: await lawful(q, c, dial, rows.map(x => { const zs = zoneOf(x.phone, dial, c.account.timezone); return { ...x, time: clock(zs[0]!).time, ok: callable(zs, h) } })), ...await q.one(`select count(*)::int as total, (count(*) filter (where i.status = 'Done'))::int as done, (count(*) filter (where i.status = 'Waiting' and not c.no_calls))::int as waiting, (count(*) filter (where c.no_calls and i.status <> 'Done'))::int as blocked from call_items i join contacts c on c.id = i.contact_id where i.list_id = $2 and c.deleted_at is null and ${MINE}`, [mineOf(c), l.id]), numbers: await numbers(q, c, l.id), three: await ratio(q) };
    });
  });
  /** The next one. The person who still has somebody open gets the same one again. */
  app.post(L + '/:id/next', async r => {
    const c = await account(r); return await tx(c.scope, async q => {
      const l = await listOf(q, r), open = await q.one(`select i.id from call_items i join contacts c on c.id = i.contact_id where i.list_id = $2 and i.status = 'Calling' and i.user_id = $3 and ${MINE} order by i.locked_at limit 1`, [mineOf(c), l.id, c.me.id]); let i = open?.id as string | undefined;
      if (!i) [i] = await claim(q, c, l, await dialOf(q), 1); else await q.all('update call_items set locked_at = now() where id = $1', [i]); if (i) return { item: await itemView(q, c, i) };
      return { item: null, ...await q.one(`select (count(*) filter (where i.next_at <= now()))::int as closed, (count(*) filter (where i.next_at > now()))::int as later from call_items i join contacts c on c.id = i.contact_id where i.list_id = $2 and i.status = 'Waiting' and not c.no_calls and c.deleted_at is null and ${MINE}`, [mineOf(c), l.id]) };
    });
  });
  const item = async (q: Q, r: any, c: Acc) => await q.one(`select i.*, c.no_calls, c.phone from call_items i join contacts c on c.id = i.contact_id where i.list_id = $2 and i.id = $3 and ${MINE} for update of i`, [mineOf(c), id(r.params.id), id(r.params.item)]) || fail(404, 'Not found'), held = (x: any, c: Acc) => { if (x.status !== 'Calling' || x.user_id !== c.me.id) fail(409, 'This contact is not open for you any more') };
  app.post(L + '/:id/items/:item/skip', async r => { const c = await account(r); await tx(c.scope, async q => { const x = await item(q, r, c); if (x.status === 'Calling') held(x, c); await q.all(`update call_items set status = 'Skipped', locked_at = null, user_id = $2, done_at = now() where id = $1`, [x.id, c.me.id]) }); return {} });
  app.post(L + '/:id/items/:item/again', async r => { const c = await account(r); await tx(c.scope, async q => { const x = await item(q, r, c); if (x.status === 'Calling') fail(409, 'Somebody is calling this contact now'); await q.all(`update call_items set status = 'Waiting', tries = 0, next_at = now(), locked_at = null, user_id = null, done_at = null where id = $1`, [x.id]) }); return {} });
  /** Leaves everything as it is and gives the open contact back. */
  app.post(L + '/:id/pause', async r => { const c = await account(r); await tx(c.scope, async q => { const l = await listOf(q, r); await q.all(`update call_items set status = 'Waiting', user_id = null, locked_at = null where list_id = $1 and user_id = $2 and status = 'Calling'`, [l.id, c.me.id]) }); return {} });
  /** Asked right before the call: the clock may have moved on, or the person said "no calls" a minute ago. */
  app.post(L + '/:id/items/:item/ready', async r => { const c = await account(r); return await tx(c.scope, async q => { const l = await listOf(q, r), x = await item(q, r, c); held(x, c); if (x.no_calls) fail(409, 'This person does not want calls'); if (!callable(zoneOf(x.phone, await dialOf(q), c.account.timezone), hours(l.hours))) fail(409, 'It is too early or too late to call this person'); const p = e164(x.phone, await dialOf(q)), v = p ? await callCheck(q, atOf(c), await lawOf(q, c.account.id), { contact: x.contact_id, phone: p, kind: 'Call' }) : {}; if (v.stop || v.wait) fail(409, (v.stop || v.why)!); const n = await pick(q, atOf(c), { kind: 'voice', use: 'dialer', to: e164(x.phone, await dialOf(q)), contact: x.contact_id, asked: l.phone }); if (n?.when) fail(409, 'Every number of the pool has reached its limit for today'); return { number_id: n?.id, record: l.record } }) });
  app.post(L + '/:id/items/:item/called', async r => { const c = await account(r); await tx(c.scope, async q => { const x = await item(q, r, c); held(x, c); const m = await q.one(`select id from messages where id = $1 and contact_id = $2 and user_id = $3 and channel = 'Call'`, [id((r.body as any)?.message_id), x.contact_id, c.me.id]); if (!m) return fail(404, 'Not found'); if (await q.one('insert into dial_calls (agency_id, account_id, list_id, contact_id, message_id, user_id) values ($1, $2, $3, $4, $5, $6) on conflict (message_id) where message_id is not null do nothing returning id', [c.agency.id, c.account.id, x.list_id, x.contact_id, m.id, c.me.id])) await q.all('update call_items set message_id = $2, tries = tries + 1, locked_at = now() where id = $1', [x.id, m.id]) }); return {} });
  app.post(L + '/:id/items/:item/outcome', async r => {
    const c = await account(r), b = r.body as any, at = atOf(c), o = oneOf(b?.outcome, OUTCOMES, 'an outcome'), note = maybe(b?.note, 'note', 5000), then = oneOf(b?.next || 'none', ['none', 'task', 'booking', 'booking_wa', 'flow'], 'a next step'); return await tx(c.scope, async q => {
      const x = await item(q, r, c); held(x, c); const l = await listOf(q, r); if (x.message_id && note) await q.all('update messages set note = $2 where id = $1', [x.message_id, note]); if (x.message_id) await q.all('update dial_calls set outcome = $2 where message_id = $1', [x.message_id, o]); if (o === 'Do not call again') await q.all('update contacts set no_calls = true, updated_at = now() where id = $1', [x.contact_id]);
      if (then === 'task') await q.all(`insert into tasks (agency_id, account_id, title, note, due_on, assignee_id, created_by, contact_id) select $1, $2, $3, $4, (now() at time zone timezone)::date + 1, $5, $5, $6 from accounts where id = $2`, [at.agency, at.account, text(b.task || 'Follow up on our call', 'task', 200), note, c.me.id, x.contact_id]);
      if (then === 'booking' || then === 'booking_wa') { const v = await values(q, at, x.contact_id); if (!v.booking_link) fail(400, 'Make a booking calendar first', 'next'); const no = await tell(q, at, x.contact_id, then === 'booking' ? 'SMS' : 'WhatsApp', { key: 'dialer:' + x.id, ...(then === 'booking_wa' ? { use: 'call_text' as const, vars: { link: v.booking_link } } : {}), subject: v.business!, text: `${v.business}: ${v.booking_link}`, user: c.me.id }); if (no) fail(400, no, 'next') }
      if (then === 'flow') { const w = isId(b.flow_id) ? await q.one('select id, version from workflows where id = $1 and is_on and deleted_at is null', [b.flow_id]) : null; if (!w) return fail(400, 'Choose an automation that is on', 'flow_id'); await start(q, at, w as any, x.contact_id, { data: { text: note || o } }) }
      const s = (await settle(q, x.id, o, note))!; await q.all('select emit($1, $2, $3, $4, $5)', [at.agency, at.account, 'call_outcome', x.contact_id, j({ outcome: o, list: l.id, text: note || '' })]); return { status: s.status };
    });
  });
  /** The words of the list are read to the voicemail of the other side, while the person of the team goes on. */
  app.post(L + '/:id/items/:item/drop', async r => {
    const c = await account(r), { m, t, l } = await tx(c.scope, async q => { const l = await listOf(q, r), x = await item(q, r, c); held(x, c); const m = x.message_id ? await q.one('select * from messages where id = $1', [x.message_id]) : null; return { l, t: await phoneOf(q, m || {}), m, v: x } }); if (!l.voicemail && !l.voicemail_sound) fail(400, 'This list has no voicemail message'); if (!t || !m?.leg_id || m.status !== 'In progress') return fail(409, 'This call is not running any more'); await limit('drop:' + m.id, 1, 10);
    const words = await tx(c.scope, q => message(q, atOf(c), l, m.contact_id)); try { await api(loginOf(t), 'POST', `/Calls/${m.leg_id}.json`, { Twiml: twiml(words) }) } catch (e) { if (e instanceof TwilioError) return fail(409, e.message); throw e } await tx(c.scope, q => q.all('update dial_calls set dropped = true where message_id = $1', [m.id])); return {};
  });
}
/** Numbers of today, for the time zone of the account. People who only see their own contacts see their own calls. */
export const numbers = (q: Q, c: Acc, list: string) => q.one(`select count(*)::int as dialled, (count(*) filter (where d.result = 'Connected' or (d.round is null and coalesce(d.machine, '') not in ('Machine', 'Fax') and m.status in ('Answered', 'In progress'))))::int as connected, (count(*) filter (where d.outcome = 'Appointment booked'))::int as booked, coalesce(sum(m.seconds) filter (where d.result <> 'Abandoned'), 0)::int as talk, (count(*) filter (where d.dropped))::int as dropped, (count(*) filter (where d.machine in ('Machine', 'Fax')))::int as machines from dial_calls d left join messages m on m.id = d.message_id where d.list_id = $1 and ($2::uuid is null or d.user_id = $2) and d.at >= date_trunc('day', now() at time zone $3) at time zone $3`, [list, c.onlyMine ? c.me.id : null, c.account.timezone]);
/** How many people picked up and found nobody there, in the last 30 days. More than 3 in 100 is not allowed. */
export async function ratio(q: Q) { const x = (await q.one(`select (count(*) filter (where result = 'Abandoned'))::int as lost, (count(*) filter (where result in ('Abandoned', 'Connected')))::int as answered from dial_calls where round is not null and at > now() - interval '30 days'`))!; return { lost: x.lost as number, answered: x.answered as number, ok: x.lost <= Math.max(1, Math.floor(x.answered * .03)) } }
