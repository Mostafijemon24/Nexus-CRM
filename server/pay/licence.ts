// Copies of this program that were bought. The seller's system answers whether a key is good; a copy without LICENCE_SERVER needs no key at all.
import { createHash, randomBytes } from 'node:crypto';
import { baseHost, config } from '../config.ts';
import { sha } from '../crypto.ts';
import { tx } from '../db.ts';

export const VERSION = '1.3.1';
const B = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const newKey = () => 'NX-' + [...randomBytes(25)].map(b => B[b % 32]).join('').replace(/(.{5})(?=.)/g, '$1-');
const norm = (k: string) => k.toUpperCase().replace(/[^A-Z0-9]/g, '');
export const hashOf = (k: string) => sha('licence:' + norm(k));
/** The seller's side. server is a fingerprint, so the seller does not learn the address of the copy. */
export async function answer(b: any, ip: string) {
  const key = String(b?.key || '').slice(0, 80), server = String(b?.server || '').slice(0, 64); if (!/^[0-9a-f]{32}$/.test(server)) return { ok: false, why: 'This request is not complete' };
  return await tx({ scope: 'auth' }, async q => {
    const l = await q.one('select *, until < current_date as over from licences where key_hash = $1 for update', [hashOf(key)]); if (!l) return { ok: false, why: 'This licence key is not known' }; if (!l.is_on) return { ok: false, why: 'This licence was turned off' }; if (l.over) return { ok: false, why: 'This licence has ended' };
    await q.all(`delete from licence_seen where licence_id = $1 and last_at < now() - interval '30 days'`, [l.id]); const s = await q.all('select server from licence_seen where licence_id = $1', [l.id]); if (!s.some(x => x.server === server) && s.length >= l.servers) return { ok: false, why: 'This licence is already used on another server' };
    await q.all('insert into licence_seen (licence_id, server, version, ip) values ($1, $2, $3, $4) on conflict (licence_id, server) do update set last_at = now(), version = excluded.version, ip = excluded.ip', [l.id, server, String(b?.version || '').slice(0, 20), ip]); return { ok: true, name: l.name, until: l.until, updates: l.updates_until };
  });
}
export const needed = () => !!config.licence.server;
export type State = { ok: boolean; why: string | null; good_at: string | null; at: string | null };
/** The buyer's side, once a day. No answer is not a "no": the last good answer counts for seven days. */
export async function checkIn() {
  if (!needed()) return; const was = await state(true); let now: State;
  try { const r = await fetch(config.licence.server.replace(/\/$/, '') + '/hooks/licence', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: config.licence.key, server: await tx({ scope: 'system' }, q => q.one(`select value#>>'{}' as m from settings where key = 'server_mark'`)).then(x => x?.m) || createHash('sha256').update(baseHost + config.masterKey).digest('hex').slice(0, 32), version: VERSION }), signal: AbortSignal.timeout(20000) }), j: any = await r.json(); if (typeof j?.ok !== 'boolean') return; now = { ok: j.ok, why: j.ok ? null : String(j.why || '').slice(0, 200), good_at: j.ok ? new Date().toISOString() : was.good_at, at: new Date().toISOString() } } catch { return }
  await tx({ scope: 'platform' }, q => q.all(`insert into settings (key, value) values ('licence', $1) on conflict (key) do update set value = excluded.value`, [now])); kept = null;
}
let kept: { s: State; at: number } | null = null;
export async function state(fresh = false): Promise<State> { if (!fresh && kept && Date.now() - kept.at < 60_000) return kept.s; const s = (await tx({ scope: 'auth' }, q => q.one(`select value from settings where key = 'licence'`)))?.value || { ok: false, why: null, good_at: null, at: null }; kept = { s, at: Date.now() }; return s }
/** After seven days without a good answer everything can still be read, but not changed. */
export const locked = async () => { if (!needed()) return false; const s = await state(); return !s.good_at || Date.now() - Date.parse(s.good_at) > 7 * 86400_000 };
