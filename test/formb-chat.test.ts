import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { claude } from './fakes.ts';

const C = await claude(); process.env.TEST_AI = C.url;
const { browser, done, newAccount, newAgency, owner, join_, tx } = await import('./setup.ts'), { values } = await import('../server/fill.ts');
after(async () => { await done(); C.close() });
const p = await owner(), one = await newAgency(p, 'Blue Harbor', 'blue'), two = await newAgency(p, 'Green Hill', 'green'), a = one.b, acc = await newAccount(a, 'Riverbend Dental'), other = await newAccount(a, 'Oak Street Gym'), A = (s: string, x = acc) => `/api/accounts/${x}${s}`, H = 'blue.crm.test', at = { scope: 'account', agency: one.id, account: acc } as const, sql = <T = any>(s: string, v?: unknown[]) => tx(at, q => q.all<T>(s, v));
const ok = (r: any, s = 200) => { assert.equal(r.status, s, JSON.stringify(r.json) || r.raw.body.slice(0, 300)); return r.json };
const op = (o: string, id: string, set: Record<string, any> = {}, x: object = {}) => ({ do: o, id, kind: '', page: '', after: '', set: Object.entries(set).map(([k, v]) => ({ k, v: typeof v === 'string' ? v : JSON.stringify(v) })), ...x });
const design = { th: { c: '#2f5bff' }, after: { tags: ['form'] }, set: {}, rules: [{ id: 'r1', all: true, if: [{ f: 'new', op: 'is', v: 'Yes' }], do: [{ k: 'tags', v: 'new' }] }], pages: [{ id: 'p1', t: 'One', f: [{ id: 'new', t: 'yesno', l: 'Are you a new patient?', w: 'full' }, { id: 'mail', t: 'email', l: 'Email', w: 'full' }] }, { id: 'p2', t: 'Two', f: [{ id: 'note', t: 'area', l: 'Note', w: 'full' }] }] };
let n = 0; const chat = async (ops: any[], x: object = {}) => { C.say = () => ({ json: { say: 'Done.', ops } }); return ok(await a.post(A('/ai/build-chat'), { kind: 'form', ref: 'f-' + ++n, design, sel: '', only: false, text: 'Please', extra: { page: 'p1' }, ...x })) };
ok(await a.put(A('/ai/key'), { key: 'sk-ant-test-key-000000000001' }));

test('chat: a question that shows only for new patients, with its rule', async () => {
  const z = await chat([op('add_question', 'allergies', { l: 'Which allergies do you have?', r: true }, { kind: 'area', after: 'new' }), op('set_rule', 'x', { all: true, if: [{ f: 'new', op: 'is', v: 'Yes' }], do: [{ k: 'show', to: ['allergies'] }] })]);
  assert.deepEqual(z.left, []); assert.equal(z.ops[0].page, 'p1'); assert.equal(z.ops[0].after, 'new'); assert.equal(z.ops[0].f.t, 'area'); assert.equal(z.ops[0].f.r, true); assert.deepEqual(z.ops[1].rule.do, [{ k: 'show', to: [z.ops[0].f.id] }]);
  // The AI takes a name that is there already: the new question gets another one, and the rule follows it.
  const y = await chat([op('add_question', 'note', { l: 'More' }, { kind: 'text' }), op('set_rule', 'y', { if: [{ f: 'new', op: 'is', v: 'No' }], do: [{ k: 'hide', to: 'note' }] })]); assert.notEqual(y.ops[0].f.id, 'note'); assert.deepEqual([].concat(y.ops[1].rule.do[0].to), [y.ops[0].f.id]);
});
test('chat: what is unknown, foreign or dangerous does not come back, and it is said', async () => {
  const me = ok(await a.get('/api/boot')).me.id; ok(await a.post(A('/calendars', other), { name: 'Foreign calendar', people: [me], minutes: 30, hours: { 1: [['09:00', '17:00']] }, place: 'Here' })); const cal = (await tx({ scope: 'account', agency: one.id, account: other }, q => q.one('select id from calendars'))).id;
  const z = await chat([op('add_question', 'a', { l: 'x' }, { kind: 'iframe' }), op('add_question', 'b', { l: 'When?', cal }, { kind: 'booking' }), op('change_question', 'vanished', { l: 'x' }), op('change_question', 'mail', { onclick: 'alert(1)', l: 'Your email' }), op('delete_page', 'nope'), op('set_rule', 'q', { if: [{ f: 'missing', op: 'is', v: '1' }], do: [{ k: 'show', to: ['note'] }] }), op('set_rule', 'w', { if: [{ f: 'new', op: 'is', v: 'Yes' }], do: [{ k: 'flow', v: '00000000-0000-4000-8000-000000000009' }, { k: 'owner', v: '00000000-0000-4000-8000-000000000009' }] }), op('look', '', { c: 'red;}body{display:none', evil: 1, r: 14 }), op('after', '', { owner: '00000000-0000-4000-8000-000000000009', msg: 'Thank you' }), op('run_code', '')]);
  const s = JSON.stringify(z.ops); for (const w of ['iframe', cal, 'vanished', 'onclick', 'missing', '000000000009', 'display:none', 'evil', 'run_code']) assert.ok(!s.includes(w), w); assert.ok(z.left.length >= 7, z.left.join(' | '));
  assert.deepEqual(z.ops.map((o: any) => o.do), ['add_question', 'change_question', 'look', 'after']); assert.deepEqual(z.ops[2].set, { r: 14 }); assert.equal(z.ops[1].f.l, 'Your email'); assert.equal(z.ops[3].set.msg, 'Thank you');
});
test('chat: only the selected question may change', async () => {
  const z = await chat([op('change_question', 'mail', { r: true }), op('change_question', 'note', { r: true }), op('delete_question', 'new'), op('look', '', { c: '#000000' }), op('delete_rule', 'r1'), op('add_page', 'p9', { t: 'x' })], { sel: 'mail', only: true }); assert.deepEqual(z.ops.map((o: any) => [o.do, o.id]), [['change_question', 'mail']]); assert.equal(z.left.length, 5);
});
test('translations keep to the texts that were sent, and need a person who builds', async () => {
  const f = ok(await a.post(A('/forms'), { name: 'T', draft: design })).id, u = A(`/forms/${f}/translate`), only = await join_(a, H, A('/team'), 'only@riverbend.example', 'user', { only_assigned: true });
  C.say = () => ({ json: { texts: [{ n: 0, text: 'Hola' }, { n: 7, text: 'no' }, { n: 1, text: ' ' }] } }); assert.deepEqual(ok(await a.post(u, { to: 'es', texts: [{ k: 'a.l', v: 'Hello' }, { k: 'b.l', v: 'Bye' }] })).texts, { 'a.l': 'Hola' });
  ok(await a.post(u, { to: 'xx', texts: [{ k: 'a', v: 'b' }] }), 400); ok(await a.post(u, { to: 'es', texts: [] }), 400); ok(await only.post(u, { to: 'es', texts: [{ k: 'a', v: 'b' }] }), 403); ok(await two.b.post(u, { to: 'es', texts: [{ k: 'a', v: 'b' }] }), 404);
});
test('the code for other websites is there only while the form is online', async () => {
  const f = ok(await a.post(A('/forms'), { name: 'Embed me', draft: design })).id, slug = (await sql('select slug from forms where id = $1', [f]))[0].slug, v = browser(H); assert.equal((await v.get(`/f/${slug}/embed.js`)).status, 404); ok(await a.post(A(`/forms/${f}/publish`), {}));
  const r = await v.get(`/f/${slug}/embed.js`); assert.equal(r.status, 200); assert.match(String(r.raw.headers['content-type']), /javascript/); assert.equal(r.raw.headers['cross-origin-resource-policy'], 'cross-origin'); assert.ok(r.raw.body.includes(slug)); assert.doesNotThrow(() => new Function(r.raw.body)); assert.equal((await v.get('/f/nothing-here/embed.js')).status, 404);
});
test('the personal link fills in what is known, for that person and that account only', async () => {
  const f = ok(await a.post(A('/forms'), { name: 'Known', draft: { ...design, set: { known: true } } })).id, slug = (await sql('select slug from forms where id = $1', [f]))[0].slug; ok(await a.post(A(`/forms/${f}/publish`), {})); const c = ok(await a.post(A('/contacts'), { name: 'Grace Lin', email: 'grace@river.example' })).id, id = c || (await sql('select id from contacts'))[0].id;
  const l = await tx(at, async q => { const { homeOf } = await import('../server/fill.ts'); return (await values(q, { agency: one.id, account: acc }, id, {}, await homeOf(q, { agency: one.id, account: acc })))['form_link:' + slug] }); assert.match(l!, new RegExp(`/f/${slug}\\?k=.{20,}`)); const u = new URL(l!), v = browser(H);
  assert.ok((await v.get(u.pathname + u.search)).raw.body.includes('grace@river.example')); assert.ok(!(await v.get(u.pathname)).raw.body.includes('grace@river.example')); assert.ok(!(await v.get(u.pathname + u.search.slice(0, -3) + 'abc')).raw.body.includes('grace@river.example'));
});
