// Parts of a page that need data of the account while it is drawn: timers and order forms. drawPage in server/pages.ts asks for them.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { sign, unsign } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { draw, esc } from '../draw.ts';
import { homeOf, type At, type Home } from '../fill.ts';
import { email, Fail, fail, isId, limit, maybe, text } from '../http.ts';
import { acc, cart, dropped, makeOrder, payOrder, show } from '../pay/money.ts';
import { active, placeOf } from '../routes/public.ts';
import { clean, personFor } from '../talk.ts';
import { langOf, t } from '../words.ts';
import { blocksOf } from '../pageb/live.ts';
import { timerHTML, timerOf } from './timers.ts';
import { converted } from './visits.ts';

const flat = draw.pxFlat;
export const orderOf = async (q: Q, doc: any, step: number) => (await blocksOf(q, doc, step)).filter(b => b.t === 'Order form');
/** An offer is shown to somebody who has just ordered: they are known already, and one button is enough. */
export const isOffer = (b: any) => b.role === 'offer';
/** Draws the timers and order forms of one step. path: the address of another step. */
export async function pageParts(q: Q, at: At, h: Home, d: { id: string; live: any }, no: number, lang: string, path: (n: number) => string) {
  const l = flat(d.live.steps?.[no]?.s), T: Record<string, string> = {}, O: Record<string, string> = {}, W = (s: string) => esc(t(lang, s)), steps = d.live.steps?.length || 1, step = (n: number) => n < steps ? path(n) : '';
  for (const b of l) {
    if (b.t === 'Timer' && isId(b.timer) && !T[b.timer]) { const x = await timerOf(q, b.timer); T[b.timer] = x ? timerHTML(x, lang) : '' }
    if (b.t !== 'Order form') continue; const want = (Array.isArray(b.pr) ? b.pr : []).filter((x: any) => isId(x?.[0])).slice(0, 10), rows = want.length ? await q.all('select id, name, about, price, currency, every, unit, trial from products where id = any($1::uuid[]) and is_on and deleted_at is null', [want.map((x: any) => x[0])]) : [], th = draw.themeOf(d.live.th), own = want.map((x: any) => ({ p: rows.find(r => r.id === x[0]), n: Math.max(1, Math.floor(Number(x[1])) || 1) })).filter((x: any) => x.p); if (!own.length) { O[b.id] = ''; continue }
    const c = own[0].p.currency, sum = own.reduce((n: number, x: any) => n + (x.p.currency === c ? x.p.price * x.n : 0), 0), offer = isOffer(b), yes = step(no + (b.yes === 'skip' ? 2 : 1)), nope = step(no + (b.nope === 'skip' ? 2 : 1)), f = (n: string, l: string, type: string, auto: string, need = true) => `<label><span>${W(l)}${need ? ' *' : ''}</span><input type="${type}" name="${n}" autocomplete="${auto}" ${need ? 'required' : ''} maxlength="200"></label>`;
    O[b.id] = `<form class="si-of" data-order="/api/public/order/${d.id}/${no}/${encodeURIComponent(b.id)}" data-next="${esc(yes)}" style="--c:${th.c};--ci:${lumInk(th.c)};--r:${Math.min(20, th.r)}px">${own.map((x: any) => `<div class="si-op"><div><b>${x.n > 1 ? x.n + ' × ' : ''}${esc(x.p.name)}</b>${x.p.about ? `<small>${esc(x.p.about)}</small>` : ''}</div><b>${esc(show(x.p.price * x.n, x.p.currency, lang))}${x.p.unit ? `<small>${W(({ day: 'every day', week: 'every week', month: 'every month', year: 'every year' } as any)[x.p.unit] || 'regularly')}</small>` : ''}</b></div>`).join('')}${own.length > 1 ? `<div class="si-op si-sum"><div>${W('Total')}</div><b>${esc(show(sum, c, lang))}</b></div>` : ''}${offer ? '' : f('name', 'Full name', 'text', 'name') + f('email', 'Email', 'email', 'email') + f('phone', 'Phone', 'tel', 'tel', false)}<input class="fhp0" name="website" tabindex="-1" autocomplete="off" aria-hidden="true"><p class="si-oe" role="alert"></p><button type="submit">${esc(draw.txt(b.x)) || W('Continue to payment')}</button>${offer && nope ? `<a href="${esc(nope)}">${esc(String(b.no || '').slice(0, 200)) || W('No thanks')}</a>` : ''}</form>`;
  }
  return { timer: (b: any) => T[b.timer] || '', order: (b: any) => O[b.id] || '' };
}
const lumInk = (c: string) => parseInt(c.slice(1, 3), 16) * .299 + parseInt(c.slice(3, 5), 16) * .587 + parseInt(c.slice(5, 7), 16) * .114 > 160 ? '#0b0e18' : '#ffffff';
const cookies = (r: FastifyRequest) => Object.fromEntries((r.headers.cookie || '').split(/;\s*/).map(c => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)]));

export async function orders(app: FastifyInstance) {
  app.post('/api/public/order/:id/:step/:block', async (r, p) => {
    const z = r.params as any, b = r.body as any, s = await placeOf(r); if (!isId(z.id)) return fail(404, 'Not found'); await limit('order:' + r.ip, 20, 10); if (b?.website) return {};
    const x = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one(`select id, account_id, name, live from designs where id = $1 and is_on and deleted_at is null and live is not null and ($2::uuid is null or account_id = $2)`, [z.id, s.kind === 'pages' ? s.account : null])); if (!x) return fail(404, 'Not found'); const at = { agency: s.agency.id, account: x.account_id as string }, no = Number(z.step) || 0, block = (await tx({ scope: 'account', ...at }, q => orderOf(q, x.live, no))).find(y => y.id === z.block); if (!block) return fail(404, 'Not found'); await active(at);
    const offer = isOffer(block), buyer = unsign(cookies(r)['nx-b-' + x.id] || ''), next = String(b?.next || ''), back = /^\/[a-z0-9/-]*$/i.test(next) && !next.startsWith('//') && next ? `${config.https ? 'https' : 'http'}://${r.headers.host}${next}` : undefined, here = String(b?.page || ''); if (offer && !(buyer?.d === x.id)) return fail(409, 'Please order the first product before this one');
    const who = offer ? null : { name: text(b?.name, 'your name', 160, 1, 'name'), email: email(b?.email), phone: maybe(b?.phone, 'phone', 40) };
    if (buyer?.d === x.id) await dropped({ at, scope: acc(at) }, async q => (await q.one(`select o.id from web_sales w join orders o on o.id = w.order_id where w.design_id = $1 and w.step = $2 and o.contact_id = $3 and o.status = 'Open' order by o.created_at desc limit 1`, [x.id, no, buyer.c]))?.id); // begins again: what was set aside is free first
    const m = await tx(acc(at), async q => {
      const h = await homeOf(q, at), lang = langOf(x.live.meta?.lang || h.lang), c = offer ? buyer.c as string : (await personFor(q, at, { email: who!.email, phone: who!.phone || undefined, name: clean(who!.name, 160), source: x.name.slice(0, 80) }))!; if (offer && !await q.one('select 1 from contacts where id = $1 and deleted_at is null', [c])) return fail(409, 'Please order the first product before this one');
      const want = (Array.isArray(block.pr) ? block.pr : []).slice(0, 10).map((y: any) => ({ product: String(y[0]), qty: Math.max(1, Math.floor(Number(y[1])) || 1) })), cur = (await q.one('select currency from products where id = any($1::uuid[]) and is_on and deleted_at is null limit 1', [want.map((y: any) => y.product).filter(isId)]))?.currency; if (!cur) return fail(409, 'This is not for sale any more'); const items = await cart(q, want, cur), o = await makeOrder(q, at, { items, currency: cur, contact: c, source: x.name });
      await q.all('insert into web_sales (agency_id, account_id, design_id, order_id, step, role) values ($1, $2, $3, $4, $5, $6)', [at.agency, at.account, x.id, o.order.id, no, offer ? 'offer' : 'order']); return { h, lang, c, ...o, mail: offer ? buyer.e as string : who!.email };
    });
    await converted(r, at); if (!offer) p.header('set-cookie', `nx-b-${x.id}=${sign({ d: x.id, c: m.c, e: m.mail }, 86400_000)}; Path=/; HttpOnly; Max-Age=86400; ${config.https ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax'}`);
    try { return { url: await payOrder(at, m.h, m.order, m.s, { email: m.mail, lang: m.lang, cancel: /^https?:\/\//.test(here) ? here.slice(0, 500) : m.h.base, back }) } } catch (e) { if (!(e instanceof Fail)) throw e; return fail(409, t(m.lang, e.message)) }
  });
}
