// The signature on every request between the CRM and this service. The key itself never travels.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const EMPTY = createHash('sha256').update('').digest('hex');
const mac = (key: string, method: string, path: string, time: string, nonce: string, hash: string) => createHmac('sha256', key).update(['nexus-hoster-1', method, path, time, nonce, hash].join('\n')).digest('hex');
/** hash: the SHA-256 of the body, so nobody on the way can change it. */
export function sign(key: string, method: string, path: string, hash = EMPTY, now = Date.now()) { const time = String(Math.floor(now / 1000)), nonce = randomBytes(12).toString('hex'); return { 'x-nexus-time': time, 'x-nexus-nonce': nonce, 'x-nexus-hash': hash, 'x-nexus-sign': mac(key, method, path, time, nonce, hash) } }
/** Checks a signature. Each one is good for two minutes and only once. */
export function checker(key: string, now = () => Date.now()) {
  const seen = new Map<string, number>();
  return (method: string, path: string, h: Record<string, any>): string | null => {
    const [t, n, x, s] = ['time', 'nonce', 'hash', 'sign'].map(k => String(h['x-nexus-' + k] || '')) as [string, string, string, string]; if (!/^\d{10}$/.test(t) || !/^[0-9a-f]{24}$/.test(n) || !/^[0-9a-f]{64}$/.test(x) || !/^[0-9a-f]{64}$/.test(s)) return null;
    if (!timingSafeEqual(Buffer.from(mac(key, method, path, t, n, x)), Buffer.from(s)) || Math.abs(now() / 1000 - Number(t)) > 120) return null; for (const [k, v] of seen) if (v < now() - 300_000) seen.delete(k); else break; if (seen.has(n)) return null; seen.set(n, now()); return x;
  };
}
