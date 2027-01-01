// What can be checked without a browser about the builders on small screens and the handles on the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const r = (f: string) => readFileSync(f, 'utf8'), fluid = r('web/js/fluid.js'), direct = r('web/js/direct.js');
const all = readdirSync('web/js').filter(f => f.endsWith('.js')).map(f => r('web/js/' + f)).join('\n');
const bar = fluid.slice(fluid.indexOf('const flSel='), fluid.indexOf('/* ---- The bar, the sheet'));
const icons = new Set([...r('web/js/icons.js').matchAll(/'([a-z0-9-]+)':/g)].map(m => m[1]));

test('every button of the bar does something, has an icon and has words in every language', () => {
  const b = [...bar.matchAll(/\['([a-z0-9-]+)','([A-Z][^']*)',(?:'([a-z]+\d?)[:']|\w+)/g)];
  assert(b.length > 35, 'the list is read');
  for (const [, icon, , act] of b) { assert(icons.has(icon!), 'icon ' + icon); if (act) assert(new RegExp(`\\b${act}[:=(]|ACT\\.${act}=`).test(all), 'action ' + act); }
  const words = new Set([...b.map(m => m[2]!), ...[...(fluid + direct).matchAll(/(?:aria-label="|drBtn\('\w+',')([A-Z][^"'$]+)/g)].map(m => m[1]!)]);
  for (const l of readdirSync('web/js/lang')) { const t = r('web/js/lang/' + l); for (const w of words) assert(t.includes(JSON.stringify(w) + ':'), l + ': ' + w); }
});

test('every builder that has panels has a bar', () => {
  const known = ['build', 'form', 'wf-edit', 'studio-edit', 'ivr-edit', 'document'];
  for (const k of known) assert(all.includes(`scr('${k}'`) && new RegExp(`(^|\\n)'?${k}'?:\\(\\)=>`).test(bar), 'no bar for ' + k);
  const files = readdirSync('web/js').filter(f => f.endsWith('.js') && /<div class="(?:bld|fb)[ "]/.test(r('web/js/' + f))).sort();
  assert.deepEqual(files, ['designer.js', 'flowbuild.js', 'form-build.js', 'formbuild.js', 'papers.js', 'talk-agent.js', 'talk-menu.js'].filter(f => files.includes(f)), 'a new builder needs a bar in fluid.js');
});

test('fingers: fields do not make an iPhone zoom, and movement can be turned off', () => {
  const css = r('web/css/fluid.css');
  assert.match(css, /pointer:coarse[\s\S]*font-size:16px/); assert.match(css, /prefers-reduced-motion:reduce/);
});

test('both files are loaded, after what they build on', () => {
  const h = r('web/index.html');
  assert(h.indexOf('/js/fluid.js') > h.indexOf('/js/papers.js') && h.indexOf('/js/direct.js') > h.indexOf('/js/fluid.js'));
  for (const f of ['fluid', 'direct']) assert(h.includes(`/css/${f}.css`));
});

test('the booking page of a customer loads without the builders', () => {
  const h = r('web/book.html'), own = new Set(h.match(/js\/[a-z-]+\.js/g)); assert(!own.has('js/fluid.js'));
  for (const f of own) for (const m of r('web/' + f).matchAll(/(.{0,32})\b(flSync|flSheet|drAfter)\(/g)) assert.match(m[1]!, /typeof \w+==='function'&&$/, `${f} calls ${m[2]}, which the booking page does not have`);
});

test('a second finger on a handle turns the pull into a zoom', () => {
  assert.match(r('web/js/direct.js'), /'pointerdown',e=>\{if\(!e\.isPrimary\)return drEnd\(\)/);
});
