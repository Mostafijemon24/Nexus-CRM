// Barcodes, exchange rates, link pages, click maps, Google Sheets, cards for phones, moving drawings.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { outFake } from './fakes.ts';

const F = await outFake(); Object.assign(process.env, { TEST_OUT: F.url });
const { browser, done, join_, newAccount, newAgency, owner, server, tx } = await import('./setup.ts');
after(async () => { await done(); F.close() });
const eq: typeof assert.equal = assert.equal, H = 'alpha.crm.test', plat = await owner(), A = await newAgency(plat, 'Alpha', 'alpha'), Z = await newAgency(plat, 'Zeta', 'zeta'), acc = await newAccount(A.b, 'Riverside'), acc2 = await newAccount(A.b, 'Other'), P = `/api/accounts/${acc}`, P2 = `/api/accounts/${acc2}`;
const tom = await join_(A.b, H, P + '/team', 'tom@river.example', 'user'), mia = await join_(A.b, H, P + '/team', 'mia@river.example', 'user', { only_assigned: true });
const good = async (r: any) => { const x = await r; eq(x.status, 200, JSON.stringify(x.json) + String(x.raw?.body).slice(0, 300)); return x.json }, bad = async (r: any, status: number, what?: RegExp) => { const x = await r; eq(x.status, status, JSON.stringify(x.json)); if (what) assert.match(x.json.error, what); return x.json };
const q = (s: string, v: any[] = [], account = acc) => tx({ scope: 'account', agency: A.id, account }, x => x.all<any>(s, v)), one = async (s: string, v: any[] = []) => (await q(s, v))[0];
const add = async (name: string, x: object = {}) => (await good(A.b.post(P + '/contacts', { name, ...x }))).id as string;

/* ---- Barcodes ---- */
const C = await import('../server/more1/codes.ts');
/** A picture of the bars as a camera sees it: small, turned, blurred, with shade on one side and noise. */
function photo(bits: string, o: { px: number; deg?: number; blur?: number; noise?: number; shade?: number; up?: boolean; flip?: boolean }) {
  const w = 900, h = 420, g = new Uint8ClampedArray(w * h), a = (o.deg || 0) * Math.PI / 180 + (o.flip ? Math.PI : 0), n = bits.length, bl = o.blur || 0; let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647 - .5;
  const at = (x: number, y: number) => { const u = x * Math.cos(a) + y * Math.sin(a), v = -x * Math.sin(a) + y * Math.cos(a), i = Math.floor(u / o.px + n / 2); return Math.abs(v) < 110 && bits[i] === '1' ? 35 : 215 };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, k = 0; for (let d = -1; d <= 1; d += .5) { s += at(x - w / 2 + d * bl, y - h / 2); k++ } g[y * w + x] = s / k * (1 - (o.shade || 0) * x / w) + rnd() * (o.noise || 0) }
  if (!o.up) return { g, w, h }; const t = new Uint8ClampedArray(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) t[x * h + y] = g[y * w + x]!; return { g: t, w: h, h: w };
}
test('our own reader finds the codes that we print, in bad pictures too, and nothing where there is nothing', () => {
  const s = readFileSync('web/js/more1-scan.js', 'utf8'), src = s.slice(s.indexOf('const MZE='), s.indexOf('let MZBD')), read = vm.runInNewContext(src + ';(p=>mzRead(p.g,p.w,p.h))', { Uint8ClampedArray, Float32Array }) as (p: object) => string;
  for (const [code, want] of [['4006381333931', ''], ['036000291452', '0036000291452'], ['96385074', ''], ['5901234123457', ''], ['2012345678900', ''], ['ABC-1234', ''], ['Shelf 7/b', ''], ['12345678', ''], ['00123456789012', '']] as const) {
    const b = '0'.repeat(20) + C.barsOf(code) + '0'.repeat(20), px = b.length > 190 ? 3 : 4, exp = want || code; eq(read(photo(b, { px })), exp, code);
    eq(read(photo(b, { px: px * .62, blur: 1.2, noise: 30, shade: .45, deg: 6 })), exp, code + ' in a bad picture'); eq(read(photo(b, { px, flip: true, noise: 16 })), exp, code + ' upside down'); eq(read(photo(b, { px: 2, up: true })), exp, code + ' standing');
  }
  eq(read(photo('0', { px: 3, noise: 90 })), ''); eq(read(photo('10'.repeat(60), { px: 4 })), ''); eq(read(photo('0'.repeat(20) + C.ean('4006381333932') + '0'.repeat(20), { px: 4 })), '', 'a wrong last number is not read');
});

let pen = '', shirt: any;
test('a barcode belongs to one product, with checks, and is found with and without the zero in front', async () => {
  const M = P + '/money', base = { kind: 'Physical', currency: 'USD', price: 250, stock: 5 }; await bad(A.b.post(M + '/products', { ...base, name: 'Pen', barcode: '4006381333932' }), 400, /last number/); pen = (await good(A.b.post(M + '/products', { ...base, name: 'Pen', barcode: ' 036000-291452 ', sku: 'PEN-1' }))).id;
  await bad(A.b.post(M + '/products', { ...base, name: 'Other pen', barcode: '0036000291452' }), 409, /another product already: Pen/); await good(A.b.put(`${M}/products/${pen}`, { ...base, name: 'Pen', sku: 'PEN-1' })); eq((await one('select barcode from products where id = $1', [pen])).barcode, '036000291452', 'a form without the field leaves the code');
  for (const c of ['036000291452', '0036000291452', 'pen-1']) eq((await good(tom.get(`${P}/barcodes/find?c=${c}`))).rows[0].product, pen, c); eq((await good(mia.get(P + '/barcodes/find?c=pen-1'))).rows.length, 1, 'at the till everybody finds products'); eq((await good(A.b.get(P2 + '/barcodes/find?c=pen-1'))).rows.length, 0); await bad(Z.b.get(P + '/barcodes/find?c=pen-1'), 404);
  const S = P + '/shop-goods', v = (x: object[]) => ({ ...base, name: 'Shirt', price: 2000, stock: '', options: [{ name: 'Size', values: ['S', 'M'] }], variants: x }); await bad(A.b.post(S, v([{ picks: ['S'], barcode: '96385074' }, { picks: ['M'], barcode: '96385074' }])), 400, /same barcode/); await bad(A.b.post(S, v([{ picks: ['S'], barcode: '036000291452' }, { picks: ['M'] }])), 409, /Pen/);
  const id = (await good(A.b.post(S, v([{ picks: ['S'], stock: 3, barcode: '96385074' }, { picks: ['M'], stock: 3 }])))).id; shirt = await good(A.b.get(`${S}/${id}`)); await good(A.b.put(`${S}/${id}`, v([{ picks: ['S'], stock: 3, stock_was: 3, barcode: '96385074' }, { picks: ['M'], stock: 3, stock_was: 3, barcode: 'SHIRT-M' }]))); const f = (await good(tom.get(P + '/barcodes/find?c=96385074'))).rows[0]; eq(f.choice, 'S'); eq(f.stock, 3); eq(f.price, 2000);
  const n = (await good(A.b.get(P + '/barcodes/new'))).code; assert.match(n, /^2\d{12}$/); assert.ok(C.isEan(n)); await bad(tom.get(P + '/barcodes/new'), 403); await good(A.b.post(M + '/products', { ...base, name: 'Without' })); const l = await good(tom.get(P + '/barcodes')); eq(l.total, 4); eq(l.none, 1); eq((await good(A.b.post(P + '/barcodes/fill', {}))).n, 1); eq((await good(tom.get(P + '/barcodes?state=none'))).rows.length, 0); await bad(tom.put(`${P}/barcodes/${pen}`, { barcode: '' }), 403);
  const csv = 'name,price,barcode\nCup,3,5901234123457\nCup again,3,5901234123457\nBroken,3,5901234123450'; await good(A.b.post(M + '/products/import', { csv })); assert.deepEqual((await q(`select name, barcode from products where name in ('Cup', 'Cup again', 'Broken') order by name`)).map(x => x.barcode), [null, '5901234123457', null]);
});
test('labels are printed for what was chosen', async () => {
  const id = `${shirt.id}.${shirt.variants[0].id}`, r = await tom.get(`${P}/barcodes/labels?paper=a4_65&skip=3&l=${pen}*2,${id}*1`); eq(r.status, 200); const h = r.raw.body as string; eq(h.split('class="lb"').length - 1, 3); assert.match(h, /Shirt: S/); assert.match(h, /\$2\.50/); eq(h.split('<svg').length - 1, 3); await bad(tom.get(P + '/barcodes/labels'), 400); await bad(tom.get(`${P}/barcodes/labels?l=${pen}*501,${pen}*500,${pen}*500,${pen}*501,${pen}*400`), 400, /2000/); await bad(A.b.get(`${P2}/barcodes/labels?l=${pen}`), 400); const s = await tom.get(P + '/barcodes/picture?c=96385074'); assert.match(String(s.raw.headers['content-type']), /svg/);
});
test('the till: prices from the server, the stock goes down once when it is paid', async () => {
  const M = P + '/money', S = P + '/barcodes/sell'; await good(A.b.post(M + '/taxes', { name: 'VAT', rate: 10, included: false, usual: true })); await bad(mia.post(S, { lines: [] }), 400); await bad(tom.post(S, { lines: [{ product: shirt.id, qty: 1 }] }), 409, /size or color/); await bad(tom.post(S, { lines: [{ product: pen, qty: 6 }] }), 409, /not enough/); await bad(A.b.post(P2 + '/barcodes/sell', { lines: [{ product: pen, qty: 1 }] }), 409, /gone/);
  const V = shirt.variants[0].id, r = await good(tom.post(S, { lines: [{ product: pen, qty: 2, price: 1 }, { product: shirt.id, variant: V, qty: 1 }] })); eq(r.total, 2750); eq((await one('select stock from products where id = $1', [pen])).stock, 5, 'nothing leaves before it is paid');
  await good(tom.post(`${M}/invoices/${r.id}/send`, { by: 'Link' })); await good(tom.post(`${M}/invoices/${r.id}/paid`, { amount: 1000, method: 'Cash' })); eq((await one('select stock from products where id = $1', [pen])).stock, 5); await good(tom.post(`${M}/invoices/${r.id}/paid`, { amount: 1750, method: 'Cash' })); const n = async () => [(await one('select stock from products where id = $1', [pen])).stock, (await one('select stock from sh_variants where id = $1', [V])).stock]; assert.deepEqual(await n(), [3, 2]);
  await q(`update invoices set status = 'Sent' where id = $1`, [r.id]); await q(`update invoices set status = 'Paid' where id = $1`, [r.id]); assert.deepEqual(await n(), [3, 2], 'only once');
});
test('what arrives goes to the size that was ordered', async () => {
  const s = (await good(A.b.post(P + '/suppliers', { name: 'Big Store' }))).id, V = shirt.variants[1].id, U = P + '/purchases', o = await good(A.b.post(U, { supplier_id: s, currency: 'USD', lines: [{ product_id: shirt.id, variant_id: V, qty: 4, cost: '5' }, { product_id: pen, variant_id: V, qty: 1, cost: '1' }] })), l = (await good(A.b.get(U))); eq(l.rows[0].lines[0].name, 'Shirt: M'); eq(l.rows[0].lines[1].variant_id, undefined); assert.ok(l.products.find((x: any) => x.variant === V && x.barcode === 'SHIRT-M')); assert.ok(l.low.some((x: any) => x.name === 'Shirt: S')); await good(A.b.post(`${U}/${o.id}/order`, {})); await good(A.b.post(`${U}/${o.id}/receive`, { got: [3, 1] })); eq((await one('select stock from sh_variants where id = $1', [V])).stock, 6); eq((await one('select stock from products where id = $1', [pen])).stock, 4);
});
