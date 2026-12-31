// Who may be passed on to ad networks, the numbers of the clicks people came with, and how names and numbers are turned into hashes.
import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { tx, type Q } from '../db.ts';
import type { Place } from '../registry.ts';
import { setOf } from '../report/settings.ts';
import { e164 } from '../twilio.ts';

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** Google leaves out the dots in the names of its own mail addresses. */
export const mailFor = (net: string, v: string | null) => { let s = String(v || '').trim().toLowerCase(); if (!/^[^\s@]+@[^\s@]+$/.test(s)) return ''; if (net === 'google' && /@(gmail|googlemail)\.com$/.test(s)) { const [a, b] = s.split('@'); s = a!.replaceAll('.', '') + '@' + b } return sha(s) };
/** Meta wants only digits, the others a plus in front. */
export const phoneFor = (net: string, v: string | null, dial: string) => { const n = e164(v, dial); return n ? sha(net === 'meta' ? n.slice(1) : n) : '' };
export const dialOf = async (q: Q) => String((await q.one(`select config->>'dial' as d from channels where kind = 'twilio'`))?.d || '');

/* ---- Clicks ---- */
const PARAMS = ['gclid', 'gbraid', 'wbraid', 'fbclid', 'li_fat_id', 'ttclid', 'msclkid'], OK = /^[\w.~%+=-]{6,1000}$/;
const jar = (r: FastifyRequest) => Object.fromEntries((r.headers.cookie || '').split(/;\s*/).filter(c => c.includes('=')).map(c => { const v = c.slice(c.indexOf('=') + 1); let d = v; try { d = decodeURIComponent(v) } catch {} return [c.slice(0, c.indexOf('=')), d] }));
/** gclid=…&fbclid=… of an address, or null. */
export const clicksOf = (page: string) => { let u: URL; try { u = new URL(page, 'http://x') } catch { return null } const o: Record<string, string> = {}; for (const k of PARAMS) { const v = u.searchParams.get(k); if (v && OK.test(v)) o[k] = v } return Object.keys(o).length ? o : null };
/** null: the question about cookies is off. Otherwise what this visitor answered, or undefined when they have not. */
const answer = async (q: Q, r: FastifyRequest): Promise<boolean | null | undefined> => { if (!(await setOf(q)).rules.cookie.on) return null; const c = jar(r)['nx-ok']; return c === 'yes' ? true : c === 'no' ? false : undefined };
/** Keeps the number of a click in a cookie of our own page until somebody sends a form. Only when that is allowed. */
export async function before(r: FastifyRequest, p: FastifyReply, at: Place) {
  if (r.method !== 'GET') return false; const c = clicksOf(r.url); if (!c) return false; const a = await tx({ scope: 'account', agency: at.agency, account: at.account }, q => answer(q, r)); if (a === false || a === undefined) return false;
  p.header('set-cookie', `nx-ad=${encodeURIComponent(JSON.stringify({ ...c, t: Date.now(), p: r.url.split('?')[0]!.slice(0, 200) }))}; Path=/; Max-Age=${90 * 86400}; SameSite=Lax`); return false;
}
/** A visitor became known: keep the click they came with, and what they said about cookies. */
export async function came(q: Q, at: Place, r: FastifyRequest, o: { contact: string; page?: string | null; order?: string | null }) {
  const a = await answer(q, r); if (typeof a === 'boolean') await setMay(q, at, o.contact, a, a ? 'Accepted cookies on the website' : 'Refused cookies on the website', o.page || null);
  if (a !== false && a !== undefined) {
    const c = jar(r), now = clicksOf(o.page || ''), put = async (kind: string, value: string, page: string | null, t: number) => { if (value && value.length <= 1200) await q.all('insert into ax_clicks (agency_id, account_id, contact_id, kind, value, page, at) values ($1, $2, $3, $4, $5, $6, $7) on conflict (contact_id, kind, value) do nothing', [at.agency, at.account, o.contact, kind, value, page?.slice(0, 500) || null, new Date(t)]) };
    let old: any = null; try { old = JSON.parse(c['nx-ad'] || 'null') } catch {} const t = Number(old?.t) > Date.now() - 90 * 864e5 && Number(old?.t) <= Date.now() ? Number(old.t) : Date.now(), host = `https://${r.hostname}`;
    for (const [src, time, page] of [[old, t, typeof old?.p === 'string' ? host + old.p : null], [now, Date.now(), String(o.page || '').split('?')[0] || null]] as const) for (const k of PARAMS) { const v = src?.[k]; if (typeof v === 'string' && OK.test(v)) await put(k === 'fbclid' ? 'fbc' : k, k === 'fbclid' ? `fb.1.${time}.${v}` : v, page, time) }
    // These two are set by the pixel of Meta when the business uses it on its page.
    for (const k of ['fbc', 'fbp']) if (/^fb\.\d\.\d+\.[\w.-]+$/.test(c['_' + k] || '') && !(k === 'fbc' && (old?.fbclid || now?.fbclid))) await put(k, c['_' + k]!, null, Date.now());
  }
  // A new contact is a lead, once. Orders and bookings of people who are known already are something else.
  if (!o.order) await q.all(`insert into ax_sends (agency_id, account_id, rule_id, contact_id, net, target, target_name, event, name, subject) select $1, $2, r.id, c.id, r.net, r.target, r.target_name, 'lead', r.name, 'contact:' || c.id from ax_rules r, contacts c where r.is_on and r.event = 'lead' and c.id = $3 and c.created_at > now() - interval '10 minutes' order by r.created_at on conflict do nothing`, [at.agency, at.account, o.contact]);
}

/* ---- Consent ---- */
export async function setMay(q: Q, at: Place, contact: string, may: boolean, how: string, page: string | null = null) {
  const old = await q.one('select may from ax_people where contact_id = $1', [contact]); if (old && old.may === may) return;
  await q.all('insert into ax_people (agency_id, account_id, contact_id, may, how) values ($1, $2, $3, $4, $5) on conflict (contact_id) do update set may = excluded.may, how = excluded.how, at = now()', [at.agency, at.account, contact, may, how]);
  await q.all(`insert into rp_consents (agency_id, account_id, contact_id, person, what, given, how, page) select $1, $2, id, coalesce(email, phone, name), 'Ads', $4, $5, $6 from contacts where id = $3`, [at.agency, at.account, contact, may, how, String(page || '').split('?')[0]!.slice(0, 500) || null]);
}
export type Set = { share: 'asked' | 'all' | null; yes_tag: string | null; place: any };
export const setOfAds = async (q: Q): Promise<Set> => await q.one<Set>('select share, yes_tag, place from ax_settings limit 1') || { share: null, yes_tag: null, place: {} };
/** A condition on contacts c: who may be passed on. $n is the number of the parameter with the tag. */
export const maySql = (s: Set, n: number) => s.share === 'all' ? `($${n}::text is null or true) and not exists (select 1 from ax_people y where y.contact_id = c.id and not y.may)` : s.share === 'asked' ? `coalesce((select y.may from ax_people y where y.contact_id = c.id), $${n}::text is not null and $${n} = any(c.tags))` : `$${n}::text is null and false`;
