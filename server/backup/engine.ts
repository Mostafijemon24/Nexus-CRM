// Makes, sends, tests, restores and clears out copies on three levels. Used by the worker, and by the server before a deletion.
import { profileBack, profileRows } from '../profile/copy.ts';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync, existsSync } from 'node:fs';
import { rm, mkdtemp, stat, writeFile as writeRaw } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { createGzip } from 'node:zlib';
import { config } from '../config.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { b32, open, seal } from '../crypto.ts';
import { audit } from '../http.ts';
import { mail } from '../mail.ts';
import { barred } from '../law/hipaa.ts';
import { planReminders } from '../calendar.ts';
import { gunzipTo, lines, unlock, writeFile } from './file.ts';
import { place } from './places.ts';
import { INSIDE, KEEP, LINKS, NAMED, OTHER_IDS, PARTS, register, TABLES, UNIQUE } from '../registry.ts';
export { PARTS, TABLES };

export type Level = 'platform' | 'agency' | 'account';
export type Who = { level: Level; agency: string | null; account: string | null };
type Row = { id: string; level: Level; agency_id: string | null; account_id: string | null; name: string; key_enc: string; kind: string; stored: { place: string; label: string; ref?: string; error?: string }[]; created_at: Date; sha256?: string | null };

/** What each part of a sub-account's copy holds. Every new tenant table must be added here; a test fails when one is forgotten. */
register({ parts: { 'Settings': ['custom_fields'], 'Contacts and notes': ['contacts', 'notes'], 'Deals and tasks': ['pipelines', 'stages', 'deals', 'tasks'], 'Calendars and bookings': ['calendars', 'appointments', 'appointment_people'], 'Pages and forms': ['assets', 'designs', 'forms', 'form_entries', 'entry_files', 'hits', 'page_domains', 'sites', 'versions'], 'Automations': ['workflows', 'workflow_runs', 'campaigns', 'campaign_people', 'mail_rules', 'keywords', 'targets', 'mail_bodies'], 'Conversations': ['conversations', 'messages', 'files', 'snippets', 'clicks'], 'AI agents': ['ai_agents', 'ai_sources', 'ai_chunks', 'ai_gaps', 'ai_talks', 'ai_steps'], 'What automations did': ['run_logs'], 'Payments': ['products', 'taxes', 'coupons', 'gift_cards', 'money_settings', 'invoice_plans', 'invoices', 'documents', 'signers', 'pay_links', 'orders', 'subscriptions', 'payments', 'refunds'] } });
/** Which row each column points to. need: without that row this one is left out; otherwise only the link is left empty. */
register({ links: {
  notes: { contact_id: { to: 'contacts', need: true } }, stages: { pipeline_id: { to: 'pipelines', need: true } },
  deals: { pipeline_id: { to: 'pipelines', need: true }, stage_id: { to: 'stages', need: true }, contact_id: { to: 'contacts' } }, tasks: { contact_id: { to: 'contacts' }, deal_id: { to: 'deals' } },
  appointments: { calendar_id: { to: 'calendars', need: true }, contact_id: { to: 'contacts' } }, appointment_people: { appointment_id: { to: 'appointments', need: true } },
  form_entries: { form_id: { to: 'forms' }, design_id: { to: 'designs' }, contact_id: { to: 'contacts' } }, entry_files: { entry_id: { to: 'form_entries', need: true } }, page_domains: { home_id: { to: 'designs' } }, designs: { split_id: { to: 'designs' } },
  workflow_runs: { workflow_id: { to: 'workflows', need: true }, contact_id: { to: 'contacts', need: true } }, campaign_people: { campaign_id: { to: 'campaigns', need: true }, contact_id: { to: 'contacts', need: true } }, keywords: { flow_id: { to: 'workflows' } }, clicks: { message_id: { to: 'messages', need: true } }, run_logs: { run_id: { to: 'workflow_runs', need: true }, message_id: { to: 'messages' } },
  conversations: { contact_id: { to: 'contacts', need: true } }, messages: { contact_id: { to: 'contacts', need: true }, mail_id: { to: 'mail_bodies' }, visitor_id: { to: 'chat_visitors' } }, files: { message_id: { to: 'messages', need: true } },
  ai_chunks: { source_id: { to: 'ai_sources', need: true } }, ai_gaps: { contact_id: { to: 'contacts' } }, ai_talks: { agent_id: { to: 'ai_agents', need: true }, contact_id: { to: 'contacts', need: true }, visitor_id: { to: 'chat_visitors', need: true }, message_id: { to: 'messages', need: true } }, ai_steps: { talk_id: { to: 'ai_talks', need: true } },
  gift_cards: { contact_id: { to: 'contacts' } }, invoice_plans: { contact_id: { to: 'contacts', need: true } }, invoices: { contact_id: { to: 'contacts' }, plan_id: { to: 'invoice_plans' } }, documents: { contact_id: { to: 'contacts' } }, signers: { document_id: { to: 'documents', need: true }, contact_id: { to: 'contacts' } }, orders: { contact_id: { to: 'contacts' }, link_id: { to: 'pay_links' }, coupon_id: { to: 'coupons' }, gift_id: { to: 'gift_cards' } }, subscriptions: { contact_id: { to: 'contacts' }, order_id: { to: 'orders' } }, payments: { contact_id: { to: 'contacts' }, invoice_id: { to: 'invoices' }, order_id: { to: 'orders' }, subscription_id: { to: 'subscriptions' } }, refunds: { payment_id: { to: 'payments', need: true } } } });
const PEOPLE = ['owner_id', 'user_id', 'assignee_id', 'created_by', 'done_by', 'decided_by', 'approved_by']; register({ ids: ['session', 'next_id', 'ref', 'flow_id', 'run_id', 'campaign_id', 'about', 'invoice_id', 'entry_id', 'estimate_id', 'document_id'] });
/** Things that are named inside designs and automations. A copy gets new numbers, so they are changed there too. */
register({ named: ['calendars', 'pipelines', 'stages', 'assets', 'designs', 'forms', 'workflows', 'ai_agents', 'ai_sources', 'products', 'documents', 'pay_links'], inside: ['draft', 'live', 'data', 'design', 'config', 'target', 'html', 'items', 'products', 'doc'] }); const BIG = new Set(['media_files', 'files', 'assets', 'entry_files']), UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** What was billed and paid since the copy was made is never taken away by a restore. Only what is missing comes back. */
register({ keep: ['gift_cards', 'money_settings', 'invoices', 'orders', 'subscriptions', 'payments', 'refunds'] });
const LATER = ['stages', 'pipelines']; // removed last: until then deals from the copy may still stand in them

const DIR = resolve(config.dataDir, 'backups'); mkdirSync(DIR, { recursive: true, mode: 0o700 });
export const fileOf = (id: string) => join(DIR, id + '.nxb');
const SYS: Scope = { scope: 'system' }, sys = <T>(f: (q: Q) => Promise<T>) => tx(SYS, f);
const about = (w: Who) => `backup:${w.level}:${w.agency || ''}:${w.account || ''}`;
const whoOf = (r: Row): Who => ({ level: r.level, agency: r.agency_id, account: r.account_id });
export const keyOf = (enc: string, w: Who) => Buffer.from(open(enc, about(w)), 'base64');
export const keyText = (enc: string, w: Who) => b32(keyOf(enc, w)).replace(/(.{4})(?=.)/g, '$1-');
const message = (e: unknown) => ((e as any)?.cause?.code ? 'The other side did not answer' : (e as Error).message || 'Unknown problem').slice(0, 300);

/** Every account, agency and the system itself always has a schedule, from the first minute. Times are spread over the night. */
export async function ensureSettings() {
  await sys(async q => {
    const miss: Who[] = [...await q.all(`select 'account' as level, agency_id as agency, id as account from accounts a where not exists (select 1 from backup_settings where account_id = a.id)`), ...await q.all(`select 'agency' as level, id as agency, null as account from agencies a where not exists (select 1 from backup_settings where agency_id = a.id and level = 'agency')`), ...await q.all(`select 'platform' as level, null as agency, null as account where not exists (select 1 from backup_settings where level = 'platform')`)];
    for (const w of miss) {
      const at = w.level === 'platform' ? '04:00' : `0${1 + Math.floor(Math.random() * 3)}:${String(Math.floor(Math.random() * 60)).padStart(2, '0')}`, z = w.account ? (await q.one('select timezone from accounts where id = $1', [w.account]))?.timezone : 'UTC';
      await q.all(`insert into backup_settings (level, agency_id, account_id, at_time, timezone, key_enc, next_run) values ($1, $2, $3, $4::time, $5, $6, ${NEXT('$4::time', '$5', "'24 hours'")}) on conflict do nothing`, [w.level, w.agency, w.account, at, z || 'UTC', seal(randomBytes(32).toString('base64'), about(w))]);
    }
  });
}
/** The next planned moment after now, in the account's own time zone. */
export const NEXT = (at: string, zone: string, step: string) => `(select min(t) at time zone ${zone} from generate_series(date_trunc('day', now() at time zone ${zone}) - interval '1 day' + ${at}, date_trunc('day', now() at time zone ${zone}) + interval '2 days' + ${at}, interval ${step}) t where t at time zone ${zone} > now())`;
export async function planDue() {
  await sys(async q => {
    for (const s of await q.all(`select * from backup_settings where is_on and next_run <= now() order by next_run limit 200 for update skip locked`)) {
      await queue(q, { level: s.level, agency: s.agency_id, account: s.account_id }, 'Daily');
      await q.all(`update backup_settings set next_run = ${NEXT('at_time', 'timezone', `'${Number(s.every_hours)} hours'`)} where id = $1`, [s.id]);
    }
  });
}
export async function queue(q: Q, w: Who, kind: string) {
  const s = await q.one('select key_enc from backup_settings where level = $1 and agency_id is not distinct from $2 and account_id is not distinct from $3', [w.level, w.agency, w.account]); if (!s) throw new Error('Backups are being prepared. Try again in a minute.');
  const busy = await q.one(`select id from backups where level = $1 and agency_id is not distinct from $2 and account_id is not distinct from $3 and status in ('Waiting', 'Running') and kind = $4`, [w.level, w.agency, w.account, kind]); if (busy) return busy.id as string;
  const name = w.account ? (await q.one('select name from accounts where id = $1', [w.account]))?.name : w.agency ? (await q.one('select name from agencies where id = $1', [w.agency]))?.name : 'Whole system';
  return (await q.one('insert into backups (level, agency_id, account_id, name, key_enc, kind) values ($1, $2, $3, $4, $5, $6) returning id', [w.level, w.agency, w.account, name || '', s.key_enc, kind]))!.id as string;
}

async function* accountRows(q: Q, cols: Record<string, string[]>, counts: Record<string, number>, only = TABLES) {
  yield JSON.stringify({ t: 'account', r: await q.one('select name, profile, timezone from accounts where id = app_account()') }) + '\n';
  for (const t of only) { let last = '00000000-0000-0000-0000-000000000000'; counts[t] = 0; for (;;) { const rows = await q.all(`select row_to_json(x.*)::text as j, x.id from (select ${cols[t]!.map(c => t === 'lw_private' && c === 'value' ? 'lw_show(value) as value' : `"${c}"`).join(', ')} from ${t} where id > $1 order by id limit ${BIG.has(t) ? 10 : /^(designs|forms|versions|mail_bodies|campaigns|workflows)$/.test(t) ? 100 : 2000}) x`, [last]); if (!rows.length) break; counts[t]! += rows.length; last = rows.at(-1)!.id; yield rows.map(r => `{"t":"${t}","r":${r.j}}`).join('\n') + '\n' } }
}
async function* agencyRows(q: Q, counts: Record<string, number>) {
  yield JSON.stringify({ t: 'agency', r: await q.one('select name, slug, custom_domain, brand from agencies where id = app_agency()') }) + '\n';
  const p = await q.all('select u.email, u.name, m.role, m.account_id, m.only_assigned from memberships m join users u on u.id = m.user_id'), a = await q.all('select id, name, status, timezone, profile from accounts'); counts.people = p.length; counts.accounts = a.length;
  for (const r of p) yield JSON.stringify({ t: 'person', r }) + '\n'; for (const r of a) yield JSON.stringify({ t: 'sub-account', r }) + '\n';
  yield* profileRows(q);
}
const columns = async (q: Q) => { const o: Record<string, string[]> = {}; for (const r of await q.all(`select table_name t, column_name c from information_schema.columns where table_schema = 'public' and table_name = any($1) and is_generated = 'NEVER' order by ordinal_position`, [TABLES])) (o[r.t] ||= []).push(r.c); return o };

const pgEnv = (url: string) => { const u = new URL(url); return { PATH: process.env.PATH, PGHOST: u.searchParams.get('host') || u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.slice(1) } };
/** pg_dump, as a stream that fails when the program fails. Without this a broken dump could look like a short, good one. */
async function* dump() {
  if (!config.adminUrl) throw new Error('DATABASE_ADMIN_URL is not set');
  const p = spawn('pg_dump', ['-Fc', '-Z0', '--no-password'], { env: pgEnv(config.adminUrl) as any, stdio: ['ignore', 'pipe', 'pipe'] }); let err = ''; p.stderr.on('data', d => { err = (err + d).slice(-500) });
  const end = new Promise<number | null>((ok, no) => { p.on('close', ok); p.on('error', no) }); end.catch(() => {});
  try { for await (const b of p.stdout) yield b; const code = await end; if (code !== 0) throw new Error('The database could not be copied: ' + err.trim()) } finally { p.kill() }
}

export async function runBackup(id: string) {
  const b = await sys(q => q.one<Row>(`update backups set status = 'Running' where id = $1 and status = 'Waiting' returning *`, [id])); if (!b) return;
  const w = whoOf(b), key = keyOf(b.key_enc, w), path = fileOf(id), counts: Record<string, number> = {}, at = new Date().toISOString();
  try {
    const f = b.level === 'platform' ? await writeFile(path, key, { level: b.level, name: b.name, at, type: 'pg_dump' }, Readable.from(dump()))
      : b.level === 'agency' ? await tx({ scope: 'agency', agency: b.agency_id! }, q => writeFile(path, key, { level: b.level, name: b.name, at, type: 'rows' }, Readable.from(agencyRows(q, counts))), true)
      : await tx({ scope: 'account', agency: b.agency_id!, account: b.account_id! }, async q => { const c = await columns(q); return await writeFile(path, key, { level: b.level, name: b.name, at, type: 'rows', tables: c }, Readable.from(accountRows(q, c, counts))) }, true);
    const tmp = path + '.check'; try { await unlock(path, key, tmp) } finally { await rm(tmp, { force: true }) }
    const stored = [{ place: 'server', label: 'This server' }, ...await send(b, path, f.size)], lost = stored.filter(x => 'error' in x && x.error);
    await sys(q => q.all(`update backups set status = 'Completed', size = $2, sha256 = $3, counts = $4, stored = $5, error = $6, finished_at = now() where id = $1`, [id, f.size, f.sha256, counts, JSON.stringify(stored), lost.length ? lost.map(x => `${x.label}: ${(x as any).error}`).join('. ') : null]));
    if (lost.length) await alert(b, `The copy is safe on the server, but it could not be sent to: ${lost.map(x => `${x.label} (${(x as any).error})`).join(', ')}.`);
  } catch (e) {
    await rm(path, { force: true }); await sys(q => q.all(`update backups set status = 'Failed', error = $2, finished_at = now() where id = $1`, [id, message(e)])); await alert(b, `The backup did not work: ${message(e)}.`); return;
  }
  await prune(w).catch(e => console.error('old copies not cleared:', message(e)));
}
/** A copy goes to the owner's own places and to the level above: a sub-account's also to its agency, an agency's also to the platform owner. */
export const placesFor = (q: Q, w: Who) => q.all(`select * from backup_places where (level = $1 and agency_id is not distinct from $2 and account_id is not distinct from $3) or ($1 = 'account' and level = 'agency' and agency_id = $2) or ($1 = 'agency' and level = 'platform') order by created_at`, [w.level, w.agency, w.account]);
export const openPlace = (p: any) => place(p.kind, JSON.parse(open(p.config_enc, 'place:' + p.id)), c => sys(async q => { await q.all('update backup_places set config_enc = $2 where id = $1', [p.id, seal(JSON.stringify(c), 'place:' + p.id)]) }));
async function send(b: Row, path: string, size: number) {
  const out: any[] = [], safe = b.name.normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'copy', name = `nexus-backups/${b.level}/${safe}-${b.created_at.toISOString().slice(0, 16).replace(':', '')}-${b.id.slice(0, 8)}.nxb`;
  for (const p of await sys(q => placesFor(q, whoOf(b)))) {
    let error: string | null = b.level === 'account' ? await tx({ scope: 'account', agency: b.agency_id!, account: b.account_id! }, q => barred(q, b.account_id!, 'storage')) : null; for (let i = 0; i < 3 && !(i === 0 && error); i++) { try { out.push({ place: p.id, label: p.label, ref: await openPlace(p).put(name, path, size) }); error = null; break } catch (e) { error = message(e); if (i < 2) await new Promise(r => setTimeout(r, config.test ? 10 : 5000 * (i + 1))) } }
    if (error) out.push({ place: p.id, label: p.label, error }); await sys(q => q.all('update backup_places set error = $2 where id = $1', [p.id, error]));
  }
  return out;
}
async function alert(b: Row, textLine: string) {
  const to = await sys(async q => (await q.one('select alert from backup_settings where level = $1 and agency_id is not distinct from $2 and account_id is not distinct from $3', [b.level, b.agency_id, b.account_id]))?.alert === false ? [] : b.level === 'platform' ? await q.all('select email from users where is_platform') : await q.all(`select distinct u.email from memberships m join users u on u.id = m.user_id where m.agency_id = $1 and ((m.account_id is null and m.role = 'owner') or (m.account_id = $2 and m.role = 'admin'))`, [b.agency_id, b.account_id]));
  for (const t of to) await mail(t.email, `Backup needs you: ${b.name}`, textLine + '\n\nOpen Backups in your CRM to see it.');
}

const sumOf = async (f: string) => { const h = createHash('sha256'); for await (const x of createReadStream(f)) h.update(x); return h.digest('hex') };
/** Finds the file: first on this server, then in each cloud it was sent to. Whoever owns the cloud also has the key, so only exactly the file that was sent counts:
 * another one could name websites, files or rows that this account never had. */
async function fetchCopy(b: Row, dir: string) {
  if (existsSync(fileOf(b.id))) return fileOf(b.id);
  let last = 'This copy is no longer on the server or in a connected place'; for (const s of b.stored.filter(x => x.ref)) { const p = await sys(q => q.one('select * from backup_places where id = $1', [s.place])); if (p) try { const to = join(dir, 'copy.nxb'); await openPlace(p).get(s.ref!, to); if (b.sha256 && await sumOf(to) !== b.sha256) throw new Error('This is not the copy that was sent there'); return to } catch (e) { last = message(e) } } throw new Error(last);
}
const newId = (old: string, salt: string) => { const h = createHash('sha256').update(salt + old).digest(); h[6] = (h[6]! & 15) | 64; h[8] = (h[8]! & 63) | 128; return h.toString('hex', 0, 16).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') };

export async function runRestore(id: string) {
  const j = await sys(q => q.one(`update restores set status = 'Running' where id = $1 and status = 'Waiting' returning *`, [id])); if (!j) return;
  const dir = await mkdtemp(join(tmpdir(), 'nexus-restore-'));
  try {
    const b = await sys(q => q.one<Row>('select * from backups where id = $1', [j.backup_id])); if (!b) throw new Error('This copy was removed');
    const plain = join(dir, 'plain.gz'), head = await unlock(await fetchCopy(b, dir), keyOf(b.key_enc, whoOf(b)), plain); let result: any = {};
    if (j.mode === 'test') { result = head.type === 'pg_dump' ? await testDump(plain, dir) : await testRows(plain); await sys(q => q.all('update backups set tested_at = now() where id = $1', [b.id])) }
    else { if (b.level !== 'platform' && j.mode !== 'copy' && await sys(q => q.one(b.level === 'account' ? 'select 1 from accounts where id = $1' : 'select 1 from agencies where id = $1', [b.account_id || b.agency_id]))) await backupNow(whoOf(b), 'Before restore');
    if (b.level === 'agency') result = await restoreAgency(b, plain, j.who);
    else if (b.level === 'account') { result = await restoreAccount(b, plain, head.tables || {}, j.mode, j.part, j.who); const f = await (await import('./vault.ts')).fetchFiles(result.account).catch(e => { console.error('files:', message(e)); return null }); if (f?.lost) result.lost_files = f.lost }
    else throw new Error('The whole system is restored on the server with scripts/restore-system.sh') }
    await sys(q => q.all(`update restores set status = 'Completed', result = $2, finished_at = now() where id = $1`, [id, result]));
  } catch (e) { await sys(q => q.all(`update restores set status = 'Failed', error = $2, finished_at = now() where id = $1`, [id, message(e)])) }
  finally { await rm(dir, { recursive: true, force: true }) }
}
async function testRows(plain: string) { const c: Record<string, number> = {}; for await (const l of lines(plain)) { const t = JSON.parse(l).t; c[t] = (c[t] || 0) + 1 } return c }
async function testDump(plain: string, dir: string) { const f = join(dir, 'db.dump'); await gunzipTo(plain, f); const n = await new Promise<number>((ok, no) => { const p = spawn('pg_restore', ['--list', f], { stdio: ['ignore', 'pipe', 'ignore'] }); let o = ''; p.stdout.on('data', d => { o += d }); p.on('error', no); p.on('close', c => c === 0 ? ok((o.match(/ TABLE DATA /g) || []).length) : no(new Error('The database copy does not open'))) }); return { tables: n, size: (await stat(f)).size } }

/** Brand and name only. People are never given access again by a restore: that stays a decision somebody makes. */
async function restoreAgency(b: Row, plain: string, who: string) {
  let a: any; for await (const l of lines(plain)) { const x = JSON.parse(l); if (x.t === 'agency') { a = x.r; break } } if (!a) throw new Error('This copy has no agency settings');
  await tx({ scope: 'agency', agency: b.agency_id! }, async q => { await q.all('update agencies set name = $2, brand = $3 where id = $1', [b.agency_id, a.name, a.brand]); for await (const l of lines(plain)) if (l.startsWith('{"t":"pf-')) await profileBack(q, b.agency_id!, JSON.parse(l)); await audit(q, null, { name: who }, 'Restored a backup', b.created_at.toISOString().slice(0, 16), { agency: b.agency_id! }) }); return { agency: 1 };
}
/** A copy of a set-up without any people: what a new client starts with. */
export const SETUP: Record<string, string[]> = { 'Fields': ['custom_fields'], 'Pipelines': ['pipelines', 'stages'], 'Calendars': ['calendars'], 'Pages and forms': ['assets', 'designs', 'forms'], 'Automations': ['workflows', 'mail_rules', 'keywords', 'targets', 'snippets'], 'AI agents': ['ai_agents', 'ai_sources', 'ai_chunks'], 'Products and documents': ['products', 'taxes', 'coupons', 'pay_links', 'documents'], 'WhatsApp templates and forms': ['wa_templates', 'wa_flows'] };
export async function snapshot(agency: string, account: string, parts: string[]) {
  const counts: Record<string, number> = {}, only = TABLES.filter(t => parts.some(p => SETUP[p]?.includes(t)));
  return await tx({ scope: 'account', agency, account }, async q => { const c = await columns(q), out: Buffer[] = [], z = Readable.from((async function* () { yield JSON.stringify({ t: 'tables', r: c }) + '\n'; yield* accountRows(q, c, counts, only) })()).pipe(createGzip()); for await (const b of z) out.push(b as Buffer); const data = Buffer.concat(out); if (data.length > 60e6) throw new Error('This set-up is too large for a snapshot. Leave out pages with many pictures.'); return { data, counts } }, true);
}
/** Puts a set-up into an account. What came from the same snapshot before is left as it is. */
export async function load(agency: string, account: string, name: string, data: Buffer, who: string) {
  const dir = await mkdtemp(join(tmpdir(), 'nx-')), f = join(dir, 'rows'); try {
    await writeRaw(f, data); let cols: any; for await (const l of lines(f)) { cols = JSON.parse(l).r; break }
    return await restoreAccount({ agency_id: agency, account_id: account, name, created_at: new Date() } as Row, f, cols, 'add', null, who);
  } finally { await rm(dir, { recursive: true, force: true }) }
}
async function restoreAccount(b: Row, plain: string, saved: Record<string, string[]>, mode: string, part: string | null, who: string) {
  const gone = !(await sys(q => q.one('select 1 from accounts where id = $1 and agency_id = $2', [b.account_id, b.agency_id]))); if (gone) mode = 'copy';
  let target = b.account_id!, first: any; for await (const l of lines(plain)) { first = JSON.parse(l); if (first.t !== 'tables') break } if (first?.t !== 'account') throw new Error('This copy is not complete');
  const fresh = mode === 'copy' || mode === 'add'; if (mode === 'copy') { target = randomUUID(); part = null }
  const tables = part ? PARTS[part] || [] : TABLES, counts: Record<string, number> = {}, remap = (x: string | null) => x && fresh ? newId(x, target) : x;
  const scope: Scope = { scope: 'account', agency: b.agency_id!, account: target };
  const named = new Set<string>(); if (fresh) for await (const l of lines(plain)) { const x = JSON.parse(l); if (NAMED.has(x.t)) named.add(x.r.id) }
  await tx(scope, async q => {
    await q.all(`select set_config('app.quiet', 'on', true)`); // what comes back from a copy is not news: no automation starts because of it
    if (mode === 'copy') { await q.all(`select set_config('app.scope', 'agency', true)`); await q.all('insert into accounts (id, agency_id, name, timezone, profile) values ($1, $2, $3, $4, $5)', [target, b.agency_id, gone ? first.r.name : `${first.r.name} (copy ${b.created_at.toISOString().slice(0, 10)})`.slice(0, 80), first.r.timezone, JSON.parse(JSON.stringify(first.r.profile || {}).replace(/\/a\/([0-9a-f-]{36})/g, (_, i) => '/a/' + remap(i)))]); await q.all(`select set_config('app.scope', 'account', true)`) }
    else await q.all('select 1 from accounts where id = $1 for update', [target]);
    if (mode === 'replace') {
      // Only what is not in the copy is removed. The rest is written over in place, so other parts keep their links to it.
      await q.all('create temp table saved_ids (t text, id uuid) on commit drop'); let ids: { t: string; id: string }[] = []; const put = async () => { if (ids.length) await q.all('insert into saved_ids select * from jsonb_to_recordset($1::jsonb) as x(t text, id uuid)', [JSON.stringify(ids)]); ids = [] };
      for await (const l of lines(plain)) { const { t, r } = JSON.parse(l); if (!tables.includes(t)) continue; ids.push({ t, id: r.id }); if (ids.length >= 5000) await put() } await put(); await q.all('create index on saved_ids (t, id)'); await q.all('analyze saved_ids');
      for (const t of [...tables].reverse().filter(t => !LATER.includes(t) && t !== 'versions' && !KEEP.has(t))) await q.all(t === 'appointment_people' ? `delete from ${t}` : `delete from ${t} x where not exists (select 1 from saved_ids s where s.t = $1 and s.id = x.id)`, t === 'appointment_people' ? [] : [t]);
      if (tables.includes('custom_fields')) await q.all('update accounts set name = $2, timezone = $3, profile = $4 where id = $1', [target, first.r.name, first.r.timezone, first.r.profile])
    }
    const team = new Set((await q.all('select user_id from memberships')).map(x => x.user_id)), now = await columns(q), taken = async (table: string, col: string, v: string, id: string, scope = col === 'slug' ? 'agency' : 'auth') => { await q.all(`select set_config('app.scope', $1, true)`, [scope]); const x = await q.one(`select 1 from ${table} where ${col} = $1 and id <> $2${col === 'host' ? ' and ok' : ''}`, [v, id]); await q.all(`select set_config('app.scope', 'account', true)`); return !!x }; let table = '', batch: any[] = [];
    const flush = async () => {
      if (!batch.length) return; const cols = now[table]!.filter(c => saved[table]?.includes(c)), list = cols.map(c => `"${c}"`).join(', '), links = LINKS[table] || {}, there = (c: string) => `exists (select 1 from ${links[c]!.to} y where y.id = r.${c})`, data = JSON.stringify(batch);
      const from = cols.map(c => links[c] && !links[c].need ? `case when ${there(c)} then r.${c} end` : `r."${c}"`).join(', '), whole = [...Object.keys(links).filter(c => links[c]!.need).map(c => `(r.${c} is null or ${there(c)})`), ...(table === 'appointment_people' ? ['r.user_id is not null'] : [])].join(' and ') || 'true', clash = mode === 'replace' && table !== 'versions' && !KEEP.has(table) ? `(id) do update set ${cols.filter(c => c !== 'id').map(c => `"${c}" = excluded."${c}"`).join(', ')}${table === 'messages' ? ` where excluded.status <> 'Cancelled'` : ''}` : 'do nothing';
      if (['calendars', 'designs', 'forms', 'pay_links'].includes(table)) for (const c of batch) if (c.slug && await taken(table, 'slug', c.slug, c.id)) c.slug = `${String(c.slug).slice(0, 50)}-${randomBytes(3).toString('hex')}`;
      for (const [k, how] of Object.entries(UNIQUE[table] || {})) for (const c of batch) if (c[k] && await taken(table, k, c[k], c.id, 'agency')) c[k] = how === 'slug' ? `${String(c[k]).slice(0, 50)}-${randomBytes(3).toString('hex')}` : randomBytes(16).toString('hex');
      if (table === 'workflows') for (const c of batch) if (await taken(table, 'hook', c.hook, c.id)) c.hook = randomBytes(20).toString('hex'); if (table === 'sites') for (const c of batch) if (await taken(table, 'key', c.key, c.id)) c.key = randomBytes(12).toString('hex'); if (table === 'page_domains') for (const c of batch) if (c.ok && await taken(table, 'host', c.host, c.id)) c.ok = false;
      let n = (await q.all(`insert into ${table} (${list}) select ${from} from jsonb_populate_recordset(null::${table}, $1::jsonb) r where ${whole} on conflict ${clash} returning id`, [JSON.stringify(batch)])).length;
      if (['contacts', 'calendars', 'designs', 'forms', 'workflows', 'ai_agents', 'products', 'pay_links'].includes(table) && mode === 'missing') n += (await q.all(`update ${table} c set deleted_at = null from jsonb_populate_recordset(null::${table}, $1::jsonb) r where r.id = c.id and c.deleted_at is not null and r.deleted_at is null returning c.id`, [data])).length;
      counts[table] = (counts[table] || 0) + n; batch = [];
    };
    for await (const l of lines(plain)) {
      const { t, r } = JSON.parse(l); if (!tables.includes(t)) continue; if (t !== table || batch.length >= (BIG.has(t) ? 5 : /^(designs|forms|versions|mail_bodies|campaigns|workflows)$/.test(t) ? 50 : 1000)) { await flush(); table = t }
      r.agency_id = b.agency_id; r.account_id = target; r.id = remap(r.id); for (const k of [...Object.keys(LINKS[t] || {}), ...OTHER_IDS]) if (typeof r[k] === 'string' && r[k].length === 36) r[k] = remap(r[k]); for (const k of PEOPLE) if (r[k] && !team.has(r[k])) r[k] = null; if (Array.isArray(r.people)) r.people = r.people.filter((x: string) => team.has(x));
      if (t === 'messages' && ['Scheduled', 'Waiting', 'Sending'].includes(r.status)) r.status = 'Cancelled'; // a restore never writes to customers
      // Nothing starts to run or to send by itself: somebody looks at it first and turns it on again.
      if (t === 'workflows') Object.assign(r, { is_on: false, listens: [], clock: {} }); if (t === 'workflow_runs' && r.status === 'Active') Object.assign(r, { status: 'Stopped', reason: 'Brought back from a copy', step: null, wait: null, ended_at: new Date().toISOString() });
      // Templates and forms at Meta belong to one WhatsApp account. A copy starts again as a draft.
      if (fresh && (t === 'wa_templates' || t === 'wa_flows')) Object.assign(r, { ext_id: null, status: 'DRAFT', synced_at: null, ...(t === 'wa_templates' ? { reason: null, tip: null, quality: null, sent_kind: null, edits: [], next_kind: null, next_at: null } : { preview: null, health: null, errors: [] }) });
      if (t === 'sequences' && r.status === 'Active') r.status = 'Paused'; if (t === 'route_settings') r.is_on = false; if (t === 'route_log') r.due_at = null;
      if (t === 'campaigns' && ['Scheduled', 'Sending', 'Paused'].includes(r.status)) r.status = 'Cancelled'; if (t === 'campaign_people' && r.status === 'Waiting') Object.assign(r, { status: 'Skipped', reason: 'Brought back from a copy' }); if (t === 'conversations') r.waiting_since = r.answer_by = null; if (Array.isArray(r.tell)) r.tell = r.tell.filter((x: string) => team.has(x));
      // Payments: nobody gets a bill or a reminder because of a restore. Public addresses of a second copy are new ones.
      if (fresh && !gone && r.code && ['invoices', 'signers', 'orders'].includes(t)) r.code = randomUUID().replace(/-/g, ''); if (t === 'invoice_plans') r.is_on = false; if (t === 'invoices') r.reminded = [1, 2, 3, 4, 5, 6]; if (t === 'orders' && r.status === 'Open') r.status = 'Cancelled'; if (t === 'subscriptions' && mode === 'copy' && !gone) r.status = 'Cancelled';
      if (t === 'documents' && mode === 'add') { if (!r.template) continue; r.contact_id = null } if (t === 'products' && mode === 'add') r.sold = 0; if (t === 'coupons' && mode === 'add') r.used = 0;
      if (t === 'ai_agents') r.is_on = false; if (t === 'ai_talks') r.due_at = r.lease = r.lease_until = r.draft = null; if (t === 'ai_sources') { r.lease_until = null; if (r.status !== 'Failed') r.status = r.kind === 'website' && !r.size ? 'Waiting' : 'Ready' }
      if (named.size) for (const k of INSIDE) if (r[k]) { const s = JSON.stringify(r[k]), z = s.replace(UUID, x => named.has(x) ? remap(x)! : x); if (z !== s) r[k] = JSON.parse(z) }
      batch.push(r);
    }
    await flush(); if (mode === 'replace') for (const t of LATER) if (tables.includes(t)) await q.all(`delete from ${t} x where not exists (select 1 from saved_ids s where s.t = $1 and s.id = x.id)`, [t]);
    if (tables.includes('appointments') && mode !== 'add' && (mode !== 'copy' || gone)) await planReminders(q); // a test copy never writes to customers
    await audit(q, null, { name: who }, mode === 'add' ? 'Loaded a snapshot' : 'Restored a backup', mode === 'add' ? b.name : b.created_at.toISOString().slice(0, 16).replace('T', ' '), { agency: b.agency_id!, account: target });
  });
  return { ...counts, account: target, made: mode === 'copy' };
}

/** Keeps one copy a day, a week and a month as set, everything from the last 24 hours, and other copies for 30 days. */
export function toDrop(list: { id: string; kind: string; status: string; created_at: Date }[], k: { d: number; w: number; m: number }, now = Date.now()) {
  const keep = new Set<string>(), day = 86400_000, good = list.filter(x => x.status === 'Completed').sort((a, b) => +b.created_at - +a.created_at); if (good[0]) keep.add(good[0].id); // the newest good copy always stays
  const slot = (n: number, of: (d: Date) => string) => { const seen = new Set<string>(); for (const x of good.filter(x => x.kind === 'Daily')) { const s = of(x.created_at); if (seen.has(s)) continue; if (seen.size >= n) break; seen.add(s); keep.add(x.id) } };
  slot(k.d, d => d.toISOString().slice(0, 10)); slot(k.w, d => String(Math.floor((+d / day + 3) / 7))); slot(k.m, d => d.toISOString().slice(0, 7));
  for (const x of list) { const age = now - +x.created_at; if (age < day || (x.kind !== 'Daily' && age < 30 * day) || (x.status === 'Failed' && age < 14 * day) || /Waiting|Running/.test(x.status)) keep.add(x.id) }
  return list.filter(x => !keep.has(x.id)).map(x => x.id);
}
export async function prune(w: Who) {
  const [s, list] = await sys(async q => [await q.one('select * from backup_settings where level = $1 and agency_id is not distinct from $2 and account_id is not distinct from $3', [w.level, w.agency, w.account]), await q.all<Row & { status: string }>('select * from backups where level = $1 and agency_id is not distinct from $2 and account_id is not distinct from $3', [w.level, w.agency, w.account])] as const); if (!s) return;
  const drop = new Set(toDrop(list, { d: s.keep_daily, w: s.keep_weekly, m: s.keep_monthly })); for (const b of list) if (drop.has(b.id)) await dropCopy(b);
}
async function dropCopy(b: Row) {
  for (const s of b.stored.filter(x => x.ref)) { const p = await sys(q => q.one('select * from backup_places where id = $1', [s.place])); if (p) await openPlace(p).del(s.ref!) }
  await rm(fileOf(b.id), { force: true }); await sys(q => q.all('delete from backups where id = $1', [b.id]));
}
/** Copies of accounts and agencies that were deleted more than 30 days ago. */
export async function pruneDeleted() { for (const b of await sys(q => q.all<Row>(`select * from backups b where created_at < now() - interval '30 days' and ((level = 'account' and not exists (select 1 from accounts where id = b.account_id)) or (level = 'agency' and not exists (select 1 from agencies where id = b.agency_id))) limit 500`))) await dropCopy(b).catch(e => console.error('old copy not cleared:', message(e))) }
/** Once a month the newest copy of everything is opened and checked, without anybody asking. */
export async function planTests() { await sys(q => q.all(`insert into restores (backup_id, level, agency_id, account_id, mode, who) select b.id, b.level, b.agency_id, b.account_id, 'test', 'System' from (select distinct on (level, agency_id, account_id) * from backups where status = 'Completed' order by level, agency_id, account_id, created_at desc) b where not exists (select 1 from backups t where t.level = b.level and t.agency_id is not distinct from b.agency_id and t.account_id is not distinct from b.account_id and t.tested_at > now() - interval '30 days') and not exists (select 1 from restores r where r.backup_id = b.id and r.mode = 'test' and r.created_at > now() - interval '2 days')`)) }
/** Used before something is deleted: makes a copy right now and refuses to go on when that fails. */
export async function backupNow(w: Who, kind = 'By hand') { await ensureSettings(); const id = await sys(q => queue(q, w, kind)); await runBackup(id); let b: any; for (let i = 0; i < 600; i++) { b = await sys(q => q.one('select status, error from backups where id = $1', [id])); if (b?.status !== 'Running') break; await new Promise(r => setTimeout(r, 1000)) } if (b?.status !== 'Completed') throw new Error(b?.error || 'The backup did not work'); return id }
