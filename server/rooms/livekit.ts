// Talking to a LiveKit server: which one an account uses, passes for people, calls to its API, and whether a message really came from it.
// Shapes: github.com/livekit/protocol (protobufs/livekit_room.proto, livekit_egress.proto, livekit_webhook.proto) and github.com/livekit/node-sdks (AccessToken.ts, TwirpRPC.ts, WebhookReceiver.ts).
import { createHmac, randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { place, s3Url, type Kind, type S3 } from '../backup/places.ts';
import { call } from '../campaigns.ts';
import { config } from '../config.ts';
import { open, same, seal, sha } from '../crypto.ts';
import { connection, service, type At } from '../connections.ts';
import { tx } from '../db.ts';
import { OutError } from '../out.ts';

export type Store = S3 & { kind: Kind };
/** id: 'platform', or the number of the connection of an account or agency. */
export type Video = { id: string; url: string; api: string; key: string; secret: string; /** the one beside this program */ own: boolean; /** Where recordings arrive: the disk that both share, or a cloud storage. */ record: 'disk' | Store | null };

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
/** A pass for one person or for one call to the API: a JWT with HS256. */
export function pass(v: Pick<Video, 'key' | 'secret'>, video: object, o: { id?: string; name?: string; seconds?: number; more?: object } = {}) {
  const now = Math.floor(Date.now() / 1000), t = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ iss: v.key, nbf: now - 10, exp: now + (o.seconds || 300), ...(o.id ? { sub: o.id, jti: randomUUID() } : {}), ...(o.name ? { name: o.name } : {}), ...o.more, video })}`; return t + '.' + createHmac('sha256', v.secret).update(t).digest('base64url');
}
/** What a message of the server says, when it was signed with our secret and nobody changed it. */
export function heard(v: Pick<Video, 'key' | 'secret'>, head: unknown, raw: Buffer): any | null {
  const [h, b, s] = String(head || '').replace(/^Bearer /i, '').split('.'); if (!h || !b || !s) return null; if (!same(Buffer.from(s), Buffer.from(createHmac('sha256', v.secret).update(`${h}.${b}`).digest('base64url')))) return null;
  try { const c = JSON.parse(Buffer.from(b, 'base64url').toString()), now = Date.now() / 1000; if (JSON.parse(Buffer.from(h, 'base64url').toString()).alg !== 'HS256' || c.iss !== v.key || !(c.exp > now - 60) || c.nbf > now + 60 || !same(Buffer.from(String(c.sha256 || '')), Buffer.from(sha(raw).toString('base64')))) return null; return JSON.parse(raw.toString('utf8')) } catch { return null }
}
/** One call to the API. Addresses that somebody typed in never reach our own network. */
export async function rpc(v: Video, svc: 'RoomService' | 'Egress', method: string, body: object, grant: object): Promise<any> {
  const url = `${v.api}/twirp/livekit.${svc}/${method}`, headers = { 'content-type': 'application/json', authorization: 'Bearer ' + pass(v, grant) }, json = JSON.stringify(body); let status = 0, text = '';
  try { if (v.own) { const r = await fetch(url, { method: 'POST', headers, body: json, signal: AbortSignal.timeout(12_000), redirect: 'error' }); status = r.status; text = await r.text() } else ({ status, text } = await call(url, { method: 'POST', headers, body: json, ms: 12_000, max: 4e6 })) } catch { throw new OutError('The video server did not answer') }
  let a: any = null; try { a = JSON.parse(text) } catch {} if (status >= 200 && status < 300 && a) return a;
  throw new OutError(status === 401 || status === 403 ? 'The video server does not accept these keys' : a?.msg ? String(a.msg).slice(0, 300) : `The video server refused this (${status})`, status, a);
}
/** Whether somebody or something is simply not there any more. */
export const gone = (e: unknown) => e instanceof OutError && (e.status === 404 || e.body?.code === 'not_found');
export const R = (v: Video, method: string, body: { room?: string; [k: string]: unknown }) => rpc(v, 'RoomService', method, body, { roomAdmin: true, roomCreate: true, roomList: true, ...(body.room ? { room: body.room } : {}) });
export const E = (v: Video, method: string, body: object) => rpc(v, 'Egress', method, body, { roomRecord: true });
/** News for browsers in a room. Nobody else can send there, so what arrives is from us. */
export const say = (v: Video, room: string, data: object, to?: string[]) => R(v, 'SendData', { room, data: Buffer.from(JSON.stringify(data)).toString('base64'), kind: 'RELIABLE', topic: 'vr', ...(to ? { destination_identities: to } : {}) }).catch(() => {});

/** wss://host for browsers and https://host for the API, from whatever was typed. */
export function addresses(v: unknown): { url: string; api: string } {
  let u: URL; try { u = new URL(String(v || '').trim().replace(/^(?![a-z]+:\/\/)/i, 'wss://')) } catch { throw new OutError('Enter the address of the video server, such as wss://video.example.com') }
  const free = config.test || u.protocol === 'wss:' || u.protocol === 'https:'; if (!/^(wss?|https?):$/.test(u.protocol) || !free || !u.hostname.includes('.') || u.username || (u.pathname !== '/' && u.pathname !== '')) throw new OutError('Enter the address of the video server, such as wss://video.example.com'); const s = /^(wss|https):$/.test(u.protocol) ? 's' : '';
  return { url: `ws${s}://${u.host}`, api: `http${s}://${u.host}` };
}
const KINDS: Kind[] = ['Amazon S3', 'Cloudflare R2', 'Backblaze B2'];
/** The storage for recordings of a server that does not run here. */
export function storeOf(x: any): Store { const kind = KINDS.find(k => k.toLowerCase().includes(String(x.kind || '').trim().toLowerCase()) && String(x.kind || '').trim().length > 1); if (!kind) throw new OutError('Choose Amazon S3, Cloudflare R2 or Backblaze B2'); const s = { kind, bucket: String(x.bucket || '').trim(), region: String(x.region || '').trim(), account: String(x.region || '').trim(), key: String(x.key || '').trim(), secret: String(x.secret || '').trim() }; s3Url(kind, s); return s }
/** What the recorder needs to write there. */
export const upload = (s: Store) => ({ access_key: s.key, secret: s.secret, bucket: s.bucket, region: s.kind === 'Cloudflare R2' ? 'auto' : s.region, ...(s.kind === 'Amazon S3' ? {} : { endpoint: new URL(s3Url(s.kind, s)).origin, force_path_style: true }) });
/** Writes, reads and deletes a small file, so that a wrong key is noticed now and not after the first meeting. */
export async function tryStore(s: Store) { const n = 'video/test-' + randomUUID(), f = join(tmpdir(), randomUUID()), p = place(s.kind, s); try { await writeFile(f, 'test'); await p.put(n, f, 4); await p.get(n, f); await p.del(n) } finally { await rm(f, { force: true }) } }
/** Whether a server answers with these keys. */
export const tryServer = async (v: Video) => { await R(v, 'ListRooms', {}) };

const hint = (s: string) => '…' + String(s).slice(-4);
service('livekit', { name: 'Own video server', about: 'Video meetings run on this LiveKit server instead of the one of the platform. It can be LiveKit Cloud or a server of your own.', icon: 'video', level: 'both', keys: [['url', 'Address of the server', false, 'It starts with wss://. In LiveKit Cloud it is on the page of the project.'], ['key', 'API key', false, 'In LiveKit Cloud under Settings, API keys.'], ['secret', 'API secret', true]],
  check: async u => { const a = addresses(u.config.url); await tryServer({ id: '', ...a, key: u.config.key, secret: u.secret.secret, own: false, record: null }); return { label: new URL(a.api).host, config: a } } });
service('livekit-store', { name: 'Storage for video recordings', about: 'A video server that runs somewhere else puts recordings here first. Then they are moved to this CRM. Needed only with a video server of your own.', icon: 'hard-drive', level: 'both', keys: [['kind', 'Company', false, 'Amazon S3, Cloudflare R2 or Backblaze B2.'], ['bucket', 'Bucket'], ['region', 'Region', false, 'Such as eu-central-1. For Cloudflare R2 enter the account ID.'], ['key', 'Access key ID'], ['secret', 'Secret access key', true]],
  check: async u => { const s = storeOf({ ...u.config, secret: u.secret.secret }); try { await tryStore(s) } catch (e) { throw new OutError((e as Error).message) } return { label: `${s.kind}, ${s.bucket} ${hint(s.key)}` } } });

type Platform = { is_on: boolean; url: string | null; api_key: string | null; secret_enc: string | null; store_enc: string | null; record: boolean };
export const box = { seal: (s: string) => seal(s, 'vr:platform'), open: (s: string) => open(s, 'vr:platform') };
export function platformOf(p: Platform): Video | null {
  if (!p.is_on) return null; if (p.url && p.api_key && p.secret_enc) return { id: 'platform', ...addresses(p.url), key: p.api_key, secret: box.open(p.secret_enc), own: false, record: p.record && p.store_enc ? JSON.parse(box.open(p.store_enc)) : null };
  const c = config.video; return c.url && c.api && c.key && c.secret ? { id: 'platform', url: c.url, api: c.api.replace(/\/$/, ''), key: c.key, secret: c.secret, own: true, record: c.record && p.record ? 'disk' : null } : null;
}
export const platformVideo = () => tx({ scope: 'system' }, q => q.one('select * from vr_platform')).then(p => platformOf(p as Platform));
async function linked(at: At): Promise<Video | null> {
  const u = await connection(at, 'livekit'); if (!u?.row) return null; const s = await connection(at, 'livekit-store'); let record: Store | null = null; try { if (s) record = storeOf({ ...s.config, secret: s.secret.secret }) } catch {}
  return { id: u.row.id, ...addresses(u.config.url), key: u.config.key, secret: u.secret.secret, own: false, record };
}
/** The server for new meetings: the account's own, that of the agency, or that of the platform. */
export async function videoFor(at: { agency: string; account: string }): Promise<Video | null> { return await linked(at) || await linked({ agency: at.agency }) || await platformVideo() }
/** The server on which a meeting already runs. */
export async function videoOf(at: { agency: string; account: string }, id: string | null): Promise<Video | null> { if (!id) return await videoFor(at); if (id === 'platform') return await platformVideo(); for (const a of [at, { agency: at.agency }]) { const v = await linked(a); if (v?.id === id) return v } return null }
/** The server that sent a message, by the number in the address. */
export async function videoBy(id: string): Promise<Video | null> { if (id === 'platform') return await platformVideo(); const r = await tx({ scope: 'system' }, q => q.one(`select agency_id, account_id from connections where id = $1 and kind = 'livekit'`, [id])); return r ? await linked(r.account_id ? { agency: r.agency_id, account: r.account_id } : { agency: r.agency_id }) : null }
/** What a browser on a meeting page may talk to: this one server and nothing else. LiveKit Cloud answers from several addresses of its own. */
export const reach = (v: Video | null) => { if (!v) return ''; const h = new URL(v.api), cloud = h.hostname.endsWith('.livekit.cloud'); return ` ${v.url} ${v.url.replace(/^ws/, 'http')}${cloud ? ' wss://*.livekit.cloud https://*.livekit.cloud' : ''}` };
