// News from QuickBooks, Xero, Shopify and WooCommerce. Every one is signed over the text exactly as it came; without the right signature nothing happens.
import { createHmac } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { open, same, sha, token, unsign } from '../crypto.ts';
import { tx } from '../db.ts';
import { audit, fail, isId, limit } from '../http.ts';
import { heard } from './ledger.ts';
import { keepShop, PRIVACY, shopRow, unsealed } from './shops.ts';
import { TOPICS } from './shop.ts';

const SYS = { scope: 'system' } as const, raw = (r: FastifyRequest) => Buffer.isBuffer(r.body) ? r.body : Buffer.alloc(0), head = (r: FastifyRequest, n: string) => String(r.headers[n] || '');
export const signed = (body: Buffer, secret: string, got: string) => !!secret && same(Buffer.from(got), Buffer.from(createHmac('sha256', secret).update(body).digest('base64')));
const parse = (b: Buffer): any => { try { return JSON.parse(b.toString('utf8')) } catch { return fail(400, 'This is not JSON') } };
const appKey = async (i: string, provider: string) => { const k = isId(i) ? await tx(SYS, q => q.one('select * from app_keys where id = $1 and provider = $2', [i, provider])) : null; return k || fail(404, 'Not found') };
const extra = (k: any, n: string) => k.extra?.[n] ? open(k.extra[n], `app:${k.id}:${n}`) : '', KIND: Record<string, string> = { customer: 'customer', item: 'product', invoice: 'invoice', payment: 'payment', contact: 'customer' };
/** What a delivery from a shop is about. For refunds and parcels that is their order. */
export const about = (topic: string, b: any) => { const root = topic.split(/[/.]/)[0]!; return TOPICS.find(([k]) => k === root)?.[1] ? String((root === 'refunds' || root === 'fulfillments' ? b?.order_id : b?.id) ?? '') : '' };
const note = (s: { id: string; agency_id: string; account_id: string }, topic: string, key: string, b: any) => tx({ scope: 'account', agency: s.agency_id, account: s.account_id }, async q => {
  if (topic === 'app/uninstalled') return void await q.all(`update bk_doors set state = 'Lost', error = 'The app was removed in Shopify. Connect the shop again to go on.' where shop_id = $1`, [s.id]);
  const there = about(topic, b); if (there || PRIVACY.includes(topic)) await q.all('insert into bk_calls (agency_id, account_id, shop_id, topic, there, key, body) values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing', [s.agency_id, s.account_id, s.id, topic, there, key.slice(0, 200), PRIVACY.includes(topic) ? b : null]);
});
export default async function (app: FastifyInstance) {
  app.removeAllContentTypeParsers(); app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 5 * 1048576 }, (_r, b, done) => done(null, b));
  app.post('/hooks/books/quickbooks/:key', async (r, p) => {
    const k = await appKey((r.params as any).key, 'quickbooks'), t = raw(r); if (!signed(t, extra(k, 'verifier'), head(r, 'intuit-signature'))) return fail(401, 'This request was not signed by Intuit'); const b = parse(t), by = new Map<string, { kind: string; id: string; key: string; gone?: boolean }[]>(), add = (org: unknown, name: unknown, id: unknown, op: string, key: string) => { const kind = KIND[String(name).toLowerCase()]; if (kind && id) by.set(String(org), [...by.get(String(org)) || [], { kind, id: String(id), key, gone: /^delete/i.test(op) }]) };
    if (Array.isArray(b)) for (const e of b) { const [, name, op] = String(e?.type || '').split('.'); add(e?.intuitaccountid, name, e?.intuitentityid, op || '', String(e?.id || `${e?.type}:${e?.intuitentityid}:${e?.time}`)) }
    for (const n of Array.isArray(b?.eventNotifications) ? b.eventNotifications : []) for (const e of n?.dataChangeEvent?.entities || []) add(n.realmId, e?.name, e?.id, String(e?.operation || ''), `${e?.name}:${e?.id}:${e?.operation}:${e?.lastUpdated || sha(t).toString('hex').slice(0, 16)}`);
    for (const [org, l] of by) await heard('QuickBooks', org, k.agency_id ? [k.agency_id] : null, l); return p.type('text/plain').send('ok');
  });
  /* Xero asks once whether the key is right, with an empty list: a right signature gets 200, a wrong one 401. */
  app.post('/hooks/books/xero/:key', async (r, p) => {
    const k = await appKey((r.params as any).key, 'xero'), t = raw(r); if (!signed(t, extra(k, 'hook'), head(r, 'x-xero-signature'))) return p.code(401).send(); const b = parse(t), by = new Map<string, { kind: string; id: string; key: string }[]>();
    for (const e of Array.isArray(b?.events) ? b.events : []) { const kind = KIND[String(e?.eventCategory).toLowerCase()]; if (kind && e.resourceId && e.tenantId) by.set(e.tenantId, [...by.get(e.tenantId) || [], { kind, id: String(e.resourceId), key: `${kind}:${e.resourceId}:${e.eventDateUtc}:${e.eventType}` }]) }
    for (const [org, l] of by) await heard('Xero', org, k.agency_id ? [k.agency_id] : null, l); return p.code(200).send();
  });
  app.post('/hooks/books/shopify/:key', async (r, p) => {
    const k = await appKey((r.params as any).key, 'shopify'), t = raw(r); if (!signed(t, open(k.secret_enc, 'app:' + k.id), head(r, 'x-shopify-hmac-sha256'))) return p.code(401).send(); const b = parse(t), topic = head(r, 'x-shopify-topic').toLowerCase(), domain = (head(r, 'x-shopify-shop-domain') || String(b?.shop_domain || '')).toLowerCase(), key = head(r, 'x-shopify-webhook-id') || head(r, 'x-shopify-event-id') || sha(t).toString('hex');
    const privacy = PRIVACY.includes(topic); for (const s of await tx(SYS, q => q.all(`select s.id, s.agency_id, s.account_id from bk_shops s left join lateral (select app from bk_doors d where d.shop_id = s.id) d on true where s.kind = 'Shopify' and s.domain = $1 and (d.app = $2 or ($3 and ($4::uuid is null or s.agency_id = $4)))`, [domain, k.id, privacy, k.agency_id]))) await note(s as any, topic, topic + ':' + key, b); return p.code(200).send();
  });
  /* A shop with keys of its own: a WooCommerce website, or a Shopify app that belongs to one shop. */
  app.post('/hooks/books/shop/:id', async (r, p) => {
    const i = (r.params as any).id, s = isId(i) ? await tx(SYS, async q => { const d = await q.one('select agency_id, account_id from bk_doors where shop_id = $1', [i]); return d as { agency_id: string; account_id: string } | undefined }) : null, t = raw(r); if (!s) return fail(404, 'Not found'); const row = (await tx({ scope: 'account', agency: s.agency_id, account: s.account_id }, q => shopRow(q, i)))!, secret = unsealed(row);
    if (row.kind === 'Shopify') { if (!signed(t, secret.secret || '', head(r, 'x-shopify-hmac-sha256'))) return p.code(401).send(); const topic = head(r, 'x-shopify-topic').toLowerCase(); await note(row, topic, topic + ':' + (head(r, 'x-shopify-webhook-id') || sha(t).toString('hex')), parse(t)); return p.code(200).send() }
    if (/^webhook_id=\d+$/.test(t.toString('utf8').trim())) return p.code(200).send(); // Only a try whether this address is there.
    if (!signed(t, secret.hook || '', head(r, 'x-wc-webhook-signature'))) return p.code(401).send(); const topic = head(r, 'x-wc-webhook-topic').toLowerCase(); await note(row, topic, 'w:' + (head(r, 'x-wc-webhook-delivery-id') || sha(t).toString('hex')), parse(t)); return p.code(200).send();
  });
  /* A WooCommerce website sends its keys here itself, after its owner has pressed Approve there. */
  app.post('/hooks/books/woo-keys', async (r, p) => {
    await limit('bk-woo:' + r.ip, 20, 10); const b = parse(raw(r)), st = unsign(String(b?.user_id || '')); if (st?.k !== 'bk-woo' || !/^ck_\w+$/.test(String(b.consumer_key)) || !/^cs_\w+$/.test(String(b.consumer_secret))) return fail(400, 'This sign-in has expired. Start again.'); await limit('bk-woo:' + sha(String(b.user_id)).toString('hex'), 1, 20);
    const at = { agency: st.a, account: st.c }, x = await keepShop(at, 'WooCommerce', { key: b.consumer_key, secret: b.consumer_secret, hook: token() }, null, st.url).catch(e => fail(400, e.message)); await tx({ scope: 'account', ...at }, q => audit(q, r, st.me, 'Connected a shop', x.name, at)); return p.code(200).send({ ok: true });
  });
}
