// The way from the CRM to a server with WordPress websites. Every request is signed; the CRM itself never touches Docker.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { request as http, type IncomingMessage } from 'node:http';
import { request as https } from 'node:https';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.ts';
import { macs, open, same, seal, sha } from '../crypto.ts';
import { EMPTY, sign } from '../../hoster/sign.ts';
import { outside } from '../mailbox.ts';

export type Server = { id: string; name: string; url: string; zone: string; key_enc: string; is_local: boolean };
/** status 0: the server did not answer at all. */
export class HostError extends Error { status: number; constructor(m: string, status = 0) { super(m); this.status = status } }
export const LOCAL = { key: process.env.HOSTER_KEY || '', url: process.env.HOSTER_URL || 'http://hoster:4100' };
export const keySeal = (id: string, key: string) => seal(key, 'wh-server:' + id);
const keyOf = (s: Server) => s.is_local ? LOCAL.key : open(s.key_enc, 'wh-server:' + s.id);
const DIR = resolve(config.dataDir, 'wphost'); mkdirSync(DIR, { recursive: true, mode: 0o700 });
export const tmp = (name: string) => { if (!/^[\w.-]{1,80}$/.test(name) || name === '..') throw new Error('This name is not right'); return join(DIR, name) };
/** The key with which a website hands its emails to the CRM. It is made from the number of the website, so it does not have to be stored. */
const mailKeys = (ref: string) => macs('wh-mail:' + ref).map(m => `${ref}-${m.toString('hex').slice(0, 40)}`);
export const mailKey = (ref: string) => mailKeys(ref)[0]!, isMailKey = (ref: string, key: string) => mailKeys(ref).some(k => same(sha(k), sha(key))), /** Says which key a website has, without the key. */ mark = (ref: string) => sha('mark:' + mailKey(ref)).toString('hex').slice(0, 16);

async function open_(s: Server, method: string, path: string, o: { json?: unknown; file?: { path: string; hash: string }; ms?: number }): Promise<IncomingMessage> {
  const u = new URL(s.url), body = o.json === undefined ? null : Buffer.from(JSON.stringify(o.json)), size = o.file ? (await stat(o.file.path)).size : body?.length ?? 0, hash = o.file ? o.file.hash : body ? createHash('sha256').update(body).digest('hex') : EMPTY;
  // Our own server has a name that only exists between the containers. Any other one must be on the internet, and the request goes to exactly the address that was checked.
  const ip = s.is_local || config.test ? u.hostname : await outside(u.hostname, false).catch(() => { throw new HostError('The address of this server was not found on the internet') }); if (!s.is_local && !config.test && u.protocol !== 'https:') throw new HostError('This server needs an address with https');
  return await new Promise((ok, no) => {
    const r = (u.protocol === 'https:' ? https : http)({ host: ip, ...(u.protocol === 'https:' ? { servername: u.hostname } : {}), port: u.port || (u.protocol === 'https:' ? 443 : 80), method, path, headers: { host: u.host, ...sign(keyOf(s), method, path, hash), ...(size || method !== 'GET' ? { 'content-length': size, 'content-type': o.file ? 'application/octet-stream' : 'application/json' } : {}) } }, ok);
    r.setTimeout(o.ms || 60_000, () => r.destroy(new Error('timeout'))); r.on('error', e => no(new HostError('The server of the websites does not answer right now' + (/certificate|altname/i.test(e.message) ? ', because its certificate is not right' : '')))); if (o.file) createReadStream(o.file.path).on('error', e => r.destroy(e)).pipe(r); else r.end(body || undefined);
  });
}
const read = async (m: IncomingMessage, max = 4e6) => { let t = ''; m.setEncoding('utf8'); for await (const d of m) { t += d; if (t.length > max) { m.destroy(); throw new HostError('The server of the websites sent too much', 502) } } return t };
const good = async (m: IncomingMessage) => { if ((m.statusCode || 0) < 400) return; const t = await read(m).catch(() => ''); let e = ''; try { e = JSON.parse(t).error } catch {} throw new HostError(m.statusCode === 401 ? 'The server of the websites does not accept the key of this CRM' : String(e || 'The server of the websites refused this').slice(0, 500), m.statusCode) };
export async function ask(s: Server, method: string, path: string, json?: unknown, ms?: number): Promise<any> { const m = await open_(s, method, path, { json: method === 'GET' ? undefined : json ?? {}, ms }); await good(m); try { return JSON.parse(await read(m)) } catch (e) { throw e instanceof HostError ? e : new HostError('The server of the websites did not answer completely') } }
export async function send(s: Server, path: string, file: { path: string; hash: string }) { const m = await open_(s, 'PUT', path, { file, ms: 1800_000 }); await good(m); return JSON.parse(await read(m)) }
/** A file from the server, as a stream. */
export async function take(s: Server, path: string) { const m = await open_(s, 'GET', path, { ms: 1800_000 }); await good(m); return m }
export const save = async (s: Server, path: string, to: string) => pipeline(await take(s, path), createWriteStream(to, { mode: 0o600 }));
export async function hashOf(path: string) { const h = createHash('sha256'); for await (const b of createReadStream(path)) h.update(b); return h.digest('hex') }
