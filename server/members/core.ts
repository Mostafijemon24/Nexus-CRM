// What everything about members shares: the settings of an account, who is logged in on the customer pages, and what they may open.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes, randomInt } from 'node:crypto';
import { config, urlFor } from '../config.ts';
import { checkPassword, dummyHash, sha, same, sign, token, unsign } from '../crypto.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { homeOf, type At, type Home } from '../fill.ts';
import { deliver } from '../flows.ts';
import { email, fail, hostOf, isId, limit, maybe } from '../http.ts';
import { active, placeOf } from '../routes/public.ts';
import { personFor } from '../talk.ts';
import { langOf, t } from '../words.ts';

export const scopeOf = (at: At): Scope => ({ scope: 'account', ...at });
export const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
export const slugify = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
/** An address for something new. It gets an ending when the name alone is taken, by this account or by another one of the agency. */
export async function freeSlug(q: Q, at: At, table: 'courses' | 'communities' | 'member_settings', name: string, not?: string) {
  const s = slugify(name).padEnd(2, 'x') || 'page'; await q.all(`select set_config('app.scope', 'agency', true)`);
  try { return await q.one(`select 1 from ${table} where slug = $1 and id is distinct from $2`, [s, not || null]) ? `${s}-${randomBytes(3).toString('hex')}` : s } finally { await q.all(`select set_config('app.scope', 'account', true)`) }
}

/* ---- Settings ---- */
export type Tier = { name: string; from: number };
export type Loyalty = { on: boolean; spent: number; visit: number; review: number; birthday: number; birthday_field: string; referrer: number; friend: number; tiers: Tier[]; text: string };
export type Conf = { slug: string | null; portal: { off: string[]; order: string[]; login: 'code' | 'both'; color: string; title: string; welcome: string; signup: boolean }; app: { on: boolean; name: string; color: string; icon: string; off: string[] }; loyalty: Loyalty };
export const TIERS: Tier[] = [{ name: 'Bronze', from: 0 }, { name: 'Silver', from: 1000 }, { name: 'Gold', from: 5000 }];
export async function confOf(q: Q): Promise<Conf> {
  const x = await q.one('select slug, data from member_settings limit 1'), d = x?.data || {};
  return { slug: x?.slug || null, portal: { off: [], order: [], login: 'code', color: '', title: '', welcome: '', signup: false, ...d.portal }, app: { on: false, name: '', color: '', icon: '', off: [], ...d.app }, loyalty: { on: false, spent: 1, visit: 0, review: 0, birthday: 0, birthday_field: '', referrer: 0, friend: 0, tiers: TIERS, text: '', ...d.loyalty } };
}
const taken = (e: any) => e.code === '23505' ? fail(409, 'This address is already in use', 'slug') : Promise.reject(e);
/** Saves one part of the settings and makes the address when there is none yet. */
export async function saveConf(q: Q, at: At, part?: 'portal' | 'app' | 'loyalty', v?: object, slug?: string) {
  await q.all('select pg_advisory_xact_lock(hashtext($1))', ['portal:' + at.account]); const old = await q.one('select id, slug from member_settings limit 1');
  if (!old) { const s = slug || await freeSlug(q, at, 'member_settings', (await q.one('select name from accounts where id = $1', [at.account]))!.name); await q.all('insert into member_settings (agency_id, account_id, slug) values ($1, $2, $3)', [at.agency, at.account, s]).catch(taken) }
  else if (slug && slug !== old.slug) await q.all('update member_settings set slug = $1', [slug]).catch(taken);
  if (part) await q.all('update member_settings set data = data || jsonb_build_object($1::text, $2::jsonb)', [part, JSON.stringify(v)]);
}
export const portalLink = async (q: Q, at: At, h: Pick<Home, 'base'>, more = '') => `${h.base}/portal/${(await q.one('select slug from member_settings limit 1'))?.slug || at.account}${more}`;

/* ---- The place: /portal/<name> on the address of the agency, /portal on the client's own address ---- */
export type Spot = { at: At; scope: Scope; base: string; site: Awaited<ReturnType<typeof placeOf>> };
export async function spot(r: FastifyRequest, key?: string): Promise<Spot> {
  const s = await placeOf(r); let account: string | undefined, base = '/portal';
  if (s.kind === 'pages') { if (key && key !== s.account) return fail(404, 'Not found'); account = s.account }
  else { const x = key && (isId(key) || /^[a-z0-9][a-z0-9-]{1,60}$/.test(key)) ? await tx({ scope: 'agency', agency: s.agency.id }, async q => isId(key) ? { account_id: key, slug: (await q.one('select slug from member_settings where account_id = $1', [key]))?.slug } : await q.one('select account_id, slug from member_settings where slug = $1', [key])) : null; if (!x) return fail(404, 'Not found'); account = x.account_id as string; base = `/portal/${x.slug || account}` }
  const at = { agency: s.agency.id, account }; await active(at); return { at, scope: scopeOf(at), base, site: s };
}

/* ---- Logged in ---- */
export const COOKIE = config.https ? '__Host-nexus-member' : 'nexus-member';
const cookie = (r: FastifyRequest) => (r.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
const setCookie = (p: FastifyReply, v: string) => p.header('set-cookie', `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${v ? 60 * 86400 : 0}${config.https ? '; Secure' : ''}`);
export type Member = { at: At; scope: Scope; /** the number of the contact */ contact: string; /** the number of the member */ member: string; name: string; email: string | null; shown: string; session: Buffer };
/** The customer who is logged in at this address, or null. */
export async function memberOf(r: FastifyRequest): Promise<Member | null> {
  const k = cookie(r); if (!k) return null; const s = await placeOf(r), h = sha(k);
  const x = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one(`select s.account_id, s.member_id, m.contact_id, s.seen_at < now() - interval '5 minutes' as old from member_sessions s join members m on m.id = s.member_id where s.token_hash = $1 and s.host = $2 and s.expires_at > now() and m.status = 'Active'`, [h, hostOf(r)]));
  if (!x || (s.kind === 'pages' && s.account !== x.account_id)) return null; const at = { agency: s.agency.id, account: x.account_id as string }; try { await active(at) } catch { return null }
  return await tx(scopeOf(at), async q => { const c = await q.one('select c.name, c.email, m.shown_name from contacts c join members m on m.contact_id = c.id where c.id = $1 and c.deleted_at is null', [x.contact_id]); if (!c) return null; if (x.old) { await q.all('update member_sessions set seen_at = now() where token_hash = $1', [h]); await q.all('update members set last_at = now() where id = $1', [x.member_id]) } return { at, scope: scopeOf(at), contact: x.contact_id, member: x.member_id, name: c.name, email: c.email, shown: shown(c), session: h } });
}
/** For every address that only a logged-in customer may use. Other modules use it too: const m = await member(r); await tx(m.scope, q => ...where contact_id = m.contact). */
export const member = async (r: FastifyRequest): Promise<Member> => await memberOf(r) || fail(401, 'Please log in again');
/** In a community people see a first name and one letter, unless somebody chose another name. */
export const shown = (c: { name: string; shown_name?: string | null }) => { if (c.shown_name) return c.shown_name; const w = String(c.name).includes('@') ? [String(c.name).split('@')[0]!] : String(c.name).trim().split(/\s+/); return w.length > 1 ? `${w[0]} ${[...w.at(-1)!][0]}.` : w[0] || '' };

/** Somebody gets a place in the list of members. Nothing changes for those who are there. */
export const enroll = async (q: Q, at: At, contact: string) => (await q.one('insert into members (agency_id, account_id, contact_id) values ($1, $2, $3) on conflict (account_id, contact_id) do update set contact_id = excluded.contact_id returning id, status', [at.agency, at.account, contact]))! as { id: string; status: string };
const byMail = (q: Q, mail: string) => q.one(`select k.id, k.name, m.id as member, m.status from contacts k left join members m on m.contact_id = k.id where lower(k.email) = $1 and k.deleted_at is null order by m.id is not null desc, (select count(*) from payments where contact_id = k.id) desc, k.updated_at desc limit 1`, [mail]);

export type Want = { course?: string; group?: string; ref?: string };
const SAME = 'If we know this address, a message with a code is on its way.', NEW = 'A message with a code is on its way.';
/** Sends a code and a link. The answer is the same whether somebody has this address or not. open: also for people who are not known yet. */
export async function askLogin(r: FastifyRequest, s: Spot, b: any, o: { open?: boolean; want?: Want } = {}) {
  const mail = email(b?.email), name = maybe(b?.name, 'name', 160); await limit('portal:' + r.ip, 20, 60); await limit(`portal:${s.at.account}:${mail}`, 5, 60);
  return await tx(s.scope, async q => {
    const h = await homeOf(q, s.at), c = await confOf(q), k = await byMail(q, mail), may = k ? k.status !== 'Blocked' : !!o.open || c.portal.signup, code = String(randomInt(1e6)).padStart(6, '0'), key = token(), lang = h.lang, w = (x: string) => t(lang, x);
    const x = (await q.one('insert into member_codes (agency_id, account_id, contact_id, email, name, code_hash, link_hash, want, known) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id', [s.at.agency, s.at.account, k?.id || null, mail, name, Buffer.alloc(32), sha(key), o.want || {}, may]))!.id as string;
    await q.all('update member_codes set code_hash = $2 where id = $1', [x, sha(x + code)]);
    if (may) await deliver(q, s.at, 'mail', 'portal:' + x, { to: mail, from: h.name, reply: h.profile.email || undefined, subject: `${code} ${w('is your code for')} ${h.name}`, text: [w('Your code:'), code, '', w('Or open this link to log in:'), `${urlFor(hostOf(r))}${s.base}/in/${key}`, '', w('Both work once and for 20 minutes. If you did not ask for this, you can ignore this message.'), '', h.name].join('\n') });
    return { ticket: x, msg: w(o.open || c.portal.signup ? NEW : SAME) };
  });
}
/** Where a login by code or link ends. want: what they were about to join. */
export type Done = (q: Q, at: At, contact: string, want: Want) => Promise<string | void>;
let done: Done = async () => {}; export const onLogin = (f: Done) => { done = f };
async function enter(r: FastifyRequest, p: FastifyReply, s: Spot, contact: string, q: Q) {
  const m = await enroll(q, s.at, contact); if (m.status === 'Blocked') return fail(403, 'This login is not possible any more. Please contact us.'); const k = token();
  await q.all(`update members set status = 'Active', first_at = coalesce(first_at, now()), last_at = now() where id = $1`, [m.id]); await q.all('insert into member_sessions (token_hash, agency_id, account_id, member_id, host, agent) values ($1, $2, $3, $4, $5, $6)', [sha(k), s.at.agency, s.at.account, m.id, hostOf(r), String(r.headers['user-agent'] || '').slice(0, 200)]); setCookie(p, k);
}
const finish = async (r: FastifyRequest, p: FastifyReply, s: Spot, id: string) => await tx(s.scope, async q => {
  const x = await q.one('update member_codes set used_at = now() where id = $1 and used_at is null and known and expires_at > now() returning *', [id]); if (!x) return fail(400, 'This code is not right or too old', 'code');
  const contact = x.contact_id || (await personFor(q, s.at, { email: x.email, name: x.name || undefined, source: 'Customer portal' }))!; await enter(r, p, s, contact, q); return { url: await done(q, s.at, contact, x.want) || s.base };
});
export async function codeLogin(r: FastifyRequest, p: FastifyReply, s: Spot, b: any) {
  await limit('portal-code:' + r.ip, 40, 15); const i = b?.ticket, code = String(b?.code || '').replace(/\D/g, ''); if (!isId(i)) return fail(400, 'This code is not right or too old', 'code');
  const x = await tx(s.scope, q => q.one('update member_codes set tries = tries + 1 where id = $1 and used_at is null and expires_at > now() and tries < 6 returning id, code_hash', [i])); if (!x || !same(x.code_hash, sha(x.id + code))) return fail(400, 'This code is not right or too old', 'code');
  return await finish(r, p, s, x.id);
}
/** The link shows a page with a button first: programs that check emails open every link, and it may only be used once. */
export const linkOpen = (s: Spot, key: string) => tx(s.scope, async q => !!await q.one('select 1 from member_codes where link_hash = $1 and used_at is null and known and expires_at > now()', [sha(key)]));
export async function linkLogin(r: FastifyRequest, p: FastifyReply, s: Spot, key: string) { await limit('portal-code:' + r.ip, 40, 15); const x = await tx(s.scope, q => q.one('select id from member_codes where link_hash = $1', [sha(key)])); if (!x) return fail(400, 'This link was used or is too old. Ask for a new one.'); return await finish(r, p, s, x.id) }
export async function passLogin(r: FastifyRequest, p: FastifyReply, s: Spot, b: any) {
  const mail = email(b?.email), pw = String(b?.password || '').slice(0, 200); await limit('portal-pw:' + r.ip, 40, 15); await limit(`portal-pw:${s.at.account}:${mail}:${r.ip}`, 8, 15); await limit(`portal-pw:${s.at.account}:${mail}`, 60, 60);
  const x = await tx(s.scope, async q => { const k = (await confOf(q)).portal.login === 'both' ? await byMail(q, mail) : null; return k?.member && k.status !== 'Blocked' ? { id: k.id as string, hash: (await q.one('select hash from member_passwords where member_id = $1', [k.member]))?.hash as string | undefined } : null });
  const ok = await checkPassword(pw, x?.hash || dummyHash); if (!ok || !x?.hash) return fail(400, 'The email or the password is not right', 'password'); await tx(s.scope, q => enter(r, p, s, x.id, q)); return { url: s.base };
}
export async function leave(r: FastifyRequest, p: FastifyReply) { const m = await memberOf(r); if (m) await tx(m.scope, q => q.all('delete from member_sessions where token_hash = $1', [m.session])); setCookie(p, '') }
export const invite = async (q: Q, at: At, contact: string, why = '') => {
  const h = await homeOf(q, at), k = await q.one('select email, name from contacts where id = $1 and deleted_at is null', [contact]), w = (x: string) => t(h.lang, x); if (!k?.email) return fail(409, 'This contact has no email address'); const m = await enroll(q, at, contact); if (m.status === 'Blocked') return fail(409, 'This member is blocked');
  await q.all('update members set invited_at = now() where id = $1', [m.id]); const url = await portalLink(q, at, h);
  await deliver(q, at, 'mail', `invite:${m.id}:${Math.floor(Date.now() / 60000)}`, { to: k.email, from: h.name, reply: h.profile.email || undefined, subject: `${w('Your customer page at')} ${h.name}`, text: [`${w('Hello')} ${String(k.name).split(/\s+/)[0]},`, '', ...(why ? [why, ''] : []), w('You can see everything about you at one address. Log in with this email address and we send you a code.'), '', url, '', h.name].join('\n') });
};

/* ---- A look for the team, without a login. Nothing can be sent from it. ---- */
export const lookToken = (at: At, contact: string) => sign({ k: 'look', g: at.agency, c: at.account, m: contact }, 2 * 3600_000);
export const readLook = (s: string): { at: At; contact: string } | null => { try { const x = unsign(s); return x?.k === 'look' ? { at: { agency: x.g, account: x.c }, contact: x.m } : null } catch { return null } };

/* ---- What a customer may open ---- */
export const LIVE = `(a.status = 'Active' and (a.ends_at is null or a.ends_at > now()))`;
export const has = (q: Q, contact: string, by: { course?: string; group?: string }) => q.one(`select a.* from member_access a where a.contact_id = $1 and ${by.course ? 'a.course_id' : 'a.community_id'} = $2 and ${LIVE}`, [contact, by.course || by.group]);
/** Opens something for somebody. Whoever has it by hand keeps it. */
export const open = (q: Q, at: At, contact: string, by: { course?: string | null; group?: string | null }, source: 'Hand' | 'Free' | 'Reward' | 'Automation') => q.all('select member_open($1, $2, $3, $4, $5, $6)', [at.agency, at.account, contact, by.course || null, by.group || null, source]);
export const langIn = (r: FastifyRequest, or: string) => langOf(or);

/** Logins and codes that are over. */
export const sweep = () => tx({ scope: 'system' }, async q => { await q.all(`delete from member_codes where expires_at < now() - interval '1 day'`); await q.all('delete from member_sessions where expires_at < now()'); await q.all(`update member_access set status = 'Ended' where status = 'Active' and ends_at < now()`); await q.all(`update loyalty_codes set status = 'Expired' where status = 'Open' and ends_at < now()`) });
