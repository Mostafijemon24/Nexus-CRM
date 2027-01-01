// The rules of docs/MOTION.md that can be checked without a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { draw } from '../server/draw.ts';

const css = readFileSync('web/css/motion.css', 'utf8'), js = readFileSync('web/js/motion.js', 'utf8');

test('every movement that is used exists, and none is left over', () => {
  for (const f of readdirSync('web/css').filter(x => x.endsWith('.css'))) {
    const t = readFileSync('web/css/' + f, 'utf8'), made = new Set([...t.matchAll(/@keyframes\s+((?:mo|fo|px|mp)-[\w-]+)/g)].map(x => x[1])), used = new Set([...t.matchAll(/animation(?:-name)?:([^;}]+)/g)].flatMap(x => [...x[1]!.matchAll(/(?<![\w-])((?:mo|fo|px|mp)-[a-z\d]+)(?![\w(-])/g)].map(y => y[1])));
    for (const u of used) assert(made.has(u), `${f}: ${u} is used and not there`);
    if (f === 'motion.css') for (const m of made) assert(used.has(m), `${m} is not used`);
  }
});

test('motion takes its colours from the kit', () => {
  const own = css.replace(/url\("[^"]*"\)/g, '').match(/#[\da-f]{3,8}\b/gi) || [];
  assert.deepEqual([...new Set(own)].sort(), ['#0b1a12', '#1a9d5c', '#2fb674'], 'only the signs on the dark message and the dot of who is there');
});

test('less movement is respected', () => {
  assert.match(css, /prefers-reduced-motion:reduce/); assert.match(js, /prefers-reduced-motion:reduce/);
  for (const f of ['form.css', 'page-parts.css', 'members-portal.css']) assert.match(readFileSync('web/css/' + f, 'utf8'), /prefers-reduced-motion/);
});

test('effects under the mouse: one for a part, only known ones, never in an email', () => {
  const html = (hv: unknown, k = 'page') => draw.docHTML({ k, th: {}, s: [{ id: 's1', cols: [[{ id: 'b1', t: 'Headline', x: 'Hello', an: { hv } }]] }] }, { live: {} });
  for (const k of draw.pxHv) { const h = html(k); assert.equal(h.split('px-hv-').length, 2, k); assert(h.includes('px-hv-' + k)) }
  for (const bad of ['"><b>', 'constructor', 7, ['lift'], null]) assert(!html(bad).includes('px-hv'), String(bad));
  assert(!html('lift', 'email').includes('px-hv'));
});

test('pictures that stay', () => {
  const h = draw.docHTML({ k: 'page', th: {}, s: [{ id: 's1', cols: [[{ id: 'b1', t: 'Pictures that stay', it: [['One', '<img src=x onerror=alert(1)>', '"><i>'], ['Two', '', '']] }]] }] }, { live: {} });
  assert.equal(h.split('class="px-stay"').length, 3); assert(!h.includes('<img src=x') && !h.includes('"><i>'));
});
