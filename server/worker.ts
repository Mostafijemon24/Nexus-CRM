// The background program: sends messages and campaigns, runs automations, reads mailboxes, plans, makes and tests backups. Run exactly one; a second one waits until the first stops.
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { config } from './config.ts';
import { guard, tx, pool } from './db.ts';
import { sendDue } from './calendar.ts';
import { closeCalls, sendWaiting } from './talk.ts';
import { readMail } from './mailbox.ts';
import { flows } from './flows.ts';
import { campaigns, deliveries, tidy } from './campaigns.ts';
import { chats } from './ai/chat.ts';
import { jobs, tidyJobs } from './ai/jobs.ts';
import { closeTalks } from './ai/voice.ts';
import { readSources } from './ai/know.ts';
import { late } from './rules.ts';
import { openTries } from './pay/desk.ts';
import { askSubs, leftOrders, overdue, repeat } from './pay/money.ts';
import { askPlans, credits, dunning, fillUp, lowWallets } from './pay/plans.ts';
import { expired } from './pay/papers.ts';
import { checkIn } from './pay/licence.ts';
import { readBills } from './pay/usage.ts';
import { HOURLY, ROUNDS } from './registry.ts';
import './mods/index.ts';
import { filesRound } from './backup/vault.ts';
import { ensureSettings, planDue, planTests, pruneDeleted, runBackup, runRestore } from './backup/engine.ts';

let on = true; const busy = new Set<Promise<void>>(), SYS = { scope: 'system' } as const;
const wait = (ms: number) => new Promise(r => setTimeout(r, ms)), safe = async (n: string, f: () => Promise<unknown>) => { try { await f() } catch (e) { console.error(n + ':', (e as Error).message) } };
/** Runs beside everything else, and never twice at the same time: one slow provider must not hold up the rest. */
const side = new Map<string, Promise<void>>(), beside = (n: string, f: () => Promise<unknown>) => { if (!side.has(n)) side.set(n, safe(n, f).then(() => { side.delete(n) })) };
/** Money matters that do not need to happen this very second. */
export async function moneyRound() { for (const [n, f] of [['regular invoices', repeat], ['reminders', overdue], ['documents', expired], ['subscriptions', askSubs], ['plans', askPlans], ['unpaid plans', dunning], ['plan credit', credits], ['top-up', fillUp], ['low wallets', lowWallets]] as const) await safe(n, f) }
let round = 0, turn = 0;
export async function tick() {
  beside('messages', () => sendWaiting()); beside('campaign messages', () => sendWaiting(true)); beside('automations', flows); beside('campaigns', campaigns); beside('deliveries', deliveries); beside('targets', late); beside('mailboxes', readMail); beside('calls', async () => { await closeCalls(); await closeTalks() }); beside('agents', chats); beside('AI work', jobs); beside('knowledge', readSources); beside('payments', openTries); beside('orders', leftOrders);
  if (Date.now() - turn > 20_000) { turn = Date.now(); for (const [n, f] of Object.entries(ROUNDS)) beside(n, f) }
  if (Date.now() - round > 120_000) { round = Date.now(); beside('money', moneyRound) }
  await safe('settings', ensureSettings); await safe('plan', planDue); await safe('booking mails', sendDue);
  while (busy.size < 3) {
    const j = await tx(SYS, q => q.one(`(select id, 'b' as k, created_at from backups where status = 'Waiting' order by created_at limit 1) union all (select id, 'r', created_at from restores where status = 'Waiting' order by created_at limit 1) order by created_at limit 1`)); if (!j) break;
    const p = safe('job', () => j.k === 'b' ? runBackup(j.id) : runRestore(j.id)).then(() => { busy.delete(p) }); busy.add(p); await wait(150);
  }
}
export const idle = () => Promise.all([...busy, ...side.values()]);
/** What a program that was cut off left between two steps, such as an opened backup. */
export async function sweep(dir = process.env.TMPDIR) { if (!dir) return; for (const f of (await readdir(dir).catch(() => [] as string[])).filter(x => /^(nexus-(film|restore|place|open)-|nx-)\w{6}$/.test(x))) { const p = join(dir, f), s = await stat(p).catch(() => null); if (s && s.mtimeMs < Date.now() - 86400_000) await rm(p, { recursive: true, force: true }) } }
async function main() {
  await guard(); const lock = new pg.Client({ connectionString: config.appUrl }); await lock.connect(); lock.on('error', () => process.exit(1)); await lock.query('select pg_advisory_lock(7423)'); await sweep();
  // Work that was cut off by a restart is marked as failed, so nobody believes it finished.
  await tx(SYS, async q => { for (const t of ['backups', 'restores']) await q.all(`update ${t} set status = 'Failed', error = 'The server stopped while this was running', finished_at = now() where status = 'Running'`) });
  for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => { on = false });
  console.log('worker ready'); let hour = 0, day = 0;
  while (on) { await safe('tick', tick); if (Date.now() - day > 20 * 3600_000) { day = Date.now(); beside('licence', checkIn) } if (Date.now() - hour > 3600_000) { hour = Date.now(); beside('ledger', () => readBills()); beside('big files', filesRound); for (const [n, f] of Object.entries(HOURLY)) beside(n, f); await safe('clean', pruneDeleted); await safe('tidy', tidy); await safe('AI tidy', tidyJobs); await safe('tests', planTests); await safe('attempts', () => tx({ scope: 'auth' }, async q => { await q.all(`delete from attempts where at < now() - interval '1 day'`); await q.all('delete from sessions where expires_at < now()'); await q.all(`delete from links where expires_at < now() - interval '7 days'`); await q.all(`delete from lg_events where at < now() - interval '180 days'`); await q.all(`delete from lg_seen where last_at < now() - interval '400 days'`) })) } await wait(3000) }
  await idle(); await lock.end(); await pool.end();
}
if (process.argv[1]?.endsWith('worker.ts')) await main();
