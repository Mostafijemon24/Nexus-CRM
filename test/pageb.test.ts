import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { claude } from './fakes.ts';

const C = await claude(); process.env.TEST_AI = C.url;
const { browser, done, join_, newAccount, newAgency, owner, tx } = await import('./setup.ts'), { buildKind, tidyChats } = await import('../server/ai/build-chat.ts');
after(async () => { await done(); C.close() });
const p = await owner(), one = await newAgency(p, 'Blue Harbor', 'blue'), two = await newAgency(p, 'Green Hill', 'green'), a = one.b, acc = await newAccount(a, 'Riverbend Dental'), other = await newAccount(a, 'Oak Street Gym'), far = await newAccount(two.b, 'Far Away'), A = (s: string, x = acc) => `/api/accounts/${x}${s}`, H = 'blue.crm.test', KEY = 'sk-ant-test-key-000000000001';
const sql = <T = any>(s: string, v?: unknown[], account = acc, agency = one.id) => tx({ scope: 'account', agency, account }, q => q.all<T>(s, v)), only = await join_(a, H, A('/team'), 'only@riverbend.example', 'user', { only_assigned: true }), user = await join_(a, H, A('/team'), 'user@riverbend.example', 'user');
const ok = (r: any, s = 200) => { assert.equal(r.status, s, JSON.stringify(r.json) || r.raw.body.slice(0, 300)); return r.json };

test('building by chat: no key, permissions, the conversation is kept for each person, and only allowed changes come back', async () => {
  buildKind('try', { guide: a => `GUIDE ${a.sel} ${a.only}`, op: { type: 'object', properties: { op: { type: 'string' } }, required: ['op'], additionalProperties: false }, clean: l => ({ ops: l.filter(x => x.op !== 'bad'), left: l.some(x => x.op === 'bad') ? ['Something was left out.'] : [] }) });
  const U = A('/ai/build-chat'), b = { kind: 'try', ref: 'd-1', design: { title: 'Hello', big: 'data:image/png;base64,' + 'A'.repeat(9000) }, sel: 'x1', only: true, text: 'Make the title larger' };
  const r = await a.post(U, b); assert.equal(r.status, 409); assert.equal(r.json.error, 'No AI key is connected yet'); assert.equal(ok(await a.get(U + '?ref=d-1')).ready, false);
  ok(await a.put(A('/ai/key'), { key: KEY })); ok(await only.post(U, b), 403); ok(await two.b.post(U, b), 404); ok(await a.post(U, { ...b, kind: 'nothing' }), 400); ok(await a.post(U, { ...b, text: ' ' }), 400); ok(await a.post(U, { ...b, ref: '../x' }), 400);
  C.say = () => ({ json: { say: 'Done, it is larger.', ops: [{ op: 'set' }, { op: 'bad' }] } }); const z = ok(await a.post(U, b)); assert.deepEqual(z.ops, [{ op: 'set' }]); assert.deepEqual(z.left, ['Something was left out.']); let s = JSON.stringify(C.seen.at(-1)); assert.match(s, /GUIDE x1 true/); assert.doesNotMatch(s, /AAAAAAAA/, 'pictures inside the design are not sent'); assert.match(s, /Change only this part/);
  ok(await a.post(U, { ...b, sel: '', text: 'And red' })); s = JSON.stringify(C.seen.at(-1).messages); assert.match(s, /Make the title larger.*Done, it is larger.*And red/); assert.equal(C.seen.at(-1).messages.length, 3);
  assert.deepEqual(ok(await a.get(U + '?ref=d-1')).lines.map((l: any) => [!!l.me, l.x, l.n]), [[true, 'Make the title larger', undefined], [false, 'Done, it is larger.', 1], [true, 'And red', undefined], [false, 'Done, it is larger.', 1]]); assert.equal(ok(await user.get(U + '?ref=d-1')).lines.length, 0, 'somebody else has a talk of their own'); assert.equal(ok(await a.get(A('/ai/build-chat?ref=d-1', other))).lines.length, 0);
  await sql(`update build_chats set lines = (select jsonb_agg(jsonb_build_object('x', n::text)) from generate_series(1, 90) n)`); ok(await a.post(U, b)); assert.equal(ok(await a.get(U + '?ref=d-1')).lines.length, 60); assert.equal((await sql(`select jsonb_array_length(lines) as n from build_chats`))[0].n, 60);
  assert.equal((await sql('select count(*)::int n from build_chats', [], far, two.id))[0].n, 0); await sql(`update build_chats set updated_at = now() - interval '91 days'`); await tidyChats(); assert.equal(ok(await a.get(U + '?ref=d-1')).lines.length, 0); ok(await a.post(U, b)); ok(await a.del(U + '?ref=d-1')); assert.equal(ok(await a.get(U + '?ref=d-1')).lines.length, 0);
});
