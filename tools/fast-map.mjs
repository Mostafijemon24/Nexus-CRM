// Writes web/js/fast-map.js: what each screen of the menu asks the server for, and its title where that is not the word in the menu.
// Run it against an account with data after screens were added: node tools/fast-map.mjs <address> <email> <password> [<address> <email> <password>]
// Needs Playwright. An address that is missing or out of date only makes the first opening of that screen slower.
import { createRequire } from 'node:module'; import { readFileSync, writeFileSync } from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright'), b = await chromium.launch(), out = {}, a = process.argv.slice(2);
await Promise.all([...Array(a.length)].map((_, n) => n).flatMap(n => n % 3 ? [] : [0, 1, 2].map(k => [n, k])).map(async ([i, part]) => {
  const c = await b.newContext({ viewport: { width: 1360, height: 860 } }), p = await c.newPage(); await p.goto(a[i]); await p.fill('form [name=email]', a[i + 1]); await p.fill('form [name=pw]', a[i + 2]); await p.locator('form button[type=submit]').first().click(); await p.waitForFunction(() => ST.boot?.me); await p.waitForTimeout(1500);
  Object.assign(out, await p.evaluate(async part => {
    const o = {}, wait = ms => new Promise(r => setTimeout(r, ms)); if (ST.boot.accounts[0]) useAcc(ST.boot.accounts[0].id); await wait(1500);
    for (const r of Object.keys(ROUTES).filter((_, n) => n % 3 === part)) { if (!can(r) || !navGroup(r) || SCREENS[r].full) continue; faClear(); FA.learn.clear(); FA.q = []; go(r); for (let n = 0; n < 60 && !(ST.route === r && !document.querySelector('#view .sk') && !FA.rec); n++) await wait(60); await wait(40);
      const acc = ST.acc?.id, u = [...FA.learn.values()].flat().map(x => x.replace(`/api/accounts/${acc}`, '@')).filter(x => !/\d{4}-\d\d|\d{10}|[0-9a-f]{8}-[0-9a-f]{4}/.test(x)), h = document.querySelector('#view .phead h1')?.firstChild?.textContent.trim(), e = {}; if (u.length) e.u = u; if (h && h !== ROUTES[r].l) e.t = h; if (e.u || e.t) o[r] = e }
    return o }, part));
  await c.close();
}));
await b.close(); writeFileSync(new URL('../web/js/fast-map.js', import.meta.url), '// Made by tools/fast-map.mjs: what each screen of the menu asks for (@ is the account), and its title where that is another word than in the menu.\nconst FAMAP={\n' + Object.entries(out).sort(([x], [y]) => x < y ? -1 : 1).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(',\n') + '};\n'); console.log(Object.keys(out).length, 'screens');
