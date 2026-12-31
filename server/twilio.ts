// Talks to Twilio: the REST API, the signature on what Twilio sends us, call instructions (TwiML) and the pass for calls in the browser.
import { createHmac } from 'node:crypto';
import { config, baseHost, urlFor } from './config.ts';
import { same } from './crypto.ts';
import { t } from './words.ts';

const HOST = config.twilioApi || 'https://api.twilio.com';
export type Login = { sid: string; token: string; /** another phone company, see server/carriers/base.ts */ co?: Other };
/** Another company answers the same requests as Twilio does, in its own way. */
export type Other = { api: (method: string, path: string, form?: Record<string, string | string[]>) => Promise<any>; media: (url: string, max: number) => Promise<Buffer>; recording: (sid: string, range?: string, two?: boolean) => Promise<Response> };
/** unsure: the request may have arrived although no answer came back, so it must not be repeated by itself. */
export class TwilioError extends Error { status: number; code: number; unsure: boolean; constructor(m: string, status: number, code = 0, unsure = false) { super(m); this.status = status; this.code = code; this.unsure = unsure } get again() { return !this.unsure && (this.status === 0 || this.status === 429 || this.status >= 500) } }

const WORDS: Record<number, string> = { 20003: 'Twilio does not accept this login. Check the Account SID and the Auth Token.', 21610: 'This person has opted out of text messages', 21211: 'This is not a phone number that can receive messages', 21614: 'This is not a phone number that can receive messages', 21608: 'A Twilio trial account can only write to numbers that you verified at Twilio' };
export const wordsFor = (code: number, other: string) => WORDS[code] || other;
const auth = (l: Login) => 'Basic ' + Buffer.from(`${l.sid}:${l.token}`).toString('base64');
const down = new Set(['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'EHOSTUNREACH', 'ENETUNREACH']);
async function ask(l: Login, method: string, url: string, form?: Record<string, string | string[]>, ms = 20000) {
  const body = form && new URLSearchParams(Object.entries(form).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map(x => [k, x] as [string, string])));
  try { return await fetch(url, { method, headers: { authorization: auth(l) }, signal: AbortSignal.timeout(ms), ...(body ? { body } : {}) }) }
  catch (e) { throw new TwilioError('Twilio did not answer', 0, 0, !down.has((e as any)?.cause?.code)) }
}
/** path is inside the Twilio account, for example /Messages.json. An empty path is the account itself. */
export async function api(l: Login, method: string, path = '', form?: Record<string, string | string[]>) {
  if (l.co) return await l.co.api(method, path, form); const r = await ask(l, method, `${HOST}/2010-04-01/Accounts/${l.sid}${path || '.json'}`, form); if (r.status === 204) return {};
  let j: any = null; try { j = await r.json() } catch {}
  if (!r.ok) throw new TwilioError(wordsFor(Number(j?.code) || (r.status === 401 ? 20003 : 0), j?.message ? `Twilio: ${String(j.message).slice(0, 200)}` : `Twilio answered with an error (${r.status})`), r.status, Number(j?.code) || 0);
  if (!j) throw new TwilioError('Twilio did not answer', 0, 0, true); return j;
}
/** Pictures in messages. Only addresses at Twilio itself are ever opened. */
export async function media(l: Login, url: string, max: number) {
  if (l.co) return await l.co.media(url, max); if (new URL(url).origin !== new URL(HOST).origin) throw new Error('Unknown address'); const r = await ask(l, 'GET', url, undefined, 8000); if (!r.ok) throw new Error('Not there'); const b = Buffer.from(await r.arrayBuffer()); if (b.length > max) throw new Error('Too large'); return b;
}
export const recording = (l: Login, sid: string, range?: string, two = false) => l.co ? l.co.recording(sid, range, two) : fetch(`${HOST}/2010-04-01/Accounts/${l.sid}/Recordings/${sid}.mp3${two ? '?RequestedChannels=2' : ''}`, { headers: { authorization: auth(l), ...(range ? { range } : {}) }, signal: AbortSignal.timeout(60000) });

/** Twilio always calls the main address of the system: that one stays the same when an agency changes its own. */
export const hookUrl = (hook: string, what: string, q: Record<string, string> = {}) => { const s = new URLSearchParams(q).toString(), o = /^(telnyx|plivo|vonage)-(\w+)$/.exec(hook); return `${urlFor(baseHost)}/hooks/${o ? o[1] : 'twilio'}/${o ? o[2] : hook}/${what}${s ? '?' + s : ''}` };
/** The rule is the one in Twilio's own library: HMAC-SHA1 of the address and all fields in order, with and without the port. */
export function signed(token: string, header: string, path: string, body: Record<string, string>) {
  if (!token || !header) return false; // Without a secret anybody could sign.
  const tail = Object.keys(body).sort().map(k => k + body[k]).join(''), full = urlFor(baseHost), bare = full.replace(/:\d+$/, ''), port = /:\d+$/.exec(full)?.[0] || (full.startsWith('https') ? ':443' : ':80');
  return [bare, bare + port].some(b => same(Buffer.from(createHmac('sha1', token).update(b + path + tail).digest('base64')), Buffer.from(header)));
}

const xesc = (s: string) => s.replace(/[<>&"']/g, c => `&#${c.charCodeAt(0)};`).replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g, '');
export const el = (tag: string, a: Record<string, string | number | boolean | undefined> = {}, inside = '') => `<${tag}${Object.entries(a).filter(([, v]) => v !== undefined).map(([k, v]) => ` ${k}="${xesc(String(v))}"`).join('')}>${inside}</${tag}>`;
/** What people hear before a recording when nobody has written a sentence for it. Nobody is recorded without being told. */
export const taped = (lang?: string | null) => t(({ cmn: 'zh', arb: 'ar' } as Record<string, string>)[String(lang).split('-')[0]!] || String(lang || 'en').split('-')[0]!, 'This call is recorded so that we can help you better.');
export const say = (text: string, lang: string) => el('Say', { language: lang }, xesc(text)), plain = xesc;
export const twiml = (...x: string[]) => `<?xml version="1.0" encoding="UTF-8"?><Response>${x.join('')}</Response>`;

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** A pass for one person's browser, for one hour. */
export function voicePass(o: { sid: string; key: string; secret: string; /** may also make calls */ app?: string; identity: string; /** the key with which the phone app is woken up */ push?: string }) {
  const now = Math.floor(Date.now() / 1000), t = b64({ cty: 'twilio-fpa;v=1', typ: 'JWT', alg: 'HS256' }) + '.' + b64({ jti: `${o.key}-${now}`, iat: now, exp: now + 3600, iss: o.key, sub: o.sid, grants: { identity: o.identity, voice: { incoming: { allow: true }, ...(o.app ? { outgoing: { application_sid: o.app } } : {}), ...(o.push ? { push_credential_sid: o.push } : {}) } } });
  return t + '.' + createHmac('sha256', o.secret).update(t).digest('base64url');
}
const hex = (id: string) => id.replaceAll('-', ''), uuid = (s: string) => s.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
export const identity = (account: string, user: string) => `a${hex(account)}_${hex(user)}`;
export const whoIs = (s: string) => { const m = /^(?:client:)?a([0-9a-f]{32})_([0-9a-f]{32})$/.exec(s); return m ? { account: uuid(m[1]!), user: uuid(m[2]!) } : null };

/** A number as phone companies write it, or null. dial is the country code used for numbers without one. */
export function e164(raw: string | null | undefined, dial = '') {
  const s = String(raw || '').trim(), d = s.replace(/\D/g, ''); let n = '';
  if (s.startsWith('+')) n = d; else if (d.startsWith('00')) n = d.slice(2); else if (!dial) return null;
  else if (dial === '1') n = d.length === 10 ? '1' + d : d.length === 11 && d[0] === '1' ? d : ''; else n = d.startsWith(dial) && d.length > 10 ? d : d ? dial + d.replace(/^0/, '') : '';
  return /^[1-9]\d{7,14}$/.test(n) ? '+' + n : null;
}
/** The ways the same number may have been written down in a contact, digits only. */
export const spellings = (n: string, dial = '') => { const d = n.replace(/\D/g, ''); return dial && d.startsWith(dial) ? [d, d.slice(dial.length), '0' + d.slice(dial.length), '00' + d] : [d, '00' + d] };
