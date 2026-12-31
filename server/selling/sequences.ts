// Sales sequences: emails, texts, calls and tasks of one salesperson, in order, until the other person answers. The end (an answer, a booking, no more messages) is noticed by the database.
import type { FastifyInstance } from 'fastify';
import { at, crud, j, type Acc } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { homeOf, merge, values, type At } from '../fill.ts';
import { account, audit, fail, id, isId, limit, maybe, oneOf, text } from '../http.ts';
import { contactOf, PEOPLE } from '../routes/deals.ts';
import { channel, queue } from '../talk.ts';
import { e164 } from '../twilio.ts';
import { waChoices } from '../meta/flows-campaign.ts';
import { queueTemplate } from '../meta/out.ts';
import { pick } from '../line/pools.ts';

type Step = { id: string; t: 'Email' | 'SMS' | 'WhatsApp' | 'Call' | 'Task' | 'Wait'; template?: string; vals?: Record<string, string>; n?: number; unit?: 'hours' | 'days'; subject?: string; body?: string };
const KINDS = ['Email', 'SMS', 'WhatsApp', 'Call', 'Task', 'Wait'] as const, WORK = JSON.stringify(Object.fromEntries([1, 2, 3, 4, 5].map(d => [d, [['09:00', '17:00']]])));
const read = (v: unknown): Step[] => (Array.isArray(v) ? v : []).slice(0, 40).map((s: any, i: number) => {
  const t = oneOf(s?.t, KINDS, 'what happens'), k = /^(?!undefined|null)[a-z0-9]{4,12}$/.test(s.id) ? s.id : Math.random().toString(36).slice(2, 10).padEnd(6, '0'), f = 'step' + i;
  if (t === 'Wait') { const n = Number(s.n), unit = s.unit === 'hours' ? 'hours' : 'days'; if (!(Number.isInteger(n) && n >= 1 && n <= (unit === 'days' ? 180 : 72))) fail(400, 'Enter how long to wait', f); return { id: k, t, n, unit } }
  if (t === 'WhatsApp') return { id: k, t, template: isId(s.template) ? s.template : fail(400, 'Choose a template', f), vals: Object.fromEntries(Object.entries(s.vals || {}).filter(([x]) => /^(header|body|button)\.\w{1,60}$/.test(x)).slice(0, 60).map(([x, y]) => [x, String(y ?? '').slice(0, 600)])) };
  return { id: k, t, ...(t === 'Email' ? { subject: text(s.subject, 'a subject', 200, 1, f) } : {}), body: t === 'Call' ? maybe(s.body, f, 2000) || '' : text(s.body, t === 'Task' ? 'what to do' : 'a message', t === 'SMS' ? 1200 : 10000, 1, f) };
});
/** Puts people into a sequence. Whoever is already on the way, was deleted or wants no messages is left out. Returns how many came in. */
export async function enroll(q: Q, a: At, i: string, ids: string[], by: string | null): Promise<number> {
  const s = await q.one('select * from sequences where id = $1 and deleted_at is null for update', [i]); if (!s) return fail(404, 'Not found'); if (s.status !== 'Active') fail(409, 'Turn this sequence on first');
  const people = s.sender === 'people' ? (await q.all('select distinct user_id from memberships where user_id = any($1::uuid[])', [s.people])).map(x => x.user_id as string) : []; let n = 0;
  const all = await q.all('select id, owner_id from contacts where id = any($1::uuid[]) and deleted_at is null and not (no_email and no_sms and (no_wa or not $4)) and not exists (select 1 from sequence_people p where p.sequence_id = $2 and p.contact_id = contacts.id and p.status = $3)', [ids, i, 'Active', (s.steps as Step[]).some(x => x.t === 'WhatsApp')]);
  const have = new Map((await q.all(`select user_id, count(*)::int n from sequence_people where sequence_id = $1 and status = 'Active' group by 1`, [i])).map(x => [x.user_id as string, x.n as number]));
  for (const k of all) {
    const who = people.length ? people.includes(k.owner_id) ? k.owner_id : people.reduce((x, y) => (have.get(y) || 0) < (have.get(x) || 0) ? y : x) : k.owner_id || by; if (who) have.set(who, (have.get(who) || 0) + 1);
    n += (await q.all(`insert into sequence_people (agency_id, account_id, sequence_id, contact_id, user_id, created_by) values ($1, $2, $3, $4, $5, $6) on conflict (sequence_id, contact_id) where status = 'Active' do nothing returning id`, [a.agency, a.account, i, k.id, who, by])).length;
  } return n;
}
/** Everything that is due for one person: up to the next time to wait. */
async function walk(q: Q, a: At, p: any) {
  const s = (await q.one('select * from sequences where id = $1', [p.sequence_id]))!, h = await homeOf(q, a), steps = s.steps as Step[], log = (x: Step, status: string, note: string | null = null, message: string | null = null) => q.all('insert into sequence_log (agency_id, account_id, sequence_id, person_id, step, status, note, message_id) values ($1, $2, $3, $4, $5, $6, $7, $8)', [a.agency, a.account, s.id, p.id, x.id, status, note, message]);
  const k = (await q.one('select id, name, email, phone, no_sms, no_email, owner_id from contacts where id = $1', [p.contact_id]))!; let n = p.step as number, v: any = null;
  while (n < steps.length) {
    const x = steps[n]!;
    if (x.t === 'Wait') { await log(x, 'Done'); await q.all(`update sequence_people set step = $2, next_at = case when $4 = 'hours' then now() + $3 * interval '1 hour' else (now() at time zone $5 + $3 * interval '1 day') at time zone $5 end where id = $1`, [p.id, n + 1, x.n, x.unit, h.timezone]); return }
    if (s.workdays) { const o = (await q.one('select pf_until($3, now(), 0, $1::jsonb, $2) as t, now() as now', [WORK, h.timezone, a.account]))!; if (+o.t > +o.now) return void await q.all('update sequence_people set step = $2, next_at = $3 where id = $1', [p.id, n, o.t]) }
    if (!v) { const u = p.user_id ? await q.one('select name, email from users where id = $1', [p.user_id]) : null; v = { ...await values(q, a, k.id, {}, h), sender: u?.name || h.name, sender_email: u?.email || h.profile.email || '' } }
    if (x.t === 'Call' || x.t === 'Task') { const title = x.t === 'Call' ? `Call ${k.name}` : merge(x.body!, v).slice(0, 200); await q.all('insert into tasks (agency_id, account_id, title, note, due_on, assignee_id, contact_id) values ($1, $2, $3, $4, (now() at time zone $5)::date, $6, $7)', [a.agency, a.account, title, x.t === 'Call' ? merge(x.body || '', v) || null : null, h.timezone, p.user_id, k.id]); await log(x, 'Done') }
    else if (x.t === 'WhatsApp') {
      if (!await channel(q, 'whatsapp')) return void await q.all(`update sequence_people set step = $2, next_at = now() + interval '1 hour', why = $3 where id = $1`, [p.id, n, 'WhatsApp is not connected']);
      const m = await queueTemplate(q, a, { contact: k.id, template: x.template!, values: x.vals, own: v, home: h, auto: 'Sequence' }); if ('why' in m) await log(x, 'Skipped', m.why); else { await q.all('update messages set user_id = $2 where id = $1', [m.id, p.user_id]); await log(x, 'Done', null, m.id) }
    }
    else {
      const sms = x.t === 'SMS', c = await channel(q, sms ? 'twilio' : 'email'), num = sms ? await pick(q, a, { kind: 'sms', use: 'automations', to: e164(k.phone, c?.config.dial), contact: k.id }) : null;
      // Without a connection it waits. Everything else about this one person does not hold up the rest.
      if (!c || (sms && !num)) return void await q.all(`update sequence_people set step = $2, next_at = now() + interval '1 hour', why = $3 where id = $1`, [p.id, n, sms ? 'Text messages are not connected' : 'Email is not connected']);
      const to = sms ? e164(k.phone, c.config.dial) : k.email, no = (sms ? k.no_sms : k.no_email) ? 'They do not want messages' : !to ? sms ? 'No phone number' : 'No email address' : null;
      if (no) await log(x, 'Skipped', no);
      else { const m = await queue(q, a, { contact: k.id, channel: sms ? 'SMS' : 'Email', subject: sms ? null : merge(x.subject!, v).replace(/[\r\n]+/g, ' ').slice(0, 300), body: merge(x.body!, v), ours: sms ? num!.phone : c.config.address, theirs: to!, when: num?.when, auto: 'Sequence', bulk: !sms }); await q.all('update messages set user_id = $2 where id = $1', [m, p.user_id]); await log(x, 'Done', null, m) }
    } n++;
  }
  await q.all(`update sequence_people set step = $2, status = 'Done', why = null, ended_at = now() where id = $1`, [p.id, n]);
}
export async function sequenceRound() {
  const l = await tx({ scope: 'system' }, q => q.all(`select p.id, p.agency_id, p.account_id from sequence_people p join sequences s on s.id = p.sequence_id and s.status = 'Active' and s.deleted_at is null where p.status = 'Active' and p.next_at <= now() and may(p.account_id, 'deals') order by p.next_at limit 200`));
  for (const x of l) await tx({ scope: 'account', agency: x.agency_id, account: x.account_id }, async q => { const p = await q.one(`select * from sequence_people where id = $1 and status = 'Active' and next_at <= now() for update skip locked`, [x.id]); if (p) await walk(q, { agency: x.agency_id, account: x.account_id }, p) })
    .catch(async e => { console.error('sequence:', e.message); await tx({ scope: 'system' }, q => q.all(`update sequence_people set next_at = now() + interval '15 minutes' where id = $1`, [x.id])).catch(() => {}) });
}
const COUNT = `(select count(*)::int from sequence_people p where p.sequence_id = x.id`;
export async function sequences(app: FastifyInstance) {
  const B = '/api/accounts/:acc/sequences', team = (c: Acc) => { if (c.onlyMine) fail(403, 'You do not have access to this') }, MINE = '($1::uuid is null or k.owner_id = $1)', mine = (c: Acc) => c.onlyMine ? c.me.id : null;
  crud(app, { path: 'sequences', table: 'sequences', what: 'a sequence', where: 'x.deleted_at is null', soft: true, own: 'all', search: ['x.name'], filter: { status: 'x.status = ?' }, max: 500,
    select: `x.id, x.name, x.steps, x.sender, x.people, x.on_reply, x.on_booking, x.workdays, x.status, x.created_at, ${COUNT}) as total, ${COUNT} and p.status = 'Active') as active, ${COUNT} and p.replied_at is not null) as replied, ${COUNT} and p.booked_at is not null) as booked`,
    read: async (b, q, c, old) => { team(c); const l = read(b.steps), people = (await q.all('select distinct user_id from memberships where user_id = any($1::uuid[])', [(Array.isArray(b.people) ? b.people : []).filter(isId)])).map(x => x.user_id), sender = b.sender === 'people' ? 'people' : 'owner', status = oneOf(b.status || old?.status || 'Draft', ['Draft', 'Active', 'Paused'] as const, 'a status'); if (sender === 'people' && !people.length) fail(400, 'Choose at least one person', 'people'); if (status === 'Active' && !l.some(x => x.t !== 'Wait')) fail(400, 'Add at least one step first', 'steps'); return { name: text(b.name, 'name', 120), steps: j(l), sender, people, on_reply: b.on_reply !== false, on_booking: b.on_booking !== false, workdays: b.workdays !== false, status, ...(old ? {} : { created_by: c.me.id }) } },
    // People who are on the way stay at the step they were at, also when steps before it are new or gone.
    saved: async (q, _c, i, row, old) => { if (!old) return; const now = JSON.parse(row.steps) as Step[], was = old.steps as Step[]; if (JSON.stringify(now.map(x => x.id)) === JSON.stringify(was.map(x => x.id))) return; const map = was.map((x, n) => { for (let k = n; k < was.length; k++) { const at = now.findIndex(y => y.id === was[k]!.id); if (at >= 0) return at } return now.length }); map.push(now.length); await q.all(`update sequence_people set step = ($2::int[])[least(step, $3) + 1] where sequence_id = $1 and status = 'Active'`, [i, map, was.length]) },
    gone: async (q, c, x) => { team(c); await q.all(`update sequence_people set status = 'Stopped', why = 'The sequence was deleted', ended_at = now() where sequence_id = $1 and status = 'Active'`, [x.id]) },
    extra: async q => ({ team: await q.all(PEOPLE), email: !!await channel(q, 'email'), sms: !!await channel(q, 'twilio'), wa: await waChoices(q) }) });
  app.post(B + '/:id/status', async r => { const c = await account(r); team(c); const s = oneOf((r.body as any)?.status, ['Active', 'Paused'] as const, 'a status'); await tx(c.scope, async q => { const x = await q.one('select name, steps from sequences where id = $1 and deleted_at is null for update', [id((r.params as any).id)]); if (!x) return fail(404, 'Not found'); if (s === 'Active' && !x.steps.some((y: Step) => y.t !== 'Wait')) fail(409, 'Add at least one step first'); await q.all('update sequences set status = $2 where id = $1', [(r.params as any).id, s]); await audit(q, r, c.me, s === 'Active' ? 'Turned a sequence on' : 'Paused a sequence', x.name, at(c)) }); return {} });
  app.post(B + '/:id/people', async r => {
    const c = await account(r), ids = (Array.isArray((r.body as any)?.ids) ? (r.body as any).ids : []).filter(isId).slice(0, 1000), i = id((r.params as any).id); if (!ids.length) fail(400, 'Choose at least one contact', 'contact_id'); await limit('sequence:' + c.account.id, 200, 60);
    return await tx(c.scope, async q => { const own = (await q.all(`select k.id from contacts k where ${MINE} and k.id = any($2::uuid[])`, [mine(c), ids])).map(x => x.id), n = await enroll(q, at(c), i, own, c.me.id); await audit(q, r, c.me, 'Added people to a sequence', String(n), at(c)); return { n, left: ids.length - n } });
  });
  app.get(B + '/:id/people', async r => {
    const c = await account(r), i = id((r.params as any).id), z = r.query as any, off = Math.max(0, Math.floor(Number(z.offset)) || 0), st = ['Active', 'Done', 'Replied', 'Booked', 'Unsubscribed', 'Stopped'].includes(z.status) ? z.status : null; return await tx(c.scope, async q => {
      const s = await q.one('select id, name, steps, status, on_reply from sequences where id = $1 and deleted_at is null', [i]) || fail(404, 'Not found'), W = `p.sequence_id = $2 and ${MINE} and ($3::text is null or p.status = $3)`, v = [mine(c), i, st];
      return { ...s, total: (await q.one(`select count(*)::int n from sequence_people p join contacts k on k.id = p.contact_id where ${W}`, v))!.n, rows: await q.all(`select p.id, p.contact_id, k.name as contact, u.name as who, p.step, p.status, p.why, p.next_at, p.replied_at, p.booked_at, p.ended_at, p.created_at from sequence_people p join contacts k on k.id = p.contact_id left join users u on u.id = p.user_id where ${W} order by p.status = 'Active' desc, p.created_at desc, p.id limit 50 offset ${off}`, v),
        steps_n: await q.all(`select l.step, count(*) filter (where l.status = 'Done')::int as done, count(*) filter (where l.status = 'Skipped')::int as skipped, count(m.opened_at)::int as opened, count(*) filter (where m.status = 'Failed')::int as failed from sequence_log l left join messages m on m.id = l.message_id where l.sequence_id = $1 group by 1`, [i]) };
    });
  });
  app.post(B + '/people/:id/stop', async r => { const c = await account(r); await tx(c.scope, async q => { if (!await q.one(`update sequence_people p set status = 'Stopped', why = 'Taken out by hand', ended_at = now() from contacts k where k.id = p.contact_id and ${MINE} and p.id = $2 and p.status = 'Active' returning p.id`, [mine(c), id((r.params as any).id)])) fail(409, 'This person is not in it any more') }); return {} });
  /** For the buttons on other screens: the sequences somebody can be added to, and those one contact is in. */
  app.get(B + '/for/:contact', async r => { const c = await account(r); return await tx(c.scope, async q => { const k = (r.params as any).contact; if (k !== 'many') await contactOf(q, c, k); return { rows: await q.all(`select id, name from sequences where status = 'Active' and deleted_at is null order by name limit 500`) } }) });
}
export const sequenceCard = async (q: Q, _a: At, contact: string) => { const l = await q.all(`select s.id, s.name, p.status, p.step, jsonb_array_length(s.steps) as n from sequence_people p join sequences s on s.id = p.sequence_id where p.contact_id = $1 order by p.status = 'Active' desc, p.created_at desc limit 5`, [contact]); return l.length ? { title: 'Sequences', icon: 'list-checks', go: 'sequences', rows: l.map(x => ({ text: x.name as string, note: x.status === 'Active' ? `${Math.min(x.step + 1, x.n)} / ${x.n}` : undefined, go: 'sl-sequence/' + x.id, state: x.status as string })) } : null };
/** A step of an automation. */
export async function sequenceStep({ q, at: a, r, n }: any) {
  const s = isId(n.sequence) ? await q.one('select id, name, status from sequences where id = $1 and deleted_at is null', [n.sequence]) : null; if (!s) return { log: { status: 'Skipped', text: 'This sequence is gone' } }; if (s.status !== 'Active') return { log: { status: 'Skipped', text: 'This sequence is not on' } };
  return await enroll(q, a, s.id, [r.contact_id], null) ? { log: { status: 'Done', text: 'Added to ' + s.name } } : { log: { status: 'Skipped', text: 'Already in it, or does not want messages' } };
}
