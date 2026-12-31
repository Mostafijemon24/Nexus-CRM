// What all public pages of the shop, the blog, webinars, events and restaurants have in common: finding them, the frame around them, and who is writing.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { urlFor } from '../config.ts';
import { sign, unsign } from '../crypto.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { esc } from '../draw.ts';
import { locale, rtl, type At } from '../fill.ts';
import { email, fail, Fail, isId, maybe, text } from '../http.ts';
import { notice } from '../pages.ts';
import { lookOf, say, type Look } from '../pay/pages.ts';
import { show } from '../pay/money.ts';
import { active, html, missing, placeOf } from '../routes/public.ts';
import { personFor } from '../talk.ts';

export { esc, html, missing, say, show };
export const SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const slugOf = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
/** An address that is still free. taken: asks whether somebody has it. */
export async function freeSlug(wish: unknown, name: string, taken: (s: string) => Promise<unknown>, own?: string | null) {
  const w = String(wish ?? '').trim().toLowerCase(); if (w) { if (!SLUG.test(w)) fail(400, 'Use small letters, numbers and dashes', 'slug'); if (w !== own && await taken(w)) fail(409, 'This address is already used', 'slug'); return w }
  if (own) return own; const b = slugOf(name) || 'page'; for (let i = 0; i < 60; i++) { const s = i ? `${b}-${i < 40 ? i + 1 : Math.random().toString(36).slice(2, 8)}` : b; if (!await taken(s)) return s } return fail(409, 'This address is already used', 'slug');
}
export const PIC = /^\/a\/[0-9a-f-]{36}$/, picOf = (v: unknown) => PIC.test(String(v || '')) ? String(v) : null;
export const COLOR = /^#[0-9a-f]{6}$/i, lookIn = (b: any) => ({ color: COLOR.test(b?.color || '') ? b.color : '', logo: picOf(b?.logo) || '', pic: picOf(b?.pic) || '', title: maybe(b?.title, 'title', 120) || '', text: maybe(b?.text, 'text', 400) || '', foot: maybe(b?.foot, 'foot', 600) || '' });
export const webUrl = (v: unknown, name: string) => { const s = maybe(v, name, 500); if (!s) return null; try { const u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); if (/^https?:$/.test(u.protocol) && u.hostname.includes('.')) return u.href } catch {} return fail(400, 'Enter a full web address', name) };
export const num = (v: unknown, name: string, field: string, min: number, max: number, or?: number | null): any => { if (v === '' || v === null || v === undefined) return or !== undefined ? or : fail(400, `Enter ${name}`, field); const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : fail(400, `Enter ${name}`, field) };
export const cents = (v: unknown, name: string, field: string, or?: number | null) => num(v, name, field, 0, 1e12, or);
export const when = (v: unknown, name: string, field: string) => { const d = new Date(String(v || '')); return v && !isNaN(+d) && +d > 0 && +d < 4e12 ? d : fail(400, `Enter ${name}`, field) };

export type Place = { at: At; scope: Scope; id: string; row: any; own: boolean; look: boolean };
export type Table = 'sh_stores' | 'sh_blogs' | 'sh_webinars' | 'sh_events' | 'sh_places';
const cookies = (r: FastifyRequest) => Object.fromEntries((r.headers.cookie || '').split(/;\s*/).map(c => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)]));
export const cookie = (r: FastifyRequest, k: string) => cookies(r)[k] || '';
export const lookKey = (id: string) => sign({ k: 'sh-look', i: id }, 8 * 3600_000);
/** Finds what an address stands for, on the address of the agency or on the client's own. With the key of a preview also what is not public yet. */
export async function find(r: FastifyRequest, table: Table, slug: string, on = 'is_on'): Promise<Place> {
  const s = await placeOf(r); if (!SLUG.test(slug)) return fail(404, 'Not found');
  const x = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one(`select id, account_id, ${on} as open from ${table} where slug = $1 and deleted_at is null and ($2::uuid is null or account_id = $2)`, [slug, s.kind === 'pages' ? s.account : null])); if (!x) return fail(404, 'Not found');
  const key = String((r.query as any)?.look || cookie(r, 'sh-look')); let look = false; try { const u = key ? unsign(key) : null; look = u?.k === 'sh-look' && u.i === x.id } catch {} if (!x.open && !look) return fail(404, 'Not found');
  const at = { agency: s.agency.id, account: x.account_id as string }; await active(at); const scope: Scope = { scope: 'account', ...at }; return { at, scope, id: x.id, row: await tx(scope, q => q.one(`select * from ${table} where id = $1`, [x.id])), own: s.kind === 'pages', look };
}
/** Runs a public page. What is not there gives a friendly page instead of an error. */
export const open = async (r: FastifyRequest, p: FastifyReply, f: () => Promise<unknown>) => { try { const k = (r.query as any)?.look; if (k && typeof k === 'string' && /^[\w.~-]{20,600}$/.test(k)) p.header('set-cookie', `sh-look=${k}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600`); return await f() } catch (e) { if (e instanceof Fail && e.status === 404) return missing(p); if (e instanceof Fail) return html(p, notice('en', 'This did not work', e.message), e.status); throw e } };
/** The address that search engines should know: the client's own when there is one. */
export const homeUrl = async (q: Q, h: { base: string }) => { const d = await q.one('select host from page_domains where ok order by created_at limit 1'); return d ? urlFor(d.host) : h.base };
export async function lookFor(q: Q, at: At, look: any, lang?: string): Promise<Look> { const l = await lookOf(q, at, lang); return { ...l, color: COLOR.test(look?.color || '') ? look.color : l.color, logo: picOf(look?.logo) || l.logo } }

const ink = (c: string) => parseInt(c.slice(1, 3), 16) * .299 + parseInt(c.slice(3, 5), 16) * .587 + parseInt(c.slice(5, 7), 16) * .114 > 150 ? '#0b0e18' : '#fff';
export type Doc = { title: string; /** Exactly this title, without the name of the business. */ full?: string | null; about?: string | null; image?: string | null; url?: string; index?: boolean; ld?: object; nav?: string; name?: string; home?: string; foot?: string; cls?: string; body: string; look?: boolean; head?: string; test?: boolean };
/** One page. Links, pictures and texts in body are already safe. */
export function doc(l: Look, base: string, o: Doc) {
  const c = COLOR.test(l.color) ? l.color : '#2f5bff', p = l.h.profile, w = say(l.lang), title = o.full || `${o.title} · ${o.name || l.h.name}`, abs = (x: string) => base + x, foot = [p.legal || l.h.name, p.address, [p.city, p.country].filter(Boolean).join(', '), p.phone, p.email].filter(Boolean);
  return `<!DOCTYPE html><html lang="${esc(locale(l.lang).split('-u-')[0])}"${rtl(l.lang) ? ' dir="rtl"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${o.about ? `<meta name="description" content="${esc(o.about.slice(0, 300))}">` : ''}${o.index && !o.look ? '' : '<meta name="robots" content="noindex">'}${o.url ? `<link rel="canonical" href="${esc(abs(o.url))}"><meta property="og:url" content="${esc(abs(o.url))}">` : ''}<meta property="og:title" content="${esc(o.full || o.title)}">${o.about ? `<meta property="og:description" content="${esc(o.about.slice(0, 300))}">` : ''}${o.image ? `<meta property="og:image" content="${esc(abs(o.image))}"><meta name="twitter:card" content="summary_large_image">` : ''}${o.head || ''}${o.ld ? `<script type="application/ld+json">${JSON.stringify(o.ld).replace(/</g, '\\u003c')}</script>` : ''}<link rel="stylesheet" href="/css/fonts.css"><link rel="stylesheet" href="/css/pay.css"><link rel="stylesheet" href="/css/shop-open.css"><script src="/js/pay.js" defer></script><script src="/js/shop-open.js" defer></script><style>:root{--c:${c};--on:${ink(c)}}</style></head><body class="so ${o.cls || ''}">${o.test ? `<div class="test">${esc(w('Test mode: no real money moves here.'))}</div>` : ''}${o.look ? `<div class="test">${esc(w('Preview. Only you can see this page.'))}</div>` : ''}<header class="so-top"><div class="so-in"><a class="so-name" href="${esc(o.home || '#')}">${l.logo ? `<img src="${esc(l.logo)}" alt="${esc(o.name || l.h.name)}">` : `<b>${esc(o.name || l.h.name)}</b>`}</a>${o.nav || ''}</div></header><main class="so-in so-main">${o.body}</main><footer class="so-foot"><div class="so-in">${o.foot ? `<p>${lines(o.foot)}</p>` : ''}<address>${foot.map(esc).join('<br>')}</address></div></footer></body></html>`;
}
export const lines = (s: unknown) => esc(String(s ?? '')).replace(/\n/g, '<br>');
export const paras = (s: unknown) => String(s ?? '').split(/\n\s*\n/).filter(x => x.trim()).map(x => `<p>${lines(x.trim())}</p>`).join('');
export const form = (api: string, inner: string, button: string, cls = '') => `<form data-api="${esc(api)}" class="pay ${cls}" novalidate>${inner}<p class="bad" role="alert" hidden></p><button class="go">${esc(button)}</button></form>`;
export const input = (label: string, name: string, o: { type?: string; need?: boolean; v?: string; auto?: string; area?: boolean; hint?: string; min?: number; max?: number; mode?: string } = {}) => `<label class="f"><span>${esc(label)}</span>${o.area ? `<textarea name="${name}" rows="3" maxlength="${o.max || 2000}"${o.need ? ' required' : ''}>${esc(o.v || '')}</textarea>` : `<input name="${name}" type="${o.type || 'text'}"${o.need ? ' required' : ''} value="${esc(o.v || '')}"${o.auto ? ` autocomplete="${o.auto}"` : ''}${o.mode ? ` inputmode="${o.mode}"` : ''}${o.min !== undefined ? ` min="${o.min}"` : ''}${o.max !== undefined ? o.type === 'number' ? ` max="${o.max}"` : ` maxlength="${o.max}"` : ''}>`}${o.hint ? `<small>${esc(o.hint)}</small>` : ''}</label>`;
export const select = (label: string, name: string, list: [string, string][], v = '', attr = '') => `<label class="f"><span>${esc(label)}</span><select name="${name}" ${attr}>${list.map(([a, b]) => `<option value="${esc(a)}"${a === v ? ' selected' : ''}>${esc(b)}</option>`).join('')}</select></label>`;
export const ways = (w: (s: string) => string, list: string[], site?: string | null) => { const l: [string, string][] = [...list.map((x): [string, string] => [x, x === 'Stripe' ? w('Card and more') : 'PayPal']), ...(site ? [['site', site] as [string, string]] : [])]; return l.length > 1 ? `<fieldset class="ways"><legend>${esc(w('How do you want to pay?'))}</legend>${l.map(([v, n], i) => `<label><input type="radio" name="provider" value="${v}"${i ? '' : ' checked'}><span>${esc(n)}</span></label>`).join('')}</fieldset>` : l.length ? `<input type="hidden" name="provider" value="${l[0]![0]}">` : '' };
/** The field that people never see. Programs that fill in everything give themselves away. */
export const trap = '<input name="website" tabindex="-1" autocomplete="off" aria-hidden="true" class="so-trap">';
export type Who = { name: string; email: string | null; phone: string | null };
export const whoIn = (b: any, o: { phone?: boolean; email?: boolean } = {}): Who => { const name = text(b?.name, 'your name', 160, 1, 'name'), mail = o.email === false && !String(b?.email || '').trim() ? null : email(b?.email), phone = maybe(b?.phone, 'phone', 40); if (o.phone && String(phone || '').replace(/\D/g, '').length < 6) fail(400, 'Enter a full phone number', 'phone'); return { name, email: mail, phone } };
/** The contact of a visitor. What is already known about somebody is only added to, never replaced. */
export async function contactFor(q: Q, at: At, w: Who, source: string) {
  const id = await personFor(q, at, { email: w.email || undefined, phone: w.phone || undefined, name: w.name, source }); if (!id) return null;
  await q.all(`update contacts set phone = coalesce(phone, $2), email = case when exists (select 1 from members z where z.contact_id = contacts.id) then email else coalesce(email, $3) end, name = case when name = email or name = phone then $4 else name end, updated_at = now() where id = $1 and (phone is null or email is null or name = email or name = phone)`, [id, w.phone, w.email, w.name]); return id;
}
export const ids = (v: unknown, max = 200) => (Array.isArray(v) ? v : []).filter(isId).slice(0, max) as string[];
/** Star characters for the eye, with words for people who listen. */
export const stars = (w: (s: string) => string, n: number) => `<span class="so-stars" role="img" aria-label="${esc(w(`${Math.round(n * 10) / 10} of 5 stars`))}">${'★'.repeat(Math.round(n))}<i>${'★'.repeat(5 - Math.round(n))}</i></span>`;
const REGIONS = 'AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(' ');
export const COUNTRIES = new Set(REGIONS);
export const countries = (lang: string) => { const n = new Intl.DisplayNames([locale(lang)], { type: 'region' }); return REGIONS.map((c): [string, string] => [c, n.of(c) || c]).sort((a, b) => a[1].localeCompare(b[1], lang)) };
/** The country of a business as a code. People write it as a word. */
export const codeOf = (country: unknown) => { const s = String(country || '').trim(); if (COUNTRIES.has(s.toUpperCase())) return s.toUpperCase(); if (/^(usa|u\.s\.a?\.?|united states of america)$/i.test(s)) return 'US'; if (/^(uk|england|great britain)$/i.test(s)) return 'GB'; for (const l of ['en', 'de', 'bn', 'es', 'fr', 'ar']) { const x = countries(l).find(([, n]) => n.toLowerCase() === s.toLowerCase()); if (x) return x[0] } return '' };
/** A map of addresses for search engines. */
export const sitemap = (l: { url: string; at?: Date | null }[]) => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${l.map(x => `<url><loc>${esc(x.url)}</loc>${x.at ? `<lastmod>${new Date(x.at).toISOString()}</lastmod>` : ''}</url>`).join('')}</urlset>\n`;
