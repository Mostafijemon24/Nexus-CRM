// Talks to Stripe: requests, errors in plain words, and the signature on what Stripe sends us.
import { createHmac } from 'node:crypto';
import { config } from '../config.ts';
import { same } from '../crypto.ts';

const HOST = config.stripeApi || 'https://api.stripe.com', VERSION = '2026-12-16.endive';
/** unsure: the request may have arrived although no answer came back. It is safe to repeat with the same `once`. */
export class PayError extends Error { status: number; code: string; unsure: boolean; constructor(m: string, status: number, code = '', unsure = false) { super(m); this.status = status; this.code = code; this.unsure = unsure } }

/** Stripe reads nested values as a[b][0][c]=1. */
export function flat(o: object, pre = '', out: [string, string][] = []) { for (const [k, v] of Object.entries(o)) { if (v === undefined || v === null) continue; const n = pre ? `${pre}[${k}]` : k; if (typeof v === 'object') flat(v, n, out); else out.push([n, String(v)]) } return out }
/** once: a name for this piece of work. When it is asked for twice, Stripe does it one time. */
export async function stripe<T = any>(key: string, method: 'GET' | 'POST' | 'DELETE', path: string, body: object = {}, once?: string): Promise<T> {
  const form = new URLSearchParams(flat(body)), get = method === 'GET'; let r: Response;
  try { r = await fetch(`${HOST}/v1${path}${get && form.size ? '?' + form : ''}`, { method, headers: { authorization: `Bearer ${key}`, 'stripe-version': VERSION, ...(once ? { 'idempotency-key': once } : {}), ...(get ? {} : { 'content-type': 'application/x-www-form-urlencoded' }) }, body: get ? undefined : form, signal: AbortSignal.timeout(25000) }) } catch { throw new PayError('Stripe did not answer. Try again in a minute.', 0, '', true) }
  let j: any = null; try { j = await r.json() } catch {} if (r.ok && j) return j; const e = j?.error || {};
  if (r.status === 401) throw new PayError('Stripe does not accept this key', 401, 'key'); if (r.status === 403) throw new PayError('This Stripe key may not do that. Give it more rights at Stripe, or use the secret key.', 403, 'rights');
  throw new PayError(e.message ? `Stripe: ${String(e.message).replace(/\b(sk|rk)_\w+/g, '$1_…').slice(0, 250)}` : `Stripe answered with an error (${r.status})`, r.status, String(e.decline_code || e.code || ''), r.status >= 500);
}
/** The rule is the one in Stripe's own library: HMAC-SHA256 of the time, a dot and the exact text. Not older than five minutes. */
export function signedBy(secret: string, header: string, raw: Buffer, now = Date.now()) {
  const p = header.split(',').map(x => x.split('=') as [string, string]), t = p.find(x => x[0] === 't')?.[1] || ''; if (!/^\d+$/.test(t) || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(Buffer.concat([Buffer.from(t + '.'), raw])).digest('hex')); return p.some(x => x[0] === 'v1' && same(Buffer.from(x[1] || ''), want));
}
// These two have no smaller unit any more, but Stripe still counts them in hundredths. Three-decimal currencies must end in a zero.
export const toStripe = (n: number, c: string) => ['ISK', 'UGX'].includes(c) ? n * 100 : ['BHD', 'JOD', 'KWD', 'OMR', 'TND'].includes(c) ? Math.round(n / 10) * 10 : n, fromStripe = (n: number, c: string) => ['ISK', 'UGX'].includes(c.toUpperCase()) ? Math.round(n / 100) : n;
export const EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired', 'invoice.paid', 'invoice.payment_failed', 'customer.subscription.updated', 'customer.subscription.deleted', 'charge.refunded', 'charge.dispute.created', 'charge.dispute.closed', 'payment_intent.succeeded', 'payment_intent.payment_failed', 'payment_intent.canceled', 'terminal.reader.action_succeeded', 'terminal.reader.action_failed'];
