// Goals and the leaderboard. Every number is counted from deals, payments, bookings, calls and contacts at the moment somebody looks.
import type { FastifyInstance } from 'fastify';
import { at, crud } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { draw } from '../draw.ts';
import { homeOf, type At } from '../fill.ts';
import { account, fail, isId, oneOf, text } from '../http.ts';
import { notify } from '../notify.ts';
import { fx } from '../more1/rates.ts';
import { PEOPLE } from '../routes/deals.ts';

export const METRICS = ['income', 'won', 'paid', 'bookings', 'calls', 'contacts', 'replies'] as const; type Metric = typeof METRICS[number];
const PERIODS = ['week', 'month', 'quarter', 'year'] as const;
/** $1 from, $2 to, $3 the currency. Gives n for each person (who), or without a person. */
const SQL: Record<Metric, string> = {
  income: `select owner_id as who, sum(value)::float8 as n from deals where status = 'Won' and closed_at >= $1 and closed_at < $2 and $3::text is not null group by 1`,
  won: `select owner_id as who, count(*)::float8 as n from deals where status = 'Won' and closed_at >= $1 and closed_at < $2 and $3::text is not null group by 1`,
  paid: `select coalesce(k.owner_id, i.user_id) as who, coalesce(sum(mz_in(p.amount - p.refunded, p.currency, $3, p.at::date)), 0)::float8 as n from payments p left join contacts k on k.id = p.contact_id left join invoices i on i.id = p.invoice_id where p.status not in ('Failed', 'Disputed') and p.provider <> 'Gift card' and p.at >= $1 and p.at < $2 group by 1`,
  bookings: `select x.user_id as who, count(distinct a.id)::float8 as n from appointments a left join appointment_people x on x.appointment_id = a.id where a.calendar_id is not null and a.status <> 'Cancelled' and a.created_at >= $1 and a.created_at < $2 and $3::text is not null group by 1`,
  calls: `select user_id as who, count(*)::float8 as n from messages where channel = 'Call' and (is_out or status = 'Answered') and at >= $1 and at < $2 and $3::text is not null group by 1`,
  contacts: `select owner_id as who, count(*)::float8 as n from contacts where deleted_at is null and created_at >= $1 and created_at < $2 and $3::text is not null group by 1`,
  replies: `select user_id as who, count(*)::float8 as n from messages where is_out and channel <> 'Call' and auto is null and at >= $1 and at < $2 and $3::text is not null group by 1` };
/** Bookings of several people count once for the team. */
const TEAM: Partial<Record<Metric, string>> = { bookings: `select count(*)::float8 as n from appointments a where a.calendar_id is not null and a.status <> 'Cancelled' and a.created_at >= $1 and a.created_at < $2 and $3::text is not null` };
export const range = async (q: Q, zone: string, period: string, back = 0) => (await q.one<{ a: Date; b: Date; day: string; last: string; past: number }>(`with x as (select date_trunc($2, now() at time zone $1) - $3 * case $2 when 'quarter' then interval '3 months' else ('1 ' || $2)::interval end as s), y as (select s, s + case $2 when 'quarter' then interval '3 months' else ('1 ' || $2)::interval end as e from x)
  select s at time zone $1 as a, e at time zone $1 as b, to_char(s, 'YYYY-MM-DD') as day, to_char(e - interval '1 day', 'YYYY-MM-DD') as last, least(1, greatest(0, extract(epoch from now() - (s at time zone $1)) / extract(epoch from e - s)))::float8 as past from y`, [zone, period, back]))!;
/** Each number is asked for only once, however many goals need it. */
export function counter(q: Q, C: string) {
  const seen = new Map<string, Promise<any[]>>(), get = (k: string, sql: string, r: { a: Date; b: Date }) => { const i = k + +r.a + ':' + +r.b; if (!seen.has(i)) seen.set(i, q.all(sql, [r.a, r.b, C])); return seen.get(i)! }, unit = (m: Metric, n: number) => m === 'paid' ? draw.mout(n, C) : n;
  return { by: async (m: Metric, r: { a: Date; b: Date }) => (await get(m, SQL[m], r)).map(x => ({ who: x.who as string | null, n: unit(m, x.n) })), sum: async (m: Metric, r: { a: Date; b: Date }, who: string[]) => { if (!who.length && TEAM[m]) return (await get('team:' + m, TEAM[m]!, r))[0]!.n as number; return (await get(m, SQL[m], r)).filter(x => !who.length || who.includes(x.who)).reduce((s, x) => s + unit(m, x.n), 0) } };
}
export async function goals(app: FastifyInstance) {
  crud(app, { path: 'goals', table: 'goals', what: 'a goal', own: 'all', need: 'admin', max: 200, order: 'x.created_at',
    select: 'x.id, x.name, x.metric, x.target::float8 as target, x.period, x.people',
    read: async (b, q) => { const n = Number(String(b.target ?? '').replace(/[\s,](?=\d{3}(\D|$))/g, '').replace(',', '.')); if (!(n > 0 && n < 1e13)) fail(400, 'Enter a number above zero', 'target'); return { name: text(b.name, 'name', 120), metric: oneOf(b.metric, METRICS, 'what to count'), target: n, period: oneOf(b.period, PERIODS, 'a period'), people: (await q.all('select distinct user_id from memberships where user_id = any($1::uuid[])', [(Array.isArray(b.people) ? b.people : [b.people]).filter(isId)])).map(x => x.user_id), told_on: null } } });
  app.get('/api/accounts/:acc/goals-board', async r => {
    const c = await account(r), z = r.query as any, period = PERIODS.includes(z.period) ? z.period : 'month', back = Math.min(24, Math.max(0, Math.floor(Number(z.back)) || 0)), metric: Metric = METRICS.includes(z.metric) ? z.metric : 'income'; return await tx(c.scope, async q => {
      const C = (await homeOf(q, at(c))).profile.currency || 'USD', count = counter(q, C), zone = c.account.timezone, now = await range(q, zone, period, back), mine = c.onlyMine ? c.me.id : null;
      const list = await q.all(`select id, name, metric, target::float8 as target, period, people from goals where $1::uuid is null or people = array[$1::uuid] order by array_position(array['week', 'month', 'quarter', 'year'], period), created_at limit 200`, [mine]), done: any[] = [];
      for (const g of list) { const w = g.period === period ? now : await range(q, zone, g.period, 0); done.push({ ...g, value: await count.sum(g.metric, w, g.people), day: w.day, last: w.last, past: w.past }) }
      const names = new Map((await q.all(PEOPLE)).map(x => [x.id as string, x.name as string])), rows = (await count.by(metric, now)).filter(x => x.who && names.has(x.who) && (!mine || x.who === mine) && x.n).map(x => ({ id: x.who, name: names.get(x.who!), n: x.n })).sort((a, b) => b.n - a.n || String(a.name).localeCompare(String(b.name)));
      return { currency: C, fxc: await fx(q, c.agency.id, C, z.cur), goals: done, board: rows, day: now.day, last: now.last, period, back, metric, people: [...names].map(([id, name]) => ({ id, name })) };
    });
  });
}
/** Tells the people of a goal once that they have reached it. */
export async function reached() {
  const l = await tx({ scope: 'system' }, q => q.all(`select distinct g.agency_id, g.account_id, a.timezone from goals g join accounts a on a.id = g.account_id and a.status = 'Active' where g.told_on is null or g.told_on < (date_trunc(g.period, now() at time zone a.timezone))::date`));
  for (const x of l) { const a: At = { agency: x.agency_id, account: x.account_id }; await tx({ scope: 'account', ...a }, async q => { const C = (await homeOf(q, a)).profile.currency || 'USD', count = counter(q, C);
    for (const g of await q.all('select *, target::float8 as goal, told_on::text as told from goals')) { const w = await range(q, x.timezone, g.period); if (g.told && g.told >= w.day) continue; if (await count.sum(g.metric, w, g.people) < g.goal) continue; await q.all('update goals set told_on = $2 where id = $1', [g.id, w.day]); await notify(q, a, { kind: 'goal', title: 'A goal is reached', text: g.name, go: 'goals', to: g.people.length ? g.people : (await q.all(PEOPLE)).map(p => p.id) }) } }).catch(e => console.error('goals:', e.message)) }
}
