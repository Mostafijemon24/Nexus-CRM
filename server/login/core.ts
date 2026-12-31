// Around the login: which browser somebody knows, limits that an attacker cannot use against the real person, and news about a login.
import { attempt } from '../shield/login.ts';
import { randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config, urlFor } from '../config.ts';
import { hashPassword, sha, token } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { audit, hostOf, limit, site } from '../http.ts';
import { canMail, mail } from '../mail.ts';
import { langOf, moment, t } from '../words.ts';

const AUTH = { scope: 'auth' } as const, MARK = config.https ? '__Host-nexusid' : 'nexusid';
/** A mark that stays in the browser after logging out. It opens nothing. It only says "somebody logged in here before". */
const markOf = (r: FastifyRequest) => (r.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(MARK + '='))?.slice(MARK.length + 1) || '';
/** A mark counts for one person only: the number of the person is part of the key. */
const keyOf = (mark: string, user: string) => sha(`device:${user}:${mark}`);
/** IPv4 by its first two parts, IPv6 by its first 32 bits: a phone or a home line changes its address, but seldom this. The same as in db/041_login.sql. */
const netOf = async (q: Q, ip: string) => Buffer.from((await q.one(`select host(network(set_masklen($1::inet, case family($1::inet) when 4 then 16 else 32 end))) as n`, [ip]))!.n as string);
const knows = async (q: Q, r: FastifyRequest, who: { mail: string } | { id: string }) => { const m = markOf(r); if (!/^[\w-]{43}$/.test(m)) return null; const u = 'id' in who ? who : await q.one('select id from users where email = $1', [who.mail]); return u && await q.one(`select 1 from lg_seen where user_id = $1 and kind = 'device' and key = $2`, [u.id, keyOf(m, u.id)]) ? keyOf(m, u.id).toString('hex').slice(0, 32) : null };

/** Counts one try at a password. A browser that this person used before has its own count, so that nobody can lock them out by guessing from elsewhere. */
export async function tries(r: FastifyRequest, address: string) { await limit('login-ip:' + r.ip, 40, 15); await attempt(r, address) }
/** The same for the code of the second step, and for asking for a new password. */
export async function codeTries(r: FastifyRequest, user: string) { const own = await tx(AUTH, q => knows(q, r, { id: user })); await limit(own ? 'totp-own:' + own : 'totp:' + user, 8, 15) }
export async function askTries(r: FastifyRequest, address: string) { const own = await tx(AUTH, q => knows(q, r, { mail: address })); if (own) return await limit('forgot-own:' + own, 4, 60); await limit('forgot:' + r.ip, 10, 60); await limit('forgot:' + address, 4, 60) }

/** After a login that is complete: remembers browser and network, and tells the person when one of them is new. Nothing is said at the very first login. */
export async function arrived(q: Q, r: FastifyRequest, p: FastifyReply, user: string) {
  let m = markOf(r); if (!/^[\w-]{43}$/.test(m)) m = token(); const net = await netOf(q, r.ip), first = !await q.one('select 1 from lg_seen where user_id = $1 limit 1', [user]);
  const fresh = async (kind: string, key: Buffer) => (await q.one(`insert into lg_seen (user_id, kind, key) values ($1, $2, $3) on conflict (user_id, kind, key) do update set last_at = now() returning xmax = 0 as made`, [user, kind, key]))!.made as boolean;
  const device = await fresh('device', keyOf(m, user)), place = await fresh('net', net); p.header('set-cookie', `${MARK}=${m}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${400 * 86400}${config.https ? '; Secure' : ''}`);
  if (!first && (device || place)) alarm(r, [user], 'login', device ? 'new browser' : 'new place');
}

export type Kind = 'login' | 'password' | 'two_off' | 'passkey' | 'key' | 'admin' | 'support' | 'keys';
type Who = string[] | { agency: string; account?: string | null; and?: string };
const SAYS: Record<Kind, [string, string]> = {
  login: ['A new login to your account', 'Somebody logged in with your email address, from a browser or a place that we have not seen before.'], password: ['Your password was changed', 'The password of your login was changed.'],
  two_off: ['Two-step login was turned off', 'Two-step login was turned off for your login.'], passkey: ['A passkey was added', 'A new passkey was added to your login. It opens your account without a password.'],
  key: ['A new API key was made', 'Somebody on your team made a key with which another program can work with your data.'], admin: ['There is a new admin', 'Somebody on your team can now manage everything there.'],
  support: ['Somebody can now work in the logins of your team', 'An owner gave a person of your agency the right to support access.'],
  keys: ['Check these keys', 'Somebody got their login back, and before that another person may have used it. These keys for other programs were made with it, and they still work. Delete the ones that you do not know.'] };
/** Says something about a login, by email and in the program. It goes out with the answer, so only when the work was done. */
export function alarm(r: FastifyRequest, who: Who, kind: Kind, item = '', ref: string | null = null) { ((r as any).lgNews ||= []).push({ who, kind, item: item.slice(0, 400), ref }) }
export async function sayAll(r: FastifyRequest, p: FastifyReply) {
  const l = (r as any).lgNews as { who: Who; kind: Kind; item: string; ref: string | null }[] | undefined; if (!l || p.statusCode >= 400) return; (r as any).lgNews = undefined; const s = await site(r), host = hostOf(r), agent = String(r.headers['user-agent'] || '').slice(0, 300), brand = s.kind === 'agency' ? s.agency.brand || {} : {}, from = s.kind === 'agency' ? { from: brand.sender || s.agency.name, replyTo: brand.support || undefined } : undefined;
  for (const x of l) { const go = await tx(AUTH, async q => {
    // The owners of the agency, or the admins of the sub-account, and always the person who did it.
    const ids = Array.isArray(x.who) ? x.who : [...new Set([...(await q.all(x.who.account ? `select user_id from memberships where agency_id = $1 and account_id = $2 and role = 'admin'` : `select user_id from memberships where agency_id = $1 and account_id is null and role = 'owner'`, x.who.account ? [x.who.agency, x.who.account] : [x.who.agency])).map(m => m.user_id as string), ...(x.who.and ? [x.who.and] : [])])];
    const out: { to: string; lang: string; link: string }[] = []; for (const u of await q.all('select id, email, lang from users where id = any($1)', [ids])) { const k = token(); await q.all('insert into lg_events (user_id, kind, item, host, ip, agent, ref, link) values ($1, $2, $3, $4, $5, $6, $7, $8)', [u.id, x.kind, x.item, host, r.ip, agent, x.ref, sha('event:' + k)]); out.push({ to: u.email, lang: langOf(u.lang), link: `${urlFor(host)}/#notme/${k}` }) } return out });
    if (canMail() || config.test) for (const m of go) { const [a, b] = SAYS[x.kind], w = (s: string) => t(m.lang, s); void mail(m.to, w(a), [w(b), [x.item && x.kind !== 'login' ? x.item : '', `${w('When')}: ${moment(new Date(), 'UTC', m.lang)}`, ...(x.kind === 'keys' ? [] : [`${w('Address')}: ${r.ip}`, `${w('Browser')}: ${browserOf(agent)}`])].filter(Boolean).join('\n'), x.kind === 'keys' ? '' : `${w('Was it you? Then there is nothing to do. If not, open this link. It ends all your logins, and you choose a new password.')}\n${m.link}`].filter(Boolean).join('\n\n'), from) }
  }
}
export const browserOf = (a: string) => { const b = /Edg\//.test(a) ? 'Edge' : /OPR\//.test(a) ? 'Opera' : /Firefox\//.test(a) ? 'Firefox' : /Chrome\//.test(a) ? 'Chrome' : /Safari\//.test(a) ? 'Safari' : 'Unknown', o = /iPhone|iPad/.test(a) ? 'iOS' : /Android/.test(a) ? 'Android' : /Windows/.test(a) ? 'Windows' : /Mac OS/.test(a) ? 'macOS' : /Linux/.test(a) ? 'Linux' : ''; return o ? `${b}, ${o}` : b };

/** Takes a login away from whoever has it: password, second step, passkeys and sessions. The person gets it back with an email. */
export async function strip(q: Q, user: string, at: FastifyRequest | string, since: Date | null = null) {
  await q.all(`update user_secrets set password_hash = $2, totp_on = false, totp_enc = null, totp_last = 0, recovery_hashes = '{}' where user_id = $1`, [user, await hashPassword(randomBytes(32).toString('base64url'))]);
  for (const x of ['sessions', 'lw_passkeys', 'lg_seen', 'lg_old', 'lw_idents']) await q.all(`delete from ${x} where user_id = $1`, [user]);
  await q.all('select lg_taken($1)', [user]); // the private address of the calendar, and calendars outside that get a copy of every booking
  await tellKeys(q, user, at, since);
}
/** Keys for other programs that were made with this login go on working, because the business may need them. The owners of the agency hear which ones,
 * and each one stands in the audit log. at: the request, or the address of the program when somebody works on the server itself. since: only what is newer. */
export async function tellKeys(q: Q, user: string, at: FastifyRequest | string, since: Date | null = null) {
  const l = await q.all('select * from lg_keys($1, $2)', [user, since]); if (!l.length) return; const name = (await q.one('select name from users where id = $1', [user]))!.name as string;
  for (const k of l) await audit(q, typeof at === 'string' ? null : at, { id: user, name }, 'Got the login back. This key was made before', `${k.what}: ${k.name} ${k.hint}`, { agency: k.agency, account: k.account || undefined });
  for (const agency of new Set(l.map(k => k.agency as string))) {
    const a = l.filter(k => k.agency === agency), s = a.slice(0, 4).map(k => `${k.name.slice(0, 30)} ${k.hint}${k.place ? ` (${k.place.slice(0, 20)})` : ''}`).join(', '), item = `${name.slice(0, 30)}: ${s}${a.length > 4 ? `, +${a.length - 4}` : ''}`;
    if (typeof at !== 'string') alarm(at, { agency }, 'keys', item);
    else await q.all(`insert into lg_events (user_id, kind, item, host) select distinct user_id, 'keys', $2, $3 from memberships where agency_id = $1 and account_id is null and role = 'owner'`, [agency, item, at]);
  }
}
/** The company that owns the domain of an address vouches for a person who has a login here already, but never showed that the address is theirs.
 * Whoever made that login could be somebody else, waiting for exactly this. So the old ways in stop working. */
export async function vouched(q: Q, r: FastifyRequest, user: string) { if ((await q.one('select proven_at from users where id = $1', [user]))?.proven_at) return; await strip(q, user, r); await q.all('update users set proven_at = now() where id = $1', [user]); alarm(r, [user], 'password') }
