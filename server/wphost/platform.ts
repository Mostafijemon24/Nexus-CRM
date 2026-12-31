// WordPress hosting for the owner of the platform: servers, limits and all websites.
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { baseHost, urlFor } from '../config.ts';
import { sha, token } from '../crypto.ts';
import { tx } from '../db.ts';
import { audit, fail, id, limit, platform, text } from '../http.ts';
import { keySeal, LOCAL } from './client.ts';
import { ensureLocal, plain, say, settings, SYS, type Row } from './core.ts';
import { servers } from './rounds.ts';

const HOSTER = new URL('../../hoster/', import.meta.url), HOST = /^(?=.{4,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const num = (v: unknown, name: string, min: number, max: number) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : fail(400, `Enter a whole number from ${min} to ${max}`, name) }, maybeNum = (v: unknown, name: string, min: number, max: number) => v === '' || v === null || v === undefined ? null : num(v, name, min, max);
/** The whole service in one script. It carries the key of this one server, so it is given out once and only for an hour. */
export function installer(zone: string, key: string) {
  const files: [string, string][] = [...readdirSync(HOSTER).filter(f => /^(.+\.ts|Dockerfile|fence\.sh|docker-compose\.yml)$/.test(f)).map(f => [f, readFileSync(new URL(f, HOSTER)).toString('base64')] as [string, string]), ...readdirSync(new URL('php/', HOSTER)).filter(f => f.endsWith('.php')).map(f => ['php/' + f, readFileSync(new URL('php/' + f, HOSTER)).toString('base64')] as [string, string])];
  return `#!/usr/bin/env bash
# Sets up a server for WordPress websites. Run it as root on a fresh Ubuntu or Debian server that has nothing else on ports 80 and 443.
set -euo pipefail
main() {
  [ "$(id -u)" = 0 ] || { echo "Run this as root, or with sudo."; exit 1; }
  command -v docker >/dev/null && docker compose version >/dev/null 2>&1 || { echo "Docker with the compose plugin is not installed. Follow https://docs.docker.com/engine/install/ and run a new command from the CRM."; exit 1; }
  umask 077; mkdir -p /opt/nexus-wordpress/php; cd /opt/nexus-wordpress
${files.map(([f, d]) => `  base64 -d > ${f} <<'EOF_FILE'\n${d.replace(/.{100}/g, '$&\n').replace(/\n$/, '')}\nEOF_FILE`).join('\n')}
  chmod 755 fence.sh . php; chmod 644 ./*.ts php/*.php
  printf 'HOSTER_KEY=%s\\nHOSTER_ZONE=%s\\n' '${key}' '${zone}' > .env
  docker compose up -d --build
  echo; echo "Ready. The CRM finds this server by itself within a minute."
}
main "$@"
`;
}
export async function owner(app: FastifyInstance) {
  const P = '/api/platform/wphost', B = (r: any) => (r.body || {}) as any;
  app.get(P, async r => { const c = await platform(r); await ensureLocal(); return await tx(c.scope, async q => ({ local: !!LOCAL.key, base: baseHost, set: await settings(q), gone: (await q.one('select count(*)::int as n from wh_gone'))!.n, servers: (await q.all(`select s.id, s.name, s.url, s.zone, s.is_local, s.is_on, s.max_sites, s.state, s.error, s.seen_at, s.key_enc <> '' as has_key, s.join_until, (select count(*)::int from wh_sites w where w.server_id = s.id) as n, (select coalesce(sum(size + db_size), 0)::float8 from wh_sites w where w.server_id = s.id) as used from wh_servers s order by s.is_local desc, s.created_at`)).map(s => ({ ...s, ready: s.is_local ? !!LOCAL.key : s.has_key })) })) });
  app.get(P + '/sites', async r => { const c = await platform(r), x = r.query as any, s = String(x.q || '').trim().slice(0, 80), page = Math.min(1000, Math.max(1, Math.floor(Number(x.page)) || 1)); return await tx(c.scope, async q => { const l = await q.all(`select w.id, w.name, w.host, w.status, w.php, w.memory, w.disk, w.size::float8 as size, w.db_size::float8 as db_size, w.is_full, w.down_at, w.parent_id, w.created_at, a.name as account, g.name as agency, s.name as server from wh_sites w join accounts a on a.id = w.account_id join agencies g on g.id = w.agency_id join wh_servers s on s.id = w.server_id where $1 = '' or w.name ilike $2 or w.host ilike $2 or a.name ilike $2 or g.name ilike $2 order by w.created_at desc limit 51 offset $3`, [s, `%${s.replace(/[\\%_]/g, '\\$&')}%`, (page - 1) * 50]); return { rows: l.slice(0, 50), more: l.length > 50, page } }) });
  app.put(P + '/sites/:id', async r => { const c = await platform(r), b = B(r), memory = num(b.memory, 'memory', 256, 8192), disk = num(b.disk, 'disk', 256, 1_000_000), s = await tx(c.scope, q => q.one<Row>('select * from wh_sites where id = $1', [id((r.params as any).id)])); if (!s) return fail(404, 'Not found'); try { await say(s, 'POST', '/set', { memory, disk }) } catch (e) { return plain(e) } await tx(c.scope, async q => { await q.all('update wh_sites set memory = $2, disk = $3 where id = $1', [s.id, memory, disk]); await audit(q, r, c.me, 'Changed the limits of a WordPress website', s.host) }); return {} });
  app.put(P + '/settings', async r => { const c = await platform(r), b = B(r), v = { per_account: maybeNum(b.per_account, 'per_account', 0, 1000), memory: num(b.memory, 'memory', 256, 8192), disk: num(b.disk, 'disk', 256, 1_000_000) }; await tx(c.scope, async q => { await q.all(`insert into settings (key, value) values ('wphost', $1) on conflict (key) do update set value = excluded.value`, [v]); await audit(q, r, c.me, 'Changed the settings of WordPress hosting') }); return {} });
  app.post(P + '/servers', async r => { const c = await platform(r), b = B(r), name = text(b.name, 'a name', 60, 1, 'name'), h = String(b.host || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''); if (!HOST.test(h) || h === baseHost || (h.endsWith('.' + baseHost) && h.split('.').length === baseHost!.split('.').length + 1 && await tx(SYS, q => q.one('select 1 from agencies where slug = $1', [h.split('.')[0]])))) fail(400, 'Enter an address of your own for this server, for example sites.yourcompany.com', 'host'); return await tx(c.scope, async q => { const s = await q.one(`insert into wh_servers (name, url, zone, max_sites) values ($1, $2, $3, $4) on conflict do nothing returning id`, [name, 'https://' + h, h, maybeNum(b.max_sites, 'max_sites', 1, 4000)]); if (!s) fail(409, 'There is a server with this address already', 'host'); await audit(q, r, c.me, 'Added a server for WordPress', h); return s }) });
  /** The command for the new server. It works once and for an hour. */
  app.post(P + '/servers/:id/command', async r => { const c = await platform(r), t = token(); return await tx(c.scope, async q => { const s = await q.one(`update wh_servers set join_hash = $2, join_until = now() + interval '1 hour' where id = $1 and not is_local returning zone`, [id((r.params as any).id), sha(t)]); if (!s) return fail(404, 'Not found'); await audit(q, r, c.me, 'Made the set-up command for a server', s.zone); return { command: `curl -fsSL ${urlFor(baseHost!)}/hoster/install/${t} | sudo bash` } }) });
  app.put(P + '/servers/:id', async r => { const c = await platform(r), b = B(r); await tx(c.scope, async q => { const s = await q.one('update wh_servers set name = $2, is_on = $3, max_sites = $4 where id = $1 returning zone', [id((r.params as any).id), text(b.name, 'a name', 60, 1, 'name'), !!b.is_on, maybeNum(b.max_sites, 'max_sites', 1, 4000)]); if (!s) fail(404, 'Not found'); await audit(q, r, c.me, 'Changed a server for WordPress', s!.zone) }); return {} });
  app.post(P + '/check', async r => { await platform(r); await limit('wphost-servers', 30, 10); await servers(); return {} });
  app.delete(P + '/servers/:id', async r => { const c = await platform(r); await tx(c.scope, async q => { const i = id((r.params as any).id); if (await q.one('select 1 from wh_sites where server_id = $1 union all select 1 from wh_gone where server_id = $1 limit 1', [i])) fail(409, 'There are still websites on this server'); const s = await q.one('delete from wh_servers where id = $1 and not is_local returning zone', [i]); if (!s) fail(404, 'Not found'); await audit(q, r, c.me, 'Removed a server for WordPress', s!.zone) }); return {} });
  app.get('/hoster/install/:code', async (r, p) => { await limit('hoster-install:' + r.ip, 20, 10); const key = randomBytes(32).toString('hex'), s = await tx(SYS, async q => { const s = await q.one('update wh_servers set join_hash = null, join_until = null where join_hash = $1 and join_until > now() returning id, zone', [sha(String((r.params as any).code))]); if (s) await q.all('update wh_servers set key_enc = $2, error = null where id = $1', [s.id, keySeal(s.id, key)]); return s }); if (!s) return p.status(404).type('text/plain').send('echo "This command was used already or is too old. Make a new one in the CRM."; exit 1\n'); return p.type('text/plain; charset=utf-8').header('cache-control', 'no-store').send(installer(s.zone, key)) });
}
