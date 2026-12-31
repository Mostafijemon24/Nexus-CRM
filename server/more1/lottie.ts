// Checks an animation in the Lottie format before it is kept: drawings only, nothing that is loaded from somewhere else, no formulas.
// The format: github.com/airbnb/lottie-web (MIT). The player is web/vendor/lottie-light.min.js, lottie-web 5.13.0, which has no part that runs formulas.
import { fail } from '../http.ts';

const n = (v: unknown, a: number, b: number) => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b;
/** 'application/json' for a good one, null for something that is no JSON at all. Anything in between is said in words. */
export function lottieOf(b: Buffer): string | null {
  let i = b[0] === 0xef && b[1] === 0xbb ? 3 : 0; while (i < 50 && [9, 10, 13, 32].includes(b[i]!)) i++; if (b[i] !== 0x7b) return null; if (b.length > 3e6) fail(413, 'An animation may have up to 3 MB');
  let d: any; try { d = JSON.parse(b.toString('utf8').replace(/^\ufeff/, '')) } catch { return fail(400, 'This file cannot be read. Export the animation as Lottie JSON.') }
  if (!Array.isArray(d.layers) || !d.layers.length || !n(d.w, 1, 10000) || !n(d.h, 1, 10000) || !n(d.fr, 1, 240) || !n(d.ip, -1e6, 1e6) || !n(d.op, -1e6, 1e6) || d.op <= d.ip) return fail(400, 'This is not a Lottie animation. Export it as Lottie JSON.');
  if (d.assets !== undefined && !Array.isArray(d.assets)) return fail(400, 'This is not a Lottie animation. Export it as Lottie JSON.'); let all = 0;
  for (const a of d.assets || []) if (a?.p !== undefined && !/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(String(a.p))) return fail(400, 'This animation needs pictures from other files. Export it with the pictures inside.');
  const walk = (v: any, deep: number): void => { if (++all > 400_000 || deep > 60) fail(400, 'This animation is too complicated'); if (Array.isArray(v)) { for (const x of v) if (x && typeof x === 'object') walk(x, deep + 1) } else for (const [k, x] of Object.entries(v)) { if (k === '__proto__') fail(400, 'This animation is not possible'); if (k === 'fPath' && x) fail(400, 'This animation loads a font from the internet. Turn its texts into shapes and export it again.'); if (x && typeof x === 'object') walk(x, deep + 1) } }; walk(d, 0); return 'application/json';
}
