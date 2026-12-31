// Countdown timers: for pages, as a piece of code for other websites, and as a moving picture for emails.
import type { FastifyInstance } from 'fastify';
import { at, crud, j } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { draw, esc } from '../draw.ts';
import { homeOf, readLink, type At } from '../fill.ts';
import { fail, isId, limit, maybe, oneOf, text } from '../http.ts';
import { shell } from '../pages.ts';
import { active, html, missing, placeOf } from '../routes/public.ts';
import { t } from '../words.ts';
import { countdownGif, EMPTY } from './gif.ts';

type Timer = { id: string; account_id: string; name: string; kind: string; ends_at: Date | null; hours: number; daily: string; after: string; message: string; url: string; style: any; is_on: boolean };
const LIVE = `select x.*, case when (((now() at time zone a.timezone)::date + x.daily) at time zone a.timezone) > now() then ((now() at time zone a.timezone)::date + x.daily) at time zone a.timezone else ((now() at time zone a.timezone)::date + 1 + x.daily) at time zone a.timezone end as today from timers x join accounts a on a.id = x.account_id`;
export const timerOf = (q: Q, i: string) => q.one<Timer & { today: Date }>(`${LIVE} where x.id = $1`, [i]);
/** When it ends, in milliseconds. A timer per contact starts when they first see it; for a page the browser of the visitor remembers that. */
const endOf = (x: Timer & { today: Date }, start: Date | null = null) => x.kind === 'Fixed date' ? +new Date(x.ends_at!) : x.kind === 'Daily repeat' ? +x.today : start ? +start + x.hours * 3600_000 : null;
const col = (v: unknown, d: string) => /^#[0-9a-f]{6}$/i.test(String(v)) ? String(v) : d;
/** The timer as a page shows it. The small program web/js/sites-live.js counts. */
export function timerHTML(x: Timer & { today: Date }, lang: string) {
  if (!x.is_on) return ''; const s = x.style || {}, end = endOf(x), left = Math.max(0, Math.floor(((end ?? Date.now() + x.hours * 3600_000) - Date.now()) / 1000)), v = [Math.floor(left / 86400), Math.floor(left / 3600) % 24, Math.floor(left / 60) % 60, left % 60], big = s.size === 'Large' ? 1.35 : s.size === 'Small' ? .7 : 1, url = draw.safeUrl(x.url), over = !left && x.kind === 'Fixed date'; if (over && x.after === 'Hide timer') return '';
  return `<div class="si-tm" data-timer="${esc(JSON.stringify({ id: x.id, end, hours: x.kind === 'Per contact' ? x.hours : 0, daily: x.kind === 'Daily repeat', after: x.after, msg: x.message, url: /^(https?:|\/)/.test(url) ? url : '' }))}" style="text-align:center">${s.text ? `<div style="font-weight:600;margin-bottom:10px;color:${col(s.ink, '#585e74')}">${esc(s.text)}</div>` : ''}<div role="timer" style="display:inline-flex;gap:${Math.round(9 * big)}px;max-width:100%">${v.map((n, i) => `<span style="background:${col(s.box, '#eef1ff')};border-radius:10px;padding:${Math.round(11 * big)}px 4px;width:${Math.round(76 * big)}px;min-width:0;text-align:center"><b style="display:block;font-size:${Math.round(32 * big)}px;line-height:1.15;color:${col(s.c, '#161a2b')};font-variant-numeric:tabular-nums">${String(n).padStart(2, '0')}</b><small style="color:${col(s.ink, '#585e74')}">${esc(t(lang, ['days', 'hours', 'min', 'sec'][i]!))}</small></span>`).join('')}</div></div>`;
}
export async function timers(app: FastifyInstance) {
  crud(app, { path: 'web/timers', table: 'timers', what: 'a timer', order: 'x.created_at desc', search: ['x.name'], max: 500,
    select: `x.*, ((select count(*) from designs d where d.deleted_at is null and (d.draft::text like '%' || x.id || '%' or d.live::text like '%' || x.id || '%')) + (select count(*) from workflows w where w.deleted_at is null and w.draft::text like '%' || x.id || '%') + (select count(*) from campaigns k where k.design::text like '%' || x.id || '%'))::int as used`,
    read: b => { const kind = oneOf(b.kind, ['Fixed date', 'Per contact', 'Daily repeat'] as const, 'a type'), end = new Date(String(b.ends_at || '')), after = oneOf(b.after || 'Hide timer', ['Hide timer', 'Show message', 'Redirect'] as const, 'what happens'), hours = Math.round(Number(b.hours ?? 48)), url = draw.safeUrl(b.url), s = b.style || {}; if (kind === 'Fixed date' && isNaN(+end)) fail(400, 'Enter the date and time when it ends', 'ends_at'); if (!(hours >= 1 && hours <= 2160)) fail(400, 'Enter between 1 and 2160 hours', 'hours'); if (kind === 'Daily repeat' && !/^\d\d:\d\d/.test(String(b.daily))) fail(400, 'Enter a time', 'daily'); if (after === 'Redirect' && !/^(https?:|\/)/.test(url)) fail(400, 'Enter a full web address', 'url'); if (after === 'Show message') text(b.message, 'a message', 300, 1, 'message');
      return { name: text(b.name, 'a name', 120, 1, 'name'), kind, ends_at: kind === 'Fixed date' ? end : null, hours, daily: kind === 'Daily repeat' ? String(b.daily).slice(0, 5) : '18:00', after, message: maybe(b.message, 'message', 300) || '', url: after === 'Redirect' ? url : '', style: j({ c: col(s.c, '#161a2b'), box: col(s.box, '#eef1ff'), bg: col(s.bg, '#ffffff'), ink: col(s.ink, '#585e74'), size: ['Small', 'Large'].includes(s.size) ? s.size : 'Medium', text: String(s.text || '').trim().slice(0, 120) }), is_on: b.is_on !== false, updated_at: new Date() } },
    gone: async (q, _c, x) => { if (await q.one(`select 1 from designs where deleted_at is null and (draft::text like $1 or live::text like $1) union all select 1 from workflows where deleted_at is null and draft::text like $1 limit 1`, [`%${x.id}%`])) fail(409, 'This timer is still used in a page or an email') },
    extra: async (q, c) => ({ base: (await homeOf(q, at(c))).base }) });
  const look = async (r: any) => { const s = await placeOf(r), i = String(r.params.id), x = isId(i) ? await tx({ scope: 'agency', agency: s.agency.id }, q => q.one('select account_id from timers where id = $1 and ($2::uuid is null or account_id = $2)', [i, s.kind === 'pages' ? s.account : null])) : null; if (!x) return null; const p: At = { agency: s.agency.id, account: x.account_id }; await active(p); return { at: p, id: i } };
  /** The picture for emails. m is the signed link to unsubscribe, which says whose email this is. It counts nothing else. */
  app.get('/timer/:id.gif', async (r, p) => {
    p.type('image/gif').header('cache-control', 'no-store, max-age=0').header('cross-origin-resource-policy', 'cross-origin'); const x = await look(r).catch(() => null); if (!x) return p.status(404).send(EMPTY); await limit('timer:' + r.ip, 600, 5);
    const out = await tx({ scope: 'account', ...x.at }, async q => { const d = await timerOf(q, x.id); if (!d?.is_on) return EMPTY; let start: Date | null = null;
      if (d.kind === 'Per contact') { const m = readLink(String((r.query as any).m || '').split('/').pop(), 'out'), k = m && m.c === x.at.account ? await q.one('select contact_id from messages where id = $1 and contact_id is not null', [m.m]) : null; if (k) { await q.all('insert into timer_starts (agency_id, account_id, timer_id, contact_id) values ($1, $2, $3, $4) on conflict (timer_id, contact_id) do nothing', [x.at.agency, x.at.account, x.id, k.contact_id]); start = (await q.one('select at from timer_starts where timer_id = $1 and contact_id = $2', [x.id, k.contact_id]))!.at } else start = new Date() }
      const left = Math.floor((endOf(d, start)! - Date.now()) / 1000); return left <= 0 && d.after === 'Hide timer' ? EMPTY : countdownGif(left, d.style) });
    return p.send(out);
  });
  /** The timer alone, for a frame on another website. */
  app.get('/timer/:id', async (r, p) => { const x = await look(r).catch(() => null); if (!x) return missing(p); return html(p, await tx({ scope: 'account', ...x.at }, async q => { const d = (await timerOf(q, x.id))!, h = await homeOf(q, x.at); return shell({ lang: h.lang, title: d.name, css: `body{font-family:${draw.ff('Hanken Grotesk')};background:transparent;padding:6px}`, body: `<main>${timerHTML(d, h.lang)}</main><script src="/js/sites-live.js"></script>` }) })) });
}
