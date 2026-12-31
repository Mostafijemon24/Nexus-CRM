// Getting in and getting more rights: ways round the login that must stay closed, passwords, showing again who you are, news about a login, and rules for everybody.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';

// Stands in for the list of stolen passwords. It writes down everything it is asked.
const asked: { url: string; pad: unknown }[] = []; let stolen = '', answer = 200; const fake = createServer((r, s) => { asked.push({ url: r.url!, pad: r.headers['add-padding'] }); s.statusCode = answer; const h = createHash('sha1').update(stolen).digest('hex').toUpperCase(); s.end(`0018A45C4D1DEF81644B54AB7F969B88D65:0\r\n${h.slice(5)}:${stolen ? 42 : 0}\r\n`) }); await new Promise<void>(ok => fake.listen(0, '127.0.0.1', ok));
Object.assign(process.env, { SMTP_URL: 'smtp://127.0.0.1:1', MAIL_FROM: 'crm@crm.test' }); process.env.TEST_OUT = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
const { browser, done, join_, newAccount, newAgency, owner, pool, PW, server, tok, tx } = await import('./setup.ts'), { outbox } = await import('../server/mail.ts'), { sha, totp } = await import('../server/crypto.ts');
const ID = '__Host-nexusid', AUTH = { scope: 'auth' } as const, sql = (s: string, v: unknown[] = []) => tx(AUTH, q => q.all(s, v)), age = (mail: string, min = 20) => sql(`update sessions set proved_at = now() - $2 * interval '1 minute' where user_id = (select id from users where email = $1)`, [mail, min]);
/** A browser that keeps all its cookies, as a real one does. */
const real = (host: string, from = '') => { const b = browser(host), jar: Record<string, string> = {}, call = async (m: 'post' | 'put' | 'del' | 'get', u: string, body?: any) => { b.cookie = Object.entries(jar).map(x => x.join('=')).join('; '); const r = m === 'get' && !from ? await b.get(u) : from ? await send(host, m === 'del' ? 'DELETE' : m.toUpperCase(), u, body, { cookie: b.cookie }, from) : await (b as any)[m](u, body); for (const c of [r.raw.headers['set-cookie'] || []].flat()) { const [k, ...v] = String(c).split(';')[0]!.split('='); jar[k!] = v.join('=') } return r }; return { jar, get: (u: string) => call('get', u), post: (u: string, x: any = {}) => call('post', u, x), put: (u: string, x: any) => call('put', u, x), del: (u: string, x?: any) => call('del', u, x) } };
const send = async (host: string, method: string, url: string, body: unknown, headers: Record<string, string> = {}, from = '10.9.9.9') => { const r = await server.inject({ method: method as any, url, remoteAddress: from, headers: { host, origin: 'https://' + host, 'x-nexus': '1', ...headers }, ...(body === undefined ? {} : { payload: body as any }) }); let json: any; try { json = r.json() } catch {} return { status: r.statusCode, json, raw: r } };
const login = (b: any, email: string, password = PW) => b.post('/api/auth/login', { email, password }), clean = async () => { await sql('delete from attempts'); await sql('delete from shield_waits') };
const twoOn = async (b: any, current = PW) => { const s = await b.post('/api/me/totp/start', { current }); assert.equal(s.status, 200, JSON.stringify(s.json)); const on = await b.post('/api/me/totp/on', { code: totp(s.json.secret, Math.floor(Date.now() / 30000)) }); assert.equal(on.status, 200); return { secret: s.json.secret as string, codes: on.json.codes as string[] } };
let P: any, A: any, B: any, acc: string;
before(async () => { P = await owner(); A = await newAgency(P, 'Alpha', 'alpha'); B = await newAgency(P, 'Beta', 'beta'); acc = await newAccount(A.b, 'Shop') }); after(async () => { await done(); fake.close() });

/* ---- Ways round ---- */
/** The login provider of a company adds people by SCIM. The key and the domain are put in by hand here. */
const scimFor = async (agency: string, domain: string, key: string) => { await sql(`insert into lw_sso (agency_id, kind, name, conf, is_on, role) values ($1, 'oidc', 'Company', $2, true, 'staff')`, [agency, { scim: sha(key).toString('hex') }]); await sql('insert into lw_domains (agency_id, domain, ok_at) values ($1, $2, now())', [agency, domain]) };
const scim = (host: string, key: string, mail: string) => server.inject({ method: 'POST', url: '/scim/v2/Users', headers: { host, authorization: 'Bearer ' + key, 'content-type': 'application/scim+json' }, payload: JSON.stringify({ userName: mail, displayName: 'Vera' }) });

test('a login that somebody made in advance with a foreign address does not open the agency that adds this person later', async () => {
  // The boss of Beta invites an address that is not theirs, reads the link on the screen, and chooses a password for it.
  const l = await B.b.post('/api/agency/team', { email: 'vera@firm.example', role: 'staff' }), bad = browser('beta.crm.test'); assert.equal((await bad.post('/api/auth/accept', { token: tok(l.json.link), name: 'Not Vera', password: 'waiting for you 1' })).status, 200);
  const uid = (await sql(`select id from users where email = 'vera@firm.example'`))[0]!.id; await sql(`insert into lw_passkeys (user_id, host, cred, key, name) values ($1, 'alpha.crm.test', 'bad', 'x', 'bad')`, [uid]);
  // The firm is a real customer of Alpha. Its login provider adds the real Vera there.
  await scimFor(A.id, 'firm.example', 'scim_' + 'a'.repeat(40)); assert.equal((await scim('alpha.crm.test', 'scim_' + 'a'.repeat(40), 'vera@firm.example')).statusCode, 201);
  assert.equal((await login(browser('alpha.crm.test'), 'vera@firm.example', 'waiting for you 1')).status, 401, 'the old password must not open Alpha'); assert.equal((await bad.get('/api/me')).status, 401, 'and the old session is over'); assert.equal((await sql('select 1 from lw_passkeys where user_id = $1', [uid])).length, 0);
  // Vera gets in with an email, and from then on the address counts as hers.
  await browser('alpha.crm.test').post('/api/auth/forgot', { email: 'vera@firm.example' }); const m = outbox.filter(x => x.to === 'vera@firm.example').at(-1)!, k = /#reset\/([\w-]+)/.exec(m.text)![1]; assert.equal((await browser('alpha.crm.test').post('/api/auth/reset', { token: k, password: 'the real person 7' })).status, 200);
  assert.equal((await login(browser('alpha.crm.test'), 'vera@firm.example', 'the real person 7')).json.step, 'ok');
  // Somebody who has shown that already keeps the password when the next company adds them.
  const C = await newAgency(P, 'Gamma', 'gamma'); await scimFor(C.id, 'firm.example', 'scim_' + 'c'.repeat(40)); assert.equal((await scim('gamma.crm.test', 'scim_' + 'c'.repeat(40), 'vera@firm.example')).statusCode, 201); assert.equal((await login(browser('gamma.crm.test'), 'vera@firm.example', 'the real person 7')).json.step, 'ok');
});

test('an invited person whose address was used by somebody else gets in with a new password by email', async () => {
  const l = await B.b.post('/api/agency/team', { email: 'ivo@firm2.example', role: 'staff' }), bad = browser('beta.crm.test'); await bad.post('/api/auth/accept', { token: tok(l.json.link), name: 'Not Ivo', password: 'waiting for you 1' }); const trap = await twoOn(bad, 'waiting for you 1'); assert.ok(trap.secret);
  const inv = await A.b.post('/api/agency/team', { email: 'ivo@firm2.example', role: 'staff' }), n = outbox.length; await browser('alpha.crm.test').post('/api/auth/forgot', { email: 'ivo@firm2.example' }); const m = outbox.slice(n).find(x => x.to === 'ivo@firm2.example'); assert.ok(m, 'the mail goes out although the person is not in this agency yet');
  assert.equal((await browser('alpha.crm.test').post('/api/auth/reset', { token: /#reset\/([\w-]+)/.exec(m!.text)![1], password: 'the real person 7' })).status, 200);
  assert.equal((await browser('alpha.crm.test').post('/api/auth/accept', { token: tok(inv.json.link), password: 'the real person 7' })).json.step, 'ok', 'the second step of the other one is gone too');
});

test('a password cannot be guessed through invitations, sign-ups or plans, past the limit of the login', async () => {
  await clean(); await sql(`insert into settings (key, value) values ('signup', 'true') on conflict (key) do update set value = excluded.value`); let codes: number[] = [];
  for (let i = 0; i < 70; i++) codes.push((await send('crm.test', 'POST', '/api/auth/signup', { email: 'boss@alpha.example', name: 'x', agency: 'x' + i, slug: 'guess-' + i, password: 'wrong guess ' + i }, {}, `10.7.${i}.1`)).status);
  // Where the server sends mail, the sign-up looks at no password: the right one and a wrong one get the same answer, and the login of the person stays open. Without mail see att2c.test.ts.
  assert.ok(codes.includes(429), 'signup: from 70 addresses there was no end'); assert.ok(codes.every(c => c === 200 || c === 429), 'signup: ' + codes); assert.equal((await send('alpha.crm.test', 'POST', '/api/auth/login', { email: 'boss@alpha.example', password: PW }, {}, '10.8.0.1')).status, 200, 'nobody is locked out by it'); await clean(); const say = async (password: string, i: number) => { const r = await send('crm.test', 'POST', '/api/auth/signup', { email: 'boss@alpha.example', name: 'x', agency: 'y', slug: 'guess-again', password }, {}, `10.7.${i}.4`); return [r.status, r.json] }; assert.deepEqual(await say(PW, 1), await say('wrong guess 1', 2)); await clean();
  const links: string[] = []; for (let i = 0; i < 7; i++) links.push(tok((await B.b.post('/api/agency/team', { email: 'boss@alpha.example', role: 'staff' })).json.link)); codes = []; const t = links.at(-1);
  for (let i = 0; i < 12; i++) codes.push((await send('beta.crm.test', 'POST', '/api/auth/accept', { token: t, password: 'wrong guess ' + i }, {}, '10.7.0.9')).status); assert.equal(codes.indexOf(429), 3, 'accept: ' + codes); await clean();
});

test('guessing from elsewhere does not lock out the person in a browser that they used before', async () => {
  await clean(); const mine = real('alpha.crm.test'); assert.equal((await login(mine, 'boss@alpha.example')).json.step, 'ok'); await mine.post('/api/auth/logout'); assert.ok(!mine.jar['__Host-nexus'] && mine.jar[ID], 'the mark stays, the login does not');
  for (let i = 0; i < 61; i++) await send('alpha.crm.test', 'POST', '/api/auth/login', { email: 'boss@alpha.example', password: 'wrong' }, {}, `10.7.${i}.2`); assert.equal((await send('alpha.crm.test', 'POST', '/api/auth/login', { email: 'boss@alpha.example', password: PW }, {}, '10.8.0.2')).status, 429, 'others are stopped');
  assert.equal((await login(mine, 'boss@alpha.example')).json.step, 'ok', 'the person gets in'); for (let i = 0; i < 5; i++) await send('alpha.crm.test', 'POST', '/api/auth/forgot', { email: 'boss@alpha.example' }, {}, `10.7.${i}.3`); const n = outbox.length; await mine.post('/api/auth/forgot', { email: 'boss@alpha.example' }); assert.equal(outbox.length, n + 1);
  // The mark of one person says nothing about another, and it opens nothing.
  assert.equal((await send('alpha.crm.test', 'POST', '/api/auth/login', { email: 'boss@beta.example', password: 'wrong' }, { cookie: ID + '=' + mine.jar[ID] }, '10.8.0.3')).status, 401); assert.equal((await send('alpha.crm.test', 'GET', '/api/me', undefined, { cookie: ID + '=' + mine.jar[ID] })).status, 401);
  // It has a limit of its own.
  await mine.post('/api/auth/logout'); const c: number[] = []; for (let i = 0; i < 11; i++) c.push((await login(mine, 'boss@alpha.example', 'wrong')).status); assert.ok(c.includes(429)); await clean();
});

test('asking again for a new password does not spoil the link that is on its way', async () => {
  await clean(); const x = await join_(A.b, 'alpha.crm.test', '/api/agency/team', 'nora@alpha.example', 'staff'); void x; const n = outbox.length, b = browser('alpha.crm.test'); await b.post('/api/auth/forgot', { email: 'nora@alpha.example' }); await browser('alpha.crm.test').post('/api/auth/forgot', { email: 'nora@alpha.example' });
  const l = outbox.slice(n).map(m => /#reset\/([\w-]+)/.exec(m.text)![1]); assert.equal(l.length, 2); assert.equal((await b.post('/api/auth/reset', { token: l[0], password: 'first link works 1' })).status, 200); assert.equal((await b.post('/api/auth/reset', { token: l[1], password: 'second link too 1' })).status, 404, 'after one is used the other is over');
});

test('a reset link that an owner made by hand dies when the person joins another agency', async () => {
  await join_(A.b, 'alpha.crm.test', '/api/agency/team', 'omar@alpha.example', 'staff'); const t = (await A.b.get('/api/agency/team')).json.people.find((p: any) => p.email === 'omar@alpha.example'), l = await A.b.post(`/api/agency/team/${t.id}/reset`); assert.equal(l.status, 200);
  const inv = await B.b.post('/api/agency/team', { email: 'omar@alpha.example', role: 'admin' }); assert.equal((await browser('beta.crm.test').post('/api/auth/accept', { token: tok(inv.json.link), password: PW })).status, 200);
  assert.equal((await browser('alpha.crm.test').post('/api/auth/reset', { token: tok(l.json.link), password: 'taken over by a 1' })).status, 404); // joining ends the link; without that the reset itself would refuse it assert.equal((await login(browser('beta.crm.test'), 'omar@alpha.example')).json.step, 'ok');
});

test('an address that a visitor writes into X-Forwarded-For is not believed', async () => {
  process.env.TRUST_PROXY = 'on'; const { build } = await import('../server/app.ts'), app = await build(); app.get('/zz-ip', async r => ({ ip: r.ip })); const ip = async (x: string) => (await app.inject({ url: '/zz-ip', remoteAddress: '172.18.0.2', headers: { host: 'crm.test', 'x-forwarded-for': x } })).json().ip;
  assert.equal(await ip('203.0.113.9'), '203.0.113.9'); assert.equal(await ip('6.6.6.6, 203.0.113.9'), '203.0.113.9'); await app.close(); delete process.env.TRUST_PROXY;
});

test('forgetting a password takes the same work and gives the same answer for an unknown address', async () => {
  await clean(); const run = async (mail: string) => { const t: number[] = []; for (let i = 0; i < 25; i++) { await clean(); const a = performance.now(), r = await send('alpha.crm.test', 'POST', '/api/auth/forgot', { email: mail }); t.push(performance.now() - a); assert.deepEqual(r.json, { mail: true }) } return t.sort((a, b) => a - b)[12]! };
  await run('warm@up.example'); const a = await run('boss@alpha.example'), b = await run('nobody@nowhere.example'); assert.ok(Math.abs(a - b) < Math.max(a, b) * .5 + 2, `${a} and ${b}`); assert.equal((await sql(`select 1 from links where email = 'nobody@nowhere.example'`)).length, 0);
});

/* ---- Passwords ---- */
test('passwords that are easy to guess, carry the name, or were used before are refused', async () => {
  await clean(); const x = await join_(A.b, 'alpha.crm.test', '/api/agency/team', 'petra.lindqvist@alpha.example', 'staff'), set = async (password: string, current = PW) => { await clean(); return await x.post('/api/me/password', { current, password }) };
  for (const p of ['short', '1234567890', 'Password2026!', 'P@ssw0rd123', 'aaaaaaaaaaaa', 'abcdefghijkl', 'sunshine 99!', 'my lindqvist home', 'petra.lindqvist']) { const r = await set(p); assert.equal(r.status, 400, p); assert.equal(r.json.field, 'password') }
  assert.match((await set(PW)).json.error, /used this password before/); assert.equal((await set('green tractor 81')).status, 200); assert.equal((await set('violet kayak 82', 'green tractor 81')).status, 200); assert.match((await set('green tractor 81', 'violet kayak 82')).json.error, /before/); assert.match((await set(PW, 'violet kayak 82')).json.error, /before/);
  assert.ok((await sql(`select hash from lg_old`)).every(h => h.hash.startsWith('s1$')));
});
test('stolen passwords: only five characters leave the server, it can be switched off, and no answer blocks nobody', async () => {
  await clean(); const x = await join_(A.b, 'alpha.crm.test', '/api/agency/team', 'quinn@alpha.example', 'staff'), set = async (password: string) => { await clean(); return await x.post('/api/me/password', { current: PW, password }) }; stolen = 'orange lamp post'; asked.length = 0;
  const r = await set(stolen), h = createHash('sha1').update(stolen).digest('hex').toUpperCase(); assert.equal(r.status, 400); assert.match(r.json.error, /stolen/); assert.deepEqual(asked, [{ url: '/api.pwnedpasswords.com/range/' + h.slice(0, 5), pad: 'true' }]);
  answer = 503; assert.equal((await set(stolen)).status, 200, 'the service is down'); answer = 200; await sql(`update user_secrets set password_hash = (select password_hash from user_secrets s join users u on u.id = s.user_id where u.email = 'boss@beta.example') where user_id = (select id from users where email = 'quinn@alpha.example')`); await sql('delete from lg_old');
  assert.equal((await P.put('/api/platform/security', { leaks: false })).status, 200); asked.length = 0; assert.equal((await set(stolen)).status, 200); assert.equal(asked.length, 0); await P.put('/api/platform/security', { leaks: true }); stolen = '';
});

/* ---- Showing again who you are ---- */
test('dangerous things ask for the password or the code when the last proof is older than 15 minutes', async () => {
  await clean(); const gone = await newAccount(A.b, 'Old shop'); await age('boss@alpha.example'); const no = await A.b.del('/api/agency/accounts/' + gone, { name: 'Old shop' }); assert.equal(no.status, 403); assert.equal(no.json.code, 'proof'); assert.deepEqual(no.json.ways, { first: 'password', passkey: false, sso: null });
  for (const [m, u] of [['get', `/api/agency/compliance/export/${acc}`], ['get', `/api/accounts/${acc}/contacts/export`], ['post', '/api/agency/keys'], ['post', `/api/accounts/${acc}/report/keys`], ['post', `/api/accounts/${acc}/mcp/keys`], ['post', '/api/agency/pay'], ['post', `/api/accounts/${acc}/money/providers/Stripe`], ['post', '/api/me/totp/off'], ['put', '/api/agency/security'], ['post', '/api/agency/security/end']] as const) assert.equal((await A.b[m](u, {})).json.code, 'proof', u);
  assert.equal((await A.b.post('/api/agency/team', { email: 'new@alpha.example', role: 'owner' })).json.code, 'proof'); assert.equal((await A.b.post('/api/agency/team', { email: 'new@alpha.example', role: 'staff' })).status, 200, 'the usual work goes on');
  assert.equal((await A.b.post('/api/me/proof', { password: 'wrong' })).status, 401); assert.equal((await A.b.del('/api/agency/accounts/' + gone, { name: 'Old shop' })).status, 403); assert.equal((await A.b.post('/api/me/proof', { password: PW })).status, 200); assert.equal((await A.b.del('/api/agency/accounts/' + gone, { name: 'Old shop' })).status, 200);
  // Somebody without a login, or without the right, learns nothing new.
  assert.equal((await browser('alpha.crm.test').del('/api/agency/accounts/' + acc)).status, 401);
});
test('with two-step login the password alone is not enough', async () => {
  await clean(); const x = await join_(A.b, 'alpha.crm.test', '/api/agency/team', 'rosa@alpha.example', 'staff'), t = await twoOn(x); await age('rosa@alpha.example'); assert.equal((await x.post('/api/me/totp/off', { current: PW })).json.ways.first, 'code'); assert.equal((await x.post('/api/me/proof', { password: PW })).status, 401);
  assert.equal((await x.post('/api/me/proof', { code: t.codes[0] })).status, 200); await age('rosa@alpha.example'); assert.equal((await x.post('/api/me/proof', { code: t.codes[0] })).status, 401, 'each code once'); assert.equal((await x.post('/api/me/proof', { code: t.codes[1] })).status, 200); const n = outbox.length; assert.equal((await x.post('/api/me/totp/off', { current: PW })).status, 200); assert.ok(outbox.slice(n).some(m => m.to === 'rosa@alpha.example' && /turned off/.test(m.subject)));
});
test('every address on the list of dangerous things is there', async () => { const { DANGER } = await import('../server/login/proof.ts'), doors = new Set(((server as any).doors as [string, string][]).map(d => d.join(' '))); for (const [m, u] of DANGER) for (const x of m) assert.ok(doors.has(x + ' ' + u), x + ' ' + u) });

/* ---- News ---- */
test('a new browser is news, the same one is not, and "that was not me" ends everything', async () => {
  await clean(); await join_(A.b, 'alpha.crm.test', '/api/agency/team', 'sami@alpha.example', 'staff'); const to = (n: number) => outbox.slice(n).filter(m => m.to === 'sami@alpha.example'); let n = outbox.length; const b = real('alpha.crm.test'); await login(b, 'sami@alpha.example'); assert.equal(to(n).length, 1, 'a second browser'); n = outbox.length; await b.post('/api/auth/logout'); await login(b, 'sami@alpha.example'); assert.equal(to(n).length, 0, 'known by now');
  const far = real('alpha.crm.test', '198.51.100.7'); far.jar[ID] = b.jar[ID]!; await login(far, 'sami@alpha.example'); assert.equal(to(n).length, 1, 'a known browser at a new place'); const k = /#notme\/([\w-]+)/.exec(to(n)[0]!.text)![1]; assert.match(to(n)[0]!.text, /198\.51\.100\.7/);
  assert.equal((await b.get('/api/boot')).json.news.length, 2); await b.post('/api/me/events/seen'); assert.equal((await b.get('/api/boot')).json.news.length, 0); assert.equal((await b.get('/api/me/events')).json.rows.length, 2);
  const x = browser('alpha.crm.test'); assert.equal((await browser('beta.crm.test').post('/api/auth/notme', { token: k })).status, 404, 'only at its own address'); const look = await x.post('/api/auth/notme', { token: k }); assert.equal(look.json.ip, '198.51.100.7'); assert.equal((await far.get('/api/me')).status, 200, 'looking changes nothing');
  assert.equal((await x.post('/api/auth/notme', { token: k, end: true })).json.ended, true); assert.equal((await far.get('/api/me')).status, 401); assert.equal((await b.get('/api/me')).status, 401); assert.equal((await x.post('/api/auth/notme', { token: k, end: true })).status, 404, 'once');
});
test('the same from inside the program: the others go, a passkey that came with it goes, you stay', async () => {
  await clean(); await join_(A.b, 'alpha.crm.test', '/api/agency/team', 'tess@alpha.example', 'staff'); const b = real('alpha.crm.test'), bad = real('alpha.crm.test', '198.51.100.8'); await login(b, 'tess@alpha.example'); await login(bad, 'tess@alpha.example'); const uid = (await b.get('/api/boot')).json.me.id; await sql(`insert into lw_passkeys (user_id, host, cred, key, name) values ($1, 'alpha.crm.test', 'bad2', 'x', 'bad')`, [uid]);
  const e = (await b.get('/api/me/events')).json.rows[0]; assert.equal((await A.b.post(`/api/me/events/${e.id}/notme`)).status, 404, 'not for somebody else'); assert.equal((await b.post(`/api/me/events/${e.id}/notme`)).status, 200); assert.equal((await bad.get('/api/me')).status, 401); assert.equal((await b.get('/api/me')).status, 200); assert.equal((await sql('select 1 from lw_passkeys where user_id = $1', [uid])).length, 0);
});
test('a changed password, a new key and a new admin are told by email', async () => {
  await clean(); const x = await join_(A.b, 'alpha.crm.test', '/api/agency/team', 'uma@alpha.example', 'staff'); let n = outbox.length; await x.post('/api/me/password', { current: PW, password: 'yellow bridge 44' }); assert.ok(outbox.slice(n).some(m => m.to === 'uma@alpha.example' && m.subject === 'Your password was changed'));
  n = outbox.length; assert.equal((await A.b.post('/api/agency/keys', { name: 'Sync', perm: 'Read only' })).status, 200); assert.ok(outbox.slice(n).some(m => m.to === 'boss@alpha.example' && m.subject === 'A new API key was made' && /Sync/.test(m.text)));
  const p = (await A.b.get('/api/agency/team')).json.people.find((y: any) => y.email === 'uma@alpha.example'); n = outbox.length; await A.b.put('/api/agency/team/' + p.id, { role: 'admin' }); assert.ok(outbox.slice(n).some(m => m.to === 'boss@alpha.example' && m.subject === 'There is a new admin')); n = outbox.length; await A.b.put('/api/agency/team/' + p.id, { role: 'nonsense' }); assert.equal(outbox.length, n, 'nothing happened, nothing is said');
});

/* ---- Rules for everybody ---- */
test('the platform and an agency can ask for two-step login, and the set-up works right after the login', async () => {
  await clean(); const sub = await newAccount(A.b, 'Clinic'), x = await join_(A.b, 'alpha.crm.test', `/api/accounts/${sub}/team`, 'vic@alpha.example', 'user'), y = await join_(A.b, 'alpha.crm.test', `/api/accounts/${acc}/team`, 'will@alpha.example', 'user'); assert.equal((await A.b.put('/api/agency/security', { two_in: [sub, '00000000-0000-0000-0000-000000000000'] })).status, 200); assert.deepEqual((await A.b.get('/api/agency/company')).json.security.two_in, [sub]);
  assert.equal((await x.get(`/api/accounts/${sub}/contacts`)).json.code, 'two'); assert.equal((await x.get('/api/boot')).json.must, 'two'); assert.equal((await y.get(`/api/accounts/${acc}/contacts`)).status, 200); assert.equal((await y.get('/api/boot')).json.must, undefined);
  await age('boss@alpha.example', 1); assert.equal((await A.b.post('/api/me/totp/start', {})).status, 200, 'the agency itself, when it opens this sub-account'); assert.equal((await y.post('/api/me/totp/start', {})).status, 401, 'without the rule the password is needed'); await age('vic@alpha.example'); assert.equal((await x.post('/api/me/totp/start', {})).status, 401, 'and when the login is old'); await age('vic@alpha.example', 1); await twoOn(x, ''); assert.equal((await x.get(`/api/accounts/${sub}/contacts`)).status, 200); await A.b.put('/api/agency/security', { two_in: [] });
  assert.equal((await P.put('/api/platform/security', { two: true })).status, 409, 'first for yourself'); const own = await twoOn(P); assert.ok(own.codes.length); assert.equal((await P.put('/api/platform/security', { two: true, two_all: true })).status, 200); assert.equal((await y.get(`/api/accounts/${acc}/contacts`)).json.code, 'two'); assert.equal((await B.b.get('/api/agency')).json.code, 'two'); assert.equal((await P.get('/api/platform/agencies')).status, 200);
  await sql(`update user_secrets set totp_on = false where user_id = (select id from users where email = 'olive@crm.test')`); assert.equal((await P.get('/api/platform/agencies')).json.code, 'two'); assert.equal((await P.get('/api/boot')).json.must, 'two'); await sql(`update settings set value = '{}' where key = 'security'`); assert.equal((await P.get('/api/platform/agencies')).status, 200);
});
test('a longest time for logins, for new ones and for those that are there', async () => {
  await clean(); const left = async (m: string) => Number((await sql(`select max(extract(epoch from s.expires_at - now()) / 3600)::float8 as h from sessions s join users u on u.id = s.user_id where u.email = $1`, [m]))[0]!.h); assert.ok(await left('boss@beta.example') > 100); assert.equal((await B.b.put('/api/agency/security', { hours: 8 })).status, 200); assert.ok(await left('boss@beta.example') <= 8); assert.ok(await left('boss@alpha.example') > 100, 'not in another agency');
  await login(browser('beta.crm.test'), 'boss@beta.example'); assert.ok(await left('boss@beta.example') <= 8); assert.equal((await B.b.put('/api/agency/security', { hours: 0 })).status, 400); await P.put('/api/platform/security', { hours: 4 }); assert.ok(await left('boss@alpha.example') <= 4); await P.put('/api/platform/security', {}); await B.b.put('/api/agency/security', {});
});
test('ending the logins of everybody stays inside the agency, and only an owner can', async () => {
  await clean(); const st = await join_(A.b, 'alpha.crm.test', '/api/agency/team', 'xena@alpha.example', 'admin'); assert.equal((await st.post('/api/agency/security/end')).status, 403); const r = await A.b.post('/api/agency/security/end', { clients: true }); assert.ok(r.json.n > 0); assert.equal((await st.get('/api/me')).status, 401); assert.equal((await A.b.get('/api/me')).status, 200); assert.equal((await B.b.get('/api/me')).status, 200);
  await assert.rejects(tx({ scope: 'agency', agency: B.id } as any, (q: any) => q.one('select lg_out($1)', [A.id]))); assert.equal((await B.b.post('/api/platform/security/end')).status, 403); await P.post('/api/platform/security/end', {}); assert.equal((await B.b.get('/api/me')).status, 401); assert.equal((await P.get('/api/me')).status, 200); await login(B.b, 'boss@beta.example'); await login(A.b, 'boss@alpha.example');
});
test('keys end on their day and work only from their addresses', async () => {
  await clean(); const v1 = (key: string, from: string, url = '/v1/agency/accounts') => send('alpha.crm.test', 'GET', url, undefined, { authorization: 'Bearer ' + key }, from), day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  assert.equal((await A.b.post('/api/agency/keys', { name: 'k', perm: 'Read only', expires: day(-1) })).status, 400); assert.equal((await A.b.post('/api/agency/keys', { name: 'k', perm: 'Read only', ips: 'nonsense' })).status, 400); const k = (await A.b.post('/api/agency/keys', { name: 'k', perm: 'Read only', expires: day(3), ips: '203.0.113.0/24\n2001:db8::/32' })).json;
  assert.equal((await v1(k.key, '203.0.113.7')).status, 200); assert.equal((await v1(k.key, '2001:db8::5')).status, 200); assert.equal((await v1(k.key, '::ffff:203.0.113.8')).status, 200); assert.equal((await v1(k.key, '203.0.114.7')).status, 403); assert.equal((await A.b.get('/api/agency/keys')).json.rows.find((x: any) => x.id === k.id).last_ip, '203.0.113.8'); await tx({ scope: 'system' }, q => q.all(`update agency_keys set expires_at = now() - interval '1 second' where id = $1`, [k.id])); assert.equal((await v1(k.key, '203.0.113.7')).status, 401);
  const U = `/api/accounts/${acc}`, r = (await A.b.post(U + '/report/keys', { name: 'r', can: ['contacts:read'], ips: ['203.0.113.7'], expires: day(2) })).json; assert.equal((await v1(r.key, '203.0.113.7', '/api/v1/contacts')).status, 200); assert.equal((await v1(r.key, '203.0.113.6', '/api/v1/contacts')).status, 403); await A.b.put(`${U}/report/keys/${r.id}`, { ips: '' }); assert.equal((await v1(r.key, '203.0.113.6', '/api/v1/contacts')).status, 200); const row = (await A.b.get(U + '/report/keys')).json.rows.find((x: any) => x.id === r.id); assert.ok(row.expires_at); assert.equal(row.last_ip, '203.0.113.6');
  const m = (await A.b.post(U + '/mcp/keys', { name: 'm', perms: ['contacts'], ips: '203.0.113.7' })).json, mcp = (from: string) => send('alpha.crm.test', 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { authorization: 'Bearer ' + m.key }, from); assert.equal((await mcp('203.0.113.7')).status, 200); assert.equal((await mcp('203.0.113.6')).status, 403); await tx({ scope: 'account', agency: A.id, account: acc } as any, (q: any) => q.all('update mcp_keys set expires_at = now()')); assert.equal((await mcp('203.0.113.7')).status, 401);
});
void pool;
