// The first thing that every request meets: how much one address, one login and one customer's website may ask for, who is shut out for a while, and what happened. Everything here is in memory; the database only hears about it now and then.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { baseHost, config, urlFor } from '../config.ts';
import { pool, tx, type Q } from '../db.ts';
import { canMail, mail } from '../mail.ts';
import { open, unsign } from '../crypto.ts';
import { bossesOf, ownersOf } from '../agencies/guard.ts';
import { lanes, load, type Lane } from './pool.ts';
import { NO_EDGE, netOf, nets, setEdge, shared, tidyNet, wideOf, type Edge, type Nets } from './net.ts';

const SYS = { scope: 'system' } as const;
/** SHIELD=off in .env turns all of this off, for the day when it gets in the way. The automated tests turn it on where they need it. */
export const active = () => config.test ? process.env.TEST_SHIELD === 'on' : process.env.SHIELD !== 'off';

export type Mode = 'off' | 'suspicious' | 'always';
export type Captcha = { provider: 'turnstile' | 'hcaptcha' | 'recaptcha'; key: string; secret: string };
export type Settings = { mode: Mode; auto: boolean; bans: boolean; spam: boolean; rate: number; edge: Edge };
export const DEFAULTS: Settings = { mode: 'suspicious', auto: true, bans: true, spam: true, rate: 60, edge: NO_EDGE };
export const settingsOf = async (q: Q): Promise<Settings> => { const v = (await q.one(`select value from settings where key = 'shield'`))?.value || {}; let secret = ''; try { if (v.edge?.secret) secret = open(v.edge.secret, 'shield-edge') } catch {} return { ...DEFAULTS, ...v, edge: { ...NO_EDGE, ...v.edge, secret } } };

/** Budgets: how much fits in, and how much comes back every second. A visitor who opens a page with thirty pictures spends about ten. */
export const RULES = {
  file: { most: 12_000, back: 300 }, hook: { most: 6000, back: 200 }, ip: { most: 900, back: 25 }, login: { most: 900, back: 15 }, host: { most: 4000, back: 200 }, door: { most: 4, back: 1 / 30 }, look: { most: 20, back: 1 / 3 },
  /** At the same time. */ flying: { ip: 80, login: 60, host: 200, all: 500 }, sockets: 250,
  /** Refusals in a minute after which somebody who does not listen is shut out. */ stubborn: 200, /** Points for trap addresses in ten minutes. */ trap: 3, /** Wrong logins in 15 minutes. */ logins: 25,
  /** Seconds. The third time and every time after it: a day. */ ban: [600, 3 * 3600, 24 * 3600], calm: 600_000,
};
type Rule = { most: number; back: number };
class Buckets {
  m = new Map<string, { n: number; at: number }>();
  /** Takes from the budget. Returns 0 when it was enough, otherwise after how many seconds it will be. */
  take(k: string, r: Rule, cost: number, times = 1) { const now = Date.now(), b = this.m.get(k) || { n: r.most * times, at: now }; b.n = Math.min(r.most * times, b.n + (now - b.at) / 1000 * r.back * times); b.at = now; if (!this.m.has(k)) { if (this.m.size > 150_000) this.m.delete(this.m.keys().next().value!); this.m.set(k, b) } if (b.n >= cost) { b.n -= cost; return 0 } return Math.max(1, Math.ceil((cost - b.n) / (r.back * times))) }
  tidy() { const old = Date.now() - 120_000; for (const [k, b] of this.m) if (b.at < old) this.m.delete(k) }
}
const budgets = new Buckets(), flying = new Map<string, number>(); let inside = 0;
const fly = (k: string, n: number) => { const v = (flying.get(k) || 0) + n; if (v > 0) flying.set(k, v); else flying.delete(k) };
/** Counts within a window: refusals, trap addresses, wrong logins, forms sent. */
export class Recent {
  m = new Map<string, { n: number; to: number }>(); ms: number; constructor(ms: number) { this.ms = ms }
  add(k: string, n = 1) { const now = Date.now(); let x = this.m.get(k); if (!x || x.to < now) { if (this.m.size > 100_000) this.m.delete(this.m.keys().next().value!); this.m.set(k, x = { n: 0, to: now + this.ms }) } x.n = Math.max(0, x.n + n); return x.n }
  get(k: string) { const x = this.m.get(k); return x && x.to >= Date.now() ? x.n : 0 }
  tidy() { const now = Date.now(); for (const [k, x] of this.m) if (x.to < now) this.m.delete(k) }
}
export const refused = new Recent(60_000), traps = new Recent(600_000), wrongs = new Recent(900_000), sends = new Recent(600_000), solves = new Recent(600_000);

/* What is known: settings, shut out addresses, exceptions, attacks. Read again every few seconds, so that several programs beside each other know the same. */
type Ban = { until: number; reason: string; level: number; auto: boolean };
export const S = { set: DEFAULTS as Settings, bans: new Map<string, Ban>(), banNets: nets([]) as Nets, allow: nets([]) as Nets, allowOf: new Map<string, Nets>(), owners: new Set<string>(), agencies: new Map<string, Partial<Settings>>(), captchas: new Map<string, Captcha>(), attack: new Map<string, { until: number; auto: boolean; since: number }>(), hosts: new Map<string, string>() };
let deep = 0;
export async function refresh(all = true) {
  const x = await tx(SYS, async q => ({
    bans: await q.all(`select value, until, note, level, auto from blocked where kind = 'IP address' and (until is null or until > now()) order by created_at desc limit 50000`), attack: await q.all('select agency_id, until, auto, since from shield_state where until > now()'),
    ...(all ? { set: await settingsOf(q), allow: await q.all('select agency_id, net::text as net from shield_allow'), owners: await q.all('select shield_owners() as ip'), agencies: await q.all(`select agency_id, value from agency_opts where key = 'shield'`), keys: await q.all(`select id, agency_id, provider, client_id, secret_enc from app_keys where provider in ('turnstile', 'hcaptcha', 'recaptcha')`) } : {}),
  }));
  const bans = new Map<string, Ban>(), wide: string[] = []; for (const b of x.bans) { if (/\/(?!64$)/.test(b.value)) wide.push(b.value); else bans.set(netOf(b.value.replace(/\/64$/, '')), { until: b.until ? +new Date(b.until) : Infinity, reason: b.note || '', level: b.level, auto: b.auto }) } S.bans = bans; S.banNets = nets(wide);
  S.attack = new Map(x.attack.map(a => [a.agency_id || '', { until: +new Date(a.until), auto: a.auto, since: +new Date(a.since) }]));
  if ('set' in x) {
    S.set = x.set!; setEdge(S.set.edge); S.allow = nets(x.allow!.filter(a => !a.agency_id).map(a => a.net)); const by = new Map<string, string[]>(); for (const a of x.allow!) if (a.agency_id) (by.get(a.agency_id) || by.set(a.agency_id, []).get(a.agency_id)!).push(a.net); S.allowOf = new Map([...by].map(([k, l]) => [k, nets(l)]));
    S.owners = new Set(x.owners!.map(o => netOf(o.ip))); S.agencies = new Map(x.agencies!.map(a => [a.agency_id, a.value]));
    const c = new Map<string, Captcha>(); for (const k of x.keys!) try { c.set(k.agency_id || '', { provider: k.provider, key: k.client_id, secret: open(k.secret_enc, 'app:' + k.id) }) } catch {} S.captchas = c;
  }
}

/* What happened, by customer and hour. */
export const KINDS = { slow: 'Asked too often', ban: 'Shut out', trap: 'Looked for weak spots', login: 'Wrong logins', check: 'Had to show they are no robot', solved: 'Showed it', gate: 'Check page shown', spam: 'Held back as spam' } as const;
export type Kind = keyof typeof KINDS;
const counts = new Map<string, number>(), tops = new Map<string, number>(); let logins: { agency: string; email: string; ip: string; agent: string }[] = [];
export const tally = (agency: string, kind: Kind, ip = '') => { const k = agency + '|' + kind; counts.set(k, (counts.get(k) || 0) + 1); if (ip && kind !== 'solved' && kind !== 'check' && tops.size < 20_000) { const t = agency + '|' + ip; tops.set(t, (tops.get(t) || 0) + 1) } };
export const wrongLogin = (agency: string, email: string, ip: string, agent: string) => { tally(agency, 'login', ip); if (logins.length < 200) logins.push({ agency, email: /^[^\s@]+@[^\s@]+$/.test(email) ? email.slice(0, 254) : '', ip, agent: agent.slice(0, 200) }) };
export async function flush() {
  if (!counts.size && !logins.length) return; const c = [...counts], t = [...tops].sort((a, b) => b[1] - a[1]).slice(0, 100), l = logins; counts.clear(); tops.clear(); logins = [];
  await tx(SYS, async q => {
    const have = new Set((await q.all('select id from agencies')).map(x => x.id)), of = (k: string) => { const a = k.split('|')[0]!; return have.has(a) ? a : null };
    await q.all(`insert into shield_hours (agency_id, hour, kind, n) select a, date_trunc('hour', now()), k, sum(n) from unnest($1::uuid[], $2::text[], $3::bigint[]) x(a, k, n) group by 1, 3 on conflict (agency_id, hour, kind) do update set n = shield_hours.n + excluded.n`, [c.map(x => of(x[0])), c.map(x => x[0].split('|')[1]), c.map(x => x[1])]);
    if (t.length) await q.all(`insert into shield_tops (agency_id, day, ip, n) select a, current_date, i, sum(n) from unnest($1::uuid[], $2::text[], $3::bigint[]) x(a, i, n) group by 1, 3 on conflict (agency_id, day, ip) do update set n = shield_tops.n + excluded.n`, [t.map(x => of(x[0])), t.map(x => x[0].split('|')[1]), t.map(x => x[1])]);
    if (l.length) await q.all('insert into shield_logins (agency_id, email, ip, agent) select * from unnest($1::uuid[], $2::text[], $3::text[], $4::text[])', [l.map(x => have.has(x.agency) ? x.agency : null), l.map(x => x.email), l.map(x => x.ip), l.map(x => x.agent)]);
  });
}

/* Shutting out */
const free = (ip: string, agency: string) => S.allow.has(ip) || !!S.allowOf.get(agency)?.has(ip);
/** For minutes, the second time within a week for hours, then for a day. Never a place where an owner of the platform is logged in, and never a proxy that many share. */
export async function ban(ip: string, reason: string, agency = '') {
  const k = netOf(ip); if (!S.set.bans || shared(ip) || S.owners.has(k) || free(ip, agency) || (S.bans.get(k)?.until || 0) > Date.now()) return false;
  S.bans.set(k, { until: Date.now() + RULES.ban[0]! * 1000, reason, level: 1, auto: true }); // at once, before the database knows
  const r = await tx(SYS, q => q.one(`insert into blocked (kind, value, note, who, until, auto, level, hits, agency_id) values ('IP address', $1, $2, 'System', now() + ($3::int[])[1] * interval '1 second', true, 1, 1, (select id from agencies where id = $4))
    on conflict (kind, value) do update set note = excluded.note, agency_id = excluded.agency_id, hits = blocked.hits + 1, created_at = now(), level = case when blocked.until > now() - interval '7 days' then least(blocked.level + 1, 3) else 1 end, until = now() + ($3::int[])[case when blocked.until > now() - interval '7 days' then least(blocked.level + 1, 3) else 1 end] * interval '1 second' where blocked.auto returning until, level`, [k, reason, RULES.ban, agency || null]));
  if (r) S.bans.set(k, { until: +new Date(r.until), reason, level: r.level, auto: true }); return true;
}
export const banned = (ip: string): Ban | null => { const b = S.bans.get(netOf(ip)); if (b && b.until > Date.now()) return b; return S.banNets.has(ip) ? { until: Infinity, reason: '', level: 0, auto: false } : null };

/* Who is logged in. Learned from answers that only a login gets, so the database is not asked for it. */
const known = new Map<string, number>(), KEEP = 2 * 3600_000, fp = (s: string) => createHash('sha256').update(s).digest('base64url').slice(0, 22), COOKIE = /(?:^|;\s*)(?:__Host-)?nexus=([\w-]{20,})/;
const pass = (r: FastifyRequest) => { const a = String(r.headers.authorization || ''); if (a.length > 12) return { id: 'k' + fp(a), cookie: '' }; const c = COOKIE.exec(String(r.headers.cookie || ''))?.[1]; return c ? { id: 's' + fp(c + '|' + r.headers.host), cookie: c } : null };
const ONLY = /^\/(api\/(accounts|agency|platform|me)(\/|\?|$)|api\/v1\/|v1\/|scim\/v2\/|mcp(\?|$))/;
/** A held message that somebody of the team lets through comes back in with a sign of ours. Only that sign counts: the header alone, or another signed text such as a puzzle, says nothing. */
export const isBack = (r: FastifyRequest) => { const v = r.headers['x-shield-back']; if (!v) return false; try { const d = unsign(String(v)); return typeof d?.back === 'string' && d.back.length === 36 } catch { return false } };
export const isKnown = (r: FastifyRequest) => !!(r as any).shieldLane?.known;

/* What a request is */
const FILE = /^\/((js|css|fonts|media|vendor)\/(?!$)[^?]*\.[a-z0-9]+|index\.html|ag-[\w-]+\.(js|html)|favicon\.ico|app-icon\.(png|svg)|app\.webmanifest)(\?|$)/i, PICTURE = /^\/(a|media|pf|gm|o|timer|w\/video)\//, HOOK = /^\/hooks\//, FREE = /^\/(healthz|internal\/)/;
export const classOf = (method: string, url: string): 'free' | 'hook' | 'file' | 'picture' | 'read' | 'send' => FREE.test(url) ? 'free' : HOOK.test(url) ? 'hook' : method === 'GET' || method === 'HEAD' ? FILE.test(url) ? 'file' : PICTURE.test(url) ? 'picture' : 'read' : 'send';
/** Logins and public forms cost the server far more than showing something. */
const DEAR = /^\/api\/(auth\/(login|setup|signup|forgot|totp|accept|reset|passkey)|public\/(form|page|book|event|menu|shop|pay|order|rent|join|portal\/[^/]+\/(login|link|code|password)))/;
const costOf = (c: ReturnType<typeof classOf>, url: string) => c === 'picture' ? .25 : c === 'send' ? DEAR.test(url) ? 5 : 1.5 : 1;
/** Nothing of this program lives there. Only programs that look for weak spots ask for them. */
const TRAPS: [RegExp, number][] = [[/^\/(\.(env|git|aws|ssh|svn|htpasswd|vscode)|(phpmyadmin|pma|adminer|myadmin)(\/|\.|$)|(vendor\/phpunit|cgi-bin|boaform|actuator|solr|hnap1|_ignition|geoserver|owa\/auth|autodiscover)|(config|wp-config|info|phpinfo|shell|eval-stdin|setup-config)\.(php|bak|old|txt|json|ya?ml)|(id_rsa|dump\.sql|backup\.(sql|zip)))/i, 2], [/^\/([^?]*\/)?(wp-login\.php|xmlrpc\.php|wp-admin(\/|$)|wlwmanifest\.xml|administrator(\/|$))/i, 1], [/(\.\.\/|%2e%2e|\/etc\/passwd|<script|union(\+|%20)select|\$\{jndi:)/i, 2]];
export const trapOf = (url: string) => TRAPS.find(([re]) => re.test(url))?.[1] || 0;

const plain = (p: FastifyReply, r: FastifyRequest, status: number, after: number, title: string, text: string) => {
  p.status(status).header('retry-after', String(after)).header('x-content-type-options', 'nosniff').header('cache-control', 'no-store'); if (!/text\/html/.test(String(r.headers.accept)) || r.url.startsWith('/api/')) return p.send({ error: text });
  return p.header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors *").type('text/html; charset=utf-8').send(`<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>body{font:17px/1.6 Arial,sans-serif;background:#f1f3f9;color:#161a2b;display:grid;place-items:center;min-height:90vh;padding:20px}main{max-width:460px;background:#fff;border-radius:16px;padding:34px}h1{font-size:25px;margin:0 0 10px}</style><main><h1>${title}</h1><p>${text}</p></main></html>`);
};
const span = (s: number) => s < 120 ? `${s} seconds` : s < 7200 ? `${Math.ceil(s / 60)} minutes` : `${Math.ceil(s / 3600)} hours`;

/* Attack or not: measured every five seconds. */
const asked = new Map<string, { n: number; no: number; ips: Set<string> }>(), hot = new Map<string, number>(); export const TICK = 5000;
const see = (h: string, no: boolean, who: string) => { let x = asked.get(h); if (!x) { if (asked.size > 5000) return; asked.set(h, x = { n: 0, no: 0, ips: new Set() }) } x.n++; if (no) x.no++; if (x.ips.size < 5000) x.ips.add(who) };
export const under = (agency: string) => { const now = Date.now(), a = S.attack.get(''), b = agency ? S.attack.get(agency) : undefined; return (a?.until || 0) > now || (b?.until || 0) > now };
/** Turns the mode on (or keeps it on). A person's choice stays until a person ends it. */
export async function attack(agency: string, o: { auto: boolean; ms: number; rate?: number }) {
  const was = S.attack.get(agency), until = Date.now() + o.ms; if (was && !was.auto && was.until > Date.now() && o.auto) return; S.attack.set(agency, { until, auto: o.auto, since: was?.since || Date.now() });
  const x = await tx(SYS, async q => { const old = await q.one('select until > now() as on, auto from shield_state where agency_id is not distinct from $1::uuid for update', [agency || null]); if (old?.on && !old.auto && o.auto) return null;
    await q.all(`insert into shield_state (agency_id, until, auto, rate) values ($1, to_timestamp($2 / 1000.0), $3, $4) on conflict (agency_id) do update set since = case when shield_state.until > now() then shield_state.since else now() end, until = excluded.until, auto = excluded.auto, rate = greatest(excluded.rate, case when shield_state.until > now() then shield_state.rate else 0 end)`, [agency || null, until, o.auto, o.rate || 0]); if (!o.auto || old?.on) return null; const name = agency ? (await q.one('select name from agencies where id = $1', [agency]))?.name as string : ''; return { name, to: [...new Set([...agency ? await bossesOf(q, agency) : [], ...await ownersOf(q)])], ok: !!(await q.one(`update shield_state set told_at = now() where agency_id is not distinct from $1::uuid and (told_at is null or told_at < now() - interval '1 hour') returning 1`, [agency || null])) } });
  if (x?.ok && canMailNow()) for (const to of x.to) void mail(to, x.name ? `Protection turned itself on: ${x.name}` : 'Protection turned itself on', `Far more requests than usual are coming in${x.name ? ` at the addresses of ${x.name}` : ''}: about ${o.rate} every second.\n\nVisitors now see a short check page first, which a normal browser passes by itself. It ends by itself when it has been quiet for ten minutes. You do not have to do anything.\n\nYou can look at it here: ${urlFor(baseHost!)}/#p-shield`);
}
const canMailNow = () => canMail() || config.test;
export async function calm(agency: string) { S.attack.delete(agency); hot.delete(agency); await tx(SYS, q => q.all('update shield_state set until = now() where agency_id is not distinct from $1::uuid', [agency || null])) }
export async function measure(sec = TICK / 1000) {
  const l = [...asked]; asked.clear(); const by = new Map<string, { n: number; no: number; ips: number }>(); let n = 0, no = 0, many = 0; for (const [h, x] of l) { const a = S.hosts.get(h) || ''; const o = by.get(a) || { n: 0, no: 0, ips: 0 }; o.n += x.n; o.no += x.no; o.ips += x.ips.size; by.set(a, o); many += x.ips.size }
  // What one customer gets stays with that customer: the whole platform only counts those who are not over their own limit.
  for (const [a, x] of by) if (!a || (x.n / sec <= S.set.rate && !under(a))) { n += x.n; no += x.no }
  const busy = load(), bad = (x: { n: number; no: number }, limit: number) => x.n / sec > limit && (x.no > x.n * .2 || busy.waiting > 50), test = async (a: string, x: { n: number; no: number }, limit: number) => { const was = S.attack.get(a), on = (was?.until || 0) > Date.now(), over = on ? x.n / sec > limit / 2 && x.no > 0 : bad(x, limit), k = over ? (hot.get(a) || 0) + 1 : 0; hot.set(a, k); if (over && (on || k >= 2) && (on ? was!.auto && was!.until < Date.now() + RULES.calm - 60_000 : true)) await attack(a, { auto: true, ms: RULES.calm, rate: Math.round(x.n / sec) }) };
  if (S.set.auto) await test('', { n, no }, S.set.rate * 4); for (const [a, x] of by) if (a && (S.agencies.get(a)?.auto ?? S.set.auto)) await test(a, x, S.set.rate); for (const k of hot.keys()) if (!by.has(k) && k) hot.delete(k); deep = n / sec;
}
export const now = () => ({ rate: Math.round(deep), inside, ...load() });

/** A request whose body comes in drop by drop would keep a place for hours. */
const slow = new Set<{ r: FastifyRequest; at: number }>();
export const sweep = (ms = Date.now()) => { for (const x of slow) { const raw = x.r.raw; if (raw.complete || raw.destroyed) { slow.delete(x); continue } const sec = (ms - x.at) / 1000, got = (raw.socket?.bytesRead || 0) - ((x as any).from || 0); if (sec > 20 && got < sec * 500) { slow.delete(x); raw.destroy() } } };

export function shieldFirst(app: FastifyInstance) {
  // Nothing may hold a connection for ever: no lock, no forgotten work. How long one question may take is set in tx(): 10 seconds for visitors, 2 minutes for people who are logged in, no end for work of the program itself.
  pool.options.options += ' -c lock_timeout=15000 -c idle_in_transaction_session_timeout=120000'; pool.options.connectionTimeoutMillis = 15_000;
  const s = app.server; s.headersTimeout = 20_000; s.requestTimeout = 0; s.keepAliveTimeout = 75_000; s.maxHeadersCount = 100; s.maxConnections = 10_000; s.maxRequestsPerSocket = 0;
  const per = new Map<string, number>(); s.on('connection', c => { const ip = netOf(String(c.remoteAddress || '').replace(/^::ffff:/, '')); if (!active() || shared(ip)) return; const n = (per.get(ip) || 0) + 1; if (n > RULES.sockets) return void c.destroy(); per.set(ip, n); c.on('close', () => { const m = (per.get(ip) || 1) - 1; if (m) per.set(ip, m); else per.delete(ip) }) });

  app.addHook('onRequest', (r, p, done) => {
    const ip = r.ip, who = netOf(ip), host = String(r.headers.host || '').toLowerCase().replace(/:\d+$/, ''), url = r.url, cls = classOf(r.method, url), agency = S.hosts.get(host) || '', mine = S.hosts.has(host) || host === baseHost ? host : '?', me = pass(r), on = active(), logged = !!me && (known.get(me.id) || 0) > Date.now();
    const lane: Lane = { who: logged ? me!.id : who, host: agency || mine, known: logged || cls === 'free' || cls === 'hook', held: 0 }; (r as any).shieldLane = lane; const go = () => lanes.run(lane, done);
    if (!on || cls === 'free') return go();
    const kind = cls === 'hook' ? 'hook' : cls === 'file' ? 'file' : logged ? 'login' : 'ip', open_ = free(ip, agency), many = shared(ip) ? 20 : 1;
    const no = (why: 'slow' | 'ban' | 'trap', after: number) => { tally(agency, why, who); if (!logged) see(mine, true, who); if (why === 'slow' && !logged && !open_ && cls !== 'hook' && refused.add(who) > RULES.stubborn) { refused.m.delete(who); void ban(ip, 'Kept asking far too often', agency).catch(() => {}) } const t = span(after); return void (why === 'ban' ? plain(p, r, 403, after, 'Not possible at the moment', `Too much came from your internet connection, so it has to wait. Try again in ${t}.`) : why === 'trap' ? plain(p, r, 404, 1, 'Not found', 'Not found') : plain(p, r, 429, after, 'One moment', `That was too much at once. Try again in ${t}.`)) };
    /** Asks the database whether this is a real login. Only when it matters, and only a few times for each address. */
    const person = (yes: () => void, not: () => void) => { if (!me?.cookie || budgets.take('ask' + who, { most: 60, back: 1 }, 1) || budgets.take('ask', { most: 400, back: 100 }, 1)) return not(); void tx({ scope: 'auth' }, q => q.one('select shield_session($1, $2) as ok', [createHash('sha256').update(me.cookie).digest(), host])).then(x => { if (!x?.ok) return not(); known.set(me.id, Date.now() + KEEP); lane.known = true; lane.who = me.id; yes() }, not) };
    const rest = () => {
      if (cls !== 'hook' && !logged && !open_) { const t = trapOf(url); if (t) { if (traps.add(who, t) >= RULES.trap) { traps.m.delete(who); void ban(ip, 'Looked for weak spots', agency).catch(() => {}) } return no('trap', 1) } }
      const cost = cls === 'file' ? 1 : costOf(cls, url); let wait = 0;
      if (!open_) { wait = budgets.take(kind + (logged ? me!.id : who), RULES[kind], cost, many); if (!wait && kind === 'ip' && wideOf(ip)) wait = budgets.take('wide' + wideOf(ip), RULES.ip, cost, 8) }
      if (wait) return no('slow', wait);
      // The address of this customer is full of strangers. Somebody who is logged in there still gets through.
      if (kind === 'ip' && (wait = budgets.take('host' + (agency || mine), RULES.host, cost))) return person(() => fly_(cost), () => no('slow', wait)); fly_(cost);
    };
    const fly_ = (cost: number) => {
      if (kind !== 'file' && cls !== 'hook') { const a = 'i' + lane.who, b = 'h' + lane.host, F = RULES.flying, w = cost < 1 ? cost : 1; if ((flying.get(a) || 0) + w > (logged ? F.login : F.ip) * many || (!lane.known && ((flying.get(b) || 0) + w > F.host || inside + w > F.all))) return no('slow', 2); fly(a, w); const guest = !lane.known; if (guest) { fly(b, w); inside += w } let over = false; const end = () => { if (over) return; over = true; fly(a, -w); if (guest) { fly(b, -w); inside -= w } }; p.raw.once('finish', end); p.raw.once('close', end) }
      if (!lane.known && kind === 'ip') see(mine, false, who); if (r.headers['content-length'] !== '0' && !['GET', 'HEAD'].includes(r.method)) slow.add(Object.assign({ r, at: Date.now() }, { from: r.raw.socket?.bytesRead || 0 })); go();
    };
    const b = cls === 'hook' || open_ ? null : banned(ip); if (!b || (logged && b.auto)) return rest(); const left = Math.max(1, Math.min(86_400, Math.ceil((b.until - Date.now()) / 1000)));
    // Whoever is logged in stays in. The login itself stays open too, a few tries at a time, so that a wrong ban never keeps somebody out of their own system.
    if (cls === 'file' || url === '/') return budgets.take('file' + who, RULES.file, 1) ? no('ban', left) : go(); if (/^\/api\/(boot|auth\/(login|totp|logout|passkey(\/start)?))(\?|$)/.test(url) && !budgets.take(r.method === 'GET' ? 'look' + who : 'door' + who, r.method === 'GET' ? RULES.look : RULES.door, 1)) { (r as any).shieldIn = true; return go() }
    if (b.auto) return person(go, () => no('ban', left)); no('ban', left);
  });
  // Reading the body happens outside of the request's own line, so it has to be put back into it.
  app.addHook('preValidation', (r, _p, done) => { const l = (r as any).shieldLane as Lane | undefined; if (l) lanes.run(l, done); else done() });
  app.addHook('onResponse', async (r, p) => {
    if (!active()) return; const url = r.url, s = (r as any).site, host = String(r.headers.host || '').toLowerCase().replace(/:\d+$/, ''); if (s && s.kind !== 'platform' && !S.hosts.has(host)) { if (S.hosts.size > 20_000) S.hosts.clear(); S.hosts.set(host, s.agency.id) }
    if (p.statusCode < 400 && ONLY.test(url)) { const m = pass(r); if (m) { if (known.size > 100_000) known.clear(); known.set(m.id, Date.now() + (m.cookie ? KEEP : KEEP * 6)) } }
    if (/^\/api\/auth\/logout/.test(url)) { const m = pass(r); if (m) known.delete(m.id) }
    // Wrong logins of every kind. People who get it right make up for others behind the same address, such as an office on a Monday morning.
    if (r.method === 'POST' && /^\/(api\/(auth\/(login|totp|passkey|accept)|public\/portal\/[^/]+\/(login|code))|partner\/([^/]+\/)?login)(\?|$)/.test(url)) { const w = netOf(r.ip); if ([400, 401].includes(p.statusCode)) { const a = s && s.kind !== 'platform' ? s.agency.id : ''; wrongLogin(a, String((r.body as any)?.email || ''), r.ip, String(r.headers['user-agent'] || '')); if (wrongs.add(w) >= RULES.logins && !isKnown(r)) { wrongs.m.delete(w); await ban(r.ip, 'Too many wrong logins', a).catch(() => {}) } } else if (p.statusCode < 300) { wrongs.add(w, -5); sends.add(w, -1); if (/auth\/(login|totp|passkey)/.test(url) && (r as any).shieldIn && S.bans.get(w)?.auto) await letIn(w) } }
  });
  const every = (ms: number, f: () => unknown) => { const t = setInterval(() => { Promise.resolve().then(f).catch(e => console.error('shield:', (e as Error).message)) }, ms); t.unref(); return t }; let timers: NodeJS.Timeout[] = [];
  app.addHook('onReady', async () => { if (active()) await refresh().catch(e => console.error('shield:', e.message)) });
  app.addHook('onListen', async () => { let n = 0; if (active()) timers = [every(TICK, async () => { sweep(); await measure(); await refresh(n++ % 3 === 0) }), every(15_000, flush), every(30_000, () => { budgets.tidy(); for (const x of [refused, traps, wrongs, sends, solves]) x.tidy(); const t = Date.now(); for (const [k, v] of known) if (v < t) known.delete(k) })] });
  app.addHook('onClose', async () => { for (const t of timers) clearInterval(t); if (active()) await flush().catch(() => {}) });
}
/** Takes an address off the list, and forgets what it did. */
export async function letIn(net: string) { S.bans.delete(net); await tx(SYS, q => q.all(`delete from blocked where kind = 'IP address' and value = $1 and auto`, [net])); for (const x of [refused, traps, wrongs]) x.m.delete(net) }
/** Only for tests: starts from nothing. */
export const forget = () => { budgets.m.clear(); flying.clear(); inside = 0; known.clear(); asked.clear(); hot.clear(); for (const x of [refused, traps, wrongs, sends, solves]) x.m.clear(); S.bans.clear(); S.attack.clear() };
