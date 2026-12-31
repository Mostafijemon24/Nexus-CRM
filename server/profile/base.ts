// What profiles of people, businesses and agencies share: reading what was typed, opening hours, links, pictures, and the look of the public pages.
import type { FastifyRequest } from 'fastify';
import { draw, esc } from '../draw.ts';
import { locale } from '../fill.ts';
import type { Q } from '../db.ts';
import { fail, isId, maybe, text } from '../http.ts';
import { shell } from '../pages.ts';
import { t } from '../words.ts';

export const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
export type Week = Record<string, [string, string][]>;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/, DATE = /^\d{4}-\d\d-\d\d$/;
/** Opening hours, in the shape that the Google profile and the listings use too. */
export const readWeek = (v: any): Week => { const w: Week = {}; for (const d of DAYS) { const l = (Array.isArray(v?.[d]) ? v[d] : []).slice(0, 3).filter((x: any) => x?.[0] || x?.[1]).map((x: any) => TIME.test(x[0]) && (TIME.test(x[1]) || x[1] === '24:00') && x[0] !== x[1] || (x[0] === '00:00' && x[1] === '00:00') ? [x[0], x[1] === '00:00' ? '24:00' : x[1]] as [string, string] : fail(400, 'Enter opening hours like 09:00 and 17:30', 'week')); if (l.length) w[d] = l } return w };
export const date = (v: unknown, f: string) => { const s = String(v || ''); return DATE.test(s) && !isNaN(+new Date(s)) ? s : fail(400, 'Choose a day', f) };
export const readHolidays = (v: any) => list(v, 60).map(x => { const from = date(x.from, 'holidays'), to = x.to ? date(x.to, 'holidays') : from; if (to < from) fail(400, 'The last day is before the first day', 'holidays'); return { from, to, name: maybe(x.name, 'holidays', 80) || '' } }).sort((a, b) => a.from < b.from ? -1 : 1);
export const list = (v: any, max: number): any[] => (Array.isArray(v) ? v : []).slice(0, max).filter(x => x && typeof x === 'object');
export const asset = (v: unknown) => /^\/a\/[0-9a-f-]{36}$/.test(String(v)) ? String(v) : '';
export const own = (v: unknown) => /^\/pf\/[0-9a-f-]{36}$/.test(String(v)) ? String(v) : '';
/** An address that people can open. Without https:// in front it gets one. */
export const web = (v: unknown, field: string) => { let s = String(v ?? '').trim(); if (!s) return ''; if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s; try { const u = new URL(s); if (/^https?:$/.test(u.protocol) && u.hostname.includes('.') && s.length <= 500 && !u.username) return u.href } catch {} return fail(400, 'Enter a full web address', field) };
export const NETS: Record<string, string> = { website: 'Website', facebook: 'Facebook', instagram: 'Instagram', linkedin: 'LinkedIn', x: 'X', youtube: 'YouTube', tiktok: 'TikTok', pinterest: 'Pinterest', whatsapp: 'WhatsApp', telegram: 'Telegram', other: 'Another page' };
export const readLinks = (v: any) => list(v, 12).filter(x => String(x.url || '').trim()).map(x => ({ net: NETS[x.net] ? x.net as string : 'other', url: web(x.url, 'links') }));
export const colour = (v: unknown, f: string) => !v ? '' : /^#[0-9a-f]{6}$/i.test(String(v)) ? String(v).toLowerCase() : fail(400, 'Choose a colour', f);
export const line = (v: unknown, name: string, max: number) => maybe(v, name, max) || '';
export const ink = (c: string) => parseInt(c.slice(1, 3), 16) * .299 + parseInt(c.slice(3, 5), 16) * .587 + parseInt(c.slice(5, 7), 16) * .114 > 150 ? '#0b0e18' : '#fff';

const dayName = (i: number, lang: string) => new Intl.DateTimeFormat(locale(lang), { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1 + i)));
/** Monday to Sunday with their hours, days that are the same after each other in one line. */
export function weekLines(w: Week | undefined, lang: string): [string, string][] {
  if (!w || !Object.keys(w).length) return []; const say = (d: string) => (w[d] || []).map(x => x[0] === '00:00' && x[1] === '24:00' ? t(lang, 'Open all day') : `${x[0]} – ${x[1]}`).join(', ') || t(lang, 'Closed'), out: [number, number, string][] = [];
  DAYS.forEach((d, i) => { const s = say(d), l = out.at(-1); if (l && l[2] === s) l[1] = i; else out.push([i, i, s]) }); return out.map(([a, b, s]) => [a === b ? dayName(a, lang) : `${dayName(a, lang)} – ${dayName(b, lang)}`, s]);
}
export const dayText = (d: string, lang: string) => new Intl.DateTimeFormat(locale(lang), { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(d));
export const coming = (l: any[] | undefined, zone: string) => { let now = ''; try { now = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date()) } catch { now = new Date().toISOString().slice(0, 10) } return (l || []).filter(x => x.to >= now).slice(0, 8) as { from: string; to: string; name: string }[] };

/** Only real JPG and PNG pictures, without the notes that cameras write into them (such as the place where a photo was taken). */
export function clean(v: unknown, max = 1_500_000): { type: string; data: Buffer } {
  const b = Buffer.from(String(v || '').replace(/^data:image\/(png|jpeg);base64,/, ''), 'base64'); if (b.length > max) return fail(413, 'This picture is too large'); const bad = () => fail(400, 'Choose a PNG or JPG picture', 'picture');
  if (b.length > 100 && b[0] === 0xff && b[1] === 0xd8) {
    const out: Buffer[] = [b.subarray(0, 2)]; let i = 2, size = 0;
    while (i + 4 <= b.length) { if (b[i] !== 0xff) return bad(); const m = b[i + 1]!; if (m === 0xff) { i++; continue } const n = b.readUInt16BE(i + 2); if (n < 2 || i + 2 + n > b.length) return bad(); if ((m >= 0xc0 && m <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(m)) size = Math.max(b.readUInt16BE(i + 5), b.readUInt16BE(i + 7)); if (m === 0xda) { out.push(b.subarray(i)); break } if (!(m >= 0xe1 && m <= 0xef && m !== 0xe2 && m !== 0xee) && m !== 0xfe) out.push(b.subarray(i, i + 2 + n)); i += 2 + n }
    if (!size || size > 5000 || i + 4 > b.length) return bad(); return { type: 'image/jpeg', data: Buffer.concat(out) };
  }
  if (b.length > 60 && b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && b.toString('latin1', 12, 16) === 'IHDR') {
    if (Math.max(b.readUInt32BE(16), b.readUInt32BE(20)) > 5000) return bad(); const out: Buffer[] = [b.subarray(0, 8)]; let i = 8, end = false;
    while (i + 12 <= b.length) { const n = b.readUInt32BE(i), k = b.toString('latin1', i + 4, i + 8); if (i + 12 + n > b.length) return bad(); if (/^(IHDR|PLTE|IDAT|IEND|tRNS|gAMA|sRGB|cHRM|pHYs)$/.test(k)) out.push(b.subarray(i, i + 12 + n)); i += 12 + n; if (k === 'IEND') { end = true; break } }
    return end ? { type: 'image/png', data: Buffer.concat(out) } : bad();
  }
  return bad();
}
export const keep = async (q: Q, o: { user?: string; agency?: string }, v: unknown) => { const f = clean(v); return (await q.one('insert into pf_pics (user_id, agency_id, type, size, data) values ($1, $2, $3, $4, $5) returning id', [o.user || null, o.agency || null, f.type, f.data.length, f.data]))!.id as string };

/** What an agency lets its sub-accounts change. Everything is allowed until it is turned off. */
export const PARTS = ['info', 'brand', 'public', 'look', 'menu'] as const;
/** What the platform owner lets agencies change. */
export const TOPS = ['brand', 'login', 'css', 'page', 'rights'] as const;
export const yes = (v: any, l: readonly string[]) => Object.fromEntries(l.map(k => [k, v?.[k] !== false])) as Record<string, boolean>;
export type Rights = Record<string, boolean>;
/** The rule for all sub-accounts, and what is different for some: except[account][part]. */
export const ruleOf = async (q: Q, agency: string) => { const v = (await q.one(`select value from agency_opts where agency_id = $1 and key = 'rights'`, [agency]))?.value; return { all: yes(v, PARTS), except: (v?.except || {}) as Record<string, Rights> } };
export const rights = async (q: Q, agency: string, account: string): Promise<Rights> => { const r = await ruleOf(q, agency); return { ...r.all, ...r.except[account] } };
/** What is not said for an account follows the rule. A list from a browser: [{ account, info, brand, … }]. */
export const readExcept = (v: any) => Object.fromEntries(list(v, 2000).filter(x => isId(x.account)).map(x => [x.account, Object.fromEntries(PARTS.filter(k => typeof x[k] === 'boolean').map(k => [k, x[k]]))]).filter(([, x]) => Object.keys(x as object).length)) as Record<string, Rights>;
export const tops = async (q: Q) => yes((await q.one(`select value from settings where key = 'pf_rights'`))?.value, TOPS);
export const NOT = 'Your agency takes care of this part. Ask your agency to change it.', NOTOP = 'The owner of the platform takes care of this part.';
export const slugIn = (v: unknown, min = 2) => { const s = String(v ?? '').trim().toLowerCase(); return s.length >= min && s.length <= 60 && /^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(s) ? s : fail(400, 'Use small letters, numbers and hyphens', 'slug') };
export const slugOf = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
/** People of an account or agency by their numbers, only those who are still in the team. */
export const team = async (q: Q, ids: unknown, agency: string, account: string | null) => { const l = (Array.isArray(ids) ? ids : []).filter(isId).slice(0, 60) as string[]; if (!l.length) return []; const x = await q.all(`select u.id, u.name, p.data->>'title' as title, p.data->>'bio' as bio, p.photo, case when p.card_on then p.card_slug end as card from users u left join pf_people p on p.user_id = u.id where u.id = any($1::uuid[]) and exists (select 1 from memberships m where m.user_id = u.id and m.agency_id = $2 and (m.account_id is null or m.account_id = $3))`, [l, agency, account]); return l.map(i => x.find(y => y.id === i)).filter(Boolean) as any[] };
export const names = (v: unknown) => (Array.isArray(v) ? v : []).filter(isId).slice(0, 60) as string[];
export { text, maybe, esc };
export type Req = FastifyRequest;

/* The public pages: a card of a person, a business, an agency. One look for all three. */
const CSS = `*{box-sizing:border-box}body{margin:0;font:17px/1.6 var(--ff);background:#f4f6fb;color:#161a2b;overflow-wrap:anywhere}h1,h2,h3,.big{font-family:var(--hf);line-height:1.2;margin:0}h1{font-size:clamp(28px,5vw,42px);letter-spacing:-.015em}h2{font-size:25px;margin-bottom:18px}h3{font-size:18px}p{margin:0 0 12px}a{color:var(--k)}img{max-width:100%;display:block}
.pw{max-width:1060px;margin:0 auto;padding:0 clamp(16px,4vw,32px) 60px}.cover{height:clamp(140px,26vw,300px);background:var(--c);background-size:cover;background-position:center}.cover.none{height:96px}
.top{display:flex;gap:24px;align-items:flex-end;flex-wrap:wrap;margin-top:-44px;margin-bottom:26px}.logo{width:116px;height:116px;border-radius:22px;background:#fff;border:4px solid #fff;box-shadow:0 6px 24px rgb(18 24 60/.14);display:grid;place-items:center;overflow:hidden;flex:none;font:700 38px var(--hf);color:var(--k)}.logo img{width:100%;height:100%;object-fit:contain}.logo.round{border-radius:50%}.logo.round img{object-fit:cover}.top>div:last-child{flex:1 1 300px;padding-top:52px}
.lead{font-size:19px;color:#444b62;margin:8px 0 0}.mut{color:#585e74}.sm{font-size:15px}.acts{display:flex;gap:12px;flex-wrap:wrap;margin:0 0 30px}.b{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:11px 24px;border-radius:12px;border:1.5px solid var(--k);background:#fff;color:var(--k);font:inherit;font-weight:650;text-decoration:none;cursor:pointer}.b.p{background:var(--c);border-color:var(--c);color:var(--on)}
section{background:#fff;border:1px solid #e2e5ef;border-radius:18px;padding:clamp(20px,4vw,36px);margin-bottom:22px}.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:22px}.two>section{margin:0}.two{margin-bottom:22px}
.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,230px),1fr));gap:22px;list-style:none;margin:0;padding:0}.g img.w{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:12px;margin-bottom:12px}.pre{white-space:pre-line}
.who{display:flex;gap:14px;align-items:center}.ph{width:64px;height:64px;border-radius:50%;object-fit:cover;flex:none;background:#e6ebfa;color:#26345f;display:grid;place-items:center;font-weight:700}
dl{display:grid;grid-template-columns:auto 1fr;gap:9px 22px;margin:0}dt{color:#585e74}dd{margin:0}.ln{display:flex;flex-wrap:wrap;gap:8px 20px}
blockquote{margin:0}blockquote p{font-size:18px}form label{display:block;font-weight:600;margin-bottom:14px}input,textarea{display:block;width:100%;font:inherit;padding:11px 14px;border:1.5px solid #8d93a8;border-radius:10px;margin-top:5px;background:#fff;color:inherit}textarea{min-height:130px}.hp{position:absolute;inset-inline-start:-9999px}.card{max-width:640px}.card .top{flex-direction:column;align-items:flex-start;gap:0}.card .top>div:last-child{padding-top:16px;flex:none}@media(max-width:560px){.top{flex-direction:column;align-items:flex-start;gap:14px}.top>div:last-child{padding-top:0!important;flex:none}}.qr svg{width:168px;height:168px;display:block}:focus-visible{outline:3px solid #7f9bff;outline-offset:2px}`;
/** A colour that can be read on white. A light one is darkened for text and lines. */
export const readable = (c: string) => { let [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)) as [number, number, number]; const l = () => { const f = (x: number) => (x /= 255) <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b) }; for (let i = 0; i < 30 && 1.05 / (l() + .05) < 4.6; i++) { r *= .92; g *= .92; b *= .92 } return '#' + [r, g, b].map(x => Math.round(x).toString(16).padStart(2, '0')).join('') };
export const sheet = (o: { lang: string; title: string; about?: string; image?: string; index?: boolean; color: string; ff?: string; hf?: string; body: string; ld?: object; url?: string; card?: boolean }) => shell({ lang: o.lang, title: o.title, about: o.about, image: o.image, index: o.index, css: `:root{--c:${o.color};--on:${ink(o.color)};--k:${readable(o.color)};--ff:${draw.ff(o.ff || 'Hanken Grotesk')};--hf:${draw.ff(o.hf || 'Hanken Grotesk')}}${CSS}`, head: `${o.url ? `<link rel="canonical" href="${esc(o.url)}">` : ''}${o.ld ? `<script type="application/ld+json">${JSON.stringify(o.ld).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '')}</script>` : ''}`, body: o.body });
export const first = (n: string) => (/\p{L}\p{M}*|\p{N}/u.exec(n)?.[0] || '?').toUpperCase();
export const face = (base: string, p: { name: string; photo?: string | null }) => p.photo ? `<img class="ph" src="${base}/pf/${p.photo}" alt="" width="64" height="64">` : `<span class="ph" aria-hidden="true">${esc(first(p.name))}</span>`;
export const linkRow = (l: any[] | undefined, lang: string) => (l || []).length ? `<div class="ln">${l!.map(x => `<a href="${esc(x.url)}" rel="noopener">${esc(x.net === 'other' ? new URL(x.url).hostname.replace(/^www\./, '') : x.net === 'website' ? t(lang, 'Website') : NETS[x.net])}</a>`).join('')}</div>` : '';
export const tel = (s: string) => `tel:${s.replace(/[^\d+]/g, '')}`;
