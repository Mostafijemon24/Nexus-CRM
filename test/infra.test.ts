// How the program is installed and kept: keys, health data at rest, records that stay, the seal over the log, and the files that start the containers.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const heard: string[] = [], kept = new Map<string, Buffer>(), out = createServer(async (q, r) => { heard.push(q.method + ' ' + q.url); const b: Buffer[] = []; for await (const x of q) b.push(x as Buffer); if (q.method === 'PUT') kept.set(q.url!, Buffer.concat(b)); if (q.method === 'GET' && !kept.has(q.url!)) { r.writeHead(404); return r.end() } r.end(q.method === 'GET' ? kept.get(q.url!) : '{}') }); await new Promise<void>(ok => out.listen(0, '127.0.0.1', ok)); const port = (out.address() as any).port; process.env.TEST_S3 = `http://127.0.0.1:${port}/s3`;
const { browser, done, join_, newAccount, newAgency, owner, server, tx, PW } = await import('./setup.ts'), { seal } = await import('../server/crypto.ts'), { sealDays, proveOne } = await import('../server/law/proof.ts'), { SEALED } = await import('../server/rekey.ts'), { sweep, tick, idle } = await import('../server/worker.ts'), { logged } = await import('../server/app.ts'), { outbox } = await import('../server/mail.ts'), { sendDue } = await import('../server/calendar.ts');
const eq: typeof assert.equal = assert.equal, file = (f: string) => readFileSync(new URL('../' + f, import.meta.url), 'utf8'), root = new URL('..', import.meta.url).pathname;
const db = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL }); await db.connect(); const raw = async (s: string, v?: any[]) => (await db.query(s, v)).rows as any[];
after(async () => { await db.end(); await done(); out.close() });
const good = async (r: any) => { const x = await r; eq(x.status, 200, JSON.stringify(x.json) + (x.json ? '' : x.raw?.payload?.slice(0, 200))); return x.json }, bad = async (r: any, status: number, what?: RegExp) => { const x = await r; eq(x.status, status, JSON.stringify(x.json)); if (what) assert.match(JSON.stringify(x.json), what) };
const plat = await owner(), A = await newAgency(plat, 'Alpha', 'alpha'), Z = await newAgency(plat, 'Zeta', 'zeta'), clinic = await newAccount(A.b, 'Clinic'), K = `/api/accounts/${clinic}`, W = K + '/law', eva = await join_(A.b, 'alpha.crm.test', K + '/team', 'eva@clinic.example', 'admin');
const id = async (b: any) => (await b.get('/api/boot')).json.me.id as string, evaId = await id(eva), bossId = await id(A.b), SECRET = 'JBSWY3DPEHPK3PXP';
for (const u of [evaId, bossId]) await tx({ scope: 'auth' }, q => q.all('update user_secrets set totp_on = true, totp_enc = $2, totp_last = 0 where user_id = $1', [u, seal(SECRET, u)]));
const at = { scope: 'account', agency: A.id, account: clinic } as const, pat = (await good(eva.post(K + '/contacts', { name: 'Pia Holm', email: 'pia@home.example' }))).id as string;
const key = (await good(eva.post(K + '/fields', { label: 'Diagnosis', type: 'text' }))).id, inside = () => tx(at, q => q.one('select lw_show(value) as v from lw_private where contact_id = $1', [pat])).then(x => x!.v);

/* ---- Health data at rest ---- */
test('a protected field is closed in the database, and only the program has the key', async () => {
  await db.query(`update contacts set custom = '{"diagnosis": "Asthma"}' where id = $1`, [pat]); await good(eva.put(`${K}/fields/${key}/protect`, { on: true, role: 'chosen', people: [evaId] }));
  const v = (await raw('select value from lw_private where contact_id = $1', [pat]))[0].value; assert.deepEqual(Object.keys(v), ['~']); assert.ok(!Buffer.from(v['~'], 'base64').toString('latin1').includes('Asthma')); await assert.rejects(raw('select lw_show(value) from lw_private'), /cannot be opened/, 'also for the owner of the database');
  eq((await good(eva.get(`${W}/private/${pat}`)))[0].value, 'Asthma'); await good(eva.put(`${W}/private/${pat}`, { diagnosis: 'Hay fever' })); eq(await inside(), 'Hay fever'); await good(eva.put(`${W}/private/${pat}`, { diagnosis: 'Asthma' }));
  // What came in without the key, for example from an old version, is closed by the next round.
  await db.query('alter table lw_private disable trigger lw_hide'); await db.query(`update lw_private set value = '"Asthma"'`); await db.query('alter table lw_private enable trigger lw_hide'); await tx({ scope: 'system' }, q => q.all('select lw_hide_rest()')); assert.deepEqual(Object.keys((await raw('select value from lw_private'))[0].value), ['~']); eq(await inside(), 'Asthma');
  assert.match((await A.b.get(`/api/agency/compliance/person/${clinic}/${pat}`)).raw.body, /Pia Holm/); assert.ok(!(await A.b.get(`/api/agency/compliance/person/${clinic}/${pat}`)).raw.body.includes('"~"'));
});

/* ---- Nothing goes to a company without an agreement ---- */
test('health data does not reach other programs without a written agreement, and what they read is in the log', async () => {
  const k = await good(eva.post(K + '/report/keys', { name: 'Site', can: ['contacts:read'] })), m = await good(eva.post(K + '/mcp/keys', { name: 'Claude', perms: ['contacts'] })), h = await good(eva.post(K + '/report/hooks', { name: 'Zap', url: `http://127.0.0.1:${port}/hook`, events: ['contact_new'] }));
  const api = () => server.inject({ url: '/api/v1/contacts', headers: { host: 'alpha.crm.test', authorization: 'Bearer ' + k.key } }), mcp = () => server.inject({ method: 'POST', url: '/mcp', headers: { host: 'crm.test', authorization: 'Bearer ' + m.key, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' }, payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_contact', arguments: { contact: pat } } }) });
  eq((await api()).statusCode, 200); assert.match((await mcp()).body, /Pia Holm/); await good(eva.put(W + '/hipaa', { on: true, idle: 10, per_day: 5 }));
  eq((await api()).statusCode, 403); let r = await mcp(); eq(r.statusCode, 403); assert.ok(!r.body.includes('Pia')); heard.length = 0; const t = await eva.post(`${K}/report/hooks/${h.id}/test`); assert.ok(!heard.some(x => x.includes('/hook')), JSON.stringify(t.json)); eq((await raw('select status from rp_sends order by id desc limit 1'))[0]?.status, 'Failed');
  await good(eva.post(W + '/baa', { provider: 'webhook', state: 'Signed', signed_on: '2026-01-05' })); eq((await api()).statusCode, 200); assert.match((await mcp()).body, /Pia Holm/); assert.ok((await good(eva.get(`${W}/views?contact=${pat}`))).rows.some((x: any) => x.who === 'MCP: Claude'), 'the AI connector leaves a line');
  eq((await server.inject({ url: '/api/v1/contacts/' + pat, headers: { host: 'alpha.crm.test', authorization: 'Bearer ' + k.key } })).statusCode, 200); const v = (await good(eva.get(`${W}/views?contact=${pat}`))).rows; assert.ok(v.some((x: any) => x.who === 'API: Site' && x.what === 'Viewed'), 'and so does the API');
});
test('a copy of the account goes to no cloud without an agreement', async () => {
  await good(eva.post(K + '/backup/places', { kind: 'Amazon S3', bucket: 'good-bucket', key: 'AKID', secret: 'shhh', region: 'us-east-1' })); heard.length = 0; const go = async () => { const r = await good(eva.post(K + '/backup/now')); await tick(); await idle(); return (await good(eva.get(K + '/backup'))).list.find((x: any) => x.id === r.id) };
  assert.ok(await go()); eq(heard.filter(x => x.startsWith('PUT')).length, 0, heard.join()); await good(eva.post(W + '/baa', { provider: 'storage', state: 'Signed', signed_on: '2026-01-05' })); await go(); assert.ok(heard.some(x => x.startsWith('PUT')), 'with an agreement it does');
});

test('an email about a visit does not say what the visit is about, also not in its own closing words', async () => {
  const c = (await good(eva.post(K + '/calendars', { name: 'Colonoscopy', people: [evaId], minutes: 30, hours: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(d => [d, [['09:00', '12:00']]])), notice_min: 0, thanks: 'Do not eat before the scan' }))).id, k = (await good(eva.get(K + '/calendars'))).calendars.find((x: any) => x.id === c), g = browser('alpha.crm.test'), d = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
  const t = await good(g.get(`/api/public/book/${k.slug}/times?from=${d}&to=${d}`)); await good(eva.put(W + '/hipaa', { on: true, idle: 10, per_day: 5, cover: true })); await good(eva.post(W + '/baa', { provider: 'sysmail', state: 'Signed', signed_on: '2026-01-05' })); outbox.length = 0; await good(g.post('/api/public/book/' + k.slug, { start: t[1], name: 'Guest', email: 'guest@home.example', note: 'bleeding' })); await sendDue();
  assert.ok(outbox.some(m => m.to === 'guest@home.example'), 'it is sent'); assert.ok(!/Colonoscopy|Do not eat|bleeding|eva\b(?!@)/.test(JSON.stringify(outbox.map(m => [m.subject, m.text, m.ics]))), JSON.stringify(outbox));
});

/* ---- The seal ---- */
test('a line of the access log that is changed, added or taken away later is noticed', async () => {
  // Two days ago and yesterday, written in as they would stand there.
  for (const d of [2, 1]) for (const n of [1, 2]) await db.query(`insert into lw_views (agency_id, account_id, user_id, who, what, path, contact_id, first_at, at, slot) values ($1, $2, $3, 'eva', 'Viewed', $4, $5, now() - $6::interval, now() - $6::interval, $7)`, [A.id, clinic, evaId, 'contacts/' + n, pat, `${d} days`, 1000 * d + n]);
  await sealDays(); let p = await proveOne(clinic); eq(p!.bad, null); eq(p!.days, 2); const day = (await raw(`select to_char(min(day), 'YYYY-MM-DD') as d from lw_seals`))[0].d;
  await db.query(`update lw_views set who = 'somebody' where path = 'contacts/1' and slot = 2001`); eq((await proveOne(clinic))!.bad, day); assert.ok((await raw(`select 1 from notices where kind = 'law' and title like '%access log%'`)).length); await db.query(`update lw_views set who = 'eva' where slot = 2001`); eq((await good(eva.post(W + '/proof'))).bad, null);
  await db.query('begin'); await db.query('delete from lw_views where slot = 2002'); await db.query('commit'); eq((await good(eva.post(W + '/proof'))).bad, day, 'a line that is gone');
  // Whoever also writes a new sum for the day has no key for the seal.
  await db.query(`update lw_seals s set (views, changes, hash) = (select * from lw_day(s.account_id, s.day)) where day = $1`, [day]); eq((await good(eva.post(W + '/proof'))).bad, day); assert.equal((await good(eva.get(W + '/hipaa'))).list.find((x: any) => x.key === 'seal').state, 'missing');
  await assert.rejects(tx(at, q => q.all(`update lw_seals set views = 0 returning day`)).then(l => { if (!l.length) throw new Error('nothing changed') }), /nothing changed|denied/);
});

/* ---- Changing the master key ---- */
const child = (code: string, env: object) => { const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 120_000 }); eq(r.status, 0, r.stderr + r.stdout); return r.stdout };
test('every place with something closed by the master key is known to the tool that changes the key', async () => {
  const l = await raw(`select table_name || '.' || column_name as c from information_schema.columns where table_schema = 'public' and column_name ~ '_enc$' order by 1`); assert.deepEqual(l.map(x => x.c), Object.keys(SEALED).sort());
});
test('the master key is changed: logins, connections, health fields, backups and the seal go on, and the old key is not needed', async () => {
  const old = process.env.MASTER_KEY!, now = randomBytes(32).toString('base64'), ch = (await raw(`insert into channels (agency_id, account_id, kind, secret_enc, hook) values ($1, $2, 'twilio', '', 'x1') returning id`, [A.id, clinic]))[0].id; await db.query('update channels set secret_enc = $2 where id = $1', [ch, seal('{"token":"tok-1"}', 'channel:' + ch)]);
  assert.ok((await raw('select 1 from backups')).length);
  const run = (env: object, ...a: string[]) => spawnSync(process.execPath, ['server/rekey.ts', ...a], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' }), before = (await raw('select secret_enc from channels where id = $1', [ch]))[0].secret_enc;
  let r = run({ MASTER_KEY: now, MASTER_KEY_OLD: randomBytes(32).toString('base64') }); eq(r.status, 1, 'a wrong old key'); assert.match(r.stderr, /Nothing was changed/); eq((await raw('select secret_enc from channels where id = $1', [ch]))[0].secret_enc, before);
  r = run({ MASTER_KEY: now, MASTER_KEY_OLD: old }, 'check'); eq(r.status, 1); assert.match(r.stdout, /still needs the old key: channels.secret_enc/);
  r = run({ MASTER_KEY: now, MASTER_KEY_OLD: old }); eq(r.status, 0, r.stderr); assert.match(r.stdout, /changed: lw_private.value/); for (const x of [old, now, 'tok-1', SECRET]) assert.ok(!(r.stdout + r.stderr).includes(x), 'no secret on the screen'); r = run({ MASTER_KEY: now, MASTER_KEY_OLD: old }, 'check'); eq(r.status, 0, r.stdout);
  // A program that has only the new key.
  const o = JSON.parse(child(`
    const { build } = await import('./server/app.ts'), { tx, pool } = await import('./server/db.ts'), { open, totp } = await import('./server/crypto.ts'), { keyOf } = await import('./server/backup/engine.ts'), { prove } = await import('./server/law/proof.ts'), app = await build(), H = { host: 'alpha.crm.test', origin: 'https://alpha.crm.test', 'x-nexus': '1' };
    const a = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: 'eva@clinic.example', password: ${JSON.stringify(PW)} } }), cookie = String(a.headers['set-cookie']).split(';')[0], b = await app.inject({ method: 'POST', url: '/api/auth/totp', headers: { ...H, cookie }, payload: { code: totp('${SECRET}', Math.floor(Date.now() / 30000)) } });
    const c = String(b.headers['set-cookie'] || cookie).split(';')[0], p = await app.inject({ url: '${W}/private/${pat}', headers: { ...H, cookie: c } }), s = { scope: 'system' }, ch = await tx(s, q => q.one("select secret_enc from channels where id = '${ch}'")), k = await tx(s, q => q.all('select * from backups')), pr = await tx(s, q => prove(q, '${clinic}'));
    console.log(JSON.stringify({ step: a.json().step, two: b.statusCode, field: p.json()[0]?.value, token: open(ch.secret_enc, 'channel:${ch}'), keys: k.map(x => keyOf(x.key_enc, { level: x.level, agency: x.agency_id, account: x.account_id }).length), days: pr.days, bad: pr.bad })); await app.close(); await pool.end();`, { MASTER_KEY: now, MASTER_KEY_OLD: '' }).trim().split('\n').at(-1)!);
  eq(o.step, 'totp'); eq(o.two, 200); eq(o.field, 'Asthma'); eq(o.token, '{"token":"tok-1"}'); assert.ok(o.keys.length && o.keys.every((n: number) => n === 32)); eq(o.days, 2); assert.ok(o.bad, 'a seal that did not fit before does not fit after it either');
  eq((await raw(`select value#>>'{}' as v from settings where key = 'server_mark'`))[0].v, createHash('sha256').update('crm.test' + old).digest('hex').slice(0, 32), 'the seller of a licence sees the same server');
  r = run({ MASTER_KEY: old, MASTER_KEY_OLD: now }); eq(r.status, 0, r.stderr); // back again for the tests below
  eq(await inside(), 'Asthma');
});

/* ---- What has to stay ---- */
test('agreements, incidents and the access log stay for six years when the sub-account is deleted', async () => {
  const b = (await good(eva.get(W + '/baa'))).rows.find((x: any) => x.provider === 'storage'); await good(eva.del(`${W}/baa/${b.id}`)); const early = await eva.get(W + '/kept'); eq(early.status, 200); assert.ok(early.json.some((x: any) => x.what === 'Agreement' && x.why === 'Deleted' && x.doc.provider === 'storage')); const n = (await raw('select count(*)::int as n from lw_views where account_id = $1', [clinic]))[0].n; assert.ok(n > 4);
  await db.query('delete from accounts where id = $1', [clinic]); eq((await raw('select count(*)::int as n from lw_views where account_id = $1', [clinic]))[0].n, n); eq((await raw('select count(*)::int as n from lw_private'))[0].n, 0, 'the health data itself is gone');
  const g = await good(A.b.get('/api/agency/law/gone')); eq(g.length, 1); eq(g[0].name, 'Clinic'); eq(g[0].views, n); const d = await A.b.get('/api/agency/law/gone/' + clinic); eq(d.status, 200); eq(d.json.access.length, n); assert.ok(d.json.records.some((x: any) => x.doc.provider === 'webhook')); assert.equal((await good(Z.b.get('/api/agency/law/gone'))).length, 0); await bad(Z.b.get('/api/agency/law/gone/' + clinic), 404);
  await assert.rejects(tx({ scope: 'agency', agency: A.id }, q => q.all('delete from lw_kept returning id')), /denied/); await assert.rejects(tx({ scope: 'agency', agency: A.id }, q => q.all('delete from lw_views returning id')), /denied/);
});

/* ---- Logs and leftovers ---- */
test('the log has no question and no personal link, and Caddy asks for certificates without the key in the address', async () => {
  eq(logged('/reset/' + 'a1'.repeat(22) + '?email=pia@home.example'), '/reset/…'); eq(logged(`/api/accounts/${clinic}/contacts/${pat}?q=pia`), `/api/accounts/${clinic}/contacts/${pat}`);
  const ask = (h: object, q = '') => server.inject({ url: '/internal/domain?domain=alpha.crm.test' + q, headers: { host: 'app:3000', ...h } }), asks = /ask (\S+)/.exec(file('Caddyfile'))![1]!; eq((await ask({ 'x-key': 'internal' })).statusCode, 200); eq((await ask({ 'x-key': 'wrong' })).statusCode, 403); eq((await ask({})).statusCode, 403); assert.ok(!asks.includes('KEY'), asks); assert.match(file('Caddyfile'), /bind 127\.0\.0\.1/);
});
test('leftovers of a cut-off program are cleared, and nothing else', async () => {
  const d = mkdtempSync(join(tmpdir(), 'nxsweep-')), old = new Date(Date.now() - 2 * 86400_000); for (const n of ['nexus-restore-aB3dE6', 'nx-aB3dE6', 'nexus-open-aB3dE6', 'nexus-data', 'other']) { mkdirSync(join(d, n)); if (n !== 'nexus-open-aB3dE6') utimesSync(join(d, n), old, old) }
  await sweep(d); assert.deepEqual(['nexus-restore-aB3dE6', 'nx-aB3dE6', 'nexus-open-aB3dE6', 'nexus-data', 'other'].map(n => existsSync(join(d, n))), [false, false, true, true, true]);
});

/* ---- The files that start it ---- */
/** A part of a compose file: from its name to the next one on the same level. */
const part = (f: string, n: string) => new RegExp(`\\n  ${n}:\\n((?:    .*\\n|\\n|  #.*\\n)+)`).exec(file(f))![1]!;
test('containers have no rights they do not need, and the database is not in the network of the others', () => {
  const y = file('docker-compose.yml'), app = y.slice(y.indexOf('x-app:'), y.indexOf('\nservices:')); for (const [n, t] of Object.entries({ app, db: part('docker-compose.yml', 'db'), caddy: part('docker-compose.yml', 'caddy'), pdf: part('docker-compose.yml', 'pdf'), hoster: part('docker-compose.yml', 'hoster'), alone: part('hoster/docker-compose.yml', 'hoster') })) for (const w of ['read_only: true', 'cap_drop: [ALL]', 'no-new-privileges:true', 'mem_limit:', 'pids_limit:']) assert.ok(t.includes(w), `${n}: ${w}`);
  assert.match(part('docker-compose.yml', 'db'), /networks: \[store\]/); assert.match(y, /store: \{ internal: true \}/); assert.ok(!/ports:/.test(part('docker-compose.yml', 'db'))); assert.ok(!app.includes('DATABASE_ADMIN_URL')); for (const n of ['app', 'voice']) assert.ok(!/ADMIN_URL|\*admin/.test(part('docker-compose.yml', n)), n); for (const n of ['hoster', 'caddy', 'pdf']) assert.ok(!/store/.test(/networks:.*/.exec(part('docker-compose.yml', n))![0]), n);
  for (const f of ['docker-compose.yml', 'Dockerfile', 'pdf/Dockerfile', 'hoster/Dockerfile', 'deploy/caddy/Dockerfile']) for (const m of file(f).matchAll(/(?:image: |FROM )(\S+)/g)) { const i = m[1]!.replace(/^\$\{\w+:-(.*)\}$/, '$1'); if (!i.endsWith(':local')) assert.match(i, /:v?\d+\.\d+\.\d+|:17\.\d+/, `${f}: ${i} has no full version`) }
});
test('the fence keeps hosted websites away from the video server, private networks and the information service', () => {
  const r = execFileSync('sh', [root + 'hoster/fence.sh', 'rules'], { encoding: 'utf8', env: { PATH: process.env.PATH, VIDEO_NET: '10.213.47' } }), l = r.split('\n'), i = (x: string) => l.findIndex(y => y.includes(x)); assert.ok(i('-d 10.213.47.0/27 -j DROP') > 0 && i('-d 10.213.47.0/27 -j DROP') < i('-d 10.213.0.0/16 -j RETURN'), 'before the rule that lets a site reach its own database'); for (const n of ['169.254.0.0/16', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10']) assert.ok(r.includes(`-d ${n} -j DROP`), n);
  eq(spawnSync('sh', [root + 'hoster/fence.sh', 'rules'], { env: { PATH: process.env.PATH, VIDEO_NET: '1;reboot' } }).status, 1);
});
test('scripts are right, secrets stay out of images and out of Git', () => {
  for (const f of ['install.sh', 'scripts/restore-system.sh', 'scripts/wordpress-hosting.sh', 'scripts/new-master-key.sh']) execFileSync('bash', ['-n', root + f]); assert.match(file('install.sh'), /chmod 600 \.env/); assert.match(file('.gitignore'), /^\.env\.\*$/m); assert.match(file('.dockerignore'), /^\.env\.\*$/m);
  // The script on a server that is not there: docker is a stand-in that writes down what it was asked.
  const d = mkdtempSync(join(tmpdir(), 'nxkey-')); mkdirSync(join(d, 'scripts')); mkdirSync(join(d, 'bin')); writeFileSync(join(d, 'scripts/k.sh'), file('scripts/new-master-key.sh')); writeFileSync(join(d, 'bin/docker'), '#!/bin/sh\necho "$@" >> "$LOG"\ncase "$*" in *rekey.ts*) exit ${FAIL:-0};; esac\n', { mode: 0o755 }); const first = 'A=1\nMASTER_KEY=old+/key=\nMASTER_KEY_OLD=\n', E = join(d, '.env'), go = (fail: string, ...a: string[]) => spawnSync('bash', [join(d, 'scripts/k.sh'), ...a], { env: { PATH: join(d, 'bin') + ':' + process.env.PATH, LOG: join(d, 'log'), FAIL: fail }, encoding: 'utf8' }), read = () => readFileSync(E, 'utf8');
  writeFileSync(E, first); eq(go('1').status, 1); eq(read(), first, 'after a failure the old key is back'); const r = go('0'); eq(r.status, 0, r.stderr); assert.match(read(), /^MASTER_KEY_OLD=old\+\/key=$/m); assert.match(read(), /^MASTER_KEY=[A-Za-z0-9+/]{43}=$/m); assert.ok(!r.stdout.includes('old+/key')); eq(go('0').status, 1, 'not twice'); eq(go('1', 'finish').status, 1); assert.match(read(), /old\+/); eq(go('0', 'finish').status, 0); assert.match(read(), /^MASTER_KEY_OLD=$/m);
  const lock = JSON.parse(file('package-lock.json')).packages; for (const [n, p] of Object.entries<any>(lock)) if (n && !p.link) { assert.match(p.resolved || '', /^https:\/\/registry\.npmjs\.org\//, n); assert.ok(p.integrity?.startsWith('sha512-'), n) }
});
test('the web entrance: every general setting stands there once, else Caddy does not start', () => {
  const s = readFileSync(new URL('../Caddyfile', import.meta.url), 'utf8'), top = s.slice(0, s.indexOf('\n}\n')); assert.deepEqual(['servers {', 'on_demand_tls {', 'timeouts {'].map(x => top.split(x).length - 1), [1, 1, 1]);
  const d = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8'); for (const x of ['db', 'server', 'web', 'mobile', 'desktop', 'extension', 'hoster', 'scripts']) assert.ok(d.includes(`COPY ${x} ./${x}`), x + ' is in the package');
});
