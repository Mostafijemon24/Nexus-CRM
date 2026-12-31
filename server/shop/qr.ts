// Draws QR codes (byte mode, error correction M, versions 1 to 10), so tickets and table signs need no other program.
const EC: [number, number, number, number, number][] = [[10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0], [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44]]; // per version: check bytes per block, blocks, bytes, more blocks, bytes
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const EXP: number[] = [], LOG: number[] = []; for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x = x & 128 ? (x << 1) ^ 285 : x << 1 }
const mul = (a: number, b: number) => a && b ? EXP[(LOG[a]! + LOG[b]!) % 255]! : 0;
const gen = (n: number) => { let g = [1]; for (let i = 0; i < n; i++) { const r: number[] = Array(g.length + 1).fill(0); g.forEach((v, k) => { r[k] = r[k]! ^ v; r[k + 1] = r[k + 1]! ^ mul(v, EXP[i]!) }); g = r } return g };
const check = (d: number[], n: number) => { const g = gen(n), r = [...d, ...Array(n).fill(0)]; for (let i = 0; i < d.length; i++) { const f = r[i]!; if (f) g.forEach((v, k) => { r[i + k] ^= mul(v, f) }) } return r.slice(d.length) };
const MASK: ((r: number, c: number) => boolean)[] = [(r, c) => (r + c) % 2 === 0, r => r % 2 === 0, (_r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => (r * c) % 2 + (r * c) % 3 === 0, (r, c) => ((r * c) % 2 + (r * c) % 3) % 2 === 0, (r, c) => ((r + c) % 2 + (r * c) % 3) % 2 === 0];
const bch = (v: number, g: number, n: number) => { let d = v << n; const top = 31 - Math.clz32(g); while (d && 31 - Math.clz32(d) >= top) d ^= g << (31 - Math.clz32(d) - top); return (v << n) | d };
const cost = (m: boolean[][]) => {
  const n = m.length; let p = 0, dark = 0; const lines = [...m, ...m.map((_x, c) => m.map(r => r[c]!))];
  for (const l of lines) { let run = 1; for (let i = 1; i <= n; i++) { if (i < n && l[i] === l[i - 1]) run++; else { if (run >= 5) p += run - 2; run = 1 } } const s = l.map(x => x ? '1' : '0').join(''); for (let i = s.indexOf('1011101'); i >= 0; i = s.indexOf('1011101', i + 1)) if (s.slice(i - 4, i) === '0000' || s.slice(i + 7, i + 11) === '0000') p += 40 }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) { if (m[r]![c]) dark++; if (r && c && m[r]![c] === m[r - 1]![c] && m[r]![c] === m[r]![c - 1] && m[r]![c] === m[r - 1]![c - 1]) p += 3 } return p + Math.floor(Math.abs(dark * 100 / (n * n) - 50) / 5) * 10;
};
/** The squares of the code, true is dark. mask: only for checks, otherwise the best one is chosen. */
export function qr(text: string, mask?: number): boolean[][] {
  const data = [...Buffer.from(text, 'utf8')], v = EC.findIndex(([, a, b, c, d], i) => (a * b + c * d) * 8 >= 4 + (i < 9 ? 8 : 16) + data.length * 8) + 1; if (!v) throw new Error('This text is too long for a QR code');
  const [ec, a, b, c, d] = EC[v - 1]!, size = a * b + c * d, bits: number[] = [], put = (x: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((x >> i) & 1) }; put(4, 4); put(data.length, v < 10 ? 8 : 16); data.forEach(x => put(x, 8)); put(0, Math.min(4, size * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const bytes: number[] = []; for (let i = 0; i < bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).join(''), 2)); for (let i = 0; bytes.length < size; i++) bytes.push(i % 2 ? 17 : 236);
  const blocks: number[][] = []; let at = 0; for (let i = 0; i < a + c; i++) { const n = i < a ? b : d; blocks.push(bytes.slice(at, at + n)); at += n } const checks = blocks.map(x => check(x, ec)), out: number[] = [];
  for (let i = 0; i < Math.max(b, d); i++) for (const x of blocks) if (i < x.length) out.push(x[i]!); for (let i = 0; i < ec; i++) for (const x of checks) out.push(x[i]!);
  const n = 17 + 4 * v, m: (boolean | null)[][] = Array.from({ length: n }, () => Array(n).fill(null)), set = (r: number, k: number, x: boolean) => { if (r >= 0 && k >= 0 && r < n && k < n) m[r]![k] = x };
  for (const [r, k] of [[0, 0], [0, n - 7], [n - 7, 0]] as const) for (let i = -1; i < 8; i++) for (let j = -1; j < 8; j++) set(r + i, k + j, i >= 0 && i < 7 && j >= 0 && j < 7 && (i % 6 === 0 || j % 6 === 0 || (i > 1 && i < 5 && j > 1 && j < 5)));
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0) } const l = ALIGN[v - 1]!; for (const r of l) for (const k of l) if (!((r === 6 && k === 6) || (r === 6 && k === n - 7) || (r === n - 7 && k === 6))) for (let i = -2; i < 3; i++) for (let j = -2; j < 3; j++) set(r + i, k + j, Math.max(Math.abs(i), Math.abs(j)) !== 1);
  if (v > 6) { const x = bch(v, 0x1f25, 12); for (let i = 0; i < 18; i++) { const y = !!((x >> i) & 1); set(Math.floor(i / 3), n - 11 + i % 3, y); set(n - 11 + i % 3, Math.floor(i / 3), y) } }
  const form = (k: number) => { const x = bch(k, 0x537, 10) ^ 0x5412; for (let i = 0; i < 15; i++) { const y = !!((x >> i) & 1); set(i < 6 ? i : i < 8 ? i + 1 : n - 15 + i, 8, y); set(8, i < 8 ? n - 1 - i : i < 9 ? 7 : 14 - i, y) } set(n - 8, 8, true) }; form(0);
  const free = m.map(r => r.map(x => x === null)), all = out.flatMap(x => [7, 6, 5, 4, 3, 2, 1, 0].map(i => (x >> i) & 1)); let i = 0, up = true;
  for (let k = n - 1; k > 0; k -= 2) { if (k === 6) k--; for (let s = 0; s < n; s++) { const r = up ? n - 1 - s : s; for (const z of [k, k - 1]) if (free[r]![z]) m[r]![z] = !!all[i++] } up = !up }
  const make = (k: number) => { form(k); return m.map((r, y) => r.map((x, z) => free[y]![z] && MASK[k]!(y, z) ? !x : !!x)) }; if (mask !== undefined) return make(mask);
  let best: boolean[][] | null = null, low = Infinity; for (let k = 0; k < 8; k++) { const x = make(k), p = cost(x); if (p < low) { low = p; best = x } } return best!;
}
export function qrSvg(text: string, label = 'QR'): string {
  const m = qr(text), n = m.length + 8, e = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`); let d = ''; m.forEach((r, y) => { for (let x = 0; x < r.length; x++) if (r[x]) { let w = 1; while (r[x + w]) w++; d += `M${x + 4} ${y + 4}h${w}v1h-${w}z`; x += w } });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" role="img" aria-label="${e(label)}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
