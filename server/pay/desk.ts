// The cash desk. Opens a payment page at Stripe or PayPal, and finds out what became of it.
// There are three desks: a business and its customers, an agency and its clients, the platform and its agencies.
import { randomBytes, randomUUID } from 'node:crypto';
import { baseHost, config, urlFor } from '../config.ts';
import { open, seal, sign, unsign } from '../crypto.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { fail } from '../http.ts';
import { EVENTS, fromStripe, PayError, stripe, toStripe } from './stripe.ts';
import { seeSquare } from '../native/square.ts';
import { amountOf, fromPayPal, pass, paypal, TAKES, type PayPalLogin } from './paypal.ts';

export type Place = { agency?: string | null; account?: string | null };
export type Desk = { id: string; agency_id: string | null; account_id: string | null; kind: 'Stripe' | 'PayPal' | 'Square'; config: any; secret_enc: string; hook: string; error: string | null; seen_at: Date | null; created_at: Date };
export type Try = { id: string; agency_id: string | null; account_id: string | null; what: string; ref: string | null; provider: 'Stripe' | 'PayPal' | 'Square'; provider_id: string | null; amount: number; tip: number; currency: string; status: string; data: any; created_at: Date };
/** What the provider says about a payment that worked. */
export type Paid = { provider: 'Stripe' | 'PayPal' | 'Square'; id: string; method: string; amount: number; tax: number; live: boolean; customer: string | null; card: string | null; sub: any | null };
export const SYS: Scope = { scope: 'system' };
export const scopeOf = (p: Place): Scope => p.account ? { scope: 'account', agency: p.agency!, account: p.account } : p.agency ? { scope: 'agency', agency: p.agency } : { scope: 'platform' };
export const placeOf = (r: { agency_id: string | null; account_id: string | null }): Place => ({ agency: r.agency_id, account: r.account_id });
export const secretOf = (d: Pick<Desk, 'id' | 'secret_enc'>) => JSON.parse(open(d.secret_enc, 'pay:' + d.id));
/** The ways to pay online. Square is only for cards in person and is asked for by its name. */
export const desks = (q: Q) => q.all<Desk>(`select * from pay_logins where kind <> 'Square' order by kind desc`);
export const deskOf = async (p: Place, kind?: string) => kind === 'Square' ? await tx(scopeOf(p), q => q.one<Desk>(`select * from pay_logins where kind = 'Square'`)) || undefined : (await tx(scopeOf(p), desks)).find(d => !kind || d.kind === kind);
export const paypalOf = (d: Desk): PayPalLogin => ({ id: d.config.id, secret: secretOf(d).secret, live: !!d.config.live });
/** Which ways to pay a customer can choose from. PayPal does not know every currency and does no subscriptions here. */
export const waysFor = (l: Desk[], currency: string, sub = false) => l.filter(d => d.kind === 'Stripe' || (!sub && TAKES.has(currency))).map(d => d.kind);

/** Checks a login, stores it and asks the provider to tell us news. */
export async function connect(p: Place, kind: 'Stripe' | 'PayPal', b: any) {
  const id = randomUUID(), hook = randomBytes(20).toString('hex'); let conf: any, secret: any, warn: string | null = null;
  if (kind === 'Stripe') {
    const key = String(b?.key || '').trim(); if (!/^(sk|rk)_(test|live)_[A-Za-z0-9_]{8,}$/.test(key)) fail(400, 'Paste the secret key of Stripe. It begins with sk_live_ or sk_test_.', 'key');
    await stripe(key, 'GET', '/balance').catch(e => fail(400, e.message, 'key')); conf = { live: key.includes('_live_'), end: key.slice(-4) }; secret = { key };
    try { const w = await stripe(key, 'POST', '/webhook_endpoints', { url: `${urlFor(baseHost)}/hooks/pay/${hook}`, enabled_events: EVENTS, api_version: '2026-12-16.endive', description: 'CRM' }); secret.hook = w.secret; conf.hook = w.id; conf.events = EVENTS.length }
    catch (e: any) { warn = `Stripe cannot report news to this address, so payments show up a few minutes later. ${e.message}`.slice(0, 300) }
  } else {
    const l = { id: String(b?.id || '').trim(), secret: String(b?.secret || '').trim(), live: b?.live !== false }; if (l.id.length < 10 || l.secret.length < 10) fail(400, 'Fill in the client ID and the secret of PayPal', 'id'); await pass(l, true).catch(e => fail(400, e.message, 'secret'));
    conf = { id: l.id, live: l.live, end: l.id.slice(-4) }; secret = { secret: l.secret };
  }
  const old = await deskOf(p, kind); if (old) await disconnect(p, kind);
  await tx(scopeOf(p), q => q.all('insert into pay_logins (id, agency_id, account_id, kind, config, secret_enc, hook, error) values ($1, $2, $3, $4, $5, $6, $7, $8)', [id, p.agency || null, p.account || null, kind, conf, seal(JSON.stringify(secret), 'pay:' + id), hook, warn])); return { warn };
}
export async function disconnect(p: Place, kind: string) {
  const d = await deskOf(p, kind); if (!d) return; if (d.config.hook) await stripe(secretOf(d).key, 'DELETE', '/webhook_endpoints/' + d.config.hook).catch(() => {}); await tx(scopeOf(p), q => q.all('delete from pay_logins where id = $1', [d.id]));
}

const LOCALES: Record<string, string> = { en: 'en', es: 'es', de: 'de', fr: 'fr', pt: 'pt', id: 'id', zh: 'zh' };
export type Start = { what: Try['what']; ref?: string | null; provider?: string; amount: number; tip?: number; currency: string; name: string; email?: string | null; lang?: string; base: string; back: string; cancel?: string; customer?: string | null; keep?: boolean; data?: object;
  sub?: { lines: { name: string; amount: number; qty: number; every?: number; unit?: string; taxes?: { name: string; rate: number; included: boolean }[] }[]; trial?: number; off?: { percent?: number; amount?: number; always: boolean }; card?: boolean }; autoTax?: boolean };
/** Opens a payment page and returns its address. back: where the customer goes afterwards. */
export async function start(p: Place, o: Start) {
  const list = await tx(scopeOf(p), desks), ways = waysFor(list, o.currency, !!o.sub), kind = o.provider && ways.includes(o.provider as any) ? o.provider : ways[0], d = list.find(x => x.kind === kind); if (!d) return fail(409, 'Paying online is not set up yet. Please ask us how to pay.');
  if (!o.sub && o.amount <= 0) fail(400, 'There is nothing to pay');
  const id = randomUUID(), done = `${o.base}/done/${sign({ k: 'try', t: id, g: p.agency || null, c: p.account || null }, 40 * 86400_000)}`, cancel = o.cancel || o.back, C = o.currency, c = C.toLowerCase();
  await tx(scopeOf(p), async q => {
    // The order may have been cancelled a moment ago, because the customer began again. The lock makes closeTries wait for this page.
    if (o.what === 'order' && !await q.one(`select 1 from orders where id = $1 and status = 'Open' for share`, [o.ref])) fail(409, 'This order was cancelled');
    await q.all('insert into pay_tries (id, agency_id, account_id, what, ref, provider, amount, tip, currency, data) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [id, p.agency || null, p.account || null, o.what, o.ref || null, d.kind, o.amount, o.tip || 0, C, { ...o.data, back: o.back }]);
  });
  const keepId = (pid: string) => tx(scopeOf(p), q => q.all('update pay_tries set provider_id = $2 where id = $1', [id, pid]));
  try {
    if (d.kind === 'PayPal') {
      const r = await paypal(paypalOf(d), 'POST', '/v2/checkout/orders', { intent: 'CAPTURE', purchase_units: [{ amount: amountOf(o.amount, C), custom_id: id, description: o.name.slice(0, 120) }], payment_source: { paypal: { experience_context: { return_url: done, cancel_url: cancel, user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING' } } } }, id);
      await keepId(r.id); const u = r.links?.find((l: any) => l.rel === 'payer-action' || l.rel === 'approve')?.href; if (!u) throw new PayError('PayPal gave no payment page', 502); return u as string;
    }
    const key = secretOf(d).key, line = (name: string, amount: number, qty = 1, x: object = {}) => ({ quantity: qty, price_data: { currency: c, unit_amount: toStripe(amount, C), product_data: { name: name.slice(0, 240) }, ...x } }), meta = { try: id };
    let lines: object[] = [line(o.name, o.amount)], discounts: object[] | undefined;
    if (o.sub) {
      lines = []; for (const l of o.sub.lines) { const rates: string[] = []; for (const t of l.taxes || []) rates.push(await taxRate(p, d, key, t)); lines.push({ ...line(l.name, l.amount, l.qty, l.unit ? { recurring: { interval: l.unit, interval_count: l.every || 1 } } : {}), ...(rates.length ? { tax_rates: rates } : {}) }) }
      if (o.sub.off) { const f = o.sub.off, k = await stripe(key, 'POST', '/coupons', { duration: f.always ? 'forever' : 'once', ...(f.percent ? { percent_off: f.percent } : { amount_off: toStripe(f.amount!, C), currency: c }), max_redemptions: 1 }, id + ':off'); discounts = [{ coupon: k.id }] }
    }
    const s = await stripe(key, 'POST', '/checkout/sessions', {
      mode: o.sub ? 'subscription' : 'payment', line_items: lines, discounts, client_reference_id: id, metadata: meta, success_url: done, cancel_url: cancel, locale: LOCALES[o.lang || 'en'] || 'auto', ...(o.customer ? { customer: o.customer } : o.email ? { customer_email: o.email } : {}),
      ...(o.sub ? { subscription_data: { metadata: meta, ...(o.sub.trial ? { trial_period_days: o.sub.trial } : {}) }, ...(o.sub.trial && o.sub.card === false ? { payment_method_collection: 'if_required' } : {}) } : { payment_intent_data: { metadata: meta, description: o.name.slice(0, 500), ...(o.keep ? { setup_future_usage: 'off_session' } : {}) }, ...(o.keep && !o.customer ? { customer_creation: 'always' } : {}) }),
      ...(o.autoTax ? { automatic_tax: { enabled: true } } : {}),
    }, id);
    await keepId(s.id); return s.url as string;
  } catch (e: any) { await tx(scopeOf(p), async q => { await q.all(`update pay_tries set status = 'Failed', data = data || jsonb_build_object('error', $2::text) where id = $1 and provider_id is null`, [id, e.message]); if (e.code === 'key') await q.all('update pay_logins set error = $2 where id = $1', [d.id, e.message]) }); if (e instanceof PayError) return fail(502, 'The payment page could not be opened. Please try again, or ask us how to pay.'); throw e }
}
/** Taxes on subscriptions live at Stripe, so that every later payment has them too. Each rate is made once. */
async function taxRate(p: Place, d: Desk, key: string, t: { name: string; rate: number; included: boolean }) {
  const k = `${t.name}|${t.rate}|${t.included}`; if (d.config.rates?.[k]) return d.config.rates[k] as string;
  const r = await stripe(key, 'POST', '/tax_rates', { display_name: t.name.slice(0, 50), percentage: t.rate, inclusive: t.included }); (d.config.rates ||= {})[k] = r.id; await tx(scopeOf(p), q => q.all(`update pay_logins set config = jsonb_set(config, '{rates}', coalesce(config->'rates', '{}') || jsonb_build_object($2::text, $3::text)) where id = $1`, [d.id, k, r.id])); return r.id as string;
}

/** What the receipt of a card payment in person should show, beside the amount. */
export function receiptOf(m: any) { const c = m?.card_present || m?.interac_present, r = c?.receipt; return c ? { kind: m.type as string, app: r?.application_preferred_name || null, aid: r?.dedicated_file_name || null, auth: r?.authorization_code || null } : null }
/** Each kind of payment says here what happens when it worked. It runs once, in one transaction, however often the provider reports it. */
export const DONE: Record<string, (q: Q, t: Try, p: Paid) => Promise<void>> = {};
/** After the transaction: emails and other things that are not part of it. */
export const AFTER: Record<string, (t: Try) => Promise<void>> = {};
export const FAILED: Record<string, (q: Q, t: Try, why: string) => Promise<void>> = {};
const later = (t: Try) => { const m = (Date.now() - +t.created_at) / 60000; return m < 60 ? 5 : m < 1440 ? 60 : 360 };

export async function settle(p: Place, id: string): Promise<{ done: boolean; back: string | null; what: string | null }> {
  const t = await tx(scopeOf(p), q => q.one<Try>('select * from pay_tries where id = $1', [id])); if (!t) return { done: false, back: null, what: null }; const end = (done: boolean) => ({ done, back: t.data.back || null, what: t.what }); if (t.status === 'Done') return end(true); if (!t.provider_id) return end(false);
  const d = await deskOf(p, t.provider); if (!d) return end(false); let paid: Paid | null = null, bad: string | null = null;
  if (d.kind === 'Square') { const s = await seeSquare(d, t); paid = s.paid || null; bad = s.bad || null; if (s.more) await tx(scopeOf(p), q => q.all('update pay_tries set data = data || $2::jsonb where id = $1', [t.id, s.more])) }
  else if (d.kind === 'Stripe' && t.provider_id.startsWith('pi_')) {
    // A card that was held to a phone or a reader: there is no payment page, only the payment itself.
    const key = secretOf(d).key; let s = await stripe(key, 'GET', '/payment_intents/' + t.provider_id, { expand: ['latest_charge'] }); if (/^requires_(payment_method|confirmation|action)$/.test(s.status) && Date.now() - +t.created_at > 30 * 60_000) { if (t.data.reader) await stripe(key, 'POST', `/terminal/readers/${t.data.reader}/cancel_action`).catch(() => {}); s = await stripe(key, 'POST', `/payment_intents/${t.provider_id}/cancel`).catch(() => s) }
    const m = s.latest_charge?.payment_method_details, c = m?.card_present || m?.interac_present;
    if (s.status === 'succeeded') { paid = { provider: 'Stripe', id: s.id, method: c?.brand ? `${cap(c.brand)} ${c.last4 || ''}`.trim() : 'Card', amount: fromStripe(s.amount_received ?? s.amount, t.currency), tax: 0, live: !!s.livemode, customer: null, card: null, sub: null }; const r = receiptOf(m); if (r) await tx(scopeOf(p), q => q.all(`update pay_tries set data = data || jsonb_build_object('receipt', $2::jsonb) where id = $1`, [t.id, r])) } else if (s.status === 'canceled') bad = 'The payment page was closed';
  } else if (d.kind === 'Stripe') {
    const s = await stripe(secretOf(d).key, 'GET', '/checkout/sessions/' + t.provider_id, { expand: ['payment_intent.latest_charge', 'subscription'] });
    if (s.status === 'complete' && s.payment_status !== 'unpaid') {
      const pi = s.payment_intent, m = pi?.latest_charge?.payment_method_details, card = m?.card; const total = fromStripe(s.amount_total ?? 0, t.currency);
      paid = { provider: 'Stripe', id: pi?.id || (typeof s.invoice === 'string' ? s.invoice : s.invoice?.id) || s.id, method: card ? `${cap(card.brand)} ${card.last4}` : m?.type ? cap(m.type) : 'Card', amount: total, tax: fromStripe(s.total_details?.amount_tax || 0, t.currency), live: !!s.livemode, customer: typeof s.customer === 'string' ? s.customer : s.customer?.id || null, card: typeof pi?.payment_method === 'string' ? pi.payment_method : pi?.payment_method?.id || null, sub: s.subscription || null };
    } else if (s.status === 'expired') bad = 'The payment page was closed'; else if (s.status === 'complete' && s.payment_intent?.last_payment_error) bad = s.payment_intent.last_payment_error.message || 'The payment did not work';
  } else {
    const l = paypalOf(d); let o = await paypal(l, 'GET', '/v2/checkout/orders/' + t.provider_id).catch(e => { if (e.status === 404) { bad = 'The payment page was closed'; return null } throw e });
    // The customer has agreed. Only now the money is taken.
    if (o?.status === 'APPROVED' && !await tx(scopeOf(p), q => q.one(`update pay_tries set data = data || '{"taking": true}' where id = $1 and not data ? 'closed' returning id`, [t.id]))) return end(false);
    if (o?.status === 'APPROVED') o = await paypal(l, 'POST', `/v2/checkout/orders/${t.provider_id}/capture`, {}, t.id + ':take').catch(e => { if (e.status === 422) { bad = e.message; return null } throw e });
    const c = o?.purchase_units?.[0]?.payments?.captures?.[0]; if (o?.status === 'COMPLETED' && c?.status === 'COMPLETED') paid = { provider: 'PayPal', id: c.id, method: 'PayPal', amount: fromPayPal(c.amount), tax: 0, live: l.live, customer: null, card: null, sub: null }; else if (c && ['DECLINED', 'FAILED'].includes(c.status)) bad = 'PayPal declined this payment'; else if (o?.status === 'VOIDED') bad = 'The payment page was closed';
  }
  const won = await tx(t.account_id ? scopeOf(p) : SYS, async q => {
    const now = await q.one<Try>('select * from pay_tries where id = $1 for update', [t.id]); if (!now || now.status === 'Done') return !!now;
    if (paid) { await q.all(`update pay_tries set status = 'Done', done_at = now() where id = $1`, [t.id]); await DONE[t.what]?.(q, now, paid); return true }
    if (bad && now.status === 'Open') { await q.all(`update pay_tries set status = 'Failed', done_at = now(), data = data || jsonb_build_object('error', $2::text) where id = $1`, [t.id, String(bad).slice(0, 300)]); await FAILED[t.what]?.(q, now, bad) } else if (!bad) await q.all(`update pay_tries set check_at = now() + $2 * interval '1 minute' where id = $1`, [t.id, later(now)]); return false;
  });
  if (won && paid) await AFTER[t.what]?.(t).catch(e => console.error('after a payment:', e.message)); return end(won);
}
/** Closes the payment pages that are still open for something, so that nobody can pay there any more. False: one of them could not be closed for certain, or a payment is on its way. */
export async function closeTries(p: Place, what: string, ref: string): Promise<boolean> {
  let all = true; for (const t of await tx(scopeOf(p), q => q.all<Try>(`select * from pay_tries where what = $1 and ref = $2 and status = 'Open'`, [what, ref]))) if (!await closeTry(p, t).catch(e => (console.error('payment page:', e.message), false))) all = false; return all;
}
async function closeTry(p: Place, t: Try): Promise<boolean> {
  const shut = (more = '') => tx(scopeOf(p), async q => !!await q.one(`update pay_tries set status = 'Failed', done_at = now(), data = data || '{"closed": true, "error": "The payment page was closed"}' where id = $1 and status = 'Open' ${more} returning id`, [t.id])), d = await deskOf(p, t.provider);
  if (!d) return shut(); if (!t.provider_id) return Date.now() - +t.created_at > 5 * 60_000 && await shut('and provider_id is null');
  // PayPal takes money only when this server asks for it, so it is enough never to ask. Unless that happens right now.
  if (d.kind === 'PayPal') return await shut(`and not data ? 'taking'`) || (await settle(p, t.id), await isOver(p, t.id));
  if (d.kind === 'Stripe' && t.provider_id.startsWith('cs_')) try { await stripe(secretOf(d).key, 'POST', `/checkout/sessions/${t.provider_id}/expire`); return await shut() } catch (e) { if (!(e instanceof PayError) || e.unsure || e.status === 429 || e.code === 'key' || e.code === 'rights') throw e }
  await settle(p, t.id); return await isOver(p, t.id); // it was paid or closed in the meantime
}
const isOver = async (p: Place, id: string) => (await tx(scopeOf(p), q => q.one('select status from pay_tries where id = $1', [id])))?.status !== 'Open';
const cap = (s: string) => s ? s[0]!.toUpperCase() + s.slice(1).replace(/_/g, ' ') : s;
export const readDone = (s: string): { t: string; g: string | null; c: string | null } | null => { try { const x = unsign(s); return x?.k === 'try' ? x : null } catch { return null } };
/** Asks for payments nobody reported: the window was closed too early, or the provider cannot reach this server. After three days it is over. */
export async function openTries() {
  const l = await tx(SYS, async q => { await q.all(`update pay_tries set status = 'Failed', done_at = now() where status = 'Open' and (created_at < now() - interval '3 days' or (provider_id is null and created_at < now() - interval '1 hour'))`); return await q.all<Try>(`update pay_tries set check_at = now() + interval '5 minutes' where id in (select id from pay_tries where status = 'Open' and provider_id is not null and check_at <= now() order by check_at limit 20 for update skip locked) returning *`) });
  for (const t of l) await settle(placeOf(t), t.id).catch(e => console.error('payment:', e.message));
}
/** The payment behind an invoice at Stripe. Refunds need it. */
export const intentOf = async (key: string, id: string) => id.startsWith('in_') ? (await stripe(key, 'GET', '/invoice_payments', { invoice: id, status: 'paid', limit: 1 })).data?.[0]?.payment?.payment_intent as string | undefined : id;
export const invoiceOf = async (key: string, intent: string) => (await stripe(key, 'GET', '/invoice_payments', { payment: { type: 'payment_intent', payment_intent: intent }, limit: 1 })).data?.[0]?.invoice as string | undefined;
export const isTest = config.test;
