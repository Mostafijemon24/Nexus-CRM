// Backups of hosted websites also go, encrypted, to the places that are connected under Backups, so that a lost server does not take them along.
import { createReadStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { rm, stat } from 'node:fs/promises';
import { ensureSettings, keyOf, openPlace, placesFor } from '../backup/engine.ts';
import { gunzipTo, unlock, writeFile } from '../backup/file.ts';
import { tx } from '../db.ts';
import { fail } from '../http.ts';
import { ask, HostError, save, tmp } from './client.ts';
import { serverOf, SYS, type Row } from './core.ts';

const keyFor = async (agency: string, account: string) => { const get = () => tx(SYS, q => q.one(`select key_enc from backup_settings where level = 'account' and account_id = $1`, [account])); let k = await get(); if (!k) { await ensureSettings(); k = await get() } if (!k) throw new Error('The key for backups is missing'); return keyOf(k.key_enc, { level: 'account', agency, account }) };
/** Brings a backup back from a place and unlocks it. The caller deletes the file. */
export async function fetchCopy(b: any): Promise<string> {
  const base = randomUUID(), a = tmp(base + '.nxb'), z = tmp(base + '.gz'), out = tmp(base + '.tar.gz'); let last = '';
  try { for (const c of b.stored as { place: string; ref: string }[]) { const p = await tx(SYS, q => q.one(`select * from backup_places where id = $1 and (account_id = $2 or (level = 'agency' and agency_id = $3))`, [c.place, b.account_id, b.agency_id])); if (!p) continue; try { await openPlace(p).get(c.ref, a); await unlock(a, await keyFor(b.agency_id, b.account_id), z); await gunzipTo(z, out); return out } catch (e: any) { last = e.message; await rm(out, { force: true }) } } } finally { await rm(a, { force: true }); await rm(z, { force: true }) } return fail(410, last ? 'This backup could not be loaded: ' + last.slice(0, 200) : 'This backup is not stored anywhere any more');
}
/** Sends new backups to the places. A few at a time, so that a small server is not kept busy with it. */
export async function sendCopies() {
  const l = await tx(SYS, q => q.all(`select b.*, w.ref, w.server_id, w.name as site, w.host from wh_backups b join wh_sites w on w.id = b.site_id where b.status = 'Completed' and b.on_server and b.stored = '[]' and b.tries < 5 and b.kind <> 'Before a change' and b.created_at > now() - interval '3 days' order by b.created_at limit 5`));
  for (const b of l) {
    const places = await tx(SYS, q => placesFor(q, { level: 'account', agency: b.agency_id, account: b.account_id })); if (!places.length) continue; const base = randomUUID(), raw = tmp(base + '.tar.gz'), box = tmp(base + '.nxb'), done: { place: string; ref: string }[] = []; let error: string | null = null;
    try { await save(await serverOf(b.server_id), `/v1/sites/${b.ref}/copies/${b.id}`, raw); await writeFile(box, await keyFor(b.agency_id, b.account_id), { level: 'account', name: b.site, at: new Date(b.created_at).toISOString(), type: 'file' }, createReadStream(raw)); const size = (await stat(box)).size; for (const p of places) try { done.push({ place: p.id, ref: await openPlace(p).put(`nexus-backups/wordpress/${b.host}-${new Date(b.created_at).toISOString().slice(0, 16).replace(':', '')}-${b.id.slice(0, 8)}.nxb`, box, size) }) } catch (e: any) { error = e.message } } catch (e: any) { error = e.message } finally { await rm(raw, { force: true }); await rm(box, { force: true }) }
    await tx(SYS, q => q.all('update wh_backups set stored = $2, tries = tries + 1, error = $3 where id = $1', [b.id, JSON.stringify(done), error?.slice(0, 300) || null]));
  }
}
export async function dropRefs(stored: { place: string; ref: string }[]) { for (const c of stored) { const p = await tx(SYS, q => q.one('select * from backup_places where id = $1', [c.place])); if (p) await openPlace(p).del(c.ref) } }
/** Deletes a backup everywhere. The row goes last, so that nothing is forgotten when a place does not answer. */
export async function dropCopy(s: Pick<Row, 'ref' | 'server_id'>, b: any) {
  if (b.on_server) await ask(await serverOf(s.server_id), 'DELETE', `/v1/sites/${s.ref}/copies/${b.id}`).catch((e: any) => { if (!(e instanceof HostError)) throw e; if (e.status !== 404) return fail(502, e.message) }); await dropRefs(b.stored || []); await tx(SYS, q => q.all('delete from wh_backups where id = $1', [b.id]));
}
