// What customers and the team hear about orders of shops, events and restaurants, and the clean-up of what nobody paid.
import { tx, type Q } from '../db.ts';
import { homeOf, type At, type Home } from '../fill.ts';
import { notify } from '../notify.ts';
import type { Opt } from '../meta/touch.ts';
import { acc, show, tell, type Item } from '../pay/money.ts';
import { SYS } from '../pay/desk.ts';
import { moment, t } from '../words.ts';

export const emit = (q: Q, at: At, kind: string, contact: string | null, data: object) => q.all('select emit($1, $2, $3, $4, $5)', [at.agency, at.account, kind, contact, JSON.stringify(data)]);
const hello = (w: (s: string) => string, name?: string | null) => { const f = String(name || '').trim().split(/\s+/)[0]; return f && !/@|^\+?\d/.test(f) ? `${w('Hello')} ${f},` : `${w('Hello')},` };
const list = (o: any, h: Home) => (o.items as Item[]).map(i => `${i.ship ? '' : i.qty + ' × '}${i.name}: ${show(Math.round(i.qty * i.price), o.currency, h.lang)}`);
/** Writes the confirmation of an order once, and tells the team. Whoever comes second finds nothing to do. */
export const confirm = (at: At, order: string) => tx(acc(at), async q => {
  const o = await q.one('select o.*, k.name, k.email from orders o left join contacts k on k.id = o.contact_id where o.id = $1', [order]); if (!o?.part) return; const h = await homeOf(q, at), w = (s: string) => t(h.lang, s), sum = `${w('Total')}: ${show(o.total, o.currency, h.lang)}`, free = o.total === 0;
  const mail = async (key: string, subject: string, text: string[], more: Pick<Opt, 'use' | 'vars' | 'pdf'>) => { if (o.contact_id) await tell(q, at, o.contact_id, 'Email', { key: `${key}:${o.id}`, ...more, subject: `${subject}: ${h.name}`, auto: 'Orders', text: [hello(w, o.name), '', ...text, '', h.name].join('\n') }) };
  if (o.part === 'shop') {
    const s = await q.one(`update sh_orders s set told_at = now() where order_id = $1 and told_at is null and (state <> 'Waiting' or $2) and state <> 'Cancelled' returning *, (select slug from sh_stores where id = s.store_id) as slug`, [o.id, o.on_site]); if (!s) return; const link = s.slug ? `${h.base}/shop/${s.slug}/order/${o.code}` : `${h.base}/order/${o.code}`;
    await mail('shop', `${w('Your order')} ${o.number}`, [w(s.state === 'Problem' ? 'We have your payment, but it arrived after the last one was sold. We write to you, and you get your money back if we cannot send it.' : o.status === 'Paid' ? 'Thank you. We have received your order and your payment.' : 'Thank you. We have received your order.'), '', ...list(o, h), '', sum, '', w('Here you can see how far your order is:'), link, ...(o.status === 'Paid' ? ['', w('Your receipt:'), `${h.base}/order/${o.code}`] : [])], { use: 'order', vars: { number: o.number, link, text: w('Thank you. We have received your order.') } });
    await notify(q, at, { kind: s.state === 'Problem' ? 'sh_problem' : 'sh_order', title: s.state === 'Problem' ? 'Paid, but sold out' : 'New shop order', text: `${o.number} · ${o.name || ''} · ${show(o.total, o.currency)}`, go: `sh-order/${s.id}`, contact: o.contact_id });
    await emit(q, at, 'sh_order', o.contact_id, { order: o.id, status: s.state === 'Problem' ? 'Problem' : 'New', hook: { order_link: link } });
  }
  if (o.part === 'event') {
    const l = await q.all(`update sh_tickets set told_at = now() where order_id = $1 and told_at is null and state in ('Valid', 'Missing') returning event_id, state`, [o.id]); if (!l.length) return; const e = (await q.one('select * from sh_events where id = $1', [l[0]!.event_id]))!, n = l.filter(x => x.state === 'Valid').length, link = `${h.base}/event/${e.slug}/tickets/${o.code}`;
    await mail('event', `${w('Your tickets')}: ${e.name}`, n ? [w('Your place is booked.'), '', e.name, moment(e.starts_at, h.timezone, h.lang), ...[e.place, e.address].filter(Boolean), '', ...(free ? [] : [sum, '']), w('Your tickets with the codes for the entrance:'), link, ...(n < l.length ? ['', w('Some of the tickets were sold out before your payment arrived. We write to you about them.')] : []), ...(o.status === 'Paid' && !free ? ['', w('Your receipt:'), `${h.base}/order/${o.code}`] : [])] : [w('We have your payment, but the tickets were sold out before it arrived. We write to you, and you get your money back.'), '', e.name, sum], n ? { use: 'event_in', vars: { what: e.name, when: moment(e.starts_at, h.timezone, h.lang), link }, pdf: { kind: 'tickets', id: o.id } } : {});
    await notify(q, at, n < l.length ? { kind: 'sh_problem', title: 'Paid, but sold out', text: `${e.name} · ${o.number} · ${o.name || ''}`, go: `sh-event/${e.id}`, contact: o.contact_id } : { kind: 'sh_ticket', title: 'Tickets booked', text: `${e.name} · ${n} × · ${o.name || ''}`, go: `sh-event/${e.id}`, contact: o.contact_id });
    if (n) await emit(q, at, 'sh_event', o.contact_id, { event: e.id, order: o.id, status: 'Booked', hook: { event: e.name, event_when: moment(e.starts_at, h.timezone, h.lang), tickets_link: link } });
  }
  if (o.part === 'food') {
    const f = await q.one(`update sh_food f set told_at = now() where order_id = $1 and told_at is null and state not in ('Unpaid', 'Cancelled') returning *, (select slug from sh_places where id = f.place_id) as slug`, [o.id]); if (!f) return; const link = `${h.base}/menu/${f.slug}/order/${f.code}`;
    await mail('food', `${w('Your order')} ${f.no}`, [w(f.late ? 'We have your payment, but it came late. We call you about the time.' : 'Thank you. The kitchen has your order.'), '', ...list(o, h), '', sum, ...(f.late || f.kind === 'Table' ? [] : [`${w('Ready at')}: ${moment(f.ready_at, h.timezone, h.lang)}`]), '', w('Here you can see how far your order is:'), link], { use: 'order', vars: { number: String(f.no), link, text: w('Thank you. The kitchen has your order.') } });
    await notify(q, at, { kind: 'sh_food', title: 'New food order', text: `${f.no} · ${f.name} · ${show(o.total, o.currency)}`, go: 'restaurant', contact: o.contact_id }); await emit(q, at, 'sh_food', o.contact_id, { food: f.id, order: o.id, status: f.kind, hook: { order_link: link } });
  }
});
const each = async (rows: { agency_id: string; account_id: string }[], what: string, f: (x: any, at: At) => Promise<unknown>) => { for (const x of rows) try { await f(x, { agency: x.agency_id, account: x.account_id }) } catch (e) { console.error(what + ':', (e as Error).message) } };
export { each };
export async function newsRound() {
  const l = await tx(SYS, q => q.all(`select distinct agency_id, account_id, order_id from (select s.agency_id, s.account_id, s.order_id from sh_orders s join orders o on o.id = s.order_id where s.told_at is null and (s.state in ('Paid', 'Problem') or (o.on_site and s.state = 'Waiting')) union all select agency_id, account_id, order_id from sh_tickets where told_at is null and state in ('Valid', 'Missing') and order_id is not null union all select agency_id, account_id, order_id from sh_food where told_at is null and state not in ('Unpaid', 'Cancelled') and order_id is not null) x limit 300`));
  await each(l, 'order news', (x, at) => confirm(at, x.order_id));
}
/** Stock and seats that were set aside for somebody who did not pay in time. */
export async function holdRound() {
  const l = await tx(SYS, q => q.all(`select distinct agency_id, account_id, order_id from (select agency_id, account_id, order_id from sh_holds where state = 'Held' and until < now() union all select agency_id, account_id, order_id from sh_tickets where state = 'Held' and until < now()) x limit 500`));
  await each(l, 'free stock', (x, at) => tx(acc(at), async q => {
    await q.one('select 1 from orders where id = $1 for update', [x.order_id]); // a payment that arrives right now goes first or waits
    for (const h of await q.all(`update sh_holds set state = 'Free' where order_id = $1 and state = 'Held' and until < now() returning product_id, variant_id, qty`, [x.order_id])) await q.all('select sh_give($1, $2, $3)', [h.product_id, h.variant_id, h.qty]);
    for (const h of await q.all(`update sh_tickets set state = 'Free' where order_id is not distinct from $1 and state = 'Held' and until < now() returning seat_id`, [x.order_id])) await q.all('select sh_stand($1, 1)', [h.seat_id]);
  }));
}
export const CART_SUBJECT = 'You left something in your cart', CART_TEXT = 'Hello {{first_name}},\n\nthese things are still in your cart:\n\n{{items}}\n\nHere you can go on:\n{{link}}\n\n{{business}}';
const put = (s: string, v: Record<string, string>) => s.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => v[k] ?? '');
/** Carts with an email address that nobody touched for an hour count as left. The ready-made message goes out once, when the shop wants it. */
export async function cartRound() {
  const live = `join sh_stores s on s.id = c.store_id and s.deleted_at is null and s.is_on join accounts a on a.id = c.account_id and a.status = 'Active'`;
  await each(await tx(SYS, q => q.all(`select c.id, c.agency_id, c.account_id from sh_carts c ${live} where c.state = 'Open' and c.email is not null and jsonb_array_length(c.lines) > 0 and c.updated_at < now() - interval '1 hour' limit 300`)), 'carts', (x, at) => tx(acc(at), async q => {
    const c = await q.one(`update sh_carts c set state = 'Left', left_at = coalesce(left_at, now()) where id = $1 and state = 'Open' and updated_at < now() - interval '1 hour' returning *, (select slug from sh_stores where id = c.store_id) as slug`, [x.id]); if (!c) return; const h = await homeOf(q, at); await emit(q, at, 'sh_cart', c.contact_id, { cart: c.id, hook: { cart_link: `${h.base}/shop/${c.slug}/cart?c=${c.code}`, cart_items: await inCart(q, c) } });
  }));
  await each(await tx(SYS, q => q.all(`select c.id, c.agency_id, c.account_id from sh_carts c ${live} where c.state = 'Left' and s.remind and c.mailed_at is null and c.left_at < now() - make_interval(hours => s.remind_hours) and c.left_at > now() - interval '14 days' limit 200`)), 'cart mails', (x, at) => tx(acc(at), q => cartMail(q, at, x.id)));
}
/** Sends the ready-made message about one cart. Says why when it cannot. */
export async function cartMail(q: Q, at: At, id: string, again = false): Promise<string> {
  const c = await q.one(`update sh_carts set mailed_at = now() where id = $1 and state = 'Left' and (mailed_at is null or $2 and mailed_at < now() - interval '1 day') returning *`, [id, again]); if (!c) return 'This cart was ordered or already got a message today'; const k = c.contact_id && await q.one('select name, no_email from contacts where id = $1 and deleted_at is null', [c.contact_id]), s = await q.one('select * from sh_stores where id = $1 and deleted_at is null', [c.store_id]), items = await inCart(q, c); if (!k || !s) return 'There is no contact for this cart any more'; if (k.no_email) return 'This contact does not want email'; if (!items) return 'Nothing in this cart is for sale any more'; const h = await homeOf(q, at), w = (x: string) => t(h.lang, x);
  const v = { first_name: /@|^\+?\d/.test(k.name) ? '' : String(k.name).split(/\s+/)[0]!, items, link: `${h.base}/shop/${s.slug}/cart?c=${c.code}`, business: s.name }; await tell(q, at, c.contact_id, 'Email', { key: `cart:${c.id}:${Date.now()}`, use: 'cart', vars: { what: items, link: v.link }, subject: put(s.remind_subject || w(CART_SUBJECT), v), text: put(s.remind_text || w(CART_TEXT), v).replace(/ ,/g, ','), auto: 'Orders' }); return 'sent';
}
const inCart = async (q: Q, c: any) => { const l = c.lines as { product: string; variant?: string; qty: number }[], p = await q.all('select p.id, p.name, v.id as vid, v.name as vname from products p left join sh_variants v on v.product_id = p.id where p.id = any($1::uuid[]) and p.deleted_at is null and p.is_on', [l.map(x => x.product)]); return l.map(x => { const r = p.find(y => y.id === x.product && (!x.variant || y.vid === x.variant)); return r ? `${x.qty} × ${r.name}${x.variant ? ` (${r.vname})` : ''}` : '' }).filter(Boolean).join('\n') };
/** Some days after sending: asks for a review. Only people who want email. */
export async function reviewRound() {
  await each(await tx(SYS, q => q.all(`select o.id, o.agency_id, o.account_id from sh_orders o join sh_stores s on s.id = o.store_id and s.reviews and s.is_on and s.review_days is not null and s.deleted_at is null where o.state = 'Sent' and o.asked_at is null and o.sent_at < now() - make_interval(days => s.review_days) and o.sent_at > now() - interval '120 days' limit 200`)), 'review mails', (x, at) => tx(acc(at), async q => {
    const o = await q.one(`update sh_orders o set asked_at = now() where id = $1 and asked_at is null returning *, (select slug from sh_stores where id = o.store_id) as slug, (select code from orders where id = o.order_id) as code`, [x.id]); if (!o?.contact_id) return; const k = await q.one('select name, no_email from contacts where id = $1 and deleted_at is null', [o.contact_id]); if (!k || k.no_email) return; const h = await homeOf(q, at), w = (s: string) => t(h.lang, s);
    await tell(q, at, o.contact_id, 'Email', { key: 'review:' + o.id, subject: `${w('How do you like it?')} ${h.name}`, auto: 'Orders', text: [hello(w, k.name), '', w('We hope you like what you ordered. Your opinion helps other people. Here you can write it:'), `${h.base}/shop/${o.slug}/order/${o.code}`, '', h.name].join('\n') });
  }));
}
export { hello };
