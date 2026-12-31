// Certificates and badges: designs, giving them to somebody, and the public page on which anybody can check one.
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { at as atOf, crud, j } from '../crud.ts';
import { b32 } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { esc } from '../draw.ts';
import { homeOf, type At } from '../fill.ts';
import { account, audit, fail, id, isId, limit, maybe, oneOf, text } from '../http.ts';
import { frame, lookOf, saves, say } from '../pay/pages.ts';
import { day, tell } from '../pay/money.ts';
import { active, html, missing, placeOf } from '../routes/public.ts';
import { t } from '../words.ts';
import { isColor, scopeOf } from './core.ts';

const SVG = new Function(readFileSync(new URL('../../web/js/members-cert.js', import.meta.url), 'utf8') + '\nreturn mbCert')() as (d: any, v: any, kind: string) => string;
export const certSvg = (c: any, lang: string) => SVG(c.data.design || {}, { name: c.name, course: c.data.course || '', business: c.data.business || '', logo: c.data.logo || '', number: c.number, date: day(c.issued_at, lang) }, c.data.kind || 'Certificate');
const over = (c: any) => c.ends_on && c.ends_on < new Date().toISOString().slice(0, 10);
export const certState = (c: any) => c.revoked_at ? 'Withdrawn' : over(c) ? 'Expired' : 'Valid';

/** Gives a certificate. Finishing the same course twice gives one certificate. */
export async function issue(q: Q, at: At, cert: string, contact: string, o: { course?: string | null; user?: string | null } = {}) {
  const d = await q.one('select * from cert_designs where id = $1 and is_on', [cert]), k = await q.one('select name from contacts where id = $1 and deleted_at is null', [contact]); if (!d || !k) return null; const h = await homeOf(q, at), c = o.course ? await q.one('select name from courses where id = $1', [o.course]) : null;
  const x = await q.one(`insert into certificates (agency_id, account_id, cert_id, course_id, contact_id, number, name, data, ends_on) values ($1, $2, $3, $4, $5, $6, $7, $8, case when $9::int is null then null else (now() + $9 * interval '1 month')::date end) on conflict do nothing returning id, number`, [at.agency, at.account, d.id, o.course || null, contact, b32(randomBytes(8)).slice(0, 12).replace(/(.{4})(?=.)/g, '$1-'), k.name, j({ design: d.design, kind: d.kind, title: d.name, course: c?.name || '', business: h.name, logo: h.profile.logo || '' }), d.months]);
  if (x) await tell(q, at, contact, 'Email', { key: 'cert:' + x.id, subject: `${t(h.lang, d.kind === 'Badge' ? 'Your badge is here' : 'Your certificate is here')}: ${c?.name || d.name}`, text: [`${t(h.lang, 'Hello')} ${String(k.name).split(/\s+/)[0]},`, '', t(h.lang, 'You can look at it, print it and share it at this address:'), `${h.base}/cert/${x.number}`, '', h.name].join('\n'), user: o.user, pdf: { kind: 'certificate', id: x.id } }); return x as { id: string; number: string } | null;
}
export async function certPage(q: Q, at: At, id: string) { const c = (await q.one('select *, ends_on::text as ends_on from certificates where id = $1', [id]))!, L = await lookOf(q, at), w = say(L.lang), st = certState(c); return frame(L, `${c.data.title}: ${c.name}`, `<link rel="stylesheet" href="/css/members-portal.css"><div class="mp" style="padding:0"><div class="noprint"><span class="st ${st === 'Valid' ? 'ok' : 'no'}">${esc(w(st))}</span><p style="margin:12px 0 18px">${esc(w(st === 'Valid' ? 'This certificate is real and was issued by' : st === 'Expired' ? 'This certificate is real but no longer valid. It was issued by' : 'This certificate was withdrawn by'))} <b>${esc(c.data.business || L.h.name)}</b></p></div>${st === 'Withdrawn' ? '' : certSvg(c, L.lang)}<dl class="dates noprint" style="margin-top:20px;flex-wrap:wrap"><div><dt>${esc(w('Name'))}</dt><dd>${esc(c.name)}</dd></div><div><dt>${esc(w('Issued'))}</dt><dd>${esc(day(c.issued_at, L.lang))}</dd></div>${c.ends_on ? `<div><dt>${esc(w('Valid until'))}</dt><dd>${esc(day(c.ends_on, L.lang))}</dd></div>` : ''}<div><dt>${esc(w('Number'))}</dt><dd>${esc(c.number)}</dd></div></dl>${st === 'Withdrawn' ? '' : `<div class="bar noprint">${saves(w)}</div>`}</div>`, { wide: true, pdf: st === 'Withdrawn' ? false : 'plain' }) }
const FRAMES = ['Double', 'Line', 'Side', 'Corner', 'None'] as const;
export default async function (app: FastifyInstance) {
  const P = '/api/accounts/:acc', team = async (r: any) => { const c = await account(r); if (c.onlyMine) fail(403, 'You do not have access to this'); return c };
  crud(app, { path: 'cert-designs', table: 'cert_designs', what: 'a certificate design', search: ['x.name'], max: 300, select: 'x.*, (select count(*)::int from certificates where cert_id = x.id and revoked_at is null) as issued', extra: async (q, c) => { const h = await homeOf(q, atOf(c)); return { business: h.name, logo: h.profile.logo || '', base: h.base, lang: h.lang } },
    read: (b, _q, _c, old) => { const d = b.design || old?.design || {}, s = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n), months = b.months === undefined ? old?.months ?? null : b.months === '' || b.months === null ? null : Number(b.months); if (months !== null && !(Number.isInteger(months) && months > 0 && months <= 120)) fail(400, 'Choose how long it is valid', 'months');
      return { name: b.name === undefined && old ? old.name : text(b.name, 'a name', 120, 1, 'name'), kind: b.kind === undefined && old ? old.kind : oneOf(b.kind ?? 'Certificate', ['Certificate', 'Badge'] as const, 'kind'), months, is_on: b.is_on === undefined ? old?.is_on ?? true : !!b.is_on, design: { title: s(d.title, 120), lead: s(d.lead, 200), text: s(d.text, 600), date: s(d.date, 60), sign: s(d.sign, 80), role: s(d.role, 80), color: isColor(d.color) ? d.color : '#2f5bff', ink: isColor(d.ink) ? d.ink : '#161a2b', frame: FRAMES.includes(d.frame) ? d.frame : 'Double', font: d.font === 'Classic' ? 'Classic' : 'Modern', logo: d.logo !== false } } } });
  app.post(P + '/cert-designs/:id/issue', async r => { const c = await team(r), b = r.body as any; return await tx(c.scope, async q => {
    if (!await q.one('select 1 from cert_designs where id = $1 and is_on', [id((r.params as any).id)])) return fail(409, 'This design is turned off'); if (!isId(b?.contact) || !await q.one('select 1 from contacts where id = $1 and deleted_at is null', [b.contact])) return fail(400, 'Choose a contact', 'contact'); if (b.course && (!isId(b.course) || !await q.one('select 1 from courses where id = $1', [b.course]))) return fail(400, 'Choose a course', 'course');
    const x = await issue(q, atOf(c), (r.params as any).id, b.contact, { course: b.course || null, user: c.me.id }); if (!x) return fail(409, 'This person already has this certificate'); await audit(q, r, c.me, 'Issued a certificate', x.number, atOf(c)); return { ...x, url: `${(await homeOf(q, atOf(c))).base}/cert/${x.number}` } }) });
  app.get(P + '/certificates', async r => { const c = await team(r), z = r.query as any, off = Math.max(0, Math.floor(Number(z.offset)) || 0), s = `%${String(z.q || '').toLowerCase().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`, w = `(lower(x.name) like $1 or lower(x.number) like $1) and ($2::uuid is null or x.cert_id = $2)`, v = [s, isId(z.cert) ? z.cert : null]; return await tx(c.scope, async q => ({ total: (await q.one(`select count(*)::int n from certificates x where ${w}`, v))!.n, rows: (await q.all(`select x.id, x.number, x.name, x.contact_id, x.issued_at, x.ends_on::text as ends_on, x.revoked_at, x.reason, x.data->>'title' as title, x.data->>'course' as course from certificates x where ${w} order by x.issued_at desc, x.id limit 50 offset ${off}`, v)).map(x => ({ ...x, state: certState(x) })), base: (await homeOf(q, atOf(c))).base })) });
  app.post(P + '/certificates/:id/revoke', async r => { const c = await team(r); await tx(c.scope, async q => { const x = await q.one('update certificates set revoked_at = now(), reason = $2 where id = $1 and revoked_at is null returning number', [id((r.params as any).id), maybe((r.body as any)?.reason, 'reason', 300)]) || fail(404, 'Not found'); await audit(q, r, c.me, 'Withdrew a certificate', x.number, atOf(c)) }); return {} });

  /* Anybody who has the number may check it */
  app.get('/cert/:number', async (r, p) => {
    const n = String((r.params as any).number).toUpperCase(); await limit('cert:' + r.ip, 120, 10); const s = await placeOf(r); if (!/^[A-Z0-9-]{8,40}$/.test(n)) return missing(p); const f = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one('select id, account_id from certificates where upper(number) = $1', [n])); if (!f || (s.kind === 'pages' && s.account !== f.account_id)) return missing(p); const at = { agency: s.agency.id, account: f.account_id as string }; try { await active(at) } catch { return missing(p) }
    return html(p, await tx(scopeOf(at), q => certPage(q, at, f.id as string)));
  });
}
