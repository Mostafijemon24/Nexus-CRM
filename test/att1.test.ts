// @ts-nocheck
// Attacks on our own program: hosts and cookies, invitations and company logins, files with people in them, shared rows, automations and hooks with the numbers of others.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import pg from 'pg';
import { outFake, PN, SID, sig, TOKEN, twilio } from './fakes.ts';
import { fill } from './places.ts';

const F = await outFake(), T = await twilio(); process.env.TEST_OUT = F.url; process.env.TEST_TWILIO = T.url; Object.assign(process.env, { SMTP_URL: 'smtp://127.0.0.1:1', MAIL_FROM: 'crm@crm.test' });
const { browser, done, join_, newAccount, newAgency, owner, server, tok, tx, PW } = await import('./setup.ts'), { outbox } = await import('../server/mail.ts'), { sha, totp } = await import('../server/crypto.ts'), { DANGER } = await import('../server/login/proof.ts'), { actions, flows } = await import('../server/flows.ts'), eq = assert.equal;
const db = new pg.Pool({ connectionString: process.env.DATABASE_ADMIN_URL, max: 2 }), all = async (s, v?) => (await db.query(s, v)).rows, one = async (s, v?) => (await all(s, v))[0];
const p = await owner(), A = await newAgency(p, 'ATA', 'ata'), B = await newAgency(p, 'ATB', 'atb'), acc = await newAccount(A.b, 'One'), acc2 = await newAccount(A.b, 'Two'), P = `/api/accounts/${acc}`, H = 'ata.crm.test', FAR = 'bbbbbbbb-0000-4000-8000-00000000000b', OWN = 'aaaaaaaa-0000-4000-8000-00000000000a';
const boss = async g => (await one('select user_id as u from memberships where agency_id = $1 and role = $2', [g, 'owner'])).u, good = async r => { const x = await r; eq(x.status, 200, x.raw.body); return x.json };
const lim = await join_(A.b, H, P + '/team', 'lim@x.example', 'user', { only_assigned: true }), usr = await join_(A.b, H, P + '/team', 'usr@x.example', 'user'), limId = (await lim.get('/api/boot')).json.me.id;
const put = async (id, g, n, word) => { const c = await db.connect(); await c.query('insert into accounts (id, agency_id, name) values ($1, $2, $3) on conflict do nothing', [id, g, word]); await fill(c, { agency: g, account: id, user: await boss(g), id }, n, word); c.release() }; await put(FAR, B.id, 920001, 'zqfar');
after(async () => { await db.end(); await done(); F.close(); T.close() });

test('a login counts at the address where it was made, whatever the headers say', async () => {
  const raw = (host, more = {}, url = '/api/me') => server.inject({ method: 'GET', url, headers: { host, cookie: A.b.cookie, ...more } }); eq((await raw(H)).statusCode, 200);
  // Another agency, the platform, another spelling, and headers of a machine in front that is not ours.
  for (const h of ['atb.crm.test', 'crm.test', 'x.ata.crm.test', `${H}.evil.example`, 'evil.example', `${H}, atb.crm.test`, `atb.crm.test#${H}`, '']) assert.ok([400, 401, 404].includes((await raw(h)).statusCode), h);
  for (const k of ['x-forwarded-host', 'x-host', 'x-original-host', 'forwarded', 'x-forwarded-server']) { eq((await raw('atb.crm.test', { [k]: k === 'forwarded' ? 'host=' + H : H })).statusCode, 401, k); eq(JSON.parse((await raw(H, { [k]: 'atb.crm.test' }, '/api/boot')).body).brand.name, 'ATA', k) }
  // The own address of the agency and the pages of a client: the same person has to log in there, and the client's address opens nothing of the CRM.
  await db.query(`update agencies set custom_domain = 'app.ata.example', domain_ok = true where id = $1`, [A.id]); await db.query(`insert into page_domains (agency_id, account_id, host, token, ok) values ($1, $2, 'www.client.example', 'x', true)`, [A.id, acc]);
  try { eq((await raw('app.ata.example')).statusCode, 401); for (const u of ['/api/me', P + '/contacts', '/api/boot', '/api/agency']) assert.ok((await raw('www.client.example', {}, u)).statusCode >= 400, u);
    // One after the other from both sides: nothing of one brand is kept for the next.
    for (const [h, n] of [['app.ata.example', 'ATA'], ['atb.crm.test', 'ATB'], [H, 'ATA'], ['atb.crm.test', 'ATB']]) { const r = await raw(h, {}, '/api/boot'); eq(JSON.parse(r.body).brand.name, n); eq(r.headers['cache-control'], 'no-store') }
  } finally { await db.query('update agencies set custom_domain = null, domain_ok = false where id = $1', [A.id]); await db.query(`delete from page_domains where host = 'www.client.example'`) }
});

const twoOn = async (b, current) => { const s = await good(b.post('/api/me/totp/start', { current })); await good(b.post('/api/me/totp/on', { code: totp(s.secret, Math.floor(Date.now() / 30000)) })) };
const scim = async (account, key, mail) => { await db.query(`insert into lw_sso (agency_id, account_id, kind, name, conf, is_on, role) values ($1, $2, 'oidc', 'Company', $3, true, $4)`, [A.id, account, { scim: sha(key).toString('hex') }, account ? 'admin' : 'staff']); await db.query('insert into lw_domains (agency_id, account_id, domain, ok_at) values ($1, $2, $3, now())', [A.id, account, mail.split('@')[1]]); return await server.inject({ method: 'POST', url: '/scim/v2/Users', headers: { host: H, authorization: 'Bearer ' + key, 'content-type': 'application/scim+json' }, payload: JSON.stringify({ userName: mail }) }) };

test('whoever took a foreign address with an invitation and two-step login cannot keep the real person out', async () => {
  const bad = await join_(A.b, H, P + '/team', 'rita@corp.example', 'user'); await twoOn(bad, PW); await good(bad.put('/api/me', { name: 'Not Rita' }));
  const l = (await good(B.b.post('/api/agency/team', { email: 'rita@corp.example', role: 'admin' }))).link, r = browser('atb.crm.test'); eq((await r.post('/api/auth/accept', { token: tok(l), password: 'a quiet green lamp 1' })).status, 401);
  await good(r.post('/api/auth/forgot', { email: 'rita@corp.example' })); const m = outbox.filter(x => x.to === 'rita@corp.example').at(-1); await good(r.post('/api/auth/reset', { token: /#reset\/([\w-]+)/.exec(m.text)[1], password: 'a quiet green lamp 1' }));
  eq((await good(r.post('/api/auth/accept', { token: tok(l), password: 'a quiet green lamp 1' }))).step, 'ok', 'no code of somebody else is asked for'); eq((await bad.get('/api/me')).status, 401, 'the other one is out');
});

test('a server without email has a way back for a person whose address somebody else took', async () => {
  const { spawnSync } = await import('node:child_process'), bad = await join_(A.b, H, P + '/team', 'tara@corp3.example', 'user'); await twoOn(bad, PW);
  const run = (...a) => spawnSync(process.execPath, ['scripts/reset-login.ts', ...a], { env: process.env, encoding: 'utf8', timeout: 60_000 }); eq(run('nobody@corp3.example', '--host', H).status, 1); eq(run().status, 2);
  const x = run('tara@corp3.example', '--host', H); eq(x.status, 0, x.stderr); const k = /#reset\/([\w-]+)/.exec(x.stdout)[1]; eq((await bad.get('/api/me')).status, 401); eq((await browser(H).post('/api/auth/login', { email: 'tara@corp3.example', password: PW })).status, 401);
  const t = browser(H); await good(t.post('/api/auth/reset', { token: k, password: 'a quiet green lamp 1' })); eq((await good(t.post('/api/auth/login', { email: 'tara@corp3.example', password: 'a quiet green lamp 1' }))).step, 'ok'); eq((await t.post('/api/auth/reset', { token: k, password: 'a quiet green lamp 2' })).status, 404);
});

test('who gets a login back is not watched through the calendar of whoever had it', async () => {
  const bad = await join_(A.b, H, P + '/team', 'mona@corp4.example', 'user'), u = (await bad.get('/api/boot')).json.me.id, feed = new URL((await good(bad.post(P + '/feed', {}))).url).pathname; eq((await browser(H).get(feed)).status, 200);
  const link = (who, kind) => db.query(`insert into connections (agency_id, account_id, kind, label, secret_enc, user_id) values ($1, $2, $3, 'x', 'x', $4)`, [A.id, acc, kind, who]); await link(u, 'google'); await link(limId, 'google'); await link(null, 'att1');
  const r = browser(H); await good(r.post('/api/auth/forgot', { email: 'mona@corp4.example' })); await good(r.post('/api/auth/reset', { token: /#reset\/([\w-]+)/.exec(outbox.filter(x => x.to === 'mona@corp4.example').at(-1).text)[1], password: 'a quiet green lamp 1' }));
  eq((await browser(H).get(feed)).status, 404, 'the private address of the calendar'); assert.deepEqual((await all(`select user_id from connections where account_id = $1 and label = 'x' order by user_id nulls last`, [acc])).map(x => x.user_id), [limId, null], 'only what belonged to this login');
  // Somebody who showed before that the address is theirs keeps all of it when they only forgot the password.
  await good(r.post('/api/auth/login', { email: 'mona@corp4.example', password: 'a quiet green lamp 1' })); const again = new URL((await good(r.post(P + '/feed', {}))).url).pathname; await good(r.post('/api/auth/forgot', { email: 'mona@corp4.example' })); await good(r.post('/api/auth/reset', { token: /#reset\/([\w-]+)/.exec(outbox.filter(x => x.to === 'mona@corp4.example').at(-1).text)[1], password: 'a loud blue lamp 2' })); eq((await browser(H).get(again)).status, 200);
});

test('a login taken at one sub-account does not open another when the company adds the real person there', async () => {
  // The admin of One invites a boss of the client Two and chooses the password. Two, or the whole agency, then adds this boss by its login provider.
  for (const [mail, account] of [['bea@corp1.example', acc2], ['ben@corp2.example', null]]) {
    const bad = await join_(A.b, H, P + '/team', mail, 'user'); eq((await scim(account, 'scim_' + mail.replace(/\W/g, '').padEnd(40, 'x'), mail)).statusCode, 201);
    eq((await bad.get(`/api/accounts/${acc2}/contacts`)).status, 401, mail); eq((await browser(H).post('/api/auth/login', { email: mail, password: PW })).status, 401, 'the password of the other one is gone');
  }
  // Somebody who is in at exactly this place keeps the password.
  const own = await join_(A.b, H, `/api/accounts/${acc2}/team`, 'bo@corp1.example', 'user'); eq((await server.inject({ method: 'POST', url: '/scim/v2/Users', headers: { host: H, authorization: 'Bearer scim_' + 'beacorp1example'.padEnd(40, 'x'), 'content-type': 'application/scim+json' }, payload: JSON.stringify({ userName: 'bo@corp1.example' }) })).statusCode, 201); eq((await own.get('/api/me')).status, 200);
});

test('a card shows only a calendar of the agency at whose address it stands', async () => {
  const u = await boss(A.id), cal = async (g, a, s) => (await one(`insert into calendars (agency_id, account_id, name, slug, people, is_on) values ($1, $2, $3, $3, array[$4::uuid], true) returning id`, [g, a, s, u])).id, far = await cal(B.id, FAR, 'cal-of-b'), near = await cal(A.id, acc, 'cal-of-a');
  await db.query(`insert into memberships (user_id, agency_id, account_id, role) values ($1, $2, null, 'staff')`, [u, B.id]); await good(A.b.put('/api/me/profile', { part: 'card', on: true, slug: 'ata-boss' }));
  for (const [id, host, name, sees] of [[far, H, 'cal-of-b', false], [near, H, 'cal-of-a', true], [near, 'atb.crm.test', 'cal-of-a', false]] as const) { await db.query(`update pf_people set data = jsonb_set(data, '{booking}', $2) where user_id = $1`, [u, JSON.stringify({ cal: id })]); const r = await browser(host).get('/card/ata-boss'); eq(r.status, 200); eq(r.raw.body.includes(name), sees, host + ' ' + name) }
  await db.query('delete from memberships where user_id = $1 and agency_id = $2', [u, B.id]);
});

test('every file with people in it asks for a fresh proof', async () => {
  const list = new Set(DANGER.filter(d => d[0].includes('GET')).map(d => d[1])), doors = server.doors.filter(d => d[0] === 'GET').map(d => d[1]);
  // Files that hold no list of people: numbers, texts, pages, papers of the own business, keys that stand in the page itself, or one picture at a time.
  const FINE = /\/usage\.csv$|report\/data\/:kind\/export$|openapi\.json$|plugin\.zip$|forms\/:id\/export$|web\/export\/|entries\/:entry\/download$|adsx?\//, looks = doors.filter(u => /^\/api\/(accounts|agency|platform)\//.test(u) && /(\.csv|\/(export|copy|csv|kept|gone\/:id)|export\/.*:id|(backup|backups|bulk)\/(:id\/)?(backups\/)?(:id|:b)\/(file|errors)|\/download|person\/:acc\/:id)$/.test(u));
  assert.ok(looks.length > 24, String(looks.length)); assert.deepEqual(looks.filter(u => !list.has(u) && !FINE.test(u)), []); assert.deepEqual([...list].filter(u => !doors.includes(u)), [], 'an address that is not there');
  await put(OWN, A.id, 910001, 'odown'); const old = `update sessions set proved_at = now() - interval '1 hour'`, go = u => A.b.get(u.replace(':acc', OWN).replace(/:\w+/g, OWN)); await db.query(old);
  for (const u of list) if (!/platform/.test(u)) { const r = await go(u); eq(r.status, 403, u); eq(r.json.code, 'proof', u); assert.ok(!r.raw.body.includes('odown'), u) }
  await good(A.b.post('/api/me/proof', { password: PW })); for (const u of ['deals/export', 'objects/:id/export', 'members.csv', 'expenses.csv', 'money/transactions.csv', 'report/person/:id/copy']) eq((await go(P.replace(acc, ':acc') + '/' + u)).status, 200, u);
  // The buttons ask first: no link leads straight to such a file. Addresses are put together from pieces there, so the last part is looked for.
  const js = readdirSync(new URL('../web/js', import.meta.url)).filter(f => f.endsWith('.js')).map(f => [f, readFileSync(new URL('../web/js/' + f, import.meta.url), 'utf8')]), ends = ['deals/export', 'export`', 'members.csv', 'people.csv', 'attendees.csv', 'prospects.csv', 'entries.csv', 'answers.csv', 'consents/export', 'law/kept', 'views/export', 'transactions.csv', 'commissions.csv', 'expenses.csv', 'time/export', 'law/gone/', 'compliance/person/'];
  for (const [f, s] of js) for (const m of s.matchAll(/(?:href="|location\.href=)([^>]{0,140})/g)) for (const e of ends) assert.ok(!m[1].split(/;|" /)[0].includes(e), `${f}: ${m[0].slice(0, 160)}`);
});

test('whoever sees only the own contacts uses what the team shares, and does not change it for others', async () => {
  for (const [u, b] of [['/snippets', { name: 'Hours', body: 'We are open' }], ['/care/macros', { name: 'Thanks', body: 'Thank you' }], ['/care/views', { name: 'Late', filter: { late: '1' } }]] as const) {
    const i = (await good(A.b.post(P + u, b))).id, x = `${P}${u}/${i}`; eq((await lim.get(P + u)).status, 200); eq((await lim.put(x, { ...b, name: 'Changed' })).status, 403, u); eq((await lim.del(x)).status, 403, u); eq((await usr.put(x, b)).status, 200, u); assert.ok(JSON.stringify(await good(A.b.get(P + u))).includes(b.name)); await good(A.b.del(x));
  }
});

test('the lists of the front desk, equipment and customer pages work for people who see only the own contacts, and hold nothing of others', async () => {
  const mine = (await good(A.b.post(P + '/contacts', { name: 'Mine Too', email: 'mine@x.example', owner_id: limId }))).id, not = (await good(A.b.post(P + '/contacts', { name: 'Not Mine', email: 'not@x.example' }))).id, cal = (await one(`select id from calendars where account_id = $1 limit 1`, [acc]))?.id;
  for (const [u, b] of [['/equipment', { name: 'Boiler' }], ['/customer-pages', { name: 'Kitchen', items: [], steps: [] }], ['/waiting-list', { calendar_id: cal, part: 'Any', from_on: '2030-01-07', to_on: '2030-01-09' }]] as const) {
    const a = (await good(A.b.post(P + u, { ...b, contact_id: mine }))).id, z = (await good(A.b.post(P + u, { ...b, contact_id: not }))).id; assert.deepEqual((await good(lim.get(P + u))).rows.map(x => x.id), [a], u);
    for (const go of [() => lim.get(`${P}${u}/${z}`), () => lim.put(`${P}${u}/${z}`, { ...b, contact_id: mine }), () => lim.del(`${P}${u}/${z}`)]) eq((await go()).status, 404, u); assert.notEqual((await lim.post(P + u, { ...b, contact_id: not })).status, 200, u);
    eq((await lim.put(`${P}${u}/${a}`, { ...b, contact_id: mine })).status, 200, u); eq((await lim.del(`${P}${u}/${a}`)).status, 200, u);
  }
});

test('automations that name rows of another account do nothing there', async () => {
  const src = readdirSync(new URL('../server', import.meta.url), { recursive: true }).filter(f => f.endsWith('.ts')).map(f => readFileSync(new URL('../server/' + f, import.meta.url), 'utf8')).join('\n'), keys = [...new Set([...src.matchAll(/\bn\??\.([a-z][a-z_0-9]{0,24})\b(?!\()/g)].map(m => m[1]))].filter(k => !['id', 't', 'length', 'yes', 'no', 'ways'].includes(k));
  const tabs = (await all(`select c.relname as t from pg_class c where relkind = 'r' and relnamespace = 'public'::regnamespace and exists (select 1 from pg_attribute where attrelid = c.oid and attname = 'account_id') and relname not in ('audit_log', 'backup_settings')`)).map(x => x.t), state = () => all(tabs.map(t => `select '${t}' as t, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h from "${t}" x where account_id = '${FAR}'`).join(' union all ')); await flows(); const was = await state(); // what waits there of its own is done first
  const k = (await good(A.b.post(P + '/contacts', { name: 'Walker', email: 'walk@x.example', phone: '+15125550123' }))).id, far = new RegExp('zqfar', 'i'), u = await boss(A.id), say = console.error; console.error = () => {}; let n = 0; assert.ok(actions().length > 30);
  try { for (const t of actions()) for (const v of [FAR, [FAR], { id: FAR, contact: FAR, account: FAR }]) {
    const doc = { set: { tries: 0 }, trig: [], nodes: [{ ...Object.fromEntries(keys.map(x => [x, v])), id: 'a', t }] }, w = (await one(`insert into workflows (agency_id, account_id, name, draft, is_on, hook) values ($1, $2, $3, $4, true, gen_random_uuid()::text) returning id`, [A.id, acc, t, doc])).id;
    await db.query(`insert into workflow_runs (agency_id, account_id, workflow_id, version, contact_id, step, status, wake_at, data, doc) values ($1, $2, $3, 1, $4, 'a', 'Active', now(), '{}', $5)`, [A.id, acc, w, k, doc]); n++;
  } for (let i = 0; i < 60 && await one(`select 1 from workflow_runs where account_id = $1 and status = 'Active' and wake_at <= now()`, [acc]); i++) await flows() } finally { console.error = say }
  const ran = await one(`select count(*)::int as n, count(*) filter (where r.status <> 'Active' or r.wait is not null)::int as went from workflow_runs r where account_id = $1`, [acc]); assert.ok(ran.n >= n && ran.went > n * .8, JSON.stringify(ran)); assert.deepEqual((await state()).filter((x, i) => x.h !== was[i].h).map(x => x.t), []);
  for (const t of ['messages', 'deliveries', 'tasks', 'notes', 'run_logs', 'deals', 'appointments', 'workflow_runs']) assert.ok(!far.test(JSON.stringify(await all(`select * from ${t} where account_id = $1`, [acc]))), t);
});

test('an automation that cannot even be read ends, and does not stand in the way of all accounts', async () => {
  const k = (await one('select id from contacts where account_id = $1 limit 1', [acc])).id, w = (await good(A.b.post(P + '/flows', { name: 'Broken', draft: { trig: [], nodes: [{ id: 'a', t: 'note', text: 'x' }] } }))).id, say = console.error;
  for (const draft of [{ trig: [], nodes: [null] }, { trig: [], nodes: ['x'] }, { trig: [null], nodes: [] }, { trig: [], nodes: [{ id: 'a', t: 'if', yes: [null] }] }, { trig: [], nodes: [], set: 'x' }]) { eq((await A.b.post(P + '/flows', { name: 'B', draft })).status, 400, JSON.stringify(draft)); eq((await A.b.put(`${P}/flows/${w}`, { draft, rev: 1 })).status, 400, JSON.stringify(draft)) }
  for (const doc of [{ trig: [], nodes: [{ id: 'a', t: 'sms', text: 'x' }] }, { trig: [], nodes: [null] }, { nodes: 'x' }]) await db.query(`insert into workflow_runs (agency_id, account_id, workflow_id, version, contact_id, about, step, status, wake_at, data, doc) values ($1, $2, $3, 1, $4, gen_random_uuid()::text, 'a', 'Active', now() - interval '1 day', '{}', $5)`, [A.id, acc, w, k, doc]);
  console.error = () => {}; try { await flows() } finally { console.error = say } assert.deepEqual((await all('select status from workflow_runs where workflow_id = $1', [w])).map(x => x.status), ['Failed', 'Failed', 'Failed']);
});

test('a page that names rows of another account, saved or brought in as a file, shows nothing of them', async () => {
  const dir = new URL('../', import.meta.url), src = [new URL('web/js/draw.js', dir), new URL('server/routes/public.ts', dir), ...['server/pageb', 'server/sites'].flatMap(d => readdirSync(new URL(d, dir)).filter(f => f.endsWith('.ts')).map(f => new URL(d + '/' + f, dir)))].map(f => readFileSync(f, 'utf8')).join('\n'), types = [...new Set([...src.matchAll(/(?:\bt\s*(?:===|:)\s*|case)'([A-Z][A-Za-z -]{2,24})'/g)].map(m => m[1]))], keys = [...new Set([...src.matchAll(/\bb\??\.([a-z][a-z_0-9]{0,14})\b(?!\()/g)].map(m => m[1]))].filter(k => !['id', 't', 'x', 'length', 'hide', 'off'].includes(k)); assert.ok(types.length > 30, String(types.length));
  const slug = (await one('select slug from forms where account_id = $1', [FAR])).slug, block = (t, i, v) => ({ ...Object.fromEntries(keys.map(k => [k, v])), id: `b${i}`, t, x: 'near' }), page = v => ({ k: 'page', th: {}, meta: {}, steps: [{ n: 'A', s: types.map((t, i) => ({ id: `s${i}`, cols: [[block(t, i, v)]] })) }] }), say = console.error; let seen = 0, shown = 0; console.error = () => {};
  try { for (const v of [FAR, slug, `/a/${FAR}`, `/media/${FAR}`]) {
    const made = [(await good(A.b.post(P + '/designs', { name: 'Near', kind: 'page', draft: page(v) }))).id], r = await server.inject({ method: 'POST', url: `${P}/web/import?name=Near&into=page`, headers: { host: H, cookie: A.b.cookie, origin: `https://${H}`, 'x-nexus': '1', 'content-type': 'application/octet-stream' }, payload: Buffer.from(JSON.stringify({ nexus: 1, kind: 'page', name: 'Near', design: page(v) })) }); eq(r.statusCode, 200, r.body); const id = JSON.parse(r.body).id; if (id) made.push(id);
    const back = JSON.stringify((await one('select draft from designs where id = $1', [id])).draft); if (v === FAR) assert.deepEqual([...new Set([...back.matchAll(new RegExp(`"(\\w+)": ?"${FAR}"`, 'g'))].map(m => m[1]))].filter(k => !['name', 'sc', 'alt', 'no', 'ty', 'done'].includes(k)), [], 'a file brings in no numbers of others, only words that somebody typed');
    for (const i of made) { const on = await A.b.post(`${P}/designs/${i}/publish`, { on: true }); if (on.status !== 200) continue; const g = await browser(H).get(new URL(on.json.url).pathname); assert.ok(g.status < 500, g.raw.body.slice(0, 300)); shown += +/near/.test(g.raw.body); assert.ok(!/zqfar/i.test(g.raw.body.replaceAll(slug, '')), `${v}: ${/.{80}zqfar.{80}/i.exec(g.raw.body.replaceAll(slug, ''))?.[0]}`); seen++ }
  } } finally { console.error = say } assert.ok(seen >= 6 && shown >= 4, `${seen} ${shown}`);
});

test('a phone company that is ours cannot speak for a call or a message of another account', async () => {
  for (const [a, b] of [[acc, A.b]] as const) await good(b.put(`/api/accounts/${a}/channels/twilio`, { sid: SID, token: TOKEN, dial: '1' })); await good(A.b.post(P + '/channels/numbers', { sid: PN(1) })); const hook = (await one(`select hook from channels where kind = 'twilio' and account_id = $1`, [acc])).hook, far = await one(`select * from messages where account_id = $1`, [FAR]), was = JSON.stringify(far);
  const say = async (path, body, token = TOKEN) => await server.inject({ method: 'POST', url: path, headers: { host: 'crm.test', 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sig('https://crm.test' + path, body, token) }, payload: new URLSearchParams(body).toString() }), log = console.error; console.error = () => {};
  try { eq((await say(`/hooks/twilio/${hook}/status?m=${FAR}`, { MessageSid: 'SM1', MessageStatus: 'delivered' }, 'wrong')).statusCode, 403);
    for (const what of server.doors.filter(d => /\/hooks\/twilio\/:hook/.test(d[1])).length ? ['status', 'leg', 'dialed', 'recorded', 'voice', 'sms', 'out', 'line-wait', 'text', 'menu', 'ended', 'whisper'] : []) for (const q of [`?m=${FAR}`, `?m=${FAR}&u=${FAR}&v=${FAR}&t=${FAR}&b=x`]) { const r = await say(`/hooks/twilio/${hook}/${what}${q}`, { MessageSid: far.provider_id || 'SM2', CallSid: far.provider_id || 'CA2', MessageStatus: 'failed', CallStatus: 'completed', RecordingUrl: 'https://api.twilio.com/x', RecordingSid: 'RE1', From: '+15125550199', To: '+15125550140', Digits: '1' }); assert.ok(r.statusCode < 500, `${what} ${r.body}`); assert.ok(!/zqfar/i.test(r.body), what) }
  } finally { console.error = log } eq(JSON.stringify(await one('select * from messages where id = $1', [far.id])), was);
});
