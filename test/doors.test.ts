// @ts-nocheck
// Tries every address of the program: without a login, with the login of another agency, with too few rights, and with empty input.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { outFake } from './fakes.ts';

const F = await outFake(); process.env.TEST_OUT = F.url;
const { browser, done, join_, newAccount, newAgency, owner, server, tx } = await import('./setup.ts');
after(async () => { await done(); F.close() });
const p = await owner(), one = await newAgency(p, 'Blue Harbor', 'blue'), two = await newAgency(p, 'Green Hill', 'green'), acc = await newAccount(one.b, 'Riverbend Dental'), H = 'blue.crm.test';
const user = await join_(one.b, H, `/api/accounts/${acc}/team`, 'user@riverbend.example', 'user'), free = () => tx({ scope: 'auth' }, q => q.all('delete from attempts')).catch(() => {});
const ID = '00000000-0000-4000-8000-000000000001', list = server.doors.filter(([, u]) => u.startsWith('/api/') && !u.startsWith('/api/v1/')), fill = (u, a = acc) => u.replace(':acc', a).replace(/:[a-z_]+(\([^)]*\))?/gi, ID).replace('*', 'x');
const go = async (b, m, u) => { const r = await ({ GET: b.get, POST: b.post, PUT: b.put, DELETE: b.del }[m] || b.post)(fill(u), m === 'GET' ? undefined : {}); return r.status };
const each = async (b, l, f) => { const bad = []; let n = 0; for (const [m, u] of l) { if (n++ % 40 === 0) await free(); const s = await go(b, m, u); if (!f(s, m, u)) bad.push(`${m} ${u} ${s}`) } return bad };

test('nobody gets in without a login', async () => {
  const open = await each(browser(H), list, s => [400, 401, 403, 404, 405, 409, 410, 415, 429].includes(s)); assert.deepEqual(open.filter(x => /\/api\/(accounts|agency|platform)\//.test(x)), []);
});
test('another agency does not get in', async () => { const l = list.filter(([, u]) => u.startsWith('/api/accounts/:acc')); const b = two.b; assert.ok(l.length > 500); assert.deepEqual(await each(b, l, s => [401, 403, 404].includes(s)), []) });
test('a member of one account reaches neither the agency nor the platform', async () => { assert.deepEqual(await each(user, list.filter(([, u]) => /^\/api\/(agency|platform)/.test(u)), s => [401, 403, 404].includes(s)), []); assert.deepEqual(await each(one.b, list.filter(([, u]) => /^\/api\/platform/.test(u)), s => [401, 403, 404].includes(s)), []) });
test('empty input never breaks the server', async () => { const skip = /logout|DELETE \/api\/(agency|me)|auth\//; const l = list.filter(([m, u]) => !skip.test(m + ' ' + u)); const bad = [...await each(one.b, l, s => s < 500 || s === 502 || s === 503), ...await each(p, l.filter(([, u]) => u.startsWith('/api/platform')), s => s < 500 || s === 502 || s === 503)]; assert.deepEqual(bad, []) });
