// Who gets one of the few database connections next. Without this, one address (or one customer under attack) could hold all of them and everybody else would wait.
import { AsyncLocalStorage } from 'node:async_hooks';
import type pg from 'pg';

export type Lane = { /** one visitor or one login */ who: string; /** whose address it is */ host: string; known: boolean; held: number };
export const lanes = new AsyncLocalStorage<Lane>();
/** Of 20 connections: visitors get 14 at most, one customer 10, one visitor 5. The rest stays free for people who are logged in, for news from other companies and for work inside work. */
export const SHARE = { all: 18, visitors: 14, host: 10, hostKnown: 14, who: 5, waiting: 1500, each: 80, ms: 10_000 };
export class Busy extends Error { code = 'NEXUS_BUSY' }
type Job = { l: Lane; go: () => void; t: NodeJS.Timeout };
const queue = new Map<string, Job[]>(), who = new Map<string, number>(), host = new Map<string, number>(); let all = 0, visitors = 0, waiting = 0;
export const load = () => ({ running: all, visitors, waiting });
const add = (m: Map<string, number>, k: string, n: number) => { const v = (m.get(k) || 0) + n; if (v > 0) m.set(k, v); else m.delete(k) };
const free = (l: Lane) => all < SHARE.all && (who.get(l.who) || 0) < SHARE.who && (l.known || visitors < SHARE.visitors) && (host.get(l.host + l.known) || 0) < (l.known ? SHARE.hostKnown : SHARE.host);
const count = (l: Lane, n: 1 | -1) => { all += n; if (!l.known) visitors += n; add(who, l.who, n); add(host, l.host + l.known, n); l.held += n };
/** Everybody in turn, logged-in people first. Whoever got one goes to the end of the line. */
function next() { if (waiting) for (const known of [true, false]) for (const [k, l] of [...queue]) { if (all >= SHARE.all) return; const j = l[0]!; if (j.l.known !== known || !free(j.l)) continue; l.shift(); waiting--; queue.delete(k); if (l.length) queue.set(k, l); clearTimeout(j.t); count(j.l, 1); j.go() } }
export async function connect(pool: pg.Pool): Promise<{ c: pg.PoolClient; done: (e?: Error) => void }> {
  const l = lanes.getStore();
  // Work without a visitor, and a second connection for somebody who already holds one: waiting here could block itself for ever.
  if (!l || l.held > 0) { const c = await pool.connect(); return { c, done: e => c.release(e) } }
  if (!queue.has(l.who) && free(l)) count(l, 1); else await new Promise<void>((ok, no) => {
    const q = queue.get(l.who) || []; if (waiting >= SHARE.waiting || q.length >= SHARE.each) return no(new Busy('Too many are waiting'));
    const j: Job = { l, go: ok, t: setTimeout(() => { const i = q.indexOf(j); if (i >= 0) { q.splice(i, 1); waiting--; if (!q.length && queue.get(l.who) === q) queue.delete(l.who) } no(new Busy('Waited too long')) }, SHARE.ms) }; q.push(j); waiting++; queue.set(l.who, q);
  });
  let c: pg.PoolClient; try { c = await pool.connect() } catch (e) { count(l, -1); next(); throw e }
  return { c, done: e => { c.release(e); count(l, -1); next() } };
}
