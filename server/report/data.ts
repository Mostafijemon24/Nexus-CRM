// Numbers for the reports. Every report has the same shape, so one screen, one page to share and one file for Excel can show all of them.
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from '../db.ts';
import { draw } from '../draw.ts';
import { account, audit, fail, isId, oneOf } from '../http.ts';
import { at } from '../crud.ts';
import { csvCell } from '../csv.ts';

export type Fmt = 'n' | 'pct' | 'money' | 'sec' | 'text' | 'day' | 'tr' | 'dec';
export type Stat = { l: string; v: number | string | null; f?: Fmt; prev?: number | null; bad?: true; own?: true };
export type Chart = { t: string; k: 'line' | 'bars'; f?: Fmt; labels?: string[]; series?: { n: string; v: number[]; own?: boolean }[]; rows?: [string, number, boolean?][] };
export type Table = { cols: [string, Fmt][]; rows: any[][] };
export type Report = { from: string; to: string; stats: Stat[]; charts: Chart[]; table: Table; note?: string };
export type P = { from: string; to: string; pf: string; pt: string; zone: string; cur: string; mine: string | null; unit: 'day' | 'week' | 'month' };

const DAY = 86400_000, plus = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10), today = (z: string) => new Intl.DateTimeFormat('en-CA', { timeZone: z }).format(new Date());
/** The days a report is about, and those to compare with. compare: prev = the days right before, year = the same days last year. */
export function period(z: any, zone: string, cur: string, mine: string | null): P {
  let to = today(zone), from = ''; const ok = (v: unknown) => /^\d{4}-\d\d-\d\d$/.test(String(v)) && !isNaN(Date.parse(String(v)));
  if (z.from || z.to) { if (!ok(z.from)) fail(400, 'Choose a day', 'from'); if (!ok(z.to) || z.to < z.from) fail(400, 'Choose a day', 'to'); from = z.from; to = z.to; if (Date.parse(to) - Date.parse(from) > 1100 * DAY) fail(400, 'Choose at most three years', 'from') } else from = plus(to, 1 - Math.min(1096, Math.max(1, Math.floor(Number(z.days)) || 30)));
  const n = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1, year = z.compare === 'year'; return { from, to, zone, cur, mine, pf: plus(from, year ? -365 : -n), pt: plus(from, year ? n - 366 : -1), unit: n <= 31 ? 'day' : n <= 190 ? 'week' : 'month' };
}
/** $1 from, $2 to, $3 zone, $4 only the contacts of this person */
const v = (p: P, prev = false) => [prev ? p.pf : p.from, prev ? p.pt : p.to, p.zone, p.mine], IN = (c: string) => `${c} >= ($1::date::timestamp at time zone $3) and ${c} < (($2::date + 1)::timestamp at time zone $3)`, MINE = '($4::uuid is null or c.owner_id = $4)';
const num = (x: any) => Number(x) || 0, share = (a: number, b: number) => b ? Math.round(a / b * 1000) / 10 : null, major = (n: any, c: string) => num(n) / 10 ** draw.mdec(c);
const slotsOf = (q: Q, p: P) => q.all<{ d: string }>(`select to_char(d, 'YYYY-MM-DD') as d from generate_series(date_trunc($3, $1::date::timestamp), $2::date::timestamp, ('1 ' || $3)::interval) d order by 1`, [p.from, p.to, p.unit]).then(l => l.map(x => x.d));
/** One line for each group over time. sql gives: d (timestamp in the zone), g (group), n. */
async function over(q: Q, p: P, t: string, sql: string, o: { names?: string[]; f?: Fmt; own?: boolean; top?: number } = {}): Promise<Chart> {
  const labels = await slotsOf(q, p), r = await q.all(`select to_char(date_trunc('${p.unit}', x.d), 'YYYY-MM-DD') as d, x.g, sum(x.n)::float8 as n from (${sql}) x group by 1, 2`, v(p)), sum = new Map<string, number>(); for (const x of r) sum.set(x.g, (sum.get(x.g) || 0) + num(x.n));
  const names = o.names || [...sum].sort((a, b) => b[1] - a[1]).slice(0, o.top || 4).map(x => x[0]); return { t, k: 'line', f: o.f || 'n', labels, series: names.map(n => ({ n, own: o.own, v: labels.map(d => num(r.find(x => x.d === d && x.g === n)?.n)) })) };
}
/** The sum of both periods: the same question asked twice. */
const twice = async (q: Q, p: P, sql: string) => [(await q.one(sql, v(p)))!, (await q.one(sql, v(p, true)))!] as const;
const L = (c: string) => `(${c} at time zone $3)`;

/** The first or last known way of each contact. Without one, the source written in the contact counts. */
const TOUCH = (last: boolean) => `(select distinct on (contact_id) contact_id, source, medium, campaign, class, page from rp_touches order by contact_id, (class = 'Direct'), at ${last ? 'desc' : 'asc'})`;
const SRC = `coalesce(t.source, nullif(c.source, ''), 'Not known')`;
async function attribution(q: Q, p: P, z: any): Promise<Report> {
  const last = z.touch === 'last', by = oneOf(z.by || 'source', ['source', 'campaign', 'medium', 'page', 'class'] as const, 'by'), T = TOUCH(last), g = by === 'source' ? SRC : by === 'class' ? `coalesce(t.class, case when c.source is null or c.source = '' then 'Not known' else 'Other' end)` : `coalesce(t.${by}, 'Not known')`;
  const base = `from contacts c left join ${T} t on t.contact_id = c.id where c.deleted_at is null and ${MINE}`, k = await twice(q, p, `select count(*)::int as n, (count(*) filter (where t.source is not null or coalesce(c.source, '') <> ''))::int as known ${base} and ${IN('c.created_at')}`);
  const won = await twice(q, p, `select coalesce(sum(d.value), 0)::float8 as n, (coalesce(sum(d.value) filter (where t.source is not null or coalesce(c.source, '') <> ''), 0))::float8 as known from deals d join contacts c on c.id = d.contact_id left join ${T} t on t.contact_id = c.id where d.status = 'Won' and ${MINE} and ${IN('d.closed_at')}`);
  const rows = await q.all(`with l as (select ${g} as g, count(*)::int as n ${base} and ${IN('c.created_at')} group by 1), b as (select ${g} as g, count(distinct a.id)::int as n from appointments a join contacts c on c.id = a.contact_id left join ${T} t on t.contact_id = c.id where a.calendar_id is not null and ${MINE} and ${IN('a.created_at')} group by 1), w as (select ${g} as g, count(*)::int as n, sum(d.value)::float8 as v from deals d join contacts c on c.id = d.contact_id left join ${T} t on t.contact_id = c.id where d.status = 'Won' and ${MINE} and ${IN('d.closed_at')} group by 1), m as (select ${g} as g, sum(y.amount - y.refunded)::float8 as v from payments y join contacts c on c.id = y.contact_id left join ${T} t on t.contact_id = c.id where y.status in ('Paid', 'Refunded') and y.currency = $5 and ${MINE} and ${IN('y.at')} group by 1)
    select g, coalesce(l.n, 0) as leads, coalesce(b.n, 0) as booked, coalesce(w.n, 0) as won, coalesce(w.v, 0) as value, coalesce(m.v, 0) as paid from l full join b using (g) full join w using (g) full join m using (g) order by 2 desc, 5 desc, 1 limit 200`, [...v(p), p.cur]);
  const top = rows.filter(r => r.leads && r.g !== 'Not known')[0], own = by !== 'class';
  return { from: p.from, to: p.to, stats: [{ l: 'Leads', v: k[0].n, prev: k[1].n }, { l: 'With known source', v: share(k[0].known, k[0].n), f: 'pct', prev: share(k[1].known, k[1].n) }, { l: 'Best source', v: top?.g ?? null, f: 'text', own: true }, { l: 'Value of won deals with a source', v: won[0].known, f: 'money', prev: won[1].known }],
    charts: [await over(q, p, last ? 'Leads by last touch' : 'Leads by first touch', `select ${L('c.created_at')} as d, case when t.class in ('Paid', 'Organic', 'Social') then t.class when t.class in ('Referral', 'Email') then 'Referral' else 'Direct or not known' end as g, 1 as n ${base} and ${IN('c.created_at')}`, { names: ['Paid', 'Organic', 'Social', 'Referral', 'Direct or not known'] }).then(c => ({ ...c, series: c.series!.filter(s => s.v.some(Boolean)).slice(0, 4) })), { t: 'Value of won deals', k: 'bars', f: 'money', rows: rows.filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 8).map(r => [r.g, r.value, own]) }],
    table: { cols: [[{ source: 'Source', campaign: 'Campaign', medium: 'Medium', page: 'Page', class: 'Kind' }[by], own ? 'text' : 'tr'], ['Leads', 'n'], ['Booked', 'n'], ['Won', 'n'], ['Value won', 'money'], ['Money received', 'money']], rows: rows.map(r => [r.g, r.leads, r.booked, r.won, r.value, major(r.paid, p.cur)]) } };
}
const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
async function calls(q: Q, p: P): Promise<Report> {
  const F = `from messages m join contacts c on c.id = m.contact_id where m.channel = 'Call' and ${MINE} and ${IN('m.at')}`, k = await twice(q, p, `select count(*)::int as n, (count(*) filter (where not m.is_out))::int as inc, (count(*) filter (where not m.is_out and m.status = 'Answered'))::int as ans, (count(distinct m.contact_id) filter (where not m.is_out and not exists (select 1 from messages o where o.contact_id = m.contact_id and o.channel = 'Call' and o.at < ($1::date::timestamp at time zone $3))))::int as fresh, avg(m.seconds) filter (where m.seconds > 0)::float8 as len ${F}`);
  const days = await q.all(`select extract(isodow from ${L('m.at')})::int as d, (count(*) filter (where m.status = 'Answered'))::int as a, (count(*) filter (where m.status in ('Missed', 'Voicemail')))::int as x ${F} and not m.is_out group by 1`, v(p)), src = await q.all(`select coalesce(nullif(c.source, ''), 'Not known') as g, count(*)::int as n ${F} and not m.is_out group by 1 order by 2 desc limit 8`, v(p));
  const people = await q.all(`select coalesce(u.name, '') as name, (count(*) filter (where m.is_out))::int as o, (count(*) filter (where not m.is_out))::int as i, coalesce(sum(m.seconds), 0)::int as s, (select count(*)::int from appointments a where a.created_by = m.user_id and ${IN('a.created_at')}) as b from messages m join contacts c on c.id = m.contact_id left join users u on u.id = m.user_id where m.channel = 'Call' and ${MINE} and ${IN('m.at')} group by u.name, m.user_id order by count(*) desc limit 100`, v(p));
  return { from: p.from, to: p.to, stats: [{ l: 'Calls', v: k[0].n, prev: k[1].n }, { l: 'Answered', v: share(k[0].ans, k[0].inc), f: 'pct', prev: share(k[1].ans, k[1].inc) }, { l: 'First-time callers', v: k[0].fresh, prev: k[1].fresh }, { l: 'Average length', v: k[0].len === null ? null : Math.round(k[0].len), f: 'sec', prev: k[1].len === null ? null : Math.round(k[1].len) }],
    charts: [{ t: 'Incoming calls by weekday', k: 'line', labels: WEEK, series: [{ n: 'Answered', v: WEEK.map((_d, i) => num(days.find(x => x.d === i + 1)?.a)) }, { n: 'Missed', v: WEEK.map((_d, i) => num(days.find(x => x.d === i + 1)?.x)) }] }, { t: 'Incoming calls by source', k: 'bars', rows: src.map(x => [x.g, x.n, true]) }],
    table: { cols: [['Person', 'text'], ['Calls out', 'n'], ['Calls in', 'n'], ['Talk time', 'sec'], ['Booked', 'n']], rows: people.map(x => [x.name || 'Nobody', x.o, x.i, x.s, x.b]) } };
}
async function appts(q: Q, p: P, z: any): Promise<Report> {
  const by = oneOf(z.by || 'source', ['source', 'calendar', 'person'] as const, 'by'), F = `from appointments a join contacts c on c.id = a.contact_id where a.calendar_id is not null and ${MINE}`, ST = `count(*)::int as n, (count(*) filter (where a.status = 'Showed'))::int as s, (count(*) filter (where a.status = 'No-show'))::int as x, (count(*) filter (where a.status = 'Cancelled'))::int as c`;
  const k = await twice(q, p, `select ${ST} ${F} and ${IN('a.starts_at')}`), made = await twice(q, p, `select count(*)::int as n ${F} and ${IN('a.created_at')}`), cal = await q.all(`select k.name as g, count(*)::int as n from appointments a join contacts c on c.id = a.contact_id join calendars k on k.id = a.calendar_id where ${MINE} and ${IN('a.starts_at')} group by 1 order by 2 desc limit 8`, v(p));
  const g = by === 'source' ? [`coalesce(nullif(a.source, ''), 'Not known')`, ''] : by === 'calendar' ? ['k.name', 'join calendars k on k.id = a.calendar_id'] : ['u.name', 'join appointment_people y on y.appointment_id = a.id join users u on u.id = y.user_id'], rows = await q.all(`select ${g[0]} as g, ${ST} from appointments a join contacts c on c.id = a.contact_id ${g[1]} where a.calendar_id is not null and ${MINE} and ${IN('a.starts_at')} group by 1 order by 2 desc limit 200`, v(p));
  return { from: p.from, to: p.to, stats: [{ l: 'Booked in this time', v: made[0].n, prev: made[1].n }, { l: 'Showed', v: share(k[0].s, k[0].s + k[0].x), f: 'pct', prev: share(k[1].s, k[1].s + k[1].x) }, { l: 'No-show', v: share(k[0].x, k[0].s + k[0].x), f: 'pct', prev: share(k[1].x, k[1].s + k[1].x), bad: true }, { l: 'Cancelled', v: k[0].c, prev: k[1].c, bad: true }],
    charts: [await over(q, p, 'Visits', `select ${L('a.starts_at')} as d, case a.status when 'Showed' then 'Kept' when 'No-show' then 'Missed' when 'Cancelled' then 'Cancelled' else 'Open' end as g, 1 as n ${F} and ${IN('a.starts_at')}`, { names: ['Kept', 'Missed', 'Cancelled', 'Open'] }), { t: 'Visits by calendar', k: 'bars', rows: cal.map(x => [x.g, x.n, true]) }],
    table: { cols: [[{ source: 'Channel', calendar: 'Calendar', person: 'Person' }[by], 'text'], ['Visits', 'n'], ['Showed', 'n'], ['No-show', 'n'], ['Cancelled', 'n'], ['Showed, percent', 'pct']], rows: rows.map(x => [x.g, x.n, x.s, x.x, x.c, share(x.s, x.s + x.x)]) } };
}
async function agents(q: Q, p: P): Promise<Report> {
  const rows = await q.all(`select u.id, u.name,
      (select count(distinct m.contact_id)::int from messages m join contacts c on c.id = m.contact_id where m.user_id = u.id and m.is_out and m.channel <> 'Call' and ${MINE} and ${IN('m.at')}) as talks,
      (select percentile_cont(.5) within group (order by m.answer_sec) from messages m join contacts c on c.id = m.contact_id where m.user_id = u.id and m.answer_sec is not null and ${MINE} and ${IN('m.at')}) as reply,
      (select count(*)::int from messages m join contacts c on c.id = m.contact_id where m.user_id = u.id and m.channel = 'Call' and ${MINE} and ${IN('m.at')}) as calls,
      (select count(*)::int from appointments a join contacts c on c.id = a.contact_id where a.created_by = u.id and a.calendar_id is not null and ${MINE} and ${IN('a.created_at')}) as booked,
      (select count(*)::int from tasks t where t.done_by = u.id and ${IN('t.done_at')}) as tasks,
      (select count(*)::int from deals d join contacts c on c.id = d.contact_id where d.owner_id = u.id and d.status = 'Won' and ${MINE} and ${IN('d.closed_at')}) as won,
      (select coalesce(sum(d.value), 0)::float8 from deals d join contacts c on c.id = d.contact_id where d.owner_id = u.id and d.status = 'Won' and ${MINE} and ${IN('d.closed_at')}) as value
    from users u where exists (select 1 from memberships m where m.user_id = u.id) and ($4::uuid is null or u.id = $4) order by lower(u.name) limit 200`, v(p));
  const live = rows.filter(r => r.talks || r.calls || r.booked || r.won || r.tasks), best = live.filter(r => r.reply !== null).sort((a, b) => a.reply - b.reply)[0], sum = (k: string) => live.reduce((n, r) => n + num(r[k]), 0), before = (await q.one(`select (select count(*)::int from appointments a join contacts c on c.id = a.contact_id where a.created_by is not null and a.calendar_id is not null and ${MINE} and ${IN('a.created_at')}) as booked, (select coalesce(sum(d.value), 0)::float8 from deals d join contacts c on c.id = d.contact_id where d.owner_id is not null and d.status = 'Won' and ${MINE} and ${IN('d.closed_at')}) as value`, v(p, true)))!;
  return { from: p.from, to: p.to, stats: [{ l: 'Best reply time', v: best ? Math.round(best.reply) : null, f: 'sec' }, { l: 'Conversations', v: sum('talks') }, { l: 'Bookings', v: sum('booked'), prev: before.booked }, { l: 'Sales', v: sum('value'), f: 'money', prev: before.value }],
    charts: [await over(q, p, 'Bookings by person', `select ${L('a.created_at')} as d, u.name as g, 1 as n from appointments a join contacts c on c.id = a.contact_id join users u on u.id = a.created_by where a.calendar_id is not null and ${MINE} and ${IN('a.created_at')}`, { own: true }), { t: 'Sales by person', k: 'bars', f: 'money', rows: live.filter(r => r.value > 0).sort((a, b) => b.value - a.value).slice(0, 8).map(r => [r.name, r.value, true]) }],
    table: { cols: [['Person', 'text'], ['Conversations', 'n'], ['Median reply', 'sec'], ['Calls', 'n'], ['Booked', 'n'], ['Tasks done', 'n'], ['Won', 'n'], ['Sales', 'money']], rows: live.map(r => [r.name, r.talks, r.reply === null ? null : Math.round(r.reply), r.calls, r.booked, r.tasks, r.won, r.value]) } };
}
export const hasAds = async (q: Q) => !!(await q.one(`select to_regclass('ad_days') as t`))!.t;
async function ads(q: Q, p: P, provider: 'google' | 'meta'): Promise<Report & { none?: boolean }> {
  const none = { from: p.from, to: p.to, stats: [], charts: [], table: { cols: [], rows: [] }, none: true } as Report & { none: boolean }; if (!await hasAds(q) || !await q.one('select 1 from ad_days where provider = $1 limit 1', [provider])) return none;
  const cur = (await q.one('select currency from ad_days where provider = $1 group by 1 order by count(*) desc limit 1', [provider]))!.currency as string, F = `from ad_days x where x.provider = $3 and x.day between $1::date and $2::date and x.currency = $4`, w = (prev = false) => [prev ? p.pf : p.from, prev ? p.pt : p.to, provider, cur], S = `coalesce(sum(spend), 0)::float8 as spend, coalesce(sum(impressions), 0)::float8 as seen, coalesce(sum(clicks), 0)::float8 as clicks, coalesce(sum(leads), 0)::float8 as leads, coalesce(sum(value), 0)::float8 as value`;
  const a = (await q.one(`select ${S} ${F}`, w()))!, b = (await q.one(`select ${S} ${F}`, w(true)))!, labels = await slotsOf(q, p), t = await q.all(`select to_char(date_trunc('${p.unit}', x.day::timestamp), 'YYYY-MM-DD') as d, sum(leads)::float8 as leads ${F} group by 1`, w()), rows = await q.all(`select (array_agg(name order by day desc))[1] as g, ${S} ${F} group by ext_id order by sum(spend) desc limit 200`, w()), each = (s: number, l: number) => l ? major(s, cur) / l : null;
  p.cur = cur; return { from: p.from, to: p.to, stats: [{ l: 'Spent', v: major(a.spend, cur), f: 'money', prev: major(b.spend, cur) }, ...(provider === 'google' ? [{ l: 'Clicks', v: a.clicks, prev: b.clicks }] : [{ l: 'Impressions', v: a.seen, prev: b.seen }]), { l: 'Leads', v: a.leads, prev: b.leads }, { l: 'Cost per lead', v: each(a.spend, a.leads), f: 'money', prev: each(b.spend, b.leads), bad: true }],
    charts: [{ t: 'Leads', k: 'line', labels, series: [{ n: 'Leads', v: labels.map(d => num(t.find(x => x.d === d)?.leads)) }] }, { t: 'Leads by campaign', k: 'bars', rows: rows.filter(r => r.leads > 0).sort((x, y) => y.leads - x.leads).slice(0, 8).map(r => [r.g || 'Without a name', r.leads, true]) }],
    table: { cols: [['Campaign', 'text'], ['Impressions', 'n'], ['Clicks', 'n'], ['Leads', 'n'], ['Spent', 'money'], ['Cost per lead', 'money'], ['Value', 'money']], rows: rows.map(r => [r.g || 'Without a name', r.seen, r.clicks, r.leads, major(r.spend, cur), each(r.spend, r.leads), major(r.value, cur)]) } };
}
export const REPORTS: Record<string, (q: Q, p: P, z: any) => Promise<Report>> = { attribution, calls, appts, agents, google: (q, p) => ads(q, p, 'google'), meta: (q, p) => ads(q, p, 'meta') };

/* ---- Parts of own reports ---- */
type Measure = { n: string; from: string; at: string; val: string; f?: Fmt; w?: string; g: string[]; ads?: true; minor?: true };
const CT = 'join contacts c on c.id = x.contact_id', A = 'from appointments x ' + CT, D = 'from deals x left join contacts c on c.id = x.contact_id', MS = 'from messages x ' + CT;
export const MEASURES: Record<string, Measure> = {
  leads: { n: 'New contacts', from: 'from contacts c', at: 'c.created_at', val: 'count(*)', w: 'c.deleted_at is null', g: ['source', 'owner', 'tag', 'class', 'campaign'] },
  forms: { n: 'Form answers', from: 'from form_entries x left join contacts c on c.id = x.contact_id', at: 'x.at', val: 'count(*)', g: ['form', 'source', 'owner'] },
  booked: { n: 'Bookings made', from: A, at: 'x.created_at', val: 'count(*)', w: 'x.calendar_id is not null', g: ['calendar', 'source', 'owner'] },
  kept: { n: 'Visits kept', from: A, at: 'x.starts_at', val: 'count(*)', w: `x.calendar_id is not null and x.status = 'Showed'`, g: ['calendar', 'source', 'owner'] },
  noshow: { n: 'Visits missed', from: A, at: 'x.starts_at', val: 'count(*)', w: `x.calendar_id is not null and x.status = 'No-show'`, g: ['calendar', 'source', 'owner'] },
  calls: { n: 'Calls', from: MS, at: 'x.at', val: 'count(*)', w: `x.channel = 'Call'`, g: ['source', 'owner', 'user', 'status'] },
  missed: { n: 'Missed calls', from: MS, at: 'x.at', val: 'count(*)', w: `x.channel = 'Call' and not x.is_out and x.status in ('Missed', 'Voicemail')`, g: ['source', 'owner'] },
  talk: { n: 'Talk time', from: MS, at: 'x.at', val: 'coalesce(sum(x.seconds), 0)', f: 'sec', w: `x.channel = 'Call'`, g: ['source', 'user'] },
  msgin: { n: 'Messages received', from: MS, at: 'x.at', val: 'count(*)', w: `x.channel <> 'Call' and not x.is_out`, g: ['channel', 'source', 'owner'] },
  msgout: { n: 'Messages sent', from: MS, at: 'x.at', val: 'count(*)', w: `x.channel <> 'Call' and x.is_out and x.status in ('Sent', 'Delivered')`, g: ['channel', 'user'] },
  deals: { n: 'New deals', from: D, at: 'x.created_at', val: 'count(*)', g: ['stage', 'source', 'owner'] },
  won: { n: 'Deals won', from: D, at: 'x.closed_at', val: 'count(*)', w: `x.status = 'Won'`, g: ['source', 'owner'] },
  sales: { n: 'Value of won deals', from: D, at: 'x.closed_at', val: 'coalesce(sum(x.value), 0)', f: 'money', w: `x.status = 'Won'`, g: ['source', 'owner'] },
  lost: { n: 'Deals lost', from: D, at: 'x.closed_at', val: 'count(*)', w: `x.status = 'Lost'`, g: ['source', 'owner', 'reason'] },
  money: { n: 'Money received', from: 'from payments x left join contacts c on c.id = x.contact_id', at: 'x.at', val: 'coalesce(sum(x.amount - x.refunded), 0)', f: 'money', minor: true, w: `x.status in ('Paid', 'Refunded') and x.currency = $5`, g: ['source', 'provider'] },
  tasks: { n: 'Tasks done', from: 'from tasks x left join contacts c on c.id = x.contact_id', at: 'x.done_at', val: 'count(*)', g: ['done_by', 'priority'] },
  adspend: { n: 'Spent on ads', from: 'from ad_days x', at: '', val: 'coalesce(sum(x.spend), 0)', f: 'money', minor: true, ads: true, g: ['provider', 'campaign'] },
  adleads: { n: 'Leads from ads', from: 'from ad_days x', at: '', val: 'coalesce(sum(x.leads), 0)', ads: true, g: ['provider', 'campaign'] },
};
export const GROUPS: Record<string, string> = { '': 'No groups', time: 'Over time', weekday: 'Day of the week', source: 'Source', owner: 'Who looks after the contact', user: 'Person of the team', done_by: 'Person of the team', tag: 'Tag', class: 'Kind of visit', campaign: 'Campaign', form: 'Form', calendar: 'Calendar', status: 'Result', channel: 'Channel', stage: 'Stage', reason: 'Reason', provider: 'Provider', priority: 'Priority' };
const GSQL: Record<string, [string, string?]> = { source: [`coalesce(nullif(c.source, ''), 'Not known')`], owner: [`coalesce(o.name, 'Nobody')`, 'left join users o on o.id = c.owner_id'], user: [`coalesce(o.name, 'Nobody')`, 'left join users o on o.id = x.user_id'], done_by: [`coalesce(o.name, 'Nobody')`, 'left join users o on o.id = x.done_by'], tag: ['tg', 'cross join unnest(c.tags) tg'], class: [`coalesce(t.class, 'Not known')`, `left join ${TOUCH(false)} t on t.contact_id = c.id`], campaign: [`coalesce(t.campaign, 'Not known')`, `left join ${TOUCH(false)} t on t.contact_id = c.id`], form: [`coalesce(f.name, h.name, 'Not known')`, 'left join forms f on f.id = x.form_id left join designs h on h.id = x.design_id'], calendar: ['k.name', 'join calendars k on k.id = x.calendar_id'], status: ['x.status'], channel: [`case x.channel when 'Facebook' then 'Messenger' else x.channel end`], stage: ['s.name', 'join stages s on s.id = x.stage_id'], reason: [`coalesce(nullif(x.lost_reason, ''), 'Not known')`], provider: ['x.provider'], priority: ['x.priority'] };
const FIXED = new Set(['weekday', 'class', 'status', 'channel', 'priority']);
export type Widget = { m: string; g: string; k: 'number' | 'line' | 'bars' | 'table'; t?: string; w?: 1 | 2; f?: { source?: string; owner?: string; tag?: string } };
/** Checks one part of a report before it is kept. */
export function widget(x: any, i: number): Widget {
  const m = oneOf(x?.m, Object.keys(MEASURES), 'm'), M = MEASURES[m]!, g = oneOf(x.g || '', ['', 'time', ...(M.ads ? [] : ['weekday']), ...M.g], 'g'), k = oneOf(x.k, g === '' ? ['number'] as const : g === 'time' ? ['line', 'table'] as const : ['bars', 'table'] as const, 'k'); void i;
  const f: any = {}; if (!M.ads) { if (x.f?.source) f.source = String(x.f.source).slice(0, 80); if (isId(x.f?.owner)) f.owner = x.f.owner; if (x.f?.tag) f.tag = String(x.f.tag).slice(0, 40) } return { m, g, k, w: x.w === 2 ? 2 : 1, ...(x.t ? { t: String(x.t).trim().slice(0, 80) } : {}), ...(Object.keys(f).length ? { f } : {}) };
}
export type Shown = { t: string; own: boolean; k: Widget['k']; w: 1 | 2; f: Fmt; v?: number; prev?: number; chart?: Chart; table?: Table; none?: boolean };
export async function measure(q: Q, p: P, x: Widget): Promise<Shown> {
  const M = MEASURES[x.m]!, out = { t: x.t || M.n, own: !!x.t, k: x.k, w: x.w || 1, f: M.f || 'n' } as Shown; if (M.ads && !await hasAds(q)) return { ...out, none: true };
  const f = x.f || {}, args = (prev = false) => M.ads ? [prev ? p.pf : p.from, prev ? p.pt : p.to, p.cur] : [...v(p, prev), p.cur, f.source || '', f.owner || null, f.tag || ''], WH = M.ads ? 'x.day between $1::date and $2::date and x.currency = $3' : `${IN(M.at)} and ${MINE} and $5::text is not null and ($6 = '' or c.source = $6) and ($7::uuid is null or c.owner_id = $7) and ($8 = '' or c.tags @> array[$8]) ${M.w ? 'and ' + M.w : ''}`, fix = (n: any) => M.minor ? major(n, p.cur) : num(n);
  if (!x.g) return { ...out, v: fix((await q.one(`select ${M.val} as n ${M.from} where ${WH}`, args()))!.n), prev: fix((await q.one(`select ${M.val} as n ${M.from} where ${WH}`, args(true)))!.n) };
  if (x.g === 'time') { const labels = await slotsOf(q, p), T = M.ads ? 'x.day::timestamp' : L(M.at), r = await q.all(`select to_char(date_trunc('${p.unit}', ${T}), 'YYYY-MM-DD') as d, ${M.val} as n ${M.from} where ${WH} group by 1`, args()), val = labels.map(d => fix(r.find(y => y.d === d)?.n)); return x.k === 'line' ? { ...out, chart: { t: out.t, k: 'line', f: out.f, labels, series: [{ n: M.n, v: val }] } } : { ...out, table: { cols: [['Day', 'day'], [M.n, out.f]], rows: labels.map((d, i) => [d, val[i]]) } } }
  let rows: [string, number, boolean][]; if (x.g === 'weekday') { const r = await q.all(`select extract(isodow from ${L(M.at)})::int as g, ${M.val} as n ${M.from} where ${WH} group by 1`, args()); rows = WEEK.map((d, i) => [d, fix(r.find(y => y.g === i + 1)?.n), false]) }
  else { const [g, j] = M.ads ? [x.g === 'campaign' ? `coalesce(nullif(x.name, ''), 'Not known')` : 'x.provider', ''] : GSQL[x.g]!; rows = (await q.all(`select ${g} as g, ${M.val} as n ${M.from} ${j || ''} where ${WH} group by 1 order by 2 desc, 1 limit ${x.k === 'bars' ? 10 : 100}`, args())).map(y => [y.g, fix(y.n), !FIXED.has(x.g)]) }
  return x.k === 'bars' ? { ...out, chart: { t: out.t, k: 'bars', f: out.f, rows } } : { ...out, table: { cols: [[GROUPS[x.g]!, FIXED.has(x.g) ? 'tr' : 'text'], [M.n, out.f]], rows: rows.map(y => [y[0], y[1]]) } };
}

/** A number the way people read it, for pages and mails. */
export function shown(n: any, f: Fmt | undefined, cur: string, lang: string) {
  if (n === null || n === undefined) return '–'; if (f === 'text' || f === 'tr') return String(n); if (f === 'day') return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(n));
  if (f === 'pct') return new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 }).format(n / 100); if (f === 'money') return draw.mfmt(Math.round(n * 10 ** draw.mdec(cur)), cur, lang); if (f === 'sec') { const h = Math.floor(n / 3600), m = Math.floor(n % 3600 / 60), s = Math.round(n % 60); return h ? `${h} h ${m} min` : m ? `${m} min ${s} s` : `${s} s` } return new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(n);
}
export const csv = (t: Table) => '\uFEFF' + [t.cols.map(c => c[1] === 'sec' ? `${c[0]} (seconds)` : c[0]), ...t.rows].map(r => r.map(csvCell).join(',')).join('\r\n');
export default async function (app: FastifyInstance) {
  const B = '/api/accounts/:acc/report/data/:kind', load = async (r: any) => { const c = await account(r), kind = oneOf(r.params.kind, Object.keys(REPORTS), 'a report'), p = period(r.query, c.account.timezone, c.account.profile?.currency || 'USD', c.onlyMine ? c.me.id : null); if (c.onlyMine && /google|meta/.test(kind)) fail(403, 'You do not have access to this'); return { c, kind, p, x: await tx(c.scope, q => REPORTS[kind]!(q, p, r.query)) } };
  app.get(B, async r => { const { p, x } = await load(r); return { ...x, unit: p.unit, currency: p.cur, before: [p.pf, p.pt] } });
  app.get(B + '/export', async (r, p) => { const { c, kind, x } = await load(r); await tx(c.scope, q => audit(q, r, c.me, 'Exported a report', kind, at(c))); return p.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${kind}-${x.from}-${x.to}.csv"`).send(csv(x.table)) });
}
