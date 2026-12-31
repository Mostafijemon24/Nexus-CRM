// Requests to Meta (WhatsApp, Messenger, Instagram), and what its error numbers mean for people. After the official documentation of version 27.0.
import { createHmac } from 'node:crypto';
import { out, OutError, type Out } from '../out.ts';

export const GRAPH = 'https://graph.facebook.com/v27.0';
/** again: the same request may work later. gone: the sign-in is over. known: the text is meant for people. */
export class MetaError extends OutError { code: number; sub: number; again: boolean; gone: boolean; known = true; constructor(m: string, o: { status?: number; code?: number; sub?: number; again?: boolean; gone?: boolean; body?: any } = {}) { super(m, o.status, o.body); this.code = o.code || 0; this.sub = o.sub || 0; this.again = !!o.again; this.gone = !!o.gone } }
const AGAIN = new Set([1, 2, 4, 17, 32, 341, 613, 80007, 130429, 131000, 131016, 131056, 131057, 133004, 135000]), GONE = new Set([0, 190]);
/** The numbers that people meet most. Everything else keeps the words of Meta. */
export const SAID: Record<number, string> = {
  131047: 'More than 24 hours have passed since this person wrote. WhatsApp only allows an approved template now.', 131050: 'This person has turned off marketing messages from this business in WhatsApp', 131049: 'WhatsApp did not deliver this marketing message, so that people do not get too many. Try again another day.', 131026: 'WhatsApp cannot deliver to this person. They may not use WhatsApp, or an old version of it.',
  131048: 'WhatsApp has limited this number because people reported or blocked its messages', 131042: 'There is a problem with the payment method of your WhatsApp account at Meta', 131031: 'Meta has locked this WhatsApp account', 368: 'Meta has blocked this account for a time because of its rules', 130497: 'WhatsApp does not allow this business to write to this country', 130472: 'Meta keeps some people out of marketing messages as a test. This person is one of them.',
  132000: 'The number of values does not fit the template', 132001: 'WhatsApp does not know this template in this language, or it is not approved yet', 132005: 'The finished text of the template is too long', 132007: 'This template breaks a rule of WhatsApp', 132012: 'A value does not fit the template', 132015: 'WhatsApp has paused this template because of low quality', 132016: 'WhatsApp has turned this template off because of low quality', 132068: 'This form is blocked by WhatsApp', 132069: 'This form is slowed down by WhatsApp because of problems',
  133005: 'This PIN is wrong', 133006: 'This number has to be verified at Meta first', 133008: 'Too many wrong PINs. Try again later.', 133009: 'The PIN was entered too fast. Try again in a moment.', 133010: 'This number is not registered for the WhatsApp Business Platform yet', 133015: 'This number was just deleted. Try again in five minutes.', 133016: 'This number was registered too often. Try again in 72 hours.', 131052: 'WhatsApp could not load the file', 131053: 'WhatsApp cannot use this file', 131021: 'The business cannot write to its own number', 131062: 'This kind of message needs the phone number of the person', 131009: 'WhatsApp does not accept a value of this message',
  10: 'Meta has not allowed this. The time for an answer is over, or a permission is missing.', 551: 'This person cannot get messages right now', 200: 'A permission for this is missing at Meta', 190: 'The sign-in at Meta is not valid any more. Connect it again.', 0: 'The sign-in at Meta is not valid any more. Connect it again.', 138000: 'Calls are not turned on for this number', 138006: 'This person has not allowed calls yet', 138009: 'WhatsApp does not allow another request for a call yet', 138012: 'WhatsApp allows no more calls to this person today' };
export function metaError(e: any, status = 0): MetaError {
  const code = Number(e?.code) || 0, sub = Number(e?.error_subcode) || 0, late = [2018278, 2534022, 2018065].includes(sub), detail = e?.error_data?.details || e?.error_user_msg || e?.message || 'Meta refused this';
  const text = late ? 'The time in which this person can get an answer is over. They have to write first.' : code === 0 && status !== 401 ? detail : SAID[code] || detail; return new MetaError(String(text).slice(0, 300), { status, code, sub, again: AGAIN.has(code) || !!e?.is_transient, gone: (code === 190 || (code === 0 && status === 401)), body: e });
}
type Ask = { method?: string; json?: unknown; form?: Record<string, string>; body?: any; ms?: number; headers?: Record<string, string> };
export async function graph<T = any>(token: string, path: string, o: Ask = {}): Promise<T> {
  let r: Out; try { r = await out(path.startsWith('https:') ? path : `${GRAPH}/${path}`, { ...o, headers: { authorization: 'Bearer ' + token, ...o.headers } }) } catch (e) { throw Object.assign(e as any, { known: true }) }
  if (r.ok && !r.json?.error) return r.json; throw r.json?.error ? metaError(r.json.error, r.status) : new MetaError('Meta did not answer in time', { status: r.status, again: r.status >= 500 || r.status === 429 });
}
/** All pages of a list. */
export async function every(token: string, path: string, max = 1000): Promise<any[]> { const l: any[] = []; let next: string | null = path; while (next && l.length < max) { const r: any = await graph(token, next); l.push(...r?.data || []); const n: string | undefined = r?.paging?.next; next = n && /^https:\/\/graph\.facebook\.com\//.test(n) ? n.replace(/([?&])access_token=[^&]*/, '$1x=1') : null } return l.slice(0, max) }
/** Only for app-level questions, such as who a token belongs to. */
export const appToken = (id: string, secret: string) => `${id}|${secret}`;
/** The word that Meta repeats when an address for news is set up. It follows from the address, so it is nowhere stored. */
export const verifyWord = (hook: string, secret: string) => createHmac('sha256', secret).update('verify:' + hook).digest('hex').slice(0, 40);
export const signOf = (raw: Buffer, secret: string) => 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
