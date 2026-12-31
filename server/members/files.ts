// Files of courses: videos, sound, papers, and what learners hand in. They lie on the disk under a random name; who may see one is always asked first.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { readdir, rename, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.ts';
import { tx, type Q } from '../db.ts';
import type { At } from '../fill.ts';
import { fail } from '../http.ts';
import { scopeOf } from './core.ts';

const DIR = resolve(config.dataDir, 'courses'), MAX = 500e6, ROOM = 20e9; mkdirSync(DIR, { recursive: true, mode: 0o700 });
const pathOf = (place: string) => join(DIR, place);
/** What a file really is, by its first bytes. Everything else can only be downloaded, never shown. */
const kindOf = (b: Buffer, said: string) => {
  const a = b.toString('latin1'); if (a.slice(4, 8) === 'ftyp') return /^M4A/.test(a.slice(8, 12)) || said.startsWith('audio/') ? 'audio/mp4' : 'video/mp4'; if (b.readUInt32BE(0) === 0x1a45dfa3) return said.startsWith('audio/') ? 'audio/webm' : 'video/webm'; if (a.startsWith('ID3') || (b[0] === 0xff && (b[1]! & 0xe6) === 0xe2)) return 'audio/mpeg'; if (a.startsWith('OggS')) return 'audio/ogg';
  if (a.startsWith('RIFF') && a.slice(8, 12) === 'WAVE') return 'audio/wav'; if (a.startsWith('%PDF-')) return 'application/pdf'; if (b.readUInt32BE(0) === 0x89504e47) return 'image/png'; if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'; if (a.startsWith('RIFF') && a.slice(8, 12) === 'WEBP') return 'image/webp'; return 'application/octet-stream';
};
/** Takes the body of the request as a file. It is written while it comes in, so a big video needs no memory. */
export async function keep(r: FastifyRequest, at: At, o: { max?: number; contact?: string; folder?: 'Answer' | 'Team' | 'Member'; kinds?: RegExp } = {}) {
  const max = o.max || MAX, body = r.body as NodeJS.ReadableStream | undefined, name = String((r.query as any)?.name || 'file').replace(/[/\\\r\n"\0]/g, '_').trim().slice(0, 150) || 'file'; if (!body || typeof (body as any).pipe !== 'function') return fail(400, 'Choose a file', 'file'); if (Number(r.headers['content-length']) > max) return fail(413, 'This file is too large');
  const used = (await tx(scopeOf(at), q => q.one('select coalesce(sum(size), 0)::bigint as n from course_files')))!.n as number; if (used > ROOM) return fail(413, 'There is no room for more files. Delete some first.');
  const place = randomUUID(), tmp = pathOf(place) + '.part'; let size = 0, first = Buffer.alloc(0);
  const count = new Transform({ transform(x: Buffer, _e, ok) { size += x.length; if (first.length < 16) first = Buffer.concat([first, x]).subarray(0, 64); ok(size > max ? Object.assign(new Error('large'), { large: true }) : null, x) } });
  try { await pipeline(body, count, createWriteStream(tmp, { mode: 0o600 })) } catch (e: any) { await rm(tmp, { force: true }); if (e.large) return fail(413, 'This file is too large'); if (e.code === 'ENOSPC') return fail(507, 'The disk of the server is full'); return fail(400, 'The file did not arrive completely. Try again.') }
  const type = first.length < 16 ? 'application/octet-stream' : kindOf(first, String(r.headers['content-type'] || '')); if (!size || (o.kinds && !o.kinds.test(type))) { await rm(tmp, { force: true }); return fail(400, size ? 'This kind of file does not work here' : 'This file is empty', 'file') }
  await rename(tmp, pathOf(place)); return (await tx(scopeOf(at), q => q.one('insert into course_files (agency_id, account_id, name, type, size, place, contact_id, folder) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id, name, type, size', [at.agency, at.account, name, type, size, place, o.contact || null, o.folder || 'Course'])))! as { id: string; name: string; type: string; size: number };
}
/** Sends a file, or the part of it that a player asks for. */
export async function give(r: FastifyRequest, p: FastifyReply, f: { name: string; type: string; place: string } | null | undefined, down = false) {
  const s = f && await stat(pathOf(f.place)).catch(() => null); if (!f || !s) return fail(404, 'Not found'); const show = !down && f.type !== 'application/octet-stream', m = /^bytes=(\d*)-(\d*)$/.exec(String(r.headers.range || '')); let a = 0, b = s.size - 1;
  p.header('content-type', f.type).header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=3600').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; sandbox").header('content-disposition', `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  if (m && (m[1] || m[2])) { if (m[1]) { a = Number(m[1]); if (m[2]) b = Math.min(b, Number(m[2])) } else a = Math.max(0, s.size - Number(m[2])); if (a > b || a >= s.size) return p.status(416).header('content-range', `bytes */${s.size}`).send(); p.status(206).header('content-range', `bytes ${a}-${b}/${s.size}`) }
  return p.header('content-length', b - a + 1).send(createReadStream(pathOf(f.place), { start: a, end: b }));
}
export const file = (q: Q, id: string) => q.one<{ name: string; type: string; place: string; contact_id: string | null; folder: string }>('select name, type, place, contact_id, folder from course_files where id = $1', [id]);
/** Everything that is sent here is a file, whatever the browser calls it. Only for the addresses of this part. */
export const raw = (app: FastifyInstance) => { app.removeAllContentTypeParsers(); app.addContentTypeParser('*', (_r, body, ok) => ok(null, body)) };
/** Files that no row names any more. They stay for 60 days, because an older backup may bring the row back. */
export async function clear(days = 60) {
  const l = await readdir(DIR); if (!l.length) return 0; const used = new Set((await tx({ scope: 'system' }, q => q.all('select distinct place from course_files where place = any($1)', [l]))).map(x => x.place)); let n = 0;
  for (const f of l) if (!used.has(f)) { const s = await stat(join(DIR, f)).catch(() => null); if (s && Date.now() - s.mtimeMs > (f.endsWith('.part') ? 1 : days) * 86400_000) { await rm(join(DIR, f), { force: true }); n++ } } return n;
}
