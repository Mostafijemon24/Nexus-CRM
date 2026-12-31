import { agencySkin } from '../gaps/look.ts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { gate } from '../agencies/guard.ts';
import { attempt, bad, good } from '../shield/login.ts';
import QR from 'qrcode';
import { bootMore } from '../profile/agency.ts';
import { config, urlFor } from '../config.ts';
import { tx, type Q } from '../db.ts';
import { b32, checkPassword, checkTotp, dummyHash, hashPassword, open, seal, sha, token, same } from '../crypto.ts';
import { alarm, arrived, askTries, codeTries, strip, tries } from '../login/core.ts';
import { isFresh, useCode } from '../login/proof.ts';
import { newsOf } from '../login/routes.ts';
import { endVisit } from '../more2/closed.ts';
import { visitBoot } from '../more2/support.ts';
import { hoursFor } from '../login/rules.ts';
import { keepOld, newPassword } from '../login/words.ts';
import { canMail, mail } from '../mail.ts';
import { byMail, evenly, later } from '../pay/mailed.ts';
import { langIn } from './pay.ts';
import { audit, email, fail, real, hostOf, id, limit, me, RESERVED, session, setCookie, site, text, type Agency, agencyHost } from '../http.ts';
import { missing, standing } from '../pay/access.ts';
import { planOf } from '../pay/plans.ts';
import { randomBytes } from 'node:crypto';

export const slug = (v: unknown) => { const s = String(v || '').toLowerCase().trim(); if (!/^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])$/.test(s) || s.startsWith('xn--')) fail(400, 'Use 3 to 40 letters, numbers or hyphens for the address', 'slug'); if (RESERVED.has(s)) fail(400, 'This address is reserved. Try another.', 'slug'); return s };
const setting = async (q: Q, k: string, d: any) => (await q.one('select value from settings where key = $1', [k]))?.value ?? d;

/** how: a passkey or the login of the company does the second step itself. */
export async function startSession(q: Q, r: FastifyRequest, p: FastifyReply, user: string, o: { how?: 'password' | 'passkey' | 'sso'; strong?: boolean; sso?: string } = {}) {
  const at = await site(r); if (o.how !== 'sso' && at.kind === 'agency') { const m = (await q.one('select lw_must_all($1, $2) as x', [at.agency.id, user]))!.x; if (m) return { step: 'sso', url: '/sso/start/' + m } }
  const s = await q.one('select totp_on from user_secrets where user_id = $1', [user]), t = token(), wait = !!s?.totp_on && (o.how || 'password') === 'password', most = await hoursFor(q, at.kind === 'agency' ? at.agency.id : null);
  await q.all(`insert into sessions (token_hash, user_id, host, step, ip, agent, expires_at, how, strong, sso_id) values ($1, $2, $3, $4, $5, $6, now() + least($7::interval, $11 * interval '1 hour'), $8, $9, $10)`, [sha(t), user, hostOf(r), wait ? 'totp' : 'ok', r.ip, String(r.headers['user-agent'] || '').slice(0, 300), wait ? '10 minutes' : o.how === 'sso' ? '12 hours' : '30 days', o.how || 'password', !!o.strong, o.sso || null, most || 24 * 365]);
  setCookie(p, t); if (!wait) { await q.all('update users set last_login = now() where id = $1', [user]); await arrived(q, r, p, user) }
  return wait ? { step: 'totp' } : { step: 'ok' };
}
export async function check(q: Q, mail: string, password: string) {
  const u = await q.one('select u.id, u.name, u.is_platform, s.password_hash from users u join user_secrets s on s.user_id = u.id where u.email = $1', [mail]);
  const ok = await checkPassword(password, u?.password_hash || dummyHash);
  return ok && u ? u as { id: string; name: string; is_platform: boolean } : null;
}
export async function makeUser(q: Q, name: string, mail: string, password: string, isPlatform = false) {
  const u = await q.one('insert into users (email, name, is_platform, proven_at) values ($1, $2, $3, case when $3 then now() end) returning id, name', [mail, name, isPlatform]);
  await q.all('insert into user_secrets (user_id, password_hash) values ($1, $2)', [u.id, await hashPassword(password)]);
  return u as { id: string; name: string };
}
/** Creates a one-time link, emails it when possible, and returns it so the sender can pass it on by hand. */
export async function sendLink(q: Q, o: { kind: 'invite' | 'reset'; email: string; host: string; hours: number; by?: string; agency?: string; account?: string; role?: string; onlyAssigned?: boolean; mailed?: boolean }) {
  const t = token();
  // Asking again for a new password leaves the earlier mail as it is: otherwise anybody could spoil the link that somebody just got.
  if (!o.mailed) await q.all(`delete from links where kind = $1 and email = $2 and agency_id is not distinct from $3 and account_id is not distinct from $4`, [o.kind, o.email, o.agency || null, o.account || null]);
  await q.all(`insert into links (token_hash, kind, email, agency_id, account_id, role, only_assigned, created_by, expires_at, mailed, by_agency) values ($1, $2, $3, $4, $5, $6, $7, $8, now() + $9 * interval '1 hour', $10, m2_from_agency($4, $5, $8))`, [sha(t), o.kind, o.email, o.agency || null, o.account || null, o.role || null, !!o.onlyAssigned, o.by || null, o.hours, !!o.mailed]);
  return `${urlFor(o.host)}/#${o.kind}/${t}`;
}
/** Mails a link for a new password to somebody who can log in here, or who has an open invitation here. Does the same work for an address that nobody knows. */
export async function mailReset(r: FastifyRequest, to: string) {
  const s = await site(r), link = canMail() ? await tx({ scope: 'auth' }, async q => {
    const u = await q.one(`select id from users u where email = $1 and ($2::uuid is null or exists (select 1 from memberships where user_id = u.id and agency_id = $2) or exists (select 1 from links where kind = 'invite' and email = $1 and agency_id = $2 and expires_at > now()))`, [to, s.kind === 'agency' ? s.agency.id : null]);
    const l = await sendLink(q, { kind: 'reset', email: to, host: hostOf(r), hours: 1, mailed: true }); if (u) return l; await q.all('delete from links where token_hash = $1', [sha(l.split('/').pop()!)]); return null;
  }) : null;
  const brand = s.kind === 'agency' ? s.agency.brand : {};
  if (link) void mail(to, 'Choose a new password', `Open this link to choose a new password. It works once and for one hour.\n\n${link}\n\nIf you did not ask for this, you can ignore this email.`, s.kind === 'agency' ? { from: brand.sender || s.agency.name, replyTo: brand.support || undefined, skin: agencySkin({ name: s.agency.name, brand }) } : undefined);
}

export default async function (app: FastifyInstance) {
  app.get('/api/boot', async r => {
    const s = await site(r), m = await session(r);
    return await tx({ scope: 'auth' }, async q => {
      const pf = await bootMore(q, s, m?.step === 'ok' ? m : null), base = { site: s.kind, baseDomain: config.baseDomain, mail: canMail(), google: !!config.google.id, pdf: !!config.pdf, brand: s.kind === 'agency' ? { name: s.agency.name, ...s.agency.brand, ...pf.brand } : { name: await setting(q, 'name', 'Nexus CRM'), ...pf.brand }, suspended: s.kind === 'agency' && s.agency.status !== 'Active', sso: s.kind === 'agency' && !m ? { names: await q.all('select id, name from lw_sso where agency_id = $1 and account_id is null and is_on', [s.agency.id]), more: !!await q.one('select 1 from lw_sso where agency_id = $1 and account_id is not null and is_on limit 1', [s.agency.id]) } : undefined, join: s.kind !== 'pages' && (s.kind === 'agency' || await setting(q, 'signup', false)) && !!await q.one('select 1 from plans where agency_id is not distinct from $1 and is_public and deleted_at is null limit 1', [s.kind === 'agency' ? s.agency.id : null]), look: pf.look };
      if (s.kind === 'platform') Object.assign(base, { setup: !(await q.one('select 1 from users where is_platform')), signup: await setting(q, 'signup', false) });
      if (!m) return base; if (m.step === 'totp') return { ...base, step: 'totp' };
      const mine = s.kind === 'agency' ? await q.all('select account_id, role from memberships where user_id = $1 and agency_id = $2', [m.id, s.agency.id]) : [], only = s.kind === 'agency' ? (await q.one('select x.account_id from sessions z join lw_sso x on x.id = z.sso_id where z.id = $1', [m.session]))?.account_id || null : null, top = only ? undefined : mine.find(x => !x.account_id)?.role; // a login of one sub-account opens only that one
      const accounts = s.kind !== 'agency' ? [] : await q.all(`select a.id, a.name, a.timezone, a.status, coalesce(a.profile->>'currency', 'USD') as currency, coalesce(m.role, 'admin') as role, coalesce(m.only_assigned and m.role = 'user' and $3 is not true, false) as only, plan_of(a.agency_id, a.id) as plan, (select is_on from resell where agency_id = a.agency_id) as wallet, (select objects_off from people_settings p where p.account_id = a.id) as hide, a.profile->'inside' as inside, (select jsonb_build_object('logo', b.data->>'logo', 'dark', b.data->>'dark') from brands b where b.account_id = a.id and b.is_default limit 1) as board from accounts a left join memberships m on m.account_id = a.id and m.user_id = $1 where a.agency_id = $2 and ($3 or m.id is not null) and ($4::uuid is null or a.id = $4) order by lower(a.name)`, [m.id, s.agency.id, top === 'owner' || top === 'admin', only]);
      const wait = s.kind === 'agency' ? (await q.one('select lg_wait($1, $2, $3, $4) as x', [s.agency.id, real(m), r.ip, m.session]))!.x : s.kind === 'platform' && m.is_platform && (await q.one('select lg_two($1, $2) as x', [m.id, m.session]))!.x;
      return { ...base, must: wait ? 'two' : undefined, news: m.by ? [] : await newsOf(q, m.id), ...await visitBoot(q, s, m), me: { id: m.id, name: m.name, email: m.email, lang: m.lang, ...pf.me }, help: pf.help, welcome: pf.welcome, about: pf.about, platform: s.kind === 'platform' && m.is_platform, agencyRole: top || null, agency: s.kind === 'agency' ? { id: s.agency.id, name: s.agency.name } : null, pay: s.kind === 'agency' ? standing(await planOf(q, s.agency.id, null)) : 'ok', accounts: accounts.map(({ plan, hide, ...a }) => ({ ...a, off: [...missing(plan), ...(hide || [])], pay: standing(plan) })) };
    });
  });

  app.post('/api/auth/setup', async (r, p) => {
    const s = await site(r), b = r.body as any; if (s.kind !== 'platform') fail(404, 'Not found');
    await limit('setup:' + r.ip, 10, 15);
    const code = process.env.SETUP_CODE || ''; if (code.length < 8 || !same(sha(String(b?.code || '')), sha(code))) fail(400, 'This setup code is not right. It is in the .env file on your server.', 'code');
    return await tx({ scope: 'auth' }, async q => {
      await q.all('select pg_advisory_xact_lock(7422)'); if (await q.one('select 1 from users where is_platform')) fail(409, 'Setup is already done. Log in instead.');
      const u = await makeUser(q, text(b.name, 'name'), email(b.email), await newPassword(q, b.password, b), true);
      await q.all(`insert into settings (key, value) values ('name', to_jsonb($1::text)), ('signup', 'false') on conflict (key) do update set value = excluded.value`, [text(b.product || 'Nexus CRM', 'product', 60)]);
      await audit(q, r, u, 'Set up the system'); return await startSession(q, r, p, u.id);
    });
  });

  app.post('/api/auth/login', async (r, p) => {
    const s = await site(r), b = r.body as any, mail = String(b?.email || '').toLowerCase().trim().slice(0, 254), pw = String(b?.password || '').slice(0, 200);
    await gate(r, 'login', mail); const go = await attempt(r, mail); let known = false, right = false;
    try { const out = await tx({ scope: 'auth' }, async q => { known = !!await q.one('select 1 from users where email = $1', [mail]);
      const u = await check(q, mail, pw); if (!u) return fail(401, 'The email or password is not right'); right = s.kind !== 'agency';
      if (s.kind === 'agency' && !(await q.one('select 1 from memberships where user_id = $1 and agency_id = $2', [u.id, s.agency.id]))) return fail(401, 'The email or password is not right');
      right = true; if (s.kind === 'platform' && !u.is_platform) { const l = await q.all<Agency>('select distinct a.id, a.name, a.slug, a.custom_domain, a.domain_ok from agencies a join memberships m on m.agency_id = a.id where m.user_id = $1', [u.id]); return { step: 'elsewhere', agencies: l.map(a => ({ name: a.name, url: urlFor(agencyHost(a)) })) } }
      await audit(q, r, u, 'Logged in', '', { agency: s.kind === 'agency' ? s.agency.id : undefined });
      return await startSession(q, r, p, u.id);
    }); await good(go, p); return out } finally { if (!right) await bad(go, known).catch(() => {}) }
  });

  app.post('/api/auth/totp', async (r, p) => {
    const m = await session(r); if (!m) return fail(401, 'Please log in'); await codeTries(r, m.id);
    return await tx({ scope: 'auth' }, async q => {
      await useCode(q, m.id, (r.body as any)?.code); const s = await site(r), most = await hoursFor(q, s.kind === 'agency' ? s.agency.id : null);
      await q.all('delete from sessions where id = $1', [m.session]);
      const t = token(); await q.all(`insert into sessions (token_hash, user_id, host, ip, agent, expires_at) values ($1, $2, $3, $4, $5, now() + least(interval '30 days', $6 * interval '1 hour'))`, [sha(t), m.id, hostOf(r), r.ip, String(r.headers['user-agent'] || '').slice(0, 300), most || 24 * 365]);
      await q.all('update users set last_login = now() where id = $1', [m.id]); setCookie(p, t); await arrived(q, r, p, m.id); return { step: 'ok' };
    });
  });

  app.post('/api/auth/logout', async (r, p) => { const m = await session(r); if (m?.by) await endVisit(m.by.visit, 'Logged out'); if (m) await tx({ scope: 'auth' }, q => q.all('delete from sessions where id = $1', [m.session])); setCookie(p, ''); return {} });

  app.post('/api/auth/forgot', async r => {
    const to = email((r.body as any)?.email); await askTries(r, to); /* bot check */ await mailReset(r, to);
    return { mail: canMail() }; // the same answer whether or not the address is known
  });

  const find = async (q: Q, t: unknown, r: FastifyRequest) => {
    const s = await site(r), l = await q.one(`select l.*, a.name as agency_name, c.name as account_name from links l left join agencies a on a.id = l.agency_id left join accounts c on c.id = l.account_id where token_hash = $1 and expires_at > now()`, [sha(String(t || ''))]);
    if (!l || (l.kind === 'invite' && (s.kind !== 'agency' || s.agency.id !== l.agency_id))) return fail(404, 'This link has expired or was already used. Ask for a new one.');
    // A link that an agency made opens only a login of that agency alone. The person may have started to work elsewhere since then.
    if (l.kind === 'reset' && l.agency_id && await q.one('select 1 from users u where email = $1 and (is_platform or exists (select 1 from memberships where user_id = u.id and agency_id <> $2) or not exists (select 1 from memberships where user_id = u.id and agency_id = $2))', [l.email, l.agency_id])) return fail(404, 'This link has expired or was already used. Ask for a new one.'); return l;
  };
  app.post('/api/auth/link', async r => { await limit('link:' + r.ip, 60, 15); return await tx({ scope: 'auth' }, async q => { const l = await find(q, (r.body as any)?.token, r); return { kind: l.kind, email: l.email, agency: l.agency_name, account: l.account_name, known: !!(await q.one('select 1 from users where email = $1', [l.email])) } }) });
  app.post('/api/auth/reset', async (r, p) => {
    const b = r.body as any; await limit('link:' + r.ip, 60, 15);
    return await tx({ scope: 'auth' }, async q => {
      const l = await find(q, b?.token, r), u = await q.one('select id, name from users where email = $1', [l.email]); if (l.kind !== 'reset' || !u) return fail(404, 'This link has expired or was already used. Ask for a new one.');
      // A link that an owner passed on by hand counts only while the person works for that owner alone. Meanwhile they may have joined others.
      if (!l.mailed && await q.one(`select 1 from users u where id = $1 and (is_platform or $2::uuid is null or exists (select 1 from memberships m where m.user_id = u.id and not exists (select 1 from memberships o where o.user_id = $2 and o.agency_id = m.agency_id and o.account_id is null and o.role = 'owner')))`, [u.id, l.created_by])) fail(403, 'This person also works elsewhere. They must reset their own password by email.');
      const pw = await newPassword(q, b.password, { ...u, email: l.email });
      // The first time somebody shows that they read these emails, everything that others may have set up before stops working.
      if (l.mailed) { if (!(await q.one('select proven_at from users where id = $1', [u.id]))!.proven_at) await strip(q, u.id, r); await q.all('update users set proven_at = coalesce(proven_at, now()) where id = $1', [u.id]) }
      await keepOld(q, u.id); await q.all('update user_secrets set password_hash = $2 where user_id = $1', [u.id, await hashPassword(pw)]); alarm(r, [u.id], 'password');
      await q.all('delete from sessions where user_id = $1', [u.id]); await q.all(`delete from links where kind = 'reset' and email = $1`, [l.email]);
      const s = await site(r); await audit(q, r, u, 'Chose a new password', '', { agency: s.kind === 'agency' ? s.agency.id : undefined });
      setCookie(p, ''); return {};
    });
  });
  app.post('/api/auth/accept', async (r, p) => {
    const b = r.body as any; await limit('link:' + r.ip, 60, 15); await limit('accept:' + sha(String(b?.token || '')).toString('hex'), 12, 15);
    const for_ = await tx({ scope: 'auth' }, async q => { const l = await find(q, b?.token, r); return await q.one('select 1 from users where email = $1', [l.email]) ? l.email as string : null }); if (for_) await tries(r, for_);
    return await tx({ scope: 'auth' }, async q => {
      const l = await find(q, b?.token, r); if (l.kind !== 'invite') return fail(404, 'This link has expired or was already used. Ask for a new one.');
      const known = await q.one('select id from users where email = $1', [l.email]);
      // Somebody who already has a login proves it with their own password. An invitation can never change it.
      const u = known ? await check(q, l.email, String(b.password || '')) || fail(401, 'This password is not right. Use the one you already have.', 'password') : await makeUser(q, text(b.name, 'name'), l.email, await newPassword(q, b.password, { name: b.name, email: l.email }));
      const had = await q.one('select id, role from memberships where user_id = $1 and agency_id = $2 and account_id is not distinct from $3', [u.id, l.agency_id, l.account_id]);
      if (!had) await q.all('insert into memberships (user_id, agency_id, account_id, role, only_assigned, by_agency) values ($1, $2, $3, $4, $5, $6)', [u.id, l.agency_id, l.account_id, l.role, l.only_assigned, l.by_agency]);
      await q.all('delete from links where id = $1', [l.id]); if (!had && ['owner', 'admin'].includes(l.role)) alarm(r, { agency: l.agency_id, account: l.account_id }, 'admin', l.email);
      await audit(q, r, u, 'Joined the team', l.account_name || l.agency_name, { agency: l.agency_id, account: l.account_id });
      return await startSession(q, r, p, u.id);
    });
  });

  const mayStart = async (q: Q) => { if (!(await setting(q, 'signup', false))) fail(403, 'New agencies are added by the owner of this system'); if ((await setting(q, 'access', {})).need && await q.one('select 1 from plans where agency_id is null and is_public and deleted_at is null limit 1')) fail(403, 'Choose a plan first') };
  app.post('/api/auth/signup', async r => {
    const s = await site(r), b = r.body as any; if (s.kind !== 'platform') fail(404, 'Not found'); await limit('signup:' + r.ip, 6, 60); const t0 = Date.now(), quiet = byMail(); /* bot check */ if (!quiet && await tx({ scope: 'auth' }, q => q.one('select 1 from users where email = $1', [String(b?.email || '').toLowerCase().trim()]))) await tries(r, String(b.email).toLowerCase().trim());
    if (quiet) {
      const [data, name] = await tx({ scope: 'auth' }, async q => { await mayStart(q); const to = email(b.email), who = text(b.name, 'name'), at = slug(b.slug), called = text(b.agency, 'agency name', 80, 1, 'agency'); await newPassword(q, b.password, { name: who, email: to }); await free(q, at); return [{ business: called, name: who, email: to, lang: langIn(r), slug: at }, await setting(q, 'name', 'Nexus CRM')] as const });
      const said = await later({ agency: null, plan: null, unit: 'month', data, password: String(b.password) }, name); await evenly(t0); return said;
    }
    return await tx({ scope: 'auth' }, async q => {
      await mayStart(q);
      const mail = email(b.email), known = await q.one('select id from users where email = $1', [mail]);
      const u = known ? await check(q, mail, String(b.password || '')) || fail(401, 'This email already has a login. Use its password.', 'password') : await makeUser(q, text(b.name, 'name'), mail, await newPassword(q, b.password, { name: b.name, email: mail }));
      const a = await makeAgency(q, r, u, text(b.agency, 'agency name', 80, 1, 'agency'), slug(b.slug)); return { url: urlFor(agencyHost(a)) };
    });
  });

  // Your own login
  app.get('/api/me', async r => { const m = await me(r); return await tx({ scope: 'auth' }, async q => ({ name: m.name, email: m.email, lang: m.lang, totp: (await q.one('select totp_on from user_secrets where user_id = $1', [m.id])).totp_on, sessions: (await q.all('select id, host, ip, agent, created_at, seen_at from sessions where user_id = $1 and ext is null and expires_at > now() order by seen_at desc limit 50', [m.id])).map(x => ({ ...x, here: x.id === m.session })) })) });
  app.put('/api/me', async r => { const m = await me(r), b = r.body as any; await tx({ scope: 'auth' }, q => q.all('update users set name = $2, lang = $3 where id = $1', [m.id, b.name === undefined ? m.name : text(b.name, 'name'), /^[a-z]{2}$/.test(b.lang) ? b.lang : m.lang])); return {} });
  const confirm = async (q: Q, m: { email: string }, pw: unknown) => await check(q, m.email, String(pw || '')) || fail(401, 'Your current password is not right', 'current');
  app.post('/api/me/password', async r => { const m = await me(r), b = r.body as any; await limit('confirm:' + m.id, 10, 15); await tx({ scope: 'auth' }, async q => { await confirm(q, m, b.current); const pw = await newPassword(q, b.password, m); await keepOld(q, m.id); await q.all('update user_secrets set password_hash = $2 where user_id = $1', [m.id, await hashPassword(pw)]); await q.all('update sessions set proved_at = now() where id = $1', [m.session]); alarm(r, [m.id], 'password'); await q.all('delete from sessions where user_id = $1 and id <> $2', [m.id, m.session]); await audit(q, r, m, 'Changed their password') }); return {} });
  app.delete('/api/me/sessions/:id', async r => { const m = await me(r); await tx({ scope: 'auth' }, q => q.all('delete from sessions where user_id = $1 and id = $2', [m.id, id((r.params as any).id)])); return {} });
  app.post('/api/me/totp/start', async r => {
    const m = await me(r); await limit('confirm:' + m.id, 10, 15); return await tx({ scope: 'auth' }, async q => {
      await sure(q, r, m, (r.body as any)?.current); if ((await q.one('select totp_on from user_secrets where user_id = $1', [m.id])).totp_on) fail(409, 'Two-step login is already on');
      const secret = b32(randomBytes(20)), s = await site(r), issuer = (s.kind === 'agency' ? s.agency.name : 'Nexus CRM').replace(/:/g, ' ');
      await q.all('update user_secrets set totp_enc = $2, totp_last = 0 where user_id = $1', [m.id, seal(secret, m.id)]);
      return { secret, qr: await QR.toDataURL(`otpauth://totp/${encodeURIComponent(issuer + ':' + m.email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`, { margin: 1, width: 220 }) };
    });
  });
  app.post('/api/me/totp/on', async r => {
    const m = await me(r); await limit('totp:' + m.id, 8, 15); return await tx({ scope: 'auth' }, async q => {
      const s = await q.one('select totp_enc, totp_on from user_secrets where user_id = $1 for update', [m.id]); if (!s.totp_enc || s.totp_on) fail(409, 'Start again');
      const step = checkTotp(open(s.totp_enc, m.id), String((r.body as any)?.code || ''), 0); if (!step) fail(400, 'This code is not right. Try the newest one.', 'code');
      const codes = [...Array(8)].map(() => b32(randomBytes(10)).slice(0, 12));
      await q.all('update user_secrets set totp_on = true, totp_last = $2, recovery_hashes = $3 where user_id = $1', [m.id, step, codes.map(c => sha(c).toString('hex'))]);
      await q.all('delete from sessions where user_id = $1 and id <> $2', [m.id, m.session]); await audit(q, r, m, 'Turned on two-step login'); return { codes: codes.map(c => c.replace(/(.{4})(?=.)/g, '$1-')) };
    });
  });
  app.post('/api/me/totp/off', async r => { const m = await me(r); await limit('confirm:' + m.id, 10, 15); await tx({ scope: 'auth' }, async q => { await confirm(q, m, (r.body as any)?.current); await q.all(`update user_secrets set totp_on = false, totp_enc = null, recovery_hashes = '{}' where user_id = $1`, [m.id]); alarm(r, [m.id], 'two_off'); await audit(q, r, m, 'Turned off two-step login') }); return {} });
}

/** The password once more, before a second step is added. Whoever logged in just now and was sent here by a rule does not have to type it twice. */
export async function sure(q: Q, r: FastifyRequest, m: { id: string; email: string; session: string }, pw: unknown) {
  if (!pw && await isFresh(q, m)) { const s = await site(r); if ((await q.one(s.kind === 'agency' ? 'select lg_wait($3, $1, $4, $2) or exists (select 1 from memberships x where x.user_id = $1 and x.agency_id = $3 and (x.account_id is not null and lw_gate($3, $1, $4, $2, x.account_id) = $5 or x.account_id is null and exists (select 1 from accounts a where a.agency_id = $3 and lw_gate($3, $1, $4, $2, a.id) = $5))) as x' : 'select lg_two($1, $2) as x', s.kind === 'agency' ? [m.id, m.session, s.agency.id, r.ip, 'two'] : [m.id, m.session]))?.x) return }
  if (!await check(q, m.email, String(pw || '').slice(0, 200))) fail(401, 'Your current password is not right', 'current');
}
const free = async (q: Q, address: string) => { if (await q.one(`select 1 from agencies where slug = $1 union all select 1 from old_hosts where slug = $1 and until > now() and (agency_id is not null or app_scope() <> 'platform')`, [address])) fail(409, 'This address is taken. Try another.', 'slug') };
export async function makeAgency(q: Q, r: FastifyRequest, owner: { id: string; name: string } | null, name: string, address: string, by = owner) {
  await free(q, address);
  const a = await q.one<Agency>('insert into agencies (name, slug) values ($1, $2) returning *', [name, address]) as Agency;
  if (owner) await q.all(`insert into memberships (user_id, agency_id, role) values ($1, $2, 'owner')`, [owner.id, a.id]);
  // Where agencies need a plan, a new one starts with free days. After them it has to choose one.
  const rule = await setting(q, 'access', {}); if (rule.need) { const was = (await q.one(`select current_setting('app.scope') as s`))!.s; await q.all(`select set_config('app.scope', 'system', true)`); await q.all(`insert into plan_subs (agency_id, status, until) values ($1, 'Trial', now() + $2 * interval '1 day')`, [a.id, rule.trial ?? 14]); await q.all(`select set_config('app.scope', $1, true)`, [was]) }
  await audit(q, r, by, 'Created the agency', name, { agency: a.id });
  return a;
}
