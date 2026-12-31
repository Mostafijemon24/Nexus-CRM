import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { done, newAccount, newAgency, owner, tx } from './setup.ts';
import { csvCell, parseCsv } from '../server/csv.ts';
after(done);
const eq: typeof assert.equal = assert.equal, plat = await owner(), A = await newAgency(plat, 'Alpha', 'alpha'), acc = await newAccount(A.b, 'One'), C = `/api/accounts/${acc}/contacts`;

test('csv', () => { assert.deepEqual(parseCsv('\uFEFFa;b\r\n"x;1";"say ""hi""\nthere"\r\n\r\n'), [['a', 'b'], ['x;1', 'say "hi"\nthere']]); eq(csvCell('=1+1'), "'=1+1"); eq(csvCell('+1 555-0100'), '+1 555-0100'); eq(csvCell('-cmd'), "'-cmd") });
test('fields, contacts, notes, search', async () => {
  const f = await A.b.post(`/api/accounts/${acc}/fields`, { label: 'Plan', type: 'select', options: ['Gold', 'Silver'] }), n = await A.b.post(`/api/accounts/${acc}/fields`, { label: 'বাংলা', type: 'number' }); eq(f.json.key, 'plan'); eq(n.json.key, 'field');
  const c = await A.b.post(C, { name: 'Zoë 100%_x', email: 'ZOE@x.example', phone: '+880 1711-000000', tags: ['vip', 'vip', 'new'], custom: { plan: 'gold', field: '12,5' } }); const x = (await A.b.get(`${C}/${c.json.id}`)).json; eq(x.email, 'zoe@x.example'); assert.deepEqual(x.tags, ['vip', 'new']); assert.deepEqual(x.custom, { plan: 'Gold', field: 125 });
  eq((await A.b.post(C, { name: 'B', custom: { plan: 'Tin' } })).status, 400); eq((await A.b.post(C, { name: '' })).json.field, 'name'); eq((await A.b.post(C, { name: 'B', email: 'bad' })).status, 400);
  eq((await A.b.post(C, { name: 'Again', phone: '8801711000000' })).json.duplicate.id, c.json.id); assert.ok((await A.b.post(C, { name: 'Again', phone: '8801711000000', force: true })).json.id);
  eq((await A.b.get(C + '?q=' + encodeURIComponent('100%_'))).json.total, 1); eq((await A.b.get(C + '?q=%25')).json.total, 1); eq((await A.b.get(C + '?tag=vip')).json.total, 1);
  await A.b.post(`${C}/${c.json.id}/notes`, { body: '<b>hi</b>' }); eq((await A.b.get(`${C}/${c.json.id}`)).json.notes[0].body, '<b>hi</b>');
  await A.b.post(C + '/bulk', { do: 'delete', ids: [c.json.id] }); eq((await A.b.get(C)).json.total, 1); eq((await A.b.get(C + '?deleted=1')).json.total, 1); await A.b.post(C + '/bulk', { do: 'restore', ids: [c.json.id] }); eq((await A.b.get(C)).json.total, 2);
  await A.b.del(`/api/accounts/${acc}/fields/${f.json.id}`); assert.deepEqual((await A.b.get(`${C}/${c.json.id}`)).json.custom, { field: 125 });
});
test('import', async () => {
  const csv = 'First Name,Last Name,Email,Phone,Tags,বাংলা\nAnn,Lee,ann@x.example,+1 555 000 1111,"a,b",7\nAnn,Again,ANN@x.example,,,\nZoe,,zoe@x.example,,extra,\n,,,,,\nBad,,not-an-email,,,\n'; const p = await A.b.post(C + '/import', { csv }); assert.deepEqual(p.json.guess, ['first', 'last', 'email', 'phone', 'tags', 'c.field']);
  const r = await A.b.post(C + '/import', { csv, map: p.json.guess, tags: 'list-1', update: true }); eq(r.json.added, 1); eq(r.json.updated, 1); eq(r.json.badTotal, 1); eq(r.json.bad[0].row, 5); eq(r.json.skipped, 1);
  const a = (await A.b.get(C + '?q=ann')).json.rows[0]; eq(a.name, 'Ann Lee'); assert.deepEqual(a.tags, ['a', 'b', 'list-1']); const e = (await A.b.get(C + '/export')).raw.body; assert.match(e, /Ann Lee,ann@x\.example,\+1 555 000 1111/);
  const again = await A.b.post(C + '/import', { csv, map: p.json.guess }); eq(again.json.added, 0);
});
test('100,000 contacts stay fast', async () => {
  await tx({ scope: 'account', agency: A.id, account: acc }, q => q.all(`insert into contacts (agency_id, account_id, name, email, phone, tags) select $1, $2, 'Person ' || md5(i::text), 'p' || i || '@bulk.example', '+1 555 ' || i, array['t' || i % 50] from generate_series(1, 100000) i`, [A.id, acc]));
  for (const u of ['', '?q=p99999', '?tag=t7', '?sort=name&page=900', '?q=person']) { const t = performance.now(), r = await A.b.get(C + u), ms = performance.now() - t; console.log(`  ${u || 'first page'}: ${Math.round(ms)} ms`); eq(r.status, 200); assert.ok(ms < 1000, `${u} took ${ms}`) }
  const rows = ['Name,Email', ...Array.from({ length: 20000 }, (_, i) => `N${i},p${i * 10}@bulk.example`)].join('\n'), t = performance.now(), r = await A.b.post(C + '/import', { csv: rows, map: ['name', 'email'] }); console.log(`  import 20,000: ${Math.round(performance.now() - t)} ms`, r.json); eq(r.json.added, 9999 + 1);
});
