// SCIM 2.0, only for people: the login provider of a company adds them and takes their access away by itself. RFC 7643 and 7644.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sha } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { audit, isId, limit, site } from '../http.ts';
import { alarm, vouched } from '../login/core.ts';
import { makeUser } from '../routes/auth.ts';

const AUTH = { scope: 'auth' } as const, U = 'urn:ietf:params:scim:schemas:core:2.0:User', LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse', yes = (v: unknown) => v === true || /^true$/i.test(String(v));
class Bad extends Error { status: number; type?: string; constructor(status: number, m: string, type?: string) { super(m); this.status = status; this.type = type } }
type X = { id: string; agency_id: string; account_id: string | null; name: string; role: string; only_assigned: boolean; emergency: string | null };
const draw = (u: any) => ({ schemas: [U], id: u.user_id, userName: u.email, ...(u.external ? { externalId: u.external } : {}), displayName: u.name, name: { formatted: u.name }, emails: [{ value: u.email, type: 'work', primary: true }], active: u.active, meta: { resourceType: 'User', created: u.created_at } });
const SQL = 'select s.user_id, s.external, s.active, s.created_at, u.email, u.name from lw_scim s join users u on u.id = s.user_id where s.sso_id = $1';
export default async function scim(app: FastifyInstance) {
  app.addContentTypeParser('application/scim+json', { parseAs: 'string', bodyLimit: 256 * 1024 }, (_r, s, done) => { try { done(null, String(s).trim() ? JSON.parse(String(s)) : {}) } catch { done(Object.assign(new Error('bad'), { statusCode: 400 })) } });
  const run = (work: (q: Q, x: X, r: FastifyRequest) => Promise<[number, any]>) => async (r: FastifyRequest, p: FastifyReply) => {
    p.type('application/scim+json').header('cache-control', 'no-store'); try {
      await limit('scim:' + r.ip, 1200, 10); const s = await site(r), k = /^Bearer (scim_[\w-]{20,200})$/.exec(String(r.headers.authorization || ''))?.[1]; if (s.kind !== 'agency' || !k) { await limit('scim-bad:' + r.ip, 30, 10); throw new Bad(401, 'The key is missing') }
      const [status, body] = await tx(AUTH, async q => { const x = await q.one<X>(`select * from lw_sso where conf->>'scim' = $1 and agency_id = $2`, [sha(k).toString('hex'), s.agency.id]); if (!x) throw new Bad(401, 'The key is not right'); await q.all('select pg_advisory_xact_lock(hashtext($1))', ['scim' + x.id]); return await work(q, x, r) }); return p.status(status).send(body === null ? undefined : JSON.stringify(body));
    } catch (e: any) { const st = e.status || 500; if (st === 500) console.error('scim:', e.message); return p.status(st).send(JSON.stringify({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: String(st), detail: st === 500 ? 'Something went wrong' : e.message, ...(e.type ? { scimType: e.type } : {}) })) }
  };
  const one = async (q: Q, x: X, r: FastifyRequest) => { const i = (r.params as any).id; return isId(i) && await q.one(SQL + ' and s.user_id = $2', [x.id, i]) || (() => { throw new Bad(404, 'Not found') })() };
  const at = (x: X) => ({ agency: x.agency_id, ...(x.account_id ? { account: x.account_id } : {}) });
  /** Gives or takes the access. An owner is never taken away from here: that would lock everybody out. */
  const access = async (q: Q, x: X, r: FastifyRequest, u: any, on: boolean) => {
    if (on) { if (!await q.one('select 1 from memberships where user_id = $1 and agency_id = $2 and account_id is not distinct from $3', [u.user_id, x.agency_id, x.account_id])) await q.all('insert into memberships (user_id, agency_id, account_id, role, only_assigned) values ($1, $2, $3, $4, $5)', [u.user_id, x.agency_id, x.account_id, x.role, !!x.account_id && x.role === 'user' && x.only_assigned]); if (x.role === 'admin') alarm(r, { agency: x.agency_id, account: x.account_id }, 'admin', u.email) }
    else { if (!x.account_id && await q.one(`select 1 from memberships where user_id = $1 and agency_id = $2 and account_id is null and role = 'owner'`, [u.user_id, x.agency_id])) throw new Bad(409, 'An owner can only be removed inside the program', 'mutability'); await q.all('delete from memberships where user_id = $1 and agency_id = $2 and ($3::uuid is null or account_id = $3)', [u.user_id, x.agency_id, x.account_id]); await q.all('delete from sessions where user_id = $1 and sso_id = $2', [u.user_id, x.id]) }
    if (u.active !== on) await audit(q, r, null, on ? 'The login provider gave somebody access' : 'The login provider took the access away', u.email, at(x)); await q.all('update lw_scim set active = $3 where sso_id = $1 and user_id = $2', [x.id, u.user_id, on]);
  };
  app.get('/scim/v2/ServiceProviderConfig', run(async () => [200, { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'], patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: 200 }, changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false }, authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'The key from the settings' }] }]));
  app.get('/scim/v2/ResourceTypes', run(async () => [200, { schemas: [LIST], totalResults: 1, startIndex: 1, itemsPerPage: 1, Resources: [{ schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'User', name: 'User', endpoint: '/Users', schema: U }] }]));
  app.get('/scim/v2/Groups', run(async () => [200, { schemas: [LIST], totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] }]));
  app.get('/scim/v2/Users', run(async (q, x, r) => {
    const z = r.query as any, f = z.filter ? /^(userName|externalId) eq "([^"\\]{1,254})"$/i.exec(String(z.filter).trim()) : null; if (z.filter && !f) throw new Bad(400, 'Only userName eq and externalId eq are known here', 'invalidFilter'); const from = Math.max(1, Math.floor(Number(z.startIndex)) || 1), n = Math.min(200, Math.max(0, Math.floor(Number(z.count ?? 100)) || 0)), w = f ? f[1]!.toLowerCase() === 'username' ? ' and lower(u.email) = lower($2)' : ' and s.external = $2' : '', v = f ? [x.id, f[2]] : [x.id];
    const total = (await q.one(`select count(*)::int as n from (${SQL}${w}) y`, v))!.n, l = await q.all(`${SQL}${w} order by s.created_at, s.user_id limit ${n} offset ${from - 1}`, v); return [200, { schemas: [LIST], totalResults: total, startIndex: from, itemsPerPage: l.length, Resources: l.map(draw) }];
  }));
  app.get('/scim/v2/Users/:id', run(async (q, x, r) => [200, draw(await one(q, x, r))]));
  app.post('/scim/v2/Users', run(async (q, x, r) => {
    const b = (r.body || {}) as any, mail = String(b.userName || b.emails?.[0]?.value || '').toLowerCase().trim(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) || mail.length > 254) throw new Bad(400, 'userName has to be an email address', 'invalidValue'); if (!await q.one('select 1 from lw_domains where agency_id = $1 and account_id is not distinct from $2 and ok_at is not null and domain = $3', [x.agency_id, x.account_id, mail.split('@')[1]])) throw new Bad(400, 'This email address does not belong to a confirmed domain', 'invalidValue');
    const old = await q.one('select id, name from users where email = $1', [mail]);
    // Being in at another sub-account proves nothing: its admin may have accepted an invitation for this address with a password of their own.
    if (old && !await q.one(`select 1 from memberships where user_id = $1 and agency_id = $2 and (account_id is not distinct from $3 or account_id is null and role <> 'staff')`, [old.id, x.agency_id, x.account_id])) await vouched(q, r, old.id);
    const u = old || await makeUser(q, String(b.displayName || b.name?.formatted || [b.name?.givenName, b.name?.familyName].filter(Boolean).join(' ') || mail.split('@')[0]).slice(0, 120), mail, randomBytes(24).toString('base64url')); if (await q.one('select 1 from lw_scim where sso_id = $1 and user_id = $2', [x.id, u.id])) throw new Bad(409, 'This person is here already', 'uniqueness');
    await q.all('insert into lw_scim (sso_id, user_id, external, active) values ($1, $2, $3, false)', [x.id, u.id, b.externalId ? String(b.externalId).slice(0, 200) : null]); const get = () => q.one(SQL + ' and s.user_id = $2', [x.id, u.id]); if (b.active === undefined || yes(b.active)) await access(q, x, r, await get(), true); return [201, draw(await get())];
  }));
  /** Only the state and the number of the other side are taken over. Name and email belong to the person. */
  const change = async (q: Q, x: X, r: FastifyRequest, u: any, v: { active?: unknown; external?: unknown }) => { if (v.external !== undefined) await q.all('update lw_scim set external = $3 where sso_id = $1 and user_id = $2', [x.id, u.user_id, String(v.external || '').slice(0, 200) || null]); if (v.active !== undefined) await access(q, x, r, u, yes(v.active)); return [200, draw(await one(q, x, r))] as [number, any] };
  app.put('/scim/v2/Users/:id', run(async (q, x, r) => { const u = await one(q, x, r), b = (r.body || {}) as any; return await change(q, x, r, u, { active: b.active ?? true, external: b.externalId }) }));
  app.patch('/scim/v2/Users/:id', run(async (q, x, r) => { const u = await one(q, x, r), v: any = {}; for (const o of [(r.body as any)?.Operations || []].flat().slice(0, 50)) { if (!/^(add|replace)$/i.test(o?.op || '')) continue; const w = o.path ? { [o.path]: o.value } : o.value || {}; if ('active' in w) v.active = w.active; if ('externalId' in w) v.external = w.externalId } return await change(q, x, r, u, v) }));
  app.delete('/scim/v2/Users/:id', run(async (q, x, r) => { const u = await one(q, x, r); await access(q, x, r, u, false); await q.all('delete from lw_scim where sso_id = $1 and user_id = $2', [x.id, u.user_id]); return [204, null] }));
}
