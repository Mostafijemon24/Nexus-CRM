// Team screens. The same code serves an agency's own team and the team of one sub-account.
import { agencySkin } from '../gaps/look.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { tx } from '../db.ts';
import { account, agency, audit, email, fail, hostOf, id, limit, oneOf } from '../http.ts';
import { canMail, mail } from '../mail.ts';
import { room } from '../pay/plans.ts';
import { alarm } from '../login/core.ts';
import { sendLink } from './auth.ts';

export default async function (app: FastifyInstance) {
  for (const level of ['agency', 'account'] as const) {
    const base = level === 'agency' ? '/api/agency/team' : '/api/accounts/:acc/team', roles = level === 'agency' ? ['admin', 'staff'] as const : ['admin', 'user'] as const;
    const ctx = async (r: FastifyRequest) => { if (level === 'agency') { const c = await agency(r); return { ...c, acc: undefined as string | undefined, owner: c.role === 'owner' } } const c = await account(r, 'admin'); return { ...c, acc: c.account.id as string | undefined, owner: false } };
    const where = level === 'agency' ? 'm.account_id is null' : 'm.account_id = app_account()';

    app.get(base, async r => {
      const c = await ctx(r);
      return await tx(c.scope, async q => ({
        people: await q.all(`select m.id, u.id as user_id, u.name, u.email, m.role, m.only_assigned, u.last_login, u.id = $1 as me from memberships m join users u on u.id = m.user_id where ${where} order by m.created_at`, [c.me.id]),
        invites: await q.all(`select id, email, role, only_assigned, expires_at from links m where kind = 'invite' and ${where} and expires_at > now() order by created_at desc`),
      }));
    });
    app.post(base, async r => {
      const c = await ctx(r), b = r.body as any, to = email(b?.email), role = oneOf(b?.role, c.owner ? ['owner', ...roles] : roles, 'a role'), where_ = c.acc ? (c as any).account.name : c.agency.name;
      await limit('invite:' + c.agency.id, 100, 60);
      const link = await tx(c.scope, async q => {
        if (await q.one(`select 1 from memberships m join users u on u.id = m.user_id where ${where} and u.email = $1`, [to])) fail(409, 'This person is already on the team', 'email');
        if (c.acc && !await q.one(`select 1 from links where kind = 'invite' and account_id = $1 and email = $2 and expires_at > now()`, [c.acc, to])) await room(q, c.agency.id, c.acc, 'people');
        const l = await sendLink(q, { kind: 'invite', email: to, host: hostOf(r), hours: 168, by: c.me.id, agency: c.agency.id, account: c.acc, role, onlyAssigned: role === 'user' && !!b.only_assigned });
        await audit(q, r, c.me, 'Invited a person', to, { agency: c.agency.id, account: c.acc }); return l;
      });
      const sent = canMail() && await mail(to, `${c.me.name} invited you to ${where_}`, `${c.me.name} invited you to work in ${where_}.\n\nOpen this link to join. It works for 7 days.\n\n${link}`, { from: c.agency.name, skin: agencySkin(c.agency) });
      return { link, sent };
    });
    app.delete(base + '/invites/:id', async r => { const c = await ctx(r); await tx(c.scope, async q => { const l = await q.one(`delete from links m where id = $1 and kind = 'invite' and ${where} returning email`, [id((r.params as any).id)]); if (l) await audit(q, r, c.me, 'Cancelled an invitation', l.email, { agency: c.agency.id, account: c.acc }) }); return {} });

    // Nobody can change or remove an owner except another owner, and the last owner always stays.
    const target = async (q: any, c: any, r: FastifyRequest) => {
      if (level === 'agency') await q.all('select 1 from agencies where id = $1 for update', [c.agency.id]);
      const m = await q.one(`select m.id, m.role, m.user_id, u.name, u.email from memberships m join users u on u.id = m.user_id where m.id = $1 and ${where}`, [id((r.params as any).id)]); if (!m) return fail(404, 'Not found');
      if (m.role === 'owner') { if (!c.owner) fail(403, 'Only an owner can change an owner'); if ((await q.one(`select count(*)::int n from memberships m where ${where} and role = 'owner'`)).n < 2) fail(409, 'The agency needs at least one owner') }
      return m;
    };
    app.put(base + '/:id', async r => {
      const c = await ctx(r), b = r.body as any, role = oneOf(b?.role, c.owner ? ['owner', ...roles] : roles, 'a role');
      await tx(c.scope, async q => { const m = await target(q, c, r); await q.all('update memberships set by_agency = case when role = $2 then by_agency else m2_from_agency(agency_id, account_id, $4) end, role = $2, only_assigned = $3 where id = $1', [m.id, role, role === 'user' && !!b.only_assigned, c.me.id]); if (role !== m.role && ['owner', 'admin'].includes(role)) alarm(r, { agency: c.agency.id, account: c.acc, and: c.me.id }, 'admin', m.email); await audit(q, r, c.me, 'Changed a role', `${m.email}: ${role}`, { agency: c.agency.id, account: c.acc }) }); return {};
    });
    app.delete(base + '/:id', async r => {
      const c = await ctx(r); await tx(c.scope, async q => { const m = await target(q, c, r); await q.all('delete from memberships where id = $1', [m.id]); await audit(q, r, c.me, 'Removed a person', m.email, { agency: c.agency.id, account: c.acc }) }); return {};
    });
  }

  // Without an email service an owner can hand over a reset link. Only for people who belong to this agency alone,
  // so that no agency can ever take over a login that also opens somebody else's data.
  app.post('/api/agency/team/:id/reset', async r => {
    const c = await agency(r), m = await tx(c.scope, q => q.one('select user_id, role from memberships where id = $1', [id((r.params as any).id)])); if (!m) return fail(404, 'Not found');
    if (c.role !== 'owner') fail(403, 'Only an owner can do this');
    return await tx({ scope: 'auth' }, async q => {
      const u = await q.one('select email, is_platform from users where id = $1', [m.user_id]), other = await q.one('select 1 from memberships where user_id = $1 and agency_id <> $2', [m.user_id, c.agency.id]);
      if (u.is_platform || other) fail(403, 'This person also works elsewhere. They must reset their own password by email.');
      const link = await sendLink(q, { kind: 'reset', email: u.email, host: hostOf(r), hours: 24, by: c.me.id, agency: c.agency.id }); /* whoever holds this link holds the login: see server/more2/support.ts */ await q.all('update memberships set given_at = now(), by_agency = true where user_id = $1 and account_id is not null', [m.user_id]); await audit(q, r, c.me, 'Made a password reset link', u.email, { agency: c.agency.id }); return { link };
    });
  });
}
