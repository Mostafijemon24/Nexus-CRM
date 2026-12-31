// Which of the own numbers a message or a call goes out from.
import type { FastifyInstance } from 'fastify';
import { crud } from '../crud.ts';
import type { Q } from '../db.ts';
import { fail, text } from '../http.ts';
import type { At } from '../talk.ts';

export const USES = ['inbox', 'calls', 'campaigns', 'automations', 'dialer'] as const;
export type Use = (typeof USES)[number];
export type Pick = { id: string; phone: string; mms?: boolean; record?: boolean; /** Every number of the pool has reached its limit. From this time on this one is free again. */ when?: Date };
/** The country and, in North America, the area of a number. */
export const areaOf = (p: string) => /^\+1\d{10}$/.test(p) ? p.slice(0, 5) : '';
const alike = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i };
/** How near two numbers are: the same area, otherwise the same country, otherwise not. Countries outside North America are compared by their first digits, because their codes have one to three digits. */
export const nearness = (a: string, b: string) => { if (/^\+1/.test(a) || /^\+1/.test(b)) return areaOf(a) && areaOf(a) === areaOf(b) ? 3 : /^\+1/.test(a) && /^\+1/.test(b) ? 2 : 0; const n = alike(a, b); return n >= 6 ? 3 : n >= 3 ? 2 : 0 };
export const poolFor = (q: Q, use: Use) => q.one('select * from line_pools where uses @> array[$1::text] order by created_at limit 1', [use]);

/** use: what it is for. asked: a number that somebody has chosen; it always wins. usual: the number of the last message to this person comes first when there is no pool.
 *  free: written by hand or something that a customer waits for, so a daily limit never holds it back. */
export async function pick(q: Q, at: At, o: { kind: 'sms' | 'voice'; use: Use; to?: string | null; contact?: string | null; asked?: string | null; usual?: boolean; free?: boolean; /** only numbers of this phone company */ of?: string }): Promise<Pick | null> {
  const all = await q.all<Pick>(`select id, phone, mms, record from numbers where ${o.kind} and ($1::uuid is null or channel_id = $1) order by is_main desc, created_at`, [o.of || null]), hit = o.asked && all.find(n => n.id === o.asked || n.phone === o.asked); if (hit) return hit; if (!all.length) return null;
  const last = (among: string[]) => o.contact ? q.one(`select ours from messages where contact_id = $1 and channel = $2 and ours = any($3) order by at desc limit 1`, [o.contact, o.kind === 'sms' ? 'SMS' : 'Call', among]) : undefined, p = await poolFor(q, o.use), mine = p ? p.phones.map((x: string) => all.find(n => n.phone === x)).filter(Boolean) as Pick[] : [];
  if (!p || !mine.length) { const was = o.usual ? (await last(all.map(n => n.phone)))?.ours : null; return all.find(n => n.phone === was) || all[0]! }
  await q.all('select pg_advisory_xact_lock(hashtext($1))', ['pool:' + p.id]); const max = o.kind === 'sms' ? p.day_sms : p.day_calls, col = o.kind === 'sms' ? 'sms' : 'calls';
  const was = p.same ? (await last(mine.map(n => n.phone)))?.ours || (o.contact ? (await q.one(`select ours from messages where contact_id = $1 and channel in ('SMS', 'Call') and ours = any($2) order by at desc limit 1`, [o.contact, mine.map(n => n.phone)]))?.ours : null) : null;
  for (let d = 0; d < (max && !o.free ? 30 : 1); d++) {
    const used = new Map((await q.all(`select u.phone, u.${col} as n, u.last_at from line_use u join accounts a on a.id = u.account_id where u.phone = any($1) and u.day = (now() at time zone a.timezone)::date + $2::int`, [mine.map(n => n.phone), d])).map(x => [x.phone as string, x])), n = (x: Pick) => Number(used.get(x.phone)?.n) || 0, open = mine.filter(x => !max || n(x) < max), l = open.length ? open : o.free ? mine : []; if (!l.length) continue;
    // The same number again, then the nearest ones, then whichever was used least. Without turns the order of the pool decides.
    const near = (x: Pick) => p.near && o.to ? nearness(x.phone, o.to) : 0, at_ = (x: Pick) => +new Date(used.get(x.phone)?.last_at || 0), best = l.find(x => x.phone === was) || [...l].sort((a, b) => near(b) - near(a) || (p.turns ? n(a) - n(b) || at_(a) - at_(b) : 0))[0]!;
    if (!d) return best; const t = (await q.one(`select ((((now() at time zone timezone)::date + $1::int) + time '09:00') at time zone timezone) as t from accounts where id = $2`, [d, at.account]))!.t as Date; return { ...best, when: t };
  } return { ...mine[0]!, when: new Date(Date.now() + 30 * 86400_000) };
}
/** For lists of choices on the screens: which kinds of work have a pool. */
export const pooled = async (q: Q): Promise<Record<string, string>> => Object.fromEntries((await q.all('select name, uses from line_pools where cardinality(phones) > 0')).flatMap(p => p.uses.map((u: string) => [u, p.name])));

const whole = (v: unknown, name: string) => { if (v === '' || v == null) return null; const n = Math.round(Number(v)); return n > 0 && n <= 100000 ? n : fail(400, 'Enter a number from 1 to 100,000, or leave it empty', name) };
export async function poolRoutes(app: FastifyInstance) {
  crud(app, { path: 'line/pools', table: 'line_pools', what: 'a number pool', own: 'all', need: 'admin', search: ['x.name'], order: 'x.created_at', max: 50,
    read: async (b, q, _c, old) => {
      const have = (await q.all('select phone from numbers')).map(x => x.phone), phones = [...new Set((Array.isArray(b.phones) ? b.phones : []).map(String).filter((p: string) => have.includes(p)))] as string[], uses = USES.filter(u => Array.isArray(b.uses) && b.uses.includes(u)); if (!phones.length) fail(400, 'Choose at least one number', 'phones');
      const other = uses.length ? await q.one('select name from line_pools where uses && $1::text[] and id is distinct from $2', [uses, old?.id || null]) : null; if (other) fail(409, `Another pool is already used for this: ${other.name}`, 'uses');
      return { name: text(b.name, 'a name', 80, 1, 'name'), phones, uses, same: b.same !== false, near: b.near !== false, turns: b.turns !== false, day_sms: whole(b.day_sms, 'day_sms'), day_calls: whole(b.day_calls, 'day_calls'), updated_at: new Date() };
    },
    extra: async q => ({ numbers: await q.all(`select n.phone, n.label, n.sms, n.voice, coalesce(u.sms, 0)::int as sms_today, coalesce(u.calls, 0)::int as calls_today from numbers n join accounts a on a.id = n.account_id left join line_use u on u.phone = n.phone and u.day = (now() at time zone a.timezone)::date order by n.is_main desc, n.created_at`) }) });
}
