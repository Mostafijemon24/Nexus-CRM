import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { browser, done, join_, newAccount, newAgency, owner, pool, PW, tok, tx } from './setup.ts';
const { totp, unb32 } = await import('../server/crypto.ts');
after(done);
const eq: typeof assert.equal = assert.equal;

const wrong = await browser('crm.test').post('/api/auth/setup', { code: 'guess-guess', name: 'X', email: 'x@x.example', password: PW });
const plat = await owner(), A = await newAgency(plat, 'Alpha Media', 'alpha'), B = await newAgency(plat, 'Beta Media', 'beta');
const a1 = await newAccount(A.b, 'Alpha One'), a2 = await newAccount(A.b, 'Alpha Two'), b1 = await newAccount(B.b, 'Beta One');
const cb = (await B.b.post(`/api/accounts/${b1}/contacts`, { name: 'Bella Secret', email: 'bella@b.example', phone: '+1 555 010 2000' })).json.id;
const ca = (await A.b.post(`/api/accounts/${a1}/contacts`, { name: 'Adam One', email: 'adam@a.example' })).json.id;

test('setup needs the code and works once', async () => { eq(wrong.status, 400); eq((await browser('crm.test').post('/api/auth/setup', { code: 'setup-code-1', name: 'X', email: 'x@x.example', password: PW })).status, 409) });

test('an agency can never reach another agency', async () => {
  for (const [m, u, b] of [['get', `/api/accounts/${b1}/contacts`], ['get', `/api/accounts/${b1}/contacts/${cb}`], ['get', `/api/accounts/${a1}/contacts/${cb}`], ['put', `/api/accounts/${a1}/contacts/${cb}`, { name: 'Taken' }], ['post', `/api/accounts/${a1}/contacts/${cb}/notes`, { body: 'x' }], ['get', `/api/accounts/${b1}/team`], ['get', `/api/accounts/${b1}/backup`], ['get', `/api/accounts/${b1}/audit`], ['post', `/api/agency/accounts/${b1}/status`, { status: 'Suspended' }], ['del', `/api/agency/accounts/${b1}`, { name: 'Beta One' }], ['get', '/api/platform/agencies'], ['get', '/api/platform/backup']] as const) eq((await (A.b as any)[m](u, b)).status, u.includes('platform') ? 403 : 404, `${m} ${u}`);
  eq((await A.b.post(`/api/accounts/${a1}/contacts/bulk`, { do: 'delete', ids: [cb] })).json.n, 0); eq((await B.b.get(`/api/accounts/${b1}/contacts/${cb}`)).json.name, 'Bella Secret');
  // A login cookie from one address does not work at another.
  const x = browser('beta.crm.test'); x.cookie = A.b.cookie; eq((await x.get('/api/agency/accounts')).status, 401);
  // Somebody with a login elsewhere cannot log in here, and is told nothing about why.
  const y = await browser('beta.crm.test').post('/api/auth/login', { email: 'boss@alpha.example', password: PW }), z = await browser('beta.crm.test').post('/api/auth/login', { email: 'nobody@x.example', password: PW }); eq(y.status, 401); assert.deepEqual(y.json, z.json);
});

test('the database itself refuses, even when the code forgets a filter', async () => {
  const s = { scope: 'account', agency: A.id, account: a1 } as const;
  assert.deepEqual((await tx(s, q => q.all('select name from contacts'))).map(x => x.name), ['Adam One']);
  eq((await tx(s, q => q.all('update contacts set name = $1 returning id', ['x']))).length, 1); await tx(s, q => q.all(`update contacts set name = 'Adam One'`));
  await assert.rejects(tx(s, q => q.all('insert into contacts (agency_id, account_id, name) values ($1, $2, $3)', [B.id, b1, 'x'])), /row-level security/);
  await assert.rejects(tx(s, q => q.all('insert into notes (agency_id, account_id, contact_id, body) values ($1, $2, $3, $4)', [A.id, a1, cb, 'x'])), /foreign key/);
  eq((await tx({ scope: 'agency', agency: A.id }, q => q.all('select 1 from contacts'))).length, 0); eq((await tx({ scope: 'platform' }, q => q.all('select 1 from contacts'))).length, 0);
  for (const sc of [s, { scope: 'agency', agency: A.id } as const, { scope: 'platform' } as const]) eq((await tx(sc, q => q.all('select 1 from user_secrets'))).length, 0);
  eq((await pool.query('select 1 from contacts')).rowCount, 0); eq((await pool.query('select 1 from agencies')).rowCount, 0);
  await assert.rejects(tx({ scope: 'platform' }, q => q.all('delete from audit_log')), /permission denied/); await assert.rejects(tx({ scope: 'platform' }, q => q.all(`update audit_log set who = 'x'`)), /permission denied/);
  const no = (await pool.query(`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where nspname = 'public' and relkind = 'r' and not relrowsecurity and relname <> 'migrations'`)).rows; assert.deepEqual(no, [], 'every table has row level security');
});

test('roles', async () => {
  const team = `/api/accounts/${a1}/team`, user = await join_(A.b, 'alpha.crm.test', team, 'uma@a.example', 'user', { only_assigned: true }), adm = await join_(A.b, 'alpha.crm.test', team, 'andy@a.example', 'admin'), staff = await join_(A.b, 'alpha.crm.test', '/api/agency/team', 'sam@a.example', 'staff'), boss2 = await join_(A.b, 'alpha.crm.test', '/api/agency/team', 'ada@a.example', 'admin');
  eq((await user.get(`/api/accounts/${a2}/contacts`)).status, 404); eq((await user.get(`/api/accounts/${a1}/contacts/${ca}`)).status, 404, 'only assigned'); eq((await user.get(`/api/accounts/${a1}/contacts`)).json.total, 0);
  const own = (await user.post(`/api/accounts/${a1}/contacts`, { name: 'Mine' })).json.id; eq((await user.get(`/api/accounts/${a1}/contacts`)).json.total, 1); eq((await user.get(`/api/accounts/${a1}/contacts/${own}`)).status, 200);
  for (const u of ['team', 'backup', 'audit', 'contacts/export']) eq((await user.get(`/api/accounts/${a1}/${u}`)).status, 403, u); eq((await user.put(`/api/accounts/${a1}/profile`, { name: 'x', timezone: 'UTC' })).status, 403); eq((await user.get('/api/agency/team')).status, 403);
  eq((await adm.get(team)).status, 200); eq((await adm.get('/api/agency/accounts')).status, 403); eq((await adm.get(`/api/accounts/${a2}/contacts`)).status, 404);
  eq((await staff.get(`/api/accounts/${a1}/contacts`)).status, 404); eq((await staff.get('/api/boot')).json.accounts.length, 0); eq((await staff.get('/api/agency/team')).status, 403);
  const p = (await A.b.get('/api/agency/team')).json.people, boss = p.find((x: any) => x.role === 'owner');
  eq((await boss2.del('/api/agency/team/' + boss.id)).status, 403); eq((await boss2.put('/api/agency/team/' + boss.id, { role: 'staff' })).status, 403); eq((await boss2.post('/api/agency/team', { email: 'q@q.example', role: 'owner' })).status, 400); eq((await boss2.post(`/api/agency/team/${boss.id}/reset`)).status, 403);
  eq((await A.b.del('/api/agency/team/' + boss.id)).status, 409, 'last owner stays');
  await A.b.del('/api/agency/team/' + p.find((x: any) => x.email === 'ada@a.example').id); eq((await boss2.get('/api/agency/team')).status, 403, 'removed people are out at once');
});

test('no agency can take over a login that is used elsewhere', async () => {
  const r = await A.b.post('/api/agency/team', { email: 'boss@beta.example', role: 'staff' }), n = browser('alpha.crm.test');
  eq((await n.post('/api/auth/accept', { token: tok(r.json.link), name: 'x', password: 'a new password' })).status, 401); eq((await n.post('/api/auth/accept', { token: tok(r.json.link), password: PW })).status, 200);
  const m = (await A.b.get('/api/agency/team')).json.people.find((x: any) => x.email === 'boss@beta.example'); eq((await A.b.post(`/api/agency/team/${m.id}/reset`)).status, 403);
  eq((await browser('beta.crm.test').post('/api/auth/accept', { token: tok(r.json.link), password: PW })).status, 404, 'a link works once');
  const s = (await A.b.get('/api/agency/team')).json.people.find((x: any) => x.email === 'sam@a.example'), l = await A.b.post(`/api/agency/team/${s.id}/reset`), k = browser('alpha.crm.test'); eq((await k.post('/api/auth/reset', { token: tok(l.json.link), password: 'another good one' })).status, 200); eq((await k.post('/api/auth/login', { email: 'sam@a.example', password: 'another good one' })).status, 200);
});

test('changes from another site or subdomain are blocked', async () => {
  eq((await A.b.post('/api/agency/accounts', { name: 'x' }, { origin: 'https://beta.crm.test' })).status, 403); eq((await A.b.post('/api/agency/accounts', { name: 'x' }, { origin: '' })).status, 403); eq((await A.b.post('/api/agency/accounts', { name: 'x' }, { 'x-nexus': '' })).status, 403);
  eq((await browser('gamma.crm.test').get('/api/boot')).status, 404); eq((await browser('evil.example').get('/api/boot')).status, 404);
});

test('two-step login', async () => {
  const s = await B.b.post('/api/me/totp/start', { current: PW }), code = (d = 0) => totp(s.json.secret, Math.floor(Date.now() / 30000) + d); eq(unb32(s.json.secret).length, 20);
  eq((await B.b.post('/api/me/totp/on', { code: '000000' })).status, 400); const on = await B.b.post('/api/me/totp/on', { code: code() }); eq(on.json.codes.length, 8);
  const n = browser('beta.crm.test'); eq((await n.post('/api/auth/login', { email: 'boss@beta.example', password: PW })).json.step, 'totp'); eq((await n.get('/api/agency/accounts')).status, 401, 'half a login opens nothing');
  eq((await n.post('/api/auth/totp', { code: code() })).status, 401, 'a code works once'); const old = n.cookie; eq((await n.post('/api/auth/totp', { code: code(1) })).status, 200); assert.notEqual(old, n.cookie); eq((await n.get('/api/agency/accounts')).status, 200);
  const k = browser('beta.crm.test'); await k.post('/api/auth/login', { email: 'boss@beta.example', password: PW }); eq((await k.post('/api/auth/totp', { code: on.json.codes[0] })).status, 200); const k2 = browser('beta.crm.test'); await k2.post('/api/auth/login', { email: 'boss@beta.example', password: PW }); eq((await k2.post('/api/auth/totp', { code: on.json.codes[0] })).status, 401);
});

test('too many wrong passwords are stopped', async () => { const n = browser('alpha.crm.test'); let last = 0; for (let i = 0; i < 9; i++) last = (await n.post('/api/auth/login', { email: 'boss@alpha.example', password: 'nope' })).status; eq(last, 429) });

test('changing the password ends other logins', async () => {
  const n = browser('alpha.crm.test'); await n.post('/api/auth/login', { email: 'andy@a.example', password: PW }); const o = browser('alpha.crm.test'); await o.post('/api/auth/login', { email: 'andy@a.example', password: PW });
  eq((await n.post('/api/me/password', { current: 'wrong', password: 'brand new pass' })).status, 401); eq((await n.post('/api/me/password', { current: PW, password: 'short' })).status, 400); eq((await n.post('/api/me/password', { current: PW, password: 'brand new pass' })).status, 200); eq((await o.get('/api/me')).status, 401); eq((await n.get('/api/me')).status, 200);
});

test('suspending', async () => { await plat.post(`/api/platform/agencies/${B.id}/status`, { status: 'Suspended' }); eq((await B.b.get(`/api/accounts/${b1}/contacts`)).status, 403); await plat.post(`/api/platform/agencies/${B.id}/status`, { status: 'Active' }); eq((await B.b.get(`/api/accounts/${b1}/contacts`)).status, 200) });

test('addresses, brand and certificates', async () => {
  eq((await plat.post('/api/platform/agencies', { name: 'X', slug: 'api', email: 'x@x.example' })).status, 400); eq((await plat.post('/api/platform/agencies', { name: 'X', slug: 'alpha', email: 'x@x.example' })).status, 409);
  eq((await A.b.put('/api/agency', { name: 'Alpha Media', color: '#aa2255', logo: 'data:image/svg+xml;base64,PHN2Zz4=' })).status, 400); eq((await A.b.put('/api/agency', { name: 'Alpha Media', color: 'red;}' })).status, 400); eq((await A.b.put('/api/agency', { name: 'Alpha Media', color: '#aa2255' })).status, 200); eq((await browser('alpha.crm.test').get('/api/boot')).json.brand.color, '#aa2255');
  await A.b.put('/api/agency/domain', { domain: 'app.alpha.example' }); eq((await browser('app.alpha.example').get('/api/boot')).status, 404, 'not until it is proven');
  const ask = async (d: string, k = 'internal') => (await browser('crm.test').get(`/internal/domain?key=${k}&domain=${d}`)).status; eq(await ask('alpha.crm.test'), 200); eq(await ask('crm.test'), 200); eq(await ask('nope.crm.test'), 404); eq(await ask('app.alpha.example'), 404); eq(await ask('alpha.crm.test', 'bad'), 403);
  eq((await browser('crm.test').post('/api/auth/signup', { agency: 'New', slug: 'new-one', name: 'N', email: 'n@n.example', password: PW })).status, 403); await plat.put('/api/platform/settings', { name: 'Nexus CRM', signup: true }); eq((await browser('crm.test').post('/api/auth/signup', { agency: 'New', slug: 'new-one', name: 'N', email: 'n@n.example', password: PW })).json.url, 'https://new-one.crm.test');
  const l = await browser('crm.test').post('/api/auth/login', { email: 'n@n.example', password: PW }); eq(l.json.step, 'elsewhere'); eq(l.json.agencies[0].url, 'https://new-one.crm.test');
});
