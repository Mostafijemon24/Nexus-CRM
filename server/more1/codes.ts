// Barcodes: the number on a product, finding what was scanned, and labels to print.
import type { FastifyInstance } from 'fastify';
import { randomInt } from 'node:crypto';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, isId, limit, maybe, oneOf } from '../http.ts';
import { at } from '../crud.ts';
import { draw, esc } from '../draw.ts';
import { homeOf, locale, rtl } from '../fill.ts';
import { currencyOf, FIND_TAX, saveInvoice } from '../pay/money.ts';
import { html } from '../routes/public.ts';
import { t } from '../words.ts';

/* ---- The bars ---- */
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'], FIRST = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
const turn = (s: string) => [...s].map(x => x === '1' ? '0' : '1').join(''), R = L.map(turn), G = R.map(s => [...s].reverse().join(''));
/** The last number of an EAN or UPC code, counted from the others. */
export const check = (s: string) => (10 - [...s].reverse().reduce((n, d, i) => n + Number(d) * (i % 2 ? 1 : 3), 0) % 10) % 10;
export const isEan = (s: string) => /^(\d{8}|\d{12}|\d{13})$/.test(s) && check(s.slice(0, -1)) === Number(s.at(-1));
export function ean(code: string) {
  if (code.length === 8) return '101' + [...code.slice(0, 4)].map(d => L[+d]).join('') + '01010' + [...code.slice(4)].map(d => R[+d]).join('') + '101';
  const s = code.length === 12 ? '0' + code : code, p = FIRST[+s[0]!]!; return '101' + [...s.slice(1, 7)].map((d, i) => p[i] === 'L' ? L[+d] : G[+d]).join('') + '01010' + [...s.slice(7)].map(d => R[+d]).join('') + '101';
}
/** Widths of bars and gaps of Code 128, for the values 0 to 106. */
export const C128 = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'.split(' ');
export function code128(s: string) {
  const v: number[] = []; if (/^\d{4,}$/.test(s) && s.length % 2 === 0) { v.push(105); for (let i = 0; i < s.length; i += 2) v.push(Number(s.slice(i, i + 2))) } else { v.push(104); for (const c of s) v.push(c.charCodeAt(0) - 32) }
  v.push(v.reduce((n, x, i) => n + x * (i || 1), 0) % 103, 106); return v.map(x => [...C128[x]!].map((w, i) => (i % 2 ? '0' : '1').repeat(Number(w))).join('')).join('');
}
export const barsOf = (code: string) => isEan(code) ? ean(code) : code128(code);
/** The code as a drawing. Quiet space on both sides belongs to it: without it scanners do not find the start. */
export function barSvg(code: string, h = 46) {
  const b = barsOf(code), quiet = isEan(code) ? 9 : 10, w = b.length + quiet * 2; let d = ''; for (const m of b.matchAll(/1+/g)) d += `M${quiet + m.index} 0h${m[0].length}v${h}h-${m[0].length}z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="${esc(code)}"><path fill="#fff" d="M0 0h${w}v${h}H0z"/><path fill="#000" d="${d}"/></svg>`;
}

/* ---- The number on a product ---- */
/** The same product can be read with or without the zero in front: a UPC-A code is an EAN-13 code that begins with 0. */
export const forms = (s: string) => /^\d{12}$/.test(s) ? [s, '0' + s] : /^0\d{12}$/.test(s) ? [s, s.slice(1)] : [s];
/** For lists from a file: what is no barcode is left out instead of stopping everything. */
export const soft = (v: unknown) => { try { return clean(v) } catch { return null } };
export const clean = (v: unknown, field = 'barcode') => { const s = (maybe(v, field, 60) || '').replace(/\s+/g, ' ').trim(), n = /^[\d -]+$/.test(s) ? s.replace(/[ -]/g, '') : s; if (!n) return null; if (!/^[\x20-\x7e]{1,48}$/.test(n)) fail(400, 'A barcode has only plain letters, numbers and signs, up to 48', field); if (/^(\d{12}|\d{13})$/.test(n) && !isEan(n)) fail(400, 'One number of this barcode is wrong. The last number does not fit the others.', field); return n };
/** Refuses a code that another product has. own: the product that is being saved. */
export async function free(q: Q, code: string | null, own: string | null, variant: string | null = null, field = 'barcode') {
  if (!code) return; await q.all(`select pg_advisory_xact_lock(hashtext('mz-code:' || app_account()))`);
  const x = await q.one(`select name from products where barcode = any($1) and deleted_at is null and ($2::uuid is null or id <> $2) union all select p.name || ': ' || v.name from sh_variants v join products p on p.id = v.product_id and p.deleted_at is null where v.is_on and v.barcode = any($1) and case when $3::uuid is null then v.product_id is distinct from $2 else v.id <> $3 end limit 1`, [forms(code), own, variant]); if (x) fail(409, `This barcode is on another product already: ${x.name}`, field);
}
const FOUND = `p.id as product, p.name, p.kind, p.price::float8 as price, p.currency, p.stock, p.taxed, p.is_on, p.sku, p.barcode, p.unit`;
/** What was scanned: by barcode first, then by the own code of the product. A code that stands on two things gives both. */
export async function find(q: Q, code: string) {
  const f = forms(code), l = await q.all(`select ${FOUND}, null::uuid as variant, null as choice, exists (select 1 from sh_variants v where v.product_id = p.id and v.is_on) as sizes from products p where p.deleted_at is null and p.barcode = any($1)
    union all select ${FOUND.replace('p.price::float8', 'coalesce(v.price, p.price)::float8').replace('p.stock', 'v.stock').replace('p.sku', 'coalesce(v.sku, p.sku)').replace('p.barcode', 'v.barcode')}, v.id, v.name, false from sh_variants v join products p on p.id = v.product_id where p.deleted_at is null and v.is_on and v.barcode = any($1) limit 5`, [f]); if (l.length) return l;
  return await q.all(`select ${FOUND}, null::uuid as variant, null as choice, exists (select 1 from sh_variants v where v.product_id = p.id and v.is_on) as sizes from products p where p.deleted_at is null and lower(p.sku) = lower($1) union all select ${FOUND.replace('p.price::float8', 'coalesce(v.price, p.price)::float8').replace('p.stock', 'v.stock').replace('p.sku', 'v.sku').replace('p.barcode', 'v.barcode')}, v.id, v.name, false from sh_variants v join products p on p.id = v.product_id where p.deleted_at is null and v.is_on and lower(v.sku) = lower($1) limit 5`, [code]);
}
/** A free number for things that have none. Numbers that begin with 20 to 29 are kept for use inside a shop: no maker prints them. */
async function fresh(q: Q) { for (;;) { const s = '2' + String(randomInt(0, 1e11)).padStart(11, '0'), c = s + check(s); if (!(await find(q, c)).length) return c } }

/* ---- Labels ---- */
/** Millimetres: page, columns, rows, one label, first one, and the space between. */
export const PAPERS: Record<string, { n: string; page: [number, number]; cols: number; rows: number; w: number; h: number; x: number; y: number; gx: number; gy: number }> = {
  a4_24: { n: 'A4, 24 labels of 70 × 37 mm', page: [210, 297], cols: 3, rows: 8, w: 70, h: 37, x: 0, y: .5, gx: 0, gy: 0 }, a4_40: { n: 'A4, 40 labels of 52.5 × 29.7 mm', page: [210, 297], cols: 4, rows: 10, w: 52.5, h: 29.7, x: 0, y: 0, gx: 0, gy: 0 }, a4_65: { n: 'A4, 65 labels of 38.1 × 21.2 mm', page: [210, 297], cols: 5, rows: 13, w: 38.1, h: 21.2, x: 4.7, y: 10.7, gx: 2.5, gy: 0 },
  letter_30: { n: 'Letter, 30 labels of 2⅝ × 1 inch', page: [215.9, 279.4], cols: 3, rows: 10, w: 66.7, h: 25.4, x: 4.8, y: 12.7, gx: 3.2, gy: 0 }, roll_50: { n: 'Label printer, 50 × 30 mm', page: [50, 30], cols: 1, rows: 1, w: 50, h: 30, x: 0, y: 0, gx: 0, gy: 0 }, roll_62: { n: 'Label printer, 62 × 29 mm', page: [62, 29], cols: 1, rows: 1, w: 62, h: 29, x: 0, y: 0, gx: 0, gy: 0 },
};
type Label = { name: string; choice: string | null; code: string; price: number; currency: string; sku: string | null };
export function labelPage(l: Label[], k: string, o: { name: boolean; price: boolean; sku: boolean; skip: number; lang: string; shop: string }) {
  const P = PAPERS[k]!, per = P.cols * P.rows, all: (Label | null)[] = [...Array(P.cols * P.rows > 1 ? o.skip : 0).fill(null), ...l], pages = Math.max(1, Math.ceil(all.length / per)), roll = per === 1, T = (s: string) => esc(t(o.lang, s));
  const css = `@page{size:${P.page[0]}mm ${P.page[1]}mm;margin:0}*{box-sizing:border-box}body{margin:0;background:#e9ecf4;font:9pt/1.15 "Hanken Grotesk","Hind Siliguri",Arial,sans-serif;color:#000}.bar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:14px 18px;background:#fff;font-size:16px;line-height:1.4}.bar button{font:600 16px/1 inherit;font-family:inherit;padding:13px 20px;min-height:44px;border:0;border-radius:10px;background:#2f5bff;color:#fff;cursor:pointer}.wrap{overflow:auto;padding:18px}.pg{position:relative;background:#fff;width:${P.page[0]}mm;height:${P.page[1]}mm;margin:0 auto 14px;overflow:hidden;break-after:page}.pg:last-child{break-after:auto}.lb{position:absolute;width:${P.w}mm;height:${P.h}mm;padding:${P.h < 23 ? 1.4 : 2.4}mm ${roll ? 2 : 3}mm;display:flex;flex-direction:column;justify-content:center;gap:.5mm;text-align:center;overflow:hidden}.lb b{font-size:${P.h < 23 ? 7 : 9}pt;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.lb svg{display:block;width:100%;flex:1 1 0;min-height:7mm}.lb i{font:${P.h < 23 ? 6.5 : 8}pt/1 monospace;letter-spacing:.06em;white-space:nowrap}.lb span{display:flex;justify-content:space-between;gap:2mm;font-size:${P.h < 23 ? 7 : 9}pt;white-space:nowrap}.lb span em{font-style:normal;font-weight:700;margin-inline-start:auto}@media print{body{background:none}.bar{display:none}.wrap{padding:0;overflow:visible}.pg{margin:0}}`;
  const one = (x: Label, n: number) => { const c = n % P.cols, r = Math.floor(n % per / P.cols); return `<div class="lb" style="left:${(P.x + c * (P.w + P.gx)).toFixed(2)}mm;top:${(P.y + r * (P.h + P.gy)).toFixed(2)}mm">${o.name ? `<b>${esc([x.name, x.choice].filter(Boolean).join(': '))}</b>` : ''}${barSvg(x.code)}<i>${esc(x.code)}</i>${o.price || o.sku && x.sku ? `<span>${o.sku && x.sku ? esc(x.sku) : ''}${o.price ? `<em>${esc(draw.mfmt(x.price, x.currency, locale(o.lang)))}</em>` : ''}</span>` : ''}</div>` };
  return `<!DOCTYPE html><html lang="${esc(locale(o.lang).split('-u-')[0])}"${rtl(o.lang) ? ' dir="rtl"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${T('Labels')}</title><link rel="stylesheet" href="/css/fonts.css"><style>${css}</style></head><body><div class="bar"><div><b>${T('Labels')}</b><br>${T('Print at 100 percent, without margins, so that every label sits in its place.')}</div><button type="button" id="rp-print">${T('Print')}</button></div><div class="wrap">${Array.from({ length: pages }, (_x, p) => `<div class="pg">${all.slice(p * per, p * per + per).map((x, i) => x ? one(x, p * per + i) : '').join('')}</div>`).join('')}</div><script src="/js/rp-print.js"></script></body></html>`;
}

export default async function (app: FastifyInstance) {
  const B = '/api/accounts/:acc/barcodes', any = async (r: any, need: 'any' | 'admin' = 'any') => { const c = await account(r, need); if (c.onlyMine) fail(403, 'You do not have access to this'); return c };
  // Somebody who only sees their own customers still sells at the till, so finding a product is open to the whole team.
  app.get(B + '/find', async r => { const c = await account(r), s = String((r.query as any).c || '').trim().slice(0, 60); if (!s) fail(400, 'Nothing was read'); return await tx(c.scope, async q => ({ code: s, rows: await find(q, s) })) });
  app.get(B + '/new', async r => { const c = await any(r, 'admin'); await limit('mz-code:' + c.account.id, 600, 10); return { code: await tx(c.scope, fresh) } });
  app.get(B + '/picture', async (r, p) => { await account(r); const s = clean((r.query as any).c); if (!s) return fail(400, 'Nothing to draw'); return p.type('image/svg+xml').header('cache-control', 'private, max-age=86400').send(barSvg(s)) });
  /** Everything that can get a label: products and their sizes. */
  app.get(B, async r => {
    const c = await any(r), z = r.query as any, off = Math.max(0, Math.floor(Number(z.offset)) || 0); return await tx(c.scope, async q => {
      const v: unknown[] = [], w = ['true']; for (const s of String(z.q || '').toLowerCase().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 5)) { v.push(`%${s.replace(/[\\%_]/g, '\\$&')}%`); w.push(`lower(concat_ws(' ', x.name, x.choice, x.sku, x.barcode)) like $${v.length}`) } if (z.state === 'none') w.push('x.barcode is null'); if (z.state === 'has') w.push('x.barcode is not null');
      const F = `(select p.id as product, null::uuid as variant, p.name, null as choice, p.sku, p.barcode, p.price::float8 as price, p.currency, p.stock, p.created_at, 0 as position from products p where p.deleted_at is null and p.kind <> 'Subscription' and not exists (select 1 from sh_variants v where v.product_id = p.id and v.is_on) union all select p.id, v.id, p.name, v.name, v.sku, v.barcode, coalesce(v.price, p.price)::float8, p.currency, v.stock, p.created_at, v.position from sh_variants v join products p on p.id = v.product_id where p.deleted_at is null and v.is_on) x where ${w.join(' and ')}`;
      return { total: (await q.one(`select count(*)::int as n from ${F}`, v))!.n, rows: (await q.all(`select * from ${F} order by x.created_at desc, x.product, x.position limit 50 offset ${off}`, v)).map(x => ({ ...x, id: x.product + (x.variant ? '.' + x.variant : '') })), papers: Object.entries(PAPERS).map(([k, x]) => [k, x.n]), none: (await q.one(`select count(*)::int as n from ${F.replace(w.join(' and '), 'x.barcode is null')}`))!.n };
    });
  });
  const pair = (s: unknown) => { const [p, v] = String(s || '').split('.'); return isId(p) && (!v || isId(v)) ? { p: p as string, v: v || null } : fail(400, 'Choose a product') };
  app.put(B + '/:id', async r => { const c = await any(r, 'admin'), { p, v } = pair((r.params as any).id), code = clean((r.body as any)?.barcode); return await tx(c.scope, async q => { await free(q, code, p, v); const x = v ? await q.one('update sh_variants set barcode = $3 where id = $1 and product_id = $2 returning name', [v, p, code]) : await q.one('update products set barcode = $2, updated_at = now() where id = $1 and deleted_at is null returning name', [p, code]); if (!x) fail(404, 'Not found'); await audit(q, r, c.me, 'Changed a barcode', x!.name, at(c)); return { barcode: code } }) });
  /** Gives every product without a barcode a number for use inside the shop. */
  app.post(B + '/fill', async r => { const c = await any(r, 'admin'), l = (Array.isArray((r.body as any)?.ids) ? (r.body as any).ids : []).slice(0, 500).map(pair); return await tx(c.scope, async q => {
    await q.all(`select pg_advisory_xact_lock(hashtext('mz-code:' || app_account()))`); let n = 0; const rows = l.length ? l : (await q.all(`select p.id as p, null::uuid as v from products p where p.deleted_at is null and p.kind <> 'Subscription' and p.barcode is null and not exists (select 1 from sh_variants v where v.product_id = p.id and v.is_on) union all select v.product_id, v.id from sh_variants v join products p on p.id = v.product_id where p.deleted_at is null and v.is_on and v.barcode is null limit 5000`));
    for (const x of rows) { const code = await fresh(q); if (await q.one(x.v ? 'update sh_variants set barcode = $2 where id = $1 and barcode is null returning id' : 'update products set barcode = $2 where id = $1 and barcode is null and deleted_at is null returning id', [x.v || x.p, code])) n++ } await audit(q, r, c.me, 'Gave products a barcode', String(n), at(c)); return { n };
  }) });
  /** Makes the invoice of a basket at the till. Names, prices and taxes come from here, never from the browser. */
  app.post(B + '/sell', async r => {
    const c = await account(r), l = (Array.isArray((r.body as any)?.lines) ? (r.body as any).lines : []).slice(0, 100); if (!l.length) fail(400, 'Scan something first'); return await tx(c.scope, async q => {
      const h = await homeOf(q, at(c)), cur = currencyOf(h), items = [], took = new Map<string, number>(); for (const x of l) {
        const n = Math.floor(Number(x?.qty)); if (!(n > 0 && n <= 1000)) fail(400, 'Enter how many', 'items'); const p = isId(x.product) ? await q.one(`select p.id, p.name || coalesce(': ' || v.name, '') as name, coalesce(v.price, p.price)::float8 as price, p.currency, p.taxed, p.unit, p.is_on, v.id as variant, case when v.id is null then p.stock else v.stock end as stock, exists (select 1 from sh_variants z where z.product_id = p.id and z.is_on) as sizes from products p left join sh_variants v on v.product_id = p.id and v.id = $2 and v.is_on where p.id = $1 and p.deleted_at is null`, [x.product, isId(x.variant) ? x.variant : null]) : null;
        if (!p) return fail(409, 'One of these products is gone. Take it out and scan it again.'); if (!p.is_on) fail(409, `This product is not for sale: ${p.name}`); if (p.unit) fail(409, 'A subscription cannot be sold here. Use a payment link.'); if (p.sizes && !p.variant) fail(409, `Choose a size or color: ${p.name}`); if (p.currency !== cur) fail(409, `This product has a price in another currency: ${p.name}`); const k = p.variant || p.id, all = (took.get(k) || 0) + n; took.set(k, all); /* the same thing can stand on two lines */ if (p.stock !== null && p.stock < all) fail(409, `There are not enough of these left: ${p.name}`);
        items.push({ product: p.id as string, name: p.name as string, qty: n, price: p.price as number, taxed: p.taxed as boolean, ...(p.variant ? { variant: p.variant as string } : {}) });
      }
      const taxes = await q.all(FIND_TAX), i = await saveInvoice(q, at(c), { title: items.length === 1 ? items[0]!.name : t(h.lang, 'Purchase in the shop'), due_on: new Intl.DateTimeFormat('en-CA', { timeZone: h.timezone }).format(new Date()), doc: { items, taxes }, user: c.me.id });
      // The sizes are written again, because an invoice does not know them. till: the stock changes once, when it is paid.
      await q.all('update invoices set doc = doc || $2::jsonb where id = $1', [i, JSON.stringify({ items: items.map(x => ({ about: null, ...x })), till: 'open' })]); const x = (await q.one('select total::float8 as total, tax::float8 as tax, number from invoices where id = $1', [i]))!; await audit(q, r, c.me, 'Made an invoice', x.number, at(c)); return { id: i, total: x.total, tax: x.tax };
    });
  });
  app.get(B + '/labels', async (r, p) => {
    const c = await any(r), z = r.query as any, k = oneOf(z.paper || 'a4_24', Object.keys(PAPERS), 'a paper'), want = String(z.l || '').split(',').filter(Boolean).slice(0, 200).map(s => { const [i, n] = s.split('*'); return { ...pair(i), n: Math.min(500, Math.max(1, Math.floor(Number(n)) || 1)) } }); if (!want.length) fail(400, 'Choose a product first'); if (want.reduce((n, x) => n + x.n, 0) > 2000) fail(400, 'Print up to 2000 labels at once');
    const { l, h } = await tx(c.scope, async q => { const rows = await q.all(`select p.id as p, null::uuid as v, p.name, null as choice, p.barcode as code, p.sku, p.price::float8 as price, p.currency from products p where p.id = any($1::uuid[]) and p.deleted_at is null union all select v.product_id, v.id, p.name, v.name, v.barcode, v.sku, coalesce(v.price, p.price)::float8, p.currency from sh_variants v join products p on p.id = v.product_id where v.id = any($2::uuid[])`, [want.map(x => x.p), want.map(x => x.v).filter(Boolean)]); return { h: await homeOf(q, at(c)), l: want.flatMap(x => { const y = rows.find(y => y.p === x.p && (y.v || null) === x.v); return y?.code ? Array(x.n).fill(y) : [] }) } });
    if (!l.length) fail(400, 'These products have no barcode yet'); return html(p, labelPage(l, k, { name: z.name !== '0', price: z.price !== '0', sku: z.sku === '1', skip: Math.min(64, Math.max(0, Math.floor(Number(z.skip)) || 0)), lang: c.me.lang || h.lang, shop: h.name }));
  });
}
