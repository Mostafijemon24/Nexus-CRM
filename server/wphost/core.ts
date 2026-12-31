// WordPress websites on our own servers: what the CRM knows about them, and the work that it asks the servers to do.
import { randomBytes, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { baseHost, urlFor } from '../config.ts';
import { keep } from '../connections.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { agencyHost, fail, type Fail } from '../http.ts';
import { notify } from '../notify.ts';
import { planOf, standing } from '../pay/plans.ts';
import { ask, HostError, LOCAL, mailKey, type Server } from './client.ts';

export const SYS: Scope = { scope: 'system' };
export type At = { agency: string; account: string };
export type Row = { id: string; agency_id: string; account_id: string; ref: string; server_id: string; name: string; host: string; parent_id: string | null; status: string; php: string; memory: number; disk: number; info: any; connection_id: string | null; site_id: string | null; [k: string]: any };
export const atOf = (s: { agency_id: string; account_id: string }): At => ({ agency: s.agency_id, account: s.account_id });
export const NEWS = 'wp_site', go = (s: { id: string }) => 'wh-site/' + s.id;

/* Settings of the platform */
export const BASE = { per_account: 5 as number | null, memory: 512, disk: 5120, proxy: true };
export async function settings(q: Q) { return { ...BASE, ...((await q.one(`select value from settings where key = 'wphost'`))?.value || {}) } as typeof BASE }

/* Servers */
/** The service beside this CRM, when it is switched on. */
export async function ensureLocal() {
  await tx(SYS, async q => { const l = await q.one('select id, url, is_on from wh_servers where is_local'); if (!LOCAL.key) return; if (!l) await q.all(`insert into wh_servers (name, url, zone, is_local) values ('This server', $1, $2, true) on conflict do nothing`, [LOCAL.url, process.env.HOSTER_ZONE || 'sites.' + baseHost]); else if (l.url !== LOCAL.url) await q.all('update wh_servers set url = $2 where id = $1', [l.id, LOCAL.url]) });
}
export const serverOf = async (i: string): Promise<Server> => await tx(SYS, q => q.one<Server>('select id, name, url, zone, key_enc, is_local from wh_servers where id = $1', [i])) || fail(404, 'Not found');
/** Without a key our own server cannot be asked, so it does not count. */
export const usable = `(not s.is_local or ${LOCAL.key ? 'true' : 'false'}) and (s.is_local or s.key_enc <> '')`;
/** The server with the most room. One gigabyte per two websites is a careful guess, because websites rarely use all of their memory at once. */
async function pick(q: Q, memory: number): Promise<Server> {
  const l = await q.all(`select s.id, s.name, s.url, s.zone, s.key_enc, s.is_local, s.max_sites, s.state, (select count(*)::int from wh_sites w where w.server_id = s.id) as n, (select coalesce(sum(memory), 0)::int from wh_sites w where w.server_id = s.id and w.status in ('Setting up', 'Online')) as given from wh_servers s where s.is_on and ${usable}`); if (!l.length) return fail(409, 'WordPress hosting is not set up yet');
  const fit = l.map(s => ({ s, left: s.state?.memory ? s.state.memory / 1048576 * 1.5 - (s.state.dbMemory || 0) / 1048576 - s.given - memory : 1 })).filter(x => (x.s.max_sites == null || x.s.n < x.s.max_sites) && x.left > 0 && !(x.s.state?.disk && x.s.state.disk.free < 4e9)).sort((a, b) => b.left - a.left)[0]; return fit?.s || fail(409, 'There is no room for another website right now. Ask the owner of this system.');
}
/** How many websites this client may have, and how many there are. Work copies do not count. */
export async function room(q: Q, at: At, plus = 0) {
  const [mine, above, have, all, s] = [await planOf(q, at.agency, at.account), await planOf(q, at.agency, null), (await q.one(`select count(*)::int as n from wh_sites where account_id = $1 and parent_id is null and status <> 'Deleted'`, [at.account]))!.n as number, (await q.one(`select count(*)::int as n from wh_sites where agency_id = $1 and parent_id is null and status <> 'Deleted'`, [at.agency]))!.n as number, await settings(q)];
  const own = (mine?.limits as any)?.wp, top = (above?.limits as any)?.wp, max = own ?? s.per_account; if (plus) { if (max != null && have + plus > max) fail(402, max ? 'Your plan has no room for another WordPress website. Choose a larger plan.' : 'WordPress websites are not part of your plan'); if (top != null && all + plus > top) fail(402, 'The plan of your agency has no room for another WordPress website') } return { have, max: max ?? null };
}

/* Work */
export type Input = { backup?: string; note?: string; [k: string]: any };
const path = (s: Row, rest = '') => `/v1/sites/${s.ref}${rest}`;
export const say = async (s: Row, method: string, rest = '', json?: unknown, ms?: number) => await ask(await serverOf(s.server_id), method, path(s, rest), json, ms);
/** What an answer of the server means for the person who asked. */
export const plain = (e: any): never => { if (e instanceof HostError) return fail(e.status >= 400 && e.status < 500 && e.status !== 401 ? e.status === 402 ? 409 : e.status : 502, e.message); throw e };
export const url = (h: string) => urlFor(h);
/** Starts work on a website. Only one thing at a time: the database refuses a second one. A backup that belongs to it is written down first. */
export async function begin(s: Row, kind: string, title: string, body: object, o: { input?: Input; who?: { id: string; name: string } | null; before?: (q: Q) => Promise<unknown> } = {}): Promise<string> {
  const job = randomUUID(), input = o.input || {};
  await tx(SYS, async q => {
    await o.before?.(q); if (!await q.one('insert into wh_jobs (id, agency_id, account_id, site_id, kind, title, input, who, who_name) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing returning id', [job, s.agency_id, s.account_id, s.id, kind, title, input, o.who?.id || null, o.who?.name || ''])) fail(409, 'Something else is running on this website right now. Try again when it is done.');
    if (input.backup) await q.all('insert into wh_backups (id, agency_id, account_id, site_id, kind, note) values ($1, $2, $3, $4, $5, $6)', [input.backup, s.agency_id, s.account_id, s.id, kind === 'backup' ? o.who ? 'By hand' : 'Daily' : 'Before a change', kind === 'backup' ? '' : title]);
  });
  // When the server did not answer, it is not sure whether the work began. Then the next look decides, because the number of the work stays the same.
  try { await say(s, 'POST', `/tasks/${job}/${kind}`, body, 30_000) } catch (e: any) { if (!(e instanceof HostError) || e.status || kind === 'create') { await end(job, 'Failed', { error: e.message, step: '', result: null }); return plain(e) } } return job;
}
/** Looks how far a piece of work is. The page asks for it every few seconds, and the background program does the same. */
export async function follow(job: string) {
  const j = await tx(SYS, q => q.one(`select j.*, w.server_id, w.ref from wh_jobs j join wh_sites w on w.id = j.site_id where j.id = $1`, [job])); if (!j || j.status !== 'Running') return j;
  let t: any; try { t = await ask(await serverOf(j.server_id), 'GET', '/v1/tasks/' + job, undefined, 15_000) } catch (e: any) { if (e.status === 404 || Date.now() - Date.parse(j.created_at) > 6 * 3600_000) return await end(job, 'Failed', { error: e.status === 404 ? 'The server of the websites does not know this work. Try again.' : 'The server of the websites did not answer for six hours', step: '', result: null }); return j }
  if (t.state === 'Running') { if (t.step !== j.step) await tx(SYS, q => q.all(`update wh_jobs set step = $2 where id = $1 and status = 'Running'`, [job, String(t.step).slice(0, 120)])); return { ...j, step: t.step } } return await end(job, t.state === 'Done' ? 'Done' : 'Failed', t);
}
const small = (r: any) => { const { info: _i, ...x } = r || {}; return x };
/** Writes down how it ended, once, together with everything that follows from it. */
export async function end(job: string, status: 'Done' | 'Failed', t: { error: string | null; result: any; step: string }) {
  return await tx(SYS, async q => {
    const j = await q.one(`update wh_jobs set status = $2, step = '', error = $3, result = $4, ended_at = now() where id = $1 and status = 'Running' returning *`, [job, status, t.error?.slice(0, 500) || null, small(t.result)]); if (!j) return await q.one('select * from wh_jobs where id = $1', [job]);
    const s = (await q.one<Row>('select * from wh_sites where id = $1 for update', [j.site_id]))!, ok = status === 'Done', r = t.result || {}, i = j.input as Input;
    if (i.backup) { if (r.size) await q.all(`update wh_backups set status = 'Completed', size = $2 where id = $1`, [i.backup, r.size]); else if (j.kind === 'backup') await q.all(`update wh_backups set status = 'Failed', on_server = false, error = $2 where id = $1`, [i.backup, t.error?.slice(0, 300) || null]); else await q.all('delete from wh_backups where id = $1', [i.backup]) }
    if (r.info) await q.all('update wh_sites set info = $2, info_at = now(), php = coalesce(nullif($3, $4), php) where id = $1', [s.id, r.info, String(r.info.php || '').split('.').slice(0, 2).join('.'), '']);
    if (j.kind === 'create' || j.kind === 'clone') { if (ok) await q.all(`update wh_sites set status = 'Online', size = $2, db_size = $3, checked_at = now() where id = $1`, [s.id, r.size || 0, r.db || 0]); else { await q.all(`update wh_sites set status = 'Failed' where id = $1`, [s.id]); if (s.site_id) await q.all('delete from sites where id = $1', [s.site_id]).catch(() => {}) } }
    if (j.kind === 'php' && ok) await q.all('update wh_sites set php = $2 where id = $1', [s.id, r.php]); if (j.kind === 'address' && ok) { await q.all('update wh_sites set host = $2, link_at = null where id = $1', [s.id, i.host]); if (s.connection_id) await q.all(`update connections set config = config || jsonb_build_object('url', $2::text), label = left($3, 120) where id = $1`, [s.connection_id, url(i.host!), i.host]).catch(() => {}) }
    if (j.kind === 'update' && ok) await q.all('update wh_sites set updated_on = current_date where id = $1', [s.id]); if (j.kind === 'import') await q.all(`update wh_moves set status = $2, error = $3 where site_id = $1 and status = 'Moving in'`, [s.id, ok ? 'Done' : 'Failed', t.error?.slice(0, 300) || null]);
    if (!ok && (!j.who || j.kind === 'import' || j.kind === 'create')) await notify(q, atOf(s), { kind: NEWS, title: j.kind === 'backup' ? 'A backup of a website could not be made' : j.kind === 'update' ? 'A website could not be updated' : 'Work on a website did not succeed', text: `${s.name}: ${t.error || ''}`, go: go(s), to: [j.who] }); return { ...j, status, error: t.error, result: small(t.result) };
  });
}

/* A new website */
export const newRef = () => randomBytes(8).toString('hex'), password = () => randomBytes(15).toString('base64url');
export type New = { name: string; slug: string; parent?: Row | null; from?: Row | null };
/** Writes down a website, its free address and the code that connects it with the CRM. */
export async function add(at: At, o: New): Promise<{ s: Row; src: string }> {
  return await tx(SYS, async q => {
    await q.all(`select pg_advisory_xact_lock(hashtext('wphost:' || $1))`, [at.agency]); if (!o.parent) await room(q, at, 1); const S = await settings(q), memory = o.from?.memory || S.memory, disk = o.from?.disk || S.disk, sv = o.from ? await serverRow(q, o.from.server_id) : await pick(q, memory), host = `${o.slug}.${sv.zone}`;
    if (await q.one('select 1 from wh_hosts where host = $1 union all select 1 from wh_gone where ref in (select ref from wh_sites where host = $1)', [host])) fail(409, 'This address is taken. Choose another one.', 'slug'); const a = (await q.one('select g.slug, g.custom_domain, g.domain_ok from agencies g where g.id = $1', [at.agency]))!;
    // The same connection as in "Connect a website": forms, booking and chat are chosen there.
    let site: any = null; if (!o.parent) site = await q.one(`insert into sites (agency_id, account_id, name, url, key, config) values ($1, $2, $3, $4, $5, $6) returning id, key`, [at.agency, at.account, o.name, host, randomBytes(12).toString('hex'), { platform: 'WordPress' }]); else if (o.parent.site_id) site = await q.one('select id, key from sites where id = $1', [o.parent.site_id]);
    const s = (await q.one<Row>('insert into wh_sites (agency_id, account_id, ref, server_id, name, host, parent_id, memory, disk, site_id, php, backup_daily) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning *', [at.agency, at.account, newRef(), sv.id, o.name, host, o.parent?.id || null, memory, disk, site?.id || null, o.from?.php || '', !o.parent]))!;
    await q.all('insert into wh_hosts (agency_id, account_id, site_id, host, is_free, ok, token) values ($1, $2, $3, $4, true, true, $5)', [at.agency, at.account, s.id, host, '']); return { s, src: site ? `${urlFor(agencyHost(a as any))}/s/${site.key}.js` : '' };
  });
}
const serverRow = async (q: Q, i: string) => (await q.one<Server>('select * from wh_servers where id = $1', [i]))!;
const mailOf = (a: any, ref: string) => ({ url: `${urlFor(agencyHost(a))}/wp-mail`, key: mailKey(ref) });
/** What the server needs to know about the website from us. */
export async function setup(s: Row, src: string) {
  const a = await tx(SYS, q => q.one('select g.slug, g.custom_domain, g.domain_ok from agencies g where g.id = $1', [s.agency_id])); return { host: s.host, memory: s.memory, disk: s.disk, src, mail: mailOf(a as any, s.ref) };
}
/** An application password for the CRM, so that posts and pages of this website can be written here as well. */
export async function link(s: Row) {
  const a = await say(s, 'POST', '/app'), k = await keep(atOf(s), 'wordpress', { password: a.password }, { url: url(s.host), user: a.user }, null); await tx(SYS, q => q.all('update wh_sites set connection_id = $2 where id = $1', [s.id, k.id]));
}
/** Why a website must rest: a stopped client or agency, or an unpaid plan. */
export async function held(q: Q, at: At) {
  const x = await q.one('select a.status as mine, g.status as top from accounts a join agencies g on g.id = a.agency_id where a.id = $1', [at.account]); return !x || x.mine !== 'Active' || x.top !== 'Active' || standing(await planOf(q, at.agency, at.account)) === 'off' || standing(await planOf(q, at.agency, null)) === 'off';
}
export const hostsOf = async (q: Q, s: Row) => (await q.all('select host from wh_hosts where site_id = $1 and ok order by is_free desc, host', [s.id])).map(x => x.host as string);
export const drop = (p: string) => rm(p, { force: true });
export type { Fail };
