import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { config } from './config.ts';

export const sha = (s: string | Buffer) => createHash('sha256').update(s).digest();
export const token = () => randomBytes(32).toString('base64url');
export const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
/** An RSA key from a file that somebody uploads. A made-up key of 65,000 bits would keep the whole server busy for minutes with one signature. */
export const rsaKey = (v: unknown): string => { const s = String(v || ''), k = s.length < 5000 ? createPrivateKey(s) : null, n = k?.asymmetricKeyType === 'rsa' ? k.asymmetricKeyDetails?.modulusLength || 0 : 0; if (n < 2048 || n > 4096) throw new Error('This key cannot be used'); return s };

const master = Buffer.from(config.masterKey, 'base64');
if (master.length !== 32) throw new Error('MASTER_KEY must be 32 random bytes in base64. Make one with: openssl rand -base64 32');
// While the master key is being changed the one from before still opens what it closed. New things are only made with the new one. See server/rekey.ts
const older = config.masterKeyOld.split(/[\s,]+/).filter(Boolean).map(k => { const b = Buffer.from(k, 'base64'); if (b.length !== 32) throw new Error('MASTER_KEY_OLD is not a key of this program'); return b });
const sub = (use: string, from = master) => Buffer.from(hkdfSync('sha256', from, 'nexus', use, 32));
const sealKeys = [master, ...older].map(k => sub('seal', k)), signKeys = [master, ...older].map(k => sub('sign', k)), sealKey = sealKeys[0]!, signKey = signKeys[0]!;
/** For protected health fields: PostgreSQL gets these with each connection and never stores them. */
export const healthKeys = [master, ...older].map(k => sub('health', k).toString('hex'));
/** Codes over a text, the present one first. Whoever checks one accepts all of them. */
export const macs = (text: string, use: 'master' | 'log' = 'master') => [config.masterKey, ...config.masterKeyOld.split(/[\s,]+/).filter(Boolean)].map((k, i) => createHmac('sha256', use === 'master' ? k : sub(use, [master, ...older][i])).update(text).digest());

/** Encrypts a secret for the database. `about` binds it to one row, so it cannot be moved to another. */
export const seal = (plain: string, about: string) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', sealKey, iv); c.setAAD(Buffer.from(about)); const d = Buffer.concat([c.update(plain, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), d]).toString('base64') };
const openWith = (key: Buffer, box: string, about: string) => { const b = Buffer.from(box, 'base64'), c = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12), { authTagLength: 16 }); c.setAAD(Buffer.from(about)); c.setAuthTag(b.subarray(12, 28)); return Buffer.concat([c.update(b.subarray(28)), c.final()]).toString('utf8') };
export const open = (box: string, about: string) => { for (const k of sealKeys.slice(0, -1)) try { return openWith(k, box, about) } catch {} return openWith(sealKeys.at(-1)!, box, about) };
/** Closes something again with the present key. null: it is closed with that one already. */
export const reseal = (box: string, about: string) => { try { openWith(sealKey, box, about); return null } catch { return seal(open(box, about), about) } };

export const sign = (data: object, ms: number) => { const b = Buffer.from(JSON.stringify({ ...data, exp: Date.now() + ms })).toString('base64url'); return b + '.' + createHmac('sha256', signKey).update(b).digest('base64url') };
export const unsign = (s: string): any => { const [b, m] = String(s).split('.'); if (!b || !m || !signKeys.some(k => same(Buffer.from(m), Buffer.from(createHmac('sha256', k).update(b).digest('base64url'))))) return null; const d = JSON.parse(Buffer.from(b, 'base64url').toString()); return d.exp > Date.now() ? d : null };

const N = config.test ? 2 ** 12 : 2 ** 17;
const kdf = (p: string, salt: Buffer, n: number) => new Promise<Buffer>((ok, no) => scrypt(p.normalize('NFKC'), salt, 32, { N: n, r: 8, p: 1, maxmem: 256 * n * 8 }, (e, k) => e ? no(e) : ok(k)));
export const hashPassword = async (p: string) => { const s = randomBytes(16); return `s1$${N}$${s.toString('base64')}$${(await kdf(p, s, N)).toString('base64')}` };
export const checkPassword = async (p: string, h: string) => { const [, n, s, k] = h.split('$'); return same(await kdf(p, Buffer.from(s!, 'base64'), Number(n)), Buffer.from(k!, 'base64')) };
export const dummyHash = await hashPassword(token()); // compared when the email is unknown, so timing gives nothing away

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const b32 = (b: Buffer) => { let bits = '', o = ''; for (const x of b) bits += x.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) o += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return o };
export const unb32 = (s: string) => { let bits = ''; for (const c of s.toUpperCase().replace(/[^A-Z2-7]/g, '')) bits += B32.indexOf(c).toString(2).padStart(5, '0'); return Buffer.from((bits.match(/.{8}/g) || []).map(x => parseInt(x, 2))) };
export const totp = (secret: string, step: number) => { const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(step)); const h = createHmac('sha1', unb32(secret)).update(m).digest(), o = h[19]! & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0') };
/** Returns the time step that matched, or 0. A step can be used once: the caller stores it. */
export const checkTotp = (secret: string, code: string, last: number) => { const now = Math.floor(Date.now() / 30000); for (const s of [now, now - 1, now + 1]) if (s > last && same(Buffer.from(totp(secret, s)), Buffer.from(code.replace(/\s/g, '')))) return s; return 0 };
