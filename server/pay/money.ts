// What a business sells and what it is owed: invoices, estimates, orders, subscriptions, payments and refunds.
import { tx, type Q } from '../db.ts';
import { draw } from '../draw.ts';
import { fail, isId, maybe, text } from '../http.ts';
import { homeOf, locale, type At, type Home } from '../fill.ts';
import { deliver } from '../flows.ts';
import { channel, clean, queue } from '../talk.ts';
import { ahead, because, type By, type Opt } from '../meta/touch.ts';
import { e164 } from '../twilio.ts';
import { t } from '../words.ts';
import { AFTER, closeTries, DONE, FAILED, desks, intentOf, invoiceOf, paypalOf, secretOf, SYS, start, type Desk, type Paid, type Try } from './desk.ts';
import { refundSquare } from '../native/square.ts';
import { fromStripe, PayError, stripe, toStripe } from './stripe.ts';
import { amountOf, paypal } from './paypal.ts';
import { gate } from '../selling/gate.ts';
import { pick } from '../line/pools.ts';
import { signOf } from '../profile/person.ts';
import { nextPart } from '../gaps/parts.ts';

export type Item = { product?: string | null; name: string; about?: string | null; qty: number; price: number; taxed: boolean; every?: number; unit?: string | null; trial?: number; /** The cost of sending: a coupon does not make it cheaper. */ ship?: true };
export type Doc = { items: Item[]; discount?: { k: 'percent' | 'amount'; v: number } | null; taxes: { name: string; rate: number; included: boolean }[]; notes?: string | null; terms?: string | null };
export const acc = (at: At) => ({ scope: 'account', ...at }) as const;
export const show = (n: number, c: string, lang = 'en') => draw.mfmt(n, c, locale(lang));
export const day = (d: string | Date, lang: string) => new Intl.DateTimeFormat(locale(lang), { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(d));

/* ---- Settings and numbers ---- */
export const FIRST = { days: 14, terms: '', notes: '', partial: false, tips: false, remind: [3, 7, 14], remind_by: 'Email', receipts: true, /** Invoices, estimates and receipts go out with a PDF file. */ pdf: true, invoice_prefix: 'INV-', estimate_prefix: 'EST-', order_prefix: '', auto_tax: false };
export type Conf = typeof FIRST;
export const conf = async (q: Q): Promise<Conf> => ({ ...FIRST, ...(await q.one('select data from money_settings'))?.data });
export async function number(q: Q, at: At, kind: 'invoice' | 'estimate' | 'order') {
  const c = await conf(q), start = { invoice: 1001, estimate: 1, order: 1001 }[kind];
  for (let i = 0; i < 50; i++) {
    const n = (await q.one(`insert into money_settings (agency_id, account_id, next_${kind}) values ($1, $2, ${start + 1}) on conflict (account_id) do update set next_${kind} = money_settings.next_${kind} + 1 returning next_${kind} - 1 as n`, [at.agency, at.account]))!.n, s = c[`${kind}_prefix`] + n;
    if (kind === 'order' || !await q.one('select 1 from invoices where kind = $1 and number = $2', [kind === 'invoice' ? 'Invoice' : 'Estimate', s])) return s;
  } return fail(409, 'No free number was found. Change the first number in the payment settings.');
}
export const currencyOf = (h: Home) => h.profile.currency || 'USD';
export const cur = (v: unknown, or: string) => /^[A-Z]{3}$/.test(String(v)) ? String(v) : or;
const whole = (v: unknown, name: string, field: string, max = 1e12) => { const n = Number(v); return Number.isSafeInteger(n) && n >= 0 && n <= max ? n : fail(400, `Enter ${name}`, field) };

export function cleanDoc(b: any): Doc {
  const items = (Array.isArray(b?.items) ? b.items : []).slice(0, 100).map((i: any): Item => { const qty = Number(i?.qty); if (!(qty > 0 && qty <= 1e6)) fail(400, 'Enter how many', 'items'); return { product: isId(i.product) ? i.product : null, name: text(i.name, 'what it is', 300, 1, 'items'), about: maybe(i.about, 'items', 1000), qty: Math.round(qty * 1000) / 1000, price: whole(i.price, 'a price', 'items'), taxed: i.taxed !== false } });
  const taxes = (Array.isArray(b?.taxes) ? b.taxes : []).slice(0, 5).map((x: any) => { const rate = Number(x?.rate); if (!(rate >= 0 && rate <= 100)) fail(400, 'Enter a tax rate between 0 and 100', 'taxes'); return { name: text(x.name, 'the name of the tax', 60, 1, 'taxes'), rate, included: !!x.included } }), d = b?.discount, v = Number(d?.v);
  return { items, taxes, discount: d && v > 0 ? { k: d.k === 'percent' ? 'percent' : 'amount', v: whole(v, 'a discount', 'discount', d.k === 'percent' ? 10000 : 1e12) } : null, notes: maybe(b?.notes, 'notes', 5000), terms: maybe(b?.terms, 'terms', 5000) };
}

/* ---- Writing to a customer ---- */
/** By email: from the connected mailbox, otherwise from the system. By text message: from the main number. By WhatsApp, Messenger or Instagram: server/meta/touch.ts. Returns why it could not be sent, or null. o.note says when another way was used. */
export async function tell(q: Q, at: At, contact: string, way: By, o: Opt & { key: string; /** Why this goes another way than planned. */ why?: string; /** Advertising: people who want none get none. */ news?: boolean }): Promise<string | null> {
  const z = await ahead(q, at, contact, way, o); if ('done' in z) return z.why ?? null; const by = z.by, extra = o.hide ? { ...because(way, o.why || z.why), hide: o.hide } : because(way, o.why || z.why);
  const k = await q.one('select email, phone, no_sms, no_email from contacts where id = $1 and deleted_at is null', [contact]); if (!k) return 'This contact was deleted';
  if (by === 'SMS') {
    const c = await channel(q, 'twilio'), n = c && await pick(q, at, { kind: 'sms', use: 'automations', to: e164(k.phone, c.config.dial), contact, free: true }); if (!c || !n) return 'Text messages are not connected'; const to = e164(k.phone, c.config.dial); if (!to) return 'This contact has no phone number'; if (k.no_sms) return 'This person has opted out of text messages';
    await queue(q, at, { contact, channel: 'SMS', body: (o.sms || o.text).slice(0, 1600), ours: n.phone, theirs: to, user: o.user, auto: o.auto, extra }); return null;
  }
  if (!k.email) return z.why ? `${z.why}. This contact has no email address either` : 'This contact has no email address'; if (o.news && k.no_email) return 'This person does not want email'; const c = await channel(q, 'email');
  // An invoice or a receipt is not advertising, so it also reaches people who do not want news. Their own mailbox program is not used for that then.
  if (c && !k.no_email) await queue(q, at, { contact, channel: 'Email', subject: o.subject, body: o.text, ours: c.config.address, theirs: k.email, user: o.user, auto: o.auto, extra: { ...extra, ...(o.user && !o.auto ? { made: true } : {}), ...(o.pdf ? { pdf: o.pdf } : {}) } });
  else { const h = await homeOf(q, at), s = o.user && !o.auto ? await signOf(q, o.user, h, true) : null; await deliver(q, at, 'mail', o.key, { to: k.email, from: h.name, reply: h.profile.email || undefined, subject: o.subject, text: o.text + (s ? `\n\n${s.text}` : ''), ...(o.pdf ? { pdf: o.pdf } : {}) }) } return null;
}

/* ---- Invoices and estimates ---- */
export type Save = { id?: string | null; kind?: string; contact?: string | null; title?: string; doc: any; currency?: string; due_on?: string | null; partial?: boolean; tips?: boolean; number?: string | null; user?: string | null; plan?: string | null; document?: string | null; estimate?: string | null };
const DATE = /^\d{4}-\d\d-\d\d$/;
export async function saveInvoice(q: Q, at: At, b: Save) {
  const h = await homeOf(q, at), kind = b.kind === 'Estimate' ? 'Estimate' : 'Invoice', old = b.id ? await q.one('select * from invoices where id = $1 for update', [b.id]) : null; if (b.id && !old) return fail(404, 'Not found');
  if (old && !['Draft', 'Sent'].includes(old.status)) fail(409, 'This can no longer be changed. Make a copy instead.');
  const doc = cleanDoc(b.doc), c = cur(b.currency, old?.currency || currencyOf(h)), s = draw.msums(doc), contact = isId(b.contact) ? (await q.one('select id from contacts where id = $1 and deleted_at is null', [b.contact]))?.id : null, due = b.due_on ? DATE.test(b.due_on) ? b.due_on : fail(400, 'Enter a full date', 'due_on') : null; if (b.contact && !contact) fail(400, 'Choose a contact', 'contact');
  // A sale at the till that is changed before it is paid still takes its things out of the stock. Only what was sold there, never a product that somebody writes in.
  if (old?.doc?.till === 'open') { const had = [...old.doc.items]; Object.assign(doc, { till: 'open', items: doc.items.map(x => { const i = had.findIndex(y => y.product && y.product === x.product && y.name === x.name), j = i < 0 ? had.findIndex(y => y.product && y.product === x.product) : i; return j < 0 ? { ...x, product: null } : { ...x, ...(({ variant }) => variant ? { variant } : {})(had.splice(j, 1)[0]) } }) }) }
  const no = old ? maybe(b.number, 'number', 40) || old.number : maybe(b.number, 'number', 40) || await number(q, at, kind === 'Invoice' ? 'invoice' : 'estimate'), title = maybe(b.title, 'title', 200) || '';
  if (await q.one('select 1 from invoices where kind = $1 and number = $2 and id is distinct from $3', [old?.kind || kind, no, old?.id || null])) fail(409, 'This number is already used', 'number');
  const v = [contact, no, title, JSON.stringify(doc), c, s.subtotal, s.discount, s.tax, s.total, due, !!b.partial, !!b.tips];
  if (old?.status === 'Sent') await discounted(q, at, { ...old, doc, subtotal: s.subtotal, discount: s.discount, number: no }, { user: b.user, opts: { do: 'save' } });
  if (old) { await q.all('update invoices set contact_id = $2, number = $3, title = $4, doc = $5, currency = $6, subtotal = $7, discount = $8, tax = $9, total = $10, due_on = $11, partial = $12, tips = $13, late = late and $11::date is not distinct from due_on, updated_at = now() where id = $1', [old.id, ...v]); return old.id as string }
  return (await q.one('insert into invoices (contact_id, number, title, doc, currency, subtotal, discount, tax, total, due_on, partial, tips, agency_id, account_id, kind, user_id, plan_id, document_id, estimate_id, issued_on) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, (now() at time zone $20)::date) returning id', [...v, at.agency, at.account, kind, b.user || null, b.plan || null, b.document || null, b.estimate || null, h.timezone]))!.id as string;
}
export const linkOf = (h: Home, i: { code: string }) => `${h.base}/i/${i.code}`;
export const openOf = (i: { total: number; paid: number }) => Math.max(0, i.total - i.paid);
/** The words of the message. A person can change them before they send it. */
export function letter(h: Home, i: any, kind: 'send' | 'remind' | 'late' | 'receipt', lang = h.lang) {
  const w = (s: string) => t(lang, s), est = i.kind === 'Estimate', part = nextPart(i), sum = show(part ? part.amount : kind === 'send' && !i.paid ? i.total : openOf(i), i.currency, lang), head = `${w(kind === 'late' ? 'Payment reminder' : est ? 'Estimate' : 'Invoice')} ${i.number}`;
  const lines = [i.first ? `${w('Hello')} ${i.first},` : `${w('Hello')},`, '', w(kind === 'late' ? 'This invoice is still open. Perhaps you have missed it.' : est ? 'Here is our estimate for you.' : 'Here is your invoice.'), '', ...(i.title ? [i.title] : []), `${w(part ? 'Next instalment' : 'Amount')}: ${sum}`, ...(part ? [`${w('Still open')}: ${show(openOf(i), i.currency, lang)}`] : []), ...(i.due_on ? [`${w(est ? 'Valid until' : 'Due')}: ${day(i.due_on, lang)}`] : []), '', w(est ? 'See it and answer here:' : 'See it and pay here:'), linkOf(h, i), '', h.name];
  return { subject: `${head}: ${h.name}`, text: lines.join('\n'), sms: `${h.name}: ${head}, ${sum}. ${linkOf(h, i)}` };
}
export const invoice = async (q: Q, id: string) => await q.one(`select i.*, i.due_on::text as due_on, i.issued_on::text as issued_on, c.name as contact, c.email, c.phone, case when c.name !~ '@|^\\+?\\d' then split_part(c.name, ' ', 1) end as first, (select json_agg(json_build_object('amount', p.amount, 'due_on', p.due_on) order by p.no) from gp_parts p where p.invoice_id = i.id) as parts from invoices i left join contacts c on c.id = i.contact_id where i.id = $1`, [id]) || fail(404, 'Not found');
export async function sendInvoice(q: Q, at: At, id: string, o: { by: By | 'Link'; subject?: string; text?: string; user?: string | null; auto?: string | null; kind?: 'send' | 'late' }) {
  const i = await invoice(q, id), h = await homeOf(q, at); if (!i.doc.items.length) fail(400, 'Add at least one item', 'items'); if (!i.contact_id && o.by !== 'Link') fail(400, 'Choose a contact', 'contact'); if (i.status === 'Void') fail(409, 'This invoice was cancelled');
  if (i.status === 'Draft' && (o.user || o.auto)) await discounted(q, at, i, { user: o.user, opts: { by: o.by, subject: o.subject, text: o.text } });
  if (o.by !== 'Link') { const l = letter(h, i, o.kind || 'send'), x: Parameters<typeof tell>[4] = { key: `invoice:${i.id}:${o.kind || 'send'}:${Date.now()}`, ...((await conf(q)).pdf ? { pdf: { kind: 'invoice', id: i.id } } : {}), use: o.kind === 'late' ? 'late' : i.kind === 'Estimate' ? 'estimate' : 'invoice', vars: { number: i.number, amount: show(nextPart(i)?.amount ?? (o.kind === 'late' || i.paid ? openOf(i) : i.total), i.currency, h.lang), link: linkOf(h, i), what: i.title || i.number }, subject: o.subject || l.subject, text: o.text || (o.by === 'SMS' ? l.sms : l.text), sms: l.sms, user: o.user, auto: o.auto || (o.user ? null : 'Payments') }, why = await tell(q, at, i.contact_id, o.by, x); if (why) fail(409, why); i.said = x.note }
  await q.all(`update invoices set status = case when status = 'Draft' then case when kind = 'Invoice' and total <= paid then 'Paid' else 'Sent' end else status end, sent_at = coalesce(sent_at, now()), sent_by = $2, updated_at = now() where id = $1`, [i.id, o.by]); return i;
}
/** A large discount needs a yes before the customer sees it. */
export const discounted = async (q: Q, at: At, i: any, o: { user?: string | null; opts?: object }) => { if (i.discount > 0 && i.subtotal > 0) { const n = Math.round(i.discount / i.subtotal * 10000); await gate(q, at, { kind: 'Discount', ref: i.id, size: n, about: `${n / 100}%, ${i.number || i.title || ''}`, amount: i.discount, currency: i.currency, contact: i.contact_id, user: o.user, opts: o.opts }) } };
/** Books money on an invoice. The same payment is never booked twice. */
export async function bookInvoice(q: Q, at: At, i: any, p: { provider: string; id?: string | null; method?: string | null; amount: number; tip?: number; live?: boolean; note?: string | null; user?: string | null; at?: string | null }) {
  const r = await q.one(`insert into payments (agency_id, account_id, contact_id, invoice_id, provider, provider_id, method, currency, amount, tip, status, items, live, note, user_id, at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'Paid', $11, $12, $13, $14, coalesce($15::timestamptz, now())) on conflict (account_id, provider, provider_id) do nothing returning id`, [at.agency, at.account, i.contact_id, i.id, p.provider, p.id || null, p.method || null, i.currency, p.amount, p.tip || 0, JSON.stringify(i.doc?.items || []), p.live !== false, p.note || null, p.user || null, p.at || null]); if (!r) return null;
  await q.all(`update invoices i set paid = x.n, status = case when i.status = 'Void' then i.status when x.n >= i.total then 'Paid' when x.n > 0 then 'Partial' else i.status end, paid_at = case when x.n >= i.total then coalesce(i.paid_at, now()) end, updated_at = now() from (select coalesce(sum(amount - tip), 0)::bigint as n from payments where invoice_id = $1 and status <> 'Failed') x where i.id = $1`, [i.id]);
  if (i.document_id) await q.all('update documents set updated_at = now() where id = $1', [i.document_id]); return r.id as string;
}

/* ---- What is in the cart ---- */
export const FIND_TAX = `select name, rate::float8 as rate, included from taxes where usual order by created_at`;
export async function coupon(q: Q, code: unknown, items: Item[], c: string) {
  const s = String(code || '').trim().toUpperCase(); if (!s) return null; const k = await q.one(`select * from coupons where code = $1 and is_on and (max_uses is null or used < max_uses) and (starts_on is null or starts_on <= current_date) and (ends_on is null or ends_on >= current_date)`, [s]);
  if (!k || (k.kind === 'amount' && k.currency !== c)) return fail(400, 'This code is not valid.', 'code'); const fits = k.products.length ? items.filter(i => k.products.includes(i.product)) : items.filter(i => !i.ship); if (!fits.length) return fail(400, 'This code is not for what you have chosen.', 'code');
  const base = fits.reduce((n, i) => n + Math.round(i.qty * i.price), 0); return { id: k.id as string, code: s, always: k.always as boolean, percent: k.kind === 'percent' && !k.products.length ? k.value / 100 : null, off: k.kind === 'percent' ? Math.round(base * k.value / 10000) : Math.min(k.value, base) };
}
export const gift = async (q: Q, code: unknown, c: string) => { const s = String(code || '').trim().toUpperCase().replace(/\s/g, ''); if (!s) return null; return await q.one('select id, code, balance from gift_cards where code = $1 and is_on and currency = $2 and balance > 0 and (ends_on is null or ends_on >= current_date)', [s, c]) || fail(400, 'This gift card is not valid.', 'gift') };
export const isSub = (i: Item) => !!i.unit;
/** now: what is charged today. A subscription with free days begins to cost later. */
export async function quote(q: Q, o: { items: Item[]; currency: string; code?: unknown; gift?: unknown; tip?: number }) {
  const now = o.items.filter(i => !(isSub(i) && i.trial)), subs = o.items.filter(isSub), k = await coupon(q, o.code, o.items, o.currency), taxes = await q.all(FIND_TAX) as Doc['taxes'];
  const nowSub = now.reduce((n, i) => n + Math.round(i.qty * i.price), 0), s = draw.msums({ items: now, taxes, discount: k && nowSub ? { k: 'amount', v: Math.min(k.off, nowSub) } : null }), tip = Math.max(0, Math.round(Number(o.tip) || 0)), g = subs.length ? null : await gift(q, o.gift, o.currency), total = s.total + tip, used = g ? Math.min(g.balance, total) : 0;
  const again = subs.map(i => ({ name: i.name, amount: draw.msums({ items: [i], taxes, discount: k?.always ? { k: k.percent ? 'percent' : 'amount', v: k.percent ? k.percent * 100 : k.off } : null }).total, every: i.every || 1, unit: i.unit!, trial: i.trial || 0 }));
  return { ...s, tip, total, gift: used, due: total - used, coupon: k, card: g, taxRows: taxes, again };
}
/** What was chosen, with the prices as they are now. Prices never come from the browser. */
export async function cart(q: Q, list: { product: string; qty: number }[], c: string) {
  const rows = await q.all('select * from products where id = any($1::uuid[]) and deleted_at is null and is_on', [list.map(x => x.product).filter(isId)]), items: Item[] = [];
  for (const x of list) { const p = rows.find(r => r.id === x.product), n = Math.floor(Number(x.qty)); if (!p || !(n > 0)) continue; if (n > 1000) fail(400, 'Enter how many', 'items'); if (p.currency !== c) fail(409, 'This product has a price in another currency'); if (p.stock !== null && p.stock < n) fail(409, 'There are not enough of these left'); items.push({ product: p.id, name: p.name, about: p.about, qty: n, price: p.price, taxed: p.taxed, ...(p.unit ? { every: p.every, unit: p.unit, trial: p.trial } : {}) }) }
  if (!items.length) fail(400, 'Choose something first', 'items'); if (items.filter(isSub).length > 1) fail(400, 'Choose one subscription at a time', 'items'); return items;
}
export async function makeOrder(q: Q, at: At, o: { items: Item[]; currency: string; contact: string | null; code?: unknown; gift?: unknown; tip?: number; link?: string | null; entry?: string | null; source?: string; address?: string | null; /** The caller has taken the goods from the stock already. */ taken?: boolean }) {
  const s = await quote(q, o), kept = o.taken ? [] : await aside(q, o.items), no = await number(q, at, 'order');
  // A use of the code is set aside too: many people who open the payment page at the same moment do not all get a code that works once.
  if (s.coupon && !await q.one('update coupons set used = used + 1 where id = $1 and is_on and (max_uses is null or used < max_uses) returning id', [s.coupon.id])) fail(400, 'This code is not valid.', 'code');
  // The amount on a gift card is set aside at once, so that nobody can spend it twice.
  if (s.card && !await q.one('update gift_cards set balance = balance - $2 where id = $1 and balance >= $2 returning id', [s.card.id, s.gift])) fail(409, 'This gift card is not valid.', 'gift');
  const r = (await q.one('insert into orders (agency_id, account_id, contact_id, link_id, entry_id, number, items, currency, subtotal, discount, tax, tip, gift, total, coupon_id, gift_id, source, address, gift_held, coupon_held) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $13::bigint > 0, $15::uuid is not null) returning *', [at.agency, at.account, o.contact, o.link || null, o.entry || null, no, JSON.stringify(o.items), o.currency, s.subtotal, s.discount, s.tax, s.tip, s.gift, s.total, s.coupon?.id || null, s.card?.id || null, clean(o.source, 120) || null, o.address || null]))!;
  for (const k of kept) await q.all(`insert into sh_holds (agency_id, account_id, order_id, product_id, qty, until) values ($1, $2, $3, $4, $5, now() + interval '1 hour')`, [at.agency, at.account, r.id, k.id, k.n]); return { order: r, s };
}
/** Goods with a stock are kept for this order while the customer pays. Always in the same order, so two orders never wait for each other. */
async function aside(q: Q, items: Item[]) {
  const n = new Map<string, number>(); for (const i of items) if (isId(i.product)) n.set(i.product, (n.get(i.product) || 0) + Math.ceil(i.qty)); if (!n.size) return [];
  const l = (await q.all('select id from products where id = any($1::uuid[]) and stock is not null order by id', [[...n.keys()]])).map(p => ({ id: p.id as string, n: n.get(p.id)! }));
  for (const p of l) if (!(await q.one('select sh_take($1, null, $2) as ok', [p.id, p.n]))!.ok) fail(409, 'There are not enough of these left'); return l;
}
/** Opens the payment page for an order. An order that costs nothing is ready at once. */
export async function payOrder(at: At, h: Home, r: any, s: Awaited<ReturnType<typeof quote>>, o: { provider?: string; email?: string | null; lang?: string; cancel: string; autoTax?: boolean; /** Where to go after paying, instead of the page of the order. */ back?: string }) {
  const back = o.back || `${h.base}/order/${r.code}`, sub = (r.items as Item[]).find(isSub), name = (r.items as Item[]).map(i => i.qty > 1 ? `${i.qty} × ${i.name}` : i.name).join(', ').slice(0, 200) || r.number;
  if (!sub && s.due <= 0) { await tx(acc(at), async q => { if (!await q.one(`select 1 from orders where id = $1 and status = 'Open' for update`, [r.id])) fail(409, 'This order was cancelled'); await orderPaid(q, at, r.id, null) }); await receipt(at, r.id).catch(() => {}); return back }
  const k = s.coupon; return await start(at, { what: 'order', ref: r.id, provider: o.provider, amount: s.due, tip: r.tip, currency: r.currency, name: `${h.name}: ${name}`, email: o.email, lang: o.lang, base: h.base, back, cancel: o.cancel, autoTax: o.autoTax && !s.taxRows.length,
    ...(sub ? { sub: { lines: [...(r.items as Item[]).map(i => ({ name: i.name, amount: i.price, qty: i.qty, every: i.every, unit: i.unit || undefined, taxes: i.taxed ? s.taxRows : [] })), ...(r.tip ? [{ name: t(o.lang || 'en', 'Tip'), amount: r.tip, qty: 1 }] : [])], trial: sub.trial, off: k ? { ...(k.percent ? { percent: k.percent } : { amount: k.off }), always: k.always } : undefined } } : {}) });
}
export async function orderPaid(q: Q, at: At, id: string, p: Paid | null) {
  const o = await q.one(`update orders set status = 'Paid', paid_at = now(), tax = tax + $2, total = total + $2 where id = $1 and status in ('Open', 'Left', 'Cancelled') returning *`, [id, p && !p.sub && p.tax ? p.tax : 0]); if (!o) return; const items = o.items as Item[], sub = items.find(isSub); if (!await q.one(`select 1 from products where id = any($1::uuid[]) and kind = 'Physical'`, [items.map(i => i.product).filter(isId)])) await q.all('update orders set fulfilled_at = now() where id = $1', [o.id]); // only goods wait to be sent
  // It was given back when the customer left, and now they have paid after all.
  if (o.gift && o.gift_id && !o.gift_held) await q.all('update gift_cards set balance = greatest(0, balance - $2) where id = $1', [o.gift_id, o.gift]);
  let subId: string | null = null; if (p?.sub && sub) subId = await putSub(q, at, p.sub, { contact: o.contact_id, order: o.id, name: sub.name, customer: p.customer });
  const add = (provider: string, pid: string | null, method: string, amount: number, live = true) => q.all(`insert into payments (agency_id, account_id, contact_id, order_id, subscription_id, provider, provider_id, method, currency, amount, tip, status, items, live) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Paid', $12, $13) on conflict (account_id, provider, provider_id) do nothing`, [at.agency, at.account, o.contact_id, o.id, subId, provider, pid, method, o.currency, amount, provider === 'Gift card' ? 0 : Math.min(o.tip, amount), JSON.stringify(items), live]);
  if (p && p.amount > 0) await add(p.provider, p.id, p.method, p.amount, p.live); if (o.gift) await add('Gift card', 'gift:' + o.id, 'Gift card', o.gift);
  if (p?.sub && p.amount !== o.total) await q.all('update orders set total = $2 where id = $1', [o.id, p.amount]);
  for (const i of items) if (i.product) await q.all('update products set sold = sold + ceil($2::numeric)::int, stock = case when stock is null then null else greatest(0, stock - ceil($2::numeric)::int) end where id = $1', [i.product, i.qty]);
  if (o.coupon_id && !o.coupon_held) await q.all('update coupons set used = used + 1 where id = $1', [o.coupon_id]);
}
/** Gives back what an unpaid order had set aside: the money of the gift card and the use of the code. Its payment pages are closed first. Whoever still had one open could pay the lower price later, and spend the gift card twice. */
export async function letGo(at: At, id: string) {
  if (!await closeTries(at, 'order', id)) return; // tried again by leftOrders
  await tx(acc(at), async q => {
    const o = await q.one(`select gift, gift_id, gift_held, coupon_id, coupon_held from orders where id = $1 and status in ('Left', 'Cancelled') and (gift_held or coupon_held) for update`, [id]); if (!o) return;
    if (o.gift_held && o.gift_id) await q.all('update gift_cards set balance = least(value, balance + $2) where id = $1', [o.gift_id, o.gift]);
    if (o.coupon_held && o.coupon_id) await q.all('update coupons set used = greatest(0, used - 1) where id = $1', [o.coupon_id]); await q.all('update orders set gift_held = false, coupon_held = false where id = $1', [id]);
  });
}
/** Takes an order out of the way that somebody has not paid, because they start again or changed the cart. */
export async function drop(q: Q, id: string | null) { if (!id) return; const o = await q.one(`update orders set status = 'Cancelled' where id = $1 and status = 'Open' and not on_site returning id`, [id]); return o?.id as string | undefined }
/** The same, and what it had set aside is free again. */
export async function dropped(x: { at: At; scope: any }, find: (q: Q) => Promise<string | null | undefined>) { const id = await tx(x.scope, async q => drop(q, await find(q) || null)); if (id) await letGo(x.at, id) }
/** After an hour without a payment. Automations can write to the customer then. */
export async function leftOrders() {
  await tx(SYS, async q => { for (const o of await q.all(`select id, agency_id, account_id from orders where status = 'Open' and not on_site and created_at < now() - interval '1 hour' limit 200`)) await tx(acc({ agency: o.agency_id, account: o.account_id }), q => q.all(`update orders set status = 'Left' where id = $1 and status = 'Open'`, [o.id])) });
  for (const o of await tx(SYS, q => q.all(`select id, agency_id, account_id from orders where status in ('Left', 'Cancelled') and (gift_held or coupon_held) order by random() limit 100`))) await letGo({ agency: o.agency_id, account: o.account_id }, o.id).catch(e => console.error('unpaid order:', e.message));
}

/* ---- Receipts ---- */
export async function receipt(at: At, order: string, force = false) {
  await tx(acc(at), async q => {
    const o = await q.one('select * from orders where id = $1', [order]), c = await conf(q); if (!o?.contact_id || ((!c.receipts || o.part) && !force)) return force ? fail(409, 'This order has no contact') : undefined; const h = await homeOf(q, at), w = (s: string) => t(h.lang, s);
    const why = await tell(q, at, o.contact_id, 'Email', { key: `receipt:${o.id}:${force ? Date.now() : 1}`, ...(c.pdf ? { pdf: { kind: 'order', id: o.id } } : {}), use: 'receipt', vars: { number: o.number, amount: show(o.total, o.currency, h.lang), link: `${h.base}/order/${o.code}` }, subject: `${w('Receipt')} ${o.number}: ${h.name}`, auto: 'Payments', text: [w('Thank you. We have received your payment.'), '', ...(o.items as Item[]).map(i => `${i.qty} × ${i.name}: ${show(Math.round(i.qty * i.price), o.currency, h.lang)}`), '', `${w('Total')}: ${show(o.total, o.currency, h.lang)}`, '', w('Your receipt:'), `${h.base}/order/${o.code}`, '', h.name].join('\n') }); if (why && force) fail(409, why);
  });
}
async function invoiceReceipt(at: At, id: string) {
  await tx(acc(at), async q => { const c = await conf(q), i = await invoice(q, id); if (!c.receipts || !i.contact_id) return; const h = await homeOf(q, at), w = (s: string) => t(h.lang, s), p = await q.one('select amount from payments where invoice_id = $1 order by at desc limit 1', [id]); if (!p) return;
    await tell(q, at, i.contact_id, 'Email', { key: `paid:${id}:${i.paid}`, ...(c.pdf ? { pdf: { kind: 'invoice', id } } : {}), use: 'receipt', vars: { number: i.number, amount: show(p.amount, i.currency, h.lang), link: linkOf(h, i) }, subject: `${w('Receipt')} ${i.number}: ${h.name}`, auto: 'Payments', text: [w('Thank you. We have received your payment.'), '', `${w('Invoice')} ${i.number}`, `${w('Received')}: ${show(p.amount, i.currency, h.lang)}`, ...(openOf(i) ? [`${w('Still open')}: ${show(openOf(i), i.currency, h.lang)}`] : []), '', linkOf(h, i), '', h.name].join('\n') }) });
}
const atOf = (t: Try): At => ({ agency: t.agency_id!, account: t.account_id! });
DONE.invoice = async (q, x, p) => { const i = await q.one('select * from invoices where id = $1 for update', [x.ref]); if (i) await bookInvoice(q, atOf(x), i, { provider: p.provider, id: p.id, method: p.method, amount: p.amount, tip: x.tip, live: p.live }) };
AFTER.invoice = x => invoiceReceipt(atOf(x), x.ref!);
DONE.order = (q, x, p) => orderPaid(q, atOf(x), x.ref!, p); AFTER.order = x => receipt(atOf(x), x.ref!);
const failedPay = async (q: Q, x: Try, why: string) => { if (why === 'The payment page was closed') return; const at = atOf(x), r = await q.one(`select contact_id from ${x.what === 'invoice' ? 'invoices' : 'orders'} where id = $1`, [x.ref]); if (r) await q.all(`insert into payments (agency_id, account_id, contact_id, ${x.what}_id, provider, provider_id, currency, amount, status, error) values ($1, $2, $3, $4, $5, $6, $7, $8, 'Failed', $9) on conflict do nothing`, [at.agency, at.account, r.contact_id, x.ref, x.provider, 'try:' + x.id, x.currency, x.amount, why.slice(0, 300)]) };
FAILED.invoice = failedPay; FAILED.order = failedPay;

/* ---- Subscriptions of customers ---- */
export const stateOf = (s: any) => s.pause_collection ? 'Paused' : ({ trialing: 'Trial', active: 'Active', past_due: 'Failed', unpaid: 'Failed', incomplete: 'Failed', paused: 'Paused' } as Record<string, string>)[s.status] || 'Cancelled';
export const endOf = (s: any) => { const n = s.items?.data?.[0]?.current_period_end; return n ? new Date(n * 1000) : null };
export async function putSub(q: Q, at: At, s: any, o: { contact?: string | null; order?: string | null; name?: string; customer?: string | null } = {}) {
  const C = String(s.currency || 'usd').toUpperCase(), l = (s.items?.data || []).filter((i: any) => i.price?.recurring), amount = l.reduce((n: number, i: any) => n + Math.round((i.price.unit_amount || 0) * (i.quantity || 1)), 0), rec = l[0]?.price.recurring || {}, st = stateOf(s);
  return (await q.one(`insert into subscriptions (agency_id, account_id, contact_id, order_id, name, amount, currency, every, unit, provider, provider_id, customer, status, next_at, ends) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Stripe', $10, $11, $12, $13, $14)
    on conflict (account_id, provider_id) do update set status = excluded.status, amount = excluded.amount, next_at = excluded.next_at, ends = excluded.ends, contact_id = coalesce(subscriptions.contact_id, excluded.contact_id), order_id = coalesce(subscriptions.order_id, excluded.order_id), cancelled_at = case when excluded.status = 'Cancelled' then coalesce(subscriptions.cancelled_at, now()) end, tries = case when excluded.status = 'Failed' then subscriptions.tries else 0 end returning id`,
    [at.agency, at.account, o.contact || null, o.order || null, o.name || 'Subscription', fromStripe(amount, C), C, rec.interval_count || 1, rec.interval || 'month', s.id, o.customer || (typeof s.customer === 'string' ? s.customer : s.customer?.id) || null, st, endOf(s), !!s.cancel_at_period_end]))!.id as string;
}
/** A payment that Stripe took by itself for a subscription. The first one already came with the order. */
export async function subInvoice(q: Q, at: At, i: any, ok: boolean) {
  const sid = i.parent?.subscription_details?.subscription, s = sid && await q.one('select * from subscriptions where provider_id = $1 for update', [sid]); if (!s) return; const C = String(i.currency).toUpperCase();
  if (ok) { if (i.billing_reason === 'subscription_create' || !i.amount_paid) return; await q.all(`insert into payments (agency_id, account_id, contact_id, subscription_id, provider, provider_id, method, currency, amount, status, items, live) values ($1, $2, $3, $4, 'Stripe', $5, 'Card', $6, $7, 'Paid', $8, $9) on conflict (account_id, provider, provider_id) do nothing`, [at.agency, at.account, s.contact_id, s.id, i.id, C, fromStripe(i.amount_paid, C), JSON.stringify([{ name: s.name, qty: 1, price: fromStripe(i.amount_paid, C) }]), !!i.livemode]); return }
  await q.all(`update subscriptions set status = 'Failed', tries = $2, retry_at = $3 where id = $1 and status <> 'Cancelled'`, [s.id, i.attempt_count || 1, i.next_payment_attempt ? new Date(i.next_payment_attempt * 1000) : null]);
  await q.all(`insert into payments (agency_id, account_id, contact_id, subscription_id, provider, provider_id, method, currency, amount, status, error, live) values ($1, $2, $3, $4, 'Stripe', $5, 'Card', $6, $7, 'Failed', 'The card was declined', $8) on conflict (account_id, provider, provider_id) do nothing`, [at.agency, at.account, s.contact_id, s.id, `${i.id}:${i.attempt_count || 1}`, C, fromStripe(i.amount_due || 0, C), !!i.livemode]);
}
export async function changeSub(at: At, id: string, what: 'pause' | 'resume' | 'cancel' | 'stop' | 'keep') {
  const x = await tx(acc(at), async q => ({ s: await q.one('select * from subscriptions where id = $1', [id]) || fail(404, 'Not found'), d: (await desks(q)).find(d => d.kind === 'Stripe') })); if (!x.d) return fail(409, 'Stripe is not connected'); if (x.s.status === 'Cancelled') fail(409, 'This subscription has ended');
  const key = secretOf(x.d).key, path = '/subscriptions/' + x.s.provider_id, s = await say(what === 'stop' ? stripe(key, 'DELETE', path) : stripe(key, 'POST', path, what === 'pause' ? { pause_collection: { behavior: 'void' } } : what === 'resume' ? { pause_collection: '' } : { cancel_at_period_end: what === 'cancel' }));
  await tx(acc(at), q => putSub(q, at, s)); return x.s;
}
/** A page at Stripe where the customer changes the card. */
export async function cardPage(at: At, id: string, back: string) {
  const x = await tx(acc(at), async q => ({ s: await q.one('select customer from subscriptions where id = $1', [id]) || fail(404, 'Not found'), d: (await desks(q)).find(d => d.kind === 'Stripe') })); if (!x.d || !x.s.customer) return fail(409, 'Stripe is not connected'); return (await say(stripe(secretOf(x.d).key, 'POST', '/billing_portal/sessions', { customer: x.s.customer, return_url: back, flow_data: { type: 'payment_method_update' } }))).url as string;
}
/** Turns an error of the provider into an answer a person can read. */
export const say = async <T>(p: Promise<T>): Promise<T> => { try { return await p } catch (e) { if (e instanceof PayError) return fail(e.status === 0 ? 503 : 409, e.message); throw e } };

/* ---- Giving money back ---- */
export async function refund(at: At, id: string, o: { amount?: number | null; reason?: string | null; user: string | null; /** A deposit that comes back is no loss, so nobody has to agree. */ deposit?: boolean }) {
  const x = await tx(acc(at), async q => {
    const p = await q.one('select * from payments where id = $1 for update', [id]) || fail(404, 'Not found'), left = p.amount - p.refunded, n = o.amount ?? left; if (!['Paid', 'Partly refunded'].includes(p.status) || left <= 0) fail(409, 'There is nothing left to give back'); if (!Number.isSafeInteger(n) || n <= 0 || n > left) fail(400, 'Enter an amount up to what was paid', 'amount');
    if (!o.deposit) await gate(q, at, { kind: 'Refund', ref: p.id, size: n, about: [p.invoice_id ? (await q.one('select number from invoices where id = $1', [p.invoice_id]))?.number : p.order_id ? (await q.one('select number from orders where id = $1', [p.order_id]))?.number : '', show(n, p.currency)].filter(Boolean).join(', '), amount: n, currency: p.currency, contact: p.contact_id, user: o.user, opts: { amount: n, reason: o.reason } });
    const d = ['Stripe', 'PayPal', 'Square'].includes(p.provider) ? (p.provider === 'Square' ? await q.one<Desk>(`select * from pay_logins where kind = 'Square'`) : (await desks(q)).find(d => d.kind === p.provider)) || fail(409, `${p.provider} is not connected any more`) : null;
    // It is written down first. When the provider refuses, it is taken back.
    const r = (await q.one(`insert into refunds (agency_id, account_id, payment_id, amount, status, reason, user_id) values ($1, $2, $3, $4, 'Waiting', $5, $6) returning id`, [at.agency, at.account, p.id, n, o.reason || null, o.user]))!; await given(q, p.id, n); return { p, n, d, r: r.id as string };
  });
  try {
    let pid: string | null = null;
    if (x.d?.kind === 'Stripe') { const key = secretOf(x.d).key, pi = await intentOf(key, x.p.provider_id); if (!pi) throw new PayError('Stripe does not know this payment', 404); if (/^Interac\b/.test(x.p.method || '')) throw new PayError('Money from an Interac card can go back only while the card is held to the reader. Open the payment under Transactions and choose Give back on the reader.', 409); pid = (await stripe(key, 'POST', '/refunds', { payment_intent: pi, amount: toStripe(x.n, x.p.currency), metadata: { refund: x.r } }, x.r)).id }
    if (x.d?.kind === 'Square') { if (/^Interac\b/.test(x.p.method || '')) throw new PayError('Money from an Interac card can go back only while the card is held to the reader. Open the payment under Transactions and choose Give back on the reader.', 409); pid = await refundSquare(x.d, x.p.provider_id, x.n, x.p.currency, x.r) }
    if (x.d?.kind === 'PayPal') { const r = await paypal(paypalOf(x.d), 'POST', `/v2/payments/captures/${x.p.provider_id}/refund`, { amount: amountOf(x.n, x.p.currency) }, x.r); if (['FAILED', 'CANCELLED'].includes(r.status)) throw new PayError('PayPal could not give the money back', 422); pid = r.id }
    await tx(acc(at), async q => { await q.all(`update refunds set status = 'Done', provider_id = $2 where id = $1`, [x.r, pid]); if (x.p.provider === 'Gift card') await q.all(`update gift_cards set balance = least(value, balance + $2) where id = (select gift_id from orders where id = $1)`, [x.p.order_id, x.n]) });
  } catch (e: any) {
    if (e.unsure) { await tx(acc(at), q => q.all('update refunds set error = $2 where id = $1', [x.r, 'The provider did not answer. Look at your account there before you try again.'])); return fail(503, 'The provider did not answer. Look at your account there before you try again.') }
    await tx(acc(at), async q => { await q.all(`update refunds set status = 'Failed', error = $2 where id = $1`, [x.r, String(e.message).slice(0, 300)]); await given(q, x.p.id, -x.n) }); return say(Promise.reject(e));
  } return x;
}
export const given = async (q: Q, id: string, n: number) => { const p = await q.one(`update payments set refunded = refunded + $2, status = case when refunded + $2 >= amount then 'Refunded' when refunded + $2 > 0 then 'Partly refunded' else 'Paid' end where id = $1 returning order_id`, [id, n]); if (p?.order_id) await q.all(`update orders o set status = case when (select sum(amount - refunded) from payments where order_id = o.id and status <> 'Failed') <= 0 then 'Refunded' else 'Paid' end where id = $1 and status in ('Paid', 'Refunded')`, [p.order_id]) };

/* ---- News from Stripe ---- */
const paymentFor = async (q: Q, d: Desk, intent: string) => { const p = await q.one(`select * from payments where provider = 'Stripe' and provider_id = $1 for update`, [intent]); if (p) return p; const i = await invoiceOf(secretOf(d).key, intent).catch(() => undefined); return i ? await q.one(`select * from payments where provider = 'Stripe' and provider_id = $1 for update`, [i]) : undefined };
export async function accountNews(d: Desk, type: string, o: any) {
  const at = { agency: d.agency_id!, account: d.account_id! };
  await tx(acc(at), async q => {
    if (type === 'invoice.paid') return subInvoice(q, at, o, true); if (type === 'invoice.payment_failed') return subInvoice(q, at, o, false);
    if (type.startsWith('customer.subscription.')) { if (await q.one('select 1 from subscriptions where provider_id = $1', [o.id])) await putSub(q, at, o); return }
    if (type === 'charge.refunded' && o.payment_intent) { const p = await paymentFor(q, d, o.payment_intent), n = p ? fromStripe(o.amount_refunded, p.currency) - p.refunded : 0; if (n > 0) { await q.all(`insert into refunds (agency_id, account_id, payment_id, amount, reason) values ($1, $2, $3, $4, 'Made at Stripe')`, [at.agency, at.account, p.id, n]); await given(q, p.id, n) } return }
    if (type.startsWith('charge.dispute.') && o.payment_intent) { const p = await paymentFor(q, d, o.payment_intent); if (p) await q.all(`update payments set status = $2, note = $3, refunded = case when $4 then amount else refunded end where id = $1`, [p.id, type.endsWith('created') ? 'Disputed' : o.status === 'lost' ? 'Refunded' : p.refunded ? 'Partly refunded' : 'Paid', o.reason ? `Dispute: ${String(o.reason).replace(/_/g, ' ')}` : null, type.endsWith('closed') && o.status === 'lost']) }
  });
}

/* ---- Every hour or so, by the worker ---- */
const NEXT = `(case p.unit when 'week' then interval '1 week' when 'month' then interval '1 month' else interval '1 year' end) * p.every`;
/** Makes the next invoice of everyone who gets one regularly. The date always counts from the first one, so the 31st stays the 31st where a month has it. */
export async function repeat() {
  const l = await tx(SYS, q => q.all(`select p.id, p.agency_id, p.account_id from invoice_plans p join accounts a on a.id = p.account_id and a.status = 'Active' where p.is_on and p.next_on <= (now() at time zone a.timezone)::date limit 100`));
  for (const x of l) { const at = { agency: x.agency_id, account: x.account_id }; try { await tx(acc(at), async q => {
    const p = await q.one(`select p.*, p.next_on::text as day, p.ends_on::text as last from invoice_plans p join accounts a on a.id = p.account_id where p.id = $1 and p.is_on and p.next_on <= (now() at time zone a.timezone)::date for update of p`, [x.id]); if (!p) return; const c = await conf(q), k = await q.one('select 1 from contacts where id = $1 and deleted_at is null', [p.contact_id]);
    if (!k || (p.last && p.day > p.last)) return void await q.all('update invoice_plans set is_on = false where id = $1', [p.id]);
    const due = new Date(Date.parse(p.day) + Number(p.doc.days ?? c.days) * 86400_000).toISOString().slice(0, 10), id = await saveInvoice(q, at, { contact: p.contact_id, title: p.doc.title, doc: p.doc, currency: p.currency, due_on: due, partial: p.doc.partial, tips: p.doc.tips, plan: p.id });
    await q.all(`update invoice_plans p set n = n + 1, next_on = (start_on + (n + 1) * ${NEXT})::date where id = $1`, [p.id]); await q.all(`update invoice_plans p set is_on = false where id = $1 and ends_on < next_on`, [p.id]);
    if (p.send_by !== 'Draft') { await q.all('savepoint send'); try { await sendInvoice(q, at, id, { by: p.send_by }) } catch (e) { await q.all('rollback to savepoint send'); console.error('regular invoice:', (e as Error).message) } }
  }) } catch (e) { console.error('regular invoice:', (e as Error).message) } }
}
/** Marks what is overdue, and reminds people on the days that were chosen. */
export async function overdue() {
  const l = await tx(SYS, q => q.all(`select i.id, i.agency_id, i.account_id, i.late, ((now() at time zone a.timezone)::date - i.due_on) as days from invoices i join accounts a on a.id = i.account_id and a.status = 'Active' where i.kind = 'Invoice' and i.status in ('Sent', 'Partial') and i.due_on < (now() at time zone a.timezone)::date and (not i.late or cardinality(i.reminded) < 6) and extract(hour from now() at time zone a.timezone) >= 9 order by i.updated_at limit 500`));
  for (const x of l) { const at = { agency: x.agency_id, account: x.account_id }; try { await tx(acc(at), async q => {
    if (!x.late) await q.all('update invoices set late = true where id = $1', [x.id]); const c = await conf(q), due = (c.remind || []).filter((d: number) => d > 0 && x.days >= d), i = await q.one('select reminded from invoices where id = $1 for update', [x.id]); const open = due.filter((d: number) => !i.reminded.includes(d)); if (!open.length) return;
    await q.all('update invoices set reminded = $2 where id = $1', [x.id, due]); if (x.days - Math.max(...open) > 3) return; // too old: nobody gets three reminders at once
    await q.all('savepoint send'); try { await sendInvoice(q, at, x.id, { by: c.remind_by as By, kind: 'late' }) } catch (e) { await q.all('rollback to savepoint send') }
  }) } catch (e) { console.error('reminder:', (e as Error).message) } }
}
/** Subscriptions whose date has passed without news: asks Stripe. */
export async function askSubs() {
  const l = await tx(SYS, q => q.all(`select distinct agency_id, account_id from pay_logins where kind = 'Stripe' and account_id is not null`));
  for (const x of l) { const at = { agency: x.agency_id, account: x.account_id }, y = await tx(acc(at), async q => ({ d: (await desks(q)).find(d => d.kind === 'Stripe'), s: await q.all(`select id, provider_id from subscriptions where status <> 'Cancelled' and next_at < now() - interval '2 hours' order by next_at limit 50`) })); if (!y.d) continue; const key = secretOf(y.d).key;
    for (const s of y.s) try { const now = await stripe(key, 'GET', '/subscriptions/' + s.provider_id), inv = await stripe(key, 'GET', '/invoices', { subscription: s.provider_id, status: 'paid', limit: 5 }); await tx(acc(at), async q => { for (const i of inv.data || []) await subInvoice(q, at, i, true); await putSub(q, at, now) }) } catch (e) { console.error('subscription:', (e as Error).message) } }
}
