// Showing again who you are, news about your login, "that was not me", the rules of the platform, and ending the logins of everybody.
import type { FastifyInstance } from 'fastify';
import { sha } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { agency, audit, fail, hostOf, id, limit, me, platform, setCookie, site } from '../http.ts';
import { canMail } from '../mail.ts';
import { mailReset } from '../routes/auth.ts';
import { browserOf, strip, tellKeys } from './core.ts';
import { isFresh, need, prove, waysOf } from './proof.ts';
import { hostsOf, hoursIn, rulesOf } from './rules.ts';

const AUTH = { scope: 'auth' } as const, EV = 'id, kind, item, host, ip, agent, at, seen_at, done_at';
/** What stands in the program: only what is new since the person looked. */
export const newsOf = async (q: Q, user: string) => (await q.all(`select ${EV} from lg_events where user_id = $1 and seen_at is null and done_at is null and at > now() - interval '30 days' order by at desc limit 5`, [user])).map(x => ({ ...x, agent: browserOf(x.agent) }));
/** Shortens the logins that are there already. No hosts: everywhere. */
export async function shorten(q: Q, hours: number | null, hosts: string[] | null) { if (hours) await q.all(`update sessions set expires_at = least(expires_at, created_at + $1 * interval '1 hour') where $2::text[] is null or host = any($2)`, [hours, hosts]) }

export default async function login(app: FastifyInstance) {
  app.get('/api/me/proof', async r => { const m = await me(r); if ((r.query as any).need) await need(r); return { fresh: await tx(AUTH, q => isFresh(q, m)), ...await waysOf(r, m) } });
  app.post('/api/me/proof', async r => { const m = await me(r); await limit('confirm:' + m.id, 10, 15); await tx(AUTH, q => prove(q, m, r.body)); return {} });

  app.get('/api/me/events', async r => { const m = await me(r); return { rows: (await tx(AUTH, q => q.all(`select ${EV} from lg_events where user_id = $1 order by at desc limit 30`, [m.id]))).map(x => ({ ...x, agent: browserOf(x.agent) })) } });
  app.post('/api/me/events/seen', async r => { const m = await me(r); await tx(AUTH, q => q.all('update lg_events set seen_at = now() where user_id = $1 and seen_at is null', [m.id])); return {} });
  /** From inside the program: everything else is logged out, and passkeys that came with it go. The person stays, to choose a new password. */
  app.post('/api/me/events/:id/notme', async r => {
    const m = await me(r); await limit('notme:' + m.id, 10, 15); return await tx(AUTH, async q => {
      const e = await q.one('select * from lg_events where id = $1 and user_id = $2 for update', [id((r.params as any).id), m.id]); if (!e) return fail(404, 'Not found'); await q.all('delete from sessions where user_id = $1 and id <> $2', [m.id, m.session]);
      await q.all('delete from lw_passkeys where user_id = $1 and (id = $2 or created_at >= $3)', [m.id, e.ref, e.at]); await q.all('delete from lg_seen where user_id = $1', [m.id]); await q.all('update lg_events set done_at = now(), seen_at = now() where user_id = $1 and done_at is null and at >= $2', [m.id, e.at]); await tellKeys(q, m.id, r, e.at); await audit(q, r, m, 'Said that a login was not theirs'); return {};
    });
  });
  /** From the email. Only looking changes nothing, because some mail programs open every link by themselves. */
  app.post('/api/auth/notme', async (r, p) => {
    await limit('notme:' + r.ip, 20, 15); const b = r.body as any, s = await site(r); const x = await tx(AUTH, async q => {
      const e = await q.one(`select e.*, u.email, u.name from lg_events e join users u on u.id = e.user_id where e.link = $1 and e.host = $2 and e.at > now() - interval '7 days' and e.done_at is null for update of e`, [sha('event:' + String(b?.token || '')), hostOf(r)]); if (!e) return fail(404, 'This link has expired or was already used.');
      if (b.end !== true) return { kind: e.kind, item: e.item, ip: e.ip, agent: browserOf(e.agent), at: e.at, email: e.email, mail: canMail() };
      // With an email on its way the password stops working too. Without one, that would lock the person out.
      if (canMail()) await strip(q, e.user_id, r, e.at); else { await tellKeys(q, e.user_id, r, e.at); await q.all('delete from sessions where user_id = $1', [e.user_id]); await q.all('delete from lw_passkeys where user_id = $1 and (id = $2 or created_at >= $3)', [e.user_id, e.ref, e.at]); await q.all('delete from lg_seen where user_id = $1', [e.user_id]) }
      await q.all('update lg_events set done_at = now(), seen_at = now() where user_id = $1 and done_at is null', [e.user_id]); await audit(q, r, { id: e.user_id, name: e.name }, 'Said that a login was not theirs', '', { agency: s.kind === 'agency' ? s.agency.id : undefined }); return { ended: true, to: e.email as string };
    });
    if ('to' in x) { setCookie(p, ''); const to = x.to as string; await mailReset(r, to); return { ended: true, mail: canMail() } } return x;
  });

  /* The rules of the platform */
  const P = '/api/platform/security';
  app.get(P, async r => { const c = await platform(r); return await tx(AUTH, async q => ({ ...await rulesOf(q), mine: !!(await q.one('select totp_on from user_secrets where user_id = $1', [c.me.id]))?.totp_on })) });
  app.put(P, async r => {
    const c = await platform(r), b = r.body as any, v = { two: b?.two === true, two_all: b?.two_all === true, leaks: b?.leaks !== false, hours: hoursIn(b?.hours) }; return await tx(AUTH, async q => {
      if ((v.two || v.two_all) && !(await q.one('select totp_on from user_secrets where user_id = $1', [c.me.id]))?.totp_on) fail(409, 'Turn on two-step login for yourself first, under My profile', v.two ? 'two' : 'two_all');
      await q.all(`insert into settings (key, value) values ('security', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(v)]); await shorten(q, v.hours, null); await audit(q, r, c.me, 'Changed the login rules', [v.two && 'Two-step login here', v.two_all && 'Two-step login at every agency', v.hours && `Logins last ${v.hours} hours`].filter(Boolean).join(', ') || 'No extra rules'); return {};
    });
  });
  app.post(P + '/end', async r => { const c = await platform(r), n = await tx(AUTH, async q => { const l = await q.all('delete from sessions where id <> $1 returning 1', [c.me.session]); await audit(q, r, c.me, 'Ended the logins of everybody', `${l.length}`); return l.length }), k = (r.body as any)?.clients === true ? (await tx(c.scope, q => q.one('select lg_out(null) as n')))!.n as number : 0; return { n, clients: k } });
  app.post('/api/agency/security/end', async r => {
    const c = await agency(r); if (c.role !== 'owner') fail(403, 'Only an owner can do this'); const n = await tx(AUTH, async q => { const l = await q.all('delete from sessions where host = any($1) and id <> $2 returning 1', [await hostsOf(q, c.agency), c.me.session]); await audit(q, r, c.me, 'Ended the logins of everybody', `${l.length}`, { agency: c.agency.id }); return l.length });
    const k = (r.body as any)?.clients === true ? (await tx(c.scope, q => q.one('select lg_out($1) as n', [c.agency.id])))!.n as number : 0; return { n, clients: k };
  });
}
