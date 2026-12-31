// Contracts, how long data is kept, requests of one person, all data of one client as a file, and who can get in.
import { NAMES } from '../carriers/base.ts';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import type { FastifyInstance } from 'fastify';
import { TABLES } from '../backup/engine.ts';
import { forget, OPENED, SEEN } from '../law/forget.ts';
import { tx, type Q } from '../db.ts';
import { esc } from '../draw.ts';
import { agency, audit, email, fail, id, limit, maybe, site, text } from '../http.ts';
import { html, missing } from '../routes/public.ts';
import { t } from '../words.ts';
import { homeUrl, langIn, saveOpt, sheet, SYS } from './base.ts';
import { opt } from './guard.ts';

export const DPA = `This agreement is between {agency} (the processor) and the client that uses the service (the controller). It applies as long as the client uses the service.

## 1. What is processed
The processor stores and processes personal data that the client puts into the service, or that people send to the client through it: names, contact details, messages, calls, bookings, form answers, documents and payments. The people concerned are customers, interested people and staff of the client.

## 2. Instructions
The processor uses this data only to provide the service and only as the client instructs. It does not sell the data and does not use it for its own advertising.

## 3. People and confidentiality
Everybody at the processor who can see the data is bound to confidentiality. Access is given only to people who need it.

## 4. Protection
The data of each client is kept apart in the database. Connections are encrypted. Passwords are stored only as hashes, and logins at other services are encrypted. Copies are made every day and are encrypted.

## 5. Other companies that help
The processor uses the companies in the list below. It tells the client before it adds or changes one, and the client may object.

## 6. Rights of people
The processor helps the client to answer requests of people who want to see, correct, receive or delete their data.

## 7. Incidents
The processor tells the client without delay when personal data was lost or seen by somebody who should not see it, and says what is known.

## 8. The end
When the service ends, the client can take all data along. After that the processor deletes it, unless a law asks to keep it.

## 9. Proof
The processor gives the client the information that is needed to show that these duties are kept.`;
const KEEP = { messages: [0, 6, 12, 24, 36, 60], recordings: [0, 1, 3, 6, 12, 24], forms: [0, 6, 12, 24, 36], contacts: [0, 12, 24, 36, 60] } as const, NEVER = `not exists (select 1 from payments p where p.contact_id = c.id) and not exists (select 1 from invoices i where i.contact_id = c.id) and not exists (select 1 from documents d where d.contact_id = c.id) and not exists (select 1 from messages m where m.contact_id = c.id and m.at > now() - $1 * interval '1 month') and not exists (select 1 from appointments a where a.contact_id = c.id and a.starts_at > now() - $1 * interval '1 month') and not exists (select 1 from deals d where d.contact_id = c.id)`;
const WHAT: Record<keyof typeof KEEP, [string, string]> = {
  messages: ['messages', `from messages x where at < now() - $1 * interval '1 month' and status not in ('Scheduled', 'Waiting', 'Sending')`], recordings: ['messages', `from messages x where at < now() - $1 * interval '1 month' and recordings <> '[]'`], forms: ['form_entries', `from form_entries x where at < now() - $1 * interval '1 month'`], contacts: ['contacts', `from contacts c where updated_at < now() - $1 * interval '1 month' and ${NEVER}`] };
/** Counts what is older than allowed, in the scope of one account. */
const old = async (q: Q, k: keyof typeof KEEP, months: number) => (await q.one(`select count(*) as n ${WHAT[k][1]}`, [months]))!.n as number;
/** Once an hour: deletes what is older than the agency allows, a thousand rows at a time. */
export async function retention() {
  let n = 0; for (const o of await tx(SYS, q => q.all(`select o.agency_id, o.value->'keep' as keep, a.id from agency_opts o join accounts a on a.agency_id = o.agency_id where o.key = 'compliance' and o.value ? 'keep'`))) for (const k of Object.keys(KEEP) as (keyof typeof KEEP)[]) {
    const m = Number(o.keep?.[k]) || 0; if (!m) continue; n += await tx({ scope: 'account', agency: o.agency_id, account: o.id }, async q => { await q.all(`select set_config('app.quiet', 'on', true)`); const l = (await q.all(`select ${k === 'contacts' ? 'c.id' : 'x.id'} ${WHAT[k][1]} limit 1000`, [m])).map(x => x.id); if (!l.length) return 0; await q.all(k === 'recordings' ? `update messages set recordings = '[]' where id = any($1::uuid[])` : `delete from ${WHAT[k][0]} where id = any($1::uuid[])`, [l]); await audit(q, null, null, 'Deleted old data', `${k}: ${l.length}`, { agency: o.agency_id, account: o.id }); return l.length });
  } return n;
}
const HIDE = /(_enc|_hash|hash|password|token|secret|hook)$/;
const AIS: Record<string, string[]> = { openai: ['OpenAI', 'Answers and texts by AI', 'United States'], gemini: ['Google', 'Answers, texts and films by AI', 'United States'], openrouter: ['OpenRouter', 'Passes texts on to AI companies', 'United States'], mistral: ['Mistral AI', 'Answers and texts by AI', 'France'], deepseek: ['DeepSeek', 'Answers and texts by AI', 'China'], groq: ['Groq', 'Answers and texts by AI', 'United States'], runway: ['Runway', 'Films by AI', 'United States'] };
/** Other companies that this agency really uses, seen from its connections. */
const helpers = async (q: Q, ag: string) => { const x = (await q.one(`select exists (select 1 from channels where agency_id = $1 and company = 'twilio' and kind in ('twilio', 'phone-twilio')) as twilio, array(select distinct company from channels where agency_id = $1 and company <> 'twilio' and (kind = 'twilio' or kind like 'phone-%') order by 1) as phones, exists (select 1 from channels where agency_id = $1 and kind in ('whatsapp', 'meta')) as meta, exists (select 1 from ai_usage where agency_id = $1 and model not like '%:%') as ai, array(select c from unnest($2::text[]) c where exists (select 1 from ai_usage where agency_id = $1 and model like c || ':%')) as ais, exists (select 1 from pay_logins where agency_id = $1 and kind = 'Stripe') as stripe, exists (select 1 from pay_logins where agency_id = $1 and kind = 'PayPal') as paypal`, [ag, Object.keys(AIS)]))!; return [x.twilio && ['Twilio', 'Calls and text messages', 'United States'], ...x.phones.map((k: string) => [NAMES[k] || k, 'Calls and text messages', '']), x.ai && ['Anthropic', 'Answers and texts by AI', 'United States'], ...x.ais.map((k: string) => AIS[k]), x.meta && ['Meta', 'Messages on WhatsApp, Messenger and Instagram', 'United States and Ireland'], x.stripe && ['Stripe', 'Payments by card', 'United States and Ireland'], x.paypal && ['PayPal', 'Payments', 'United States and Luxembourg']].filter(Boolean).map((l: any) => ({ name: l[0], what: l[1], where: l[2], auto: true })) };

export default async function (app: FastifyInstance) {
  const C = '/api/agency/compliance';
  app.get(C, async r => {
    const c = await agency(r), o = await tx(c.scope, q => opt(q, c.agency.id, 'compliance')), auto = await tx(SYS, q => helpers(q, c.agency.id));
    return { text: o.text || DPA, own: !!o.text, on: !!o.on, url: homeUrl(c.agency) + '/data-agreement', subs: o.subs || [], auto, keep: { messages: 0, recordings: 0, forms: 0, contacts: 0, ...o.keep }, choices: KEEP, accounts: await tx(c.scope, q => q.all('select id, name from accounts order by lower(name)')),
      people: await tx({ scope: 'auth' }, q => q.all(`select u.id, u.name, u.email, u.last_login, coalesce(s.totp_on, false) as two, bool_or(m.account_id is null) as top, max(m.role) filter (where m.account_id is null) as role, coalesce(array_agg(a.name order by a.name) filter (where a.id is not null), '{}') as places from memberships m join users u on u.id = m.user_id left join user_secrets s on s.user_id = u.id left join accounts a on a.id = m.account_id where m.agency_id = $1 group by u.id, s.totp_on order by top desc, lower(u.name) limit 300`, [c.agency.id])) };
  });
  app.put(C, async r => {
    const c = await agency(r), b = r.body as any, subs = (Array.isArray(b?.subs) ? b.subs : []).slice(0, 40).filter((s: any) => s?.name).map((s: any) => ({ name: text(s.name, 'the company', 120, 1, 'subs'), what: maybe(s.what, 'subs', 200) || '', where: maybe(s.where, 'subs', 120) || '' })); await tx(c.scope, async q => { await saveOpt(q, c.agency.id, 'compliance', { ...await opt(q, c.agency.id, 'compliance'), on: b?.on === true, text: b?.text && b.text !== DPA ? text(b.text, 'the text', 40000, 1, 'text') : null, subs }); await audit(q, r, c.me, 'Changed the data agreement', '', { agency: c.agency.id }) }); return {};
  });
  const keep = (b: any) => Object.fromEntries(Object.entries(KEEP).map(([k, l]) => [k, (l as readonly number[]).includes(Number(b?.[k])) ? Number(b[k]) : 0])) as Record<keyof typeof KEEP, number>;
  /** How much would go, before somebody says yes. */
  app.post(C + '/keep/try', async r => { const c = await agency(r), k = keep(r.body), n: Record<string, number> = {}; await limit('keep:' + c.agency.id, 30, 10); for (const a of await tx(c.scope, q => q.all('select id from accounts'))) await tx({ scope: 'account', agency: c.agency.id, account: a.id }, async q => { for (const x of Object.keys(k) as (keyof typeof KEEP)[]) if (k[x]) n[x] = (n[x] || 0) + await old(q, x, k[x]) }); return n });
  app.put(C + '/keep', async r => { const c = await agency(r), k = keep(r.body); if (c.role !== 'owner') fail(403, 'Only an owner can do this'); await tx(c.scope, async q => { await saveOpt(q, c.agency.id, 'compliance', { ...await opt(q, c.agency.id, 'compliance'), keep: k }); await audit(q, r, c.me, 'Changed how long data is kept', Object.entries(k).filter(x => x[1]).map(x => `${x[0]}: ${x[1]} months`).join(', ') || 'Forever', { agency: c.agency.id }) }); return {} });

  app.post(C + '/person', async r => { const c = await agency(r), m = email((r.body as any)?.email); await limit('person:' + c.agency.id, 60, 10); return { rows: await tx(c.scope, async q => { const l = await q.all('select f.*, a.name as account from find_person($1, $2) f join accounts a on a.id = f.account_id order by a.name', [c.agency.id, m]); await audit(q, r, c.me, 'Looked up a person', m, { agency: c.agency.id }); return l }) } });
  const links = async (q: Q) => (await q.all(`select table_name as t from information_schema.columns where table_schema = 'public' and column_name = 'contact_id' and table_name = any($1) order by 1`, [TABLES])).map(x => x.t as string), clean = (x: any) => Object.fromEntries(Object.entries(x).filter(([k]) => !HIDE.test(k) && k !== 'search'));
  app.get(C + '/person/:acc/:id', async (r, p) => {
    const c = await agency(r), a = id((r.params as any).acc), i = id((r.params as any).id), d = await tx({ scope: 'account', agency: c.agency.id, account: a, user: c.me.id }, async q => { const k = await q.one('select * from contacts where id = $1', [i]); if (!k) return null; const o: any = { contact: clean(k) }; for (const t of await links(q)) { const l = await q.all(`select row_to_json(x.*) as j from ${t === 'lw_private' ? OPENED : t + ' x'} where contact_id = $1${t === 'lw_private' ? ' and ' + SEEN : ''} limit 20000`, [i]); if (l.length) o[t] = l.map(x => clean(x.j)) } await audit(q, r, c.me, 'Exported the data of a person', k.name, { agency: c.agency.id, account: a }); return o }); if (!d) return fail(404, 'Not found');
    return p.type('application/json; charset=utf-8').header('content-disposition', 'attachment; filename="person.json"').send(JSON.stringify(d, null, 1));
  });
  app.delete(C + '/person/:acc/:id', async r => { const c = await agency(r), a = id((r.params as any).acc); await tx({ scope: 'account', agency: c.agency.id, account: a }, async q => { const k = { id: id((r.params as any).id) }; if (!await forget(q, k.id)) return fail(404, 'Not found'); await audit(q, r, c.me, 'Deleted a person for good', k.id, { agency: c.agency.id, account: a }) }); return {} });

  /** Everything of one client in one file that people and programs can read. Logins and keys are left out. */
  app.get(C + '/export/:id', async (r, p) => {
    const c = await agency(r), i = id((r.params as any).id), a = await tx(c.scope, q => q.one('select id, name, timezone, profile from accounts where id = $1', [i])); if (!a) return fail(404, 'Not found'); await limit('export:' + c.agency.id, 10, 60); const s = new PassThrough(), put = async (x: string) => { if (s.destroyed) throw new Error('stopped'); if (!s.write(x)) await Promise.race([once(s, 'drain'), once(s, 'close')]) };
    void tx({ scope: 'account', agency: c.agency.id, account: i, user: c.me.id }, async q => {
      await audit(q, r, c.me, 'Exported all data of a client', a.name, { agency: c.agency.id, account: i }); await put(`{"made":${JSON.stringify(new Date())},"account":${JSON.stringify(a)}`);
      for (const t of TABLES) { let last = '00000000-0000-0000-0000-000000000000', n = 0; for (;;) { const l = await q.all(`select row_to_json(x.*) as j, x.id from (select * from ${t === 'lw_private' ? OPENED : t} where id > $1${t === 'lw_private' ? ' and ' + SEEN : ''} order by id limit ${/^(files|assets|entry_files|ai_sources|documents)$/.test(t) ? 5 : 500}) x`, [last]); if (!l.length) break; last = l.at(-1)!.id; await put((n ? '' : `,\n"${t}":[`) + l.map(x => (n++ ? ',\n' : '') + JSON.stringify(clean(x.j))).join('')) } if (n) await put(']') } await put('}\n'); s.end();
    }, true).catch(e => { if (e.message !== 'stopped') console.error('export:', e.message); s.destroy(e) });
    return p.type('application/json; charset=utf-8').header('content-disposition', `attachment; filename="${a.name.normalize('NFKD').replace(/[^\w-]+/g, '-').slice(0, 40) || 'client'}-data.json"`).send(s);
  });

  app.get('/data-agreement', async (r, p) => {
    const s = await site(r), l = langIn(r); if (s.kind !== 'agency' || s.agency.status !== 'Active') return missing(p, l); await limit('report:' + r.ip, 120, 10);
    const h = await tx(SYS, async q => { const o = await opt(q, s.agency.id, 'compliance'); if (!o.on) return null; const co = await opt(q, s.agency.id, 'company'), name = co.legal || s.agency.name, subs = [...o.subs || [], ...await helpers(q, s.agency.id)], doc = String(o.text || DPA).replaceAll('{agency}', name).split(/\n{2,}|\n(?=## )/).map(b => { const [a, ...x] = b.split('\n'); return a!.startsWith('## ') ? `<h2>${esc(a!.slice(3))}</h2>${x.length ? `<p>${esc(x.join('\n')).replace(/\n/g, '<br>')}</p>` : ''}` : `<p>${esc(b).replace(/\n/g, '<br>')}</p>` }).join('');
      return await sheet(q, s.agency, { lang: l, title: t(l, 'Agreement on data processing'), body: `<h1>${esc(t(l, 'Agreement on data processing'))}</h1>${doc}<h2>${esc(t(l, 'Companies that help'))}</h2>${subs.length ? `<table><thead><tr><th>${esc(t(l, 'Company'))}</th><th>${esc(t(l, 'What for'))}</th><th>${esc(t(l, 'Where'))}</th></tr></thead><tbody>${subs.map((x: any) => `<tr><td>${esc(x.name)}</td><td>${esc(x.auto ? t(l, x.what) : x.what)}</td><td>${esc(x.auto ? t(l, x.where) : x.where)}</td></tr>`).join('')}</tbody></table>` : `<p>${esc(t(l, 'No other companies are used.'))}</p>`}` }) }); return h ? html(p, h) : missing(p, l);
  });
}
