// Where people press on a page, how far they scroll and which links they open. Only sums for each day and kind of device: no visitor, no address, no order of events.
import type { FastifyInstance } from 'fastify';
import { at } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { draw, esc } from '../draw.ts';
import { fillOwn, homeOf } from '../fill.ts';
import { urlFor } from '../config.ts';
import { agencyHost, fail, id, isId, limit, text } from '../http.ts';
import { shy } from '../people/visitors.ts';
import { withParts } from '../pageb/live.ts';
import { doc, fresh, maker } from '../routes/designs.ts';
import { active, placeOf } from '../routes/public.ts';
import { device } from '../sites/visits.ts';

const BOT = /bot|crawl|spider|slurp|preview|headless(?!chrome)|lighthouse|facebookexternalhit|curl|wget|python|monitor|uptime/i, whole = (v: unknown, a: number, b: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : a };
/** The small program of the page. It is left out when there is nothing to count. */
export const heatHead = (meta: any, html: string) => meta?.heat === 0 && !/<a[^<>]* href="/.test(html) ? '' : `<script src="/js/page-mz.js" data-mz="${esc(JSON.stringify({ h: meta?.heat === 0 ? 0 : 1 }))}" defer></script>`;
/** The short name of an address. The page makes it the same way (web/js/page-mz.js). */
export const linkId = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return h.toString(36) };
type Link = { id: string; url: string; name: string; block: string };
/** The links in a text, read once from the front to the back: a text of many tags that never end may not hold up the server. */
const inText = (s: string, put: (url: string, name: string) => void) => { let url = '', from = 0; for (const m of s.matchAll(/<a ([^<>]*)>|<\/a>/g)) if (m[1] === undefined) { if (url) put(url.replaceAll('&amp;', '&'), s.slice(from, m.index)); url = '' } else if (!url) { url = /(?:^|\s)href="([^"]+)"/.exec(m[1])?.[1] || ''; from = m.index + m[0].length } };
/** Every address that a page can open, with the words that stand on it. */
export function linksOf(steps: any[], book = ''): Link[] {
  const m = new Map<string, Link>(), put = (u: unknown, name: unknown, b: any) => { if (u === '{{booking_link}}') u = book; const url = draw.safeUrl(u); if (!url || url === '#next') return; const i = linkId(url); if (!m.has(i)) m.set(i, { id: i, url, name: draw.txt(name).slice(0, 160) || url, block: b.t }) };
  for (const b of draw.pxFlat((steps || []).flatMap((x: any) => x?.s || []))) { put(b.url, b.x || b.alt, b); put(b.bu, b.bt, b); for (const r of Array.isArray(b.it) ? b.it : []) if (Array.isArray(r)) r.forEach((v: unknown, i: number) => { if (i && typeof v === 'string' && /^(https?:|mailto:|tel:|sms:|\/|#|\{\{booking_link\}\}$)/i.test(v)) put(v, r[b.t === 'Icon list' ? 1 : 0], b) }); inText(String(b.x || ''), (u, name) => put(u, name, b)) }
  return [...m.values()];
}
/** The design as it is shown now. From here on the day is the day of the account, as in all other numbers. */
const live = async (q: Q, a: { agency: string; account: string }, d: any) => { await zone(q, a.account); const h = await homeOf(q, a), c = h.calendars[0]; const x = fillOwn(await withParts(q, d), h); return { ...x, steps: Array.isArray(x?.steps) ? x.steps.filter((z: any) => z && typeof z === 'object') : [], book: c ? `${h.base}/book/${c.slug}` : '' } };
const zone = (q: Q, acc: string) => q.all(`select set_config('TimeZone', timezone, true) from accounts where id = $1`, [acc]);
const add = (q: Q, a: { agency: string; account: string }, ref: string, step: number, dev: string, kind: string, l: [string, number, number, number][]) => q.all(`insert into mz_heat (agency_id, account_id, design_id, step, device, day, kind, block, x, y, n) select $1, $2, $3, $4, $5, current_date, $6, e->>0, (e->>1)::int, (e->>2)::int, (e->>3)::int from jsonb_array_elements($7::jsonb) e on conflict (design_id, step, device, day, kind, block, x, y) do update set n = mz_heat.n + excluded.n`, [a.agency, a.account, ref, step, dev, kind, JSON.stringify(l)]);
/** What a visitor of the page did, as sums. */
export async function count(q: Q, a: { agency: string; account: string }, x: { id: string; live: any }, dev: string, b: any, quiet: boolean) {
  const step = whole(b.step, 0, 20), d = await live(q, a, x.live), here = d.steps?.[step]; if (!here) return;
  if (!quiet && d.meta?.heat !== 0) {
    if (Array.isArray(b.c)) { const ids = new Set(draw.pxFlat(here.s).map((z: any) => z.id)), m = new Map<string, [string, number, number, number]>(); for (const c of b.c.slice(0, 60)) if (Array.isArray(c) && ids.has(c[0])) { const y: [string, number, number, number] = [c[0], whole(c[1], 0, 20), whole(c[2], 0, 20), 1], k = y.slice(0, 3).join(), had = m.get(k); if (had) had[3]++; else m.set(k, y) } if (m.size) await add(q, a, x.id, step, dev, 'click', [...m.values()]) }
    if (Array.isArray(b.d)) { const f = whole(b.d[0], -1, 10), t = whole(b.d[1], -1, 10); if (t > f) await add(q, a, x.id, step, dev, 'depth', Array.from({ length: t - f }, (_, i) => ['', f + 1 + i, 0, 1])) }
  }
  if (Array.isArray(b.l)) { const all = new Set(linksOf(d.steps, d.book).map(l => l.id)), n = new Map<string, number>(); for (const l of b.l.slice(0, 20)) if (all.has(l)) n.set(l, (n.get(l) || 0) + 1); for (const [l, k] of n) await q.all('insert into mz_links (agency_id, account_id, design_id, link, day, device, n) values ($1, $2, $3, $4, current_date, $5, $6) on conflict (design_id, link, day, device) do update set n = mz_links.n + excluded.n', [a.agency, a.account, x.id, l, dev, k]) }
}
/** Old days are put together: after 30 days into weeks, after 180 days into months, after 400 days they are deleted. */
export async function thin() {
  let n = 0; for (const [t, keys] of [['mz_heat', 'agency_id, account_id, design_id, step, device, kind, block, x, y'], ['mz_links', 'agency_id, account_id, design_id, link, device']] as const) for (const [unit, a, b] of [['week', 30, 180], ['month', 180, 100000]] as const) {
    n += (await tx({ scope: 'system' }, q => q.all(`with old as (delete from ${t} where day < current_date - ${a} and day >= current_date - ${b} and day <> date_trunc('${unit}', day)::date returning *), s as (select ${keys}, date_trunc('${unit}', day)::date as day, sum(n)::int as n from old group by ${keys}, ${keys.split(',').length + 1}) insert into ${t} (${keys}, day, n) select ${keys}, day, n from s on conflict (${keys.replace('agency_id, account_id, ', '')}, day) do update set n = ${t}.n + excluded.n returning 1`))).length;
    await tx({ scope: 'system' }, q => q.all(`delete from ${t} where day < current_date - 400`));
  }
  return n;
}
export default async function (app: FastifyInstance) {
  app.post('/api/public/heat', async r => {
    const b = r.body as any, ua = String(r.headers['user-agent'] || ''); if (!isId(b?.ref) || !ua || BOT.test(ua)) return {}; await limit('heat:' + r.ip, 200, 10); const s = await placeOf(r);
    const x = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one(`select id, account_id, live from designs where id = $1 and kind = 'page' and is_on and deleted_at is null and live is not null and ($2::uuid is null or account_id = $2)`, [b.ref, s.kind === 'pages' ? s.account : null])); if (!x) return {};
    const a = { agency: s.agency.id as string, account: x.account_id as string }; await active(a); await tx({ scope: 'account', ...a }, q => count(q, a, x as any, device(ua), b, shy(r))); return {};
  });
  const D = '/api/accounts/:acc/designs/:id', days = (r: any) => [7, 30, 90, 365].includes(Number(r.query.days)) ? Number(r.query.days) : 30;
  /** The page as visitors see it, with everything that was counted. */
  app.get(D + '/heat', async r => {
    const c = await maker(r), i = id((r.params as any).id), n = days(r), dev = ['Phone', 'Tablet', 'Computer'].includes((r.query as any).device) ? (r.query as any).device as string : ''; return await tx(c.scope, async q => {
      const x = await q.one(`select id, name, slug, is_on, live, draft from designs where id = $1 and kind = 'page' and deleted_at is null`, [i]); if (!x) return fail(404, 'Not found'); const d = await live(q, at(c), x.live || x.draft); if (!Array.isArray(d?.steps)) return fail(409, 'This page has no content yet'); const step = whole((r.query as any).step, 0, Math.max(0, d.steps.length - 1)), W = `design_id = $1 and step = $2 and day > current_date - $3::int`;
      const per = await q.all(`select device, coalesce(sum(n) filter (where kind = 'depth' and x = 0), 0)::int as views, coalesce(sum(n) filter (where kind = 'click'), 0)::int as clicks from mz_heat where ${W} group by 1`, [i, step, n]), one = dev || [...per].sort((a, b) => b.views + b.clicks - a.views - a.clicks)[0]?.device || 'Computer';
      const spots = await q.all(`select block, x, y, sum(n)::int as n from mz_heat where ${W} and device = $4 and kind = 'click' group by 1, 2, 3 order by 4 desc limit 3000`, [i, step, n, one]), depth = await q.all(`select x, sum(n)::int as n from mz_heat where ${W} and device = $4 and kind = 'depth' group by 1 order by 1`, [i, step, n, one]);
      return { id: x.id, name: x.name, on: x.is_on, off: d.meta?.heat === 0, steps: d.steps.map((z: any) => z.n), step, days: n, device: one, per, spots, depth: Array.from({ length: 11 }, (_, k) => depth.find(z => z.x === k)?.n || 0), doc: { th: d.th, css: d.meta?.css || '', s: d.steps[step]?.s || [] } };
    });
  });
  /** What was opened from a page, link by link. */
  app.get(D + '/links', async r => {
    const c = await maker(r), i = id((r.params as any).id), n = days(r); return await tx(c.scope, async q => {
      const x = await q.one(`select id, name, slug, is_on, live, draft, live is distinct from draft as changed from designs where id = $1 and kind = 'page' and deleted_at is null`, [i]); if (!x) return fail(404, 'Not found'); const d = await live(q, at(c), x.live || x.draft), all = linksOf(d.steps, d.book);
      const got = await q.all(`select link, sum(n)::int as n, coalesce(sum(n) filter (where device = 'Phone'), 0)::int as phone, coalesce(sum(n) filter (where device = 'Tablet'), 0)::int as tablet, coalesce(sum(n) filter (where device = 'Computer'), 0)::int as computer from mz_links where design_id = $1 and day > current_date - $2::int group by 1 order by 2 desc`, [i, n]), zero = { n: 0, phone: 0, tablet: 0, computer: 0 };
      const rows = [...all.map(l => ({ ...l, ...(got.find(g => g.link === l.id) || zero) })), ...got.filter(g => !all.some(l => l.id === g.link)).map(g => ({ id: g.link, url: '', name: '', block: '', ...g }))].map(({ link, ...z }: any) => z).sort((a, b) => b.n - a.n), unit = n > 31 ? 'week' : 'day';
      const line = await q.all(`select to_char(d, 'YYYY-MM-DD') as d, (select coalesce(sum(m.n), 0)::int from mz_links m where m.design_id = $1 and m.day >= d::date and m.day < (d + interval '1 ${unit}')::date) as n, (select coalesce(sum(h.seen), 0)::int from hits h where h.ref = $1 and h.day >= d::date and h.day < (d + interval '1 ${unit}')::date) as seen from generate_series(date_trunc('${unit}', current_date - $2::int + 1), current_date, interval '1 ${unit}') d order by 1`, [i, n]);
      const seen = (await q.one('select coalesce(sum(seen), 0)::int as n from hits where ref = $1 and day > current_date - $2::int', [i, n]))!.n; return { id: x.id, name: x.name, is_on: x.is_on, changed: x.changed, url: `${urlFor(agencyHost(c.agency))}/p/${x.slug}`, days: n, unit, rows, line, seen };
    });
  });
  /* The pages of links for social profiles. They are pages of the builder with a mark. */
  const L = '/api/accounts/:acc/link-pages';
  app.get(L, async r => { const c = await maker(r), z = r.query as any, off = whole(z.offset, 0, 100000); return await tx(c.scope, async q => { await zone(q, c.account.id); const W = `kind = 'page' and draft->'meta'->>'mz' = 'links' and deleted_at is null and ($1 = '' or name ilike '%' || $1 || '%')`, v = [String(z.q || '').slice(0, 80).replace(/[\\%_]/g, '\\$&')]; return { base: urlFor(agencyHost(c.agency)), total: (await q.one(`select count(*)::int as n from designs where ${W}`, v))!.n, rows: await q.all(`select id, name, slug, is_on, live is distinct from draft as changed, updated_at, (select coalesce(sum(seen), 0)::int from hits h where h.ref = d.id and h.day > current_date - 30) as seen, (select coalesce(sum(n), 0)::int from mz_links m where m.design_id = d.id and m.day > current_date - 30) as opened from designs d where ${W} order by updated_at desc limit 50 offset $2`, [...v, off]) } }) });
  app.post(L, { bodyLimit: 4e6 }, async r => {
    const c = await maker(r), b = r.body as any, name = text(b?.name, 'name', 120, 1, 'name'), d = doc(b.draft, ['steps']), want = String(b.slug || '').trim().toLowerCase(), slug = want ? /^[a-z0-9]([a-z0-9-]{1,58}[a-z0-9])$/.test(want) ? want : fail(400, 'Use 3 to 60 letters, numbers or hyphens for the address', 'slug') : fresh(name); d.meta = { ...d.meta, mz: 'links' };
    return await tx(c.scope, async q => await q.one(`insert into designs (agency_id, account_id, kind, name, slug, draft) values ($1, $2, 'page', $3, $4, $5) returning id`, [c.agency.id, c.account.id, name, slug, d]).catch(e => e.code === '23505' ? fail(409, 'This address is already in use', 'slug') : Promise.reject(e)));
  });
}
