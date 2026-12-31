// Pictures for the app stores: reads a PNG, makes it bigger or smaller, puts it on a colour, and writes a PNG again. Only with what Node brings.
import { crc32, deflateRawSync, deflateSync, inflateSync } from 'node:zlib';

export type Pic = { w: number; h: number; /** red, green, blue, see-through: four bytes for each point */ d: Uint8Array };
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const rgb = (hex: string): [number, number, number] => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/** Reads the usual kinds of PNG. null: a kind that is not read, or a broken file. */
export function readPng(b: Buffer, max = 2048): Pic | null {
  try {
    if (!b.subarray(0, 8).equals(SIG)) return null; let i = 8, w = 0, h = 0, bits = 0, type = 0, pal: Buffer | null = null, clear: Buffer | null = null; const parts: Buffer[] = [];
    while (i + 8 <= b.length) { const n = b.readUInt32BE(i), k = b.toString('latin1', i + 4, i + 8), d = b.subarray(i + 8, i + 8 + n); i += 12 + n; if (k === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); bits = d[8]!; type = d[9]!; if (d[12] || !w || !h || w > max || h > max) return null } else if (k === 'PLTE') pal = d; else if (k === 'tRNS') clear = d; else if (k === 'IDAT') parts.push(d); else if (k === 'IEND') break }
    const ch = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type]; if (!ch || !(bits === 8 || (bits === 16 && type !== 3) || (bits < 8 && (type === 0 || type === 3))) || (type === 3 && !pal)) return null;
    const line = Math.ceil(w * ch * bits / 8), step = Math.max(1, ch * bits / 8), raw = inflateSync(Buffer.concat(parts), { maxOutputLength: (line + 1) * h + 1024 }); if (raw.length < (line + 1) * h) return null; const o = new Uint8Array(w * h * 4); let up = new Uint8Array(line);
    for (let y = 0; y < h; y++) {
      const f = raw[y * (line + 1)]!, r = new Uint8Array(raw.subarray(y * (line + 1) + 1, (y + 1) * (line + 1)));
      for (let x = 0; x < line; x++) { const a = x >= step ? r[x - step]! : 0, u = up[x]!, c = x >= step ? up[x - step]! : 0; if (f === 1) r[x] = r[x]! + a; else if (f === 2) r[x] = r[x]! + u; else if (f === 3) r[x] = r[x]! + ((a + u) >> 1); else if (f === 4) { const p = a + u - c, pa = Math.abs(p - a), pb = Math.abs(p - u), pc = Math.abs(p - c); r[x] = r[x]! + (pa <= pb && pa <= pc ? a : pb <= pc ? u : c) } }
      up = r; const at = (n: number) => bits === 16 ? r[n * 2]! : bits === 8 ? r[n]! : (r[(n * bits) >> 3]! >> (8 - bits - (n * bits) % 8)) & ((1 << bits) - 1);
      for (let x = 0; x < w; x++) { const q = (y * w + x) * 4; if (type === 3) { const c = at(x); o[q] = pal![c * 3]!; o[q + 1] = pal![c * 3 + 1]!; o[q + 2] = pal![c * 3 + 2]!; o[q + 3] = clear?.[c] ?? 255 } else if (type === 0 || type === 4) { const v = at(x * ch), g = bits < 8 ? v * 255 / ((1 << bits) - 1) : v; o[q] = o[q + 1] = o[q + 2] = g; o[q + 3] = type === 4 ? at(x * 2 + 1) : 255 } else { o[q] = at(x * ch); o[q + 1] = at(x * ch + 1); o[q + 2] = at(x * ch + 2); o[q + 3] = type === 6 ? at(x * 4 + 3) : 255 } }
    } return { w, h, d: o };
  } catch { return null }
}
export function writePng(p: Pic, alpha = true): Buffer {
  const n = alpha ? 4 : 3, line = p.w * n, raw = Buffer.alloc((line + 1) * p.h); for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) { const s = (y * p.w + x) * 4, t = y * (line + 1) + 1 + x * n; for (let c = 0; c < n; c++) raw[t + c] = p.d[s + c]! }
  const part = (k: string, d: Buffer) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); o.write(k, 4, 'latin1'); d.copy(o, 8); o.writeUInt32BE(crc32(o.subarray(4, 8 + d.length)), 8 + d.length); return o }, head = Buffer.alloc(13); head.writeUInt32BE(p.w, 0); head.writeUInt32BE(p.h, 4); head[8] = 8; head[9] = alpha ? 6 : 2;
  return Buffer.concat([SIG, part('IHDR', head), part('IDAT', deflateSync(raw, { level: 9 })), part('IEND', Buffer.alloc(0))]);
}
/** Another size. Each new point is the average of the old points below it, so small icons stay clean. */
export function resize(p: Pic, w: number, h: number): Pic {
  if (p.w === w && p.h === h) return p; const d = new Uint8Array(w * h * 4), sx = p.w / w, sy = p.h / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0, a = 0, sum = 0; const cx = (x + .5) * sx, cy = (y + .5) * sy, rx = Math.max(sx / 2, .5), ry = Math.max(sy / 2, .5);
    for (let v = Math.max(0, Math.floor(cy - ry)); v < Math.min(p.h, cy + ry); v++) for (let u = Math.max(0, Math.floor(cx - rx)); u < Math.min(p.w, cx + rx); u++) { const k = (Math.min(u + 1, cx + rx) - Math.max(u, cx - rx)) * (Math.min(v + 1, cy + ry) - Math.max(v, cy - ry)); if (k <= 0) continue; const s = (v * p.w + u) * 4, al = p.d[s + 3]! * k; r += p.d[s]! * al; g += p.d[s + 1]! * al; b += p.d[s + 2]! * al; a += al; sum += k }
    const q = (y * w + x) * 4; if (a) { d[q] = Math.round(r / a); d[q + 1] = Math.round(g / a); d[q + 2] = Math.round(b / a) } d[q + 3] = sum ? Math.round(a / sum) : 0;
  } return { w, h, d };
}
/** The picture in the middle of a plain area. bg null: see-through. round: cut to a circle. */
export function place(p: Pic, w: number, h: number, size: number, bg: [number, number, number] | null, round = false): Pic {
  const d = new Uint8Array(w * h * 4); if (bg) for (let i = 0; i < d.length; i += 4) { d[i] = bg[0]; d[i + 1] = bg[1]; d[i + 2] = bg[2]; d[i + 3] = 255 } const k = resize(p, size, size), ox = Math.round((w - size) / 2), oy = Math.round((h - size) / 2);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const X = x + ox, Y = y + oy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const s = (y * size + x) * 4, t = (Y * w + X) * 4, a = k.d[s + 3]! / 255; if (bg) for (let c = 0; c < 3; c++) d[t + c] = Math.round(k.d[s + c]! * a + d[t + c]! * (1 - a)); else { d.set(k.d.subarray(s, s + 4), t) } }
  if (round) { const r = w / 2; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = r - Math.hypot(x + .5 - r, y + .5 - r); if (o < 1) d[(y * w + x) * 4 + 3] = Math.round(d[(y * w + x) * 4 + 3]! * Math.max(0, o)) } } return { w, h, d };
}

/** Cuts the corners round, as icons look on a phone. */
export function corners(p: Pic, part = .22): Pic {
  const d = p.d.slice(), r = Math.min(p.w, p.h) * part; for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) { const dx = Math.max(r - x - .5, x + .5 - (p.w - r), 0), dy = Math.max(r - y - .5, y + .5 - (p.h - r), 0), o = r - Math.hypot(dx, dy); if (dx && dy && o < 1) d[(y * p.w + x) * 4 + 3] = Math.round(d[(y * p.w + x) * 4 + 3]! * Math.max(0, o)) } return { ...p, d };
}
/** The colour behind an icon: the one of its corner, or null when the corner is see-through. */
export const edge = (p: Pic): [number, number, number] | null => { const i = (2 * p.w + 2) * 4; return p.d[i + 3]! > 250 ? [p.d[i]!, p.d[i + 1]!, p.d[i + 2]!] : null };

/** Many files in one zip. */
export function pack(files: { name: string; data: Buffer | string }[]): Buffer {
  const out: Buffer[] = [], list: Buffer[] = []; let at = 0; const now = new Date(), day = ((now.getUTCFullYear() - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate();
  for (const f of files) {
    const n = Buffer.from(f.name), d = Buffer.from(f.data as Buffer), small = deflateRawSync(d, { level: 9 }), z = small.length < d.length ? small : d, how = z === d ? 0 : 8, h = Buffer.alloc(30), e = Buffer.alloc(46), sum = crc32(d);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(how, 8); h.writeUInt16LE(day, 12); h.writeUInt32LE(sum, 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
    e.writeUInt32LE(0x02014b50, 0); e.writeUInt16LE(0x314, 4); e.writeUInt16LE(20, 6); e.writeUInt16LE(0x800, 8); e.writeUInt16LE(how, 10); e.writeUInt16LE(day, 14); e.writeUInt32LE(sum, 16); e.writeUInt32LE(z.length, 20); e.writeUInt32LE(d.length, 24); e.writeUInt16LE(n.length, 28); e.writeUInt32LE((/\.sh$/.test(f.name) ? 0o100755 : 0o100644) * 65536, 38); e.writeUInt32LE(at, 42);
    out.push(h, n, z); list.push(e, n); at += 30 + n.length + z.length;
  }
  const dir = Buffer.concat(list), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16); return Buffer.concat([...out, dir, end]);
}

