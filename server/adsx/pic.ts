// Width and height of a PNG or JPEG, because the ad networks refuse pictures of another shape only after everything else was sent.
export function sizeOf(b: Buffer): { w: number; h: number } | null {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null;
  for (let i = 2; i + 9 < b.length;) { if (b[i] !== 0xff) { i++; continue } const m = b[i + 1]!; if (m === 0xff) { i++; continue } if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) }; if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue } i += 2 + b.readUInt16BE(i + 2) } return null;
}
/** Is it as wide as this many heights, give or take? */
export const like = (b: Buffer, ratio: number, slack = 0.03) => { const s = sizeOf(b); return !!s && Math.abs(s.w / s.h / ratio - 1) <= slack };
