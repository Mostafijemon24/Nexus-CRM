// Numbers of all clients in one view, how each account is doing, and the monthly report that a client gets by email.
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from '../db.ts';
import { esc } from '../draw.ts';
import { agency, agencyHost, audit, email, fail, id, limit, maybe, oneOf, site, type Agency } from '../http.ts';
import { urlFor } from '../config.ts';
import { show } from '../pay/money.ts';
import { html, missing } from '../routes/public.ts';
import { LANGS, langOf, t } from '../words.ts';
import { agencyMail, langIn, page, sheet, SYS, whole } from './base.ts';
import { oneCur } from '../more1/rates.ts';
import { bossesOf } from './guard.ts';
import { fileName, pdfOn, titleOf, toPdf } from '../bits/pdf.ts';

export type Numbers = { account_id: string; leads: number; booked: number; showed: number; calls: number; missed: number; msgs_in: number; msgs_out: number; failed: number; income: Record<string, number>; reply: number | null; last_at: string | null };
const numbers = (q: Q, ag: string, a: string, b: string) => q.all<Numbers>('select * from agency_numbers($1, $2, $3)', [ag, a, b]);
/** What is wrong with an account right now, in plain words. Needs system scope. */
export async function troubles(q: Q, ag: string) {
  const l = new Map<string, string[]>(), add = (i: string, s: string) => { const x = l.get(i) || []; if (!x.includes(s)) x.push(s); l.set(i, x) };
  for (const x of await q.all(`select account_id as id, 'Sending is paused' as s from send_stops where agency_id = $1 and ended_at is null and account_id is not null union all select account_id, case when kind = 'twilio' or kind like 'phone-%' then 'The phone connection has an error' else 'The mailbox has an error' end from channels where agency_id = $1 and error is not null union all select account_id, 'A connected service has an error' from connections where agency_id = $1 and account_id is not null and error is not null
    union all select account_id, 'The plan is not paid' from plan_subs where agency_id = $1 and account_id is not null and status in ('Late', 'Paused') and not free union all select account_id, 'The last backup did not work' from (select distinct on (account_id) account_id, status from backups where agency_id = $1 and level = 'account' and status in ('Completed', 'Failed') order by account_id, created_at desc) b where status = 'Failed'`, [ag])) add(x.id, x.s);
  for (const x of await numbers(q, ag, new Date(Date.now() - 14 * 86400_000).toISOString(), new Date().toISOString())) { if (!x.last_at || Date.parse(x.last_at) < Date.now() - 14 * 86400_000) add(x.account_id, 'Nothing has happened for two weeks'); if (x.msgs_out + x.failed >= 20 && x.failed / (x.msgs_out + x.failed) > .2) add(x.account_id, 'Many messages fail') } return l;
}
const monthOf = (d: Date, back: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1)).toISOString().slice(0, 10);
/** Makes the report of a month once. A second try finds the first one. */
export async function make(q: Q, ag: string, acc: string, month: string, again = false) {
  const next = monthOf(new Date(month + 'T00:00:00Z'), -1), before = monthOf(new Date(month + 'T00:00:00Z'), 1), data = { now: (await numbers(q, ag, month, next)).find(x => x.account_id === acc), was: (await numbers(q, ag, before, month)).find(x => x.account_id === acc) };
  return (await q.one(`insert into client_report_runs (agency_id, account_id, month, data) values ($1, $2, $3, $4) on conflict (account_id, month) do update set data = case when $5 then excluded.data else client_report_runs.data end returning *, month::text as month`, [ag, acc, month, data, again]))!;
}
/** The finished page of one month. */
const paperOf = (q: Q, g: Agency, x: any, l: string) => sheet(q, g, { lang: l, title: `${t(l, 'Monthly report')} · ${x.name}`, body: reportBody(x, x.name, x.note, l) });
/** The file for the email. Without it the email still has the link. */
export const fileOf = async (html: () => Promise<string>) => { if (!pdfOn()) return []; try { const h = await html(); return [{ name: fileName(titleOf(h)), type: 'application/pdf', data: await toPdf(h) }] } catch (e) { console.error('pdf left out:', (e as Error).message); return [] } };
async function sendOne(g: Agency, run: any, name: string, to: string[], lang: string, note: string | null = null) {
  const files = await fileOf(() => tx(SYS, q => paperOf(q, g, { ...run, name, note }, lang)));
  const m = new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(run.month)), errors: string[] = [], ok: string[] = [];
  for (const x of to) { const e = await agencyMail(g, { to: x, subject: `${t(lang, 'Your monthly report')}: ${m}`, text: `${t(lang, 'Here is what happened in your account last month.')}\n${name}, ${m}\n\n${urlFor(agencyHost(g))}/client-report/${run.code}\n\n${g.name}`, files }); if (e) errors.push(e); else ok.push(x) }
  await tx(SYS, q => q.all('update client_report_runs set sent_to = $2, sent_at = case when cardinality($2::text[]) > 0 then now() end, error = $3 where id = $1', [run.id, ok, errors[0] || null])); return errors[0] || null;
}
/** Once an hour: every client whose day has come and who has no report of last month yet. */
export async function monthly(now = new Date()) {
  const month = monthOf(now, 1), l = await tx(SYS, q => q.all(`select c.*, a.name from client_reports c join accounts a on a.id = c.account_id and a.status = 'Active' where c.is_on and c.day <= $1 and not exists (select 1 from client_report_runs x where x.account_id = c.account_id and x.month = $2 and (x.sent_at is not null or x.created_at < now() - interval '5 days')) limit 500`, [now.getUTCDate(), month])); let n = 0;
  for (const c of l) { const x = await tx(SYS, async q => { if (!(await q.one('select pg_try_advisory_xact_lock(hashtext($1)) as ok', ['client-report:' + c.account_id]))!.ok) return null; const run = await make(q, c.agency_id, c.account_id, month); if (run.sent_at) return null; return { run, g: (await q.one<Agency>('select * from agencies where id = $1', [c.agency_id]))! } }); if (x && x.g.status === 'Active' && !await sendOne(x.g, x.run, c.name, c.emails, langOf(c.lang), c.note)) n++ } return n;
}
/** Labs: on Mondays, which clients need attention. */
export async function digest(now = new Date()) {
  if (now.getUTCDay() !== 1) return 0; const week = now.toISOString().slice(0, 10); let n = 0;
  for (const o of await tx(SYS, q => q.all(`select o.agency_id, o.value from agency_opts o join agencies a on a.id = o.agency_id and a.status = 'Active' where o.key = 'labs' and (o.value->>'digest')::boolean and o.value->>'week' is distinct from $1`, [week]))) {
    const x = await tx(SYS, async q => { if (!await q.one(`update agency_opts set value = value || jsonb_build_object('week', $2::text) where agency_id = $1 and key = 'labs' and value->>'week' is distinct from $2 returning 1`, [o.agency_id, week])) return null; const l = await troubles(q, o.agency_id), names = new Map((await q.all('select id, name from accounts where agency_id = $1', [o.agency_id])).map(a => [a.id, a.name])); return { g: (await q.one<Agency>('select * from agencies where id = $1', [o.agency_id]))!, to: await bossesOf(q, o.agency_id), lines: [...l].map(([i, s]) => `${names.get(i)}: ${s.join(', ')}`), all: names.size } }); if (!x) continue;
    for (const to of x.to) if (!await agencyMail(x.g, { to, subject: 'Your clients this week', text: `${x.lines.length ? `${x.lines.length} of ${x.all} clients need attention:\n\n${x.lines.map(s => '- ' + s).join('\n')}` : `All ${x.all} clients are doing well.`}\n\n${urlFor(agencyHost(x.g))}/#a-reports` })) n++;
  } return n;
}
export const replyText = (s: number | null, lang: string) => { if (s == null) return '–'; const f = (n: number, u: string) => new Intl.NumberFormat(lang, { style: 'unit', unit: u, unitDisplay: 'long', maximumFractionDigits: 0 }).format(n); return s < 5400 ? f(Math.max(1, Math.round(s / 60)), 'minute') : s < 172800 ? f(Math.round(s / 3600), 'hour') : f(Math.round(s / 86400), 'day') };
function reportBody(run: any, name: string, note: string | null, lang: string) {
  const w = (s: string) => esc(t(lang, s)), n = run.data.now as Numbers, p = run.data.was as Numbers, num = (v: number) => new Intl.NumberFormat(lang).format(v), box = (l: string, k: keyof Numbers) => { const a = Number(n?.[k] || 0), b = Number(p?.[k] || 0); return `<div><span>${w(l)}</span><strong>${num(a)}</strong><em>${w('Month before')}: ${num(b)}</em></div>` }, m = new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(run.month)), cur = [...new Set([...Object.keys(n?.income || {}), ...Object.keys(p?.income || {})])];
  return `<h1>${esc(name)}</h1><p class="mut">${w('Monthly report')} · ${esc(m)}</p>${note ? `<p>${esc(note).replace(/\n/g, '<br>')}</p>` : ''}<div class="big">${box('New contacts', 'leads')}${box('Bookings', 'booked')}${box('Calls', 'calls')}${box('Messages received', 'msgs_in')}${box('Messages sent', 'msgs_out')}<div><span>${w('Usual reply time')}</span><strong style="font-size:20px">${esc(replyText(n?.reply ?? null, lang))}</strong><em>${w('Month before')}: ${esc(replyText(p?.reply ?? null, lang))}</em></div></div>${cur.length ? `<h2>${w('Income')}</h2><table><thead><tr><th>${w('Currency')}</th><th class="n">${esc(m)}</th><th class="n">${w('Month before')}</th></tr></thead><tbody>${cur.map(c => `<tr><td>${esc(c)}</td><td class="n">${esc(show(n?.income?.[c] || 0, c, lang))}</td><td class="n">${esc(show(p?.income?.[c] || 0, c, lang))}</td></tr>`).join('')}</tbody></table>` : ''}<footer>${w('All numbers come from the account itself. Months begin at midnight UTC.')}</footer>`;
}

export default async function (app: FastifyInstance) {
  const R = '/api/agency/reports';
  app.get(R, async r => {
    const c = await agency(r), d = oneOf(String((r.query as any).days || '30'), ['7', '30', '90'] as const, 'a period'), now = Date.now(), at = (n: number) => new Date(now - n * Number(d) * 86400_000).toISOString();
    const main = await tx(c.scope, async q => ({ rows: await numbers(q, c.agency.id, at(1), at(0)), was: await numbers(q, c.agency.id, at(2), at(1)), weeks: await q.all('select week::text, leads, booked from agency_weeks($1, 12)', [c.agency.id]), accounts: await q.all('select id, name, status from accounts order by lower(name)'), sched: await q.all('select * from client_reports'), used: await q.all(`select account_id, sum(price) as price, sum(cost) as cost, currency from usage where at >= $1 and account_id is not null group by account_id, currency`, [at(1)]) })), bad = await tx(SYS, q => troubles(q, c.agency.id)), sum = (l: Numbers[], k: keyof Numbers) => l.reduce((n, x) => n + Number(x[k] || 0), 0), one = await tx(c.scope, q => oneCur(q, c.agency.id, (r.query as any).cur, [main.rows.map(x => x.income || {}), main.was.map(x => x.income || {})]));
    return { days: Number(d), one, totals: Object.fromEntries((['leads', 'booked', 'calls', 'msgs_in', 'msgs_out'] as const).map(k => [k, [sum(main.rows, k), sum(main.was, k)]])), weeks: main.weeks, rows: main.accounts.map(a => ({ ...main.rows.find(x => x.account_id === a.id), sum: one.want ? one.sums[main.rows.findIndex(x => x.account_id === a.id)] ?? 0 : null, id: a.id, name: a.name, status: a.status, bad: bad.get(a.id) || [], report: main.sched.find(s => s.account_id === a.id) || null, usage: main.used.filter(u => u.account_id === a.id).map(u => ({ currency: u.currency, cost: Number(u.cost), price: Number(u.price) })) })) };
  });
  const mine = async (c: { scope: any }, i: unknown) => await tx(c.scope, q => q.one('select id, name from accounts where id = $1', [id(i)])) || fail(404, 'Not found');
  app.put(R + '/clients/:id', async r => { const c = await agency(r), a = await mine(c, (r.params as any).id), b = r.body as any, l = [...new Set(String(b?.emails || '').split(/[\s,;]+/).filter(Boolean).map(x => email(x, 'emails')))]; if (!l.length) fail(400, 'Enter at least one email address', 'emails'); if (l.length > 10) fail(400, 'Enter up to 10 email addresses', 'emails'); await tx(c.scope, async q => { await q.all('insert into client_reports (account_id, agency_id, is_on, emails, day, note, lang) values ($1, $2, $3, $4, $5, $6, $7) on conflict (account_id) do update set is_on = excluded.is_on, emails = excluded.emails, day = excluded.day, note = excluded.note, lang = excluded.lang', [a.id, c.agency.id, b.is_on !== false, l, whole(b.day, 1, 28, 1), maybe(b.note, 'note', 2000), LANGS.includes(b.lang) ? b.lang : 'en']); await audit(q, r, c.me, 'Changed the monthly report', a.name, { agency: c.agency.id, account: a.id }) }); return {} });
  app.get(R + '/runs', async r => { const c = await agency(r); return await tx(c.scope, async q => ({ base: urlFor(agencyHost(c.agency)) + '/client-report/', rows: await q.all('select x.id, x.month::text, x.code, x.sent_to, x.sent_at, x.error, a.name from client_report_runs x join accounts a on a.id = x.account_id order by x.month desc, a.name limit 50 offset $1', [page(r)]), total: (await q.one('select count(*) as n from client_report_runs'))!.n })) });
  /** Makes the report of a month now, to look at it or to send it. */
  app.post(R + '/clients/:id/now', async r => {
    const c = await agency(r), a = await mine(c, (r.params as any).id), b = r.body as any, m = /^\d{4}-(0[1-9]|1[0-2])$/.test(b?.month || '') ? b.month + '-01' : monthOf(new Date(), 1); if (m > monthOf(new Date(), 0)) fail(400, 'This month has not begun yet', 'month'); await limit('client-report:' + c.agency.id, 100, 60);
    const x = await tx(c.scope, async q => ({ run: await make(q, c.agency.id, a.id, m, true), s: await q.one('select * from client_reports where account_id = $1', [a.id]) })), url = `${urlFor(agencyHost(c.agency))}/client-report/${x.run.code}`; if (!b?.send) return { url };
    if (!x.s) return fail(409, 'Choose first who gets the report'); await limit('client-report-send:' + a.id, 3, 60); const e = await sendOne(c.agency, x.run, a.name, x.s.emails, langOf(x.s.lang), x.s.note); if (e) return fail(502, e); return { url, sent: x.s.emails.length };
  });
  app.get('/client-report/:code', async (r, p) => {
    const s = await site(r), code = String((r.params as any).code); if (s.kind !== 'agency' || s.agency.status !== 'Active' || !/^[0-9a-f]{36}$/.test(code)) return missing(p, langIn(r)); await limit('report:' + r.ip, 120, 10);
    const h = await tx(SYS, async q => { const x = await q.one(`select x.*, x.month::text as month, a.name, c.note, c.lang from client_report_runs x join accounts a on a.id = x.account_id left join client_reports c on c.account_id = x.account_id where x.code = $1 and x.agency_id = $2`, [code, s.agency.id]); if (!x) return null; const l = langOf((r.query as any).lang || x.lang || langIn(r)); return await paperOf(q, s.agency, x, l) }); return h ? html(p, h) : missing(p, langIn(r));
  });
}
