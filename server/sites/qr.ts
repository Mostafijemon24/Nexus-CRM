// QR codes whose target can be changed after they were printed. Every code leads to /q/<code>, which counts and sends the visitor on.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { at, crud, j } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { draw } from '../draw.ts';
import { homeOf, type At } from '../fill.ts';
import { fail, id, isId, limit, maybe, oneOf, text } from '../http.ts';
import { linksOf } from '../meta/touch.ts';
import { notice } from '../pages.ts';
import { maker } from '../routes/designs.ts';
import { active, html, missing, placeOf } from '../routes/public.ts';

export const qr = new Function(readFileSync(new URL('../../web/js/sites-qr.js', import.meta.url), 'utf8') + '\nreturn { qrMatrix, qrSVG, qrClear, qrRoom }')() as { qrMatrix(t: string, level?: string, mask?: number, least?: number): boolean[][]; qrSVG(t: string, o?: any): string; qrClear(a: string, b: string): number; qrRoom(v: number, l: number): number };
export const KINDS = ['Booking page', 'Google review', 'Form', 'Payment link', 'Contact card', 'Web address', 'WhatsApp chat'] as const;
const hex = (v: unknown, d: string) => /^#[0-9a-f]{6}$/i.test(String(v)) ? String(v).toLowerCase() : d, short = () => { const A = 'abcdefghjkmnpqrstuvwxyz23456789'; return [...randomBytes(7)].map(b => A[b % A.length]).join('') };
const v = (s: unknown) => String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
export const vcard = (x: any) => { const [last, ...first] = String(x.name || '').trim().split(/\s+/).reverse(); return ['BEGIN:VCARD', 'VERSION:3.0', `N:${v(last)};${v(first.reverse().join(' '))};;;`, `FN:${v(x.name)}`, x.org && `ORG:${v(x.org)}`, x.job && `TITLE:${v(x.job)}`, x.phone && `TEL;TYPE=WORK,VOICE:${v(x.phone)}`, x.email && `EMAIL;TYPE=WORK:${v(x.email)}`, x.url && `URL:${v(x.url)}`, x.address && `ADR;TYPE=WORK:;;${v(x.address)};;;;`, 'END:VCARD', ''].filter((s, i, a) => s || i === a.length - 1).join('\r\n') };
/** Where a code leads right now. Empty when the form, calendar or link is gone or not online. */
async function goal(q: Q, p: At, x: { kind: string; target: any }): Promise<string> {
  const h = await homeOf(q, p), k = x.target?.id; if (x.kind === 'Booking page') { const c = h.calendars.find((c: any) => c.id === k); return c ? `${h.base}/book/${c.slug}` : '' } if (x.kind === 'Form') return h.forms[k] ? `${h.base}/f/${h.forms[k]}` : ''; if (x.kind === 'Payment link') { const l = isId(k) ? await q.one('select slug from pay_links where id = $1 and is_on and deleted_at is null', [k]) : null; return l ? `${h.base}/pay/${l.slug}` : '' } if (x.kind === 'WhatsApp chat') return (await linksOf(q, String(x.target?.text || ''))).find(l => l.net === 'WhatsApp')?.url || ''; const u = draw.safeUrl(x.target?.url); return /^https?:\/\//.test(u) ? u : '';
}
export async function codes(app: FastifyInstance) {
  crud(app, { path: 'web/qr', table: 'qr_codes', what: 'a QR code', search: ['x.name', 'x.code'], filter: { kind: 'x.kind = ?' }, max: 2000,
    read: async (b, q, _c, old) => {
      const kind = oneOf(b.kind, KINDS, 'what it opens'), t = b.target || {}, s = b.style || {}, target: any = {}; if (kind === 'Google review' || kind === 'Web address') { let u = String(t.url || '').trim(); if (u && !/^[a-z]+:/i.test(u)) u = 'https://' + u; if (!/^https?:\/\/[^/\s]+\.[^/\s]+/.test(draw.safeUrl(u)) || u.length > 2000) fail(400, 'Enter a full web address', 'url'); target.url = u }
      else if (kind === 'WhatsApp chat') { if (!(await linksOf(q)).some(l => l.net === 'WhatsApp')) fail(409, 'Connect WhatsApp first', 'kind'); target.text = maybe(t.text, 'text', 200) || '' }
      else if (kind === 'Contact card') { for (const k of ['name', 'org', 'job', 'phone', 'email', 'url', 'address']) target[k] = maybe(t[k], k, 200) || ''; text(target.name, 'the full name', 120, 1, 'cname') } else { if (!isId(t.id) || !await q.one(kind === 'Form' ? 'select 1 from forms where id = $1 and deleted_at is null' : kind === 'Booking page' ? 'select 1 from calendars where id = $1 and deleted_at is null' : 'select 1 from pay_links where id = $1 and deleted_at is null', [t.id])) fail(400, 'Choose what the code opens', 'id'); target.id = t.id }
      const style = { c: hex(s.c, '#000000'), bg: hex(s.bg, '#ffffff'), eye: hex(s.eye, hex(s.c, '#000000')), dots: !!s.dots, logo: /^\/a\/[0-9a-f-]{36}$/.test(String(s.logo)) ? s.logo : '' }; if (qr.qrClear(style.c, style.bg) < 4 || qr.qrClear(style.eye, style.bg) < 4) fail(400, 'Cameras cannot read these colours. Make the code darker or the background lighter.', 'c');
      return { name: text(b.name, 'a name', 120, 1, 'name'), kind, target: j(target), style: j(style), is_on: b.is_on !== false, updated_at: new Date(), ...(old ? {} : { code: short() }) };
    }, show: async (x, q, c) => ({ ...x, goes: x.kind === 'Contact card' ? x.target.name : await goal(q, at(c), x) }),
    extra: async (q, c) => { const h = await homeOf(q, at(c)); return { base: h.base, wa: (await linksOf(q)).find(l => l.net === 'WhatsApp')?.url || null, business: { name: h.name, ...h.profile }, calendars: h.calendars, forms: await q.all('select id, name, is_on from forms where deleted_at is null order by lower(name)'), links: await q.all('select id, name, is_on from pay_links where deleted_at is null order by lower(name)') } } });
  app.get('/api/accounts/:acc/web/qr/:id/days', async r => { const c = await maker(r); return await tx(c.scope, q => q.all(`select to_char(d, 'YYYY-MM-DD') as d, coalesce(s.n, 0)::int as n from generate_series((now() at time zone $2)::date - 29, (now() at time zone $2)::date, interval '1 day') d left join qr_scans s on s.day = d::date and s.qr_id = $1 order by d`, [id((r.params as any).id), c.account.timezone])) });
  app.get('/q/:code', async (r, p) => {
    const s = await placeOf(r).catch(() => null), k = String((r.params as any).code).toLowerCase(); if (!s || !/^[a-z0-9]{5,40}$/.test(k)) return missing(p); const x = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one('select * from qr_codes where code = $1 and ($2::uuid is null or account_id = $2)', [k, s.kind === 'pages' ? s.account : null])); if (!x) return missing(p);
    const place = { agency: s.agency.id, account: x.account_id as string }; try { await active(place) } catch { return missing(p) } p.header('cache-control', 'no-store');
    const real = r.method === 'GET' && !/bot|crawl|spider|preview|facebookexternalhit|whatsapp|slack/i.test(String(r.headers['user-agent'] || '')) && await limit('qr:' + r.ip, 60, 10).then(() => true, () => false);
    const o = await tx({ scope: 'account', ...place }, async q => { const h = await homeOf(q, place); if (!x.is_on) return { off: h.lang }; const to = x.kind === 'Contact card' ? '' : await goal(q, place, x as any); if (x.kind !== 'Contact card' && !to) return { off: h.lang }; if (real) { await q.all('update qr_codes set scans = scans + 1, last_at = now() where id = $1', [x.id]); await q.all('insert into qr_scans (agency_id, account_id, qr_id, day, n) select $1, $2, $3, (now() at time zone timezone)::date, 1 from accounts where id = $2 on conflict (qr_id, day) do update set n = qr_scans.n + 1', [place.agency, place.account, x.id]) } return { to } });
    if (o.off) return html(p, notice(o.off, 'This code is not in use', 'It was turned off, or what it opened is not there any more.'), 404); if (o.to) return p.redirect(o.to, 302); return p.type('text/vcard; charset=utf-8').header('content-disposition', `inline; filename="${String((x.target as any).name).replace(/[^\w .-]/g, '') || 'contact'}.vcf"`).send(vcard(x.target));
  });
}
