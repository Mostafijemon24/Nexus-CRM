// What happens to hosted websites without anybody clicking: following work, backups, updates, looking whether they answer, resting when a client is stopped, and cleaning up.
import { randomUUID } from 'node:crypto';
import { readdir, rm, stat } from 'node:fs/promises';
import { mail } from '../mail.ts';
import { tx } from '../db.ts';
import { notify } from '../notify.ts';
import { noteSeen, outside } from '../ends/uptime.ts';
import { ask, HostError, mailKey, mark, tmp } from './client.ts';
import { dropCopy, dropRefs, sendCopies } from './copies.ts';
import { agencyHost } from '../http.ts';
import { config, urlFor } from '../config.ts';
import { atOf, begin, ensureLocal, follow, go, held, link, NEWS, say, serverOf, SYS, url, usable, type Row } from './core.ts';
import { moveIn } from './move.ts';
import { leads } from './routes.ts';

const quiet = async (what: string, f: () => Promise<unknown>) => { try { await f() } catch (e: any) { console.error(`websites, ${what}:`, e.message) } };
const all = <T = any>(sql: string, v?: unknown[]) => tx(SYS, q => q.all<T>(sql, v));
/** A few at a time: many websites must not wait for one slow server. */
async function each<T>(l: T[], n: number, f: (x: T) => Promise<unknown>) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, l.length) }, async () => { while (i < l.length) { const x = l[i++]!; await quiet('round', () => f(x)) } })) }

export async function followRound() { await each(await all(`select id from wh_jobs where status = 'Running' order by created_at limit 100`), 5, j => follow(j.id)) }

/** Looks at every server: does it answer, and how much room is left. The owner of the platform hears once when one is away. */
export async function servers() {
  await ensureLocal(); await each(await all(`select s.* from wh_servers s where ${usable}`), 4, async s => {
    try { const { status: _s, ...i } = await ask(s, 'GET', '/v1/info', undefined, 15_000); await all('update wh_servers set state = $2, error = null, seen_at = now(), told_at = null, zone = case when is_local then $3 else zone end where id = $1', [s.id, i, i.zone]) } catch (e: any) {
      const r = (await all(`update wh_servers set error = $2, told_at = case when seen_at < now() - interval '10 minutes' then coalesce(told_at, now()) else told_at end where id = $1 returning told_at, seen_at`, [s.id, String(e.message).slice(0, 300)]))[0]; if (r?.told_at && !s.told_at) for (const u of await all('select email from users where is_platform')) await mail(u.email, `The server ${s.name} does not answer`, `The server with WordPress websites "${s.name}" (${s.zone}) has not answered since ${new Date(r.seen_at).toISOString().slice(0, 16).replace('T', ' ')} UTC.\n\n${e.message}`);
    }
  });
}
/** Every five minutes. The first miss is only written down, the second one is news. */
export async function look() {
  await each(await all<Row>(`select * from wh_sites w where status = 'Online' and (checked_at is null or checked_at < now() - interval '5 minutes') and not exists (select 1 from wh_jobs j where j.site_id = w.id and j.status = 'Running') order by checked_at nulls first limit 200`), 5, async s => {
    let x: any = { ok: false, ms: 0, status: 0 }, mute = false; const seen = await outside.visit(url(s.host)); try { x = await say(s, 'GET', '/check', undefined, 40_000) } catch (e) { if (!(e instanceof HostError)) throw e; if (e.status === 404) x.lost = true; else mute = true }
    // The server did not say anything, but a visitor gets the website: then it is not down.
    if (mute && seen?.ok) x = { ok: true, ms: 0, status: 200, by: 'visit' };
    await tx(SYS, async q => {
      const w = await q.one<Row>('update wh_sites set checked_at = now(), fails = case when $2 then 0 else fails + 1 end where id = $1 returning *', [s.id, x.ok]); if (!w) return; await q.all('insert into wh_days (site_id, agency_id, account_id, day, checks, fails, ms) values ($1, $2, $3, current_date, 1, $4, $5) on conflict (site_id, day) do update set checks = wh_days.checks + 1, fails = wh_days.fails + excluded.fails, ms = wh_days.ms + excluded.ms', [s.id, s.agency_id, s.account_id, x.ok ? 0 : 1, x.ok ? Math.round(x.ms) : 0]); await noteSeen(q, s, seen, { inside: x.ok, kind: NEWS, go: go(s) });
      if (!x.ok && w.fails === 2) { await q.all('update wh_sites set down_at = now() where id = $1', [s.id]); if (!s.parent_id) await notify(q, atOf(s), { kind: NEWS, title: 'A website does not answer', text: `${s.name} (${s.host})${x.status ? ` · ${x.status}` : ''}`, go: go(s) }) } else if (x.ok && s.down_at) { await q.all('update wh_sites set down_at = null where id = $1', [s.id]); if (!s.parent_id) await notify(q, atOf(s), { kind: NEWS, title: 'A website answers again', text: `${s.name} (${s.host})`, go: go(s) }) }
    });
  });
}
/** A stopped client or agency, or a plan that is not paid: the websites rest until that changes. Nothing is deleted. */
export async function rest() {
  for (const a of await all(`select distinct w.agency_id, w.account_id from wh_sites w where w.status in ('Online', 'Paused')`)) await quiet('resting', async () => {
    const off = await tx(SYS, q => held(q, atOf(a))); for (const s of await all<Row>(`select * from wh_sites where account_id = $1 and status = any($2)`, [a.account_id, off ? ['Online'] : ['Paused']])) { await say(s, 'POST', '/set', { state: off ? 'suspended' : 'up' }); await all('update wh_sites set status = $2, fails = 0, down_at = null where id = $1', [s.id, off ? 'Paused' : 'Online']) }
  });
}
const free = `not exists (select 1 from wh_jobs j where j.site_id = w.id and j.status = 'Running')`;
/** One backup each night, between one and five in the morning where the client is, or as soon as possible when a night was missed. At most two at a time on each server. */
export async function nightly() {
  for (const s of await all<Row>(`select * from (select w.*, row_number() over (partition by w.server_id order by w.id) as n, (select count(*) from wh_jobs j join wh_sites x on x.id = j.site_id where x.server_id = w.server_id and j.status = 'Running') as busy from wh_sites w join accounts a on a.id = w.account_id where w.status in ('Online', 'Stopped') and w.backup_daily and ${free} and w.created_at < now() - interval '6 hours'
    and not exists (select 1 from wh_backups b where b.site_id = w.id and b.kind = 'Daily' and b.created_at > now() - case when b.status = 'Failed' then interval '3 hours' when extract(hour from now() at time zone a.timezone) between 1 and 4 then interval '20 hours' else interval '30 hours' end)
    and (extract(hour from now() at time zone a.timezone) between 1 and 4 or exists (select 1 from wh_backups b where b.site_id = w.id and b.kind = 'Daily') or w.created_at < now() - interval '30 hours')) x where n + busy <= 2`)) await quiet('backup', async () => { const b = randomUUID(); await begin(s, 'backup', 'Making a backup', { backup: b }, { input: { backup: b } }) });
}
/** Updates by themselves, at night, once a day, and only when something waits. */
export async function updates() {
  for (const s of await all<Row>(`select w.* from wh_sites w join accounts a on a.id = w.account_id where w.status = 'Online' and w.auto_update <> 'none' and ${free} and coalesce(w.updated_on < current_date, true) and extract(hour from now() at time zone a.timezone) between 2 and 5 order by w.id limit 2`)) await quiet('updates', async () => {
    await all('update wh_sites set updated_on = current_date where id = $1', [s.id]); const i = await say(s, 'GET', '/info?fresh=1', undefined, 150_000), more = [...i.plugins, ...i.themes].some((x: any) => x.update); await all('update wh_sites set info = $2, info_at = now() where id = $1', [s.id, i]); if (s.auto_update === 'plugins' ? !i.plugins.some((x: any) => x.update) : !more && !i.core) return;
    const b = randomUUID(); await begin(s, 'update', 'Updating the website', { what: s.auto_update === 'all' ? 'all' : 'plugins', names: [], safe: b }, { input: { backup: b } });
  });
}
/** New websites get their connection for posts and pages. It needs the address to work from outside, so it may take a few tries. */
export async function links() { for (const s of await all<Row>(`select * from wh_sites w where status = 'Online' and parent_id is null and connection_id is null and created_at > now() - interval '2 days' and (link_at is null or link_at < now() - interval '15 minutes') and ${free} limit 5`)) { await all('update wh_sites set link_at = now() where id = $1', [s.id]); await quiet('connection', () => link(s)) } }
/** What is gone here also goes on the server: first it stops, and when its time has come it is deleted with its backups. */
export async function leave() {
  for (const s of await all<Row>(`select * from wh_sites w where status = 'Deleted' and delete_at < now() and ${free}`)) await all('delete from connections where id = $1', [s.connection_id]).then(() => all('delete from sites where id = $1 and not exists (select 1 from wh_sites where site_id = $1 and id <> $2)', [s.site_id, s.id])).then(() => all('delete from wh_sites where id = $1', [s.id]));
  for (const g of await all(`select * from wh_gone where not stopped or due < now() order by due limit 20`)) await quiet('cleaning up', async () => {
    try { const sv = await serverOf(g.server_id), known = async (f: () => Promise<any>) => { try { return await f() } catch (e: any) { if (e.status === 404) return null; throw e } }; if (!g.stopped) { await known(() => ask(sv, 'POST', `/v1/sites/${g.ref}/set`, { state: 'suspended' })); await all('update wh_gone set stopped = true where ref = $1', [g.ref]) } if (Date.parse(g.due) > Date.now()) return;
      // The number of this work is always the same for a website, so it is not started twice; a failed try gets a new one the next day.
      const job = `${g.ref.slice(0, 8)}-${g.ref.slice(8, 12)}-${g.ref.slice(12, 16)}-0000-${String(g.tries).padStart(12, '0')}`; const t = await ask(sv, 'POST', `/v1/sites/${g.ref}/tasks/${job}/remove`, {}); if (t.state === 'Failed') { await all(`update wh_gone set tries = tries + 1, error = $2, due = now() + interval '1 day' where ref = $1`, [g.ref, String(t.error).slice(0, 300)]); return } if (t.state !== 'Done') return; await dropRefs(g.copies).catch(e => console.error('copies of a deleted website:', e.message)); await all('delete from wh_gone where ref = $1', [g.ref]);
    } catch (e: any) { await all('update wh_gone set error = $2 where ref = $1', [g.ref, String(e.message).slice(0, 300)]); throw e }
  });
}
/** What an agency takes for each website and month. The first day is free of it: a website that was made by mistake costs nothing. */
export async function fees() { for (const s of await all(`select w.id from wh_sites w join resell r on r.agency_id = w.agency_id and r.is_on where w.parent_id is null and w.status in ('Online', 'Stopped') and w.created_at < now() - interval '1 day' and wp_price(w.agency_id, w.account_id) > 0 and not exists (select 1 from usage u where u.agency_id = w.agency_id and u.source = 'WordPress' and u.sid = w.id || ':' || to_char(now() at time zone 'UTC', 'YYYY-MM')) order by w.created_at limit 1000`)) await quiet('price', () => all('select wp_book($1)', [s.id])) }
/** While the master key is being changed: every website gets the new key for its emails. The old one works until all have it. */
export async function newKeys() {
  if (!config.masterKeyOld) return; await each((await all(`select w.*, g.slug, g.custom_domain, g.domain_ok from wh_sites w join agencies g on g.id = w.agency_id where w.status in ('Online', 'Paused', 'Stopped') and ${free} order by w.id`)).filter(s => s.mail_mark !== mark(s.ref)), 2, async s => { await say(s, 'POST', '/set', { mail: { url: `${urlFor(agencyHost(s))}/wp-mail`, key: mailKey(s.ref) } }); await all('update wh_sites set mail_mark = $2 where id = $1', [s.id, mark(s.ref)]) });
}
export async function hourly() {
  await quiet('prices', fees);
  for (const b of await all(`select b.*, w.ref, w.server_id from wh_backups b join wh_sites w on w.id = b.site_id where b.status <> 'Running' and ((b.kind = 'Daily' and b.created_at < now() - w.keep_days * interval '1 day' and exists (select 1 from wh_backups n where n.site_id = w.id and n.status = 'Completed' and n.created_at > b.created_at)) or (b.kind = 'Before a change' and b.created_at < now() - interval '7 days')) limit 200`)) await quiet('old backup', () => dropCopy(b, b));
  await each(await all(`select h.id, h.host, h.error, w.name, w.agency_id, w.account_id, w.id as site_id, s.url, s.zone, s.is_local from wh_hosts h join wh_sites w on w.id = h.site_id join wh_servers s on s.id = w.server_id where h.ok and not h.is_free and w.status = 'Online' and coalesce(h.checked_at < now() - interval '1 day', true) limit 100`), 5, async h => { const l = await leads(h.host, h); if (!l.here.length) return; await tx(SYS, async q => { await q.all('update wh_hosts set checked_at = now(), error = $2 where id = $1', [h.id, l.ok ? null : 'This address does not lead to the server of the website']); if (!l.ok && !h.error) await notify(q, atOf(h), { kind: NEWS, title: 'The address of a website leads somewhere else', text: `${h.name}: ${h.host}`, go: 'wh-site/' + h.site_id }) }) });
  await all(`update wh_moves set status = 'Failed', error = 'The time for moving is over' where status in ('Waiting', 'Receiving') and until < now()`); await all(`delete from wh_jobs where created_at < now() - interval '90 days'`); await all('delete from wh_days where day < current_date - 400');
  for (const f of await readdir(tmp('.')).catch(() => [] as string[])) { const s = await stat(tmp(f)).catch(() => null); if (s?.isFile() && s.mtimeMs < Date.now() - 2 * 86400_000) await rm(tmp(f), { force: true }) }
}
export async function round() { await quiet('servers', servers); for (const [n, f] of [['work', followRound], ['moving in', moveIn], ['resting', rest], ['backups', nightly], ['updates', updates], ['leaving', leave], ['connections', links], ['new keys', newKeys]] as const) await quiet(n, f) }
export { sendCopies };
