// Web Push without any package: the keys of this server (VAPID, RFC 8292) and the encryption of the text (RFC 8291 and RFC 8188).
import { createCipheriv, createECDH, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as signWith, type KeyObject } from 'node:crypto';
import { tx } from '../db.ts';
import { open, seal } from '../crypto.ts';
import { baseHost, urlFor } from '../config.ts';
import { out } from '../out.ts';

export type Vapid = { pub: string; key: KeyObject };
export type Sent = { ok: boolean; /** the device is gone for good */ gone?: boolean; /** worth trying again later */ again?: boolean; why?: string };
const b64 = (b: Buffer) => b.toString('base64url'), un = (s: string) => Buffer.from(s, 'base64url');

/** Only the push services of the browser makers. A browser gives us this address, so anything else would let people send this server to any place. */
export function pushHost(url: string): URL | null {
  let u: URL; try { u = new URL(url) } catch { return null }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.hash || url.length > 2000) return null; const h = u.hostname;
  return h === 'fcm.googleapis.com' || h === 'updates.push.services.mozilla.com' || h === 'web.push.apple.com' || h.endsWith('.push.apple.com') || h.endsWith('.notify.windows.com') ? u : null;
}
/** An uncompressed point of the curve P-256. */
export const isPoint = (s: unknown): s is string => { if (typeof s !== 'string' || !/^[\w-]{86,88}$/.test(s)) return false; const b = un(s); if (b.length !== 65 || b[0] !== 4) return false; try { createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64(b.subarray(1, 33)), y: b64(b.subarray(33)) }, format: 'jwk' }); return true } catch { return false } };

const hmac = (k: Buffer, ...d: Buffer[]) => { const h = createHmac('sha256', k); for (const x of d) h.update(x); return h.digest() }, ONE = Buffer.from([1]);
/** One record, as browsers expect it. o is only for the test with the numbers of the RFC. */
export function encrypt(text: string | Buffer, p256dh: string, auth: string, o: { salt?: Buffer; key?: Buffer } = {}): Buffer {
  const them = un(p256dh), salt = o.salt || randomBytes(16), e = createECDH('prime256v1'); if (o.key) e.setPrivateKey(o.key); else e.generateKeys(); const us = e.getPublicKey(), shared = e.computeSecret(them);
  const ikm = hmac(hmac(un(auth), shared), Buffer.from('WebPush: info\0'), them, us, ONE), prk = hmac(salt, ikm), cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0'), ONE).subarray(0, 16), nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0'), ONE).subarray(0, 12);
  const c = createCipheriv('aes-128-gcm', cek, nonce), body = Buffer.concat([c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]), head = Buffer.alloc(21); salt.copy(head); head.writeUInt32BE(4096, 16); head[20] = us.length; return Buffer.concat([head, us, body]);
}

/** A signed note that says who sends. Also used for Apple and Google, which take the same kind of note. */
export const jwt = (head: object, body: object, key: KeyObject) => { const s = `${b64(Buffer.from(JSON.stringify(head)))}.${b64(Buffer.from(JSON.stringify(body)))}`; return `${s}.${b64(signWith('sha256', Buffer.from(s), key.asymmetricKeyType === 'ec' ? { key, dsaEncoding: 'ieee-p1363' } : key))}` };
const pubOf = (k: KeyObject) => { const j = createPublicKey(k).export({ format: 'jwk' }); return b64(Buffer.concat([Buffer.from([4]), un(j.x!), un(j.y!)])) };
export const vapidHeader = (url: string, v: Vapid, now = Date.now()) => `vapid t=${jwt({ typ: 'JWT', alg: 'ES256' }, { aud: new URL(url).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: urlFor(baseHost) }, v.key)}, k=${v.pub}`;

let have: Vapid | null = null;
/** The keys of this server. Made once, the secret half is sealed. When the master key changed they are made again, and the browsers sign up again by themselves. */
export async function vapid(): Promise<Vapid> {
  if (have) return have;
  return have = await tx({ scope: 'platform' }, async q => {
    await q.all(`select pg_advisory_xact_lock(7426)`); const old = (await q.one(`select value from settings where key = 'vapid'`))?.value;
    if (old) try { const key = createPrivateKey({ key: Buffer.from(open(old.secret, 'vapid'), 'base64'), format: 'der', type: 'pkcs8' }); return { pub: pubOf(key), key } } catch { console.error('push: the keys could not be opened, new ones are made') }
    const { privateKey: key } = generateKeyPairSync('ec', { namedCurve: 'P-256' }), pub = pubOf(key);
    await q.all(`insert into settings (key, value) values ('vapid', $1) on conflict (key) do update set value = excluded.value`, [{ pub, secret: seal(key.export({ format: 'der', type: 'pkcs8' }).toString('base64'), 'vapid') }]); return { pub, key };
  });
}

export async function sendWeb(d: { address: string; p256dh: string; auth: string }, payload: object, o: { ttl: number; urgent: boolean; tag?: string | null }): Promise<Sent> {
  if (!pushHost(d.address)) return { ok: false, gone: true, why: 'This push service is not known' }; const body = encrypt(JSON.stringify(payload), d.p256dh, d.auth);
  let r; try { r = await out(d.address, { method: 'POST', body, ms: 15_000, headers: { authorization: vapidHeader(d.address, await vapid()), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(o.ttl), urgency: o.urgent ? 'high' : 'normal' } }) } catch { return { ok: false, again: true, why: 'The push service did not answer' } }
  if (r.ok) return { ok: true }; if (r.status === 404 || r.status === 410) return { ok: false, gone: true, why: 'This device has stopped taking notifications' };
  return { ok: false, again: r.status === 429 || r.status >= 500, why: `The push service refused this (${r.status})` };
}
