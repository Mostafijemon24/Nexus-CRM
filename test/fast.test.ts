// Screens that open at once: the program in one piece, what is kept and what is not, and the first minutes with the guide.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { brotliDecompressSync } from 'node:zlib';
const S = await import('./setup.ts');
after(S.done); const eq: (a: any, b: any, m?: any) => void = assert.deepEqual;
const read = (f: string) => readFileSync('web/' + f, 'utf8'), p = await S.owner(), { b: ag } = await S.newAgency(p, 'North', 'north');
const ask = (url: string, headers: Record<string, string> = {}) => S.server.inject({ method: 'GET', url, headers: { host: 'north.crm.test', ...headers } });

test('the first page asks for one script and one style, which never change under their address', async () => {
  const h = await ask('/'), t = h.body, js = [...t.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]!), css = [...t.matchAll(/stylesheet" href="([^"]+)"/g)].map(m => m[1]!);
  eq([h.statusCode, js.length, css.length], [200, 1, 1]); assert.match(js[0]!, /^\/js\/all-[0-9a-f]{16}\.js$/); eq((await ask('/', { 'if-none-match': String(h.headers.etag) })).statusCode, 304);
  for (const u of [js[0]!, css[0]!]) { const a = await ask(u, { 'accept-encoding': 'br' }); eq(a.statusCode, 200); assert.match(String(a.headers['cache-control']), /immutable/); eq(brotliDecompressSync(a.rawPayload).toString(), (await ask(u)).body) }
  const all = (await ask(js[0]!)).body; for (const m of read('index.html').matchAll(/<script src="\/(js\/[^"]+)"/g)) assert.ok(all.includes(read(m[1]!).trim()), m[1] + ' is in it');
  eq((await ask('/js/all-0000000000000000.js')).statusCode, 404);
});
test('a language comes as data, complete, and nothing else can be asked for there', async () => {
  const I: any = {}, J: any = {}; new Function('I18N', (await ask('/js/lang/bn.js')).body)(I); new Function('I18N', read('js/lang/bn.js'))(J); eq(I.bn, J.bn);
  assert.match(String((await ask('/js/lang/bn.js?v=1')).headers['cache-control']), /immutable/); for (const u of ['/js/lang/xx.js', '/js/lang/..%2fapp.js']) eq((await ask(u)).statusCode, 404, u);
});
test('every address on the map is one that the server answers, and heartbeats are not on it', async () => {
  const M: any = new Function(read('js/fast-map.js') + ';return FAMAP')(), app = read('js/app.js'); assert.ok(Object.keys(M).length > 200);
  const urls = new Set<string>(Object.values(M).flatMap((x: any) => x.u || [])); for (const u of urls) assert.ok(!/\/pulse\b|\/report\/me$|^\/api\/boot/.test(u), u);
  for (const r of ['dashboard', 'contacts', 'inbox', 'a-dashboard', 'a-accounts', 'p-home']) assert.ok(M[r]?.u?.length, r);
  const acc = await S.newAccount(ag, 'Bakery'); let n = 0; for (const u of urls) { const own = /^\/api\/platform/.test(u) ? p : ag, a = await own.get(u.replace('@', `/api/accounts/${acc}`)); if (/^@|^\/api\/(agency|platform)/.test(u)) { n++; assert.ok(![404, 500].includes(a.status), `${u}: ${a.status}`) } } assert.ok(n > 150); assert.ok(app.includes('faTake(') && app.includes('faWrote('));
});
test('what is kept: gone after a change, never kept in health accounts ahead of time, cleared with the login', () => {
  const go = (hipaa: boolean) => { const asked: string[] = [], doc = { addEventListener() {}, hidden: false }; const f = new Function('document', 'addEventListener', 'navigator', 'FAMAP', 'ROUTES', 'can', 'ST', 'RP', 'fetch', 'popEl', '$', 'SCREENS', 'navGroup', 'setTimeout', read('js/fast.js') + ';return{FA,faPut,faTake,faWrote,faClear,faQuiet}'); return f(doc, () => {}, {}, {}, {}, () => true, { level: 'sub', acc: { id: 'a1' }, boot: { me: {} } }, { acc: 'a1', hipaa, last: 0 }, (u: string) => { asked.push(u) }, null, () => null, {}, () => null, () => 0) };
  const x = go(false); eq(x.faQuiet(), false); eq(go(true).faQuiet(), true);
  const u = '/api/accounts/a1/contacts?page=1', v = '/api/accounts/a1/deals'; x.faPut(u, '[1]'); x.faPut(v, '[2]'); x.faPut('/api/boot', '{}'); eq([...x.FA.m.keys()], [u, v]);
  x.faWrote('/api/accounts/a1/contacts/7'); eq([...x.FA.m.keys()], [v]); x.faWrote('/api/auth/login'); eq(x.FA.m.size, 0);
});
test('a wrong address gives a page with a way home, in the language of the visitor; programs get JSON', async () => {
  const h = await ask('/nothing-here', { accept: 'text/html', 'accept-language': 'bn' }); eq(h.statusCode, 404); assert.match(h.body, /href="\/"/); assert.ok(h.body.includes('হোম পেজে যান')); const I: any = {}; new Function('I18N', read('js/lang/bn.js'))(I); assert.ok(h.body.includes(I.bn['This page does not exist']) && !h.body.includes('does not exist'));
  const j = await ask('/api/nothing-here', { accept: 'text/html' }); eq(j.statusCode, 404); assert.match(String(j.headers['content-type']), /json/); eq((await ask('/nothing-here')).json().error, 'Not found');
});
test('the welcome is remembered for each level and keeps the rest of the look', async () => {
  await ag.put('/api/me/profile', { part: 'look', pins: ['a-team'] }); await ag.put('/api/me/profile', { part: 'look', hello: ['agency', 'nonsense', 'sub'] }); const l = (await ag.get('/api/boot')).json.me.look; eq([l.hello, l.pins], [['sub', 'agency'], ['a-team']]);
});
test('guide: film, subtitles and chapters are there, and every step of the tours leads to a screen', () => {
  for (const f of ['guide.mp4', 'guide.jpg', 'guide.en.vtt', 'tour.mp4']) assert.ok(existsSync('web/media/' + f), f); eq(readdirSync('web/media').filter(f => /\.(mp4|vtt)$/.test(f)).sort(), ['guide.en.vtt', 'guide.mp4', 'tour.mp4'], 'the films speak American English only'); assert.match(read('media/guide.en.vtt'), /^WEBVTT\n\n/); assert.ok(!/\d,\d{3} -->/.test(read('media/guide.en.vtt')));
  const w = read('js/welcome.js'), app = read('js/app.js'), at = [...w.slice(w.indexOf('GDCH='), w.indexOf('GDW=')).matchAll(/\[(\d+),'/g)].map(m => +m[1]!); eq(at.length, 22); eq(at, [...at].sort((a, b) => a - b));
  for (const m of w.slice(0, w.indexOf('const GDCH')).matchAll(/\['((?:a|p)-[a-z]+)',(?:GDANY|'[#.])/g)) assert.ok(app.includes(`'${m[1]}'`), m[1]);
});
