// Asking again who somebody is, right before something that cannot be taken back or that opens doors. One list, checked at one place in server/app.ts.
import type { FastifyRequest } from 'fastify';
import { checkPassword, checkTotp, dummyHash, open, sha } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { Fail, fail, session, type Me } from '../http.ts';

export const FRESH = 15; // minutes
const ALL = ['POST', 'PUT', 'DELETE'], IN = '/api/accounts/:acc';
type Row = [string[], string, ((b: any) => boolean)?];
/** Methods, address, and sometimes only for certain contents. */
export const DANGER: Row[] = [
  [['DELETE'], '/api/platform/agencies/:id'], [['DELETE'], '/api/agency/accounts/:id'],
  // Everything of a client, or every person, in one file
  [['GET'], '/api/agency/compliance/export/:id'], [['GET'], '/api/agency/compliance/person/:acc/:id'], [['GET'], '/api/agency/law/gone/:id'], [['GET'], '/api/agency/audit.csv'],
  // Whatever a new list with people can be downloaded from belongs here too. test/att1.test.ts looks for forgotten ones.
  ...['contacts/export', 'companies/export', 'deals/export', 'objects/:id/export', 'bulk/:id/file', 'bulk/:id/errors', 'members.csv', 'webinars/:id/people.csv', 'events/:id/attendees.csv', 'prospects.csv', 'forms/:id/entries.csv', 'wa-forms/:id/answers.csv', 'report/consents/export', 'report/person/:id/copy', 'law/kept', 'law/views/export', 'audit.csv', 'money/transactions.csv', 'commissions.csv', 'expenses.csv', 'care/time/export', 'wphost/:id/backups/:b/file'].map((u): Row => [['GET'], IN + '/' + u]),
  ...['/api/platform', '/api/agency', IN].flatMap((b): Row[] => [[['GET'], b + '/backup/:id/file'], [['POST'], b + '/backup/key'], [['POST'], b + '/backup/:id/restore']]),
  // Keys for other programs
  [['POST'], '/api/me/extension/code'], [['POST'], '/api/accounts/:acc/buy-domain'], [['POST'], '/api/agency/keys'], ...[IN, '/api/agency'].map((b): Row => [['PUT'], b + '/phone-wallet/apple']), ...[IN, '/api/agency'].map((b): Row => [['PUT'], b + '/phone-wallet/google']), [['POST'], IN + '/report/keys'], [['PUT'], IN + '/report/keys/:id'], [['POST'], IN + '/report/keys/:id/rotate'], [['POST'], IN + '/mcp/keys'], [['PUT'], IN + '/mcp/keys/:id'],
  // Where the money goes
  [['POST', 'DELETE'], '/api/platform/pay'], [['POST', 'DELETE'], '/api/agency/pay'], [['POST', 'DELETE'], IN + '/money/providers/:kind'],
  // Who owns it, and how people get in
  [['POST'], '/api/agency/team', b => b?.role === 'owner'], [['PUT'], '/api/agency/team/:id', b => b?.role === 'owner'], [['POST'], '/api/agency/team/:id/reset'],
  [['PUT'], '/api/agency/security'], [['PUT'], '/api/platform/security'], [['POST'], '/api/agency/security/end'], [['POST'], '/api/platform/security/end'], [['PUT', 'DELETE'], '/api/agency/sso'], [['PUT', 'DELETE'], IN + '/law/sso'], [['PUT'], '/api/agency/sso/rules'], [['PUT'], IN + '/law/sso/rules'], [['POST', 'DELETE'], IN + '/money/terminal/square'], [['POST'], '/api/agency/sso/scim'], [['POST'], IN + '/law/sso/scim'], [['POST'], '/api/me/totp/off'],
  // Working in the login of somebody else, and who may do it
  [['POST'], '/api/agency/visits'], [['PUT'], '/api/agency/visits/rights/:id'], [['PUT'], '/api/agency/visits/settings'],
];
const LIST = new Map<string, Row[2] | true>(); for (const [m, u, when] of DANGER) for (const x of m) LIST.set(x + ' ' + u, when || true);

class Again extends Fail { code = 'proof'; ways: unknown; constructor(ways: unknown) { super(403, 'Please show again that it is you'); this.ways = ways } }
/** What somebody can show here: a code when two-step login is on, else the password. A passkey always counts. */
export async function waysOf(r: FastifyRequest, m: Me) { return await tx({ scope: 'auth' }, async q => { const s = (await q.one(`select coalesce(k.totp_on, false) as two, s.how, s.sso_id, exists (select 1 from lw_passkeys p where p.user_id = s.user_id and p.host = s.host) as key from sessions s left join user_secrets k on k.user_id = s.user_id where s.id = $1`, [m.session]))!; return { first: s.two ? 'code' : 'password', passkey: s.key as boolean, sso: s.how === 'sso' && s.sso_id ? '/sso/start/' + s.sso_id : null } }) }
export const isFresh = async (q: Q, m: { session: string }) => !!await q.one(`select 1 from sessions where id = $1 and proved_at > now() - $2 * interval '1 minute'`, [m.session, FRESH]);
export async function need(r: FastifyRequest) { const m = await session(r); if (!m || m.step !== 'ok') return; if (!await tx({ scope: 'auth' }, q => isFresh(q, m))) throw new Again(await waysOf(r, m)) }
/** Runs before every address. Whoever is not logged in gets the usual answer of the address itself. */
export async function danger(r: FastifyRequest) { const x = LIST.get(`${r.method} ${r.routeOptions.url}`); if (!x || (x !== true && !x(r.body))) return; await need(r) }

/** The code of the app, or one of the codes for emergencies. Each works once. */
export async function useCode(q: Q, user: string, v: unknown) {
  const s = await q.one('select totp_enc, totp_last, recovery_hashes from user_secrets where user_id = $1 for update', [user]), code = String(v || '').trim(), step = s?.totp_enc ? checkTotp(open(s.totp_enc, user), code, s.totp_last) : 0, h = sha(code.toUpperCase().replace(/[^A-Z2-7]/g, '')).toString('hex');
  if (step) await q.all('update user_secrets set totp_last = $2 where user_id = $1', [user, step]); else if (s?.recovery_hashes.includes(h)) await q.all('update user_secrets set recovery_hashes = array_remove(recovery_hashes, $2) where user_id = $1', [user, h]); else fail(401, 'This code is not right. Try the newest one.', 'code');
}
export async function prove(q: Q, m: Me, b: any) {
  const s = await q.one('select password_hash, totp_on from user_secrets where user_id = $1', [m.id]);
  if (s?.totp_on) await useCode(q, m.id, b?.code); else if (!await checkPassword(String(b?.password || '').slice(0, 200), s?.password_hash || dummyHash)) fail(401, 'This password is not right', 'password');
  await q.all('update sessions set proved_at = now() where id = $1', [m.session]);
}
