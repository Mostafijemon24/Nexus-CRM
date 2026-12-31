// Tasks: what has to be done, by whom, and by when. Dates are in the time zone of the account.
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from '../db.ts';
import { account, fail, id, isId, maybe, oneOf, own, text } from '../http.ts';
import { contactOf, date, PEOPLE, personOf } from './deals.ts';

type Acc = Awaited<ReturnType<typeof account>>;
const B = '/api/accounts/:acc/tasks', MINE = '($1::uuid is null or t.assignee_id = $1 or t.created_by = $1)';
const mine = (c: Acc) => c.onlyMine ? c.me.id : null;
const SHOW = `t.id, t.title, t.note, to_char(t.due_on, 'YYYY-MM-DD') as due_on, to_char(t.due_time, 'HH24:MI') as due_time, t.priority, t.repeats, t.assignee_id, t.contact_id, t.deal_id, t.done_at, u.name as assignee, k.name as contact, d.name as deal`;
const FROM = 'from tasks t left join users u on u.id = t.assignee_id left join contacts k on k.id = t.contact_id left join deals d on d.id = t.deal_id';
/** $2 is the time zone. A task without a time is late from the next day on. */
const NOW = '(now() at time zone $2)', LATE = `(t.due_on < ${NOW}::date or (t.due_on = ${NOW}::date and t.due_time < ${NOW}::time))`;
export const LISTS: Record<string, string> = { open: 't.done_at is null', late: `t.done_at is null and ${LATE}`, today: `t.done_at is null and t.due_on = ${NOW}::date`, week: `t.done_at is null and t.due_on between ${NOW}::date and ${NOW}::date + 7`, done: 't.done_at is not null' };
export const counts = (q: Q, who: string | null, zone: string, only: string | null = null) => q.one(`select ${Object.entries(LISTS).map(([k, w]) => `count(*) filter (where ${w})::int as ${k}`).join(', ')} from tasks t where ${MINE} and ($3::uuid is null or t.assignee_id = $3)`, [who, zone, only]);
export const tasksOf = (q: Q, who: string | null, zone: string, col: 'contact_id' | 'deal_id', i: string) => q.all(`select ${SHOW}, ${LATE} as late ${FROM} where ${MINE} and t.${col} = $3 order by t.done_at nulls first, t.due_on nulls last limit 100`, [who, zone, i]);

export default async function (app: FastifyInstance) {
  app.get(B, async r => {
    const c = await account(r), z = r.query as any, v: unknown[] = [mine(c), c.account.timezone], w = [MINE, own(LISTS, z.list) || LISTS.open!], page = Math.min(Math.max(parseInt(z.page) || 1, 1), 2000), add = (s: string, x: unknown) => { v.push(x); w.push(s.replaceAll('?', '$' + v.length)) };
    if (z.who === 'nobody') w.push('t.assignee_id is null'); else if (isId(z.who)) add('t.assignee_id = ?', z.who); if (['Low', 'Medium', 'High'].includes(z.priority)) add('t.priority = ?', z.priority);
    for (const x of String(z.q || '').toLowerCase().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 5)) add('(lower(t.title) like ? or k.search like ? or lower(d.name) like ?)', `%${x.replace(/[\\%_]/g, '\\$&')}%`);
    const order = z.list === 'done' ? 't.done_at desc' : `t.due_on nulls last, t.due_time nulls last, array_position(array['High', 'Medium', 'Low'], t.priority), t.created_at`;
    return await tx(c.scope, async q => ({ counts: await counts(q, mine(c), c.account.timezone), page, total: (await q.one(`select count(*)::int as n, max($2::text) ${FROM} where ${w.join(' and ')}`, v)).n, people: await q.all(PEOPLE), rows: await q.all(`select ${SHOW}, ${LATE} as late ${FROM} where ${w.join(' and ')} order by ${order}, t.id limit 50 offset ${(page - 1) * 50}`, v) }));
  });
  const read = async (q: Q, c: Acc, b: any, old?: any) => {
    const time = maybe(b?.due_time, 'due_time', 5), due = date(b?.due_on, 'due_on'), repeats = oneOf(b.repeats || 'No', ['No', 'Daily', 'Weekly', 'Monthly'] as const, 'how often it repeats'); if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fail(400, 'Enter a full time', 'due_time'); if (time && !due) fail(400, 'Choose a day too', 'due_on'); if (repeats !== 'No' && !due) fail(400, 'A repeating task needs a day', 'due_on');
    let deal: string | null = null; if (b.deal_id) deal = (b.deal_id === old?.deal_id || (isId(b.deal_id) && await q.one('select 1 from deals where id = $1 and ($2::uuid is null or owner_id = $2)', [b.deal_id, mine(c)]))) ? b.deal_id : fail(400, 'Choose a deal from the list', 'deal_id');
    // Somebody who sees only their own work can still hand a task back to the person who gave it.
    return { title: text(b.title, 'what has to be done', 200, 1, 'title'), note: maybe(b.note, 'note', 5000), due, time, priority: oneOf(b.priority || 'Medium', ['Low', 'Medium', 'High'] as const, 'a priority'), repeats, who: c.onlyMine && old ? old.assignee_id : await personOf(q, c, b.assignee_id, 'assignee_id'), contact: b.contact_id && b.contact_id === old?.contact_id ? b.contact_id : (await contactOf(q, c, b.contact_id))?.id || null, deal };
  };
  const one = async (q: Q, c: Acc, i: string) => await q.one(`select t.*, to_char(t.due_on, 'YYYY-MM-DD') as due from tasks t where ${MINE} and t.id = $2 for update`, [mine(c), i]) || fail(404, 'Not found');
  app.post(B, async r => { const c = await account(r); return await tx(c.scope, async q => { const t = await read(q, c, r.body); return await q.one('insert into tasks (agency_id, account_id, title, note, due_on, due_time, priority, repeats, assignee_id, contact_id, deal_id, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id', [c.agency.id, c.account.id, t.title, t.note, t.due, t.time, t.priority, t.repeats, t.who, t.contact, t.deal, c.me.id]) }) });
  app.get(B + '/:id', async r => { const c = await account(r); return await tx(c.scope, async q => ({ ...await q.one(`select ${SHOW} ${FROM} where ${MINE} and t.id = $2`, [mine(c), id((r.params as any).id)]) || fail(404, 'Not found'), people: await q.all(PEOPLE) })) });
  app.put(B + '/:id', async r => { const c = await account(r); await tx(c.scope, async q => { const o = await one(q, c, id((r.params as any).id)), t = await read(q, c, r.body, o); await q.all('update tasks set title = $2, note = $3, due_on = $4, due_time = $5, priority = $6, repeats = $7, assignee_id = $8, contact_id = $9, deal_id = $10 where id = $1', [o.id, t.title, t.note, t.due, t.time, t.priority, t.repeats, t.who, t.contact, t.deal]) }); return {} });
  /** Done. A repeating task makes the next one, on the first day of its rhythm that is not in the past. */
  app.post(B + '/:id/done', async r => {
    const c = await account(r), on = (r.body as any)?.done !== false; return await tx(c.scope, async q => {
      const t = await one(q, c, id((r.params as any).id)); if (on === !!t.done_at) return {};
      if (!on) { await q.all('update tasks set done_at = null, done_by = null where id = $1', [t.id]); if (t.next_id) { await q.all('delete from tasks where id = $1 and done_at is null', [t.next_id]); await q.all('update tasks set next_id = null where id = $1', [t.id]) } return {} }
      let next: string | null = null; if (t.repeats !== 'No' && t.due_on) next = (await q.one(`insert into tasks (agency_id, account_id, title, note, due_on, due_time, priority, repeats, assignee_id, created_by, contact_id, deal_id) select agency_id, account_id, title, note, (select min(x)::date from (select due_on + n * case repeats when 'Daily' then interval '1 day' when 'Weekly' then interval '7 days' else interval '1 month' end as x from generate_series(1, 4000) n) s where x > due_on and x::date >= (now() at time zone $2)::date), due_time, priority, repeats, assignee_id, created_by, contact_id, deal_id from tasks where id = $1 returning id`, [t.id, c.account.timezone]))!.id;
      await q.all('update tasks set done_at = now(), done_by = $2, next_id = $3 where id = $1', [t.id, c.me.id, next]); return { next };
    });
  });
  app.delete(B + '/:id', async r => { const c = await account(r); await tx(c.scope, async q => { const t = await one(q, c, id((r.params as any).id)); await q.all('delete from tasks where id = $1', [t.id]) }); return {} });
}
