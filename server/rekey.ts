// Changes the master key. MASTER_KEY is the new one and MASTER_KEY_OLD the one from before: everything that was closed with the old one is closed again with the new one, all or nothing.
//   node server/rekey.ts          does it          node server/rekey.ts check     says whether anything still needs the old key
// The program must be stopped while this runs. scripts/new-master-key.sh does every step.
import { createHash } from 'node:crypto';
import pg from 'pg';
import { baseHost, config } from './config.ts';
import { healthKeys, reseal } from './crypto.ts';
import type { Q } from './db.ts';

const place = (r: any) => `backup:${r.level || 'account'}:${r.agency_id || ''}:${r.account_id || ''}`, id = (use: string) => (r: any) => `${use}:${r.id}`;
/** Every column with something that is closed with the master key, and the words it is bound to. A new one has to be added here; test/infra.test.ts looks for it. */
export const SEALED: Record<string, { key: string[]; also?: string[]; about: (r: any) => string }> = {
  'ai_settings.key_enc': { key: ['id'], about: id('ai') }, 'app_keys.secret_enc': { key: ['id'], about: id('app') }, 'backup_places.config_enc': { key: ['id'], about: id('place') },
  'backup_settings.key_enc': { key: ['id'], also: ['level', 'agency_id', 'account_id'], about: place }, 'backups.key_enc': { key: ['id'], also: ['level', 'agency_id', 'account_id'], about: place }, 'file_copies.key_enc': { key: ['id'], also: ['agency_id', 'account_id'], about: place },
  'bk_doors.secret_enc': { key: ['shop_id'], about: r => 'shop:' + r.shop_id }, 'channels.secret_enc': { key: ['id'], about: id('channel') }, 'connections.secret_enc': { key: ['id'], about: id('connection') }, 'lw_sso.secret_enc': { key: ['id'], about: id('sso') },
  'mz_rate_set.key_enc': { key: ['agency_id'], about: r => 'mz-rate:' + r.agency_id }, 'mz_wallets.secret_enc': { key: ['id'], about: id('mz-wallet') },
  'mb_keys.secret_enc': { key: ['agency_id', 'kind'], about: r => `push:${r.agency_id}:${r.kind}` }, 'pay_logins.secret_enc': { key: ['id'], about: id('pay') }, 'rp_hooks.secret_enc': { key: ['id'], about: id('rp_hook') }, 'sites.user_key_enc': { key: ['id'], about: id('site-user') }, 'user_secrets.totp_enc': { key: ['user_id'], about: r => r.user_id },
  'vr_platform.secret_enc': { key: ['one'], about: () => 'vr:platform' }, 'vr_platform.store_enc': { key: ['one'], about: () => 'vr:platform' }, 'wa_numbers.pin_enc': { key: ['id'], about: id('wa-pin') }, 'wh_servers.key_enc': { key: ['id'], about: id('wh-server') },
};
type Swap = (box: string, about: string) => string;
/** The same for secrets inside a value. */
const INSIDE: { table: string; where: string; key: string; col: string; walk: (r: any, f: Swap) => any }[] = [
  { table: 'app_keys', where: `extra <> '{}'`, key: 'id', col: 'extra', walk: (r, f) => Object.fromEntries(Object.entries(r.extra).map(([n, v]) => [n, typeof v === 'string' && /^[A-Za-z0-9+/]{38,}={0,2}$/.test(v) ? f(v, `app:${r.id}:${n}`) : v])) },
  { table: 'settings', where: `key = 'vapid'`, key: 'key', col: 'value', walk: (r, f) => ({ ...r.value, secret: f(r.value.secret, 'vapid') }) },
  { table: 'ca_people', where: `ref like '{%'`, key: 'id', col: 'ref', walk: (r, f) => { const x = JSON.parse(r.ref); return JSON.stringify(x.p ? { ...x, p: f(x.p, 'plivo:' + r.channel_id) } : x) } },
];
const SITES = `select ref, mail_mark from wh_sites where status in ('Online', 'Paused', 'Stopped')`;
export type Done = { changed: Record<string, number>; lost: string[] };

/** look: nothing is changed; the answer says what still waits for the new key. */
export async function rekey(look = false): Promise<Done> {
  if (!config.adminUrl) throw new Error('DATABASE_ADMIN_URL is not set');
  const c = new pg.Client({ connectionString: config.adminUrl }); await c.connect();
  const all = async (sql: string, v?: unknown[]) => (await c.query(sql, v)).rows as any[], q = { all, one: async (sql: string, v?: unknown[]) => (await all(sql, v))[0], raw: c } as unknown as Q;
  const changed: Record<string, number> = {}, lost: string[] = []; let fine = 0;
  const again = (box: string, about: string, name: string) => { try { const n = reseal(box, about); fine++; if (n) changed[name] = (changed[name] || 0) + 1; return n } catch { lost.push(name); return null } };
  try {
    await c.query('begin'); await c.query(`select set_config('app.hk', $1, true), set_config('app.hk_old', $2, true), set_config('app.quiet', 'on', true)`, [healthKeys[0], healthKeys.slice(1).join(',')]);
    if (!look && !(await q.one('select pg_try_advisory_xact_lock(7423) as ok'))!.ok) throw new Error('The program is still running. Stop app, worker and voice first.');
    for (const [name, s] of Object.entries(SEALED)) {
      const [table, col] = name.split('.') as [string, string];
      for (const r of await all(`select ${[...s.key, ...s.also || [], col].join(', ')} from ${table} where coalesce(${col}, '') <> ''`)) { const n = again(r[col], s.about(r), name); if (n && !look) await c.query(`update ${table} set ${col} = $1 where ${s.key.map((k, i) => `${k} = $${i + 2}`).join(' and ')}`, [n, ...s.key.map(k => r[k])]) }
    }
    for (const x of INSIDE) for (const r of await all(`select * from ${x.table} where ${x.where}`)) {
      let any = false; const v = x.walk(r, (box, about) => { const n = again(box, about, `${x.table}.${x.col}`); any ||= !!n; return n || box }); if (any && !look) await c.query(`update ${x.table} set ${x.col} = $1 where ${x.key} = $2`, [v, r[x.key]]);
    }
    // Protected health fields are closed inside the database, so they are also changed there.
    const closed = `from lw_private where jsonb_typeof(value) = 'object' and value ? '~'`, h = (await q.one(`select count(*) filter (where lw_try(value, $1) is null)::int as n, count(*) filter (where lw_try(value, $1) is not null)::int as ok ${closed}`, [healthKeys[0]]))!; fine += h.ok;
    if (h.n && await q.one(`select 1 ${closed} and lw_try(value, $1) is null and not exists (select 1 from unnest($2::text[]) k where lw_try(value, k) is not null) limit 1`, [healthKeys[0], healthKeys.slice(1)])) lost.push('lw_private.value');
    else if (h.n) { changed['lw_private.value'] = h.n; fine += h.n; if (!look) await c.query(`update lw_private set value = value where jsonb_typeof(value) = 'object' and value ? '~'`) }
    if (lost.length && (!fine || lost.includes('lw_private.value'))) throw new Error('The keys do not fit this database. Nothing was changed.');
    if (look) {
      const { mark } = await import('./wphost/client.ts'), n = (await all(SITES)).filter(s => s.mail_mark !== mark(s.ref)).length; if (n) changed['hosted websites'] = n;
    } else {
      const n = await (await import('./law/proof.ts')).resealLog(q); if (n) changed['lw_seals.mac'] = n;
      // A bought copy tells the seller which server it is. That mark must not change, or the licence looks as if it was used twice.
      const old = config.masterKeyOld.split(/[\s,]+/).filter(Boolean)[0]; if (old) await c.query(`insert into settings (key, value) values ('server_mark', to_jsonb($1::text)) on conflict (key) do nothing`, [createHash('sha256').update(baseHost + old).digest('hex').slice(0, 32)]);
    }
    await c.query(look ? 'rollback' : 'commit'); return { changed, lost };
  } catch (e) { await c.query('rollback').catch(() => {}); throw e } finally { await c.end() }
}

if (process.argv[1]?.endsWith('rekey.ts')) {
  const look = process.argv[2] === 'check'; if (!config.masterKeyOld) { console.error('MASTER_KEY_OLD is not set'); process.exit(2) }
  try {
    const r = await rekey(look), l = Object.entries(r.changed); for (const [k, n] of l) console.log(`${look ? 'still needs the old key' : 'changed'}: ${k} (${n})`);
    for (const k of new Set(r.lost)) console.log(`could not be opened before either: ${k} (${r.lost.filter(x => x === k).length})`);
    if (look && l.length) process.exitCode = 1; else console.log(look ? 'Nothing needs the old key any more.' : 'Done.');
  } catch (e) { console.error((e as Error).message); process.exitCode = 1 }
  await (await import('./db.ts')).pool.end().catch(() => {});
}
