// Sound as plain numbers. Everything inside runs with 48,000 samples a second, one channel, in pieces of 20 milliseconds.
export const RATE = 48_000, FRAME = 960, SILENT = new Int16Array(FRAME);
export const clip = (v: number) => v > 32767 ? 32767 : v < -32768 ? -32768 : v;

/** A soft low-pass, so that fewer samples a second do not hiss. */
const taps = (n: number) => { const len = n * 12 + 1, m = (len - 1) / 2, h = new Float32Array(len); let sum = 0; for (let i = 0; i < len; i++) { const x = i - m, s = x ? Math.sin(Math.PI * x * .92 / n) / (Math.PI * x) : .92 / n; h[i] = s * (.54 - .46 * Math.cos(2 * Math.PI * i / (len - 1))); sum += h[i]! } for (let i = 0; i < len; i++) h[i]! /= sum; return h };
/** From 48,000 down to 48,000 / n. Keeps the end of the last piece, so there is no click between two pieces. */
export function lower(n: number) {
  const h = taps(n), keep = h.length - 1; let old = new Float32Array(keep); return (x: Int16Array) => { const all = new Float32Array(keep + x.length); all.set(old); for (let i = 0; i < x.length; i++) all[keep + i] = x[i]!; const out = new Int16Array(x.length / n | 0); for (let i = 0; i < out.length; i++) { let s = 0; const a = i * n; for (let k = 0; k < h.length; k++) s += h[k]! * all[a + k]!; out[i] = clip(s) } old = all.slice(all.length - keep); return out };
}
/** From 48,000 / n up to 48,000. */
export function higher(n: number) {
  if (n === 1) return (x: Int16Array) => x; const h = taps(n), per = Math.ceil(h.length / n), old = new Float32Array(per); let rest = new Float32Array(per);
  void old; return (x: Int16Array) => { const all = new Float32Array(per + x.length); all.set(rest); for (let i = 0; i < x.length; i++) all[per + i] = x[i]!; const out = new Int16Array(x.length * n); for (let i = 0; i < out.length; i++) { const base = per + (i / n | 0), ph = i % n; let s = 0; for (let k = 0; ; k++) { const t = ph + k * n; if (t >= h.length || base - k < 0) break; s += h[t]! * all[base - k]! } out[i] = clip(s * n) } rest = all.slice(all.length - per); return out };
}
export const loud = (x: Int16Array) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i]! * x[i]!; return Math.sqrt(s / x.length) };
export const bytes = (x: Int16Array) => Buffer.from(x.buffer, x.byteOffset, x.byteLength);
export const numbers = (b: Uint8Array) => { const n = b.byteLength >> 1, o = new Int16Array(n), v = new DataView(b.buffer, b.byteOffset, n * 2); for (let i = 0; i < n; i++) o[i] = v.getInt16(i * 2, true); return o };

/* The sound of the phone network: G.711, 8,000 a second. */
const FROM = new Int16Array(256).map((_, i) => { const u = ~i & 255, t = (((u & 15) << 3) + 132 << ((u & 112) >> 4)) - 132; return u & 128 ? -t : t });
export const fromLine = (b: Uint8Array) => { const o = new Int16Array(b.length); for (let i = 0; i < b.length; i++) o[i] = FROM[b[i]!]!; return o };
export const toLine = (x: Int16Array) => { const o = Buffer.alloc(x.length); for (let i = 0; i < x.length; i++) { let s = x[i]!; const sign = s < 0 ? 128 : 0; if (sign) s = -s; s = Math.min(s, 32635) + 132; let e = 7; for (let m = 0x4000; e > 0 && !(s & m); e--, m >>= 1); o[i] = ~(sign | e << 4 | (s >> e + 3 & 15)) & 255 } return o };

/** Puts sound in and takes it out in pieces of one length. */
export class Line {
  parts: Int16Array[] = []; size = 0; at = 0;
  put(x: Int16Array) { if (x.length) { this.parts.push(x); this.size += x.length } }
  /** full: only a complete piece. Otherwise the end is filled with silence. */
  take(n = FRAME, full = false): Int16Array | null {
    if (!this.size || full && this.size < n) return null; const o = new Int16Array(n); let k = 0; while (k < n && this.parts.length) { const p = this.parts[0]!, m = Math.min(n - k, p.length - this.at); o.set(p.subarray(this.at, this.at + m), k); k += m; this.at += m; if (this.at >= p.length) { this.parts.shift(); this.at = 0 } } this.size -= k; return o;
  }
  clear() { this.parts = []; this.size = 0; this.at = 0 }
}
export function wav(x: Int16Array, rate: number) { const h = Buffer.alloc(44), n = x.byteLength; h.write('RIFF', 0); h.writeUInt32LE(36 + n, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(n, 40); return Buffer.concat([h, bytes(x)]) }
/** The sound inside a WAV file, or the same bytes when it is no such file. */
export function unwav(b: Buffer): { pcm: Int16Array; rate: number } | null { if (b.toString('latin1', 0, 4) !== 'RIFF') return null; let rate = 24_000; for (let p = 12; p + 8 <= b.length;) { const id = b.toString('latin1', p, p + 4), n = b.readUInt32LE(p + 4); if (id === 'fmt ') rate = b.readUInt32LE(p + 12); if (id === 'data') return { pcm: numbers(b.subarray(p + 8, Math.min(b.length, p + 8 + n))), rate }; p += 8 + n + (n & 1) } return null }

/* Music for people who wait. It is made here, so nobody owns it: slow, soft notes in four chords. */
let song: Int16Array | null = null;
const tune = () => { if (song) return song; const beat = RATE * .5, chords = [[261.63, 329.63, 392, 493.88], [220, 261.63, 329.63, 392], [174.61, 261.63, 349.23, 440], [196, 246.94, 293.66, 392]], n = beat * 32 | 0, f = new Float32Array(n); for (let i = 0; i < 32; i++) { const c = chords[i >> 3]!, hz = c[[0, 2, 1, 3, 2, 1, 3, 2][i & 7]!]!; for (let k = 0; k < beat * 3; k++) { const e = Math.min(1, k / 900) * Math.exp(-k / (RATE * .55)), t = k / RATE; f[(i * beat + k) % n]! += 2100 * e * (Math.sin(2 * Math.PI * hz * t) + .25 * Math.sin(4 * Math.PI * hz * t)) } } return song = Int16Array.from(f, clip) };
export const music = (at: number) => { const s = tune(), a = at * FRAME % s.length; if (a + FRAME <= s.length) return s.subarray(a, a + FRAME); const o = new Int16Array(FRAME); o.set(s.subarray(a)); o.set(s.subarray(0, FRAME - (s.length - a)), s.length - a); return o };

/** Notices when somebody talks. It learns how loud the room is, so that a fan is not taken for words. */
export class Ear {
  floor = 120; hits = 0; quiet = 0; talking = false; length = 0;
  /** begin: so many pieces of 20 ms in a row have to be loud. end: so many quiet ones. */
  hear(x: Int16Array | null, begin = 5, end = 32): 'begin' | 'end' | null {
    const v = x ? loud(x) : 0, on = v > Math.max(260, this.floor * 3.2); if (!on && v > 0) this.floor += (Math.min(v, 1500) - this.floor) * .03;
    if (!this.talking) { this.hits = on ? this.hits + 1 : Math.max(0, this.hits - 1); if (this.hits >= begin) { this.talking = true; this.quiet = 0; this.length = begin; return 'begin' } return null }
    this.length++; this.quiet = on ? 0 : this.quiet + 1; if (this.quiet >= end) { this.talking = false; this.hits = 0; return 'end' } return null;
  }
}

/* A recording: Opus in Ogg (RFC 3533 and RFC 7845). Each piece can be stored as it comes; together they are one file. */
const CRC = new Uint32Array(256).map((_, i) => { let r = i << 24; for (let k = 0; k < 8; k++) r = r & 0x80000000 ? r << 1 ^ 0x04c11db7 : r << 1; return r >>> 0 });
export class Ogg {
  serial = Math.random() * 2 ** 32 >>> 0; page = 0; grain = 0n; packets: Uint8Array[] = []; skip: number;
  constructor(skip: number) { this.skip = skip }
  sheet(packets: Uint8Array[], grain: bigint, flag: number) {
    const lace: number[] = []; for (const p of packets) { let n = p.length; while (n >= 255) { lace.push(255); n -= 255 } lace.push(n) } const h = Buffer.alloc(27 + lace.length); h.write('OggS', 0); h[5] = flag; h.writeBigUInt64LE(grain, 6); h.writeUInt32LE(this.serial, 14); h.writeUInt32LE(this.page++, 18); h[26] = lace.length; Buffer.from(lace).copy(h, 27);
    const b = Buffer.concat([h, ...packets]); let c = 0; for (const x of b) c = (c << 8 ^ CRC[(c >>> 24 ^ x) & 255]!) >>> 0; b.writeUInt32LE(c, 22); return b;
  }
  head(channels: number) { const h = Buffer.alloc(19); h.write('OpusHead', 0); h[8] = 1; h[9] = channels; h.writeUInt16LE(this.skip, 10); h.writeUInt32LE(RATE, 12); const t = Buffer.alloc(8 + 4 + 5 + 4); t.write('OpusTags', 0); t.writeUInt32LE(5, 8); t.write('Nexus', 12); return Buffer.concat([this.sheet([h], 0n, 2), this.sheet([t], 0n, 0)]) }
  add(p: Uint8Array) { this.packets.push(p); this.grain += BigInt(FRAME) }
  flush(end = false) { if (!this.packets.length && !end) return null; const b = this.sheet(this.packets, this.grain, end ? 4 : 0); this.packets = []; return b }
}
