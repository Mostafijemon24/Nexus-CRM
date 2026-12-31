// @ts-nocheck
// Whether anybody can see or change what belongs to somebody else: what the database refuses by itself, and what every address of the program does with the numbers of another customer.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { outFake, paypalFake } from './fakes.ts';
import { fill } from './places.ts';

const F = await outFake(); process.env.TEST_OUT = F.url; const Y = await paypalFake(); process.env.TEST_PAYPAL = Y.url;
const { browser, done, join_, newAccount, newAgency, owner, server, tok, tx } = await import('./setup.ts'), { names } = await import('../server/hosts.ts'), eq = assert.equal;
const db = new pg.Pool({ connectionString: process.env.DATABASE_ADMIN_URL, max: 2 }), all = async (s: string, v?: unknown[]) => (await db.query(s, v)).rows, one = async (s: string, v?: unknown[]) => (await all(s, v))[0];
const p = await owner(), A = await newAgency(p, 'QWA', 'aaa'), B = await newAgency(p, 'QWB', 'bbb');
after(async () => { await db.end(); await done(); F.close(); Y.close?.() });

test('every table has its rules, and the login of the program has few rights', async () => {
  const no = async (what: string, sql: string, but: string[] = []) => assert.deepEqual((await all(sql)).map(x => x.x).filter(x => !but.includes(x)), [], what);
  const T = `pg_class c where c.relkind in ('r', 'p') and c.relnamespace = 'public'::regnamespace`, has = (t: string, c: string) => `exists (select 1 from pg_attribute where attrelid = ${t} and attname = '${c}' and not attisdropped)`;
  await no('a table without row security', `select c.relname as x from ${T} and not c.relrowsecurity`, ['migrations']);
  await no('a table without any rule', `select c.relname as x from ${T} and c.relrowsecurity and not exists (select 1 from pg_policy where polrelid = c.oid)`, ['ai_holds']); // only functions touch it
  await no('a rule that asks nothing', `select polrelid::regclass || ' ' || polname as x from pg_policy where pg_get_expr(polqual, polrelid) = 'true' or pg_get_expr(polwithcheck, polrelid) = 'true'`, ['settings set_read']);
  await no('a rule that does not look at the place', `select polrelid::regclass || ' ' || polname as x from pg_policy where coalesce(pg_get_expr(polqual, polrelid), '') || coalesce(pg_get_expr(polwithcheck, polrelid), '') !~ 'app_|visible\\('`, ['settings set_read']);
  // Whoever works for one account or one agency sees rows of that place only. These have a reason:
  // own things of a person or of the server, lists that are the same for everybody, courses that an account offers to all.
  await no('a table with rows of a place that somebody inside another place could read', `select distinct p.tablename as x from pg_policies p where p.permissive = 'PERMISSIVE' and p.cmd in ('ALL', 'SELECT', 'UPDATE', 'DELETE') and ${has(`p.tablename::regclass`, 'agency_id')} and p.qual ~ '''(account|agency)''' and p.qual !~ 'app_(agency|account)\\(\\)'`, ['market_listings', 'pf_pics']);
  await no('a row of an account that could belong to another agency', `select c.relname as x from ${T} and ${has('c.oid', 'agency_id')} and ${has('c.oid', 'account_id')} and not exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype = 'f' and k.confrelid = 'accounts'::regclass and cardinality(k.conkey) = 2)`,
    // They stay when the account is deleted, or hang on a row that has the key.
    ['backups', 'restores', 'audit_log', 'ai_usage', 'plan_payments', 'usage_days', 'wallet_moves', 'usage', 'wh_hosts', 'wh_jobs', 'wh_backups', 'wh_days', 'wh_moves', 'ag_prospects', 'partner_refs', 'file_copies',
    // Records about health data: they have to outlive the account by law. Only the server writes them.
    'lw_kept', 'lw_proofs', 'lw_seals', 'lw_views']);
  await no('a link that names only the number of a row and not whose it is', `select c.conrelid::regclass || '.' || a.attname as x from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1] where c.contype = 'f' and cardinality(c.conkey) = 1 and c.confrelid not in ('agencies'::regclass, 'accounts'::regclass, 'users'::regclass) and (${has('c.confrelid', 'agency_id')} or ${has('c.confrelid', 'account_id')})`,
    // The other row can belong to the platform or to another agency by design, or the table has no place of its own and only the server writes it.
    ['channels.app', 'plan_subs.plan_id', 'sign_ups.plan_id', 'market_joins.listing_id', 'mb_members.session', 'pay_news.login_id', 'lw_flows.sso_id', 'lw_idents.sso_id', 'lw_scim.sso_id', 'pf_people.cover', 'pf_people.photo']);
  const r = await one(`select rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication as x, (select count(*)::int from pg_auth_members where member = r.oid) as m, (select count(*)::int from pg_class where relowner = r.oid) + (select count(*)::int from pg_proc where proowner = r.oid) as own, has_schema_privilege(r.oid, 'public', 'create') as c from pg_roles r where rolname = 'nexus_app'`);
  assert.deepEqual(r, { x: false, m: 0, own: 0, c: false });
  await no('a right that is not needed', `select grantee || ' ' || table_name || ' ' || privilege_type as x from information_schema.role_table_grants where table_schema = 'public' and (grantee = 'PUBLIC' or grantee = 'nexus_app' and (privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER') or table_name = 'migrations' and privilege_type <> 'SELECT'))`);
  await no('a function with the rights of the owner that a table of the caller could mislead', `select oid::regprocedure::text as x from pg_proc where prosecdef and pronamespace = 'public'::regnamespace and not coalesce(proconfig, '{}') @> array['search_path=public, pg_temp']`);
});

test('the programs do not start with a login that sees everything', () => {
  const go = (url?: string) => spawnSync(process.execPath, ['-e', "import('./server/db.ts').then(m => m.guard()).then(() => process.exit(0), e => { console.error(e.message); process.exit(1) })"], { env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8', timeout: 30_000 });
  eq(go(process.env.DATABASE_URL).status, 0); const r = go(process.env.DATABASE_ADMIN_URL); eq(r.status, 1); assert.match(r.stderr, /has to use the login nexus_app/); for (const f of ['index', 'worker', 'voice-bridge/index']) assert.match(readFileSync(new URL(`../server/${f}.ts`, import.meta.url), 'utf8'), /await guard\(\)/);
});

test('a reset link of an agency ends when the person works elsewhere too', async () => {
  await join_(A.b, 'aaa.crm.test', '/api/agency/team', 'sam@x.example', 'admin'); const s = (await A.b.get('/api/agency/team')).json.people.find(x => x.email === 'sam@x.example'), make = async () => tok((await A.b.post(`/api/agency/team/${s.id}/reset`)).json.link), k = browser('aaa.crm.test');
  const early = await make(); eq((await k.post('/api/auth/link', { token: early })).status, 200);
  const l = tok((await B.b.post('/api/agency/team', { email: 'sam@x.example', role: 'admin' })).json.link); eq((await browser('bbb.crm.test').post('/api/auth/accept', { token: l, password: 'correct horse 1' })).status, 200);
  for (const h of ['aaa', 'bbb']) eq((await browser(h + '.crm.test').post('/api/auth/reset', { token: early, password: 'taken over 12' })).status, 404); eq((await browser('bbb.crm.test').post('/api/auth/login', { email: 'sam@x.example', password: 'taken over 12' })).status, 401); eq((await A.b.post(`/api/agency/team/${s.id}/reset`)).status, 403);
});

test('a web address belongs to whoever has the key in its DNS', async () => {
  const dns: Record<string, string[]> = {}, was = { ...names }; Object.assign(names, { txt: async h => (dns[h] || []).map(x => [x]), cname: async () => [], a: async () => [] });
  try {
    const put = (x, d) => x.b.put('/api/agency/domain', { domain: d }), check = x => x.b.post('/api/agency/domain/check'), key = async x => (await x.b.get('/api/agency')).json.domain_token, own = async x => { const a = (await x.b.get('/api/agency')).json; return [a.custom_domain, a.domain_ok] }, H = '_nexus.app.shop.example', D = 'app.shop.example';
    // Typing a name takes nothing away from others, and proves nothing.
    await put(A, D); await put(B, D); assert.deepEqual([await own(A), await own(B)], [[D, false], [D, false]]); eq((await check(B)).json.txt, false); eq((await browser(D).get('/api/boot')).status, 404);
    dns[H] = [await key(A)]; eq((await check(A)).json.txt, true); eq((await browser(D).get('/api/boot')).json.brand.name, 'QWA'); eq((await check(B)).json.txt, false); assert.deepEqual(await own(A), [D, true]);
    dns[H] = [await key(A), await key(B)]; eq((await check(B)).status, 409); assert.deepEqual(await own(A), [D, true]);
    dns[H] = [await key(B)]; eq((await check(B)).json.txt, true); assert.deepEqual([await own(A), await own(B)], [[D, false], [D, true]]); eq((await browser(D).get('/api/boot')).json.brand.name, 'QWB');
    // The same rule for the pages of an account.
    const a = await newAccount(A.b, 'Pages'), W = `/api/accounts/${a}/domains`, i = (await A.b.post(W, { host: D })).json.id, k = (await A.b.get(W)).json.rows[0].token; dns[H] = [await key(B), k]; eq((await A.b.post(`${W}/${i}/check`)).status, 409); assert.deepEqual(await own(B), [D, true]);
    dns[H] = [k]; eq((await A.b.post(`${W}/${i}/check`)).json.txt, true); assert.deepEqual(await own(B), [D, false]); dns[H] = [k, await key(B)]; eq((await check(B)).status, 409); await A.b.del(`${W}/${i}`); await put(A, ''); await put(B, '');
  } finally { Object.assign(names, was) }
});

test('the address of a deleted agency stays closed for its customers', async () => {
  const x = await newAgency(p, 'Gone', 'gone'); await x.b.put('/api/agency/slug', { slug: 'gone-new' }); const d = await p.del('/api/platform/agencies/' + x.id, { name: 'Gone' }); eq(d.status, 200, JSON.stringify(d.json));
  for (const s of ['gone', 'gone-new']) { eq((await A.b.put('/api/agency/slug', { slug: s })).status, 409); eq((await browser(s + '.crm.test').get('/api/boot')).status, 404); await assert.rejects(tx({ scope: 'auth' }, q => q.all(`insert into agencies (name, slug) values ('x', $1)`, [s])), /belonged to another/) }
  eq((await p.post('/api/platform/agencies', { name: 'Back', slug: 'gone', email: 'x@y.example' })).status, 200); // the owner of the platform may
});

test('a choice in a coupon or a campaign is only taken from the own account', async () => {
  const [a, b] = [await newAccount(A.b, 'Choices'), await newAccount(B.b, 'Choices')], c = await db.connect(), far = 'eeeeeeee-0000-4000-8000-00000000000e', P = '/api/accounts/' + a;
  await fill(c, { agency: B.id, account: b, user: (await one('select user_id as u from memberships where agency_id = $1', [B.id])).u, id: far }, 800001, 'zqel'); c.release();
  for (const t of ['products', 'numbers', 'wa_templates', 'stages', 'workflows']) assert.ok(await one(`select 1 from ${t} where id = $1`, [far]), t);
  const r = await A.b.post(P + '/money/coupons', { code: 'FAR', kind: 'percent', value: 1000, products: [far] }); eq(r.status, 400); eq((await all('select 1 from coupons where account_id = $1', [a])).length, 0, 'it would be a coupon for everything');
  const m = await A.b.post(P + '/campaigns', { name: 'May', channel: 'SMS', body: 'News', audience: { tags: ['x'] }, per_hour: 60, number_id: far, number: far, template_id: far, template: far, template_b: far }); eq(m.status, 200, m.raw.body); const row = await one('select * from campaigns where id = $1', [m.json.id]); assert.ok(!JSON.stringify(row).includes(far), JSON.stringify(row));
  const u = (await one('select user_id as u from memberships where agency_id = $1', [B.id])).u, t = await A.b.post(P + '/care/time', { user_id: u, day: '2027-01-04', hours: 2, note: 'x' }); eq(t.status, 400, t.raw.body); eq(t.json.field, 'user_id'); eq((await A.b.post(P + '/care/time', { day: '2027-01-04', hours: 2, note: 'x' })).status, 200, 'the own hours go in');
  // The database refuses it by itself too, whatever a program forgets.
  const k = (await one(`insert into contacts (agency_id, account_id, name) values ($1, $2, 'Kim') returning id`, [A.id, a])).id; await assert.rejects(all(`insert into manual_actions (agency_id, account_id, contact_id, kind, workflow_id) values ($1, $2, $3, 'Call', $4)`, [A.id, a, k, far]), e => e.code === '23503' && /workflow_id_place/.test(e.constraint));
});

test('a key of one account reaches nothing of another', async () => {
  const [a, b] = [await newAccount(A.b, 'Keys'), await newAccount(B.b, 'Keys')], c = await db.connect(), far = 'cccccccc-0000-4000-8000-00000000000c', P = '/api/accounts/' + a; await fill(c, { agency: B.id, account: b, user: (await one('select user_id as u from memberships where agency_id = $1', [B.id])).u, id: far }, 900001, 'zqkey'); c.release();
  const k = await A.b.post(P + '/report/keys', { name: 'Site', can: Object.keys((await A.b.get(P + '/report/keys')).json.can) }), m = await A.b.post(P + '/mcp/keys', { name: 'AI', perms: Object.keys((await A.b.get(P + '/mcp')).json.perms) }); assert.ok(k.json.key && m.json.key, k.raw.body + m.raw.body);
  const state = async () => await one(`select md5(string_agg(x::text, '')) as h from (select x::text from contacts x where account_id = $1 union all select x::text from deals x where account_id = $1 union all select x::text from tasks x where account_id = $1 union all select x::text from appointments x where account_id = $1 union all select x::text from messages x where account_id = $1) x`, [b]), was = await state();
  const go = async (key: string, method: string, url: string, body?: object, host = 'aaa.crm.test') => { await db.query('truncate attempts'); const r = await server.inject({ method, url, headers: { host, authorization: 'Bearer ' + key, 'content-type': 'application/json' }, ...(body ? { payload: JSON.stringify(body) } : {}) }); assert.ok(!r.body.includes('zqkey'), `${method} ${url} ${r.body.slice(0, 300)}`); return r }, ids = Object.fromEntries('contact deal pipeline stage calendar owner user assignee company template form task number'.split(' ').flatMap(x => [[x, far], [x + '_id', far]])); let n = 0;
  for (const [w, u] of server.doors.filter(([w, u]) => /^\/api\/v1\/[a-z]/.test(u) && w !== 'HEAD' && w !== 'OPTIONS')) { const r = await go(k.json.key, w, u.replace(':id', far) + `?contact=${far}&contact_id=${far}&calendar=${far}&pipeline=${far}`, w === 'GET' ? undefined : { ...ids, name: 'Word', title: 'Word', text: 'Word', channel: 'SMS', start: '2030-01-07T10:00:00Z', url: 'https://hook.example/x' }); if (/:id/.test(u)) assert.notEqual(r.statusCode, 200, w + u); n++ }
  assert.ok(n > 25, String(n)); eq((await go(k.json.key, 'GET', '/api/v1/contacts', undefined, 'bbb.crm.test')).statusCode, 401, 'a key works at the address of its agency only');
  const tools = (await go(m.json.key, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json().result.tools; assert.ok(tools.length > 8);
  for (const t of tools) await go(m.json.key, 'POST', '/mcp', { jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name: t.name, arguments: Object.fromEntries(Object.keys(t.inputSchema.properties).map(x => [x, /contact|^id$|task|deal|booking|agent|automation/.test(x) ? far : /query|search|name/.test(x) ? 'zqke' : 'Word'])), account: b } });
  assert.deepEqual(await state(), was); eq((await all(`select 1 from deals where account_id = $1 and to_jsonb(deals)::text like '%' || $2 || '%' union all select 1 from appointments where account_id = $1 and to_jsonb(appointments)::text like '%' || $2 || '%' union all select 1 from tasks where account_id = $1 and to_jsonb(tasks)::text like '%' || $2 || '%'`, [a, far])).length, 0);
});

test('a wrong secret never gets the PayPal pass of somebody else', async () => {
  const { pass } = await import('../server/pay/paypal.ts'), l = { id: 'paypal-client-1', secret: 'paypal-secret-1', live: false }; eq(await pass(l), 'pp-pass'); await assert.rejects(pass({ ...l, secret: 'a-guess' })); eq(await pass(l), 'pp-pass');
});

test('who sees only the own contacts does not change the links in everybody\'s messages', async () => {
  const a = await newAccount(A.b, 'Links'), P = `/api/accounts/${a}`, L = await join_(A.b, 'aaa.crm.test', P + '/team', 'lim@x.example', 'user', { only_assigned: true }), mk = async (u, b) => { const r = await A.b.post(P + u, b); eq(r.status, 200, r.raw.body); return r.json.id }, t = await mk('/trigger-links', { name: 'Prices', url: 'shop.example/prices' }), k = await mk('/camp-links', { url: 'shop.example', source: 'poster', medium: 'print', campaign: 'may' });
  for (const [u, b] of [[`/trigger-links/${t}`, { name: 'Prices', url: 'evil.example' }], [`/camp-links/${k}`, { url: 'evil.example', source: 'poster', medium: 'print', campaign: 'may' }]] as const) { eq((await L.put(P + u, b)).status, 403, u); eq((await L.del(P + u)).status, 403, u); eq((await A.b.put(P + u, { ...b, url: 'shop.example/new' })).status, 200, u) }
  eq((await L.get(P + '/trigger-links')).status, 200); eq((await L.post(P + '/trigger-links', { name: 'Mine', url: 'shop.example/mine' })).status, 200);
});

test('no address gives, links or changes anything of another customer', { timeout: 300_000 }, async () => {
  const c = await db.connect(), id = (x: string) => `${x.repeat(8)}-0000-4000-8000-00000000000${x}`, boss = async g => (await one('select user_id as u from memberships where agency_id = $1 and role = $2', [g, 'owner'])).u;
  // Ours, a neighbour in the same agency, and somebody in another agency.
  const O = { id: id('a'), agency: A.id, word: 'qwown' }, N = { id: id('d'), agency: A.id, word: 'zqnear' }, X = { id: id('b'), agency: B.id, word: 'zqfar' }; let n = 700001;
  for (const x of [O, N, X]) {
    await c.query('insert into users (id, email, name) values ($1, $2, $3)', [x.id, `${x.word}@u.example`, x.word + ' user']); await c.query('insert into accounts (id, agency_id, name) values ($1, $2, $3)', [x.id, x.agency, x.word + ' account']); await c.query(`insert into memberships (id, user_id, agency_id, account_id, role) values ($1, $1, $2, $1, 'user')`, [x.id, x.agency]);
    const r = await fill(c, { agency: x.agency, account: x.id, user: x === O ? await boss(A.id) : x.id, id: x.id }, n++, x.word); assert.ok(r.made.length > 350, String(r.made.length)); assert.ok(Object.keys(r.bad).length < 8, JSON.stringify(r.bad));
  }
  const M = await join_(A.b, 'aaa.crm.test', `/api/accounts/${O.id}/team`, 'mia@x.example', 'admin'); await fill(c, { agency: B.id, account: null, user: X.id, id: X.id }, n++, X.word); c.release();
  const { rows: tabs } = await db.query(`select c.relname as t, ${`exists (select 1 from pg_attribute where attrelid = c.oid and attname = 'account_id')`} as acc from pg_class c where relkind = 'r' and relnamespace = 'public'::regnamespace and exists (select 1 from pg_attribute where attrelid = c.oid and attname = 'agency_id') and relname not in ('audit_log', 'backup_settings')`);
  const state = `select t, h from (${tabs.map(({ t, acc }) => `select '${t}' as t, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h from "${t}" x where ${acc ? `account_id in ('${N.id}', '${X.id}') or account_id is null and agency_id = '${B.id}'` : `agency_id = '${B.id}'`}`).join(' union all ')}) z order by t`;
  const before = await all(state), links = `select t, r from (${tabs.filter(x => x.acc).map(({ t }) => `select '${t}' as t, x::text as r from "${t}" x where account_id = '${O.id}' and (x::text like '%${N.id}%' or x::text like '%${X.id}%')`).join(' union all ')}) z`; assert.deepEqual(await all(links), []);
  const doors = server.doors.filter(([m, u]) => /^\/api\/(accounts\/:acc|agency)\//.test(u) && !/\/(slug|domain|sso|security)\b|restore/.test(u)), found: string[] = []; let sent = 0; assert.ok(doors.length > 1200);
  const send = async (m: string, u: string, b?: object, who = A.b) => { if (sent++ % 40 === 0) await db.query('truncate attempts'); const r = await who[m.toLowerCase() === 'delete' ? 'del' : m.toLowerCase()]?.(u, b); if (r && (who === M ? /zqnear|zqfar/i : /zqfar/i).test(r.raw.body)) found.push(`${m} ${u.split('?')[0]} ${r.status} ${r.raw.body.slice(Math.max(0, r.raw.body.search(/zqnear|zqfar/i) - 80)).slice(0, 160)}`); return r };
  const at = (u: string, i: string, acc = O.id) => u.replace(':acc', acc).replace(/:[a-z_]+(\([^)]*\))?|\*/gi, i), body = i => ({ ...Object.fromEntries('contact owner user calendar pipeline stage template media parent deal company form design page flow workflow agent product coupon course community event store site list segment campaign channel number folder file asset ticket project order invoice document service rental room sequence script partner domain connection login account snapshot plan'.split(' ').flatMap(k => [[k, i], [k + '_id', i], [k + 's', [i]]])), name: 'Word', title: 'Word', text: 'Word', id: i, ids: [i] });
  for (const [m, u] of doors.filter(d => d[0] === 'GET')) { if (/:acc/.test(u)) eq((await send('GET', at(u, X.id, X.id))).status, 404, u); const own = /:acc\/.*:|agency\/.*:/.test(u); for (const v of [N, X]) await send('GET', at(u, own ? v.id : O.id) + `?contact=${v.id}&owner=${v.id}&calendar=${v.id}&pipeline=${v.id}&form=${v.id}&id=${v.id}&user=${v.id}&campaign=${v.id}&product=${v.id}&project=${v.id}&ref=${v.id}`, undefined, v === N ? M : A.b) }
  // An admin of one account looks for the neighbour, the owner of the agency for the other agency. What somebody offers to everybody is there for everybody.
  const mine = x => !/\/market\b/.test(x); assert.deepEqual(found.filter(mine), []); found.length = 0;
  for (const [m, u] of doors.filter(d => ['PUT', 'POST', 'DELETE'].includes(d[0]))) { const inAgency = /^\/api\/agency\//.test(u); for (const v of inAgency ? [X] : [N, X]) { const who = v === N ? M : A.b; if (v === N && !/:acc.*:/.test(u)) continue; if (!inAgency) eq((await send(m, at(u, X.id, X.id), body(X.id))).status, 404, u); await send(m, at(u, v.id), body(v.id), who) } }
  assert.deepEqual(found.filter(mine), []); const now = await all(state); // seo_keywords: "page" is a text there, gp_suppliers: "number" is one
  assert.deepEqual(now.filter((x, i) => x.h !== before[i].h).map(x => x.t), []); assert.deepEqual((await all(links)).filter(x => !['seo_keywords', 'gp_suppliers'].includes(x.t)).map(x => x.t + ' ' + x.r.slice(0, 300)), []);
});
