// Payments that anybody on the internet can open: invoices, documents, payment links, sign-up, a customer's own page, and the news from Stripe. No login.
import { gate } from '../agencies/guard.ts';
import { refOf } from '../agencies/partners.ts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { baseHost, config, urlFor } from '../config.ts';
import { checkPassword, hashPassword, sign as seal, unsign } from '../crypto.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { draw, esc } from '../draw.ts';
import { agencyHost, email, Fail, fail, isId, limit, maybe, site, text, zone } from '../http.ts';
import { homeOf, type At } from '../fill.ts';
import { deliver } from '../flows.ts';
import { notice } from '../pages.ts';
import { personFor, SURE } from '../talk.ts';
import { LANGS, t } from '../words.ts';
import { desks, placeOf, readDone, secretOf, settle, start, SYS, type Desk } from '../pay/desk.ts';
import { acc, accountNews, cardPage, cart, changeSub, conf, dropped, given, invoice, isSub, makeOrder, openOf, payOrder, quote, type Item } from '../pay/money.ts';
import { againText, invoicePage, joinPage, linkPage, lookOf, orderPage, paperPage, portalDoor, portalPage, say, sumRows, sumsHtml } from '../pay/pages.ts';
import { note, sign, signersOf } from '../pay/papers.ts';
import { hadTrial, open, planNews, ready, room } from '../pay/plans.ts';
import { signedBy } from '../pay/stripe.ts';
import { answer } from '../pay/licence.ts';
import { came } from '../registry.ts';
import { terminalNews } from '../native/terminal.ts';
import { signedSquare, squareNews } from '../native/square.ts';
import { active, html, missing, placeOf as where } from './public.ts';
import { tries } from '../login/core.ts';
import { newPassword } from '../login/words.ts';
import { slug as goodSlug } from './auth.ts';

const CODE = /^[0-9a-f]{32}$/, SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/;
/** Finds something by its public address and says whose it is. A client's own address only shows what belongs to that client. */
async function by(r: FastifyRequest, table: 'invoices' | 'signers' | 'orders' | 'pay_links', v: unknown) {
  const s = await where(r), k = String(v).toLowerCase(); if (!(table === 'pay_links' ? SLUG : CODE).test(k)) return fail(404, 'Not found');
  const x = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one(`select id, account_id from ${table} where ${table === 'pay_links' ? 'slug' : 'code'} = $1 and ($2::uuid is null or account_id = $2)`, [k, s.kind === 'pages' ? s.account : null])); if (!x) return fail(404, 'Not found'); const at = { agency: s.agency.id, account: x.account_id as string }; await active(at); return { id: x.id as string, at, scope: acc(at) as Scope, key: k };
}
const show = async (p: FastifyReply, f: () => Promise<string | null>) => { try { const s = await f(); return s ? html(p.header('cache-control', 'no-store'), s) : missing(p) } catch (e) { if (e instanceof Fail && e.status === 404) return missing(p); throw e } };
export const langIn = (r: FastifyRequest) => { for (const l of String(r.headers['accept-language'] || '').toLowerCase().split(',')) { const k = l.trim().slice(0, 2); if (LANGS.includes(k)) return k } return 'en' };
const test = (l: Desk[]) => l.length > 0 && l.every(d => !d.config.live);
/** "15%" of the amount, or an amount that somebody typed. */
const tipOf = (v: unknown, of: number, c: string) => { const s = String(v || ''), m = /^(\d{1,2})%$/.exec(s); return m ? Math.round(of * Number(m[1]) / 100) : draw.mread(s, c) || 0 };
const mine = (s: unknown): { g: string; c: string; m: string } | null => { try { const x = unsign(String(s)); return x?.k === 'my' ? x : null } catch { return null } };

export default async function (app: FastifyInstance) {
  /* Invoices and estimates */
  app.get('/i/:code', (r, p) => show(p, async () => { const x = await by(r, 'invoices', (r.params as any).code); return await tx(x.scope, async q => {
    const i = await invoice(q, x.id); if (i.status === 'Draft') return null; const l = await desks(q); if ((r.query as any).look !== '1') await q.all('update invoices set viewed_at = now() where id = $1 and viewed_at is null', [i.id]); return invoicePage({ ...await lookOf(q, x.at), test: test(l) }, i, l, await q.all(`select amount, method, at, refunded from payments where invoice_id = $1 and status <> 'Failed' order by at`, [i.id])); }) }));
  app.post('/api/public/invoice/:code/pay', async r => {
    const x = await by(r, 'invoices', (r.params as any).code), b = r.body as any; await limit('pay:' + r.ip, 30, 10); const o = await tx(x.scope, async q => ({ i: await invoice(q, x.id), h: await homeOf(q, x.at) })), i = o.i, left = openOf(i); if (i.kind !== 'Invoice' || !['Sent', 'Partial'].includes(i.status) || left <= 0) fail(409, 'This invoice is not open');
    const n = i.partial && b?.amount !== undefined ? draw.mread(b.amount, i.currency) : left; if (!n || n > left) return fail(400, 'Enter an amount up to what is still open', 'amount'); const tip = i.tips ? Math.min(tipOf(b?.tip, n, i.currency), n) : 0, link = `${o.h.base}/i/${i.code}`;
    return { url: await start(x.at, { what: 'invoice', ref: i.id, provider: b?.provider, amount: n + tip, tip, currency: i.currency, name: `${o.h.name}: ${t(o.h.lang, 'Invoice')} ${i.number}`, email: i.email, lang: o.h.lang, base: o.h.base, back: link }) };
  });
  app.post('/api/public/invoice/:code/answer', async r => {
    const x = await by(r, 'invoices', (r.params as any).code), b = r.body as any; await limit('pay:' + r.ip, 30, 10); await tx(x.scope, async q => {
      const i = await invoice(q, x.id); if (i.kind !== 'Estimate' || i.status !== 'Sent' || (i.due_on && i.due_on < new Date().toISOString().slice(0, 10))) fail(409, 'This estimate can no longer be answered'); const yes = !!b?.yes, who = yes ? text(b.name, 'your name', 160, 2, 'name') : maybe(b?.note, 'note', 1000); await q.all('update invoices set status = $2, decided_at = now(), decided_note = $3 where id = $1', [i.id, yes ? 'Accepted' : 'Declined', who]);
      const u = i.user_id && await q.one('select email, lang from users where id = $1', [i.user_id]), h = await homeOf(q, x.at); if (u) await deliver(q, x.at, 'mail', `answer:${i.id}`, { to: u.email, from: h.name, reply: i.email || undefined, subject: `${t(u.lang, yes ? 'Estimate accepted' : 'Estimate declined')}: ${i.number}`, text: `${i.contact || ''}\n${i.number} ${i.title}\n${who || ''}\n\n${h.base}/#invoice/${i.id}` });
    }); return { again: true };
  });

  /* Documents */
  app.get('/d/:code', (r, p) => show(p, async () => { const x = await by(r, 'signers', (r.params as any).code); return await tx(x.scope, async q => {
    const d = await q.one('select *, ends_on::text as ends_on from documents where id = (select document_id from signers where id = $1)', [x.id]); if (!d || d.status === 'Draft') return null; const l = await signersOf(q, d.id), me = l.find(s => s.id === x.id)!; if (!me.viewed_at && ['Sent', 'Viewed'].includes(d.status)) { await q.all(`update signers set viewed_at = now(), status = case when status in ('Waiting', 'Sent') then 'Viewed' else status end where id = $1`, [me.id]); await q.all(`update documents set status = 'Viewed' where id = $1 and status = 'Sent'`, [d.id]); await note(q, d.id, 'Opened', me.name, r.ip) }
    const v = d.invoice_id && (me.contact_id === d.contact_id || l.length === 1) ? await q.one(`select code from invoices where id = $1 and status in ('Sent', 'Partial')`, [d.invoice_id]) : null; return paperPage(await lookOf(q, x.at), (await q.one('select *, ends_on::text as ends_on from documents where id = $1', [d.id]))!, l, me, v?.code || null) }) }));
  app.post('/api/public/sign/:code', { bodyLimit: 400 * 1024 }, async r => { const x = await by(r, 'signers', (r.params as any).code); await limit('sign:' + r.ip, 30, 10); const n = await sign(x.at, x.key, r.body, r.ip, String(r.headers['user-agent'] || '')); return n.next ? { url: n.next } : { again: true } });

  /* Payment links */
  // take: somebody orders now. A link that works a certain number of times also counts who is paying right now, one after the other.
  const linkOf = async (q: Q, i: string, take = false) => { if (take) await q.one('select 1 from pay_links where id = $1 and max_uses is not null for update', [i]); const k = await q.one(`select l.*, (select count(*)::int from orders o where o.link_id = l.id and (o.status in ('Paid', 'Refunded') or ($2 and o.status = 'Open'))) as paid from pay_links l where id = $1 and deleted_at is null and is_on`, [i, take]); return k && (k.max_uses === null || k.paid < k.max_uses) ? k : null };
  /** What was chosen on the page. Only products of this link count, and prices come from here. */
  const chosen = async (q: Q, k: any, b: any): Promise<Item[]> => {
    if (k.own_amount) { const n = draw.mread(b?.amount, k.currency); if (!n || n < k.least) return fail(400, k.least ? `Enter at least ${draw.mfmt(k.least, k.currency)}` : 'Enter an amount', 'amount'); return [{ name: k.name, qty: 1, price: n, taxed: false }] }
    return await cart(q, k.items.filter((i: any) => !i.choose || b?.['p:' + i.product]).map((i: any) => ({ product: i.product, qty: i.choose ? Number(b?.['q:' + i.product]) || i.qty : i.qty })), k.currency);
  };
  const priced = async (q: Q, k: any, b: any, items: Item[]) => { const o = { items, currency: k.currency, code: k.codes && !k.own_amount ? b?.code : null, gift: k.codes && !k.own_amount ? b?.gift : null }, s = await quote(q, o), tip = k.tips && !items.some(isSub) ? Math.min(tipOf(b?.tip, s.total, k.currency), s.total) : 0; return { s: tip ? await quote(q, { ...o, tip }) : s, tip } };
  const lines = (lang: string, k: any, s: Awaited<ReturnType<typeof quote>>) => sumRows(say(lang), lang, k.currency, s, s.gift || s.again.length ? [[t(lang, 'To pay now'), s.due, true]] : []);
  app.get('/pay/:slug', (r, p) => show(p, async () => { const x = await by(r, 'pay_links', (r.params as any).slug); return await tx(x.scope, async q => {
    const k = await linkOf(q, x.id), L = await lookOf(q, x.at), d = await desks(q); if (!k) return notice(L.lang, 'This offer has ended', 'It is no longer possible to pay here.'); const P = await q.all('select * from products where id = any($1::uuid[]) and is_on and deleted_at is null', [k.items.map((i: any) => i.product)]), z = P.length < new Set(k.items.map((i: any) => i.product)).size && k.items.some((i: any) => !i.choose && !P.some(p => p.id === i.product)); if (z) return notice(L.lang, 'This offer has ended', 'It is no longer possible to pay here.');
    const f = k.items[0]?.choose ? k.items[0] : null, s = k.own_amount ? null : await chosen(q, k, f ? { ['p:' + f.product]: 'on' } : {}).then(i => quote(q, { items: i, currency: k.currency })).catch(() => null); return linkPage({ ...L, test: test(d) }, k, P, d, s ? { rows: lines(L.lang, k, s), again: againText(L.lang, k.currency, s.again), due: s.due } : { rows: [], again: [], due: 0 }) }) }));
  app.post('/api/public/pay/:slug/quote', async r => { const x = await by(r, 'pay_links', (r.params as any).slug); await limit('quote:' + r.ip, 200, 10); return await tx(x.scope, async q => { const k = await linkOf(q, x.id) || fail(404, 'Not found'), h = await homeOf(q, x.at), { s } = await priced(q, k, r.body, await chosen(q, k, r.body)); return { sums: sumsHtml(lines(h.lang, k, s)), then: againText(h.lang, k.currency, s.again) } }) });
  app.post('/api/public/pay/:slug', async (r, p) => {
    const x = await by(r, 'pay_links', (r.params as any).slug), b = r.body as any; await limit('pay:' + r.ip, 30, 10); const mail = email(b?.email), name = text(b.name, 'your name', 160, 1, 'name'), mine = 'nx-pay-' + x.id.slice(0, 8), was = unsign((r.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(mine + '='))?.slice(mine.length + 1) || '');
    if (was?.k === 'paying' && was.l === x.id && isId(was.o)) await dropped(x, async () => was.o as string); // the same browser begins again
    const o = await tx(x.scope, async q => {
      const k = await linkOf(q, x.id, true) || fail(404, 'Not found'), h = await homeOf(q, x.at), phone = k.ask_phone ? text(b.phone, 'your phone number', 40, 6, 'phone') : null, address = k.ask_address ? text(b.address, 'your address', 500, 5, 'address') : null, items = await chosen(q, k, b), { tip } = await priced(q, k, b, items);
      const contact = (await personFor(q, x.at, { email: mail, name, source: k.name.slice(0, 80) }))!; await q.all(`update contacts set phone = coalesce(phone, $2), name = case when name = email then $3 else name end where id = $1`, [contact, phone, name]); const m = await makeOrder(q, x.at, { items, currency: k.currency, contact, code: k.codes && !k.own_amount ? b.code : null, gift: k.codes && !k.own_amount ? b.gift : null, tip, link: k.id, source: k.name, address }); await came(q, x.at, r, { contact, order: m.order.id }); return { k, h, m, c: await conf(q) };
    }); p.header('set-cookie', `${mine}=${seal({ k: 'paying', l: x.id, o: o.m.order.id }, 7200_000)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=7200${config.https ? '; Secure' : ''}`);
    return { url: await payOrder(x.at, o.h, o.m.order, o.m.s, { provider: b.provider, email: mail, lang: o.h.lang, cancel: `${o.h.base}/pay/${o.k.slug}`, autoTax: o.c.auto_tax }) };
  });
  /* Whoever pays with the address of somebody we know sees that address again, but not the name that we have. */
  app.get('/order/:code', (r, p) => show(p, async () => { const x = await by(r, 'orders', (r.params as any).code); return await tx(x.scope, async q => {
    const o = (await q.one('select o.*, c.name as contact, c.company, c.email, c.created_at as met from orders o left join contacts c on c.id = o.contact_id where o.id = $1', [x.id]))!, k = o.link_id ? await q.one('select thanks, next_url from pay_links where id = $1', [o.link_id]) : null, L = await lookOf(q, x.at), old = o.email && +o.met < +o.created_at - 60_000, links = await q.all('select name, link from products where id = any($1::uuid[]) and link is not null', [(o.items as Item[]).map(i => i.product).filter(isId)]); return orderPage(L, { ...o, links, ...(old ? { contact: o.email, company: null, email: null } : {}) }, k?.thanks || null, k?.next_url || null, `/my/${x.at.account}`) }) }));

  /** Back from the payment page. What the address says is not believed: the provider is asked. */
  app.get('/done/:token', async (r, p) => {
    const d = readDone((r.params as any).token); if (!d) return missing(p); await limit('done:' + r.ip, 60, 10); let s; try { s = await settle({ agency: d.g, account: d.c }, d.t) } catch (e: any) { console.error('after a payment:', e.message); s = null }
    const back = s?.back || (d.c || d.g ? await tx(d.c ? acc({ agency: d.g!, account: d.c }) : { scope: 'agency', agency: d.g! }, q => q.one('select data from pay_tries where id = $1', [d.t])) : null)?.data?.back; if (s?.what === 'signup' && !s.done) return html(p, notice(langIn(r), 'One moment', 'The payment is being confirmed. This page looks again by itself.', '<i data-again-in="5"></i><script src="/js/pay.js"></script>')); return back ? p.redirect(back, 303) : missing(p);
  });

  /* A customer's own page */
  const inside = async <T>(r: FastifyRequest, f: (q: Q, x: { at: At; contact: any }) => Promise<T>) => { const m = mine((r.params as any).token), s = await where(r); if (!m || m.g !== s.agency.id || (s.kind === 'pages' && s.account !== m.c)) return fail(404, 'Not found'); const at = { agency: m.g, account: m.c }; await active(at); return await tx(acc(at), async q => f(q, { at, contact: await q.one('select id, name, email from contacts where id = $1 and deleted_at is null', [m.m]) || fail(404, 'Not found') })) };
  app.get('/my', async (r, p) => { const s = await where(r).catch(() => null); return s?.kind === 'pages' ? p.redirect('/my/' + s.account, 302) : missing(p) });
  app.get('/my/:token', (r, p) => show(p, async () => {
    const k = (r.params as any).token; if (isId(k)) { const s = await where(r), at = { agency: s.agency.id, account: k }; if (s.kind === 'pages' && s.account !== k) return null; await active(at); return await tx(acc(at), async q => portalDoor(await lookOf(q, at), k)) }
    return await inside(r, async (q, { at, contact }) => portalPage(await lookOf(q, at), contact, { invoices: await q.all(`select code, kind, number, status, total, currency from invoices where contact_id = $1 and status not in ('Draft', 'Void') order by created_at desc limit 50`, [contact.id]), subs: await q.all(`select id, name, amount, currency, every, unit, status, next_at, ends from subscriptions where contact_id = $1 and status <> 'Cancelled' order by created_at desc`, [contact.id]), orders: await q.all(`select code, number, total, currency, created_at from orders where contact_id = $1 and status in ('Paid', 'Refunded') order by created_at desc limit 50`, [contact.id]), docs: await q.all(`select s.code, s.status as mine, d.name, d.status from signers s join documents d on d.id = s.document_id where s.contact_id = $1 and d.status <> 'Draft' order by d.created_at desc limit 50`, [contact.id]) }, k));
  }));
  app.post('/api/public/my/:token', async r => {
    const a = (r.params as any).token, s = await where(r); if (!isId(a) || (s.kind === 'pages' && s.account !== a)) return fail(404, 'Not found'); const at = { agency: s.agency.id, account: a }, to = email((r.body as any)?.email); await active(at); await limit('my:' + r.ip, 10, 60); await limit(`my:${a}:${to}`, 4, 60);
    return await tx(acc(at), async q => { const h = await homeOf(q, at), k = await q.one(`select id, name from contacts k where lower(email) = $1 and deleted_at is null and ${SURE} order by (select count(*) from payments where contact_id = k.id) desc limit 1`, [to]), w = say(h.lang); if (k) await deliver(q, at, 'mail', `my:${k.id}:${Date.now()}`, { to, from: h.name, reply: h.profile.email || undefined, subject: `${w('Your page')}: ${h.name}`, text: [w('This link opens your invoices, orders and subscriptions. It works for one day.'), '', `${h.base}/my/${seal({ k: 'my', g: at.agency, c: at.account, m: k.id }, 86400_000)}`, '', h.name].join('\n') }); return { msg: w('If we know this address, the link is on its way to you.') } });
  });
  app.post('/api/public/my/:token/:do/:id', async r => { const z = r.params as any; await limit('my-do:' + r.ip, 30, 10); if (!['card', 'cancel', 'keep'].includes(z.do) || !isId(z.id)) return fail(404, 'Not found'); const x = await inside(r, async (q, x) => { if (!await q.one('select 1 from subscriptions where id = $1 and contact_id = $2', [z.id, x.contact.id])) fail(404, 'Not found'); return { at: x.at, base: (await homeOf(q, x.at)).base } }); if (z.do === 'card') return { url: await cardPage(x.at, z.id, `${x.base}/my/${z.token}`) }; await changeSub(x.at, z.id, z.do); return { again: true } });

  /* Signing up for a plan: at the platform to become an agency, at an agency to become its client */
  const shop = async (r: FastifyRequest) => { const s = await site(r); if (s.kind === 'pages' || (s.kind === 'agency' && s.agency.status !== 'Active')) return fail(404, 'Not found'); const ag = s.kind === 'agency' ? s.agency : null; return await tx({ scope: 'auth' }, async q => { const set = Object.fromEntries((await q.all('select key, value from settings')).map(x => [x.key, x.value])); if (!ag && !set.signup) return fail(404, 'Not found'); const plans = await q.all('select id, name, about, currency, month, year, features, limits, credit::float8 as credit, trial, card_first from plans where agency_id is not distinct from $1 and is_public and deleted_at is null order by position, month', [ag?.id || null]); if (!plans.length) return fail(404, 'Not found'); return { ag, set, plans, name: ag ? ag.name : set.name || 'Nexus CRM', brand: ag?.brand || {} } }) };
  for (const u of ['/join', '/join/:plan']) app.get(u, (r, p) => show(p, async () => { const x = await shop(r), k = String((r.params as any).plan || '').toLowerCase(), pick = x.plans.find(p => p.id === k || p.name.toLowerCase() === k); return joinPage({ lang: LANGS.includes((r.query as any).lang) ? (r.query as any).lang : langIn(r), name: x.name, color: x.brand.color || '#2f5bff', logo: x.brand.logo || '', plans: x.plans, pick: pick?.id || null, agency: !!x.ag, base: '', terms: x.brand.terms, privacy: x.brand.privacy, text: x.brand.join }) }));
  app.post('/api/public/join', async r => {
    const x = await shop(r), b = r.body as any; await limit('signup:' + r.ip, 6, 60); const p = x.plans.find(p => p.id === b?.plan) || fail(400, 'Choose a plan', 'plan'), unit = b.unit === 'year' && p.year !== null ? 'year' : 'month', price = (unit === 'year' ? p.year : p.month) as number, business = text(b.business, x.ag ? 'business name' : 'agency name', 80, 1, 'business'), name = text(b.name, 'your name', 160, 1, 'name'), mail = email(b.email), pw = String(b.password || '').slice(0, 200), lang = langIn(r), ref = refOf(r); await gate(r, 'signup', mail); /* bot check */ if (await tx({ scope: 'auth' }, q => q.one('select 1 from users where email = $1', [mail]))) await tries(r, mail); if ((x.brand.terms || x.brand.privacy) && !b.agree) fail(400, 'Tick the box to say that you agree', 'agree');
    const base = x.ag ? urlFor(agencyHost(x.ag)) : urlFor(baseHost); const id = await tx({ scope: 'auth' }, async q => {
      const u = await q.one('select s.password_hash from users u join user_secrets s on s.user_id = u.id where u.email = $1', [mail]); if (u && !await checkPassword(pw, u.password_hash)) fail(401, 'This email already has a login. Use its password.', 'password'); if (!u) await newPassword(q, b.password, { name, email: mail }); if (x.ag) await room(q, x.ag.id, null, 'accounts'); let z = 'UTC'; try { z = zone(b.zone) } catch {}
      const root = business.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34); let at = root.length > 2 ? root : 'agency-' + root; try { at = goodSlug(at) } catch { at = `${at}-agency`.slice(0, 40) }
      return (await q.one('insert into sign_ups (agency_id, plan_id, unit, data, password_hash) values ($1, $2, $3, $4, $5) returning id', [x.ag?.id || null, p.id, unit, { business, name, email: mail, timezone: z, lang, slug: at, ...(x.ag && ref ? { ref } : {}) }, await hashPassword(pw)]))!.id as string });
    // Free days are given once to a person at one seller. Whoever had them pays from the first day.
    const again = price > 0 && p.trial > 0 && await tx(SYS, async q => hadTrial(q, x.ag?.id || null, mail)), days = again ? 0 : p.trial;
    if (price > 0 && (p.card_first || again)) return { url: await start(x.ag ? { agency: x.ag.id } : {}, { what: 'signup', ref: id, amount: price, currency: p.currency, name: `${x.name}: ${p.name}`, email: mail, lang, base, back: `${base}/join/ready`, cancel: `${base}/join`, data: { plan: p.id, unit }, sub: { lines: [{ name: p.name, amount: price, qty: 1, every: 1, unit }], trial: days } }) };
    const made = await tx(SYS, async q => { const s = (await q.one('select * from sign_ups where id = $1', [id]))!; if (price > 0 && p.trial > 0 && await hadTrial(q, x.ag?.id || null, mail)) fail(409, 'This email address already has an account here. Log in with it.'); const m = await open(q, s); await q.all(`insert into plan_subs (agency_id, account_id, plan_id, unit, status, until) values ($1, $2, $3, $4, $5, case when $5 = 'Trial' then now() + $6 * interval '1 day' end) on conflict do nothing`, [m.agency, m.account, p.id, unit, price > 0 ? 'Trial' : 'Active', p.trial]); return m }); void made; await ready(id); return { url: `${base}/join/ready` };
  });
  app.get('/join/ready', async (r, p) => { const s = await site(r), l = langIn(r); if (s.kind === 'pages') return missing(p); return html(p, notice(l, 'Your account is ready', s.kind === 'agency' ? 'Log in with your email and the password you chose.' : 'We have sent you an email with the address of your agency. You can also log in here to find it.', `<p><a class="b" href="/" style="color:#fff;text-decoration:none">${esc(t(l, 'Log in'))}</a></p>`)) });

  /* News from Stripe, and copies of this program that ask whether their licence is good. The text is checked as it came, so it must not be read before. */
  await app.register(async a => {
    a.removeAllContentTypeParsers(); a.addContentTypeParser('*', { parseAs: 'string', bodyLimit: 1024 * 1024 }, (_r, s, done) => done(null, s));
    a.post('/hooks/pay/:hook', async (r, p) => {
      const h = String((r.params as any).hook), d = /^[0-9a-f]{40}$/.test(h) ? await tx({ scope: 'auth' }, q => q.one<Desk>('select * from pay_logins where hook = $1', [h])) : null; if (!d) return p.status(404).send({}); const raw = String(r.body || '');
      if (d.kind === 'Square') { if (!signedSquare(d, raw, String(r.headers['x-square-hmacsha256-signature'] || ''))) return p.status(400).send({ error: 'The signature is not right' }); const e = JSON.parse(raw); await squareNews(d, String(e.type), e.data, given); await tx(SYS, q => q.all('update pay_logins set seen_at = now(), error = null where id = $1', [d.id])); return {} }
      const s = secretOf(d); if (!s.hook || !signedBy(s.hook, String(r.headers['stripe-signature'] || ''), Buffer.from(raw))) return p.status(400).send({ error: 'The signature is not right' });
      const e = JSON.parse(raw), o = e.data?.object || {}; if (await tx(SYS, q => q.one('select 1 from pay_news where login_id = $1 and event = $2', [d.id, e.id]))) return {}; const at = placeOf(d), first = o.parent?.subscription_details?.metadata?.try || (o.object === 'subscription' ? o.metadata?.try : null);
      if (String(e.type).startsWith('checkout.session.')) { if (isId(o.client_reference_id)) await settle(at, o.client_reference_id) } else if (await terminalNews(d, String(e.type), o)) { /* a card held to a phone or a reader */ } else { if (isId(first)) await settle(at, first).catch(() => {}); await (d.account_id ? accountNews(d, e.type, o) : planNews(d, e.type, o)) }
      await tx(SYS, async q => { await q.all('insert into pay_news (login_id, event) values ($1, $2) on conflict do nothing', [d.id, e.id]); await q.all('update pay_logins set seen_at = now(), error = null where id = $1', [d.id]) }); return {};
    });
    a.post('/hooks/licence', async r => { await limit('licence:' + r.ip, 60, 60); let b: any = null; try { b = JSON.parse(String(r.body)) } catch {} return await answer(b, r.ip) });
  });
}
