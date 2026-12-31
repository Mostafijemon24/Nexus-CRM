// Opens a ZIP file that somebody sent. It never trusts what the file says about itself: how much comes out is limited while it is unpacked.
import { inflateRawSync } from 'node:zlib';

// It runs in a thread of its own (server/apart.ts), so it takes nothing from the rest of the program.
const fail = (status: number, message: string): never => { throw Object.assign(new Error(message), { status }) };
export const isZip = (b: Buffer) => b.length > 22 && b.readUInt32LE(0) === 0x04034b50;
const bad = (): never => fail(400, 'This ZIP file is damaged');
/** Every file in it by its name. Names that lead out of the folder, hidden files and folders are left out. */
export function openZip(b: Buffer, o: { files?: number; each?: number; total?: number } = {}): Map<string, Buffer> {
  const most = o.files ?? 600, each = o.each ?? 25e6, total = o.total ?? 120e6, out = new Map<string, Buffer>(); let e = b.length - 22, sum = 0; while (e >= 0 && e > b.length - 66_000 && b.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0 || b.readUInt32LE(e) !== 0x06054b50) return bad();
  const n = b.readUInt16LE(e + 10); let p = b.readUInt32LE(e + 16); if (n > most) fail(413, 'There are too many files in this ZIP file');
  for (let i = 0; i < n; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) return bad(); const flags = b.readUInt16LE(p + 8), how = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20), nl = b.readUInt16LE(p + 28), at = b.readUInt32LE(p + 42), name = b.toString('utf8', p + 46, p + 46 + nl).replace(/\\/g, '/'); p += 46 + nl + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    if (name.endsWith('/') || name.startsWith('/') || /^[a-z]:/i.test(name) || name.includes('\0') || name.split('/').some(x => x === '..' || x[0] === '.' || x === '__MACOSX')) continue; if (flags & 1) fail(400, 'This ZIP file has a password. Make one without a password.');
    if (at + 30 > b.length || b.readUInt32LE(at) !== 0x04034b50) return bad(); const s = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), d = b.subarray(s, s + size); if (d.length !== size) return bad(); let x: Buffer;
    if (how === 0) x = d; else if (how === 8) try { x = inflateRawSync(d, { maxOutputLength: Math.min(each, total - sum) || 1 }) } catch (err: any) { return err?.code === 'ERR_BUFFER_TOO_LARGE' ? fail(413, 'This ZIP file is too large when it is unpacked') : bad() } else continue;
    if (x.length > each || (sum += x.length) > total) fail(413, 'This ZIP file is too large when it is unpacked'); out.set(name, x);
  } return out;
}
