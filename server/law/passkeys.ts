// Passkeys (WebAuthn) for the login of the team. The checks of the answers are done by @simplewebauthn/server.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { urlFor } from '../config.ts';
import { checkPassword, dummyHash, sha, token } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { audit, fail, hostOf, id, limit, me, site, text } from '../http.ts';
import { alarm } from '../login/core.ts';
import { startSession, sure } from '../routes/auth.ts';

const AUTH = { scope: 'auth' } as const, M = '/api/me/passkeys';
export default async function passkeys(app: FastifyInstance) {
  const where = async (r: FastifyRequest) => { const s = await site(r), host = hostOf(r); return { s, host, origin: new URL(urlFor(host)).origin, name: s.kind === 'agency' ? s.agency.name : 'Nexus CRM' } };
  const ask = async (q: Q, host: string, challenge: string, user: string | null) => { const t = token(); await q.all('delete from lw_asks where expires_at < now()'); await q.all(`insert into lw_asks (hash, user_id, host, challenge, expires_at) values ($1, $2, $3, $4, now() + interval '5 minutes')`, [sha(t), user, host, challenge]); return t };
  /** A question is used up by the first answer, right or wrong. */
  const used = async (t: unknown, host: string, user: string | null) => (await tx(AUTH, q => q.one('delete from lw_asks where hash = $1 and host = $2 and user_id is not distinct from $3 and expires_at > now() returning challenge', [sha(String(t || '')), host, user])))?.challenge as string | undefined || fail(400, 'This took too long. Please start again.');
  const confirm = async (q: Q, m: { id: string }, pw: unknown) => { const h = (await q.one('select password_hash from user_secrets where user_id = $1', [m.id]))?.password_hash; if (!await checkPassword(String(pw || '').slice(0, 200), h || dummyHash)) fail(401, 'Your current password is not right', 'current') };
  app.get(M, async r => { const m = await me(r), w = await where(r); return { host: w.host, rows: await tx(AUTH, q => q.all('select id, name, host, synced, created_at, used_at from lw_passkeys where user_id = $1 order by created_at', [m.id])) } });
  /** Company logins that count for this person, and whether they used them. */
  app.get('/api/me/sso', async r => { const m = await me(r), w = await where(r); const s = w.s; return s.kind !== 'agency' ? [] : await tx(AUTH, q => q.all(`select distinct s.id, s.name, a.name as account, s.enforce and s.emergency is distinct from $1 as enforce, i.user_id is not null as mine from lw_sso s join memberships m on m.user_id = $1 and m.agency_id = s.agency_id and (m.account_id is not distinct from s.account_id or (s.account_id is null and s.covers = 'Everyone')) left join accounts a on a.id = s.account_id left join lw_idents i on i.sso_id = s.id and i.user_id = $1 where s.agency_id = $2 and s.is_on`, [m.id, s.agency.id])) });
  app.post(M + '/start', async r => { const m = await me(r), w = await where(r); await limit('confirm:' + m.id, 10, 15); return await tx(AUTH, async q => { await sure(q, r, m, (r.body as any)?.current); const l = await q.all('select cred, transports from lw_passkeys where user_id = $1 and host = $2', [m.id, w.host]); if (l.length >= 20) fail(409, 'There is no room for more of these'); const o = await generateRegistrationOptions({ rpName: w.name, rpID: w.host, userName: m.email, userDisplayName: m.name, userID: new Uint8Array(sha('passkey:' + m.id)), attestationType: 'none', excludeCredentials: l.map(x => ({ id: x.cred, transports: x.transports })), authenticatorSelection: { residentKey: 'required', userVerification: 'required' } }); return { options: o, ask: await ask(q, w.host, o.challenge, m.id) } }) });
  app.post(M, async r => {
    const m = await me(r), w = await where(r), b = r.body as any; await limit('passkey:' + m.id, 20, 15); const challenge = await used(b?.ask, w.host, m.id), v = await verifyRegistrationResponse({ response: b.answer, expectedChallenge: challenge, expectedOrigin: w.origin, expectedRPID: w.host, requireUserVerification: true }).catch(() => null); if (!v?.verified) return fail(400, 'This passkey could not be checked'); const c = v.registrationInfo.credential;
    return await tx(AUTH, async q => { const x = await q.one('insert into lw_passkeys (user_id, host, cred, key, counter, transports, name, synced) values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict do nothing returning id', [m.id, w.host, c.id, Buffer.from(c.publicKey), c.counter, (c.transports || []).map(String).slice(0, 10), text(b.name || 'Passkey', 'a name', 60, 1, 'name'), v.registrationInfo.credentialBackedUp]); if (!x) return fail(409, 'This passkey is here already'); await q.all('update sessions set strong = true where id = $1', [m.session]); await audit(q, r, m, 'Added a passkey', b.name || '', w.s.kind === 'agency' ? { agency: w.s.agency.id } : {}); alarm(r, [m.id], 'passkey', b.name || '', x.id); return { id: x.id } });
  });
  app.put(M + '/:id', async r => { const m = await me(r), x = await tx(AUTH, q => q.one('update lw_passkeys set name = $3 where id = $1 and user_id = $2 returning id', [id((r.params as any).id), m.id, text((r.body as any)?.name, 'a name', 60, 1, 'name')])); return x || fail(404, 'Not found') });
  /** With the password, because somebody at an open screen must not lock the owner out. */
  app.post(M + '/:id/delete', async r => { const m = await me(r); await limit('confirm:' + m.id, 10, 15); return await tx(AUTH, async q => { await confirm(q, m, (r.body as any)?.current); const x = await q.one('delete from lw_passkeys where id = $1 and user_id = $2 returning name', [id((r.params as any).id), m.id]); if (!x) return fail(404, 'Not found'); await q.all(`delete from sessions where user_id = $1 and how = 'passkey' and id <> $2`, [m.id, m.session]); await audit(q, r, m, 'Deleted a passkey', x.name); return {} }) });

  app.post('/api/auth/passkey/start', async r => { await limit('passkey-ip:' + r.ip, 60, 15); const w = await where(r), o = await generateAuthenticationOptions({ rpID: w.host, userVerification: 'required' }); return { options: o, ask: await tx(AUTH, q => ask(q, w.host, o.challenge, null)) } });
  app.post('/api/auth/passkey', async (r, p) => {
    await limit('passkey-ip:' + r.ip, 60, 15); const w = await asked(r); return await tx(AUTH, async q => {
      const k = await answered(q, r, w);
      await audit(q, r, { id: k.user_id, name: k.who }, 'Logged in with a passkey', k.name, { agency: w.s.kind === 'agency' ? w.s.agency.id : undefined }); return await startSession(q, r, p, k.user_id, { how: 'passkey', strong: true });
    });
  });
  /** Shows again who somebody is, before something dangerous. Only a passkey of the same person counts. */
  app.post('/api/me/proof/passkey', async r => { const m = await me(r); await limit('confirm:' + m.id, 10, 15); const w = await asked(r); await tx(AUTH, async q => { await answered(q, r, w, m.id); await q.all('update sessions set proved_at = now() where id = $1', [m.session]) }); return {} });
  /** The question is used up first, in a transaction of its own, so that a wrong answer uses it up too. */
  async function asked(r: FastifyRequest) { const w = await where(r); return { ...w, challenge: await used((r.body as any)?.ask, w.host, null) } }
  /** Checks the answer of a device. */
  async function answered(q: Q, r: FastifyRequest, w: Awaited<ReturnType<typeof asked>>, only?: string) {
      const b = r.body as any, challenge = w.challenge, no = () => fail(401, 'This passkey is not known here'), cred = String(b?.answer?.id || '').slice(0, 2000);
      const k = await q.one('select k.*, u.name as who, u.is_platform from lw_passkeys k join users u on u.id = k.user_id where k.cred = $1 and k.host = $2 for update of k', [cred, w.host]); if (!k || only && k.user_id !== only) return no(); const v = await verifyAuthenticationResponse({ response: b.answer, expectedChallenge: challenge, expectedOrigin: w.origin, expectedRPID: w.host, requireUserVerification: true, credential: { id: k.cred, publicKey: new Uint8Array(k.key), counter: Number(k.counter), transports: k.transports } }).catch(() => null); if (!v?.verified) return no();
      if (w.s.kind === 'agency' ? !await q.one('select 1 from memberships where user_id = $1 and agency_id = $2', [k.user_id, w.s.agency.id]) : w.s.kind !== 'platform' || !k.is_platform) return no(); await q.all('update lw_passkeys set counter = $2, used_at = now(), synced = $3 where id = $1', [k.id, v.authenticationInfo.newCounter, v.authenticationInfo.credentialBackedUp]); return k;
  }
}
