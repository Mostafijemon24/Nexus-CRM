// Talks to PayPal: orders, taking the money after the customer agreed, and giving it back.
import { config } from '../config.ts';
import { sha } from '../crypto.ts';
import { draw } from '../draw.ts';
import { PayError } from './stripe.ts';

export type PayPalLogin = { id: string; secret: string; live: boolean };
const host = (l: PayPalLogin) => config.paypalApi || (l.live ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com'), passes = new Map<string, { t: string; until: number }>();
async function ask(url: string, o: RequestInit) { try { return await fetch(url, { ...o, signal: AbortSignal.timeout(25000) }) } catch { throw new PayError('PayPal did not answer. Try again in a minute.', 0, '', true) } }
/** A pass is good for some hours. It is kept in memory only, under the ID and the secret: everybody can read the ID of a business in its checkout page. */
export async function pass(l: PayPalLogin, fresh = false) {
  const k = `${l.live}:${l.id}:${sha(l.secret).toString('hex')}`, h = passes.get(k); if (h && h.until > Date.now() && !fresh) return h.t;
  const r = await ask(host(l) + '/v1/oauth2/token', { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(`${l.id}:${l.secret}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' }), j: any = await r.json().catch(() => null);
  if (!r.ok || !j?.access_token) throw new PayError(r.status === 401 ? 'PayPal does not accept this login' : `PayPal answered with an error (${r.status})`, r.status, 'key', r.status >= 500); passes.set(k, { t: j.access_token, until: Date.now() + (Number(j.expires_in) - 120) * 1000 }); return j.access_token as string;
}
export async function paypal<T = any>(l: PayPalLogin, method: 'GET' | 'POST', path: string, body?: object, once?: string): Promise<T> {
  const go = async (fresh: boolean) => ask(host(l) + path, { method, headers: { authorization: 'Bearer ' + await pass(l, fresh), 'content-type': 'application/json', prefer: 'return=representation', ...(once ? { 'paypal-request-id': once } : {}) }, body: body && JSON.stringify(body) }); let r = await go(false); if (r.status === 401) r = await go(true);
  const j: any = await r.json().catch(() => null); if (r.ok) return j || {}; const d = j?.details?.[0]; throw new PayError(d?.description || j?.message ? `PayPal: ${String(d?.description || j.message).slice(0, 250)}` : `PayPal answered with an error (${r.status})`, r.status, String(d?.issue || j?.name || ''), r.status >= 500);
}
// PayPal takes these without decimals.
const WHOLE = new Set(['HUF', 'JPY', 'TWD']);
export const TAKES = new Set(['AUD', 'BRL', 'CAD', 'CNY', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'HUF', 'ILS', 'JPY', 'MXN', 'MYR', 'NOK', 'NZD', 'PHP', 'PLN', 'SEK', 'SGD', 'CHF', 'THB', 'TWD', 'USD']);
export const amountOf = (n: number, c: string) => ({ currency_code: c, value: draw.mout(n, c).toFixed(WHOLE.has(c) ? 0 : draw.mdec(c)) }), fromPayPal = (a: any) => draw.mread(a?.value, String(a?.currency_code)) || 0;
