// The check whether somebody is a robot: a puzzle that the browser solves by itself. Nobody outside is asked and nothing is remembered about the visitor. An agency can use Turnstile, hCaptcha or reCAPTCHA instead.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { config } from '../config.ts';
import { sign, unsign } from '../crypto.ts';
import { tx } from '../db.ts';
import { Fail, site } from '../http.ts';
import { out } from '../out.ts';
import { notice } from '../pages.ts';
import { langOf, t } from '../words.ts';
import { active, isBack, isKnown, refused, S, sends, solves, tally, under, type Captcha, type Mode } from './core.ts';
import { netOf } from './net.ts';

/** Turnstile: cloudflare-docs, turnstile/get-started. hCaptcha: github.com/hCaptcha/hcaptcha-wordpress-plugin (Main.php, API.php). reCAPTCHA v2: github.com/google/recaptcha (ReCaptcha.php, examples). */
export const CAPTCHAS = {
  turnstile: { name: 'Cloudflare Turnstile', script: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', verify: 'https://challenges.cloudflare.com/turnstile/v0/siteverify', csp: { 'script-src': 'https://challenges.cloudflare.com', 'frame-src': 'https://challenges.cloudflare.com' } },
  hcaptcha: { name: 'hCaptcha', script: 'https://js.hcaptcha.com/1/api.js?render=explicit', verify: 'https://api.hcaptcha.com/siteverify', csp: { 'script-src': 'https://hcaptcha.com https://*.hcaptcha.com', 'frame-src': 'https://hcaptcha.com https://*.hcaptcha.com', 'style-src': 'https://hcaptcha.com https://*.hcaptcha.com', 'connect-src': 'https://hcaptcha.com https://*.hcaptcha.com' } },
  recaptcha: { name: 'Google reCAPTCHA', script: 'https://www.google.com/recaptcha/api.js?render=explicit', verify: 'https://www.google.com/recaptcha/api/siteverify', csp: { 'script-src': 'https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/', 'frame-src': 'https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/' } },
} as const;

/** What the check protects. The first match counts. */
const GUARDED: [RegExp, string][] = [
  [/^\/api\/auth\/(login|forgot|signup)$/, 'login'], [/^\/api\/public\/(join|join\/confirm\/[^/]+|my\/[^/]+)$/, 'login'], [/^\/unlock\/(form\/)?[^/]+$/, 'login'], [/^\/partner\/([^/]+\/)?(login|join)$/, 'login'], [/^\/api\/public\/portal\/[^/]+\/(login|code|link|password)$/, 'login'],
  [/^\/api\/public\/(form\/[^/]+|page\/[^/]+\/\d+\/[^/]+)$/, 'form'], [/^\/api\/public\/chat\/[^/]+$/, 'chat'], [/^\/api\/public\/(book\/[^/]+|event\/[^/]+\/(book|wait)|menu\/[^/]+\/table|rent\/[^/]+|webinar\/[^/]+\/join)$/, 'booking'],
  [/^\/api\/public\/(shop\/[^/]+\/checkout|menu\/[^/]+\/order|pay\/[^/]+|order\/[^/]+\/\d+\/[^/]+)$/, 'shop'], [/^\/(r\/[^/]+|vr\/[^/]+|api\/public\/shop\/[^/]+\/review\/[^/]+)$/, 'review'], [/^\/api\/public\/portal\/(lessons\/[^/]+\/comments|groups\/[^/]+\/posts(\/[^/]+\/comments)?)$/, 'comment'], [/^\/api\/public\/(help\/[^/]+\/ask|check-in\/[^/]+|sign\/[^/]+|form\/[^/]+\/code)$/, 'form'], [/^\/api\/public\/(waiting|once|poll|meet)\/[^/]+$/, 'booking'],
  // Asked for again and again while somebody fills in a page. A person only waits when a code is tried or an email goes out.
  [/^\/api\/public\/(form\/[^/]+\/part|(shop|event|pay|menu)\/[^/]+\/quote)$/, 'light'], [/^\/(about|privacy\/[^/]+)$/, 'form'],
];
const path = (r: FastifyRequest) => r.url.split('?')[0]!;
export const guarded = (method: string, p: string) => method === 'POST' ? GUARDED.find(([re]) => re.test(p))?.[1] || '' : '';
/** How many zero bits the answer needs. One more doubles the work: 14 is a blink, 18 a second or two on an old phone. */
export const BITS = { easy: 14, odd: 16, attack: 18, most: 21 }; const LIFE = 10 * 60_000, PASS = 2 * 3600_000, LEAST = 700;
const agencyOf = (r: FastifyRequest) => { const s = (r as any).site; return s ? s.kind !== 'platform' ? s.agency.id as string : '' : S.hosts.get(String(r.headers.host || '').toLowerCase().replace(/:\d+$/, '')) || '' };
export const captchaOf = (agency: string): Captcha | undefined => S.captchas.get(agency);

/* A form can have a rule of its own. Kept for a moment so that a flood does not ask the database each time. */
const rules = new Map<string, { m: Mode | ''; to: number }>();
async function formRule(r: FastifyRequest): Promise<Mode | ''> {
  const m = /^\/api\/public\/form\/([a-z0-9-]{1,81})(\/(part|code))?$/i.exec(path(r)), a = agencyOf(r); if (!m || !a) return ''; const k = a + m[1]!.toLowerCase(), had = rules.get(k); if (had && had.to > Date.now()) return had.m;
  const x = await tx({ scope: 'agency', agency: a }, q => q.one(`select live->'after'->>'guard' as g from forms where slug = $1 and deleted_at is null`, [m[1]!.toLowerCase()])); if (rules.size > 5000) rules.clear(); const g = ['off', 'suspicious', 'always'].includes(x?.g) ? x!.g as Mode : ''; rules.set(k, { m: g, to: Date.now() + 20_000 }); return g;
}
export const forgetRules = () => rules.clear();
export const modeOf = (agency: string): Mode => S.agencies.get(agency)?.mode || S.set.mode;

const TOOLS = /^$|curl|wget|python|httpie|libwww|scrapy|go-http|java\/|okhttp|axios|node-fetch|undici|perl|ruby|php|headless|phantom|selenium|puppeteer|playwright|bot\b|spider|crawler|masscan|zgrab|nikto|sqlmap|nmap|semrush|ahrefs|mj12/i;
export const tool = (r: FastifyRequest) => TOOLS.test(String(r.headers['user-agent'] || ''));
/** Points for what a person with a browser does not do. Two are enough. Being wrong costs a person only a moment of computing. */
export function odd(r: FastifyRequest): number {
  let n = 0; const w = netOf(r.ip), mark = String(r.headers['x-shield'] || (r.body as any)?._shield || ''); if (mark !== '1') n += 2; if (tool(r)) n += 2; if (!r.headers['accept-language']) n++; if (refused.get(w) > 5) n++; if (sends.get(w) > 20) n += 2; if (r.headers['x-shield-trap'] === '1') n += 5; return n;
}
const key = (r: FastifyRequest) => createHash('sha256').update(`${String(r.headers.host).toLowerCase()}|${path(r)}`).digest('base64url').slice(0, 20);
const lang = (r: FastifyRequest) => langOf(/^[a-z]{2}/i.exec(String(r.headers['x-shield-lang'] || r.headers['accept-language'] || ''))?.[0].toLowerCase());
export const SAY = ['One moment. We check that you are not a robot.', 'Please confirm that you are not a robot.', 'The check could not be loaded. Turn off blockers for this page or try another browser.'];
/** A new puzzle for exactly this address. */
export function puzzle(r: FastifyRequest, bits: number, what = key(r)) {
  const more = Math.min(3, Math.floor(solves.get(netOf(r.ip)) / 8)), c = what === 'gate' ? undefined : captchaOf(agencyOf(r)), easy = c && !down(c), b = easy ? 8 : Math.min(BITS.most, bits + more), l = lang(r);
  return { token: sign({ k: what, b, j: randomBytes(9).toString('base64url'), ...(easy ? { c: c!.provider } : {}) }, LIFE), bits: b, wait: LEAST + 200, say: SAY.map(x => t(l, x)), ...(easy ? { captcha: { name: c!.provider, key: c!.key, src: CAPTCHAS[c!.provider].script } } : {}) };
}
const zeros = (h: Buffer) => { let n = 0; for (const x of h) { if (!x) { n += 8; continue } return n + Math.clz32(x) - 24 } return n };
/** Whether an answer is right, new, not too fast and for this address. Uses it up. */
export async function solved(r: FastifyRequest, given: unknown, what = key(r)): Promise<{ ok: boolean; bits: number }> {
  const no = { ok: false, bits: 0 }, m = /^([\w-]{20,600}\.[\w-]{20,80})\.(\d{1,12})$/.exec(String(given || '')); if (!m) return no; let d: any; try { d = unsign(m[1]!) } catch { return no } if (!d || d.k !== what || typeof d.j !== 'string') return no;
  if (Date.now() - (d.exp - LIFE) < LEAST || zeros(createHash('sha256').update(m[1] + ':' + m[2]).digest()) < d.b) return no;
  if (d.c && !await outside(r, d.c)) return no;
  const once = await tx({ scope: 'auth' }, q => q.one('insert into shield_used (id, until) values ($1, to_timestamp($2 / 1000.0)) on conflict do nothing returning 1 as ok', [d.j, d.exp])); if (!once) return no; solves.add(netOf(r.ip)); return { ok: true, bits: d.b };
}
/* The outside services. When one of them does not answer, our own puzzle takes over for a minute. */
const lost = new Map<string, number>(), down = (c: Captcha) => (lost.get(c.provider + c.key) || 0) > Date.now();
async function outside(r: FastifyRequest, provider: string) {
  const c = captchaOf(agencyOf(r)), v = String(r.headers['x-shield-captcha'] || (r.body as any)?._captcha || ''); if (!c || c.provider !== provider) return !c; if (!v || v.length > 8192) return false;
  try { const a = await out(CAPTCHAS[c.provider].verify, { form: { secret: c.secret, response: v, remoteip: r.ip, ...(c.provider === 'hcaptcha' ? { sitekey: c.key } : {}) }, ms: 6000 }); if (!a.ok || typeof a.json?.success !== 'boolean') throw 0; return a.json.success === true } catch { lost.set(c.provider + c.key, Date.now() + 60_000); return false }
}
/** Refuses with a puzzle. The small program on the page solves it and sends the same request again, so nobody notices. */
export class Puzzle extends Fail { shield: object; constructor(r: FastifyRequest, bits: number) { super(428, 'We could not check that you are not a robot. Reload the page and try again.'); this.shield = puzzle(r, bits) } }
/** For places that decide themselves, such as a login that somebody keeps guessing at. */
export async function must(r: FastifyRequest, bits: number) { if (!active()) return; const had = (r as any).shieldOk as number | undefined; if (had !== undefined && had >= Math.min(bits, BITS.most) - 3) return; const s = await solved(r, r.headers['x-shield'] || (r.body as any)?._shield); if (s.ok && (s.bits >= bits || captchaOf(agencyOf(r)))) return; tally(agencyOf(r), 'check', r.ip); throw new Puzzle(r, bits) }

const cookie = (r: FastifyRequest, k: string) => (r.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(k + '='))?.slice(k.length + 1) || '';
const cleared = (r: FastifyRequest) => { for (const v of [cookie(r, 'nx-ok'), String((r.query as any)?.nx_ok || '')]) if (v) try { if (unsign(v)?.h === String(r.headers.host).toLowerCase()) return true } catch {} return false };
/** Addresses that are not looked at by a person in a window of its own, or that the CRM itself needs. */
const NOGATE = /^\/(api|hooks|internal|healthz|js|css|fonts|a|media|s|o|c|u|prefs|pf|gm|w|sso|oauth|scim|v1|mcp|wp-|desktop|hoster|meta|timer|\.well-known)(\/|$)|^\/$|\.(xml|json|ics|vcf|png|jpg|svg|js|css|txt|webmanifest)$/;
async function gate(r: FastifyRequest, p: FastifyReply) {
  if (r.method !== 'GET' || isKnown(r) || !/text\/html/.test(String(r.headers.accept)) || NOGATE.test(path(r)) && !(path(r) === '/' && (r as any).site?.kind === 'pages') || cleared(r)) return false; const l = lang(r); tally(agencyOf(r), 'gate');
  p.status(503).header('retry-after', '30').header('cache-control', 'no-store').type('text/html; charset=utf-8').header('content-security-policy', "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors *").removeHeader('x-frame-options');
  void p.send(notice(l, 'One moment, please', '', `<p role="status" id="sd-say">${t(l, 'Many visitors are here right now. Your browser is doing a short check. This page then opens by itself.')}</p><noscript><p>${t(l, 'Turn on JavaScript in your browser to go on.')}</p></noscript><script type="application/json" id="sd-gate">${JSON.stringify(puzzle(r, BITS.attack - 1, 'gate')).replace(/</g, '\\u003c')}</script><script src="/js/shield-guard.js"></script>`)); return true;
}

export function checks(app: FastifyInstance) {
  app.addHook('onRequest', async (r, p) => { if (!active()) return; if (under(agencyOf(r)) || S.attack.size && !(r as any).site) { if (!(r as any).site && !NOGATE.test(path(r))) await site(r).catch(() => {}); if (under(agencyOf(r)) && await gate(r, p)) return p } });
  app.addHook('preValidation', async r => {
    if (!active() || isBack(r)) return; const kind = guarded(r.method, path(r)); if (!kind || isKnown(r) && kind !== 'login') return; if (!(r as any).site) await site(r).catch(() => {}); const a = agencyOf(r), mode = await formRule(r) || modeOf(a), hot = under(a), points = odd(r); sends.add(netOf(r.ip));
    if (mode === 'off' && !hot) return; const b = r.body as any, light = kind === 'light' && !(path(r).endsWith('/part') ? b?.mail : b?.code || b?.gift); if (!hot && (mode === 'suspicious' || light) && points < 2) return;
    const need = r.headers['x-shield-trap'] === '1' || (r.body as any)?.contact_url ? BITS.most : hot ? BITS.attack : points >= 2 ? BITS.odd : BITS.easy, given = r.headers['x-shield'] || (r.body as any)?._shield;
    const s = await solved(r, given); if (s.ok && (captchaOf(a) || s.bits >= need - 2)) { (r as any).shieldOk = s.bits; tally(a, 'solved'); return } tally(a, 'check', r.ip); throw new Puzzle(r, need);
  });
  // The small program goes into every public page, and the chosen outside service gets its door in the security rules of the page.
  app.addHook('onSend', async (r, p, body) => {
    if (!active() || !/text\/html/.test(String(p.getHeader('content-type')))) return body; const csp = String(p.getHeader('content-security-policy') || ''); if (!/script-src[^;]*'self'/.test(csp)) return body;
    const c = captchaOf(agencyOf(r)); if (c) p.header('content-security-policy', widen(csp, CAPTCHAS[c.provider].csp)); if (typeof body !== 'string' || body.includes('shield-guard.js') || !body.includes('</head>')) return body; return body.replace('</head>', '<script src="/js/shield-guard.js"></script></head>');
  });
  /** For forms that the browser sends by itself: they need the answer before they go. */
  app.get('/api/public/shield/new', async r => { await site(r); const to = String((r.query as any).for || ''); if (!active() || !guarded('POST', to) || modeOf(agencyOf(r)) === 'off' && !under(agencyOf(r))) return {}; return { shield: puzzle(r, under(agencyOf(r)) ? BITS.attack : BITS.odd, createHash('sha256').update(`${String(r.headers.host).toLowerCase()}|${to}`).digest('base64url').slice(0, 20)) } });
  app.post('/api/public/shield/pass', async (r, p) => {
    await site(r); const s = await solved(r, (r.body as any)?.answer, 'gate'); if (!s.ok) throw new Fail(400, 'We could not check that you are not a robot. Reload the page and try again.'); tally(agencyOf(r), 'solved'); const v = sign({ h: String(r.headers.host).toLowerCase() }, PASS);
    p.header('set-cookie', `nx-ok=${v}; Path=/; HttpOnly; Max-Age=${PASS / 1000}; ${config.https ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax'}`); return { pass: v };
  });
}
export const widen = (csp: string, more: Record<string, string>) => { const l = csp.split(/;\s*/).filter(Boolean); for (const [k, v] of Object.entries(more)) { const i = l.findIndex(x => x.startsWith(k + ' ')); if (i >= 0) l[i] = l[i]!.replace(/ 'none'$/, '') + ' ' + v; else l.push(`${k} ${k === 'frame-src' ? "'self' " : ''}${v}`) } return l.join('; ') };
