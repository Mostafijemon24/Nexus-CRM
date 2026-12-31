// Shared request plumbing: which agency an address belongs to, who is signed in, and what they may do.
import type { FastifyRequest, FastifyReply } from 'fastify';
import { baseHost, config } from './config.ts';
import { tx, type Q, type Scope } from './db.ts';
import { sha } from './crypto.ts';
import { guard, missing, standing, type Access } from './pay/access.ts';
import { locked } from './pay/licence.ts';
import { hipaaOf, isExport, mayExport, watch, type Hipaa } from './law/hipaa.ts';

export class Fail extends Error { status: number; field?: string; constructor(status: number, message: string, field?: string) { super(message); this.status = status; this.field = field } }
/** Asks for two-step login. The screen shows the set-up in place of an error. */
export const askTwo = (why: string): never => { throw Object.assign(new Fail(403, why), { code: 'two' }) };
export const fail = (status: number, message: string, field?: string): never => { throw new Fail(status, message, field) };

export type Agency = { id: string; name: string; slug: string; custom_domain: string | null; domain_ok: boolean; brand: any; status: string };
export type Site = { kind: 'platform' } | { kind: 'agency'; agency: Agency } | { kind: 'pages'; agency: Agency; account: string; home: string | null };
export type Me = { id: string; email: string; name: string; is_platform: boolean; lang: string; session: string; step: string };
export type AccountAccess = { agency: Agency; account: { id: string; name: string; timezone: string; profile: any }; admin: boolean; onlyMine: boolean; me: Me };

export const RESERVED = new Set(['www', 'app', 'api', 'admin', 'mail', 'smtp', 'imap', 'ftp', 'status', 'static', 'cdn', 'assets', 'support', 'help', 'login', 'account', 'billing', 'platform', 'ns1', 'ns2', 'dev', 'test', 'video', 'turn']);
export const hostOf = (r: FastifyRequest) => String(r.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');

const AG = 'id, name, slug, custom_domain, domain_ok, brand, status';
export async function findSite(host: string): Promise<Site | null> {
  if (host === baseHost) return { kind: 'platform' };
  const slug = host.endsWith('.' + baseHost) ? host.slice(0, -baseHost.length - 1) : null;
  const agency = await tx({ scope: 'auth' }, q => slug ? q.one<Agency>(`select ${AG} from agencies where slug = $1 or id = (select agency_id from old_hosts where slug = $1 and until > now())`, [slug]) : q.one<Agency>(`select ${AG} from agencies where custom_domain = $1 and domain_ok`, [host]));
  if (agency || slug) return agency ? { kind: 'agency', agency } : null;
  // A web address of a client. It shows their pages and nothing of the CRM.
  return await tx({ scope: 'auth' }, async q => { const d = await q.one('select agency_id, account_id, home_id from page_domains where host = $1 and ok', [host]), a = d && await q.one<Agency>(`select ${AG} from agencies where id = $1`, [d.agency_id]); return a ? { kind: 'pages' as const, agency: a, account: d.account_id as string, home: d.home_id as string | null } : null });
}
export const agencyHost = (a: Pick<Agency, 'slug' | 'custom_domain' | 'domain_ok'>) => a.custom_domain && a.domain_ok ? a.custom_domain : `${a.slug}.${baseHost}`;
export const site = async (r: FastifyRequest) => ((r as any).site ??= await findSite(hostOf(r))) as Site || fail(404, 'There is nothing at this address');

export const COOKIE = config.https ? '__Host-nexus' : 'nexus';
const cookie = (r: FastifyRequest) => (r.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
export const setCookie = (p: FastifyReply, v: string, days = 30) => p.header('set-cookie', `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${v ? days * 86400 : 0}${config.https ? '; Secure' : ''}`);

export async function session(r: FastifyRequest): Promise<Me | null> {
  const t = cookie(r); if (!t) return null;
  return await tx({ scope: 'auth' }, async q => {
    const m = await q.one<Me & { old: boolean; quiet: boolean; gone: number; idle: number | null }>(`select u.id, u.email, u.name, u.is_platform, u.lang, s.id as session, s.step, s.seen_at < now() - interval '5 minutes' as old, s.active_at < now() - interval '1 minute' as quiet, extract(epoch from now() - s.active_at)::float8 / 60 as gone, case when s.active_at < now() - interval '90 seconds' then lw_idle(u.id) end as idle from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.host = $2 and s.expires_at > now()`, [sha(t), hostOf(r)]);
    // Nobody did anything for as long as an account with health data allows. Requests that the page makes by itself do not count.
    if (m?.idle && m.gone >= m.idle) { await q.all('delete from sessions where id = $1', [m.session]); return null } if (m?.quiet && r.headers['x-idle'] !== '1' && !/event-stream/.test(String(r.headers.accept))) await q.all('update sessions set active_at = now() where id = $1', [m.session]);
    if (m?.old) await q.all('update sessions set seen_at = now() where id = $1', [m.session]);
    return m || null;
  });
}
export const me = async (r: FastifyRequest): Promise<Me> => { const m = await session(r); return m && m.step === 'ok' ? m : fail(401, 'Please log in') };

/** A bought copy whose licence is not confirmed any more: everything can be read, nothing can be changed. */
export const licensed = async (r: FastifyRequest) => { if (r.method !== 'GET' && await locked()) fail(402, 'The licence of this system could not be confirmed. Ask the owner of the system.') };
export async function platform(r: FastifyRequest) {
  const s = await site(r), m = await me(r);
  if (s.kind !== 'platform' || !m.is_platform) fail(403, 'You do not have access to this');
  if ((await tx({ scope: 'auth' }, q => q.one('select lg_two($1, $2) as x', [m.id, m.session])))?.x) askTwo('This system asks everyone for two-step login. Turn it on under My profile.');
  return { me: m, scope: { scope: 'platform' } as Scope };
}
type Gate = 'two' | 'ip' | 'sso' | null;
/** Login rules that the agency set under Company. */
const gate = (g: Gate, r: FastifyRequest) => { if (g === 'sso') fail(403, 'Log in with the single sign-on of your company to open this'); if (g === 'two') askTwo('Your agency asks everyone for two-step login. Turn it on under My profile.'); if (g) fail(403, `Your agency allows access only from certain places. Your address is ${r.ip}.`) };
/** role: owner or admin manage the agency. Staff may only list and open the sub-accounts they were added to. */
export async function agency(r: FastifyRequest, staffToo = false) {
  const s = await site(r), m = await me(r); if (s.kind !== 'agency') return fail(404, 'There is nothing at this address');
  if (s.agency.status !== 'Active') fail(403, 'This agency is suspended');
  const x = await tx({ scope: 'auth' }, q => q.one<{ role: string; gate: Gate }>('select role, lw_gate(agency_id, user_id, $3, $4, null) as gate from memberships where user_id = $1 and agency_id = $2 and account_id is null', [m.id, s.agency.id, r.ip, m.session]));
  if (!x || (x.role === 'staff' && !staffToo)) return fail(403, 'You do not have access to this');
  gate(x.gate, r); if (!/^\/api\/agency\/billing/.test(r.url)) { const p = await tx({ scope: 'auth' }, async q => (await q.one('select plan_of($1, null) as p', [s.agency.id]))?.p as Access); if (standing(p) === 'off' && r.method !== 'GET') fail(402, 'Your agency is paused because a payment is missing. Your data is safe.'); if (standing(p) === 'read' && r.method !== 'GET') fail(402, 'You can look at everything, but not change it, until the open bill is paid') }
  (r as any).lwMe = { agency: s.agency.id, user: m.id, who: m.name }; await licensed(r); return { me: m, agency: s.agency, role: x.role, scope: { scope: 'agency', agency: s.agency.id } as Scope };
}
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isId = (s: unknown): s is string => typeof s === 'string' && UUID.test(s);
/** JSON that is packed thousands of times breaks whatever walks through it. Nothing of ours is nearly this deep. */
export const tooDeep = (v: unknown, max = 200) => { let l = [v]; for (let n = 0; l.length; n++) { if (n > max) return true; const next: unknown[] = []; for (const x of l) if (x && typeof x === 'object') for (const y of Object.values(x)) if (y && typeof y === 'object') next.push(y); l = next } return false };
/** A word from a request as a key of one of our lists. Words that every object knows, like constructor, are not in it. */
export const own = <T>(o: Record<string, T>, k: unknown): T | undefined => Object.hasOwn(o, String(k)) ? o[String(k)] : undefined;
export const id = (s: unknown) => isId(s) ? s : fail(404, 'Not found');

export async function account(r: FastifyRequest, need: 'any' | 'admin' = 'any') {
  const s = await site(r), m = await me(r), acc = id((r.params as any).acc); if (s.kind !== 'agency') return fail(404, 'There is nothing at this address');
  if (s.agency.status !== 'Active') fail(403, 'This agency is suspended');
  const f = await tx({ scope: 'auth' }, async q => {
    const a = await q.one('select id, name, timezone, profile, status from accounts where id = $1 and agency_id = $2', [acc, s.agency.id]);
    return a && { a, gate: (await q.one('select lw_gate($1, $2, $3, $4, $5) as x', [s.agency.id, m.id, r.ip, m.session, acc]))!.x as Gate, plan: (await q.one('select plan_of($1, $2) as mine, plan_of($1, null) as above', [s.agency.id, acc]))! as { mine: Access; above: Access }, ms: await q.all<{ account_id: string | null; role: string; only_assigned: boolean }>('select account_id, role, only_assigned from memberships where user_id = $1 and agency_id = $2 and (account_id is null or account_id = $3)', [m.id, s.agency.id, acc]) };
  });
  const top = f?.ms.some((x: any) => !x.account_id && x.role !== 'staff'), own = f?.ms.find((x: any) => x.account_id);
  if (!f || (!top && !own)) return fail(404, 'Not found'); // the same answer whether it is missing or not yours
  gate(f.gate, r); if (f.a.status !== 'Active' && !top) fail(403, 'This account is suspended');
  guard(r.method, r.url.split('?')[0]!, f.plan.mine, f.plan.above, !!top); await licensed(r);
  const admin = !!top || own!.role === 'admin'; if (need === 'admin' && !admin) fail(403, 'Only an admin of this account can do this');
  const h = await tx({ scope: 'auth' }, q => hipaaOf(q, acc)), help = h && !admin && own!.only_assigned ? await tx({ scope: 'account', agency: s.agency.id, account: acc }, q => q.one('select reason from lw_emergencies where id = lw_emergency($1, $2)', [acc, m.id])) : null;
  if (h) { const x = isExport(r); if (x) { const no = await tx({ scope: 'account', agency: s.agency.id, account: acc }, q => mayExport(q, h, acc, m.id, admin, !!top)); if (no) fail(403, no) } watch(r, { agency: s.agency.id, account: acc, user: m.id, who: m.name, reason: help?.reason || null, export: x }) }
  return { me: m, agency: s.agency, account: f.a, admin, top: !!top, hipaa: h as Hipaa | null, onlyMine: !admin && !!own?.only_assigned && !help, scope: { scope: 'account', agency: s.agency.id, account: acc, user: m.id } as Scope };
}

export const audit = (q: Q, r: FastifyRequest | null, who: { id?: string; name: string } | null, action: string, item = '', at: { agency?: string; account?: string } = {}) =>
  q.all('insert into audit_log (agency_id, account_id, user_id, who, action, item, ip) values ($1, $2, $3, $4, $5, $6, $7)', [at.agency || null, at.account || null, who?.id || null, who?.name || 'System', action, String(item ?? "").slice(0, 200), r?.ip || null]);

/** Counts tries for a key and refuses when there were too many. */
export async function limit(key: string, max: number, minutes: number) {
  await tx({ scope: 'auth' }, async q => {
    await q.all('select pg_advisory_xact_lock(hashtext($1))', [key]);
    const n = (await q.one(`select count(*)::int n from attempts where key = $1 and at > now() - $2 * interval '1 minute'`, [key, minutes])).n;
    if (n >= max) fail(429, 'Too many tries. Wait a few minutes and try again.');
    await q.all('insert into attempts (key) values ($1)', [key]);
  });
}
/** `field` is the key in the form, when it is not the same as the words in the message. */
/** A web address in a name. Our emails greet people by name, so a stranger could send advertising to anybody that way. */
export const linky = (s: string) => /https?:|www\.|\/\/|[\p{L}\d-]\.[a-z]{2,}\/|\[[^\]]*\]\(/iu.test(s);
export const text = (v: unknown, name: string, max = 200, min = 1, field = name) => { const s = typeof v === 'string' ? v.trim() : ''; if (s.length < min) fail(400, `Enter ${name}`, field); if (s.length > max) fail(400, 'This text is too long', field); if (name === 'your name' && linky(s)) fail(400, 'Write your name without a web address', field); return s };
export const maybe = (v: unknown, name: string, max = 200) => { const s = typeof v === 'string' ? v.trim() : ''; if (s.length > max) fail(400, 'This text is too long', name); return s || null };
export const email = (v: unknown, name = 'email') => { const s = text(v, name, 254).toLowerCase(); return /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(s) ? s : fail(400, 'Enter a full email address', name) };
export const oneOf = <T extends string>(v: unknown, list: readonly T[], name: string): T => list.includes(v as T) ? v as T : fail(400, `Choose ${name}`, name);
export const zone = (v: unknown) => { try { new Intl.DateTimeFormat('en', { timeZone: String(v) }); return String(v) } catch { return fail(400, 'Choose a time zone', 'timezone') } };
