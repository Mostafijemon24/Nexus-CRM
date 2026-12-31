// What a page can show that only the server knows: parts that are used on many pages, the newest posts and products, who is looking, and the search.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { sign, unsign } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { draw } from '../draw.ts';
import { locale, type At, type Home, type Values } from '../fill.ts';
import { isId, limit } from '../http.ts';
import { shy } from '../people/visitors.ts';
import { show } from '../pay/money.ts';
import { LIVE } from '../shop/blog.ts';
import { goodsFor } from '../shop/store.ts';
import { active, placeOf } from '../routes/public.ts';

export type Who = { id: string; tags: string[]; v: Values } | null;
/** Puts the current version of every part that is used on many pages in its place. A number that is not of this account finds nothing, and the copy inside the page stays. */
export async function withParts<T>(q: Q, doc: T): Promise<T> {
  const d = doc as any, ids = new Set<string>(), look = (x: any, deep: number) => { if (!x || typeof x !== 'object' || deep > 9) return; if (isId(x.g) && !x.gx) ids.add(x.g); for (const c of Array.isArray(x.cols) ? x.cols : []) for (const b of Array.isArray(c) ? c : []) look(b, deep + 1) };
  for (const st of d?.steps || []) for (const s of st?.s || []) look(s, 0); if (!ids.size) return doc;
  const rows = new Map((await q.all('select id, sort, live from page_parts where id = any($1::uuid[]) and is_global and live is not null', [[...ids]])).map(x => [x.id, x])), put = (x: any, sort: string, deep: number): any => { if (!x || typeof x !== 'object' || deep > 9) return x; const p = isId(x.g) && !x.gx ? rows.get(x.g) : null; if (p && p.sort === sort) return { ...p.live, id: x.id, g: x.g }; return Array.isArray(x.cols) ? { ...x, cols: x.cols.map((c: any) => Array.isArray(c) ? c.map(b => put(b, 'block', deep + 1)) : c) } : x };
  return { ...d, steps: d.steps.map((st: any) => ({ ...st, s: (st.s || []).map((s: any) => put(s, 'section', 0)) })) };
}
/** All blocks of one step, also those inside boxes, tabs and parts that are used on many pages. */
export const blocksOf = async (q: Q, doc: any, step: number): Promise<any[]> => draw.pxFlat((await withParts(q, { steps: [doc?.steps?.[step] || { s: [] }] })).steps[0].s);

/** The blocks that everybody can see: without what stands under a condition, and without what is inside that. */
export const plainBlocks = (s: any[]): any[] => { const free = (x: any): any => ({ ...x, cols: (x.cols || []).map((c: any) => (Array.isArray(c) ? c : []).filter((b: any) => b && !b.show?.l?.length).map((b: any) => Array.isArray(b.cols) ? free(b) : b)) }); return draw.pxFlat((s || []).filter(x => !x.show?.l?.length).map(free)) };

/* Who is looking. Known are only people who came through a link in an email that was sent to them, never somebody who typed an address into a form: that could be anybody. */
const COOKIE = (account: string) => 'nx-k-' + account.slice(0, 8), DAYS = 90, crumbs = (r: FastifyRequest) => Object.fromEntries((r.headers.cookie || '').split(/;\s*/).map(c => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)]));
export const knownCookie = (account: string, contact: string) => `${COOKIE(account)}=${sign({ k: 'known', a: account, p: contact }, DAYS * 86400_000)}; Path=/; HttpOnly; Max-Age=${DAYS * 86400}; SameSite=Lax${config.https ? '; Secure' : ''}`;
/** Fields a page may show or ask about. Address, phone and protected fields are never among them. */
const MAY = ['first_name', 'last_name', 'name', 'company'];
export async function whoIs(q: Q, r: FastifyRequest | undefined, at: At): Promise<Who> {
  if (!r || shy(r)) return null; const m = unsign(crumbs(r)[COOKIE(at.account)] || ''); if (m?.k !== 'known' || m.a !== at.account || !isId(m.p)) return null; const k = await q.one('select id, name, company, tags, custom from contacts where id = $1 and deleted_at is null', [m.p]); if (!k) return null;
  const n = /@|^\+?\d/.test(k.name) ? '' : String(k.name).trim(), w = n.split(/\s+/), v: Values = { first_name: w[0] || '', last_name: w.length > 1 ? w.at(-1)! : '', name: n, company: k.company || '' }; for (const f of await q.all('select key from custom_fields where not coalesce(sensitive, false)')) { const x = k.custom?.[f.key]; if (x !== undefined && x !== null && typeof x !== 'object') v['custom.' + f.key] = String(x).slice(0, 500) } return { id: k.id, tags: k.tags || [], v };
}
/** The time in the zone of the business, the parameters of the address and the language of the browser: what the conditions of parts are held against. */
export function nowOf(h: Home, r: FastifyRequest | undefined, who: Who, lang = '') {
  const d = new Date(), p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: h.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value])), day = `${p.year}-${p.month}-${p.day}`, q: Record<string, string> = {};
  for (const [k, v] of Object.entries((r?.query as any) || {})) if (typeof v === 'string') q[k] = v.slice(0, 200); return { at: `${day}T${p.hour}:${p.minute}`, wd: new Date(day + 'T12:00:00Z').getUTCDay(), q, lang: String(r?.headers['accept-language'] || lang).slice(0, 2).toLowerCase(), who };
}
/** Names in braces that belong to the visitor. Without a known visitor the word behind | stands there. Other names stay as they are. */
export const greet = (html: string, who: Who) => html.replace(/\{\{\s*([\w.]+)\s*(?:\|([^{}]*))?\}\}/g, (m, k, or) => MAY.includes(k) || k.startsWith('custom.') ? draw.txt(who?.v[k] || (or || '').trim()).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`) : m);

/** The data for blog posts, shop products, the login, the chat and the search of one step. */
export async function moreParts(q: Q, at: At, h: Home, blocks: any[], lang: string, ref: string, abs = false) {
  const has = (t: string) => blocks.filter(b => b.t === t), P: Record<string, any[]> = {}, G: Record<string, any[]> = {}, base = abs ? h.base : '', day = new Intl.DateTimeFormat(locale(lang), { dateStyle: 'long', timeZone: h.timezone });
  for (const b of has('Blog posts').slice(0, 10)) { const g = await q.one('select id, slug from sh_blogs where is_on and deleted_at is null and ($1::uuid is null or id = $1) order by created_at limit 1', [isId(b.blog) ? b.blog : null]); if (!g) continue;
    P[b.id] = (await q.all(`select p.title, p.slug, p.intro, p.picture, p.publish_at, p.created_at from sh_posts p left join sh_topics t on t.id = p.topic_id where p.blog_id = $1 and ${LIVE} and ($2 = '' or lower(t.name) = lower($2)) order by p.publish_at desc nulls last, p.created_at desc limit $3`, [g.id, String(b.topic || '').slice(0, 80), Math.min(24, Math.max(1, Number(b.max) || 3))])).map(p => ({ title: p.title, about: String(p.intro || '').slice(0, 180), image: p.picture || '', date: day.format(p.publish_at || p.created_at), url: `${base}/blog/${g.slug}/${p.slug}` })) }
  for (const b of has('Shop products').slice(0, 10)) { const s = await q.one('select * from sh_stores where is_on and deleted_at is null and ($1::uuid is null or id = $1) order by created_at limit 1', [isId(b.store) ? b.store : null]); if (!s) continue; const cur = h.profile.currency || 'USD'; G[b.id] = (await goodsFor(q, s, cur, { sort: String(b.sort || 'new'), n: Math.min(24, Math.max(1, Number(b.max) || 6)) })).map((p: any) => ({ name: p.name, image: p.pictures?.[0] || '', price: show(p.low, cur, lang), url: `${base}/shop/${s.slug}/p/${encodeURIComponent(p.key)}` })) }
  const chat = has('Chat button').some(b => !b.way || b.way === 'chat') ? (await q.one(`select key from sites where config->'chat'->>'on' = 'true' order by created_at limit 1`))?.key : '';
  return { posts: (b: any) => P[b.id] || [], goods: (b: any) => G[b.id] || [], login: `${h.base}/my/${at.account}`, chat: chat ? `${h.base}/chat/${chat}` : '', mail: h.profile.email ? 'mailto:' + h.profile.email : '', find: has('Site search').length ? `/api/public/find/${ref}` : '' };
}
/** Search on the website that a page belongs to: its published pages, the blog and the shop. Pages with a password and pages that hide from search engines are left out. */
export default async function live(app: FastifyInstance) {
  app.get('/api/public/find/:id', async r => {
    const i = (r.params as any).id, words = String((r.query as any).q || '').toLowerCase().replace(/\0/g, '').trim().slice(0, 100).split(/\s+/).filter(w => w.length > 1).slice(0, 5), s = await placeOf(r); if (!isId(i) || !words.length) return { rows: [] }; await limit('find:' + r.ip, 90, 5);
    const d = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one('select id, account_id, slug from designs where id = $1 and is_on and deleted_at is null and live is not null and ($2::uuid is null or account_id = $2)', [i, s.kind === 'pages' ? s.account : null])); if (!d) return { rows: [] }; const at = { agency: s.agency.id, account: d.account_id as string }; await active(at);
    return await tx({ scope: 'account', ...at }, async q => {
      const like = words.map(w => `%${w.replace(/[\\%_]/g, '\\$&')}%`), all = (t: string) => like.map((_x, n) => `lower(${t}) like $${n + 1}`).join(' and '), site = await q.one(`select w.id, w.slug, w.live, w.domain_id from web_sites w join web_pages p on p.site_id = w.id where p.design_id = $1 and w.is_on and w.deleted_at is null`, [d.id]), rows: { title: string; about: string; url: string }[] = [];
      const root = site ? s.kind === 'pages' ? '' : `/site/${site.slug}` : '', home = site?.live?.home, L = await q.all(`select d.id, d.name, d.slug, d.live, p.path from designs d left join web_pages p on p.design_id = d.id and p.site_id = $${like.length + 1} where d.kind = 'page' and d.is_on and d.deleted_at is null and d.live is not null and d.password is null and coalesce(d.live->'meta'->>'index', 'true') <> 'false' and ($${like.length + 1}::uuid is null and d.id = $${like.length + 2} or p.id is not null) and ${all(`d.name || ' ' || (d.live->'steps')::text`)} limit 40`, [...like, site?.id || null, d.id]);
      for (const x of L) { const bl = plainBlocks((await withParts(q, { steps: [x.live.steps?.[0] || { s: [] }] })).steps[0]!.s), t = bl.filter(b => b.t !== 'Custom code').map(b => [draw.txt(b.x), ...(Array.isArray(b.it) ? b.it.flat().filter((y: unknown) => typeof y === 'string' && !/^(\/|https?:|data:)/.test(y)) : [])].join(' ')).join(' ').replace(/\s+/g, ' '), low = (x.name + ' ' + t).toLowerCase(); if (!words.every(w => low.includes(w))) continue; const k = Math.max(0, t.toLowerCase().indexOf(words[0]!) - 40); rows.push({ title: x.live.meta?.title || x.name, about: (k ? '…' : '') + t.slice(k, k + 130).trim(), url: site ? `${root}/${x.id === home ? '' : x.path}` : s.kind === 'pages' ? '/' + x.slug : '/p/' + x.slug }) }
      for (const x of await q.all(`select p.title, p.slug, p.intro, b.slug as blog from sh_posts p join sh_blogs b on b.id = p.blog_id and b.is_on and b.deleted_at is null where ${LIVE} and ${all(`p.title || ' ' || coalesce(p.intro, '') || ' ' || p.blocks::text`)} order by p.publish_at desc nulls last limit 10`, like)) rows.push({ title: x.title, about: String(x.intro || '').slice(0, 130), url: `/blog/${x.blog}/${x.slug}` });
      const st = await q.one('select * from sh_stores where is_on and deleted_at is null order by created_at limit 1'); if (st) for (const p of await goodsFor(q, st, (await q.one('select profile from accounts where id = $1', [at.account]))?.profile?.currency || 'USD', { sort: 'new', n: 10, words })) rows.push({ title: p.name, about: String(p.about || '').slice(0, 130), url: `/shop/${st.slug}/p/${encodeURIComponent(p.key)}` }); return { rows: rows.slice(0, 12) };
    });
  });
}
