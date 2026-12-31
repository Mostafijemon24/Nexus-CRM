// Shops outside: the first reading, news, left carts, and what a shop must be able to take back.
import { baseHost, urlFor } from '../config.ts';
import { open, seal } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { homeOf, type At } from '../fill.ts';
import { Fail } from '../http.ts';
import { notify } from '../notify.ts';
import { room } from '../pay/plans.ts';
import { show } from '../pay/money.ts';
import { forget } from '../law/forget.ts';
import { personFor } from '../talk.ts';
import { cut, Refused } from './kind.ts';
import { TOPICS, type Door, type Kind, type SCart, type SGood, type ShopDriver, type SOrder, type SPerson } from './shop.ts';
import { shopify } from './shopify.ts';
import { woo } from './woo.ts';

export const SHOPS: Record<string, ShopDriver> = { Shopify: shopify, WooCommerce: woo };
const SYS = { scope: 'system' } as const, acc = (at: At) => ({ scope: 'account', ...at }) as const, STEPS: Kind[] = ['goods', 'people', 'orders', 'carts'], NEW = 48 * 3600_000;
export type Shop = { id: string; agency_id: string; account_id: string; kind: string; domain: string; name: string; currency: string; cart_after: number; make_contacts: boolean; app: string | null; secret_enc: string; state: string; step: string | null; page: string | null; seen: number; since: Date; read_at: Date | null; hooks_at: Date | null };
const at = (s: { agency_id: string; account_id: string }) => ({ agency: s.agency_id, account: s.account_id });
export const shopRow = (q: Q, id: string) => q.one<Shop>(`select s.*, d.app, d.secret_enc, d.state, d.step, d.page, d.seen, d.since, d.read_at, d.hooks_at from bk_shops s join bk_doors d on d.shop_id = s.id where s.id = $1`, [id]);
export const sealed = (id: string, secret: any) => seal(JSON.stringify(secret), 'shop:' + id), unsealed = (s: { id: string; secret_enc: string }) => JSON.parse(open(s.secret_enc, 'shop:' + s.id));
export const doorOf = (s: Shop): Door => { const secret = unsealed(s); return { base: secret.base || s.domain, secret, app: s.app, currency: s.currency, save: async x => { await tx(acc(at(s)), q => q.all('update bk_doors set secret_enc = $2 where shop_id = $1', [s.id, sealed(s.id, x)])) } } };
/** Where this shop sends its news. Shops of our own app at Shopify share one address, because Shopify allows only one for its privacy news. */
export const hookOf = (s: { id: string; kind: string; app: string | null }) => `${urlFor(baseHost)}/hooks/books/${s.kind === 'Shopify' && s.app ? 'shopify/' + s.app : 'shop/' + s.id}`;
/** Keeps a new way into a shop. The same shop again gets its old place back, with everything that was read before. */
export async function keepShop(where: At, kind: string, secret: any, app: string | null, base: string) {
  const c = await SHOPS[kind]!.check({ base, secret, app, currency: 'USD', save: async x => { Object.assign(secret, x) } }), domain = kind === 'Shopify' ? c.domain || base : base.replace(/^https?:\/\//, '');
  return await tx(acc(where), async q => {
    const s = (await q.one(`insert into bk_shops (agency_id, account_id, kind, domain, name, currency) values ($1, $2, $3, $4, $5, $6) on conflict (account_id, kind, domain) do update set currency = excluded.currency returning id, name`, [where.agency, where.account, kind, domain, c.name || domain, c.currency]))!;
    await q.all(`insert into bk_doors (shop_id, agency_id, account_id, app, secret_enc, step) values ($1, $2, $3, $4, $5, 'goods') on conflict (shop_id) do update set app = excluded.app, secret_enc = excluded.secret_enc, state = 'Importing', step = 'goods', page = null, seen = 0, hooks_at = null, error = null, tries = 0, poll_at = now(), since = now()`, [s.id, where.agency, where.account, app, sealed(s.id, { ...secret, base })]); return { id: s.id as string, name: s.name as string };
  });
}

/* ---- Keeping what a shop says ---- */
type Who = { person: string | null; name: string; email: string | null; phone: string | null; agreed?: boolean | null };
/** The contact behind a customer of the shop: known already, found by address or number, or new. */
async function contactOf(q: Q, s: Shop, w: Who): Promise<string | null> {
  const there = w.person || (w.email ? 'guest:' + w.email : w.phone ? 'guest:' + w.phone.replace(/\D/g, '') : null); if (!there) return null; await q.all('select pg_advisory_xact_lock(hashtext($1))', [`bk:${s.id}:${there}`]);
  const had = await q.one('select p.contact_id, c.deleted_at from bk_people p left join contacts c on c.id = p.contact_id where p.shop_id = $1 and p.there = $2', [s.id, there]); let id: string | null = had?.contact_id && !had.deleted_at ? had.contact_id : null, made = false;
  if (!id && (w.email || w.phone)) {
    const o = { source: s.kind, name: w.name }, find = async (make: boolean) => await personFor(q, at(s), { ...(w.email ? { email: w.email } : { phone: w.phone! }), ...o, make }); id = await find(false); const said = !id && !!w.email && !!w.phone; if (said) id = await personFor(q, at(s), { phone: w.phone!, ...o, make: false });
    if (!id && s.make_contacts) { try { await room(q, s.agency_id, s.account_id, 'contacts') } catch (e) { if (e instanceof Fail) return null; throw e } id = await find(true); made = true }
    if (id) await q.all(`update contacts set phone = coalesce(phone, $2), email_said = case when $4 and email is null then lower($3) else email_said end, email = coalesce(email, $3) where id = $1 and (phone is null and $2::text is not null or email is null and $3::text is not null and not exists (select 1 from contacts x where x.deleted_at is null and lower(x.email) = $3))`, [id, w.phone, w.email, said && !made]);
  }
  await q.all(`insert into bk_people (agency_id, account_id, shop_id, there, contact_id, made, agreed) values ($1, $2, $3, $4, $5, $6, $7) on conflict (shop_id, there) do update set contact_id = excluded.contact_id, made = bk_people.made or excluded.made, agreed = coalesce(excluded.agreed, bk_people.agreed), updated_at = now()`, [s.agency_id, s.account_id, s.id, there, id, made, w.agreed ?? null]);
  if (id && w.agreed === false) await q.all('update contacts set no_email = true where id = $1 and not no_email', [id]); return id; // They said no in the shop, so it is a no here too.
}
const say = (l: { qty: number; name: string }[]) => l.map(x => x.qty > 1 ? `${x.qty} × ${x.name}` : x.name).join(', ').slice(0, 600);
/** What texts can use, and what a start can be narrowed down by. */
const told = async (q: Q, s: Shop, o: any, more: object = {}) => ({ shop: s.id, amount: Number(o.total), currency: o.currency, hook: { shop: s.name, order_number: o.number || '', order_total: show(Number(o.total), o.currency, (await homeOf(q, at(s))).lang), order_items: say(o.items || []), order_link: o.url || '', ...more } });
const emit = (q: Q, s: Shop, kind: string, contact: string | null, data: object) => q.all('select emit($1, $2, $3, $4, $5)', [s.agency_id, s.account_id, kind, contact, data]);
export async function putOrder(q: Q, s: Shop, o: SOrder & { cart?: SCart }, live: boolean) {
  const was = await q.one('select * from bk_orders where shop_id = $1 and there = $2 for update', [s.id, o.there]); if (o.unpaid && !was) { if (o.cart) await putCart(q, s, o.cart); return null }
  if (was && Date.parse(o.changed) < was.changed_at.getTime()) return was.id as string; const contact = await contactOf(q, s, o), J = JSON.stringify;
  const r = (await q.one(`insert into bk_orders (agency_id, account_id, shop_id, there, person, contact_id, name, email, phone, number, currency, total, tax, shipping, discount, refunded, items, money, goods, tracking, came, test, url, placed_at, sent_at, changed_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)
    on conflict (shop_id, there) do update set person = excluded.person, contact_id = coalesce(excluded.contact_id, bk_orders.contact_id), name = excluded.name, email = excluded.email, phone = excluded.phone, total = excluded.total, tax = excluded.tax, shipping = excluded.shipping, discount = excluded.discount, refunded = excluded.refunded, items = excluded.items, money = excluded.money, goods = excluded.goods, tracking = excluded.tracking, came = excluded.came, url = excluded.url, sent_at = excluded.sent_at, changed_at = excluded.changed_at returning *`,
    [s.agency_id, s.account_id, s.id, o.there, o.person, contact, cut(o.name, 160) || null, o.email, o.phone, o.number, o.currency, o.total, o.tax, o.shipping, o.discount, o.refunded, J(o.items), o.money, o.goods, J(o.tracking), J(o.came), o.test, o.url, o.placed, o.sent, o.changed]))!;
  await q.all(`update bk_carts set state = 'Bought' where shop_id = $1 and state <> 'Bought' and (there = $2 or ((contact_id = $3 or email = $4) and started_at <= $5::timestamptz + interval '5 minutes'))`, [s.id, o.there, contact, o.email, o.placed]);
  const fresh = (t: string | Date | null) => !!t && new Date(t).getTime() > Math.max(s.since.getTime() - 60_000, Date.now() - NEW), news = live && !o.test, t = o.tracking[0];
  if (news && !was && fresh(o.placed) && o.money !== 'Cancelled') await emit(q, s, 'bk_order', contact, { order: r.id, ...await told(q, s, r) });
  if (news && o.goods === 'Sent' && was?.goods !== 'Sent' && fresh(o.sent || o.changed)) await emit(q, s, 'bk_sent', contact, { order: r.id, ...await told(q, s, r, { tracking: t?.no || '', tracking_link: t?.url || '', carrier: t?.by || '' }) });
  for (const x of o.refunds) if (await q.one('insert into bk_refunds (agency_id, account_id, order_id, there, amount, reason, at) values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing returning id', [s.agency_id, s.account_id, r.id, x.there, x.amount, x.reason, x.at]) && news && fresh(x.at)) await emit(q, s, 'bk_refund', contact, { order: r.id, ...await told(q, s, r, { refund: show(x.amount, o.currency, (await homeOf(q, at(s))).lang) }) });
  return r.id as string;
}
export async function putCart(q: Q, s: Shop, c: SCart) {
  const was = await q.one('select state, changed_at from bk_carts where shop_id = $1 and there = $2 for update', [s.id, c.there]); if (was?.state === 'Bought' && !c.bought) return; const contact = await contactOf(q, s, c);
  await q.all(`insert into bk_carts (agency_id, account_id, shop_id, there, person, contact_id, name, email, phone, currency, total, items, url, state, started_at, changed_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) on conflict (shop_id, there) do update set person = excluded.person, contact_id = coalesce(excluded.contact_id, bk_carts.contact_id), name = excluded.name, email = excluded.email, phone = excluded.phone, total = excluded.total, items = excluded.items, url = excluded.url, state = case when excluded.state = 'Bought' then 'Bought' else bk_carts.state end, changed_at = excluded.changed_at`, [s.agency_id, s.account_id, s.id, c.there, c.person, contact, cut(c.name, 160) || null, c.email, c.phone, c.currency, c.total, JSON.stringify(c.items), c.url, c.bought ? 'Bought' : 'Open', c.started, c.changed]);
}
const putGood = (q: Q, s: Shop, g: SGood) => q.all(`insert into bk_goods (agency_id, account_id, shop_id, there, name, sku, price, currency, state, url, picture, stock) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) on conflict (shop_id, there) do update set name = excluded.name, sku = excluded.sku, price = excluded.price, currency = excluded.currency, state = excluded.state, url = excluded.url, picture = excluded.picture, stock = excluded.stock, updated_at = now()`, [s.agency_id, s.account_id, s.id, g.there, g.name || '–', g.sku, g.price, g.currency, g.state, g.url, g.picture, g.stock]);
const putPerson = async (q: Q, s: Shop, p: SPerson) => { await contactOf(q, s, { person: p.there, name: p.name, email: p.email, phone: p.phone, agreed: p.agreed }); await q.all('update bk_people set orders = $3, spent = $4 where shop_id = $1 and there = $2', [s.id, p.there, p.orders, p.spent]) };
async function put(s: Shop, kind: Kind, rows: any[], live: boolean) { for (const x of rows) await tx(acc(at(s)), async q => { if (!live) await q.all(`select set_config('app.quiet', 'on', true)`); if (kind === 'goods') await putGood(q, s, x); else if (kind === 'people') await putPerson(q, s, x); else if (kind === 'orders') await putOrder(q, s, x, live); else await putCart(q, s, x) }) }

/* ---- Rounds ---- */
/** One round for one shop: the next pages of the first reading, or what is new since the last look. */
export async function readShop(id: string, pages = 8): Promise<void> {
  const s = await tx(SYS, async q => await q.one(`update bk_doors set busy_until = now() + interval '5 minutes' where shop_id = $1 and state in ('Importing', 'On') and (busy_until is null or busy_until < now()) returning shop_id`, [id]) && await q.one<Shop>(`select s.*, d.app, d.secret_enc, d.state, d.step, d.page, d.seen, d.since, d.read_at, d.hooks_at from bk_doors d join lateral (select * from bk_shops where id = d.shop_id) s on true where d.shop_id = $1`, [id])); if (!s) return;
  const S = acc(at(s)), D = SHOPS[s.kind]!, d = doorOf(s), save = (sql: string, v: unknown[] = []) => tx(S, q => q.all(`update bk_doors set ${sql} where shop_id = $1`, [s.id, ...v])); let soft: string | null = null;
  const reading = async (kind: Kind, from: string | null, since: Date | null) => { try { const p = await D.page(d, kind, from, since); if (p.soft) soft = p.soft; return p } catch (e: any) { if (e instanceof Refused && !e.again && s.kind === 'Shopify') { soft = e.message; return { rows: [], next: null } } throw e } };
  try {
    if (!s.hooks_at || s.hooks_at.getTime() < Date.now() - 86400_000) { let bad: string | null = null; if (s.kind === 'WooCommerce' || s.app || d.secret.secret) try { await D.hooks(d, hookOf(s)); await save('hooks_at = now()') } catch (e: any) { if (e.login || (e.again && s.kind === 'Shopify')) throw e; bad = `The shop cannot tell us at once, so we look every 15 minutes. ${e.message}` } if (bad) soft = bad }
    if (s.state === 'Importing') {
      let step = (s.step || 'goods') as Kind, page = s.page, seen = s.seen;
      for (let n = 0; n < pages; n++) {
        if (step === 'goods' && !page) await save('read_at = now()'); const p = await reading(step, page, null); await put(s, step, p.rows, false); seen += p.rows.length; page = p.next; if (!page) { const next = STEPS[STEPS.indexOf(step) + 1]; if (!next) { await save(`state = 'On', step = null, page = null, seen = $2, error = $3, tries = 0, poll_at = now()`, [seen, soft]); return } step = next } await save(`step = $2, page = $3, seen = $4, busy_until = now() + interval '5 minutes'`, [step, page, seen]);
      } await save('error = $2, tries = 0, poll_at = now()', [soft]); return;
    }
    const from = new Date(), since = new Date((s.read_at || s.since).getTime() - 300_000); for (const kind of STEPS) { let page: string | null = null; do { const p: { rows: any[]; next: string | null } = await reading(kind, page, since); await put(s, kind, p.rows, true); page = p.next; await save(`busy_until = now() + interval '5 minutes'`) } while (page) }
    await save(`read_at = $2, error = $3, tries = 0, poll_at = now() + interval '15 minutes'`, [from, soft]);
  } catch (e: any) {
    if (!(e instanceof Refused)) console.error('shop:', e); const login = e instanceof Refused && e.login, why = e instanceof Refused || e?.name === 'OutError' || e?.constructor?.name === 'OutError' ? e.message : 'Something went wrong here';
    await tx(S, async q => { const x = (await q.one(`update bk_doors set error = $2, tries = tries + 1, poll_at = now() + $3::int * interval '1 second' where shop_id = $1 returning tries`, [s.id, cut(why, 400), e.wait || 300]))!; if (login || x.tries >= 5) if (await q.one(`update bk_doors set told_at = now() where shop_id = $1 and (told_at is null or told_at < now() - interval '1 day') returning 1`, [s.id])) await notify(q, at(s), { kind: 'bk_shop', title: 'A shop cannot be read', text: `${s.name}: ${why}`, go: 'books' }) });
  } finally { await save('busy_until = null') }
}
/** News that shops sent: each one says what changed, and that is read again from the shop itself. */
export async function callRound() {
  const l = await tx(SYS, q => q.all(`update bk_calls set tries = tries + 1, next_at = now() + least(tries + 1, 60) * interval '2 minutes' where id in (select id from bk_calls where done_at is null and next_at <= now() order by at limit 100 for update skip locked) returning *`)); const done = new Map<string, Promise<unknown>>();
  const one = async (c: any) => {
    const S = acc(at(c)), end = (why: string | null): Promise<unknown> => tx(S, q => q.all('update bk_calls set done_at = now(), body = null, why = $2 where id = $1', [c.id, why]));
    try {
      const s = await tx(S, q => shopRow(q, c.shop_id)); const [root, what] = String(c.topic).split(/[/.]/), kind = TOPICS.find(([k]) => k === root)?.[1]; if (PRIVACY.includes(c.topic)) { await tx(S, q => privacy(q, c)); return await end(null) } if (!s || !kind || s.state === 'Lost') return await end(null);
      if (what === 'delete' || what === 'deleted') { await tx(S, q => q.all(kind === 'orders' ? 'delete from bk_orders where shop_id = $1 and there = $2' : kind === 'goods' ? 'delete from bk_goods where shop_id = $1 and there = $2' : 'delete from bk_people where shop_id = $1 and there = $2', [s.id, c.there])); return await end(null) }
      const x = await SHOPS[s.kind]!.one(doorOf(s), kind, c.there); if (x) await put(s, kind, [x], true); await end(null);
    } catch (e: any) { if (!(e instanceof Refused)) console.error('shop news:', e); if (c.tries >= 12 || (e instanceof Refused && !e.again)) await end(cut(e.message, 300)) }
  };
  for (const c of l) done.set(c.shop_id, (done.get(c.shop_id) || Promise.resolve()).then(() => one(c))); await Promise.all(done.values()); return l.length;
}
export async function shopRound() { const l = await tx(SYS, q => q.all(`select shop_id from bk_doors where state in ('Importing', 'On') and poll_at <= now() and (busy_until is null or busy_until < now()) and may(account_id, 'money') order by poll_at limit 40`)); for (let i = 0; i < l.length; i += 4) await Promise.all(l.slice(i, i + 4).map(x => readShop(x.shop_id).catch(e => console.error('shop:', e.message)))) }
/** A cart counts as left when nothing happened in it for a while. Each one starts an automation once. */
export async function leftRound() {
  const l = await tx(SYS, q => q.all(`select c.id, c.agency_id, c.account_id, c.shop_id from bk_carts c join bk_shops s on s.id = c.shop_id where c.state = 'Open' and c.changed_at < now() - s.cart_after * interval '1 minute' limit 300`));
  for (const x of l) await tx(acc(at(x)), async q => { const c = await q.one(`update bk_carts c set state = 'Left', left_at = now() where id = $1 and state = 'Open' returning *`, [x.id]), s = c && await q.one<Shop>(`select s.*, coalesce(d.since, s.created_at) as since from bk_shops s left join bk_doors d on d.shop_id = s.id where s.id = $1`, [x.shop_id]); if (!c || !s || !c.contact_id) return; if (await q.one('select 1 from bk_orders where contact_id = $1 and placed_at > $2 limit 1', [c.contact_id, c.started_at])) return void await q.all(`update bk_carts set state = 'Bought' where id = $1`, [c.id]); if (c.changed_at.getTime() < Math.max(s.since.getTime() - 60_000, Date.now() - NEW)) return; const { hook, ...d } = await told(q, s, c); await emit(q, s, 'bk_cart', c.contact_id, { cart: c.id, ...d, hook: { shop: hook.shop, cart_items: hook.order_items, cart_total: hook.order_total, cart_link: c.url || '' } }) });
  return l.length;
}
export const shopTidy = () => tx(SYS, async q => { await q.all(`delete from bk_calls where done_at < now() - interval '14 days'`); await q.all(`delete from bk_carts where changed_at < now() - interval '180 days'`) });

/* ---- What Shopify asks every app to do ---- */
export const PRIVACY = ['customers/data_request', 'customers/redact', 'shop/redact'];
const in30 = () => new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);
/** Takes a person of a shop out. A contact who came only from the shop goes completely; one the business knows otherwise stays, without what the shop had told. */
async function without(q: Q, shop: string, there: string[], orders: string[], all = false) {
  const p = await q.all(`select id, contact_id, made from bk_people where shop_id = $1 and ($3 or there = any($2))`, [shop, there, all]), gone: string[] = [], stay: string[] = [];
  await q.all(all ? 'delete from bk_orders where shop_id = $1' : `update bk_orders set person = null, contact_id = null, name = null, email = null, phone = null, tracking = '[]', url = null, came = '{}' where shop_id = $1 and (person = any($2) or there = any($3) or 'guest:' || email = any($2))`, all ? [shop] : [shop, there, orders]); await q.all(`delete from bk_carts where shop_id = $1 and ($3 or person = any($2) or 'guest:' || email = any($2))`, [shop, there, all]); await q.all('delete from bk_people where id = any($1)', [p.map(x => x.id)]);
  for (const x of p) { if (!x.contact_id) continue; const other = !x.made || await q.one(`select 1 where exists (select 1 from messages where contact_id = $1) or exists (select 1 from payments where contact_id = $1) or exists (select 1 from invoices where contact_id = $1) or exists (select 1 from deals where contact_id = $1) or exists (select 1 from appointments where contact_id = $1) or exists (select 1 from form_entries where contact_id = $1) or exists (select 1 from orders where contact_id = $1) or exists (select 1 from bk_people where contact_id = $1) or exists (select 1 from notes where contact_id = $1 and user_id is not null)`, [x.contact_id]); if (other) stay.push(x.contact_id); else { await forget(q, x.contact_id); gone.push(x.contact_id) } } return { gone, stay };
}
async function privacy(q: Q, c: any) {
  const s = await q.one('select * from bk_shops where id = $1', [c.shop_id]); if (!s) return; const b = c.body || {}, k = b.customer || {}, mail = String(k.email || '').trim().toLowerCase(), there = [k.id && String(k.id), mail && 'guest:' + mail, k.phone && 'guest:' + String(k.phone).replace(/\D/g, '')].filter(Boolean) as string[], place = at(s);
  if (c.topic === 'shop/redact') { const x = await without(q, s.id, [], [], true); await q.all('delete from bk_shops where id = $1', [s.id]); await notify(q, place, { kind: 'bk_shop', title: 'A shop was deleted after a request from Shopify', text: `${s.name}: ${x.gone.length} contacts deleted, ${x.stay.length} kept because you know them otherwise`, go: 'books' }); return }
  const who = await q.one(`select c.id, c.name from bk_people p join contacts c on c.id = p.contact_id where p.shop_id = $1 and p.there = any($2) limit 1`, [s.id, there]) || (mail ? await q.one('select id, name from contacts where lower(email) = $1 and deleted_at is null limit 1', [mail]) : null);
  const ask = (kind: string, name: string, contact: string | null, done: boolean, note: string) => q.all(`insert into rp_requests (agency_id, account_id, contact_id, person, kind, note, due_on, status, done_at) values ($1, $2, $3, $4, $5, $6, $7, $8, case when $8 = 'Done' then now() end)`, [s.agency_id, s.account_id, contact, name, kind, note, in30(), done ? 'Done' : 'Open']);
  if (c.topic === 'customers/data_request') { if (!who) return; await ask('Copy', who.name, who.id, false, `Asked for through ${s.name} (Shopify). Send the copy to the owner of the shop.`); await notify(q, place, { kind: 'bk_shop', title: 'A customer of your shop asks for their data', text: who.name, go: 'set-compliance' }); return }
  const x = await without(q, s.id, there, (b.orders_to_redact || []).map(String)); if (!x.gone.length && !x.stay.length) return; await ask('Deletion', x.stay.length && who ? who.name : 'Deleted person', x.stay[0] || null, !x.stay.length, `Asked for through ${s.name} (Shopify). ${x.stay.length ? 'What came from the shop is deleted. The contact is still here, because you know this person otherwise.' : 'Everything is deleted.'}`); if (x.stay.length) await notify(q, place, { kind: 'bk_shop', title: 'A customer of your shop wants to be deleted', text: who?.name || '', go: 'set-compliance' });
}
