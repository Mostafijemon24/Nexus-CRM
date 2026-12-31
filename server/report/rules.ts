// Consent, wishes of customers, how long data is kept, and requests for a copy or deletion.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sign, unsign } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { esc } from '../draw.ts';
import { homeOf, prefsLink, type At, type Home } from '../fill.ts';
import { deliver } from '../flows.ts';
import { account, audit, fail, id, isId, limit, maybe, oneOf, site, text } from '../http.ts';
import { at, crud, type Acc } from '../crud.ts';
import { LINKS } from '../registry.ts';
import { notice } from '../pages.ts';
import { csvCell } from '../csv.ts';
import { html, missing } from '../routes/public.ts';
import { channel, secret } from '../talk.ts';
import { api } from '../twilio.ts';
import { LANGS, t } from '../words.ts';
import { saveSet, saw, setOf, tongue } from './settings.ts';

const SYS = { scope: 'system' } as const, YEARS = 5 * 365 * 86400_000, acc = (a: At) => ({ scope: 'account', ...a }) as const;
/** After a form was sent: where the visitor came from, what they agreed to, and the email that asks them to confirm. */
export async function formSeen(q: Q, a: At, o: { contact: string | null; doc: any; answers: { id: string; a: any }[]; mail: string; phone?: string | null; page: unknown; ref: unknown; ip: string; h: Home; lang: string }) {
  if (!o.contact) return; await saw(q, a, o.contact, 'form', o.page, o.ref); const s = (await setOf(q)).rules, page = String(o.page || '').split('?')[0]!.slice(0, 500);
  for (const f of (o.doc.pages || []).flatMap((p: any) => p.f || [])) if (f.t === 'consent' && o.answers.some(x => x.id === f.id && x.a === true)) await q.all(`insert into rp_consents (agency_id, account_id, contact_id, person, what, given, how, words, page, ip) values ($1, $2, $3, $4, $8, true, 'Ticked in a form', $5, $6, $7)`, [a.agency, a.account, o.contact, f.c === 'wa' ? o.phone || o.mail : o.mail, String(f.l || '').slice(0, 1000), page, s.proof ? o.ip : null, f.c === 'wa' ? 'WhatsApp' : 'Form']);
  if (!s.optin || !o.mail || await q.one(`select 1 from rp_consents where contact_id = $1 and what = 'Email' and given and how = 'Confirmed by email'`, [o.contact]) || !await q.one('select 1 from contacts where id = $1 and lower(email) = $2 and not no_email', [o.contact, o.mail])) return;
  const link = `${o.h.base}/prefs/yes/${sign({ k: 'yes', g: a.agency, c: a.account, p: o.contact, m: o.mail }, 30 * 86400_000)}`;
  await deliver(q, a, 'mail', `optin:${o.contact}:${new Date().toISOString().slice(0, 10)}`, { to: o.mail, from: o.h.name, reply: o.h.profile.email || undefined, subject: `${t(o.lang, 'Please confirm your email address')}: ${o.h.name}`, text: `${t(o.lang, 'You left your email address with us. Press the link if you want to get our news by email. If it was not you, do nothing.')}\n\n${link}` });
}

/** The question about cookies on the own pages. Until somebody agrees, videos and own code from other places are not loaded. */
export async function cookies(q: Q, lang: string, page: string) {
  const c = (await setOf(q)).rules.cookie; if (!c.on) return page; const x = c.block ? page.replace(/<iframe\b([^>]*?)\ssrc="/g, '<iframe$1 data-rp-src="') : page, B = 'min-height:44px;padding:10px 18px;border-radius:10px;font:600 15px/1.2 inherit;cursor:pointer;border:1px solid #8d93a8';
  return x.replace('</body>', `<div id="rp-cookies" role="region" aria-label="${esc(t(lang, 'Cookies'))}" hidden style="position:fixed;inset-inline:12px;bottom:12px;z-index:99;max-width:720px;margin:auto;background:#fff;color:#161a2b;border-radius:14px;padding:18px;box-shadow:0 10px 40px rgba(11,14,24,.3);font:15px/1.5 'Hanken Grotesk','Hind Siliguri',Arial,sans-serif"><p style="margin:0 0 12px">${esc(c.text || t(lang, 'We use content from other services, such as videos. They may store cookies on your device.'))}</p><div style="display:flex;gap:10px;flex-wrap:wrap"><button type="button" data-rp="yes" style="${B};background:#2f5bff;border-color:#2f5bff;color:#fff">${esc(t(lang, 'Accept all'))}</button><button type="button" data-rp="no" style="${B};background:#fff;color:#161a2b">${esc(t(lang, 'Only what is needed'))}</button></div></div><script src="/js/rp-cookies.js"></script></body>`);
}

/* ---- What a customer wants to get ---- */
type Token = { k: string; g: string; c: string; p: string; m?: string };
async function who(r: FastifyRequest, kind: string) {
  let x: Token | null = null; try { x = unsign(String((r.params as any).t)) } catch {} const s = await site(r); if (!x || x.k !== kind || s.kind === 'platform' || s.agency.id !== x.g || (s.kind === 'pages' && s.account !== x.c)) return null;
  const a = { agency: x.g, account: x.c }, k = await tx(acc(a), async q => { const c = await q.one('select c.id, c.name, c.email, c.phone, c.no_sms, c.no_email, c.no_wa, c.no_dm, exists (select 1 from channels where kind = \'whatsapp\') and (c.phone is not null or exists (select 1 from net_people n where n.contact_id = c.id and n.channel = \'WhatsApp\')) as wa, exists (select 1 from net_people n where n.contact_id = c.id and n.channel <> \'WhatsApp\') as dm from contacts c where c.id = $1 and c.deleted_at is null', [x!.p]); if (!c) return null; const h = await homeOf(q, a); return { c, h, lang: await tongue(q, r, h.lang), w: await q.one('select * from rp_wishes where contact_id = $1', [c.id]) } }); return k && { ...k, a, x };
}
const CSS = 'text-align:start;display:flex;gap:12px;align-items:flex-start;padding:12px 0;border-top:1px solid #dfe2ec;cursor:pointer';
function wishPage(k: NonNullable<Awaited<ReturnType<typeof who>>>, done = '') {
  const w = k.w || { reminders: true, news_email: true, news_sms: true, news_wa: true, news_dm: true, often: 'all' }, T = (s: string) => esc(t(k.lang, s)), row = (n: string, l: string, h: string, on: boolean) => `<label style="${CSS}"><input type="checkbox" name="${n}" value="1" ${on ? 'checked' : ''} style="width:22px;height:22px;min-height:0;margin:2px 0 0;flex:none;accent-color:#2f5bff"><span><b>${T(l)}</b><br><span style="color:#585e74;font-size:15px">${T(h)}</span></span></label>`;
  return notice(k.lang, 'What would you like to get from us?', '', `<p><b>${esc(k.h.name)}</b></p>${done ? `<p role="status" style="background:#e3f5ec;color:#0b5a39;border-radius:10px;padding:10px">${T(done)}</p>` : ''}<form method="post">${k.c.email ? row('reminders', 'Reminders about my appointments', 'An email before each visit.', w.reminders) + row('news_email', 'News and offers by email', 'You can change this at any time.', w.news_email && !k.c.no_email) : ''}${k.c.phone ? row('news_sms', 'Offers by text message', 'Answers to your own messages still reach you.', w.news_sms && !k.c.no_sms) : ''}${k.c.wa ? row('news_wa', 'News and offers on WhatsApp', 'Answers to your own messages still reach you.', w.news_wa && !k.c.no_wa) : ''}${k.c.dm ? row('news_dm', 'News and offers on Messenger and Instagram', 'Answers to your own messages still reach you.', w.news_dm && !k.c.no_dm) : ''}<label style="${CSS};display:block"><b>${T('How often')}</b><select name="often" style="display:block;width:100%;min-height:48px;margin:6px 0 0;padding:10px;border:1.5px solid #8d93a8;border-radius:10px;font:inherit;background:#fff;color:inherit"><option value="all">${T('When there is news')}</option><option value="month" ${w.often === 'month' ? 'selected' : ''}>${T('Once a month at most')}</option></select></label><p style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin:18px 0 0"><button name="do" value="save">${T('Save my choice')}</button><button name="do" value="stop" style="background:#fff;color:#161a2b;box-shadow:inset 0 0 0 1.5px #8d93a8">${T('Stop everything')}</button></p></form>`);
}
/** Tables with rows about a person. Logins and marks inside the program are left out. */
const about = () => Object.entries(LINKS).flatMap(([tb, l]) => Object.entries(l).filter(([, x]) => x.to === 'contacts').map(([col]) => [tb, col] as const));
const HIDE = /^(agency_id|account_id|search|token|token_hash|secret_enc|code|provider_id|customer|hash|data|vars|html|doc)$/;
export async function copyOf(q: Q, contact: string) {
  const strip = (l: any[]) => l.map(x => Object.fromEntries(Object.entries(x).filter(([k, v]) => !HIDE.test(k) && v !== null))), out: Record<string, any[]> = { contacts: strip(await q.all('select * from contacts where id = $1', [contact])) };
  for (const [tb, col] of about()) { if (!(await q.one('select to_regclass($1) as x', [tb]))?.x) continue; const l = await q.all(`select * from "${tb}" where "${col}" = $1 limit 5000`, [contact]); if (l.length) out[tb] = [...out[tb] || [], ...strip(l)] } return out;
}
/** Takes a person out of the account for good. Bills stay without the name, because the law asks for them. */
export async function forget(q: Q, contact: string) {
  await q.all(`select set_config('app.quiet', 'on', true)`); await q.all(`update deals set name = 'Deleted person', note = null where contact_id = $1`, [contact]); await q.all(`update rp_consents set person = '', ip = null where contact_id = $1`, [contact]); await q.all(`update rp_requests set person = 'Deleted person', note = null where contact_id = $1`, [contact]);
  await q.all('delete from tasks where contact_id = $1', [contact]); return (await q.all('delete from contacts where id = $1 returning id', [contact])).length > 0;
}

/* ---- How long data is kept ---- */
const M = `now() - $1 * interval '1 month'`, IDLE = `x.deleted_at is null and x.created_at < ${M} and x.updated_at < ${M} and not exists (select 1 from payments p where p.contact_id = x.id) and not exists (select 1 from invoices i where i.contact_id = x.id) and not exists (select 1 from deals d where d.contact_id = x.id and (d.status = 'Won' or d.updated_at > ${M})) and not exists (select 1 from appointments a where a.contact_id = x.id and a.starts_at > ${M}) and not exists (select 1 from messages m where m.contact_id = x.id and m.at > ${M})`;
const OLD: Record<string, [string, string]> = { messages: ['messages', `x.at < ${M} and x.channel <> 'Call'`], recordings: ['messages', `x.at < ${M} and x.recordings <> '[]'`], forms: ['form_entries', `x.at < ${M}`], people: ['contacts', IDLE] };
export async function counted(q: Q, keep: Record<string, number>) { const n: Record<string, number> = {}; for (const [k, [tb, w]] of Object.entries(OLD)) n[k] = keep[k]! > 0 ? (await q.one(`select count(*)::int n from ${tb} x where ${w}`, [keep[k]]))!.n : 0; n.deleted = keep.deleted! > 0 ? (await q.one(`select count(*)::int n from contacts where deleted_at < now() - $1 * interval '1 day'`, [keep.deleted]))!.n : 0; return n }
/** Once an hour: takes away what is older than this account wants to keep. In small steps, so that nobody has to wait. */
export async function clear() {
  for (const s of await tx(SYS, q => q.all(`select agency_id as agency, account_id as account, doc->'rules'->'keep' as keep from rp_settings where doc->'rules'->'keep' is not null`))) {
    const a = { agency: s.agency, account: s.account }, k = s.keep as Record<string, number>, scope = acc(a);
    if (k.messages! > 0) await tx(scope, q => q.all(`delete from messages where id in (select x.id from messages x where ${OLD.messages![1]} limit 5000)`, [k.messages]));
    if (k.forms! > 0) await tx(scope, q => q.all(`delete from form_entries where id in (select x.id from form_entries x where ${OLD.forms![1]} limit 2000)`, [k.forms]));
    if (k.people! > 0) await tx(scope, async q => { await q.all(`select set_config('app.quiet', 'on', true)`); await q.all(`update contacts set deleted_at = now() where id in (select x.id from contacts x where ${IDLE} limit 2000)`, [k.people]) });
    if (k.deleted! > 0) for (const c of await tx(scope, q => q.all(`select id from contacts where deleted_at < now() - $1 * interval '1 day' limit 500`, [k.deleted]))) await tx(scope, q => forget(q, c.id));
    if (k.recordings! > 0) { // they lie at the phone company, so they are deleted there first
      const x = await tx(scope, async q => ({ t: await channel(q, 'twilio'), l: await q.all(`select x.id, x.recordings from messages x where ${OLD.recordings![1]} order by x.recordings->0->>'sid' like 'own:%' desc limit 100`, [k.recordings]) })); const login = x.t && { sid: x.t.config.sid, token: secret(x.t).token };
      for (const m of x.l) { let ok = true; for (const f of m.recordings) if (/^own:/.test(f.sid)) continue; else if (!login) ok = false; else try { await api(login, 'DELETE', `/Recordings/${f.sid}.json`) } catch (e: any) { if (e.status !== 404) ok = false } if (ok) await tx(scope, q => q.all(`update messages set recordings = '[]' where id = $1`, [m.id])) }
    }
  }
  await tx(SYS, async q => { await q.all(`delete from rp_calls where at < now() - interval '30 days'`); await q.all(`delete from rp_idem where at < now() - interval '2 days'`); await q.all(`delete from rp_sends where status in ('Sent', 'Failed') and at < now() - interval '30 days'`); await q.all(`delete from rp_once where at < now() - interval '70 days'`); await q.all(`delete from notices where created_at < now() - interval '90 days'`) });
}

const months = (v: unknown, name: string, least = 0) => { const n = Math.floor(Number(v) || 0); return n === 0 ? 0 : n < least || n > 240 ? fail(400, 'Choose a number from the list', name) : n };
const clock = (v: unknown, name: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : fail(400, 'Enter a time', name);
export default async function rules(app: FastifyInstance) {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 64 * 1024 }, (_r, s, done) => done(null, Object.fromEntries(new URLSearchParams(String(s)))));
  app.get('/prefs/:t', async (r, p) => { await limit('prefs:' + r.ip, 120, 10); const k = await who(r, 'wish'); return k ? html(p, wishPage(k)) : missing(p) });
  app.post('/prefs/:t', async (r, p: FastifyReply) => {
    await limit('prefs:' + r.ip, 120, 10); const k = await who(r, 'wish'), b = (r.body || {}) as any; if (!k) return missing(p); const stop = b.do === 'stop', w = stop ? { reminders: false, news_email: false, news_sms: false, news_wa: false, news_dm: false, often: 'all' } : { reminders: k.c.email ? !!b.reminders : true, news_email: k.c.email ? !!b.news_email : true, news_sms: k.c.phone ? !!b.news_sms : true, news_wa: k.c.wa ? !!b.news_wa : k.w?.news_wa ?? true, news_dm: k.c.dm ? !!b.news_dm : k.w?.news_dm ?? true, often: b.often === 'month' ? 'month' : 'all' };
    await tx(acc(k.a), async q => {
      await q.all(`select set_config('app.how', 'Page with wishes', true)`); await q.all(`insert into rp_wishes (agency_id, account_id, contact_id, reminders, news_email, news_sms, often, news_wa, news_dm) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (contact_id) do update set reminders = excluded.reminders, news_email = excluded.news_email, news_sms = excluded.news_sms, news_wa = excluded.news_wa, news_dm = excluded.news_dm, often = excluded.often, updated_at = now()`, [k.a.agency, k.a.account, k.c.id, w.reminders, w.news_email, w.news_sms, w.often, w.news_wa, w.news_dm]);
      // Saying yes here takes back an earlier no. "Stop everything" means every message that was not written by hand to this person.
      await q.all('update contacts set no_email = case when $2 then true when $3 then false else no_email end, no_sms = case when $2 then true when $4 then false else no_sms end, no_wa = case when $2 then true when $5 then false else no_wa end, no_dm = case when $2 then true when $6 then false else no_dm end, updated_at = now() where id = $1', [k.c.id, stop, !!k.c.email && w.news_email, !!k.c.phone && w.news_sms, !!k.c.wa && w.news_wa, !!k.c.dm && w.news_dm]);
    }); return html(p, wishPage((await who(r, 'wish'))!, stop ? 'You will not get messages from us any more.' : 'Your choice is saved.'));
  });
  app.get('/prefs/yes/:t', async (r, p) => { const k = await who(r, 'yes'); return k ? html(p, notice(k.lang, 'Confirm your email address', 'Press the button if you want to get our news by email.', `<p><b>${esc(k.h.name)}</b></p><form method="post"><button>${esc(t(k.lang, 'Yes, send me news'))}</button></form>`)) : missing(p) });
  app.post('/prefs/yes/:t', async (r, p) => {
    await limit('prefs:' + r.ip, 120, 10); const k = await who(r, 'yes'); if (!k || k.c.email?.toLowerCase() !== k.x.m) return missing(p);
    await tx(acc(k.a), async q => { if (!await q.one(`select 1 from rp_consents where contact_id = $1 and what = 'Email' and how = 'Confirmed by email'`, [k.c.id])) await q.all(`insert into rp_consents (agency_id, account_id, contact_id, person, what, given, how, ip) values ($1, $2, $3, $4, 'Email', true, 'Confirmed by email', $5)`, [k.a.agency, k.a.account, k.c.id, k.c.email, r.ip]) });
    return html(p, notice(k.lang, 'Thank you', 'Your email address is confirmed.', `<p><a href="${prefsLink(k.h.base, { agency_id: k.a.agency, account_id: k.a.account, contact_id: k.c.id })}">${esc(t(k.lang, 'Choose what you get'))}</a></p>`));
  });

  const B = '/api/accounts/:acc/report', log = (q: Q, r: any, c: Acc, did: string, item = '') => audit(q, r, c.me, did, item, at(c));
  app.get(B + '/rules', async r => { const c = await account(r, 'admin'); return await tx(c.scope, async q => { const s = (await setOf(q)).rules; return { rules: s, old: await counted(q, s.keep as any), confirmed: (await q.one(`select count(distinct contact_id)::int n from rp_consents where what = 'Email' and how = 'Confirmed by email'`))!.n } }) });
  app.post(B + '/rules/count', async r => { const c = await account(r, 'admin'), b = r.body as any; return await tx(c.scope, q => counted(q, Object.fromEntries(['messages', 'recordings', 'forms', 'people', 'deleted'].map(k => [k, months(b?.[k], k)])))) });
  app.put(B + '/rules', async r => {
    const c = await account(r, 'admin'), b = (r.body || {}) as any; return await tx(c.scope, async q => {
      const old = (await setOf(q)).rules, k = b.keep || old.keep, z = b.quiet || old.quiet, ck = b.cookie || old.cookie, has = (x: string) => b[x] !== undefined;
      const n = { optin: has('optin') ? !!b.optin : old.optin, optin_since: null as string | null, proof: has('proof') ? !!b.proof : old.proof, across: has('across') ? !!b.across : old.across, words: has('words') ? maybe(b.words, 'words', 2000) || '' : old.words, line: has('line') ? maybe(b.line, 'line', 120) || '' : old.line,
        stop: has('stop') ? [...new Set(String(b.stop || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean))].slice(0, 20).map(x => x.slice(0, 40)) : old.stop, quiet: { on: !!z.on, from: clock(z.from, 'from'), to: clock(z.to, 'to'), sunday: !!z.sunday }, idle: has('idle') ? [0, 15, 30, 60].includes(Number(b.idle)) ? Number(b.idle) : fail(400, 'Choose a number from the list', 'idle') : old.idle,
        keep: { messages: months(k.messages, 'messages', 3), recordings: months(k.recordings, 'recordings'), forms: months(k.forms, 'forms', 3), people: months(k.people, 'people', 6), deleted: months(k.deleted, 'deleted', 7) }, cookie: { on: !!ck.on, text: maybe(ck.text, 'text', 500) || '', block: ck.block !== false } };
      if (n.quiet.on && n.quiet.from === n.quiet.to) fail(400, 'The two times must be different', 'to'); n.optin_since = n.optin ? old.optin && old.optin_since || new Date().toISOString() : null; await saveSet(q, at(c), 'rules', n); await log(q, r, c, 'Changed the rules for data and messages'); return { rules: n };
    });
  });
  const CON = `from rp_consents x left join contacts c on c.id = x.contact_id where ($1 = '' or x.what = $1) and ($2 = '' or x.given = ($2 = 'yes')) and ($3 = '' or lower(coalesce(c.name, '') || ' ' || x.person) like '%' || $3 || '%')`, cv = (z: any) => [String(z.what || '').slice(0, 10), z.given === 'yes' || z.given === 'no' ? z.given : '', String(z.q || '').toLowerCase().replace(/[\\%_]/g, '\\$&').slice(0, 80)];
  app.get(B + '/consents', async r => { const c = await account(r, 'admin'), z = r.query as any, off = Math.max(0, Math.floor(Number(z.offset)) || 0); return await tx(c.scope, async q => ({ total: (await q.one(`select count(*)::int n ${CON}`, cv(z)))!.n, rows: await q.all(`select x.*, c.name ${CON} order by x.at desc, x.id limit 50 offset ${off}`, cv(z)) })) });
  app.get(B + '/consents/export', async (r, p) => { const c = await account(r, 'admin'), l = await tx(c.scope, async q => { await log(q, r, c, 'Exported the consent log'); return await q.all(`select x.at, c.name, x.person, x.what, x.given, x.how, x.words, x.page, x.ip ${CON} order by x.at desc limit 50000`, cv(r.query)) }); return p.type('text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="consents.csv"').send('\uFEFF' + [['When', 'Name', 'Address', 'What', 'Answer', 'How', 'Words', 'Page', 'IP'], ...l.map(x => [x.at.toISOString(), x.name, x.person, x.what, x.given ? 'Yes' : 'No', x.how, x.words, x.page, x.ip])].map(x => x.map(csvCell).join(',')).join('\r\n')) });
  app.post(B + '/consents', async r => { const c = await account(r, 'admin'), b = r.body as any, what = oneOf(b?.what, ['Email', 'SMS', 'Calls', 'WhatsApp', 'Messenger'] as const, 'what'), given = b.given === true || b.given === 'yes'; return await tx(c.scope, async q => {
    const k = isId(b.contact) ? await q.one('select id, name, coalesce(email, phone, name) as person from contacts where id = $1 and deleted_at is null', [b.contact]) : null; if (!k) return fail(400, 'Choose a contact', 'contact'); const how = text(b.how, 'how the person said it', 200, 1, 'how'), col = { Email: 'no_email', SMS: 'no_sms', Calls: 'no_calls', WhatsApp: 'no_wa', Messenger: 'no_dm' }[what];
    await q.all(`select set_config('app.how', $1, true)`, [how]); if (!(await q.all(`update contacts set ${col} = $2, updated_at = now() where id = $1 and ${col} <> $2 returning id`, [k.id, !given])).length) await q.all('insert into rp_consents (agency_id, account_id, contact_id, person, what, given, how) values ($1, $2, $3, $4, $5, $6, $7)', [c.agency.id, c.account.id, k.id, k.person, what, given, how]); await log(q, r, c, 'Wrote down a consent', k.name); return {} }) });

  crud(app, { path: 'report/requests', table: 'rp_requests', what: 'a privacy request', need: 'admin', order: `x.status = 'Open' desc, x.due_on, x.created_at desc`, select: 'x.*, c.name, u.name as by', join: 'left join contacts c on c.id = x.contact_id left join users u on u.id = x.done_by', filter: { status: 'x.status = ?' }, read: async (b, q, _c, old) => {
    if (old) { if (old.status !== 'Open') fail(409, 'This request is closed'); return { note: maybe(b.note, 'note', 2000), ...(b.status === 'Refused' ? { status: 'Refused', done_at: new Date() } : {}) } }
    const k = isId(b.contact) ? await q.one('select id, name from contacts where id = $1', [b.contact]) : null; if (!k) return fail(400, 'Choose a contact', 'contact'); return { contact_id: k.id, person: k.name, kind: oneOf(b.kind, ['Copy', 'Deletion'] as const, 'kind'), note: maybe(b.note, 'note', 2000), due_on: new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10) };
  } });
  const person = async (q: Q, i: string) => await q.one('select id, name from contacts where id = $1', [id(i)]) || fail(404, 'Not found');
  app.get(B + '/person/:id/copy', async (r, p) => { const c = await account(r, 'admin'), x = await tx(c.scope, async q => { const k = await person(q, (r.params as any).id), d = await copyOf(q, k.id); await q.all(`update rp_requests set status = 'Done', done_at = now(), done_by = $2 where contact_id = $1 and kind = 'Copy' and status = 'Open'`, [k.id, c.me.id]); await log(q, r, c, 'Made a copy of the data of a person', k.name); return d }); return p.type('application/json; charset=utf-8').header('content-disposition', 'attachment; filename="person.json"').send(JSON.stringify({ business: c.account.name, made: new Date().toISOString(), data: x }, null, 2)) });
  app.post(B + '/person/:id/forget', async r => { const c = await account(r, 'admin'); await tx(c.scope, async q => { const k = await person(q, (r.params as any).id); if (String((r.body as any)?.name || '').trim().toLowerCase() !== k.name.trim().toLowerCase()) fail(400, 'Type the name exactly as it is written', 'name'); await q.all(`update rp_requests set status = 'Done', done_at = now(), done_by = $2 where contact_id = $1 and status = 'Open'`, [k.id, c.me.id]); await forget(q, k.id); await log(q, r, c, 'Deleted a person for good') }); return {} });

  app.get(B + '/lang', async r => { const c = await account(r, 'admin'); return await tx(c.scope, async q => ({ lang: (await setOf(q)).lang, main: c.account.profile?.lang || '', all: LANGS, used: await q.all(`select lang, sum(n)::int as n from (select lang, count(*) n from form_entries where lang is not null group by 1 union all select lang, count(*) from appointments where lang is not null and source = 'Booking page' group by 1 union all select lang, count(*) from chat_visitors where lang is not null group by 1) x group by 1 order by 2 desc limit 12`) })) });
  app.put(B + '/lang', async r => { const c = await account(r, 'admin'), b = (r.body || {}) as any, all = LANGS, main = oneOf(b.main, all, 'main'), langs = [...new Set((Array.isArray(b.langs) ? b.langs : []).map(String))].filter(x => all.includes(x as string) && x !== main) as string[]; await tx(c.scope, async q => { await q.all(`update accounts set profile = coalesce(profile, '{}') || jsonb_build_object('lang', $2::text) where id = $1`, [c.account.id, main]); await saveSet(q, at(c), 'lang', { langs, own: b.own !== false, field: '' }); await log(q, r, c, 'Changed the languages') }); return {} });
}
