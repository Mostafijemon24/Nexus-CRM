// Browsers wait here until something happens to a call. PostgreSQL wakes them, so it works between several servers and the background program.
import pg from 'pg';
import { config } from '../config.ts';

const asleep = new Map<string, Set<() => void>>(); let line: pg.Client | null = null, ready = false, opening: Promise<void> | null = null, closed = false;
const wake = (account: string) => { for (const f of asleep.get(account) || []) f() };
async function listen() {
  if (ready || closed) return; await (opening ??= (async () => {
    const c = new pg.Client({ connectionString: config.appUrl }), gone = () => { if (line === c) { line = null; ready = false } c.end().catch(() => {}) }; c.on('error', gone); c.on('end', gone); c.on('notification', n => { if (n.payload) wake(n.payload) });
    try { await c.connect(); await c.query('listen wa_calls'); if (closed) return void await c.end(); line = c; ready = true } catch { gone() }
  })().finally(() => { opening = null }));
}
/** Asks read() until it says something new or the time is over. Without the line to the database it looks once a second. */
export async function until<T>(account: string, ms: number, read: () => Promise<T>, fresh: (x: T) => boolean, stopped: () => boolean): Promise<T> {
  await listen(); const end = Date.now() + ms; for (;;) {
    let woken = false, ring = () => { woken = true }; const mine = () => ring(), l = asleep.get(account) || new Set(); asleep.set(account, l.add(mine));
    try {
      const x = await read(), left = end - Date.now(); if (fresh(x) || left <= 0 || stopped() || closed) return x;
      if (!woken) await new Promise<void>(ok => { const t = setTimeout(ok, Math.min(left, ready ? 10_000 : 1000)); ring = () => { clearTimeout(t); ok() } }); if (!ready) await listen();
    } finally { l.delete(mine); if (!l.size) asleep.delete(account) }
  }
}
export async function stopWaiting() { closed = true; for (const k of [...asleep.keys()]) wake(k); const c = line; line = null; ready = false; await c?.end().catch(() => {}) }
