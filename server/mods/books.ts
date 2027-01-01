// Accounting (QuickBooks Online, Xero) and shops outside (Shopify, WooCommerce).
import type { Q } from '../db.ts';
import { draw } from '../draw.ts';
import { appKeysId } from '../books/keys.ts';
import { service } from '../connections.ts';
import { homeOf } from '../fill.ts';
import { FACTS } from '../flows.ts';
import { good } from '../out.ts';
import { day, show } from '../pay/money.ts';
import { register } from '../registry.ts';
import desk from '../books/desk.ts';
import hooks from '../books/hooks.ts';
import { booksRound, booksTidy } from '../books/ledger.ts';
import { qbUrl } from '../books/quickbooks.ts';
import { backOk, swap, SCOPES } from '../books/shopify.ts';
import { callRound, keepShop, leftRound, shopRound, shopTidy } from '../books/shops.ts';

const contact = { contact_id: { to: 'contacts' } }, need = (to: string) => ({ to, need: true as const }), shop = { shop_id: need('bk_shops') };
const fits = (n: any, d: any) => (!n.shop || n.shop === d.shop) && (!n.min || draw.mout(d.amount, d.currency) >= Number(n.min));
register({
  parts: { 'Orders of other shops': ['bk_shops', 'bk_people', 'bk_goods', 'bk_orders', 'bk_refunds', 'bk_carts'] },
  // The ways into shops are logins. What was sent to an accounting program belongs to the company there: in another account it would be sent to nobody or twice. In the same account it stays where it is.
  skip: ['bk_doors', 'bk_calls', 'bk_books', 'bk_links', 'bk_jobs', 'bk_news'],
  links: { bk_people: { ...shop, ...contact }, bk_goods: shop, bk_orders: { ...shop, ...contact }, bk_refunds: { order_id: need('bk_orders') }, bk_carts: { ...shop, ...contact } },
  named: ['bk_shops'],
  paths: [[/^books(\/|$)/, 'money']],
  starts: ['bk_order', 'bk_sent', 'bk_refund', 'bk_cart'], about: { bk_order: 'order', bk_sent: 'order', bk_refund: 'order', bk_cart: 'cart' }, fits: { bk_order: fits, bk_sent: fits, bk_refund: fits, bk_cart: fits },
  notices: { bk_books: 'Something could not be sent to the accounting program', bk_shop: 'News about a connected shop' },
  rounds: { bk_books: booksRound, bk_shops: shopRound, bk_calls: callRound, bk_carts: leftRound }, hourly: { bk_books: booksTidy, bk_shops: shopTidy },
  cards: {
    bk_shop: async (q: Q, at, c) => {
      const l = await q.all(`select o.id, o.number, o.total, o.currency, o.money, o.goods, o.placed_at, s.name from bk_orders o join bk_shops s on s.id = o.shop_id where o.contact_id = $1 order by o.placed_at desc limit 5`, [c]), k = await q.all(`select k.total, k.currency, k.items, s.name from bk_carts k join bk_shops s on s.id = k.shop_id where k.contact_id = $1 and k.state = 'Left' and k.changed_at > now() - interval '30 days' order by k.changed_at desc limit 2`, [c]); if (!l.length && !k.length) return null; const h = await homeOf(q, at);
      return { title: 'Orders in connected shops', icon: 'shopping-bag', go: 'books', rows: [...k.map(x => ({ text: (x.items as any[]).map(i => i.name).join(', ').slice(0, 120) || '–', note: `${x.name} · ${show(x.total, x.currency, h.lang)}`, state: 'Left cart' })), ...l.map(x => ({ text: x.number, note: `${x.name} · ${show(x.total, x.currency, h.lang)} · ${day(x.placed_at, h.lang)}`, state: ['Paid', 'Open'].includes(x.money) && x.goods !== 'To send' ? x.goods : x.money === 'Open' ? 'Not paid' : x.money, go: 'books/order/' + x.id }))] };
    },
  },
}, async app => { await app.register(async a => desk(a)); await app.register(async a => hooks(a)) });

const yes = (x: unknown) => [x ? 'yes' : 'no'], mine = `from bk_orders where contact_id = $1 and not test and money <> 'Cancelled'`;
Object.assign(FACTS, {
  shop_bought: async c => (await c.q.all(`select distinct i->>'name' as n from bk_orders o cross join lateral jsonb_array_elements(o.items) i where o.contact_id = $1 and not o.test and o.money <> 'Cancelled' limit 500`, [c.r.contact_id])).map(x => String(x.n)),
  shop_orders: async c => [String((await c.q.one(`select greatest((select count(*) ${mine}), (select coalesce(sum(orders), 0) from bk_people where contact_id = $1))::int as n`, [c.r.contact_id]))!.n)],
  shop_spent: async c => { const l = await c.q.all(`select currency, sum(total - refunded)::bigint as n ${mine} and money <> 'Open' group by 1 order by 2 desc limit 1`, [c.r.contact_id]); return [String(l[0] ? draw.mout(l[0].n, l[0].currency) : 0)] },
  shop_days: async c => { const x = (await c.q.one(`select floor(extract(epoch from now() - max(placed_at)) / 86400)::int as n ${mine}`, [c.r.contact_id]))!.n; return x == null ? [] : [String(x)] },
  shop_cart: async c => yes(await c.q.one(`select 1 from bk_carts where contact_id = $1 and state = 'Left' and changed_at > now() - interval '30 days'`, [c.r.contact_id])),
} satisfies typeof FACTS);

service('quickbooks', { name: 'QuickBooks Online', about: 'Invoices, payments and customers go to your books by themselves.', icon: 'book-open', hidden: true, oauth: { provider: 'quickbooks', scope: 'com.intuit.quickbooks.accounting' },
  approval: 'Intuit gives out production keys only after the agency has answered its app assessment questionnaire. Until then only test companies can be connected.',
  conf: (b, x) => { const realm = b.get('realmId') || ''; if (!/^\d{5,30}$/.test(realm)) throw new Error('QuickBooks did not say which company this is. Start again.'); return { realm, sandbox: x.env === 'sandbox' } },
  check: async u => { const r = good(await u.call(qbUrl(u.config.realm, !!u.config.sandbox, 'query', { query: 'select * from CompanyInfo' }), { headers: { accept: 'application/json' } }), 'QuickBooks did not accept the sign-in'); return { label: String(r?.QueryResponse?.CompanyInfo?.[0]?.CompanyName || u.config.realm) } } });
service('xero', { name: 'Xero', about: 'Invoices, payments and customers go to your books by themselves.', icon: 'book-open', hidden: true, oauth: { provider: 'xero', scope: 'offline_access accounting.contacts accounting.invoices accounting.payments accounting.settings accounting.attachments' },
  approval: 'Xero limits how many companies an app may connect until the app is certified. How many depends on the plan of the agency at Xero.',
  check: async u => { const l = (good(await u.call('https://api.xero.com/Connections', { headers: { accept: 'application/json' } }), 'Xero did not accept the sign-in') as any[]).filter(x => x.tenantType === 'ORGANISATION'); if (!l.length) throw new Error('No Xero organization was chosen. Start again and choose one.'); return { label: l.map(x => x.tenantName).sort().join(', ').slice(0, 120), config: { tenants: l.map(x => ({ id: x.tenantId, name: x.tenantName, link: x.id })) } } } });
service('shopify', { name: 'Shopify', about: 'Orders, customers and left carts of a Shopify shop.', icon: 'shopping-bag', hidden: true, oauth: { provider: 'shopify', scope: SCOPES },
  approval: 'Shopify protects data about customers. The agency has to ask for access to it in the settings of its app before names and email addresses arrive.',
  login: async (at, b, st) => { const k = await appKeysId(at, 'shopify'); if (!k) throw new Error('The keys for this provider are missing'); if (b.get('shop') !== st.shop || !backOk(b.toString(), k.secret)) throw new Error('This answer was not signed by Shopify. Start again.'); return { ...await swap(st.shop, k, b.get('code') || ''), app: k.key } },
  done: async (at, login, _by, st) => { const { app, ...x } = login as any, s = await keepShop({ agency: at.agency, account: at.account! }, 'Shopify', { mode: 'oauth', ...x }, app, st.shop); return { label: s.name } } });
