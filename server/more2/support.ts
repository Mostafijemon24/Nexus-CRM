// Support access: an owner or admin of the agency works for a short time in the login of somebody else, to see what they see. The rules are in the database (m2_no), what stays closed is in closed.ts.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { agencyMail, homeUrl, page, saveOpt } from '../agencies/base.ts';
import { opt } from '../agencies/guard.ts';
import { tx, type Q } from '../db.ts';
import { account, agency, audit, fail, id, isId, limit, me, oneOf, session, text, type Me, type Site } from '../http.ts';
import { alarm } from '../login/core.ts';
import { DANGER } from '../login/proof.ts';
import { notify } from '../notify.ts';
import { langOf, moment, t } from '../words.ts';
import { endVisit, MORE, type Visit } from './closed.ts';

const AUTH = { scope: 'auth' } as const, MINUTES = ['15', '30', '60'] as const;
MORE.push((m, u) => DANGER.some(([l, x]) => x === u && l.includes(m)));
const WHY: Record<string, string> = { self: 'This is your own login', right: 'You do not have the right to support access. An owner can give it to you.', gone: 'This person does not work here any more', role: 'You can only help people whose role is below yours', elsewhere: 'This person also works for another agency, so nobody can work in their login' };
type Told = { user: boolean; account: boolean };
const toldOf = async (q: Q, ag: string): Promise<Told> => { const o = await opt(q, ag, 'support'); return { user: o.user !== false, account: o.account !== false } };
const OVER = `coalesce(v.ended_at, case when v.session_id is null or v.until <= now() then least(v.until, now()) end)`;

/** For the answer of /api/boot: the bar of a visit that runs, and visits that this person was not told about yet. */
export async function visitBoot(q: Q, s: Site, m: Me) {
  if (m.by) return { visit: { id: m.by.visit, by: m.by.name, as: m.name, until: m.by.until, now: new Date().toISOString() } }; if (s.kind !== 'agency') return {};
  const l = await q.all(`select v.id, v.by_name as who, v.reason, v.at from m2_visits v where v.user_id = $1 and v.agency_id = $2 and v.told and v.seen_at is null and v.at > now() - interval '60 days' order by v.at desc limit 5`, [m.id, s.agency.id]); return l.length ? { visited: l } : {};
}

const NOISE = /\/(pulse|faces|boot|end|agency-news|notify|news|app-hint|report\/me|tag-colors)$/;
/** Before an answer leaves: what was opened and what was changed. When it cannot be written down, nothing is shown. */
export async function stepped(r: FastifyRequest, p: FastifyReply, body: unknown) {
  const v = (r as any).m2 as (Visit & { as: string; user: string; said?: boolean }) | undefined; if (!v || (r as any).m2done || p.statusCode >= 400 || r.method === 'HEAD') return body; (r as any).m2done = true; if (r.url === '/api/visit/end') return body;
  const url = r.url.split('?')[0]!, path = url.replace(/^\/api\/(accounts\/[^/]+\/|agency\/)?/, '').slice(0, 200), acc = (r.params as any)?.acc, read = r.method === 'GET'; if (read && NOISE.test(url)) return body;
  await tx(AUTH, async q => {
    const in_ = isId(acc) ? acc : null; await q.all('insert into m2_steps (agency_id, visit_id, account_id, place, method, path) values ($1, $2, $3, $4, $5, $6) on conflict (visit_id, place, method, path) do update set n = m2_steps.n + 1, last_at = now()', [v.agency, v.visit, in_, in_ || '', r.method, path]);
    // An account sees every visit that came to it, also when the person reaches it through the agency or was added to it in the middle.
    if (in_) await q.all('update m2_visits set accounts = array_append(accounts, $2) where id = $1 and not ($2 = any(accounts))', [v.visit, in_]);
    if (!read && !v.said) await audit(q, r, { id: v.user, name: v.as }, 'Changed something during support access', `${r.method} ${path}`, { agency: v.agency, account: isId(acc) ? acc : undefined });
  }); return body;
}

export default async function support(app: FastifyInstance) {
  const V = '/api/agency/visits';
  app.get(V, async r => {
    const c = await agency(r), z = r.query as any; return await tx(c.scope, async q => {
      const w = [`true`], p: unknown[] = []; if (isId(z.user)) { p.push(z.user); w.push(`v.user_id = $${p.length}`) }
      const admins = await q.all(`select m.id, u.name, u.email, m.role, m.support, u.id = $1 as me from memberships m join users u on u.id = m.user_id where m.account_id is null and m.role in ('owner', 'admin') order by m.role desc, lower(u.name)`, [c.me.id]);
      return { may: !!admins.find(x => x.me)?.support, owner: c.role === 'owner', told: await toldOf(q, c.agency.id), admins, total: (await q.one(`select count(*)::int as n from m2_visits v where ${w.join(' and ')}`, p))!.n,
        rows: await q.all(`select v.id, v.by_name as by, v.user_name as name, v.user_email as email, v.role, v.reason, v.told, v.at, v.until, ${OVER} as ended, v.why, (select count(*)::int from audit_log a where a.visit_id = v.id) as changes, (select string_agg(a.name, ', ' order by a.name) from accounts a where a.id = any(v.accounts)) as places from m2_visits v where ${w.join(' and ')} order by v.at desc limit 50 offset ${page(r)}`, p) };
    });
  });
  /** Whom one can help, with the reason where it is not possible. */
  app.get(V + '/people', async r => {
    const c = await agency(r), s = `%${String((r.query as any).q || '').toLowerCase().trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`; return await tx(c.scope, async q => ({ rows: (await q.all(`select u.id, u.name, u.email, u.last_login, (array_agg(m.role order by m.account_id is not null, m.role))[1] as role, string_agg(a.name, ', ' order by a.name) as places, bool_and(m2_open(m.account_id)) filter (where m.account_id is not null) as open, m2_no($1, $2, u.id) as no
      from memberships m join users u on u.id = m.user_id left join accounts a on a.id = m.account_id where lower(u.name) like $3 or lower(u.email) like $3 or lower(a.name) like $3 group by u.id order by lower(u.name) limit 50`, [c.agency.id, c.me.id, s])).map(x => ({ ...x, why: x.no ? WHY[x.no] : x.open === false ? 'An account of this person did not allow support access' : null })) }));
  });
  app.post(V, async r => {
    const c = await agency(r), b = r.body as any, user = id(b?.user), reason = text(b.reason, 'a reason', 300, 5, 'reason'), minutes = Number(oneOf(String(b.minutes || '30'), MINUTES, 'how long')); await limit('visit:' + c.me.id, 20, 60);
    const out = await tx(AUTH, async q => {
      // The same person and the same login cannot change while this is decided.
      if (!await q.one('select 1 from sessions where id = $1 for update', [c.me.session])) return fail(401, 'Please log in'); await q.all('select 1 from memberships where agency_id = $1 and user_id = any($2) for share', [c.agency.id, [user, c.me.id]]);
      const no = (await q.one('select m2_no($1, $2, $3) as x', [c.agency.id, c.me.id, user]))!.x as string | null; if (no === 'gone') return fail(404, 'Not found'); if (no) return fail(403, WHY[no]!);
      const u = (await q.one('select id, name, email, lang from users where id = $1', [user]))!, ms = await q.all('select account_id, role, m2_open(account_id) as open from memberships where user_id = $1 and agency_id = $2', [user, c.agency.id]), accs = ms.filter(m => m.account_id);
      if (accs.length === ms.length && !accs.some(m => m.open)) return fail(403, 'This account did not allow support access. An admin of the account can allow it under Team and permissions.');
      const told = await toldOf(q, c.agency.id); await q.all(`update m2_visits set ended_at = least(now(), until), why = 'Time was over' where session_id = $1 and ended_at is null and until <= now()`, [c.me.session]);
      const v = (await q.one(`insert into m2_visits (agency_id, session_id, by_id, by_name, user_id, user_name, user_email, role, accounts, reason, told, until) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now() + $12 * interval '1 minute') returning id, until`, [c.agency.id, c.me.session, c.me.id, c.me.name, u.id, u.name, u.email, ms.find(m => !m.account_id)?.role || (accs.some(m => m.role === 'admin') ? 'admin' : 'user'), accs.map(m => m.account_id), reason, told.user, minutes]))!;
      for (const a of accs.length ? accs.filter(m => m.open).map(m => m.account_id) : [undefined]) await audit(q, r, c.me, 'Started support access', `${u.name} (${u.email}): ${reason}`, { agency: c.agency.id, account: a }); return { v, u, told, accs: accs.filter(m => m.open).map(m => m.account_id as string) };
    });
    // News go out before the first screen opens. A letter that does not arrive stops nobody: the news also stands in the program.
    if (out.told.account) for (const a of out.accs) await tx({ scope: 'account', agency: c.agency.id, account: a }, q => notify(q, { agency: c.agency.id, account: a }, { kind: 'support_visit', title: 'Your agency opened the login of somebody on your team', text: `${c.me.name} → ${out.u.name}: ${reason}`, go: 'set-staff', but: out.u.id }));
    if (out.told.user) { const l = langOf(out.u.lang), w = (s: string) => t(l, s); void agencyMail(c.agency, { to: out.u.email, subject: w('Support opened your login'), text: [w('Somebody from your agency works in your login for a short time, to help you. Your password was not used and was not shown to anybody.'), `${w('Who')}: ${c.me.name}\n${w('Reason')}: ${reason}\n${w('Until')}: ${moment(new Date(out.v.until), 'UTC', l)} UTC`, w('Passwords, two-step login, keys, exports and payments stay closed during this time. Everything that is changed is written into the audit log under both names.'), homeUrl(c.agency)].join('\n\n') }).catch(() => {}) }
    return { id: out.v.id, until: out.v.until };
  });
  app.get(V + '/:id', async r => { const c = await agency(r); return await tx(c.scope, q => detail(q, id((r.params as any).id))) });
  const detail = async (q: Q, i: string, acc?: string) => {
    const v = await q.one(`select v.id, v.by_name as by, v.user_name as name, v.user_email as email, v.reason, v.told, v.at, v.until, ${OVER} as ended, v.why from m2_visits v where v.id = $1`, [i]) || fail(404, 'Not found');
    return { ...v, changes: await q.all(`select l.at, l.action, l.item, a.name as place from audit_log l left join accounts a on a.id = l.account_id where l.visit_id = $1 ${acc ? 'and l.account_id = $2' : ''} order by l.id limit 500`, acc ? [i, acc] : [i]), opened: await q.all(`select s.path, s.n, s.at, a.name as place from m2_steps s left join accounts a on a.id = s.account_id where s.visit_id = $1 and s.method = 'GET' order by s.at limit 500`, [i]) };
  };
  app.put(V + '/rights/:id', async r => {
    const c = await agency(r), on = (r.body as any)?.on === true; if (c.role !== 'owner') fail(403, 'Only an owner can do this');
    await tx(c.scope, async q => { const m = await q.one(`select m.id, m.support, u.email from memberships m join users u on u.id = m.user_id where m.id = $1 and m.account_id is null and m.role in ('owner', 'admin') for update of m`, [id((r.params as any).id)]) || fail(404, 'Not found'); if (m.support === on) return; await q.all('update memberships set support = $2 where id = $1', [m.id, on]); await audit(q, r, c.me, on ? 'Gave the right to support access' : 'Took away the right to support access', m.email, { agency: c.agency.id }); if (on) alarm(r, { agency: c.agency.id, and: c.me.id }, 'support', m.email) }); return {};
  });
  app.put(V + '/settings', async r => { const c = await agency(r), b = r.body as any; if (c.role !== 'owner') fail(403, 'Only an owner can do this'); await tx(c.scope, async q => { await saveOpt(q, c.agency.id, 'support', { user: b?.user !== false, account: b?.account !== false }); await audit(q, r, c.me, 'Changed who is told about support access', `${b?.user !== false ? 'person' : '-'}, ${b?.account !== false ? 'account' : '-'}`, { agency: c.agency.id }) }); return {} });

  app.post('/api/visit/end', async r => { const m = await session(r); if (m?.by) await endVisit(m.by.visit, 'Ended'); return {} });
  app.post('/api/me/visits/seen', async r => { const m = await me(r); await tx(AUTH, q => q.all('update m2_visits set seen_at = now() where user_id = $1 and seen_at is null', [m.id])); return {} });

  /* What the sub-account sees and decides */
  const S = '/api/accounts/:acc/support';
  app.get(S, async r => { const c = await account(r, 'admin'); return await tx(c.scope, async q => { const x = await q.one('select allow, health, until, by_name as by, at from m2_support where account_id = $1', [c.account.id]), z = r.query as any; if (isId(z.visit)) return await detail(q, z.visit, c.account.id);
    return { health: !!c.hipaa, open: (await q.one('select m2_open($1) as x', [c.account.id]))!.x, own: await ownAdmin(q, c), wait: c.hipaa && await ownAdmin(q, c) ? await tooNew(q, c) : null, choice: x || null, rows: await q.all(`select v.id, v.by_name as by, v.user_name as name, v.reason, v.at, ${OVER} as ended, (select count(*)::int from audit_log a where a.visit_id = v.id) as changes from m2_visits v order by v.at desc limit 50`) } }) });
  /** Somebody who also works for the agency is not the account, even with a place in its team. */
  const ownAdmin = async (q: Q, c: { me: Me; account: { id: string } }) => !!await q.one(`select 1 from memberships m where account_id = $1 and user_id = $2 and role = 'admin' and not exists (select 1 from memberships a where a.user_id = $2 and a.agency_id = m.agency_id and a.account_id is null)`, [c.account.id, c.me.id]);
  const since = async (q: Q, c: { me: Me; account: { id: string } }) => { const m = (await q.one(`select by_agency, to_char(given_at, 'YYYY-MM-DD') as day from memberships where account_id = $1 and user_id = $2`, [c.account.id, c.me.id]))!; return `admin since ${m.day}, invited by the ${m.by_agency ? 'agency' : 'account'}` };
  /** Whom the agency brought in a moment ago is not the account yet: otherwise it could invite somebody and let itself in. Why this person has to wait, or null. */
  const tooNew = async (q: Q, c: { me: Me; account: { id: string } }) => { const x = await q.one(`select m.given_at + interval '7 days' as until, exists (select 1 from memberships o where o.account_id = $1 and o.user_id <> $2 and o.role = 'admin' and not (o.by_agency and o.given_at > now() - interval '7 days') and not exists (select 1 from memberships a where a.user_id = o.user_id and a.agency_id = o.agency_id and a.account_id is null)) as other from memberships m where m.account_id = $1 and m.user_id = $2 and m.by_agency and m.given_at > now() - interval '7 days'`, [c.account.id, c.me.id]); return x ? { until: x.until as Date, why: x.other ? 'Your agency gave you this login less than 7 days ago. This account keeps health data, so another admin of the account has to allow support access.' : 'Your agency gave you this login less than 7 days ago. This account keeps health data, so you can allow support access when the 7 days are over.' } : null };
  app.put(S, async r => {
    const c = await account(r, 'admin'), b = r.body as any, allow = b?.allow === true, days = Number(oneOf(String(b?.days || '0'), ['0', '1', '7', '30'], 'how long'));
    // The refusal is written down too, so it may not be undone together with the rest.
    if (allow && c.hipaa) { const no = await tx(c.scope, async q => { const x = await ownAdmin(q, c) ? await tooNew(q, c) : null; if (x) await audit(q, r, c.me, 'Support access was refused', x.why, { agency: c.agency.id, account: c.account.id }); return x }); if (no) return fail(403, no.why) }
    await tx(c.scope, async q => {
      // Whoever keeps health data decides alone. The agency cannot give itself the permission.
      if (allow && !await ownAdmin(q, c)) fail(403, 'Only an admin of the account itself can allow this'); if (allow && c.hipaa && !days) fail(400, 'Choose until when. Accounts with health data allow it for a limited time only.', 'days');
      await q.all(`insert into m2_support (account_id, agency_id, allow, health, until, by_name) values ($1, $2, $3, $4, case when $5 > 0 then now() + $5 * interval '1 day' end, $6) on conflict (account_id) do update set allow = excluded.allow, health = excluded.health, until = excluded.until, by_name = excluded.by_name, at = now()`, [c.account.id, c.agency.id, allow, allow && !!c.hipaa, allow ? days : 0, c.me.name]);
      await audit(q, r, c.me, allow ? 'Allowed support access' : 'Closed support access', allow && days ? `${days} days${c.hipaa ? `, health data, ${await since(q, c)}` : ''}` : '', { agency: c.agency.id, account: c.account.id });
    }); return {};
  });
}
/** Visits whose login is gone or whose time is over get their end. */
export async function visitRound() { for (const v of await tx(AUTH, q => q.all('select id, until <= now() as over from m2_visits where ended_at is null and (until <= now() or session_id is null) limit 500'))) await endVisit(v.id, v.over ? 'Time was over' : 'Logged out') }
