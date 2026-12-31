// What the modules stand on: connections to other services, lists, news for the team.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { outFake } from './fakes.ts';

const F = await outFake(); process.env.TEST_OUT = F.url;
const S = await import('./setup.ts'); after(async () => { F.close(); await S.done() });
const { connection, service } = await import('../server/connections.ts'), { register, NOTICES } = await import('../server/registry.ts'), { good } = await import('../server/out.ts'), { notify } = await import('../server/notify.ts');
register({ notices: { 'test.news': 'Something for the test' } });
service('t-key', { name: 'Key service', about: 'x', keys: [['shop', 'Shop'], ['key', 'Key', true]], check: async u => ({ label: good(await u.call('https://api.keys.example/me', { headers: { 'x-key': u.secret.key } })).name }) });
service('t-own', { name: 'Own calendar', about: 'x', own: true, oauth: { provider: 'google', scope: 'cal' }, check: async u => ({ label: good(await u.call('https://www.googleapis.com/me')).email }) });
let valid = 'tok-1'; F.answer(/^GET api\.keys\.example\/me/, a => a.headers['x-key'] === 'good' ? { name: 'Shop One' } : { status: 401, json: { error: { message: 'Wrong key' } } });
F.answer(/^POST oauth2\.googleapis\.com\/token/, a => a.body.grant_type === 'refresh_token' ? (valid = 'tok-2', { access_token: 'tok-2', expires_in: 3600 }) : { access_token: 'tok-1', refresh_token: 'ref-1', expires_in: 1 });
F.answer(/^GET www\.googleapis\.com\/me/, a => a.headers.authorization === 'Bearer ' + valid ? { email: 'rita@example.com' } : { status: 401 });

test('connections: keys, sign-in, new tokens, and nobody sees those of others', async () => {
  const own = await S.owner(), { b: ag, id: agency } = await S.newAgency(own, 'North', 'north'), a = await S.newAccount(ag, 'One'), b = await S.newAccount(ag, 'Two'), A = `/api/accounts/${a}/connections`;
  assert.equal((await ag.post(A + '/t-key', { shop: 's', key: 'bad' })).status, 400); assert.equal((await ag.post(A + '/t-key', { shop: 's', key: 'good' })).json.label, 'Shop One');
  let l = (await ag.get(A)).json.services.find((x: any) => x.kind === 't-key'); assert.equal(l.rows.length, 1); assert.ok(!JSON.stringify(l).includes('good')); assert.equal((await ag.get(`/api/accounts/${b}/connections`)).json.services.find((x: any) => x.kind === 't-key').rows.length, 0);
  assert.equal((await ag.put('/api/agency/app-keys/google', { client_id: 'client-1', secret: 'secret-1' })).status, 200);
  const u = new URL((await ag.post(A + '/t-own', { back: 'set-calendars' })).json.url), st = u.searchParams.get('state')!; assert.equal(u.searchParams.get('client_id'), 'client-1');
  const m = S.browser('crm.test'), r = await m.get('/oauth/back?code=c1&state=' + encodeURIComponent(st)); assert.equal(r.status, 302); assert.match(String(r.raw.headers.location), /^https:\/\/north\.crm\.test\/#connect-back\/set-calendars\?/);
  assert.equal((await ag.post(`/api/accounts/${b}/connections/finish`, { code: 'c1', state: st })).status, 400); valid = 'tok-2'; /* tok-1 lives one second: a new one is fetched before the first call */
  const f = await ag.post(A + '/finish', { code: 'c1', state: st }); assert.equal(f.status, 400); // while connecting nothing is stored yet, so the token of the sign-in itself has to work
  valid = 'tok-1'; const st2 = new URL((await ag.post(A + '/t-own')).json.url).searchParams.get('state')!, f2 = await ag.post(A + '/finish', { code: 'c1', state: st2 }); assert.deepEqual([f2.status, f2.json.label], [200, 'rita@example.com']); assert.equal((await ag.post(A + '/finish', { code: 'c1', state: st2 })).status, 429);
  const c = (await connection({ agency, account: a }, 't-own'))!;
  assert.equal(good(await c.call('https://www.googleapis.com/me')).email, 'rita@example.com'); assert.equal(c.secret.access, 'tok-2'); assert.equal(await connection({ agency, account: b }, 't-own'), null);
  const n = await S.tx({ scope: 'account', agency, account: a }, q => notify(q, { agency, account: a }, { kind: 'test.news', title: 'Hello' })); assert.ok(n >= 0); assert.ok(NOTICES['test.news']);
});
