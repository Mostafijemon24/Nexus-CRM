// Backup screens on three levels: the platform owner, an agency, and one sub-account.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { filesState } from '../backup/vault.ts';
import { createReadStream, existsSync, writeFileSync, rmSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseHost, config, urlFor } from '../config.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { randomUUID } from 'node:crypto';
import { seal, sign, unsign, sha } from '../crypto.ts';
import { account, agency, audit, fail, hostOf, id, isId, limit, me, oneOf, platform, text, zone } from '../http.ts';
import { ensureSettings, fileOf, keyText, NEXT, openPlace, PARTS, queue, type Who } from '../backup/engine.ts';
import { googleToken, place, s3Url } from '../backup/places.ts';

type C = { who: Who; scope: Scope; me: { id: string; name: string }; at: { agency?: string; account?: string }; name: string; zone: string; owner: boolean };
const ME = 'level = $1 and agency_id is not distinct from $2 and account_id is not distinct from $3', v = (w: Who) => [w.level, w.agency, w.account];

export default async function (app: FastifyInstance) {
  for (const level of ['platform', 'agency', 'account'] as const) {
    const B = level === 'platform' ? '/api/platform/backup' : level === 'agency' ? '/api/agency/backup' : '/api/accounts/:acc/backup';
    const ctx = async (r: FastifyRequest): Promise<C> => {
      if (level === 'platform') { const c = await platform(r); return { ...c, who: { level, agency: null, account: null }, at: {}, name: 'Whole system', zone: 'UTC', owner: true } }
      if (level === 'agency') { const c = await agency(r); return { ...c, who: { level, agency: c.agency.id, account: null }, at: { agency: c.agency.id }, name: c.agency.name, zone: 'UTC', owner: c.role === 'owner' } }
      const c = await account(r, 'admin'); return { ...c, who: { level, agency: c.agency.id, account: c.account.id }, at: { agency: c.agency.id, account: c.account.id }, name: c.account.name, zone: c.account.timezone, owner: true };
    };
    // What the level below has: agencies for the platform owner, sub-accounts for an agency. Deleted ones stay listed while their copies exist.
    const below = level === 'account' ? null : level === 'platform' ? { l: 'agency', col: 'agency_id', t: 'agencies' } : { l: 'account', col: 'account_id', t: 'accounts' };
    const own = async (q: Q, c: C, i: unknown) => await q.one(`select * from backups where id = $4 and ((${ME})${level === 'agency' ? ` or (level = 'account' and agency_id = $2)` : ''})`, [...v(c.who), id(i)]) || fail(404, 'Not found');

    app.get(B, async r => {
      const c = await ctx(r); return await tx(c.scope, async q => {
        const s = await q.one(`select is_on, every_hours, to_char(at_time, 'HH24:MI') as at, timezone, keep_daily, keep_weekly, keep_monthly, alert, next_run from backup_settings where ${ME}`, v(c.who));
        return { settings: s || null, google: !!config.google.id, parts: level === 'account' ? Object.keys(PARTS) : [], files: level === 'account' ? await filesState(q) : null,
          places: await q.all(`select id, kind, label, error from backup_places where ${ME} order by created_at`, v(c.who)),
          list: await q.all(`select id, kind, status, size, counts, stored, error, tested_at, created_at from backups where ${ME} order by created_at desc limit 100`, v(c.who)),
          restores: await q.all(`select id, backup_id, mode, part, status, result, error, created_at from restores where created_at > now() - interval '1 day' and ${level === 'agency' ? `agency_id = $2 and $1::text is not null and $3::uuid is null` : ME} order by created_at desc limit 20`, v(c.who)),
          below: below ? await q.all(`select coalesce(t.id, b.${below.col}) as id, coalesce(t.name, b.name) as name, t.id is null as gone, b.id as last_id, b.status, b.size, b.error, b.created_at as last from ${below.t} t full join (select distinct on (${below.col}) * from backups where level = '${below.l}' order by ${below.col}, created_at desc) b on b.${below.col} = t.id order by lower(coalesce(t.name, b.name)) limit 1000`) : [] };
      });
    });
    app.post(B + '/now', async r => { const c = await ctx(r); await limit('backup:' + c.who.level + (c.who.account || c.who.agency || ''), 10, 60); await ensureSettings(); return await tx(c.scope, async q => { const i = await queue(q, c.who, 'By hand'); await audit(q, r, c.me, 'Started a backup', c.name, c.at); return { id: i } }) });
    if (below) app.post(B + '/below', async r => {
      const c = await ctx(r), one = (r.body as any)?.id; await limit('backup-all:' + (c.who.agency || 'platform'), one ? 60 : 4, 60); await ensureSettings();
      return await tx(c.scope, async q => { const l = await q.all(`select id from ${below.t} where ($1::uuid is null or id = $1)`, [one ? id(one) : null]); for (const x of l) await queue(q, level === 'platform' ? { level: 'agency', agency: x.id, account: null } : { level: 'account', agency: c.who.agency, account: x.id }, 'By hand'); await audit(q, r, c.me, 'Started a backup', String(l.length), c.at); return { n: l.length } });
    });
    app.put(B, async r => {
      const c = await ctx(r), b = r.body as any, num = (x: unknown, a: number, z: number) => { const n = Number(x); return Number.isInteger(n) && n >= a && n <= z ? n : fail(400, 'Choose how long to keep copies') }, at = /^([01]\d|2[0-3]):[0-5]\d$/.test(b?.at) ? b.at : fail(400, 'Enter a start time', 'at'), every = [1, 12, 24].includes(Number(b.every_hours)) ? Number(b.every_hours) : fail(400, 'Choose how often');
      await ensureSettings(); await tx(c.scope, async q => { await q.all(`update backup_settings set is_on = $4, every_hours = $5, at_time = $6::time, timezone = $7, keep_daily = $8, keep_weekly = $9, keep_monthly = $10, alert = $11, next_run = ${NEXT('$6::time', '$7', `'${every} hours'`)} where ${ME}`, [...v(c.who), !!b.is_on, every, at, zone(b.timezone || c.zone), num(b.keep_daily, 1, 90), num(b.keep_weekly, 0, 52), num(b.keep_monthly, 0, 60), b.alert !== false]); await audit(q, r, c.me, b.is_on ? 'Changed the backup schedule' : 'Turned automatic backup off', c.name, c.at) }); return {};
    });
    app.post(B + '/key', async r => { const c = await ctx(r); if (!c.owner) fail(403, 'Only an owner can do this'); await ensureSettings(); return await tx(c.scope, async q => { const s = await q.one(`select key_enc from backup_settings where ${ME}`, v(c.who)); await audit(q, r, c.me, 'Opened the recovery key', c.name, c.at); return { key: keyText(s!.key_enc, c.who) } }) });
    app.get(B + '/:id/file', async (r, reply) => {
      const c = await ctx(r), b = await tx(c.scope, async q => { const x = await own(q, c, (r.params as any).id); await audit(q, r, c.me, 'Downloaded a backup', x.name, c.at); return x }); if (b.status !== 'Completed' || !existsSync(fileOf(b.id))) return fail(404, 'This copy is no longer on the server. Take it from your connected cloud.');
      return reply.type('application/octet-stream').header('content-length', b.size).header('content-disposition', `attachment; filename="nexus-${b.level}-${b.created_at.toISOString().slice(0, 10)}-${b.id.slice(0, 8)}.nxb"`).send(createReadStream(fileOf(b.id)));
    });
    app.post(B + '/:id/restore', async r => {
      const c = await ctx(r), b = r.body as any, mode = oneOf(b?.mode, ['missing', 'replace', 'copy', 'test'] as const, 'how to restore'), part = b.part ? oneOf(b.part, Object.keys(PARTS), 'what to restore') : null; if (level === 'platform' && mode !== 'test') fail(400, 'The whole system is restored on the server. See the guide for the server.');
      return await tx(c.scope, async q => {
        const x = await own(q, c, (r.params as any).id); if (x.status !== 'Completed') fail(409, 'This copy is not complete'); if (mode === 'copy' && level === 'account') fail(403, 'Ask your agency to open a test copy');
        if (await q.one(`select 1 from restores where backup_id = $1 and status in ('Waiting', 'Running')`, [x.id])) fail(409, 'This is already running');
        const j = await q.one('insert into restores (backup_id, level, agency_id, account_id, mode, part, who) values ($1, $2, $3, $4, $5, $6, $7) returning id', [x.id, x.level, x.agency_id, x.account_id, mode, part, c.me.name]); if (mode !== 'test') await audit(q, r, c.me, 'Started a restore', x.name, c.at); return j;
      });
    });

    // Places
    const add = async (r: FastifyRequest, c: C, kind: any, label: string, conf: object) => {
      const pid = randomUUID(), dir = mkdtempSync(join(tmpdir(), 'nexus-place-')), f = join(dir, 'a'), g = join(dir, 'b'), said = 'Nexus test ' + pid; writeFileSync(f, said);
      try { const p = place(kind, conf, async x => { conf = x }), ref = await p.put(`nexus-backups/test-${pid.slice(0, 8)}.txt`, f, Buffer.byteLength(said)); await p.get(ref, g); if (readFileSync(g, 'utf8') !== said) throw new Error('What came back was not the same'); await p.del(ref) } catch (e) { return fail(400, `Could not connect. ${(e as any).cause ? 'The other side did not answer' : (e as Error).message}`) } finally { rmSync(dir, { recursive: true, force: true }) }
      await tx(c.scope, async q => { if ((await q.one(`select count(*)::int n from backup_places where ${ME}`, v(c.who)))!.n >= 5) fail(400, 'You can connect up to 5 places'); await q.all('insert into backup_places (id, level, agency_id, account_id, kind, label, config_enc) values ($1, $2, $3, $4, $5, $6, $7)', [pid, ...v(c.who), kind, label, seal(JSON.stringify(conf), 'place:' + pid)]); await audit(q, r, c.me, 'Connected a backup place', `${kind}: ${label}`, c.at) }); return { id: pid };
    };
    app.post(B + '/places', async r => {
      const c = await ctx(r), b = r.body as any, kind = oneOf(b?.kind, ['Amazon S3', 'Cloudflare R2', 'Backblaze B2'] as const, 'a place'); await limit('place:' + c.me.id, 20, 15);
      const conf = { bucket: text(b.bucket, 'bucket name', 63, 1, 'bucket'), key: text(b.key, 'access key', 200, 1, 'key'), secret: text(b.secret, 'secret key', 300, 1, 'secret'), region: String(b.region || '').trim().toLowerCase(), account: String(b.account || '').trim().toLowerCase() }; try { s3Url(kind, conf) } catch (e) { fail(400, (e as Error).message) } return await add(r, c, kind, conf.bucket, conf);
    });
    app.post(B + '/places/:id/test', async r => { const c = await ctx(r), p = await tx(c.scope, q => q.one(`select * from backup_places where ${ME} and id = $4`, [...v(c.who), id((r.params as any).id)])); if (!p) return fail(404, 'Not found'); await limit('place:' + c.me.id, 20, 15); const dir = mkdtempSync(join(tmpdir(), 'nexus-place-')), f = join(dir, 'a'); writeFileSync(f, 'test'); let error: string | null = null; try { const o = openPlace(p); await o.del(await o.put(`nexus-backups/test-${p.id.slice(0, 8)}.txt`, f, 4)) } catch (e) { error = (e as any).cause ? 'The other side did not answer' : (e as Error).message } finally { rmSync(dir, { recursive: true, force: true }) } await tx(c.scope, q => q.all('update backup_places set error = $2 where id = $1', [p.id, error])); return error ? fail(400, error) : {} });
    app.delete(B + '/places/:id', async r => { const c = await ctx(r); await tx(c.scope, async q => { const p = await q.one(`delete from backup_places where ${ME} and id = $4 returning kind, label`, [...v(c.who), id((r.params as any).id)]); if (p) await audit(q, r, c.me, 'Disconnected a backup place', `${p.kind}: ${p.label}`, c.at) }); return {} });

    // Google Drive sign-in: start here, Google returns to one fixed address on the main domain, and that sends the person back here,
    // where the same login must finish it.
    app.post(B + '/google', async r => {
      const c = await ctx(r), m = await me(r); if (!config.google.id) fail(400, 'Google Drive is not set up on this server yet'); const folder = text((r.body as any)?.folder || `Nexus backups - ${c.name}`, 'folder name', 100, 1, 'folder');
      const state = sign({ s: m.session, h: hostOf(r), w: c.who, folder }, 15 * 60_000);
      return { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: config.google.id, redirect_uri: urlFor(baseHost) + '/oauth/google', response_type: 'code', scope: 'https://www.googleapis.com/auth/drive.file', access_type: 'offline', prompt: 'consent', state }) };
    });
    app.post(B + '/google/finish', async r => {
      const c = await ctx(r), m = await me(r), b = r.body as any, st = unsign(b?.state); if (!st || st.s !== m.session || st.h !== hostOf(r) || JSON.stringify(st.w) !== JSON.stringify(c.who)) return fail(400, 'This sign-in has expired. Start again.');
      await limit('google:' + sha(String(b.state)).toString('hex'), 1, 20);
      let t; try { t = await googleToken({ grant_type: 'authorization_code', code: String(b.code || ''), redirect_uri: urlFor(baseHost) + '/oauth/google' }) } catch (e) { return fail(400, (e as Error).message) } if (!t.refresh_token) return fail(400, 'Google did not accept the sign-in. Connect it again.');
      return await add(r, c, 'Google Drive', st.folder, { refresh: t.refresh_token, folder: st.folder });
    });
  }
  app.get('/oauth/google', async (r, reply) => {
    const q = r.query as any, st = unsign(String(q.state || '')); if (!st || hostOf(r) !== baseHost) return fail(400, 'This sign-in has expired. Start again.');
    const w: Who = st.w, screen = w.level === 'platform' ? 'p-backups' : w.level === 'agency' ? 'a-backups' : 'set-backup'; if (w.account && !isId(w.account)) return fail(400, 'Not found');
    return reply.redirect(`${urlFor(st.h)}/#${screen}/google?${new URLSearchParams({ account: w.account || '', code: String(q.code || ''), state: String(q.state) })}`);
  });
}
