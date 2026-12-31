// @ts-nocheck
// A server that cannot send mail: signing up still looks at the password of a known person, with the same limit as the login.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
delete process.env.SMTP_URL;
const { done, newAgency, owner, PW, server, tx } = await import('./setup.ts');
before(async () => { await newAgency(await owner(), 'Alpha', 'alpha') }); after(done);
const send = (host, url, payload, remoteAddress) => server.inject({ method: 'POST', url, remoteAddress, headers: { host, origin: 'https://' + host, 'x-nexus': '1' }, payload });
test('without mail, a password cannot be guessed through the sign-up past the limit of the login', async () => {
  await tx({ scope: 'auth' }, q => q.all(`insert into settings (key, value) values ('signup', 'true') on conflict (key) do update set value = excluded.value`)); const codes = [];
  for (let i = 0; i < 70; i++) codes.push((await send('crm.test', '/api/auth/signup', { email: 'boss@alpha.example', name: 'x', agency: 'x' + i, slug: 'guess-' + i, password: 'wrong guess ' + i }, `10.7.${i}.1`)).statusCode);
  assert.ok(codes.includes(429) && !codes.includes(200), 'signup: ' + codes); assert.equal((await send('alpha.crm.test', '/api/auth/login', { email: 'boss@alpha.example', password: PW }, '10.8.0.1')).statusCode, 429, 'the same count as the login');
});
