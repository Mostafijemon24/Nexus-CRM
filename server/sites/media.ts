// Media: pictures, videos, sound and documents of an account, in folders. Small files are in the database, big ones on the disk of the server.
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, stat, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { sha } from '../crypto.ts';
import { at, type Acc } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { audit, fail, id, isId, limit, maybe, text } from '../http.ts';
import { lottieOf } from '../more1/lottie.ts';
import { maker } from '../routes/designs.ts';
import { active, placeOf } from '../routes/public.ts';

export const DIR = join(config.dataDir, 'media'), SMALL = 8e6;
/** The most that one account may store, and the most for one file. */
export const QUOTA = (Number(process.env.MEDIA_QUOTA_MB) || 2048) * 1048576, MOST = (Number(process.env.MEDIA_FILE_MB) || 200) * 1048576;
/** What a file is. Its first bytes decide, not its name. */
export const kindOf = (b: Buffer): string | null => {
  const s = (a: number, z: number) => b.subarray(a, z).toString('latin1');
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'; if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg'; if (s(0, 4) === 'GIF8') return 'image/gif';
  if (s(0, 4) === 'RIFF') return s(8, 12) === 'WEBP' ? 'image/webp' : s(8, 12) === 'WAVE' ? 'audio/wav' : null; if (s(0, 5) === '%PDF-') return 'application/pdf'; if (s(0, 4) === 'wOF2') return 'font/woff2';
  if (s(4, 8) === 'ftyp') return /^M4A |^M4B /.test(s(8, 12)) ? 'audio/mp4' : /^(heic|heix|mif1|avif)/.test(s(8, 12)) ? null : 'video/mp4'; if (b.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex'))) return b.subarray(0, 64).includes('webm') ? 'video/webm' : null;
  if (s(0, 4) === 'OggS') return 'audio/ogg'; if (s(0, 3) === 'ID3' || (b[0] === 255 && [0xfb, 0xf3, 0xf2, 0xfa].includes(b[1]!))) return 'audio/mpeg'; return null;
};
export const GROUP: Record<string, string> = { Image: 'image/%', Video: 'video/%', Audio: 'audio/%', Document: 'application/%' };
/** Pictures and other files in one list. */
const ALL = `(select id, 'asset' as src, name, alt, type, size::bigint as size, wide, high, folder_id, created_at from assets union all select id, 'file', name, alt, type, size, null, null, folder_id, created_at from media_files)`;
export const used = async (q: Q) => (await q.one(`select coalesce((select sum(size) from assets), 0)::float8 + coalesce((select sum(size) from media_files), 0)::float8 as n`))!.n as number;
const URL_OF = (x: { id: string; src: string }) => (x.src === 'asset' ? '/a/' : '/media/') + x.id;
/** Everything of an account in which the address of a file can stand. */
const PLACES: [string, string, string, string][] = [['page_parts', 'draft::text', 'live::text', 'true'], ['designs', 'draft::text', 'live::text', 'deleted_at is null'], ['forms', 'draft::text', 'live::text', 'deleted_at is null'], ['web_sites', 'draft::text', 'live::text', 'deleted_at is null'], ['brands', 'data::text', `''`, 'true'], ['qr_codes', 'style::text', `''`, 'true'], ['creations', 'data::text', `''`, 'true'], ['web_templates', 'data::text', `''`, 'true'], ['accounts', 'profile::text', `''`, 'true'], ['ai_agents', 'draft::text', 'live::text', 'deleted_at is null']];
export const usage = async (q: Q, i: string) => (await q.all(PLACES.map(([t, a, b, w]) => `select '${t}' as kind, id, name from ${t} where ${w} and (${a} like $1 or coalesce(${b}, '') like $1)`).join(' union all ') + ' limit 60', [`%/${i}%`])) as { kind: string; id: string; name: string }[];
const row = async (q: Q, i: unknown) => await q.one(`select * from ${ALL} x where id = $1`, [id(i)]) || fail(404, 'Not found');

/** Keeps one file that was made or sent. The caller has checked the person. */
export async function putMedia(q: Q, c: Acc, o: { name: string; type: string; data: Buffer | null; size: number; disk?: string | null; folder?: string | null; wide?: number | null; high?: number | null }) {
  await q.all('select pg_advisory_xact_lock(hashtext($1))', ['media:' + c.account.id]); if (await used(q) + o.size > QUOTA) fail(409, 'The storage of this account is full. Delete files that you do not need.');
  if (o.type.startsWith('image/')) return { src: 'asset', ...(await q.one('insert into assets (agency_id, account_id, name, type, size, wide, high, sha, data, folder_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (account_id, sha) do update set name = assets.name returning id', [c.agency.id, c.account.id, o.name, o.type, o.size, o.wide || null, o.high || null, sha(o.data!), o.data, o.folder || null]))! as { id: string } };
  return { src: 'file', ...(await q.one('insert into media_files (agency_id, account_id, folder_id, name, type, size, data, disk) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id', [c.agency.id, c.account.id, o.folder || null, o.name, o.type, o.size, o.data, o.disk || null]))! as { id: string } };
}
/** Takes a file as it arrives, so that a big one never has to fit into memory. */
async function receive(r: FastifyRequest) {
  const s = r.body as AsyncIterable<Buffer>; if (!s || typeof (s as any)[Symbol.asyncIterator] !== 'function') return fail(400, 'This request is not complete');
  let parts: Buffer[] = [], n = 0, type: string | null = null, disk: string | null = null, w: ReturnType<typeof createWriteStream> | null = null; const write = (b: Buffer) => new Promise<void>((ok, no) => w!.write(b, e => e ? no(e) : ok()));
  try {
    for await (const b of s) {
      n += b.length; if (n > MOST) fail(413, 'This file is too large'); if (w) { await write(b); continue } parts.push(b);
      if (n > SMALL) { const head = Buffer.concat(parts); parts = []; type = kindOf(head); if (!type) fail(400, 'Use a picture, a PDF, an MP4 or WebM video, or MP3, M4A, WAV or OGG sound'); if (type!.startsWith('image/')) fail(413, 'A picture may have up to 8 MB'); disk = randomUUID(); await mkdir(DIR, { recursive: true }); w = createWriteStream(join(DIR, disk)); await write(head) }
    }
    if (w) { await new Promise<void>((ok, no) => w!.end((e: any) => e ? no(e) : ok())); return { type: type!, size: n, data: null, disk } }
    const data = Buffer.concat(parts); type = kindOf(data) || lottieOf(data); if (!type) return fail(400, 'Use a picture, a PDF, an MP4 or WebM video, or MP3, M4A, WAV or OGG sound'); return { type, size: n, data, disk: null };
  } catch (e) { if (w) { w.destroy(); await unlink(join(DIR, disk!)).catch(() => {}) } throw e }
}
/** Puts the address of the new file wherever the old one stood, also in what is online. */
async function swap(q: Q, from: string, to: string) {
  for (const [t, a, b] of PLACES) { const A = a.replace('::text', ''), B = b === `''` ? '' : b.replace('::text', ''); await q.all(`update ${t} set ${A} = replace(${a}, $1, $2)::jsonb${B ? `, ${B} = replace(${b}, $1, $2)::jsonb` : ''}${t === 'designs' || t === 'forms' ? ', rev = rev + 1' : ''} where ${a} like $3${B ? ` or ${b} like $3` : ''}`, [from, to, `%${from}%`]) }
}
/** Sends a file, or the part of it that a player asks for. */
async function send(r: FastifyRequest, p: FastifyReply, f: { name: string; type: string; size: number; data: Buffer | null; disk: string | null }) {
  p.type(f.type).header('accept-ranges', 'bytes').header('cache-control', 'public, max-age=86400').header('cross-origin-resource-policy', 'cross-origin').header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`)
    .header('content-security-policy', f.type === 'application/pdf' ? "default-src 'none'; object-src 'self'; style-src 'unsafe-inline'; frame-ancestors *" : "default-src 'none'; media-src 'self'; sandbox").removeHeader('x-frame-options');
  const path = f.disk && isId(f.disk) ? join(DIR, f.disk) : ''; if (!f.data && (!path || !await stat(path).catch(() => null))) return fail(404, 'This file is not on the server any more');
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(r.headers.range || '')), size = Number(f.size); let a = 0, z = size - 1; if (m && (m[1] || m[2])) { if (m[1]) { a = Number(m[1]); if (m[2]) z = Math.min(z, Number(m[2])) } else a = Math.max(0, size - Number(m[2])); if (a > z || a >= size) return p.status(416).header('content-range', `bytes */${size}`).send(); p.status(206).header('content-range', `bytes ${a}-${z}/${size}`) }
  p.header('content-length', z - a + 1); if (r.method === 'HEAD') return p.send(); return p.send(f.data ? f.data.subarray(a, z + 1) : createReadStream(path, { start: a, end: z }));
}
/** Files on the disk that nothing points to any more. They stay for 30 days, so that a backup can still bring them back. */
export async function tidyMedia() {
  for (const n of await readdir(DIR).catch(() => [] as string[])) { if (!isId(n)) continue; const s = await stat(join(DIR, n)).catch(() => null); if (!s || Date.now() - s.mtimeMs < 30 * 86400_000) continue; if (!await tx({ scope: 'system' }, q => q.one('select 1 from media_files where disk = $1', [n]))) await unlink(join(DIR, n)).catch(() => {}) }
}

export async function media(app: FastifyInstance) {
  const M = '/api/accounts/:acc/web/media', folderOf = async (q: Q, v: unknown) => v && isId(v) ? (await q.one('select id from media_folders where id = $1', [v]))?.id || fail(400, 'Choose a folder', 'folder') : null;
  await app.register(async one => {
    one.addContentTypeParser('application/octet-stream', { bodyLimit: MOST + 1024 }, (_r, s, done) => done(null, s));
    const take = async (r: FastifyRequest, old: string | null) => {
      const c = await maker(r); await limit('media:' + c.account.id, 300, 60); const q0 = r.query as any, name = text(q0.name, 'a name', 150, 1, 'name'), was = old ? await tx(c.scope, q => row(q, old)) : null; if (Number(r.headers['content-length']) > MOST) fail(413, 'This file is too large'); if (await tx(c.scope, used) + (Number(r.headers['content-length']) || 0) > QUOTA) fail(409, 'The storage of this account is full. Delete files that you do not need.');
      const f = await receive(r), n = (v: unknown) => { const x = Math.round(Number(v)); return x > 0 && x < 30000 ? x : null };
      try {
        return await tx(c.scope, async q => {
          if (was && (was.type.split('/')[0] !== f.type.split('/')[0] || (was.type === 'application/json') !== (f.type === 'application/json'))) fail(400, 'Choose a file of the same kind'); const x = await putMedia(q, c, { ...f, name, folder: was ? was.folder_id : await folderOf(q, q0.folder), wide: n(q0.wide), high: n(q0.high) });
          if (was && x.id !== was.id) { await swap(q, URL_OF(was as any), URL_OF(x)); await q.all(`update ${x.src === 'asset' ? 'assets' : 'media_files'} set alt = $2, folder_id = $3 where id = $1`, [x.id, was.alt, was.folder_id]); await q.all(`delete from ${was.src === 'asset' ? 'assets' : 'media_files'} where id = $1`, [was.id]); await audit(q, r, c.me, 'Replaced a file', was.name, at(c)) }
          return { ...x, url: URL_OF(x), type: f.type };
        });
      } catch (e) { if (f.disk) await unlink(join(DIR, f.disk)).catch(() => {}); throw e }
    };
    one.post(M, r => take(r, null)); one.post(M + '/:id/file', r => take(r, id((r.params as any).id)));
  });
  app.get(M, async r => {
    const c = await maker(r), b = r.query as any, off = Math.max(0, Math.floor(Number(b.offset)) || 0), v: unknown[] = [], w = ['true'], add = (s: string, x: unknown) => { v.push(x); w.push(s.replaceAll('?', '$' + v.length)) };
    if (GROUP[b.kind]) add('type like ?', GROUP[b.kind]); if (isId(b.folder)) add('folder_id = ?', b.folder); for (const s of String(b.q || '').toLowerCase().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 5)) add(`lower(name || ' ' || alt) like ?`, `%${s.replace(/[\\%_]/g, '\\$&')}%`);
    return await tx(c.scope, async q => ({ total: (await q.one(`select count(*)::int n from ${ALL} x where ${w.join(' and ')}`, v))!.n, rows: (await q.all(`select * from ${ALL} x where ${w.join(' and ')} order by created_at desc, id limit 50 offset ${off}`, v)).map(x => ({ ...x, url: URL_OF(x) })), ...(off ? {} : { used: await used(q), quota: QUOTA, most: MOST, disk: (await q.one('select coalesce(sum(size), 0)::float8 n, count(*)::int c from media_files where disk is not null'))!, folders: await q.all('select f.id, f.name, ((select count(*) from assets a where a.folder_id = f.id) + (select count(*) from media_files m where m.folder_id = f.id))::int as n from media_folders f order by lower(f.name)') }) }));
  });
  app.get(M + '/:id', async r => { const c = await maker(r); return await tx(c.scope, async q => { const x = await row(q, (r.params as any).id); return { ...x, url: URL_OF(x as any), used: await usage(q, x.id) } }) });
  app.put(M + '/:id', async r => { const c = await maker(r), b = r.body as any; await tx(c.scope, async q => { const x = await row(q, (r.params as any).id); await q.all(`update ${x.src === 'asset' ? 'assets' : 'media_files'} set name = $2, alt = $3, folder_id = $4 where id = $1`, [x.id, text(b?.name, 'a name', 150, 1, 'name'), maybe(b?.alt, 'alt', 300) || '', await folderOf(q, b?.folder)]) }); return {} });
  app.delete(M + '/:id', async r => {
    const c = await maker(r); const disk = await tx(c.scope, async q => { const x = await row(q, (r.params as any).id), u = await usage(q, x.id); if (u.length) fail(409, `This file is still used in ${u[0]!.name}`); const d = await q.one(`delete from ${x.src === 'asset' ? 'assets' : 'media_files'} where id = $1 returning ${x.src === 'asset' ? 'null::uuid as disk' : 'disk'}`, [x.id]); await audit(q, r, c.me, 'Deleted a file', x.name, at(c)); return d?.disk as string | null });
    if (disk) await utimes(join(DIR, disk), new Date(), new Date()).catch(() => {}); return {};
  });
  app.post(M + '-folders', async r => { const c = await maker(r), n = text((r.body as any)?.name, 'a name', 80, 1, 'name'); return await tx(c.scope, async q => { if ((await q.one('select count(*)::int n from media_folders'))!.n >= 200) fail(409, 'There is no room for more of these'); return await q.one('insert into media_folders (agency_id, account_id, name) values ($1, $2, $3) on conflict (account_id, name) do nothing returning id', [c.agency.id, c.account.id, n]) || fail(409, 'There is a folder with this name already', 'name') }) });
  app.put(M + '-folders/:id', async r => { const c = await maker(r), n = text((r.body as any)?.name, 'a name', 80, 1, 'name'); await tx(c.scope, q => q.one('update media_folders set name = $2 where id = $1 returning id', [id((r.params as any).id), n]).then(x => x || fail(404, 'Not found'), e => e.code === '23505' ? fail(409, 'There is a folder with this name already', 'name') : Promise.reject(e))); return {} });
  app.delete(M + '-folders/:id', async r => { const c = await maker(r); await tx(c.scope, async q => { const x = await q.one('delete from media_folders where id = $1 returning name', [id((r.params as any).id)]); if (!x) return fail(404, 'Not found'); await audit(q, r, c.me, 'Deleted a folder', x.name, at(c)) }); return {} });
  // Only the ids of files: the video tour and its picture are in web/media.
  app.route({ method: ['GET', 'HEAD'], url: '/media/:id(^[0-9a-fA-F-]{36}$)', handler: async (r, p) => {
    const s = await placeOf(r), f = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one('select account_id, name, type, size, data, disk from media_files where id = $1 and ($2::uuid is null or account_id = $2)', [id((r.params as any).id), s.kind === 'pages' ? s.account : null])); if (!f) return fail(404, 'Not found'); await active({ agency: s.agency.id, account: f.account_id }); return await send(r, p, f as any);
  } });
}
