// Shopify, GraphQL Admin API. Queries checked against Shopify's own schema of this version (package @shopify/dev-mcp); sign-in and signatures as in github.com/Shopify/shopify-app-js.
import { createHmac } from 'node:crypto';
import { open, same } from '../crypto.ts';
import { tx } from '../db.ts';
import { out } from '../out.ts';
import { Refused, small } from './kind.ts';
import { line, mailOf, telOf, type Door, type Kind, type Page, type SCart, type SGood, type SOrder, type SPerson, type ShopDriver } from './shop.ts';

export const VERSION = '2026-10', SCOPES = 'read_customers,read_orders,read_products,read_fulfillments';
export const shopOf = (s: unknown) => { let v = String(s || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, ''); if (/^[a-z0-9][a-z0-9-]*$/.test(v)) v += '.myshopify.com'; return /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(v) ? v : null };
export const authUrl = (shop: string, client: string, back: string, state: string) => `https://${shop}/admin/oauth/authorize?` + new URLSearchParams({ client_id: client, scope: SCOPES, redirect_uri: back, state });
/** The address people come back with is signed by Shopify: everything but the signature, in order, and not older than 90 seconds. */
export function backOk(query: string, secret: string, now = Date.now()) {
  const p = new URLSearchParams(query), h = p.get('hmac') || ''; p.delete('hmac'); p.delete('signature'); const s = [...p].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0), text = new URLSearchParams(s).toString().replace(/\+/g, '%20');
  return Math.abs(now / 1000 - Number(p.get('timestamp'))) <= 90 && same(Buffer.from(h), Buffer.from(createHmac('sha256', secret).update(text).digest('hex')));
}
const token = async (shop: string, body: Record<string, string>) => { const r = await out(`https://${shop}/admin/oauth/access_token`, { json: body, headers: { accept: 'application/json' } }); if (!r.ok || !r.json?.access_token) throw new Refused(r.status === 429 || r.status >= 500 ? 'Shopify did not answer. It is tried again.' : 'Shopify did not accept the sign-in. Connect the shop again.', { again: true, wait: r.status >= 500 || r.status === 429 ? 60 : 3600, login: r.status < 500 && r.status !== 429 }); const j = r.json; return { access: j.access_token as string, ...(j.refresh_token ? { refresh: j.refresh_token as string } : {}), until: j.expires_in ? Date.now() + Number(j.expires_in) * 1000 - 60_000 : 0, scope: String(j.scope || '') } };
export const swap = (shop: string, k: { id: string; secret: string }, code: string) => token(shop, { client_id: k.id, client_secret: k.secret, code, expiring: '1' });
export const own = (shop: string, id: string, secret: string) => token(shop, { client_id: id, client_secret: secret, grant_type: 'client_credentials' });
async function access(d: Door): Promise<string> {
  const s = d.secret; if (!s.until || s.until > Date.now()) return s.access;
  if (s.mode === 'keys') Object.assign(s, await own(d.base, s.id, s.secret)); else {
    const k = await tx({ scope: 'system' }, q => q.one('select id, client_id, secret_enc from app_keys where id = $1', [d.app])); if (!k) throw new Refused('The keys for Shopify are missing', { again: true, wait: 3600, login: true });
    Object.assign(s, await token(d.base, { client_id: k.client_id, client_secret: open(k.secret_enc, 'app:' + k.id), refresh_token: s.refresh || '', grant_type: 'refresh_token' }));
  } await d.save(s); return s.access;
}
async function gql(d: Door, query: string, variables: object = {}): Promise<{ data: any; soft?: string }> {
  const r = await out(`https://${d.base}/admin/api/${VERSION}/graphql.json`, { json: { query, variables }, headers: { 'x-shopify-access-token': await access(d) } }), e: any[] = Array.isArray(r.json?.errors) ? r.json.errors : [], text = e.map(x => String(x.message)).join(' ').slice(0, 300) || (typeof r.json?.errors === 'string' ? r.json.errors : '');
  if (r.status === 401 || r.status === 403) throw new Refused('Shopify does not let us into this shop any more. Connect it again.', { again: true, wait: 3600, login: true }); if (r.status === 429 || r.status >= 500 || e.some(x => x.extensions?.code === 'THROTTLED')) throw new Refused('Shopify is busy. It is tried again.', { again: true, wait: Math.min(3600, Number(r.headers.get('retry-after')) || 10) });
  if (!r.ok || !r.json?.data || (e.length && Object.values(r.json.data).every(x => x === null))) throw new Refused(e.some(x => x.extensions?.code === 'ACCESS_DENIED') ? `Shopify has not allowed this app to read that: ${text}` : text || `Shopify refused this (${r.status})`); return { data: r.json.data, ...(e.length ? { soft: `Shopify has not allowed everything: ${text}` } : {}) };
}
const M = '{ shopMoney { amount currencyCode } }', WHO = 'id firstName lastName displayName defaultEmailAddress { emailAddress marketingState } defaultPhoneNumber { phoneNumber }';
export const QUERIES = {
  shop: '{ shop { name myshopifyDomain currencyCode } }',
  people: `query($n: Int!, $after: String, $q: String) { customers(first: $n, after: $after, query: $q, sortKey: UPDATED_AT) { nodes { ${WHO} numberOfOrders amountSpent { amount currencyCode } } pageInfo { hasNextPage endCursor } } }`,
  person: `query($id: ID!) { customer(id: $id) { ${WHO} numberOfOrders amountSpent { amount currencyCode } } }`,
  goods: `query($n: Int!, $after: String, $q: String) { products(first: $n, after: $after, query: $q, sortKey: UPDATED_AT) { nodes { id title status onlineStoreUrl totalInventory featuredMedia { preview { image { url } } } priceRangeV2 { minVariantPrice { amount currencyCode } } variants(first: 1) { nodes { sku } } } pageInfo { hasNextPage endCursor } } }`,
  good: `query($id: ID!) { product(id: $id) { id title status onlineStoreUrl totalInventory featuredMedia { preview { image { url } } } priceRangeV2 { minVariantPrice { amount currencyCode } } variants(first: 1) { nodes { sku } } } }`,
  orders: '', order: '',
  carts: `query($n: Int!, $after: String, $q: String) { abandonedCheckouts(first: $n, after: $after, query: $q, sortKey: CREATED_AT) { nodes { id createdAt updatedAt completedAt abandonedCheckoutUrl customer { ${WHO} } totalPriceSet ${M} lineItems(first: 50) { nodes { title quantity sku originalUnitPriceSet ${M} } } } pageInfo { hasNextPage endCursor } } }`,
  hooks: '{ webhookSubscriptions(first: 100) { nodes { id topic uri } } }',
  hook: 'mutation($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) { webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) { webhookSubscription { id } userErrors { field message } } }',
  unhook: 'mutation($id: ID!) { webhookSubscriptionDelete(id: $id) { deletedWebhookSubscriptionId userErrors { field message } } }',
};
const ORDER = `id name email phone createdAt processedAt updatedAt cancelledAt test displayFinancialStatus displayFulfillmentStatus statusPageUrl totalPriceSet ${M} totalTaxSet ${M} totalShippingPriceSet ${M} totalDiscountsSet ${M} totalRefundedSet ${M} customer { ${WHO} } customerJourneySummary { lastVisit { source utmParameters { source medium campaign } } } lineItems(first: 50) { nodes { name quantity sku originalUnitPriceSet ${M} } } refunds(first: 20) { id createdAt note totalRefundedSet ${M} } fulfillments(first: 10) { createdAt status trackingInfo(first: 5) { company number url } }`;
QUERIES.orders = `query($n: Int!, $after: String, $q: String) { orders(first: $n, after: $after, query: $q, sortKey: UPDATED_AT) { nodes { ${ORDER} } pageInfo { hasNextPage endCursor } } }`; QUERIES.order = `query($id: ID!) { order(id: $id) { ${ORDER} } }`;
const num = (g: unknown) => String(g || '').split('/').pop()!.split('?')[0]!, money = (x: any) => small(x?.shopMoney?.amount, x?.shopMoney?.currencyCode || 'USD');
const who = (c: any) => ({ person: c ? num(c.id) : null, name: line(c?.displayName || [c?.firstName, c?.lastName].filter(Boolean).join(' '), 160), email: mailOf(c?.defaultEmailAddress?.emailAddress), phone: telOf(c?.defaultPhoneNumber?.phoneNumber), agreed: c?.defaultEmailAddress?.marketingState === 'SUBSCRIBED' ? true : c?.defaultEmailAddress?.marketingState === 'UNSUBSCRIBED' ? false : null });
const person = (c: any): SPerson => { const { person, ...w } = who(c); return { there: person!, ...w, orders: Number(c.numberOfOrders) || 0, spent: small(c.amountSpent?.amount, c.amountSpent?.currencyCode || 'USD') } };
const good = (p: any): SGood => { const v = p.priceRangeV2?.minVariantPrice; return { there: num(p.id), name: line(p.title), sku: p.variants?.nodes?.[0]?.sku || null, price: v ? small(v.amount, v.currencyCode) : null, currency: v?.currencyCode || 'USD', state: ({ ACTIVE: 'Active', DRAFT: 'Draft', ARCHIVED: 'Archived', UNLISTED: 'Hidden' } as any)[p.status] || '', url: p.onlineStoreUrl || null, picture: p.featuredMedia?.preview?.image?.url || null, stock: p.totalInventory ?? null } };
const order = (o: any): SOrder => {
  const w = who(o.customer), u = o.customerJourneySummary?.lastVisit, f = (o.fulfillments || []).filter((x: any) => x.status !== 'CANCELLED'), s = o.displayFinancialStatus, k = o.displayFulfillmentStatus, currency = o.totalPriceSet?.shopMoney?.currencyCode || 'USD';
  return { there: num(o.id), person: w.person, name: w.name || line(o.email), email: mailOf(o.email) || w.email, phone: telOf(o.phone) || w.phone, agreed: w.agreed, number: line(o.name, 60), currency, total: money(o.totalPriceSet), tax: money(o.totalTaxSet), shipping: money(o.totalShippingPriceSet), discount: money(o.totalDiscountsSet), refunded: money(o.totalRefundedSet), items: (o.lineItems?.nodes || []).map((x: any) => ({ name: line(x.name), qty: x.quantity, price: money(x.originalUnitPriceSet), sku: x.sku || null })),
    money: s === 'REFUNDED' ? 'Refunded' : s === 'PARTIALLY_REFUNDED' ? 'Partly refunded' : o.cancelledAt || s === 'VOIDED' ? 'Cancelled' : s === 'PAID' ? 'Paid' : 'Open', goods: k === 'FULFILLED' ? 'Sent' : k === 'PARTIALLY_FULFILLED' ? 'Partly sent' : 'To send', tracking: f.flatMap((x: any) => x.trackingInfo || []).filter((t: any) => t.number || t.url).map((t: any) => ({ no: line(t.number, 80), url: t.url || null, by: t.company || null })),
    came: { ...((u?.utmParameters?.source || u?.source) ? { source: line(u.utmParameters?.source || u.source, 80) } : {}), ...(u?.utmParameters?.medium ? { medium: line(u.utmParameters.medium, 80) } : {}), ...(u?.utmParameters?.campaign ? { campaign: line(u.utmParameters.campaign, 120) } : {}) }, test: !!o.test, url: o.statusPageUrl || null, placed: o.processedAt || o.createdAt, sent: k === 'FULFILLED' ? f.map((x: any) => x.createdAt).sort().pop() || o.updatedAt : null, changed: o.updatedAt, refunds: (o.refunds || []).filter((r: any) => money(r.totalRefundedSet) > 0).map((r: any) => ({ there: num(r.id), amount: money(r.totalRefundedSet), reason: line(r.note, 300) || null, at: r.createdAt || o.updatedAt })) };
};
const cart = (c: any): SCart => { const { agreed: _, ...w } = who(c.customer); return { there: num(c.id), ...w, currency: c.totalPriceSet?.shopMoney?.currencyCode || 'USD', total: money(c.totalPriceSet), items: (c.lineItems?.nodes || []).map((x: any) => ({ name: line(x.title), qty: x.quantity, price: money(x.originalUnitPriceSet), sku: x.sku || null })), url: c.abandonedCheckoutUrl || null, started: c.createdAt, changed: c.updatedAt, bought: !!c.completedAt } };
const HOW: Record<Kind, [string, string, number, (x: any) => any, string, string]> = { goods: ['products', 'product', 50, good, 'goods', 'good'], people: ['customers', 'customer', 50, person, 'people', 'person'], orders: ['orders', 'order', 20, order, 'orders', 'order'], carts: ['abandonedCheckouts', '', 25, cart, 'carts', ''] }, GID: Record<string, string> = { goods: 'Product', people: 'Customer', orders: 'Order' };
export const TELL = ['ORDERS_CREATE', 'ORDERS_UPDATED', 'ORDERS_CANCELLED', 'ORDERS_FULFILLED', 'ORDERS_DELETE', 'REFUNDS_CREATE', 'CUSTOMERS_CREATE', 'CUSTOMERS_UPDATE', 'CUSTOMERS_DELETE', 'PRODUCTS_CREATE', 'PRODUCTS_UPDATE', 'PRODUCTS_DELETE', 'APP_UNINSTALLED'];
export const shopify: ShopDriver = {
  async check(d) { const s = (await gql(d, QUERIES.shop)).data.shop; return { name: line(s.name, 120), currency: s.currencyCode, domain: s.myshopifyDomain } },
  async page(d, kind, from, since): Promise<Page> { const [root, , n, map, q] = HOW[kind], r = await gql(d, (QUERIES as any)[q], { n, after: from, q: since ? `updated_at:>'${since.toISOString()}'` : null }), x = r.data[root]; return { rows: (x?.nodes || []).filter(Boolean).map(map), next: x?.pageInfo?.hasNextPage ? x.pageInfo.endCursor : null, soft: r.soft } },
  async one(d, kind, id) { const [, root, , map, , q] = HOW[kind]; if (!root || !/^\d+$/.test(id)) return null; const x = await gql(d, (QUERIES as any)[q], { id: `gid://shopify/${GID[kind]}/${id}` }).catch(e => { if (e.again) throw e; return null }); return x?.data[root] ? map(x.data[root]) : null },
  async hooks(d, url) {
    const have = (await gql(d, QUERIES.hooks)).data.webhookSubscriptions.nodes, bad: string[] = [];
    for (const topic of TELL) if (!have.some((h: any) => h.topic === topic && h.uri === url)) { const r = await gql(d, QUERIES.hook, { topic, sub: { uri: url, format: 'JSON' } }), e = r.data.webhookSubscriptionCreate?.userErrors?.[0]?.message; if (e && !/taken/i.test(e)) bad.push(e) } if (bad.length) throw new Refused(bad[0]!);
  },
  async unhook(d, url) { for (const h of (await gql(d, QUERIES.hooks)).data.webhookSubscriptions.nodes) if (h.uri === url) await gql(d, QUERIES.unhook, { id: h.id }) },
};
