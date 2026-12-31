// Forms that are filled in over more than one visit: a link to go on later, and answers that are kept while somebody writes, when they agreed. Also how far each visit came.
import type { FastifyInstance } from 'fastify';
import { sha, token } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { draw } from '../draw.ts';
import { homeOf } from '../fill.ts';
import { deliver } from '../flows.ts';
import { fail, isId, limit } from '../http.ts';
import { langOf, t } from '../words.ts';
import { hashOk } from './pass.ts';
import { cookies, find, put } from '../routes/public.ts';
import { keyOf, openFor, passFor } from './gate.ts';

const CODE = /^[\w-]{40,50}$/, MAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
/** Only answers to questions of the form, in their right shape. Files and signatures are not kept. */
const tidy = (doc: any, V: any) => { const o: Record<string, any> = {}; if (V && typeof V === 'object') for (const f of draw.fall(doc)) { if (['file', 'sign', 'calc', 'booking'].includes(f.t) || draw.LAY.has(f.t) || !Object.hasOwn(V, f.id)) continue; const v = draw.foTidy(f, V[f.id]); if (v !== undefined) o[f.id] = v } return o };
export const partOf = async (q: Q, form: string, code: unknown) => CODE.test(String(code)) ? await q.one('select id, answers, page from form_parts where form_id = $1 and code = $2 and expires_at > now()', [form, sha(String(code))]) : null;
/** The form was sent: what was kept on the way is no longer needed. */
export async function finished(q: Q, form: string, b: any) { if (CODE.test(String(b?.part))) await q.all('delete from form_parts where form_id = $1 and code = $2', [form, sha(b.part)]); if (isId(b?.visit)) await q.all('update form_visits set sent = true, started = true where id = $1 and form_id = $2', [b.visit, form]) }

export async function partRoutes(app: FastifyInstance) {
  const F = '/api/public/form/:slug', by = (r: any) => find(r, 'forms', { slug: String(r.params.slug).toLowerCase() });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 4096 }, (_r, s, done) => done(null, Object.fromEntries(new URLSearchParams(String(s)))));
  app.post('/unlock/form/:slug', async (r, p) => {
    const x = await by(r), b = r.body as any; await limit(`fo-open:${x.id}:${r.ip}`, 10, 15); const f = (await tx(x.scope, q => q.one('select slug, password from forms where id = $1', [x.id])))!;
    if (f.password && await hashOk(String(b?.password || ''), f.password)) put(p, keyOf(x.id), passFor(x.id), 7); const w = new URLSearchParams(String(b?.q || '').slice(0, 1500)).toString(); return p.redirect(`/f/${f.slug}${w ? '?' + w : ''}`, 303);
  });
  /** Keeps answers that are not finished. later: the person asked for a link; otherwise they agreed that we keep them. */
  app.post(F + '/part', { bodyLimit: 512 * 1024 }, async r => {
    const x = await by(r), b = r.body as any; await limit('fo-part:' + r.ip, 200, 10); return await tx(x.scope, async q => {
      const f = (await q.one('select slug, name, live, password is not null as locked from forms where id = $1', [x.id]))!, S = f.live.set || {}, later = b?.later === true; if (f.locked && !openFor(cookies(r)[keyOf(x.id)], x.id)) return fail(403, 'This form has a password'); if (later ? !S.later : !S.part || S.ask !== false && b?.agreed !== true) return fail(409, 'This form does not keep unfinished answers');
      if (b?.forget === true) { if (CODE.test(String(b.code))) await q.all('delete from form_parts where form_id = $1 and code = $2', [x.id, sha(b.code)]); return {} }
      const h = await homeOf(q, x.at), V = tidy(f.live, b?.answers), page = Math.min(500, Math.max(0, Number(b?.page) || 0)), said = draw.fall(f.live).find((y: any) => (y.map || y.t) === 'email' && typeof V[y.id] === 'string' && MAIL.test(V[y.id])), mail = said ? String(V[said.id]).toLowerCase() : null, lang = langOf(f.live.lang || h.lang), contact = mail ? (await q.one('select id from contacts where lower(email) = $1 and deleted_at is null limit 1', [mail]))?.id || null : null;
      let code = CODE.test(String(b?.code)) ? String(b.code) : ''; const old = code ? await q.one(`update form_parts set answers = $3, page = $4, mail = $5, contact_id = $6, later = later or $7, updated_at = now(), expires_at = now() + interval '30 days' where form_id = $1 and code = $2 and expires_at > now() returning id`, [x.id, sha(code), JSON.stringify(V), page, mail, contact, later]) : null;
      if (!old) { if (!Object.keys(V).length) return {}; code = token(); await q.all(`insert into form_parts (agency_id, account_id, form_id, contact_id, code, answers, page, mail, lang, later, expires_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + interval '30 days')`, [x.at.agency, x.at.account, x.id, contact, sha(code), JSON.stringify(V), page, mail, lang, later]) }
      const url = `${h.base}/f/${f.slug}?go=${code}`; if (later && mail && b?.mail === true && await limit('fo-later:' + mail, 3, 60).then(() => true, () => false)) await deliver(q, x.at, 'mail', null, { to: mail, from: h.name, subject: `${t(lang, 'Go on with your answers')}: ${f.name}`, text: `${t(lang, 'Your answers are kept. Open this link to go on, also on another device.')}\n\n${url}` }); return { code, url: later ? url : undefined };
    });
  });
  /** How far a visit came. The number is made by chance in the browser for each visit, and nothing about the person is kept. */
  app.post(F + '/way', { bodyLimit: 4096 }, async r => {
    const b = r.body as any; if (!isId(b?.visit)) return {}; const x = await by(r).catch(() => null); if (!x) return {}; await limit('fo-way:' + r.ip, 300, 10); const n = (v: unknown, max: number) => Math.min(max, Math.max(0, Math.round(Number(v)) || 0));
    await tx(x.scope, q => q.all(`insert into form_visits (id, agency_id, account_id, form_id, page, pages, last, started, secs, phone) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (id) do update set page = greatest(form_visits.page, excluded.page), pages = excluded.pages, last = coalesce(excluded.last, form_visits.last), started = form_visits.started or excluded.started, secs = greatest(form_visits.secs, excluded.secs) where form_visits.form_id = excluded.form_id and form_visits.at > now() - interval '1 day'`, [b.visit, x.at.agency, x.at.account, x.id, n(b.page, 500), Math.max(1, n(b.pages, 500)), /^\w{1,40}$/.test(String(b.last)) ? b.last : null, b.started === true, n(b.secs, 86400), b.phone === true])); return {};
  });
}
