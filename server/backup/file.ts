// The backup file: "NXB1", one line of JSON about the copy, then gzip data locked with AES-256-GCM and its 16 byte seal.
// scripts/open-backup.ts can open it with only the recovery key, without this server.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open as openFile, rename, rm, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

export type Header = { v: 1; level: string; name: string; at: string; type: 'rows' | 'pg_dump' | 'file'; tables?: Record<string, string[]>; iv: string };
const MAGIC = 'NXB1\n';

export async function writeFile(path: string, key: Buffer, head: Omit<Header, 'v' | 'iv'>, from: Readable) {
  const iv = randomBytes(12), top = Buffer.from(MAGIC + JSON.stringify({ v: 1, ...head, iv: iv.toString('base64') } satisfies Header) + '\n'), c = createCipheriv('aes-256-gcm', key, iv), h = createHash('sha256').update(top); c.setAAD(top);
  const seal = new Transform({ transform(b, _, cb) { h.update(b); cb(null, b) }, flush(cb) { const t = c.getAuthTag(); h.update(t); cb(null, t) } });
  const tmp = path + '.part', out = createWriteStream(tmp, { mode: 0o600 }); out.write(top);
  try { await pipeline(from, createGzip(), c, seal, out); await rename(tmp, path) } catch (e) { await rm(tmp, { force: true }); throw e }
  return { size: (await stat(path)).size, sha256: h.digest('hex') };
}
async function top(path: string) {
  const f = await openFile(path); try { const b = Buffer.alloc(65536), { bytesRead } = await f.read(b, 0, b.length, 0), end = b.indexOf(10, MAGIC.length); if (b.toString('latin1', 0, 5) !== MAGIC || end < 0 || end > bytesRead) throw new Error('This is not a Nexus backup file'); return { head: JSON.parse(b.toString('utf8', MAGIC.length, end)) as Header, raw: b.subarray(0, end + 1), size: (await f.stat()).size } } finally { await f.close() }
}
/** Unlocks the whole file into `to` and checks the seal. Nothing is used before this has succeeded. */
export async function unlock(path: string, key: Buffer, to: string): Promise<Header> {
  const { head, raw, size } = await top(path), tag = Buffer.alloc(16), f = await openFile(path); if (size < raw.length + 17) { await f.close(); throw new Error('This copy is not complete') } await f.read(tag, 0, 16, size - 16); await f.close();
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(head.iv, 'base64')); d.setAAD(raw); d.setAuthTag(tag);
  try { await pipeline(createReadStream(path, { start: raw.length, end: size - 17 }), d, createWriteStream(to, { mode: 0o600 })) } catch { await rm(to, { force: true }); throw new Error('This copy is damaged or the key is not right') }
  return head;
}
export const lines = (plainGz: string) => createInterface({ input: createReadStream(plainGz).pipe(createGunzip()), crlfDelay: Infinity });
export const gunzipTo = (plainGz: string, to: string) => pipeline(createReadStream(plainGz), createGunzip(), createWriteStream(to, { mode: 0o600 }));
