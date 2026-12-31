// Makes the moving picture of a countdown for emails. Mail programs run no scripts, so every second is one picture of a GIF. Written without a package.
const SEG: Record<string, string> = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
/** Small letters for the words under the numbers: 5 x 7 points. */
const FONT: Record<string, number[]> = { D: [30, 17, 17, 17, 17, 17, 30], H: [17, 17, 17, 31, 17, 17, 17], M: [17, 27, 21, 21, 17, 17, 17], S: [15, 16, 16, 14, 1, 1, 30] };
type Pic = { x: number; y: number; w: number; h: number; px: Uint8Array };
const canvas = (w: number, h: number, fill: number) => { const px = new Uint8Array(w * h).fill(fill), box = (x: number, y: number, bw: number, bh: number, c: number, r = 0) => { for (let j = Math.max(0, y); j < Math.min(h, y + bh); j++) for (let i = Math.max(0, x); i < Math.min(w, x + bw); i++) { if (r) { const dx = Math.max(x + r - i - .5, i + .5 - (x + bw - r), 0), dy = Math.max(y + r - j - .5, j + .5 - (y + bh - r), 0); if (dx * dx + dy * dy > r * r) continue } px[j * w + i] = c } }; return { px, box } };
/** Colours are numbers of the palette: 0 behind, 1 box, 2 numbers, 3 words. */
function digit(box: ReturnType<typeof canvas>['box'], n: string, x: number, y: number, w: number, h: number, t: number) { const m = Math.round((h - t) / 2), at: Record<string, [number, number, number, number]> = { a: [x, y, w, t], b: [x + w - t, y, t, m + t], c: [x + w - t, y + m, t, h - m], d: [x, y + h - t, w, t], e: [x, y + m, t, h - m], f: [x, y, t, m + t], g: [x, y + m, w, t] }; for (const s of SEG[n]!) box(...at[s]!, 2) }
const letter = (box: ReturnType<typeof canvas>['box'], c: string, x: number, y: number, k: number) => FONT[c]!.forEach((r, j) => { for (let i = 0; i < 5; i++) if (r >> (4 - i) & 1) box(x + i * k, y + j * k, k, k, 3) });

/** The packed points of one picture, as the GIF89a standard describes it. */
export function lzw(px: Uint8Array, bits: number) {
  const clear = 1 << bits, end = clear + 1, out: number[] = []; let size = bits + 1, next = end + 1, acc = 0, n = 0, dict = new Map<number, number>(); const put = (c: number) => { acc |= c << n; n += size; while (n >= 8) { out.push(acc & 255); acc >>>= 8; n -= 8 } }; put(clear); let cur = px[0]!;
  for (let i = 1; i < px.length; i++) { const k = px[i]!, key = cur << 8 | k, hit = dict.get(key); if (hit !== undefined) { cur = hit; continue } put(cur); if (next < 4096) { dict.set(key, next); if (next === 1 << size && size < 12) size++; next++ } else { put(clear); dict = new Map(); size = bits + 1; next = end + 1 } cur = k }
  put(cur); put(end); if (n) out.push(acc & 255); const b = Buffer.from(out), parts: Buffer[] = [Buffer.from([bits])]; for (let i = 0; i < b.length; i += 255) { const p = b.subarray(i, i + 255); parts.push(Buffer.from([p.length]), p) } parts.push(Buffer.from([0])); return Buffer.concat(parts);
}
export function gif(w: number, h: number, colours: string[], frames: Pic[], delay = 100): Buffer {
  const u = (n: number) => [n & 255, n >> 8 & 255], pal = [0, 1, 2, 3].flatMap(i => [1, 3, 5].map(k => parseInt((colours[i] || '#000000').slice(k, k + 2), 16))), out: Buffer[] = [Buffer.from('GIF89a'), Buffer.from([...u(w), ...u(h), 0x91, 0, 0, ...pal])];
  frames.forEach((f, i) => out.push(Buffer.from([0x21, 0xf9, 4, 4, ...u(i === frames.length - 1 && frames.length > 1 ? 65535 : delay), 0, 0, 0x2c, ...u(f.x), ...u(f.y), ...u(f.w), ...u(f.h), 0]), lzw(f.px, 2))); return Buffer.concat([...out, Buffer.from([0x3b])]);
}
/** left: seconds until the end. The picture runs for one minute and then stands still until the email is opened again. */
export function countdownGif(left: number, o: { c?: string; box?: string; bg?: string; ink?: string } = {}, seconds = 60): Buffer {
  const W = 480, H = 124, BW = 108, gap = 16, hex = (v: unknown, d: string) => /^#[0-9a-f]{6}$/i.test(String(v)) ? String(v) : d, colours = [hex(o.bg, '#ffffff'), hex(o.box, '#eef1ff'), hex(o.c, '#161a2b'), hex(o.ink, '#585e74')];
  const say = (s: number) => { s = Math.max(0, Math.floor(s)); return [Math.min(99, Math.floor(s / 86400)), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, '0')) }, one = (i: number, v: string): Pic => { const { px, box } = canvas(BW, H, 0); box(0, 0, BW, H, 1, 12); digit(box, v[0]!, 18, 18, 32, 60, 7); digit(box, v[1]!, 58, 18, 32, 60, 7); letter(box, 'DHMS'[i]!, 47, 92, 3); return { x: i * (BW + gap), y: 0, w: BW, h: H, px } };
  let was = say(left); const full = canvas(W, H, 0); was.forEach((v, i) => { const p = one(i, v); for (let y = 0; y < H; y++) full.px.set(p.px.subarray(y * BW, (y + 1) * BW), y * W + p.x) }); const frames: Pic[] = [{ x: 0, y: 0, w: W, h: H, px: full.px }];
  for (let s = 1; s < seconds && left - s >= 0; s++) { const now = say(left - s), from = now.findIndex((v, i) => v !== was[i]); if (from < 0) continue; const x = from * (BW + gap), w = W - x, z = canvas(w, H, 0); for (let i = from; i < 4; i++) { const p = one(i, now[i]!); for (let y = 0; y < H; y++) z.px.set(p.px.subarray(y * BW, (y + 1) * BW), y * w + p.x - x) } frames.push({ x, y: 0, w, h: H, px: z.px }); was = now }
  return gif(W, H, colours, frames);
}
export const EMPTY = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
