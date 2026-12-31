// Signing up where this server can send email. Everybody gets the same answer in the same time, and the next step comes by email. So nobody can find out here who has a login.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { baseHost, urlFor } from '../config.ts';
import { checkPassword, hashPassword, sign, unsign } from '../crypto.ts';
import { tx } from '../db.ts';
import { agencyHost, fail, isId, limit, site, type Agency } from '../http.ts';
import { agencySkin } from '../gaps/look.ts';
import { tries } from '../login/core.ts';
import { canMail, mail } from '../mail.ts';
import { html, missing } from '../routes/public.ts';
import { notice } from '../pages.ts';
import { langOf, t } from '../words.ts';
import { start, SYS } from './desk.ts';
import { confirmPage } from './pages.ts';
import { hadTrial, open, ready, room } from './plans.ts';

export const byMail = canMail;
/** Answers not before this many milliseconds have passed, so that the time tells nothing. */
export const evenly = async (from: number, ms = 700) => { const n = from + ms - Date.now(); if (n > 0) await new Promise(r => setTimeout(r, n)) };
type New = { agency: Agency | null; plan: string | null; unit: string; data: { email: string; lang: string } & Record<string, unknown>; password: string };
/** Keeps what was typed and sends the link. The words of the visitor are not in the email: it can go to somebody who knows nothing of this. */
export async function later(x: New, name: string) {
  const to = x.data.email, lang = langOf(x.data.lang), w = (s: string) => t(lang, s); await limit('join-mail:' + to, 4, 60);
  const hash = await hashPassword(x.password), id = (await tx({ scope: 'auth' }, q => q.one('insert into sign_ups (agency_id, plan_id, unit, data, password_hash) values ($1, $2, $3, $4, $5) returning id', [x.agency?.id || null, x.plan, x.unit, x.data, hash])))!.id as string, base = urlFor(x.agency ? agencyHost(x.agency) : baseHost), link = `${base}/join/confirm/${sign({ k: 'join', i: id }, 86400_000)}`;
  void (async () => {
    const known = await tx({ scope: 'auth' }, q => q.one('select 1 from users where email = $1', [to])), end = ['', w('This link works for one day. If you did not ask for this, do nothing.'), '', name];
    await mail(to, `${w(known ? 'You already have a login' : 'Confirm your email address')}: ${name}`, (known ? [w('Somebody, most likely you, wanted to sign up here with this email address. You already have a login. Log in here:'), base, '', w('Do you want another account with the same login? Then open this link:'), link, ...end] : [w('Please confirm that this is your email address. Open this link and your account is made:'), link, ...end]).join('\n'), { from: name, skin: x.agency ? agencySkin(x.agency) : undefined });
  })().catch(e => console.error('sign-up:', e.message));
  return { msg: w('Almost done. We have sent you an email. Open the link in it to go on.') };
}
/** The step after the form: paying, or the account is made at once. */
export async function goOn(id: string, base: string, name: string): Promise<{ url: string }> {
  const s = (await tx(SYS, q => q.one('select s.*, p.month, p.year, p.trial, p.card_first, p.currency, p.name as plan from sign_ups s left join plans p on p.id = s.plan_id where s.id = $1', [id])))!, url = `${base}/join/ready`; if (s.status === 'Done') return { url };
  const price = s.plan_id ? Number((s.unit === 'year' && s.year !== null ? s.year : s.month) || 0) : 0, ag = s.agency_id as string | null, to = s.data.email as string;
  // Free days are given once to a person at one seller. Whoever had them pays from the first day.
  const again = price > 0 && s.trial > 0 && await tx(SYS, async q => hadTrial(q, ag, to)), days = again ? 0 : s.trial;
  if (price > 0 && (s.card_first || again)) return { url: await start(ag ? { agency: ag } : {}, { what: 'signup', ref: id, amount: price, currency: s.currency, name: `${name}: ${s.plan}`, email: to, lang: s.data.lang, base, back: url, cancel: `${base}/join`, data: { plan: s.plan_id, unit: s.unit }, sub: { lines: [{ name: s.plan, amount: price, qty: 1, every: 1, unit: s.unit }], trial: days } }) };
  const made = await tx(SYS, async q => {
    const x = (await q.one('select * from sign_ups where id = $1 for update', [id]))!; if (x.status === 'Done') return false; if (price > 0 && s.trial > 0 && await hadTrial(q, ag, to)) fail(409, 'This email address already has an account here. Log in with it.'); const m = await open(q, x);
    if (s.plan_id) await q.all(`insert into plan_subs (agency_id, account_id, plan_id, unit, status, until) values ($1, $2, $3, $4, $5, case when $5 = 'Trial' then now() + $6 * interval '1 day' end) on conflict do nothing`, [m.agency, m.account, s.plan_id, s.unit, price > 0 ? 'Trial' : 'Active', s.trial]);
    else { const rule = (await q.one(`select value from settings where key = 'access'`))?.value; if (rule?.need) await q.all(`insert into plan_subs (agency_id, status, until) values ($1, 'Trial', now() + $2 * interval '1 day')`, [m.agency, rule.trial ?? 14]) } return true;
  }); if (made) await ready(id); return { url };
}
export function mailedRoutes(app: FastifyInstance) {
  const of = async (r: FastifyRequest) => {
    let d: any = null; try { d = unsign(String((r.params as any).token)) } catch {} const s = await site(r), ag = s.kind === 'agency' ? s.agency : null; if (s.kind === 'pages' || d?.k !== 'join' || !isId(d.i) || (ag && ag.status !== 'Active')) return null;
    return await tx({ scope: 'auth' }, async q => { const x = await q.one('select * from sign_ups where id = $1 and agency_id is not distinct from $2', [d.i, ag?.id || null]); if (!x) return null; const u = await q.one('select s.password_hash as hash from users u join user_secrets s on s.user_id = u.id where u.email = $1', [x.data.email]); return { x, ag, known: u, name: ag ? ag.name : ((await q.one(`select value from settings where key = 'name'`))?.value || 'Nexus CRM') as string } });
  };
  app.get('/join/confirm/:token', async (r, p) => { const o = await of(r); if (!o) return missing(p); p.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer'); const l = langOf(o.x.data.lang); if (o.x.status === 'Done') return html(p, notice(l, 'Your account is ready', 'Log in with your email and the password you chose.')); return html(p, confirmPage({ lang: l, name: o.name, color: o.ag?.brand.color || '#2f5bff', logo: o.ag?.brand.logo || '', known: !!o.known, api: `/api/public/join/confirm/${(r.params as any).token}` })) });
  app.post('/api/public/join/confirm/:token', async r => {
    // The password shows that the person who typed it into the form is the one who reads the email.
    await limit('join-go:' + r.ip, 20, 15); const o = await of(r); if (!o) return fail(404, 'This link has expired or was already used. Ask for a new one.'); const base = urlFor(o.ag ? agencyHost(o.ag) : baseHost); if (o.x.status === 'Done') return { url: base + '/join/ready' }; await tries(r, o.x.data.email);
    const hash = o.known ? o.known.hash : o.x.password_hash; if (!hash || !await checkPassword(String((r.body as any)?.password || '').slice(0, 200), hash)) fail(401, 'This password is not right', 'password'); if (o.ag) await tx({ scope: 'auth' }, q => room(q, o.ag!.id, null, 'accounts')); return await goOn(o.x.id, base, o.name);
  });
}
