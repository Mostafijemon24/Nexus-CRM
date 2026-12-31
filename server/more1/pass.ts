// Cards for Apple Wallet: the key and the request for a certificate, reading the certificate, and signing a card.
// The file and its fields: https://developer.apple.com/documentation/walletpasses (building a pass, creating the source for a pass, Pass, PassFieldContent).
// The signature is a detached PKCS #7 signature (RFC 5652), the request a PKCS #10 (RFC 2986). Only with what Node brings.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, X509Certificate } from 'node:crypto';
import { fail } from '../http.ts';
import { pack } from '../mobile/pic.ts';

const tl = (t: number, ...b: Buffer[]) => { const d = Buffer.concat(b), n: number[] = []; if (d.length < 128) n.push(d.length); else { for (let x = d.length; x; x >>= 8) n.unshift(x & 255); n.unshift(128 | n.length) } return Buffer.concat([Buffer.from([t, ...n]), d]) };
const seq = (...b: Buffer[]) => tl(0x30, ...b), set = (...b: Buffer[]) => tl(0x31, ...b.sort(Buffer.compare)), nul = Buffer.from([5, 0]), one = Buffer.from([2, 1, 1]);
const oid = (s: string) => { const p = s.split('.').map(Number), o = [p[0]! * 40 + p[1]!]; for (const x of p.slice(2)) { const l = [x & 127]; for (let y = x >> 7; y; y >>= 7) l.unshift(128 | (y & 127)); o.push(...l) } return tl(6, Buffer.from(o)) };
const O = { rsa: '1.2.840.113549.1.1.1', rsaSha: '1.2.840.113549.1.1.11', sha: '2.16.840.1.101.3.4.2.1', data: '1.2.840.113549.1.7.1', signed: '1.2.840.113549.1.7.2', type: '1.2.840.113549.1.9.3', digest: '1.2.840.113549.1.9.4', time: '1.2.840.113549.1.9.5', cn: '2.5.4.3', mail: '1.2.840.113549.1.9.1' };
/** One piece of DER: where it starts, where its inside starts and where it ends. */
const rd = (b: Buffer, at: number) => { let n = b[at + 1]!, i = at + 2; if (n > 127) { let k = n & 127; n = 0; while (k--) n = n * 256 + b[i++]! } return { tag: b[at]!, from: at, in: i, end: i + n, raw: b.subarray(at, i + n) } };
const pem = (kind: string, d: Buffer) => `-----BEGIN ${kind}-----\n${d.toString('base64').replace(/(.{64})(?=.)/g, '$1\n')}\n-----END ${kind}-----\n`;

export type Apple = { key: string; cert?: string; wwdr?: string };
export const newKey = () => generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'der' } }).privateKey;
/** The request that is uploaded at Apple. The key itself never leaves this program. */
export function csr(key: string, name: string, mail: string): string {
  const spki = createPublicKey(createPrivateKey(key)).export({ type: 'spki', format: 'der' }), who = (o: string, t: number, v: string) => tl(0x31, seq(oid(o), tl(t, Buffer.from(v)))), info = seq(Buffer.from([2, 1, 0]), seq(...(mail ? [who(O.mail, 0x16, mail.replace(/[^\x20-\x7e]/g, ''))] : []), who(O.cn, 0x0c, name.slice(0, 60))), spki, tl(0xa0));
  return pem('CERTIFICATE REQUEST', seq(info, seq(oid(O.rsaSha), nul), tl(3, Buffer.from([0]), sign('sha256', info, createPrivateKey(key)))));
}
const readCert = (v: unknown, field: string) => { const s = String(v || ''); if (!s || s.length > 40_000) return fail(400, 'Choose the certificate file (.cer)', field); const raw = Buffer.from(s.replace(/^data:[^,]*,/, ''), 'base64'); try { return new X509Certificate(raw) } catch { return fail(400, 'This file is not a certificate. Choose the .cer file from Apple.', field) } };
const part = (c: X509Certificate, k: string, w: 'subject' | 'issuer' = 'subject') => new RegExp(`^${k}=(.+)$`, 'm').exec(c[w])?.[1]?.trim() || '';
/** The certificate of the pass type: it has to belong to the key that was made here. */
export function readPassCert(v: unknown, key: string) {
  const c = readCert(v, 'cert'), type = part(c, 'UID'), team = part(c, 'OU'); if (!/^pass\.[A-Za-z0-9.-]{3,150}$/.test(type)) return fail(400, 'This is not a certificate for a pass type. Choose the one called Pass Type ID Certificate.', 'cert'); if (!c.checkPrivateKey(createPrivateKey(key))) return fail(400, 'This certificate was made with another request. Download the request on this page and upload that one at Apple.', 'cert');
  if (+new Date(c.validTo) < Date.now()) return fail(400, 'This certificate has ended. Make a new one at Apple.', 'cert'); return { cert: c.toString(), type, team, org: part(c, 'O'), until: new Date(c.validTo).toISOString() };
}
/** The certificate that stands above it. Phones only accept a card when both are inside. */
export function readAbove(v: unknown, cert: string) { const c = readCert(v, 'wwdr'), own = new X509Certificate(cert); let ok = false; try { ok = own.checkIssued(c) && own.verify(c.publicKey) } catch {} if (!ok) return fail(400, `This is not the one that signed your certificate. You need the certificate called ${[part(own, 'CN', 'issuer'), part(own, 'OU', 'issuer')].filter(Boolean).join(' ')}.`, 'wwdr'); return c.toString() }
/** A detached signature of these bytes with the certificate and the one above it inside. */
export function signed(d: Buffer, a: Required<Apple>, now = new Date()): Buffer {
  const own = new X509Certificate(a.cert).raw, up = new X509Certificate(a.wwdr).raw, tbs = rd(own, rd(own, 0).in); let x = rd(own, tbs.in); if (x.tag === 0xa0) x = rd(own, x.end); const serial = x, issuer = rd(own, rd(own, serial.end).end);
  const at = (o: string, v: Buffer) => seq(oid(o), tl(0x31, v)), attrs = set(at(O.type, oid(O.data)), at(O.time, tl(0x17, Buffer.from(now.toISOString().replace(/[-:T]|\.\d+/g, '').slice(2)))), at(O.digest, tl(4, createHash('sha256').update(d).digest()))), sha = seq(oid(O.sha), nul), as0 = Buffer.from(attrs); as0[0] = 0xa0;
  const info = seq(one, seq(issuer.raw, serial.raw), sha, as0, seq(oid(O.rsa), nul), tl(4, sign('sha256', attrs, createPrivateKey(a.key)))); return seq(oid(O.signed), tl(0xa0, seq(one, tl(0x31, sha), seq(oid(O.data)), tl(0xa0, own, up), tl(0x31, info))));
}
/** The finished file: pass.json, the pictures, the list with the SHA1 of each, and the signature of that list. */
export function passFile(json: object, pics: Record<string, Buffer>, a: Required<Apple>): Buffer {
  const files = [{ name: 'pass.json', data: Buffer.from(JSON.stringify(json)) }, ...Object.entries(pics).map(([name, data]) => ({ name, data }))], list = Buffer.from(JSON.stringify(Object.fromEntries(files.map(f => [f.name, createHash('sha1').update(f.data).digest('hex')])))); return pack([...files, { name: 'manifest.json', data: list }, { name: 'signature', data: signed(list, a) }]);
}
