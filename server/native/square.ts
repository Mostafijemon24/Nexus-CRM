// The Square Terminal: a reader with its own screen that takes the amount from here. It is used only for cards in person, never for payments online.
// Addresses and fields: the official description of the interface (github.com/square/connect-api-specification, api.json) and the official library for Node (square-nodejs-sdk: hosts, version and WebhooksHelper).
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { baseHost, urlFor } from '../config.ts';
import { seal } from '../crypto.ts';
import { tx } from '../db.ts';
import type { At } from '../fill.ts';
import { fail } from '../http.ts';
import { out, OutError } from '../out.ts';
import { placeOf, scopeOf, secretOf, settle, type Desk, type Paid, type Try } from '../pay/desk.ts';
import { PayError } from '../pay/stripe.ts';

const VERSION = '2026-12-16', EVENTS = ['terminal.checkout.updated', 'terminal.refund.updated', 'refund.created', 'refund.updated', 'device.code.paired', 'dispute.created', 'dispute.state.updated'];
type Login = { token: string; live: boolean };
const WORDS: Record<string, string> = { UNAUTHORIZED: 'Square does not accept this access token', ACCESS_TOKEN_EXPIRED: 'The access token of Square has run out', ACCESS_TOKEN_REVOKED: 'The access token of Square was taken back', INSUFFICIENT_SCOPES: 'This access token of Square may not do this' };
/** Asks Square. unsure: nobody knows whether it was done. */
export async function square<T = any>(l: Login, method: 'GET' | 'POST' | 'DELETE', path: string, body?: object): Promise<T> {
  let r; try { r = await out((l.live ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com') + '/v2' + path, { method, headers: { authorization: 'Bearer ' + l.token, 'square-version': VERSION, accept: 'application/json' }, json: body, ms: 25_000 }) } catch (e) { if (e instanceof OutError) throw new PayError('Square did not answer. Try again in a minute.', 0, '', true); throw e }
  const j: any = r.json; if (r.status < 300) return j || {}; const e = j?.errors?.[0], c = String(e?.code || ''); throw new PayError(WORDS[c] || (e?.detail ? `Square: ${String(e.detail).slice(0, 250)}` : `Square answered with an error (${r.status})`), r.status, r.status === 401 ? 'key' : c, r.status >= 500);
}
export const loginOf = (d: Desk): Login => ({ token: secretOf(d).token, live: !!d.config.live });
export const squareOf = async (at: At) => (await tx(scopeOf(at), q => q.one<Desk>(`select * from pay_logins where kind = 'Square'`))) || null;

/** Connects the account of a business. Square has a place for every shop: when there is more than one, somebody has to choose. */
export async function connectSquare(at: At, b: any): Promise<{ choose?: { id: string; name: string }[]; warn?: string | null }> {
  const l: Login = { token: String(b?.token || '').trim(), live: b?.live !== false }; if (!/^[\x21-\x7e]{20,300}$/.test(l.token)) fail(400, 'Paste the access token of Square', 'token');
  const places: any[] = ((await square(l, 'GET', '/locations').catch(e => fail(e.unsure ? 503 : 400, e.message, 'token'))).locations || []).filter((x: any) => x.status === 'ACTIVE' && (x.capabilities || []).includes('CREDIT_CARD_PROCESSING')); if (!places.length) fail(409, 'No place in this Square account can take cards yet. Finish the setup at Square first.');
  const p = b?.location ? places.find(x => x.id === b.location) || fail(400, 'Choose a place', 'location') : places.length === 1 ? places[0] : null; if (!p) return { choose: places.map(x => ({ id: x.id, name: x.name || x.id })) };
  const id = randomUUID(), hook = randomBytes(20).toString('hex'), conf: any = { live: l.live, end: l.token.slice(-4), location: p.id, name: p.name || '', currency: p.currency, tips: true }, secret: any = { token: l.token }; let warn: string | null = null; const url = `${urlFor(baseHost)}/hooks/pay/${hook}`;
  try { const w = (await square(l, 'POST', '/webhooks/subscriptions', { idempotency_key: id, subscription: { name: 'CRM', event_types: EVENTS, notification_url: url, api_version: VERSION } })).subscription; secret.hook = w.signature_key; conf.hook = w.id; conf.url = url } catch (e: any) { warn = `Square cannot report news to this address. Payments are still seen, because the CRM asks. Money that you give back at Square itself is not seen. ${e.message}`.slice(0, 300) }
  await disconnectSquare(at); await tx(scopeOf(at), q => q.all(`insert into pay_logins (id, agency_id, account_id, kind, config, secret_enc, hook, error) values ($1, $2, $3, 'Square', $4, $5, $6, $7)`, [id, at.agency, at.account, conf, seal(JSON.stringify(secret), 'pay:' + id), hook, warn])); return { warn };
}
export async function disconnectSquare(at: At) { const d = await squareOf(at); if (!d) return; if (d.config.hook) await square(loginOf(d), 'DELETE', '/webhooks/subscriptions/' + encodeURIComponent(d.config.hook)).catch(() => {}); await tx(scopeOf(at), q => q.all('delete from pay_logins where id = $1', [d.id])) }

/** A code that somebody types on the Square Terminal. */
export async function newCode(d: Desk, name: string) { const x = (await square(loginOf(d), 'POST', '/devices/codes', { idempotency_key: randomUUID(), device_code: { name, product_type: 'TERMINAL_API', location_id: d.config.location } })).device_code; return { id: String(x.id), code: String(x.code), until: x.pair_by ? new Date(x.pair_by) : null } }
const paired = (d: Desk, x: any) => tx(scopeOf(placeOf(d)), q => q.all(`update nt_readers set device = $3, code = null, code_until = null, online = true, seen_at = now() where login_id = $1 and provider_id = $2`, [d.id, x.id, x.device_id]));
/** Asks whether somebody has typed the code, and which readers are on. Without an answer the last known state stays. */
export async function lookSquare(d: Desk) {
  const l = loginOf(d), at = placeOf(d), rows = await tx(scopeOf(at), q => q.all('select * from nt_readers where login_id = $1', [d.id]));
  for (const r of rows.filter(x => !x.device)) { const x = (await square(l, 'GET', '/devices/codes/' + encodeURIComponent(r.provider_id)).catch(() => null))?.device_code; if (x?.status === 'PAIRED' && x.device_id) await paired(d, x) }
  // Practice accounts have no list of devices.
  if (!l.live || !rows.some(x => x.device)) return; const s = await square(l, 'GET', `/devices?location_id=${encodeURIComponent(d.config.location)}&limit=100`).catch(() => null); if (!s) return;
  await tx(scopeOf(at), async q => { for (const x of s.devices || []) if (x.status?.category) await q.all(`update nt_readers set online = $3, seen_at = case when $3 then now() else seen_at end where login_id = $1 and device = $2`, [d.id, String(x.id).replace(/^device:/, ''), x.status.category !== 'OFFLINE']) });
}

/** Sends the amount to the screen of the reader. After five minutes Square ends it by itself. */
export async function charge(d: Desk, device: string, o: { id: string; amount: number; tip: number; currency: string; note: string }) {
  const m = (amount: number) => ({ amount, currency: o.currency });
  const ask = () => square(loginOf(d), 'POST', '/terminals/checkouts', { idempotency_key: o.id, checkout: { amount_money: m(o.amount - o.tip), ...(o.tip ? { tip_money: m(o.tip) } : {}), reference_id: o.id, note: o.note.slice(0, 500), device_options: { device_id: device, skip_receipt_screen: true, tip_settings: { allow_tipping: false } } } });
  // The same key again gives the same checkout, so an answer that got lost never shows the amount twice.
  return (await ask().catch(e => e.unsure ? ask() : Promise.reject(e))).checkout;
}
export const stopCheckout = (d: Desk, id: string) => square(loginOf(d), 'POST', `/terminals/checkouts/${encodeURIComponent(id)}/cancel`, {});
const NAMES: Record<string, string> = { VISA: 'Visa', MASTERCARD: 'Mastercard', AMERICAN_EXPRESS: 'American Express', DISCOVER: 'Discover', JCB: 'JCB', INTERAC: 'Interac', EFTPOS: 'eftpos', CHINA_UNIONPAY: 'UnionPay', SQUARE_GIFT_CARD: 'Square gift card' };
/** What became of a payment on the reader. For the cash desk in server/pay/desk.ts. */
export async function seeSquare(d: Desk, t: Try): Promise<{ paid?: Paid; bad?: string; more?: object }> {
  const l = loginOf(d), c = (await square(l, 'GET', '/terminals/checkouts/' + encodeURIComponent(t.provider_id!))).checkout; if (c.status === 'CANCELED') return { bad: 'The payment page was closed', more: { ended: c.cancel_reason || '' } }; if (c.status !== 'COMPLETED') return {};
  const p = []; for (const i of c.payment_ids || []) p.push((await square(l, 'GET', '/payments/' + encodeURIComponent(i))).payment); const ok = p.filter(x => x.status === 'COMPLETED'), f = ok[0], k = f?.card_details; if (!f) return p.length && p.every(x => ['FAILED', 'CANCELED'].includes(x.status)) ? { bad: 'The payment did not work' } : {};
  if (ok.some(x => x.total_money.currency !== t.currency)) throw new PayError('Square took this payment in another currency', 422);
  return { paid: { provider: 'Square', id: f.id, method: k?.card ? `${NAMES[k.card.card_brand] || 'Card'} ${k.card.last_4 || ''}`.trim() : 'Card', amount: ok.reduce((n, x) => n + Number(x.total_money.amount), 0), tax: 0, live: l.live, customer: null, card: null, sub: null }, more: { paid: f.id, receipt: { kind: 'card_present', app: k?.application_name || null, aid: k?.application_identifier || null, auth: k?.auth_result_code || null } } };
}
/** Gives money back. An Interac card has to be held to the reader again, so there the reader is asked. */
export async function refundSquare(d: Desk, payment: string, amount: number, currency: string, key: string) { const r = (await square(loginOf(d), 'POST', '/refunds', { idempotency_key: key, payment_id: payment, amount_money: { amount, currency } })).refund; if (['REJECTED', 'FAILED'].includes(r.status)) throw new PayError('Square could not give the money back', 422); return r.id as string }
export const refundOnReader = (d: Desk, device: string, payment: string, amount: number, currency: string) => square(loginOf(d), 'POST', '/terminals/refunds', { idempotency_key: randomUUID(), refund: { payment_id: payment, amount_money: { amount, currency }, reason: 'Refund', device_id: device } });

/** Square signs the address together with the text (WebhooksHelper of its library). */
export function signedSquare(d: Desk, raw: string, head: string) { const s = secretOf(d); if (!s.hook || !head) return false; const a = createHmac('sha256', s.hook).update(d.config.url + raw).digest(), b = Buffer.from(head, 'base64'); return a.length === b.length && timingSafeEqual(a, b) }
/** News from Square. It only says where to look: what counts is what Square answers. */
export async function squareNews(d: Desk, type: string, data: any, given: (q: any, id: string, n: number) => Promise<unknown>) {
  const at = placeOf(d), S = scopeOf(at), o = data?.object || {}, pay = (q: any, id: unknown) => q.one(`select * from payments where provider = 'Square' and provider_id = $1 for update`, [String(id)]);
  if (type === 'device.code.paired') { if (o.device_code?.device_id) await paired(d, o.device_code); return }
  if (type.startsWith('terminal.checkout.')) { const c = o.checkout, t = c && await tx(S, q => q.one(`update pay_tries set provider_id = $1 where provider = 'Square' and (provider_id = $1 or provider_id is null and id::text = $2) returning id`, [String(c.id), String(c.reference_id || '')])); if (t) await settle(at, t.id); return }
  if (type.startsWith('dispute.')) { const x = o.object || o.dispute || {}, id = x.disputed_payment?.payment_id; if (!id || /^INQUIRY/.test(x.state || '')) return; await tx(S, async q => { const p = await pay(q, id); if (p) await q.all('update payments set status = $2, note = $3, refunded = case when $4 then amount else refunded end where id = $1', [p.id, ['LOST', 'ACCEPTED'].includes(x.state) ? 'Refunded' : x.state === 'WON' ? p.refunded ? 'Partly refunded' : 'Paid' : 'Disputed', x.reason ? `Dispute: ${String(x.reason).toLowerCase().replace(/_/g, ' ')}` : null, ['LOST', 'ACCEPTED'].includes(x.state)]) }); return }
  const id = o.refund?.payment_id; if (!id) return; const now = (await square(loginOf(d), 'GET', '/payments/' + encodeURIComponent(id))).payment;
  await tx(S, async q => {
    const p = await pay(q, id); if (!p) return; const r = await q.one('select * from refunds where payment_id = $1 and provider_id = $2 for update', [p.id, String(o.refund.id)]);
    // A refund that was made here can still fail later. Then the money is with the business again.
    if (['FAILED', 'REJECTED'].includes(o.refund.status)) { if (r?.status === 'Done') { await q.all(`update refunds set status = 'Failed', error = 'Square could not give the money back' where id = $1`, [r.id]); await given(q, p.id, -r.amount) } return }
    const n = Number(now.refunded_money?.amount || 0) - p.refunded; if (n > 0) { await q.all(`insert into refunds (agency_id, account_id, payment_id, amount, reason, provider_id) values ($1, $2, $3, $4, 'Made at Square', $5) on conflict do nothing`, [at.agency, at.account, p.id, n, String(o.refund.id)]); await given(q, p.id, n) }
  });
}
