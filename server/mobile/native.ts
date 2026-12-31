// News for the apps from the stores: Android through Firebase (FCM HTTP v1), iPhone through Apple (APNs, HTTP/2).
import { createPrivateKey, type KeyObject } from 'node:crypto';
import http2 from 'node:http2';
import { config } from '../config.ts';
import { tx } from '../db.ts';
import { open, sha } from '../crypto.ts';
import { fail } from '../http.ts';
import { OutError, out, why } from '../out.ts';
import { jwt, type Sent } from './webpush.ts';

export type Note = { title: string; body: string; go: string; tag?: string | null; ttl: number; urgent: boolean; badge?: number; /** the app on Android rings by itself */ ring?: { name: string; number: string } };
export type Fcm = { project: string; email: string; key: string; /** all of it, for Twilio */ file?: string }; export type Apns = { team: string; keyId: string; key: string };
export const about = (agency: string, kind: string) => `push:${agency}:${kind}`;

/** Reads the file that Firebase gives. */
export function readFcm(v: unknown): Fcm {
  let j: any; try { j = JSON.parse(String(v || '')) } catch { return fail(400, 'This is not the JSON file of a service account', 'file') }
  if (j?.type !== 'service_account' || !/^[a-z][a-z0-9-]{4,40}$/.test(j.project_id) || !/^[^\s@]{1,100}@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(j.client_email)) return fail(400, 'This is not the JSON file of a service account', 'file');
  try { if (createPrivateKey(j.private_key).asymmetricKeyType !== 'rsa') throw 0 } catch { return fail(400, 'The key in this file cannot be read', 'file') } return { project: j.project_id, email: j.client_email, key: j.private_key, file: JSON.stringify(j) };
}
export function readApns(b: any): Apns {
  const team = String(b?.team || '').trim().toUpperCase(), keyId = String(b?.key_id || '').trim().toUpperCase(), key = String(b?.key || '').trim(); if (!/^[A-Z0-9]{10}$/.test(team)) fail(400, 'The team ID has 10 letters and numbers', 'team'); if (!/^[A-Z0-9]{10}$/.test(keyId)) fail(400, 'The key ID has 10 letters and numbers', 'key_id');
  try { const k = createPrivateKey(key); if (k.asymmetricKeyType !== 'ec' || k.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw 0 } catch { return fail(400, 'This is not the .p8 file of a push key', 'key') } return { team, keyId, key };
}
export async function keysOf(agency: string, kind: 'fcm' | 'apns' | 'voip'): Promise<any | null> { const r = await tx({ scope: 'system' }, q => q.one('select secret_enc from mb_keys where agency_id = $1 and kind = $2', [agency, kind])); if (!r) return null; try { return JSON.parse(open(r.secret_enc, about(agency, kind))) } catch { return null } }

/* Passes are kept until shortly before they end. */
const passes = new Map<string, { v: string; until: number }>(), idOf = (s: string) => sha(s).toString('hex');
export async function fcmPass(k: Fcm): Promise<string> {
  const i = 'g' + idOf(k.key), p = passes.get(i); if (p && p.until > Date.now()) return p.v; const now = Math.floor(Date.now() / 1000), url = 'https://oauth2.googleapis.com/token';
  const r = await out(url, { form: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt({ alg: 'RS256', typ: 'JWT' }, { iss: k.email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: url, iat: now, exp: now + 3600 }, createPrivateKey(k.key)) }, ms: 15_000 });
  if (!r.ok || !r.json?.access_token) throw new OutError(why(r, 'Google did not accept this key'), r.status); passes.set(i, { v: r.json.access_token, until: Date.now() + (Number(r.json.expires_in) || 3600) * 1000 - 120_000 }); return r.json.access_token;
}
/** Apple wants one note for 20 to 60 minutes. */
export function apnsPass(k: Apns): string { const i = 'a' + idOf(k.key + k.keyId + k.team), p = passes.get(i); if (p && p.until > Date.now()) return p.v; const v = jwt({ alg: 'ES256', kid: k.keyId }, { iss: k.team, iat: Math.floor(Date.now() / 1000) }, createPrivateKey(k.key) as KeyObject); passes.set(i, { v, until: Date.now() + 45 * 60_000 }); return v }

export async function sendFcm(k: Fcm, token: string, n: Note, dry = false): Promise<Sent & { status?: number; code?: string }> {
  let r; try { r = await out(`https://fcm.googleapis.com/v1/projects/${k.project}/messages:send`, { ms: 15_000, headers: { authorization: 'Bearer ' + await fcmPass(k) }, json: { ...(dry ? { validate_only: true } : {}), message: n.ring ? { token, data: { nexus: 'ring', name: n.ring.name, number: n.ring.number, go: n.go, tag: n.tag || '', at: String(Date.now()) }, android: { priority: 'HIGH', ttl: n.ttl + 's' } } : { token, notification: { title: n.title, body: n.body }, data: { go: n.go, tag: n.tag || '' }, android: { priority: n.urgent ? 'HIGH' : 'NORMAL', ttl: n.ttl + 's', notification: { channel_id: n.urgent ? 'calls' : 'news', ...(n.tag ? { tag: n.tag } : {}) } } } } }) } catch (e) { return { ok: false, again: !(e as OutError).status || (e as OutError).status >= 500, why: (e as Error).message, status: (e as OutError).status } }
  if (r.ok) return { ok: true, status: r.status }; const code = r.json?.error?.details?.find((x: any) => x.errorCode)?.errorCode || r.json?.error?.status; if (r.status === 401) passes.delete('g' + idOf(k.key));
  return { ok: false, gone: code === 'UNREGISTERED' || r.status === 404 && code !== 'NOT_FOUND' || code === 'SENDER_ID_MISMATCH', again: r.status === 429 || r.status >= 500, why: why(r, 'Firebase refused this'), status: r.status, code };
}

const HOSTS = ['https://api.push.apple.com', 'https://api.sandbox.push.apple.com'];
function toApple(host: string, k: Apns, topic: string, token: string, n: Note): Promise<{ status: number; reason: string }> {
  // Only the automated tests may point this at a pretend server.
  const at = config.test ? process.env.TEST_APNS || '' : host; if (!at) return Promise.resolve({ status: 0, reason: '' });
  return new Promise(ok => {
    const c = http2.connect(at), end = (status: number, reason = '') => { clearTimeout(t); c.close(); ok({ status, reason }) }, t = setTimeout(() => { c.destroy(); ok({ status: 0, reason: '' }) }, 15_000); c.on('error', () => { clearTimeout(t); c.destroy(); ok({ status: 0, reason: '' }) });
    const q = c.request({ ':method': 'POST', ':path': '/3/device/' + token, ...(config.test ? { 'x-host': new URL(host).host } : {}), authorization: 'bearer ' + apnsPass(k), 'apns-topic': topic, 'apns-push-type': 'alert', 'apns-priority': n.urgent ? '10' : '5', 'apns-expiration': String(Math.floor(Date.now() / 1000) + n.ttl), ...(n.tag ? { 'apns-collapse-id': idOf(n.tag).slice(0, 60) } : {}), 'content-type': 'application/json' });
    let s = 0, b = ''; q.on('response', h => { s = Number(h[':status']) }); q.setEncoding('utf8'); q.on('data', d => { b += d }); q.on('error', () => end(0)); q.on('end', () => { let reason = ''; try { reason = JSON.parse(b).reason || '' } catch {} end(s, reason) });
    q.end(JSON.stringify({ aps: { alert: { title: n.title, body: n.body }, sound: 'default', ...(n.badge === undefined ? {} : { badge: n.badge }), ...(n.tag ? { 'thread-id': idOf(n.tag).slice(0, 60) } : {}), 'interruption-level': n.urgent ? 'time-sensitive' : 'active' }, go: n.go }));
  });
}
const APPLE: Record<string, string> = { InvalidProviderToken: 'Apple did not accept the push key. Check the team ID, the key ID and the file.', ExpiredProviderToken: 'The clock of this server is wrong', DeviceTokenNotForTopic: 'The app ID is not the one of the app on this device', TopicDisallowed: 'This push key may not send to this app ID', BadTopic: 'The app ID is not right' };
/** Apps from the App Store and TestFlight use the first host. An app that was put on the phone straight from Xcode uses the second one. */
export async function sendApns(k: Apns, topic: string, token: string, n: Note): Promise<Sent & { reason?: string; status?: number }> {
  let x = await toApple(HOSTS[0]!, k, topic, token, n); if (x.reason === 'BadDeviceToken') { const y = await toApple(HOSTS[1]!, k, topic, token, n); if (y.status === 200 || y.reason !== 'BadEnvironmentKeyInToken') x = y }
  if (x.status === 200) return { ok: true, status: 200 }; return { ok: false, gone: x.status === 410 || x.reason === 'BadDeviceToken' || x.reason === 'Unregistered', again: !x.status || x.status === 429 || x.status >= 500, why: APPLE[x.reason] || (x.status ? `Apple refused this: ${x.reason || x.status}` : 'Apple did not answer'), reason: x.reason, status: x.status };
}
/** Tries a key without a phone. Both answer in another way when the key is wrong than when only the device is unknown. */
export async function tryKey(kind: 'fcm' | 'apns', k: any, topic: string): Promise<string | null> {
  const n: Note = { title: 'Test', body: 'Test', go: '', ttl: 0, urgent: false };
  if (kind === 'fcm') { const r = await sendFcm(k, 'not-a-real-device', n, true); return r.ok || (r.status === 400 && r.code === 'INVALID_ARGUMENT') || r.code === 'UNREGISTERED' ? null : r.why || 'Firebase refused this' }
  const r = await sendApns(k, topic, '0'.repeat(64), n); return r.ok || r.reason === 'BadDeviceToken' || r.reason === 'Unregistered' || r.reason === 'DeviceTokenNotForTopic' ? null : r.why || 'Apple refused this';
}
