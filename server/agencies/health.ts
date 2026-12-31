// How the server is doing: a check every minute, how fast answers are, what went wrong, alerts by email, and whether there is a newer version.
import os from 'node:os';
import { statfs, readFile } from 'node:fs/promises';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { call } from '../campaigns.ts';
import { tx, type Q } from '../db.ts';
import { canMail, mail, mailState as lastMail } from '../mail.ts';
import { VERSION } from '../pay/licence.ts';
import { ownersOf } from './guard.ts';

const SYS = { scope: 'system' } as const, started = new Date().toISOString();
const self = () => ({ started, version: VERSION, node: process.version, memory: process.memoryUsage().rss, pid: process.pid });
export const beat = (name: 'web' | 'worker', more = {}) => tx(SYS, q => q.all('insert into beats (name, at, info) values ($1, now(), $2) on conflict (name) do update set at = now(), info = excluded.info', [name, { ...self(), ...more }]));

/* How fast the web program answers. Kept in memory for a minute, then written as one line. */
let times: number[] = [], bad = 0; const wrong: { method: string; path: string; message: string }[] = [];
export const answered = async (r: FastifyRequest, p: FastifyReply) => { if (r.url === '/healthz') return; if (times.length < 200_000) times.push(p.elapsedTime); if (p.statusCode >= 500) bad++ };
/** Only the pattern of the address is kept, never whose data it was. */
export const failed = (r: FastifyRequest, e: any) => { if (wrong.length < 50) wrong.push({ method: r.method, path: r.routeOptions?.url || '?', message: `${e?.code ? e.code + ' ' : ''}${String(e?.message || e)}`.slice(0, 200) }) };
export async function flush() {
  const l = times.sort((a, b) => a - b), w = wrong.splice(0), b = bad; times = []; bad = 0;
  await tx(SYS, async q => { if (l.length) await q.all(`insert into web_minutes (at, n, errors, avg, p95) values (now(), $1, $2, $3, $4)`, [l.length, b, Math.round(l.reduce((n, x) => n + x, 0) / l.length), Math.round(l[Math.floor(l.length * .95)] || 0)]); for (const x of w) await q.all('insert into web_errors (method, path, message) values ($1, $2, $3)', [x.method, x.path, x.message]) }); await saveMail(); await beat('web');
}

export const PARTS = { web: 'Website', worker: 'Background program', database: 'Database', mail: 'Email', disk: 'Disk', backups: 'Backups', jobs: 'Waiting jobs' } as const;
export type Alerts = { on?: boolean; to?: string; wait?: number; disk?: number; errors?: number };
export const alertsOf = async (q: Q): Promise<Alerts> => ({ wait: 5, disk: 90, errors: 1, ...(await q.one(`select value from settings where key = 'alerts'`))?.value });
export async function disk() { const s = await statfs(config.dataDir).catch(() => statfs('/')); return { size: s.blocks * s.bsize, free: s.bavail * s.bsize } }
type Part = { ok: boolean; note?: string; ms?: number };
/** Which address the background program asks to see whether the website answers. In Docker the website is another machine. */
export const probe = { web: async (): Promise<Part> => { const t = Date.now(); try { const r = await fetch(process.env.WEB_CHECK || `http://127.0.0.1:${config.port}/healthz`, { signal: AbortSignal.timeout(8000) }); return { ok: r.ok, ms: Date.now() - t, ...(r.ok ? {} : { note: `It answered with ${r.status}` }) } } catch { return { ok: false, note: 'It did not answer' } } }, disk };
export async function check(by: 'web' | 'worker') {
  await saveMail(); const parts: Record<string, Part> = {}, t = Date.now(); if (by === 'worker') parts.web = await probe.web();
  await tx(SYS, async q => {
    await q.one('select 1'); parts.database = { ok: true, ms: Date.now() - t }; const a = await alertsOf(q); parts.worker = by === 'worker' ? { ok: true } : { ok: false, note: 'No sign of life for three minutes' };
    const d = await probe.disk(), used = Math.round((1 - d.free / d.size) * 100); parts.disk = { ok: used < a.disk!, note: `${used}% used` }; if (canMail() || config.test) parts.mail = await mailState(q);
    const b = await q.one(`select count(*) filter (where status = 'Failed' and not exists (select 1 from backups n where n.level = b.level and n.agency_id is not distinct from b.agency_id and n.account_id is not distinct from b.account_id and n.created_at > b.created_at and n.status = 'Completed')) as bad from backups b where created_at > now() - interval '2 days'`); parts.backups = { ok: !b!.bad, ...(b!.bad ? { note: `${b!.bad} did not work` } : {}) };
    const j = await q.one(`select count(*) as n from messages where status = 'Waiting' and send_at < now() - $1 * interval '1 minute' and not exists (select 1 from send_stops s where s.ended_at is null and s.agency_id = messages.agency_id and (s.account_id is null or s.account_id = messages.account_id))`, [a.wait]); parts.jobs = { ok: !j!.n, ...(j!.n ? { note: `${j!.n} wait too long` } : {}) };
    await q.all('insert into health_checks (ok, parts) values ($1, $2) on conflict do nothing', [Object.values(parts).every(x => x.ok), parts]);
  }); await tell(); return parts;
}
/** Both programs send emails; each writes down how its last one went. */
let told: string | null = null; const saveMail = async () => { const s = lastMail(); if (!s.at || s.at === told) return; told = s.at; await tx({ scope: 'platform' }, q => q.all(`insert into settings (key, value) values ('mail_state', $1) on conflict (key) do update set value = excluded.value`, [s])) };
/** Email has no answer that proves it works, so the state is what happened to the last ones. */
const mailState = async (q: Q): Promise<Part> => { const s = (await q.one(`select value from settings where key = 'mail_state'`))?.value; return s?.error ? { ok: false, note: String(s.error).slice(0, 200) } : { ok: true } };
/** Two bad checks in a row are an alarm, two good ones end it. */
async function tell() {
  const x = await tx({ scope: 'platform' }, async q => {
    const a = await alertsOf(q); await q.all('select pg_advisory_xact_lock(7431)'); const last = await q.all('select parts from health_checks order by at desc limit 2'), was = (await q.one(`select value from settings where key = 'alert_state'`))?.value || {}, now = { ...was }; if (last.length < 2) return null; const down: string[] = [], up: string[] = [];
    for (const k of Object.keys(PARTS) as (keyof typeof PARTS)[]) { const [n, p] = [last[0]!.parts[k], last[1]!.parts[k]]; if (!n || !p) continue; if (!n.ok && !p.ok && !was[k]) { now[k] = new Date().toISOString(); down.push(`${PARTS[k]}: ${n.note || 'does not work'}`) } if (n.ok && p.ok && was[k]) { delete now[k]; up.push(PARTS[k]) } }
    const e = await q.one(`select coalesce(sum(n), 0) as n, coalesce(sum(errors), 0) as e from web_minutes where at > now() - interval '15 minutes'`), rate = e!.n >= 50 ? e!.e / e!.n * 100 : 0; if (rate > a.errors! && !was.errors) { now.errors = new Date().toISOString(); down.push(`Errors: ${rate.toFixed(1)}% of the answers in 15 minutes`) } if (rate <= a.errors! / 2 && was.errors) { delete now.errors; up.push('Errors') }
    if (!down.length && !up.length) return null; await q.all(`insert into settings (key, value) values ('alert_state', $1) on conflict (key) do update set value = excluded.value`, [now]); return a.on ? { to: a.to ? [a.to] : await ownersOf(q), down, up } : null;
  }); if (!x) return;
  for (const to of x.to) await mail(to, x.down.length ? `The server needs you: ${config.baseDomain}` : `Works again: ${config.baseDomain}`, [...x.down.length ? ['This does not work right now:', ...x.down.map(s => '- ' + s), ''] : [], ...x.up.length ? ['This works again:', ...x.up.map(s => '- ' + s)] : []].join('\n'));
}
/** The website looks after the background program, because that one cannot report its own end. */
export async function watchWorker() { const b = await tx(SYS, q => q.one(`select at < now() - interval '3 minutes' as old from beats where name = 'worker'`)); if (b?.old) await check('web') }
export const tidyHealth = () => tx(SYS, async q => { await q.all(`delete from health_checks where at < now() - interval '35 days'`); await q.all(`delete from web_minutes where at < now() - interval '35 days'`); await q.all(`delete from web_errors where at < now() - interval '14 days'`) });

const load = async () => { const t = () => os.cpus().reduce((n, c) => { const s = Object.values(c.times).reduce((a, b) => a + b, 0); return [n[0]! + s, n[1]! + c.times.idle] }, [0, 0]), a = t(); await new Promise(r => setTimeout(r, 250)); const b = t(), all = b[0]! - a[0]!; return all ? Math.round((1 - (b[1]! - a[1]!) / all) * 100) : 0 };
export async function server() {
  const [cpu, d] = await Promise.all([load(), disk()]); let free = os.freemem(); try { const m = /MemAvailable:\s+(\d+)/.exec(await readFile('/proc/meminfo', 'utf8')); if (m) free = Number(m[1]) * 1024 } catch {}
  return await tx(SYS, async q => ({
    cpu, cores: os.cpus().length, load: os.loadavg()[0]!, memory: { size: os.totalmem(), free }, disk: d, up: os.uptime(), system: `${os.type()} ${os.release()}`, version: VERSION, node: process.version, postgres: (await q.one('show server_version'))!.server_version.split(' ')[0] as string, ...(await q.one(`select pg_database_size(current_database()) as db, (select count(*) from pg_stat_activity where datname = current_database()) as links, (select extract(epoch from now() - pg_postmaster_start_time())) as dbup`)) as { db: number; links: number; dbup: string },
    tables: await q.all(`select relname as name, pg_total_relation_size(c.oid) as size, greatest(reltuples, 0)::bigint as rows from pg_class c join pg_namespace n on n.oid = c.relnamespace where nspname = 'public' and relkind = 'r' order by 2 desc limit 10`),
    beats: await q.all(`select name, at, info, at > now() - interval '3 minutes' as ok from beats order by name desc`), waiting: (await q.one(`select count(*) as n from messages where status = 'Waiting' and send_at <= now()`))!.n as number,
    hours: await q.all(`select h as at, (select count(*) from messages where is_out and channel <> 'Call' and at >= h and at < h + interval '1 hour' and status in ('Sent', 'Delivered', 'Failed')) + (select count(*) from deliveries where at >= h and at < h + interval '1 hour') + (select count(*) from ai_usage where at >= h and at < h + interval '1 hour') as n from generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), interval '1 hour') h`),
  }));
}

/* Newer versions. The program only looks; a person installs. */
export const parseLog = (s: string) => s.split(/^## /m).slice(1).map(x => { const [h, ...l] = x.trim().split('\n'), m = /^v?([\d.]+)(?:\s*[(,-]*\s*(\d{4}-\d\d-\d\d)\)?)?/.exec(h!); return { version: m?.[1] || h!, date: m?.[2] || null, items: l.filter(z => /^[-*] /.test(z)).map(z => z.slice(2).trim()) } });
export const newer = (a: string, b: string) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false };
export async function lookUp(force = false) {
  const s = await tx(SYS, async q => (await q.one(`select value from settings where key = 'updates'`))?.value); if (!s?.on || !s.url || (!force && s.at && Date.now() - Date.parse(s.at) < 20 * 3600_000)) return s || {}; const n: any = { ...s, at: new Date().toISOString(), error: null };
  try { const r = await call(s.url, { method: 'GET', headers: { accept: 'application/json' }, max: 60_000 }); if (r.status !== 200) throw new Error(`The address answered with ${r.status}`); const j = JSON.parse(r.text); if (!/^\d+(\.\d+){0,3}$/.test(String(j?.version))) throw new Error('The answer names no version'); n.found = { version: String(j.version), notes: String(j.notes || '').slice(0, 3000), date: /^\d{4}-\d\d-\d\d$/.test(j.date) ? j.date : null } } catch (e) { n.error = e instanceof SyntaxError ? 'The answer is not readable' : (e as Error).message }
  await tx({ scope: 'platform' }, q => q.all(`insert into settings (key, value) values ('updates', $1) on conflict (key) do update set value = excluded.value`, [n])); return n;
}
