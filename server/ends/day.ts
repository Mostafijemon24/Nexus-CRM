// Closed days of the business and people who are away: what the team is told before it books anyway, and the list of closed days for other areas.
import type { Q } from '../db.ts';
import { Fail } from '../http.ts';

type Note = { text: string; more: string };
type Ask = { starts: Date; ends?: Date; who?: string[]; any?: boolean };
/** Stops with a question when the day is closed or the person is away. The browser asks "Book anyway" and sends the same again with anyway. any: one of these people is enough. */
export async function sure(q: Q, c: { account: { id: string; timezone: string } }, b: any, o: Ask) {
  if (b?.anyway || +(o.ends || o.starts) < Date.now()) return; const l: Note[] = [], ac = c.account.id, z = c.account.timezone, ds = [o.starts, new Date(+(o.ends || o.starts) - (o.ends ? 1 : 0))];
  const shut = await q.one(`select to_char(d, 'YYYY-MM-DD') as day, (select h->>'name' from accounts a, jsonb_array_elements(a.profile->'holidays') h where a.id = $1 and to_char(d, 'YYYY-MM-DD') between h->>'from' and coalesce(nullif(h->>'to', ''), h->>'from') limit 1) as name from unnest($2::timestamptz[]) t, lateral (select (t at time zone $3)::date as d) x where pf_shut($1, d, 'days') order by 1 limit 1`, [ac, ds, z]);
  if (shut) l.push({ text: 'The business is closed on this day.', more: [shut.day, shut.name].filter(Boolean).join(', ') });
  if (o.who?.length) { const gone = await q.all(`select u.name, nullif(g.t, 'infinity') as until from users u, lateral (select pf_gone($1, u.id) as t) g where u.id = any($2::uuid[]) and g.t > $3 and pf_acts($1, 'away') order by u.name`, [ac, o.who, o.starts]);
    if (o.any ? gone.length >= new Set(o.who).size : gone.length) l.push({ text: gone.length > 1 ? 'These people are away at this time.' : 'This person is away at this time.', more: gone.map(g => g.name + (g.until ? ` (${new Intl.DateTimeFormat('en-CA', { timeZone: z, dateStyle: 'short', timeStyle: 'short', hour12: false }).format(g.until)})` : '')).join(', ') }) }
  if (l.length) throw Object.assign(new Fail(409, l[0]!.text), { anyway: l });
}
/** Closed days between two days, as text. */
export const closedDays = async (q: Q, account: string, k: string | null, from: Date | string, days: number) => { const a = new Date(from), day = (n: number) => new Date(+a + n * 86400_000).toISOString().slice(0, 10); return (await q.all('select pf_days($1, $2, $3, $4) as d', [account, k, day(-1), day(days)])).map(x => x.d as string) };
/** A public page says no in one sentence. */
export async function openDay(q: Q, account: string, z: string, l: Date[], field: string) { if (await q.one(`select 1 from unnest($2::timestamptz[]) t where pf_shut($1, (t at time zone $3)::date, 'days') limit 1`, [account, l, z])) throw new Fail(409, 'We are closed on this day. Choose another one.', field) }
