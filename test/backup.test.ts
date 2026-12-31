import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

// A pretend Google Drive and a pretend S3 cloud.
const cloud = new Map<string, Buffer>(), drive = new Map<string, Buffer>(); let s3Down = false, folders = 0, auths: string[] = [];
const fake = createServer(async (q, r) => {
  const parts: Buffer[] = []; for await (const x of q) parts.push(x as Buffer); const body = Buffer.concat(parts), u = new URL(q.url!, 'http://x'), json = (o: object, h = {}) => { r.writeHead(200, { 'content-type': 'application/json', ...h }); r.end(JSON.stringify(o)) };
  if (u.pathname.startsWith('/s3/')) { if (s3Down) { r.writeHead(403); return r.end('<Error><Code>AccessDenied</Code></Error>') } auths.push(String(q.headers.authorization)); const k = u.pathname; if (q.method === 'PUT') { cloud.set(k, body); r.end() } else if (q.method === 'DELETE') { cloud.delete(k); r.writeHead(204); r.end() } else if (cloud.has(k)) r.end(cloud.get(k)); else { r.writeHead(404); r.end() } return }
  if (u.pathname === '/token') { const p = new URLSearchParams(body.toString()); if (p.get('grant_type') === 'authorization_code' && p.get('code') !== 'good') { r.writeHead(400); return r.end('{"error":"invalid_grant"}') } return json({ access_token: 'at', refresh_token: 'rt' }) }
  if (q.headers.authorization !== 'Bearer at' && !u.pathname.startsWith('/up/')) { r.writeHead(401); return r.end('{}') }
  if (u.pathname === '/upload/drive/v3/files') return json({}, { location: `http://127.0.0.1:${(fake.address() as any).port}/up/${drive.size + 1}` });
  if (u.pathname.startsWith('/up/')) { const id = 'f' + u.pathname.slice(4); drive.set(id, body); return json({ id }) }
  if (u.pathname === '/drive/v3/files') { folders++; return json({ id: 'folder' }) } const id = u.pathname.split('/').pop()!; if (id === 'folder') return json({ id, trashed: false }); if (q.method === 'DELETE') { drive.delete(id); r.writeHead(204); return r.end() } return drive.has(id) ? r.end(drive.get(id)) : (r.writeHead(404), r.end());
});
await new Promise<void>(ok => fake.listen(0, '127.0.0.1', ok)); const fakeUrl = `http://127.0.0.1:${(fake.address() as any).port}`; process.env.TEST_S3 = fakeUrl + '/s3'; process.env.TEST_GOOGLE = fakeUrl;
const { browser, done, newAccount, newAgency, owner, tx, join_ } = await import('./setup.ts'), { tick, idle } = await import('../server/worker.ts'), E = await import('../server/backup/engine.ts'), R = await import('../server/registry.ts');
after(async () => { await done(); fake.close() });
const eq: typeof assert.equal = assert.equal, work = async () => { await tick(); await idle() }, sys = (s: string, v?: any[]) => tx({ scope: 'system' }, q => q.all(s, v));

const plat = await owner(), A = await newAgency(plat, 'Alpha', 'alpha'), Z = await newAgency(plat, 'Zeta', 'zeta'), acc = await newAccount(A.b, 'Riverside'), acc2 = await newAccount(A.b, 'Other'), zacc = await newAccount(Z.b, 'Z One');
const P = `/api/accounts/${acc}`, C = P + '/contacts', K = P + '/backup', add = async (b: any, base: string, name: string, x = {}) => (await b.post(base + '/contacts', { name, ...x })).json.id as string, total = async () => (await A.b.get(C)).json.total;
await A.b.post(P + '/fields', { label: 'Plan', type: 'text' }); const c1 = await add(A.b, P, 'Grace', { email: 'g@x.example', custom: { plan: 'Gold' } }), c2 = await add(A.b, P, 'Omar'); await A.b.post(`${C}/${c1}/notes`, { body: 'বাংলা নোট' }); await add(A.b, `/api/accounts/${acc2}`, 'Elsewhere'); await add(Z.b, `/api/accounts/${zacc}`, 'Zed');
const manual = async (b = A.b, k = K) => { const r = await b.post(k + '/now'); eq(r.status, 200, JSON.stringify(r.json)); await work(); return (await b.get(k)).json.list.find((x: any) => x.id === r.json.id) };
const restore = async (i: string, o: any, b = A.b, k = K) => { const r = await b.post(`${k}/${i}/restore`, o); eq(r.status, 200, JSON.stringify(r.json)); await work(); const [j] = await sys('select * from restores where id = $1', [r.json.id]); return j };

test('every new table that belongs to an account is in the backup', async () => { const t = (await sys(`select table_name from information_schema.columns where table_schema = 'public' and column_name = 'account_id' and table_name not in ('memberships', 'links', 'audit_log', 'file_copies', 'backup_settings', 'backup_places', 'backups', 'restores', 'booking_mails', 'calendar_feeds', 'channels', 'numbers', 'events', 'deliveries', 'ai_settings', 'ai_caps', 'ai_usage', 'ai_holds', 'ai_jobs', 'chat_visitors', 'pay_logins', 'pay_tries', 'plan_subs', 'plan_payments', 'wallets', 'wallet_moves', 'usage', 'usage_days')`)).map(x => x.table_name).filter(x => !R.SKIP.has(x)).sort(); assert.deepEqual([...E.TABLES].sort(), t) });
test('a backup knows every link between its tables, and puts parents back before children', async () => {
  const l = await sys(`select c.conrelid::regclass::text as t, a.attname as col, c.confrelid::regclass::text as to from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1] where c.contype = 'f'`), T = E.TABLES, bad: string[] = [];
  for (const x of l) if (T.includes(x.t) && T.includes(x.to) && x.col !== 'account_id') { const k = R.LINKS[x.t]?.[x.col]; if (k?.to !== x.to) bad.push(`${x.t}.${x.col} -> ${x.to} is not in links`); else if (k.need && x.t !== x.to && T.indexOf(x.to) > T.indexOf(x.t)) bad.push(`${x.to} must come before ${x.t}`) }
  assert.deepEqual(bad, []); assert.equal(new Set(T).size, T.length);
});

test('each level gets its own schedule without anybody setting it up', async () => {
  await work(); const s = await sys(`select level, is_on, at_time, timezone, next_run from backup_settings`); eq(s.length, 1 + 2 + 3); assert.ok(s.every(x => x.is_on && +x.next_run > Date.now() && +x.next_run < Date.now() + 86400_000)); eq(s.filter(x => x.level === 'account' && x.timezone === 'Asia/Dhaka').length, 3);
  await sys(`update backup_settings set next_run = now() - interval '1 minute'`); await work(); await work(); await work(); const b = await sys('select level, kind, status, error from backups'); eq(b.length, 6); assert.ok(b.every(x => x.status === 'Completed' && x.kind === 'Daily'), JSON.stringify(b)); eq((await sys(`select 1 from backup_settings where next_run < now() + interval '20 hours'`)).length <= 6, true); await work(); eq((await sys('select 1 from backups')).length, 6, 'not twice');
});

test('a copy is locked, holds only its own account, and opens with the recovery key alone', async () => {
  const b = await manual(), f = E.fileOf(b.id), raw = readFileSync(f); assert.ok(!raw.includes('Grace')); assert.deepEqual(b.counts, { ...Object.fromEntries(E.TABLES.map(x => [x, 0])), custom_fields: 1, contacts: 2, notes: 1 });
  const key = (await A.b.post(K + '/key')).json.key, out = execFileSync('node', ['scripts/open-backup.ts', f, '--key', key], { encoding: 'utf8', env: { PATH: process.env.PATH } }); assert.match(out, /Grace/); assert.match(out, /বাংলা নোট/); assert.ok(!/Elsewhere|Zed/.test(out));
  assert.throws(() => execFileSync('node', ['scripts/open-backup.ts', f, '--key', (key as string).replace(/^./, c => c === 'A' ? 'B' : 'A')], { stdio: 'pipe' }));
  const bad = Buffer.from(raw); bad[bad.length - 40]! ^= 1; writeFileSync(f, bad); const j = await restore(b.id, { mode: 'test' }); eq(j.status, 'Failed'); assert.match(j.error, /damaged/); eq(await total(), 2); writeFileSync(f, raw); eq((await restore(b.id, { mode: 'test' })).status, 'Completed');
});

test('restore: only what is missing, everything, one part', async () => {
  const b = await manual(); await A.b.put(`${C}/${c2}`, { name: 'Omar changed' }); await A.b.post(C + '/bulk', { do: 'delete', ids: [c1] }); const late = await add(A.b, P, 'Late');
  eq((await restore(b.id, { mode: 'missing' })).status, 'Completed'); eq(await total(), 3); eq((await A.b.get(`${C}/${c2}`)).json.name, 'Omar changed');
  await A.b.post(C + '/bulk', { do: 'delete', ids: [c1] }); await A.b.post(C + '/bulk', { do: 'purge', ids: [c1] }); eq((await restore(b.id, { mode: 'missing' })).result.contacts, 1); const g = (await A.b.get(`${C}/${c1}`)).json; eq(g.notes[0].body, 'বাংলা নোট'); eq(g.custom.plan, 'Gold');
  await A.b.put(P + '/profile', { name: 'Renamed', timezone: 'UTC' }); eq((await restore(b.id, { mode: 'replace', part: 'Contacts and notes' })).status, 'Completed'); eq(await total(), 2); eq((await A.b.get(`${C}/${c2}`)).json.name, 'Omar'); eq((await A.b.get(`${C}/${late}`)).status, 404); eq((await A.b.get(P + '/profile')).json.name, 'Renamed');
  await restore(b.id, { mode: 'replace' }); eq((await A.b.get(P + '/profile')).json.name, 'Riverside');
  const before = (await A.b.get(K)).json.list.filter((x: any) => x.kind === 'Before restore'); assert.ok(before.length >= 4, 'a copy is made before each restore'); eq((await A.b.get(`/api/accounts/${acc2}/contacts`)).json.total, 1, 'other accounts are not touched');
});

test('test copy, and bringing back a deleted account', async () => {
  const b = await manual(), k = '/api/agency/backup', j = await restore(b.id, { mode: 'copy' }, A.b, k), n = j.result.account; assert.notEqual(n, acc); eq((await A.b.get(`/api/accounts/${n}/contacts`)).json.total, 2); eq(await total(), 2);
  const x = await newAccount(A.b, 'Doomed'); await add(A.b, `/api/accounts/${x}`, 'Survivor'); eq((await A.b.del(`/api/agency/accounts/${x}`, { name: 'Doom' })).status, 400); eq((await A.b.del(`/api/agency/accounts/${x}`, { name: 'Doomed' })).status, 200); eq((await A.b.get(`/api/accounts/${x}/contacts`)).status, 404);
  const g = (await A.b.get(k)).json.below.find((y: any) => y.id === x); eq(g.gone, true); const r = await restore(g.last_id, { mode: 'missing' }, A.b, k); eq(r.error, null); eq((await A.b.get(`/api/accounts/${r.result.account}/contacts`)).json.rows[0].name, 'Survivor');
});

test('nobody can touch the copies of another agency', async () => {
  const b = await manual(); for (const [w, k] of [[Z.b, '/api/agency/backup'], [Z.b, `/api/accounts/${zacc}/backup`]] as const) { eq((await w.post(`${k}/${b.id}/restore`, { mode: 'replace' })).status, 404); eq((await w.get(`${k}/${b.id}/file`)).status, 404) }
  const u = await join_(A.b, 'alpha.crm.test', P + '/team', 'u@a.example', 'user'); eq((await u.get(K)).status, 403); eq((await A.b.get(`${K}/${b.id}/file`)).status, 200); eq((await A.b.get('/api/agency/backup')).json.below.some((x: any) => x.name === 'Zeta' || x.name === 'Z One'), false);
});

test('S3-type cloud: sent, fetched when the server copy is gone, reported when it fails', async () => {
  eq((await A.b.post(K + '/places', { kind: 'Amazon S3', bucket: 'x/../y', key: 'k', secret: 's', region: 'us-east-1' })).status, 400); eq((await A.b.post(K + '/places', { kind: 'Amazon S3', bucket: 'good', key: 'k', secret: 's', region: 'evil.example/#' })).status, 400);
  eq((await A.b.post(K + '/places', { kind: 'Amazon S3', bucket: 'good-bucket', key: 'AKID', secret: 'shhh', region: 'us-east-1' })).status, 200); assert.match(auths[0]!, /AWS4-HMAC-SHA256 Credential=AKID/); eq(cloud.size, 0, 'the test file is removed'); assert.ok(!JSON.stringify((await A.b.get(K)).json).includes('shhh')); assert.ok(!JSON.stringify(await sys('select config_enc from backup_places')).includes('shhh'));
  const b = await manual(); eq(b.stored.length, 2); eq(cloud.size, 1); rmSync(E.fileOf(b.id)); eq((await restore(b.id, { mode: 'test' })).status, 'Completed');
  // Big files: sent once, locked, and brought back when the disk lost them.
  const { filesRound, fetchFiles, sendFiles } = await import('../server/backup/vault.ts'), { randomUUID } = await import('node:crypto'), { mkdirSync } = await import('node:fs'), { config } = await import('../server/config.ts'), disk = randomUUID(), dir = config.dataDir + '/media', film = Buffer.alloc(300_000, 'film'), n0 = cloud.size;
  mkdirSync(dir, { recursive: true }); writeFileSync(`${dir}/${disk}`, film); const [ag] = await sys('select agency_id from accounts where id = $1', [acc]); await sys(`insert into media_files (agency_id, account_id, name, type, size, disk) values ($1, $2, 'film.mp4', 'video/mp4', $3, $4)`, [ag.agency_id, acc, film.length, disk]);
  assert.deepEqual((await A.b.get(K)).json.files, { n: 1, size: film.length, safe: 0, error: null }); await filesRound(); eq(cloud.size, n0 + 1); eq(await sendFiles(), 0, 'only once'); eq((await A.b.get(K)).json.files.safe, 1); assert.ok(![...cloud.values()].some(x => x.includes('filmfilm')));
  rmSync(`${dir}/${disk}`); eq((await restore(b.id, { mode: 'missing' })).status, 'Completed'); assert.ok(readFileSync(`${dir}/${disk}`).equals(film)); rmSync(`${dir}/${disk}`); s3Down = true; assert.deepEqual(await fetchFiles(acc), { back: 0, lost: 1 }); s3Down = false; assert.deepEqual(await fetchFiles(), { back: 1, lost: 0 });
  // Recordings of meetings: the film and its sound, from their own folder.
  const vid = config.video.dir = config.dataDir + '/video', n2 = cloud.size, rec = randomUUID(), mp3 = Buffer.alloc(20_000, 'talk'); mkdirSync(vid, { recursive: true }); writeFileSync(`${vid}/${rec}.mp4`, film); writeFileSync(`${vid}/${rec}.mp3`, mp3); const [mt] = await sys(`insert into vr_meetings (agency_id, account_id, title) values ($1, $2, 'Talk') returning id`, [ag.agency_id, acc]);
  await sys(`insert into vr_recordings (id, agency_id, account_id, meeting_id, server, state, file, sound, size, sound_size) values ($1, $2, $3, $4, 'platform', 'Ready', $5, $6, $7, $8)`, [rec, ag.agency_id, acc, mt.id, rec + '.mp4', rec + '.mp3', film.length, mp3.length]); await filesRound(); eq(cloud.size, n2 + 2); const { files } = (await A.b.get(K)).json; eq(files.n, 3); eq(files.safe, 3); assert.ok(![...cloud.values()].some(x => x.includes('talktalk')));
  for (const e of ['.mp4', '.mp3']) rmSync(`${vid}/${rec}${e}`); eq((await restore(b.id, { mode: 'missing' })).status, 'Completed'); assert.ok(readFileSync(`${vid}/${rec}.mp4`).equals(film)); assert.ok(readFileSync(`${vid}/${rec}.mp3`).equals(mp3)); await sys('delete from vr_meetings where id = $1', [mt.id]);
  await sys('delete from media_files where disk = $1', [disk]); await sys(`update file_copies set seen_at = now() - interval '9 years'`); const n1 = cloud.size; await filesRound(); eq(cloud.size, n1 - 3); eq((await sys('select 1 from file_copies')).length, 0);
  s3Down = true; const f = await manual(); eq(f.status, 'Completed'); assert.match(f.error, /AccessDenied/); assert.match((await A.b.get(K)).json.places[0].error, /AccessDenied/); s3Down = false;
});

test('Google Drive', async () => {
  const k = '/api/agency/backup', s = await A.b.post(k + '/google', { folder: 'My copies' }), u = new URL(s.json.url), state = u.searchParams.get('state')!; eq(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file'); eq(u.searchParams.get('redirect_uri'), 'https://crm.test/oauth/google');
  const back = await browser('crm.test').get('/oauth/google?' + new URLSearchParams({ code: 'good', state })); assert.match(String(back.raw.headers.location), /^https:\/\/alpha\.crm\.test\/#a-backups\/google\?/); eq((await browser('crm.test').get('/oauth/google?state=x.y')).status, 400);
  eq((await Z.b.post(k + '/google/finish', { code: 'good', state })).status, 400, 'another login cannot finish it'); eq((await A.b.post(K + '/google/finish', { code: 'good', state })).status, 400, 'another level cannot finish it');
  eq((await A.b.post(k + '/google/finish', { code: 'good', state })).status, 200); eq((await A.b.post(k + '/google/finish', { code: 'good', state })).status, 429, 'once'); eq(folders, 1);
  const b = await manual(A.b, k); eq(b.stored[1].label, 'My copies'); const a = await manual(); eq(a.stored.length, 3, 'a sub-account copy also goes to the agency place'); eq(folders, 1); rmSync(E.fileOf(b.id)); eq((await restore(b.id, { mode: 'test' }, A.b, k)).status, 'Completed');
});

test('the whole system: a real database copy that opens again', async () => {
  const b = await manual(plat, '/api/platform/backup'); eq(b.status, 'Completed', b.error); const j = await restore(b.id, { mode: 'test' }, plat, '/api/platform/backup'); eq(j.status, 'Completed', j.error); assert.ok(j.result.tables >= 17); eq((await plat.post(`/api/platform/backup/${b.id}/restore`, { mode: 'replace' })).status, 400);
});

test('how long copies are kept', () => {
  const now = Date.parse('2026-12-30T12:00:00Z'), day = 86400_000, l = Array.from({ length: 400 }, (_, i) => ({ id: String(i), kind: 'Daily', status: 'Completed', created_at: new Date(now - i * day - 3600_000) })), drop = new Set(E.toDrop(l, { d: 14, w: 8, m: 12 }, now)), kept = l.filter(x => !drop.has(x.id)); assert.ok(kept.length >= 14 + 6 + 9 && kept.length <= 34, String(kept.length)); for (let i = 0; i < 14; i++) assert.ok(!drop.has(String(i))); assert.ok(+kept.at(-1)!.created_at < now - 300 * day);
  const old = [{ id: 'a', kind: 'By hand', status: 'Completed', created_at: new Date(now - 99 * day) }, { id: 'f', kind: 'Daily', status: 'Failed', created_at: new Date(now - 99 * day) }]; assert.deepEqual(E.toDrop(old, { d: 1, w: 0, m: 0 }, now), ['f'], 'the only good copy always stays');
});
test('old copies are removed from the server and the cloud', async () => { const b = await manual(); const n = cloud.size; await sys(`update backups set created_at = now() - interval '90 days' where id = $1`, [b.id]); await manual(); eq((await sys('select 1 from backups where id = $1', [b.id])).length, 0); eq(existsSync(E.fileOf(b.id)), false); eq(cloud.size, n) });
test('pages, forms and automations come back, but nothing starts by itself', async () => {
  const A2 = await newAgency(plat, 'Build', 'buildx'), acc = await newAccount(A2.b, 'Maker'), P = `/api/accounts/${acc}`, ok = async (r: any) => { const x = await r; assert.equal(x.status, 200, JSON.stringify(x.json)); return x.json }, q = (s: string, v?: any[], account = acc) => tx({ scope: 'account', agency: A2.id, account }, x => x.all(s, v));
  const { PNG } = await import('./fakes.ts'), pic = (await ok(A2.b.post(P + '/assets', { name: 'a.png', data: PNG.toString('base64') }))).id, f = (await ok(A2.b.post(P + '/forms', { name: 'Ask', draft: { th: {}, pages: [{ t: '', f: [{ id: 'e', t: 'email', l: 'Email' }] }] } }))).id, d = (await ok(A2.b.post(P + '/designs', { name: 'Home', draft: { k: 'page', th: {}, steps: [{ n: '1', s: [{ id: 's', cols: [[{ id: 'i', t: 'Image', src: '/a/' + pic }, { id: 'f', t: 'Form', form: f }]] }] }] } }))).id; await ok(A2.b.post(`${P}/forms/${f}/publish`)); await ok(A2.b.post(`${P}/designs/${d}/publish`));
  const w = (await ok(A2.b.post(P + '/flows', { name: 'Hello', draft: { trig: [{ id: 't', t: 'contact_new' }, { id: 'u', t: 'form', form: f }], set: {}, nodes: [{ id: 'a', t: 'wait', k: 'time', n: 3, u: 'days' }, { id: 'b', t: 'note', text: 'x' }] } }))).id; await ok(A2.b.post(`${P}/flows/${w}/on`)); await ok(A2.b.post(P + '/contacts', { name: 'Wai Ter', email: 'w@home.example' })); const { flows } = await import('../server/flows.ts'); await flows(); assert.equal((await q(`select count(*)::int n from workflow_runs where status = 'Active'`))[0]!.n, 1);
  const b = await manual(A2.b, P + '/backup'); assert.equal(b.status, 'Completed', b.error); const j = await restore(b.id, { mode: 'copy' }, A2.b, '/api/agency/backup').catch(() => null) || await restore(b.id, { mode: 'copy' }, A2.b, P + '/backup'); assert.equal(j.status, 'Completed', j.error); const to = j.result.account as string; assert.notEqual(to, acc); await flows();
  const [n] = await q('select * from workflows', [], to), [nf] = await q('select * from forms', [], to), [nd] = await q('select * from designs', [], to), [na] = await q('select id from assets', [], to), [o] = await q('select hook from workflows'); assert.deepEqual([n!.is_on, n!.listens], [false, []]); assert.notEqual(n!.hook, o!.hook); assert.equal(n!.draft.trig[1].form, nf!.id); assert.ok(JSON.stringify(nd!.live).includes('/a/' + na!.id)); assert.ok(!JSON.stringify([nd, nf, n]).includes(pic)); assert.equal(nd!.live.steps[0].s[0].cols[0][1].form, nf!.id); assert.notEqual(nf!.slug, (await q('select slug from forms'))[0]!.slug);
  const [r] = await q('select status from workflow_runs', [], to); assert.equal(r!.status, 'Stopped'); assert.equal((await q('select count(*)::int n from events', [], to))[0]!.n, 0); await q('delete from forms'); const k = await restore(b.id, { mode: 'replace' }, A2.b, P + '/backup'); assert.equal(k.status, 'Completed', k.error); assert.equal((await q('select id from forms'))[0]!.id, f); assert.equal((await q('select is_on from workflows'))[0]!.is_on, false); assert.equal((await q('select status from workflow_runs'))[0]!.status, 'Stopped');
});

test('WhatsApp numbers come back where they are connected, and never into another account', async () => {
  const [ch] = await sys(`insert into channels (agency_id, account_id, kind, config, secret_enc, hook) select agency_id, id, 'whatsapp', '{"waba":"1"}', '', encode(gen_random_bytes(24), 'hex') from accounts where id = $1 returning id, agency_id`, [acc]); await sys(`insert into wa_numbers (agency_id, account_id, channel_id, ext_id, phone, away) values ($1, $2, $3, '77', '+15550001111', 'Closed now')`, [ch.agency_id, acc, ch.id]);
  const b = await manual(); await sys('delete from wa_numbers'); eq((await restore(b.id, { mode: 'missing' })).status, 'Completed'); eq((await sys('select away from wa_numbers'))[0]?.away, 'Closed now');
  const j = await restore(b.id, { mode: 'copy' }, A.b, '/api/agency/backup'); eq(j.status, 'Completed', j.error); eq((await sys('select account_id from wa_numbers')).length, 1);
});
