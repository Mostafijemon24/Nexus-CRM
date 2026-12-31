// Lead forms in ads: the list of forms, what each question becomes, and the leads themselves.
import type { FastifyInstance } from 'fastify';
import { j } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, id, isId, limit, maybe } from '../http.ts';
import { notify } from '../notify.ts';
import { rulesOf, tidy } from '../people/clean.ts';
import { PEOPLE } from '../routes/deals.ts';
import { channel, clean, personFor, secret, type At } from '../talk.ts';
import { pageToken } from '../meta/base.ts';
import { every, graph, MetaError } from '../meta/graph.ts';
import { here, inside, missing, pagesOf, SYS, uses } from './desk.ts';

export type Question = { key: string; label: string; type: string; options?: { key: string; value: string }[] };
export type Lead = { ext: string; form: string; ad: string | null; at: Date; data: { name: string; values: string[] }[]; checks: { key: string; yes: boolean }[]; /** where the form was filled in */ ig?: boolean };
type Names = { ad: string; campaign: string; campaign_id: string | null } | null;
const LF = 'created_time,id,ad_id,form_id,field_data,custom_disclaimer_responses,platform', CONSENT = ['Email', 'SMS', 'Calls', 'WhatsApp', 'Messenger'], FLAG: Record<string, string> = { Email: 'no_email', SMS: 'no_sms', Calls: 'no_calls', WhatsApp: 'no_wa', Messenger: 'no_dm' };
/** `platform` tells Facebook from Instagram. When Meta does not know the field, the lead is worth more than its source. */
const fields = async <T>(ask: (f: string) => Promise<T>) => { try { return await ask(LF) } catch (e: any) { if (e.code !== 100) throw e; return await ask(LF.replace(',platform', '')) } };
const readLead = (x: any, form: string): Lead => ({ ext: String(x.id), form: String(x.form_id || form), ad: x.ad_id ? String(x.ad_id) : null, ig: /^(ig|instagram)$/i.test(String(x.platform || '')), at: x.created_time && !isNaN(Date.parse(x.created_time)) ? new Date(x.created_time) : new Date(), data: (x.field_data || []).map((f: any) => ({ name: String(f.name || ''), values: (Array.isArray(f.values) ? f.values : [f.values]).filter((v: any) => v !== null && v !== undefined).map(String) })), checks: (x.custom_disclaimer_responses || []).map((c: any) => ({ key: String(c.checkbox_key), yes: c.is_checked === true || c.is_checked === '1' || c.is_checked === 'true' || c.is_checked === 1 })) });
/** What stands in the way, with what to do about it. */
export function leadWhy(e: any) { return e?.gone ? 'The Facebook login is not valid any more. Connect it again.' : e?.code === 10 || e?.code >= 200 && e?.code < 300 || e?.code === 100 && /permission|exist/i.test(e.message) ? 'Meta does not let this login read the leads of this page. The person who logged in needs access in the Leads Access Manager of the business at Meta, and so does this program. Give both access there, then check again.' : String(e?.message || 'Meta did not answer').slice(0, 300) }

/* ---- Questions ---- */
const KIND: Record<string, string> = { EMAIL: 'email', WORK_EMAIL: 'email', PHONE: 'phone', PHONE_OTP: 'phone', USER_PROVIDED_PHONE_NUMBER: 'phone', WHATSAPP_NUMBER: 'phone', WORK_PHONE_NUMBER: 'phone', FULL_NAME: 'name', FIRST_NAME: 'first', LAST_NAME: 'last', COMPANY_NAME: 'company' }, NAMED: Record<string, string> = { email: 'EMAIL', work_email: 'WORK_EMAIL', phone_number: 'PHONE', phone: 'PHONE', full_name: 'FULL_NAME', first_name: 'FIRST_NAME', last_name: 'LAST_NAME', company_name: 'COMPANY_NAME', whatsapp_number: 'WHATSAPP_NUMBER', work_phone_number: 'WORK_PHONE_NUMBER' };
const words = (k: string) => { const s = k.replace(/_/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1) };
/** The first good guess: by the kind of the question, else a field of the account with the same name. Each field only once. */
export function guess(l: Question[], fields: { key: string; label: string }[]) { const m: Record<string, string> = {}, used = new Set<string>(); for (const x of l) { const f = fields.find(f => f.label.trim().toLowerCase() === x.label.trim().toLowerCase()), to = KIND[x.type] || (f ? 'custom.' + f.key : ''); if (to && !used.has(to)) { m[x.key] = to; used.add(to) } } return m }
const questions = (l: any): Question[] => (Array.isArray(l) ? l : []).slice(0, 100).map((x: any) => ({ key: String(x.key || x.id || ''), label: clean(x.label || words(String(x.key || '')), 300), type: String(x.type || 'CUSTOM'), ...(Array.isArray(x.options) && x.options.length ? { options: x.options.slice(0, 200).map((o: any) => ({ key: String(o.key ?? o.value ?? ''), value: clean(o.value ?? o.key, 200) })) } : {}) })).filter(x => x.key);
export type Answer = { key: string; q: string; a: string };
/** The answers with the words of the form instead of its keys. */
export const answersOf = (qs: Question[], data: Lead['data']): Answer[] => data.map(f => { const x = qs.find(q => q.key === f.name); return { key: f.name, q: x?.label || words(f.name), a: clean(f.values.map(v => x?.options?.find(o => o.key === v)?.value || v).join(', '), 5000) } });
export type Plan = { name: string; email: string; phone: string; company: string; custom: Record<string, string> };
export function planOf(map: Record<string, string>, l: Answer[]): Plan {
  const g: Record<string, string> = {}, custom: Record<string, string> = {}; for (const a of l) { const to = map[a.key]; if (!to || !a.a) continue; if (to.startsWith('custom.')) custom[to.slice(7)] ??= a.a; else g[to] ??= a.a }
  const mail = (g.email || '').trim().toLowerCase(); return { name: clean(g.name || [g.first, g.last].filter(Boolean).join(' '), 160).trim(), email: /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(mail) ? mail : '', phone: (g.phone || '').replace(/^p:/, '').slice(0, 40), company: clean(g.company, 160).trim(), custom };
}
const day = (s: string) => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(s) || null; if (m) return `${m[1]}-${m[2]}-${m[3]}`; const u = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(s); if (!u) return null; const d = `${u[3]}-${u[1]}-${u[2]}`; return isNaN(Date.parse(d)) ? null : d }; // Meta writes a birthday as month/day/year
const typed = (f: any, s: string): unknown => f.type === 'toggle' ? /^(true|yes|1|on)$/i.test(s) : f.type === 'number' ? Number.isFinite(Number(s.replace(/[\s,]/g, ''))) ? Number(s.replace(/[\s,]/g, '')) : undefined : f.type === 'select' ? f.options.find((o: string) => o.toLowerCase() === s.toLowerCase()) : f.type === 'date' ? day(s) || undefined : s.slice(0, 2000);

/* ---- Forms ---- */
export const putForm = async (q: Q, at: At, page: string, f: { ext: string; name: string; status: string | null; questions: Question[] }) => {
  const old = await q.one('select * from lead_forms where ext_id = $1 for update', [f.ext]), fields = await q.all('select key, label from custom_fields'), qs = f.questions.length ? f.questions : old?.questions || [], map = old?.mapped ? old.map : guess(qs, fields);
  return (await q.one('insert into lead_forms (agency_id, account_id, page, ext_id, name, status, questions, map, seen_at) values ($1, $2, $3, $4, $5, $6, $7, $8, now()) on conflict (account_id, ext_id) do update set page = excluded.page, name = excluded.name, status = coalesce(excluded.status, lead_forms.status), questions = excluded.questions, map = excluded.map, seen_at = now() returning *', [at.agency, at.account, page, f.ext, f.name || 'Form', f.status, j(qs), map]))!;
};
const formOf = (x: any) => ({ ext: String(x.id), name: clean(x.name, 200), status: x.status ? String(x.status) : null, questions: questions(x.questions) });
/** Reads the forms of one page. Returns what went wrong, or null. */
export async function syncForms(at: At, page: string): Promise<string | null> {
  const S = inside(at), c = await tx(S, q => channel(q, 'meta')), p = pagesOf(c).find(p => p.id === page), k = c && secret(c).pages?.[page]; if (!c || !p || !k || !uses(p, 'leads')) return null; let error: string | null = null;
  try { const l = (await every(k, `${page}/leadgen_forms?fields=id,name,status,questions&limit=50`, 500)).map(formOf); await tx(S, async q => { for (const f of l) await putForm(q, at, page, f) }) } catch (e: any) { error = leadWhy(e) }
  await tx(S, q => q.all('update channels set state = state || $2 where id = $1', [c.id, { ['f:' + page]: new Date().toISOString(), ['fe:' + page]: error || '' }])); return error;
}

/* ---- One lead ---- */
/** The names of the ad and its campaign. Known ads are not asked for again. */
async function names(S: any, ad: string | null): Promise<Names> {
  if (!ad) return null; const k = await tx(S, async q => { const x = await q.one(`select ad, campaign, campaign_id from leads where ad_id = $1 and ad is not null limit 1`, [ad]); if (x) return { x }; const c = await channel(q, 'meta'); return { t: c && secret(c).token as string } }); if (k.x) return { ad: k.x.ad, campaign: k.x.campaign || '', campaign_id: k.x.campaign_id }; if (!k.t) return null;
  // The person may not manage the ad account. The lead comes in all the same, only without these names.
  return await graph(k.t, `${ad}?fields=name,campaign{id,name}`).then(x => ({ ad: clean(x?.name, 200), campaign: clean(x?.campaign?.name, 200), campaign_id: x?.campaign?.id ? String(x.campaign.id) : null }), e => { if (e.again) throw e; return null });
}
export async function askLead(scope: any, n: { ours: string; body: any }) {
  const b = n.body, ext = String(b.leadgen_id || ''); if (!ext) return null;
  const got = await tx(scope, async q => { const known = await q.one('select id, test, how from leads where ext_id = $1', [ext]); if (known) { if (known.test && known.how !== 'News') await q.all(`update leads set how = 'News' where id = $1`, [known.id]); return null } const p = pagesOf(await channel(q, 'meta')).find(p => p.id === n.ours); if (!p || !uses(p, 'leads')) return null; return { ...(await pageToken(q, 'Facebook', n.ours)), form: await q.one('select id, test_id from lead_forms where ext_id = $1', [String(b.form_id || '')]) } }); if (!got) return null;
  if (got.form?.test_id === 'wait') { const { Later } = await import('../meta/in.ts'); throw new Later('A test lead is being made') }
  let lead: Lead; try { lead = readLead(await fields(f => graph(got.token, `${ext}?fields=${f}`)), String(b.form_id || '')) } catch (e: any) { await tx(scope, q => got.form ? q.all('update lead_forms set error = $2 where id = $1', [got.form.id, leadWhy(e)]) : q.all(`update channels set state = state || $1 where kind = 'meta'`, [{ ['fe:' + n.ours]: leadWhy(e) }])); throw e }
  const form = got.form ? null : await graph(got.token, `${lead.form}?fields=id,name,status,questions`).then(formOf, e => { if (e.again) throw e; return null }); return { lead, form, names: await names(scope, lead.ad || (b.ad_id ? String(b.ad_id) : null)) };
}
export async function takeLead(q: Q, at: At, n: { ours: string; body: any }, x: { lead: Lead; form: any; names: Names } | null) {
  if (!x) return; const f = await q.one('select * from lead_forms where ext_id = $1 for update', [x.lead.form]) || await putForm(q, at, n.ours, x.form || { ext: x.lead.form, name: 'Form', status: null, questions: x.lead.data.map(d => ({ key: d.name, label: words(d.name), type: NAMED[d.name] || 'CUSTOM' })) }); if (!f.is_on) return;
  await keepLead(q, at, f, x.lead, x.names, 'News');
}
/** Stores a lead and makes a person, a deal and a note out of it. Returns null when it was here already. */
export async function keepLead(q: Q, at: At, f: any, l: Lead, n: Names, how: 'News' | 'Poll' | 'Import'): Promise<{ id: string; contact: string | null } | null> {
  const list = answersOf(f.questions, l.data), test = l.ext === f.test_id || list.some(a => a.a.startsWith('<test lead:')), checks = l.checks.map(c => ({ ...c, text: (f.checks as any[]).find(x => x.key === c.key)?.text || '' }));
  const row = await q.one('insert into leads (agency_id, account_id, form_id, ext_id, answers, ad, campaign, at, ad_id, campaign_id, checks, test, how) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) on conflict (account_id, ext_id) do nothing returning id', [at.agency, at.account, f.id, l.ext, j(list), n?.ad || null, n?.campaign || null, l.at, l.ad, n?.campaign_id || null, j(checks), test, how]); if (!row) return null;
  await q.all('update lead_forms set error = null where id = $1 and error is not null', [f.id]); if (test) return { id: row.id, contact: null };
  const was = (await q.one(`select current_setting('app.quiet', true) as x`))!.x || '', quiet = (v: string) => q.all(`select set_config('app.quiet', $1, true)`, [v]); if (how === 'Import') await quiet('on');
  const p = planOf(f.map, list), neat = tidy({ name: p.name, phone: p.phone, company: p.company }, await rulesOf(q)), name = neat.name || '', phone = neat.phone || '', company = neat.company || ''; let contact: string | null = null, fresh = false;
  if (p.email || phone) {
    // Somebody who is known by one of the two is not made a second time.
    contact = p.email ? await personFor(q, at, { email: p.email, source: '', make: false }) : null; if (!contact && phone) { const y = await personFor(q, at, { phone, source: '', make: false }), k = y && p.email ? await q.one('select email from contacts where id = $1', [y]) : null; if (y && !(k?.email && k.email.toLowerCase() !== p.email)) contact = y }
  }
  if (!contact) { contact = (await q.one('insert into contacts (agency_id, account_id, name, email, phone, source) values ($1, $2, $3, $4, $5, $6) returning id', [at.agency, at.account, name || p.email || phone || 'Somebody from an ad', p.email || null, phone || null, f.net === 'LinkedIn' ? 'LinkedIn form' : l.ig ? 'Instagram form' : 'Facebook form']))!.id as string; fresh = true }
  const defs = await q.all('select key, type, options from custom_fields'), custom: Record<string, unknown> = {}; for (const [k, v] of Object.entries(p.custom)) { const d = defs.find(d => d.key === k), y = d && typed(d, v); if (y !== undefined && y !== null) custom[k] = y }
  await q.all(`update contacts set phone = coalesce(phone, nullif($2, '')), email_said = case when phone is not null and email is null and not $9 then lower(nullif($3, '')) else email_said end, email = coalesce(email, nullif($3, '')), company = coalesce(company, nullif($4, '')), name = case when $5 <> '' and (name = email or name = phone) then $5 else name end, custom = $6::jsonb || custom, tags = array(select distinct unnest(tags || $7::text[])), owner_id = coalesce(owner_id, (select user_id from memberships where user_id = $8 limit 1)), updated_at = now() where id = $1`, [contact, phone, p.email, company, name, custom, f.tag ? [f.tag] : [], f.owner_id, fresh]);
  // A box that was ticked is kept as proof. An earlier "no" of the same person is not undone by it.
  const ticked: string[] = []; for (const c of f.checks as { key: string; text: string; what: string }[]) { const said = l.checks.find(x => x.key === c.key); if (!c.what || !CONSENT.includes(c.what) || !said) continue; if (said.yes) { ticked.push(c.what); await q.all('insert into rp_consents (agency_id, account_id, contact_id, person, what, given, how, words) values ($1, $2, $3, $4, $5, true, $6, $7)', [at.agency, at.account, contact, p.email || phone || name, c.what, `Form in an ad: ${f.name}`.slice(0, 200), c.text || c.key]) } }
  if (fresh) for (const c of f.checks as { key: string; what: string }[]) if (FLAG[c.what] && !ticked.includes(c.what) && l.checks.some(x => x.key === c.key)) { await quiet('on'); await q.all(`update contacts set ${FLAG[c.what]} = true where id = $1`, [contact]); await quiet(how === 'Import' ? 'on' : was) }
  await q.all('select route_contact($1)', [contact]); let deal: string | null = null;
  if (f.stage_id) { const s = await q.one('select id, pipeline_id from stages where id = $1', [f.stage_id]); if (s && !await q.one(`select 1 from deals where contact_id = $1 and pipeline_id = $2 and status = 'Open'`, [contact, s.pipeline_id])) deal = (await q.one(`insert into deals (agency_id, account_id, pipeline_id, stage_id, contact_id, name, value, source, owner_id, position) select $1, $2, $3, $4, c.id, left(c.name, 160), $6, $7, c.owner_id, (select coalesce(min(position), 0) - 1 from deals where stage_id = $4) from contacts c where c.id = $5 returning id`, [at.agency, at.account, s.pipeline_id, s.id, contact, f.value, String(f.name).slice(0, 80)]))?.id || null }
  if (f.note) await q.all('insert into notes (agency_id, account_id, contact_id, body, created_at) values ($1, $2, $3, $4, $5)', [at.agency, at.account, contact, [`Form in an ad: ${f.name}`, n?.campaign ? `Campaign: ${n.campaign}` : null, n?.ad ? `Ad: ${n.ad}` : null, '', ...list.map(a => `${a.q}: ${a.a}`)].filter(x => x !== null).join('\n').slice(0, 10_000), l.at]);
  await q.all(`insert into rp_touches (agency_id, account_id, contact_id, kind, source, medium, campaign, content, class, at) values ($1, $2, $3, 'form', $9, $4, $5, $6, $7, $8)`, [at.agency, at.account, contact, l.ad || f.net === 'LinkedIn' ? 'paid' : 'social', n?.campaign || null, n?.ad || null, l.ad || f.net === 'LinkedIn' ? 'Paid' : 'Social', l.at, l.ig ? 'Instagram' : f.net || 'Facebook']);
  await q.all('update leads set contact_id = $2, deal_id = $3, fresh = $4 where id = $1', [row.id, contact, deal, fresh]);
  await q.all('select emit($1, $2, $3, $4, $5)', [at.agency, at.account, 'lead_form', contact, j({ form: f.id, form_ext: f.ext_id, form_name: f.name, lead: row.id, campaign: n?.campaign || '', ad: n?.ad || '', text: list.map(a => `${a.q}: ${a.a}`).join('\n').slice(0, 5000), hook: { form: f.name, campaign: n?.campaign || '', ad: n?.ad || '', ...Object.fromEntries(list.map(a => [a.key.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'answer', a.a])) } })]);
  if (how === 'Import') await quiet(was); else if (f.tell) await notify(q, at, { kind: 'ad_lead', title: 'New lead from an ad', text: [name || p.email || phone, f.name].filter(Boolean).join(', '), go: 'contact/' + contact, contact });
  return { id: row.id, contact };
}

/* ---- What we missed, and older leads ---- */
/** Asks for the leads of one form since a moment. */
async function fetchLeads(at: At, form: string, since: Date, how: 'Poll' | 'Import'): Promise<number> {
  const S = inside(at), g = await tx(S, async q => { const f = await q.one('select * from lead_forms where id = $1', [form]); return f && { f, t: (await pageToken(q, 'Facebook', f.page)).token } }); if (!g) return 0;
  const filter = encodeURIComponent(JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(+since / 1000) }])), l = (await fields(x => every(g.t, `${g.f.ext_id}/leads?fields=${x}&limit=100&filtering=${filter}`, how === 'Import' ? 5000 : 500))).map(x => readLead(x, g.f.ext_id)).sort((a, b) => +a.at - +b.at);
  const have = new Set((await tx(S, q => q.all('select ext_id from leads where ext_id = any($1)', [l.map(x => x.ext)]))).map(x => x.ext_id)); let n = 0;
  for (const x of l) if (!have.has(x.ext)) { const m = await names(S, x.ad).catch(() => null); if (await tx(S, async q => { const f = await q.one('select * from lead_forms where id = $1', [form]); return f?.is_on ? await keepLead(q, at, f, x, m, how) : null })) n++ } return n;
}
/** The safety net: forms every six hours, leads every 15 minutes. The first time only marks the moment; older leads are fetched when somebody asks for them. */
export async function pollLeads(only?: At): Promise<void> {
  for (const x of await tx(SYS, q => q.all(`select c.agency_id, c.account_id, p->>'id' as page from channels c, jsonb_array_elements(c.config->'pages') p where c.kind = 'meta' and (p->>'on')::boolean and coalesce(p->>'leads', '') <> 'false' and ($1::uuid is null or c.account_id = $1) and coalesce((c.state->>('f:' || (p->>'id')))::timestamptz, '2000-01-01') < now() - interval '6 hours' limit 30`, [only?.account || null]))) await syncForms({ agency: x.agency_id, account: x.account_id }, x.page).catch(e => console.error('lead forms:', e.message));
  for (const x of await tx(SYS, q => q.all(`select f.id, f.agency_id, f.account_id, f.polled_at, f.created_at from lead_forms f join channels c on c.account_id = f.account_id and c.kind = 'meta', jsonb_array_elements(c.config->'pages') p where p->>'id' = f.page and (p->>'on')::boolean and coalesce(p->>'leads', '') <> 'false' and f.is_on and ($1::uuid is null or f.account_id = $1) and coalesce(f.tried_at, '2000-01-01') < now() - case when f.status = 'ARCHIVED' then interval '1 day' else interval '15 minutes' end order by f.tried_at nulls first limit 60`, [only?.account || null]))) {
    const at = { agency: x.agency_id, account: x.account_id }, S = inside(at), now = new Date(); let error: string | null = null; await tx(S, q => q.all('update lead_forms set tried_at = now() where id = $1', [x.id]));
    if (x.polled_at) try { await fetchLeads(at, x.id, new Date(+x.polled_at - 3600_000), 'Poll') } catch (e: any) { error = leadWhy(e); if (e.again) continue }
    // After a failure the time stays, so nothing is skipped when the access is back.
    await tx(S, q => q.all('update lead_forms set polled_at = case when $3::text is null then $2 else polled_at end, error = $3 where id = $1', [x.id, now, error]));
  }
}

/** The ad accounts of LinkedIn whose forms come in. */
const liOn = async (q: Q) => new Set<string>((await q.all(`select a->>'id' as id from connections c, jsonb_array_elements(c.config->'accounts') a where c.kind = 'ax_lileads'`)).map(x => x.id));

/* ---- The screen ---- */
export default async function (app: FastifyInstance) {
  const B = '/api/accounts/:acc/lead-forms', team = async (r: any, need: 'any' | 'admin' = 'any') => { const c = await account(r, need); if (c.onlyMine) fail(403, 'You do not have access to this'); return c };
  const load = async (q: Q, i: string) => await q.one('select * from lead_forms where id = $1', [i]) || fail(404, 'Not found');
  app.get(B, async r => {
    const c = await team(r); return await tx(c.scope, async q => {
      const li = await liOn(q), ch = await channel(q, 'meta'), pages = pagesOf(ch).filter(p => p.on), rows = await q.all(`select f.id, f.net, f.page, f.name, f.status, f.is_on, f.error, f.mapped, f.tag, f.created_at, f.polled_at, count(l.id) filter (where not l.test)::int as leads, count(l.id) filter (where not l.test and l.at > now() - interval '30 days')::int as month, max(l.at) filter (where not l.test) as last_at from lead_forms f left join leads l on l.form_id = f.id group by f.id order by (f.status = 'ARCHIVED') nulls first, max(l.at) desc nulls last, f.name limit 500`);
      // The ads report only knows the cost of a campaign. A form gets the share that its leads have in it.
      const cost = await q.all(`with s as (select ext_id, currency, sum(spend) as spend from ad_days where provider in ('meta', 'metaads') and day > current_date - 30 group by 1, 2), l as (select campaign_id, form_id, count(*) as n, sum(count(*)) over (partition by campaign_id) as total from leads where not test and campaign_id is not null and at > now() - interval '30 days' group by 1, 2) select l.form_id, s.currency, round(sum(s.spend * l.n / l.total))::bigint as spend, sum(l.n)::int as n from l join s on s.ext_id = l.campaign_id where l.form_id is not null group by 1, 2 having sum(s.spend) > 0`);
      return { on: !!ch, linkedin: li.size > 0, use: pages.some(p => p.leads !== false), rows: rows.map(x => ({ ...x, page: x.net === 'LinkedIn' ? li.has(x.page) ? 'LinkedIn' : null : pages.find(p => p.id === x.page)?.name || null, cost: cost.filter(y => y.form_id === x.id).sort((a, b) => b.n - a.n)[0] || null })), wrong: [...new Set([...(ch ? missing(ch).filter(m => ['leads_retrieval', 'pages_manage_ads', 'ADVERTISE'].includes(m.perm)).map(m => m.page ? `${m.page}: ${m.off}` : m.off) : []), ...pages.filter(p => p.leads !== false).map(p => ch!.state['fe:' + p.id])].filter(Boolean))], ads: !!await q.one(`select 1 from ad_days where provider in ('meta', 'metaads') limit 1`) };
    });
  });
  app.post(B + '/sync', async r => { const c = await team(r), at = here(c); await limit('leadforms:' + at.account, 10, 10); const ch = await tx(c.scope, q => channel(q, 'meta')); if (!ch) return fail(409, 'Connect Facebook first'); let error: string | null = null; for (const p of pagesOf(ch).filter(p => uses(p, 'leads'))) error = await syncForms(at, p.id) || error; return { error } });
  app.get(B + '/:id', async r => {
    const c = await team(r), i = id((r.params as any).id); return await tx(c.scope, async q => { const f = await load(q, i); return { ...f, page: f.net === 'LinkedIn' ? (await liOn(q)).has(f.page) ? 'LinkedIn' : null : pagesOf(await channel(q, 'meta')).find(p => p.on && p.id === f.page)?.name || null, seen: (await q.all(`select distinct x->>'key' as key, x->>'text' as text from leads, jsonb_array_elements(checks) x where form_id = $1 limit 50`, [i])), fields: await q.all('select key, label, type from custom_fields order by position, created_at'), people: await q.all(PEOPLE), pipelines: await q.all(`select p.id, p.name, (select coalesce(json_agg(json_build_object('id', s.id, 'name', s.name) order by s.position), '[]') from stages s where s.pipeline_id = p.id) as stages from pipelines p order by p.position, p.created_at`), consents: CONSENT } });
  });
  app.put(B + '/:id', async r => {
    const c = await team(r, 'admin'), b = r.body as any, i = id((r.params as any).id); return await tx(c.scope, async q => {
      const f = await load(q, i); if (Object.keys(b || {}).length === 1 && typeof b.is_on === 'boolean') { await q.all('update lead_forms set is_on = $2, polled_at = case when $2 then now() else polled_at end where id = $1', [i, b.is_on]); return {} }
      const fields = await q.all('select key, label from custom_fields'), map: Record<string, string> = {}, used = new Set<string>();
      for (const x of f.questions as Question[]) { let to = String(b.map?.[x.key] ?? ''); if (!to) continue;
        if (to === 'new') { const same = fields.find(y => y.label.toLowerCase() === x.label.slice(0, 60).toLowerCase()); if (same) to = 'custom.' + same.key; else { if (fields.length >= 100) fail(400, 'You can have up to 100 fields'); const root = (x.label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '') || 'field').slice(0, 34); let key = root; for (let n = 2; fields.some(y => y.key === key); n++) key = root + '_' + n; const o = [...new Set((x.options || []).map(y => y.value.trim().slice(0, 80)).filter(Boolean))].slice(0, 100), type = o.length > 1 ? 'select' : x.type === 'DOB' ? 'date' : 'text'; await q.all('insert into custom_fields (agency_id, account_id, key, label, type, options, position) values ($1, $2, $3, $4, $5, $6, $7)', [c.agency.id, c.account.id, key, x.label.slice(0, 60), type, type === 'select' ? o : [], fields.length]); fields.push({ key, label: x.label.slice(0, 60) }); to = 'custom.' + key } }
        if (!['email', 'phone', 'name', 'first', 'last', 'company'].includes(to) && !fields.some(y => 'custom.' + y.key === to)) fail(400, 'Choose a field for each question'); if (used.has(to)) fail(400, `Two questions go into the same field: ${x.label}`); used.add(to); map[x.key] = to }
      if (b.owner_id && (!isId(b.owner_id) || !await q.one('select 1 from memberships where user_id = $1', [b.owner_id]))) fail(400, 'Choose somebody from the team', 'owner_id'); if (b.stage_id && (!isId(b.stage_id) || !await q.one('select 1 from stages where id = $1', [b.stage_id]))) fail(400, 'Choose a stage', 'stage_id');
      const checks = (Array.isArray(b.checks) ? b.checks : []).slice(0, 30).map((x: any) => ({ key: clean(x?.key, 120).trim(), text: clean(x?.text, 1000).trim(), what: CONSENT.includes(x?.what) ? x.what : '' })).filter((x: any) => x.key); if (checks.some((x: any) => x.what && !x.text)) fail(400, 'Write what stands next to the box, so that it can serve as proof');
      const value = b.value === '' || b.value === undefined || b.value === null ? 0 : Number(b.value); if (!Number.isFinite(value) || value < 0 || value > 1e11) fail(400, 'Write a number for the value', 'value');
      await q.all('update lead_forms set map = $2, mapped = true, tag = $3, owner_id = $4, stage_id = $5, value = $6, checks = $7, note = $8, tell = $9, is_on = $10 where id = $1', [i, map, maybe(b.tag, 'tag', 40), b.owner_id || null, b.stage_id || null, value, j(checks), b.note !== false, b.tell !== false, b.is_on !== false]); await audit(q, r, c.me, 'Changed a lead form', f.name, here(c)); return {};
    });
  });
  app.get(B + '/:id/leads', async r => {
    const c = await team(r), i = id((r.params as any).id), z = r.query as any, v: unknown[] = [i]; let w = ''; if (z.before && isId(z.id) && !isNaN(Date.parse(z.before))) { v.push(z.before, z.id); w = `and (date_trunc('milliseconds', l.at), l.id) < ($2::timestamptz, $3::uuid)` }
    return await tx(c.scope, async q => { await load(q, i); const rows = await q.all(`select l.id, l.answers, l.checks, l.ad, l.campaign, l.at, l.how, l.test, l.fresh, k.id as contact_id, k.name as contact, d.name as deal from leads l left join contacts k on k.id = l.contact_id and k.deleted_at is null left join deals d on d.id = l.deal_id where l.form_id = $1 ${w} order by date_trunc('milliseconds', l.at) desc, l.id desc limit 41`, v); return { rows: rows.slice(0, 40), more: rows.length > 40 } });
  });
  app.post(B + '/:id/import', async r => {
    const c = await team(r, 'admin'), at = here(c), i = id((r.params as any).id), days = Math.max(1, Math.min(90, Math.floor(Number((r.body as any)?.days)) || 90)); await limit('leadimport:' + at.account, 6, 30); const f = await tx(c.scope, q => load(q, i)); if (f.net !== 'Facebook') return fail(409, 'This works only for forms of Facebook'); if (!f.is_on) return fail(409, 'Turn this form on first');
    let n = 0; try { n = await fetchLeads(at, i, new Date(Date.now() - days * 86400_000), 'Import') } catch (e: any) { if (!e.known) throw e; const m = leadWhy(e); await tx(c.scope, q => q.all('update lead_forms set error = $2 where id = $1', [i, m])); return fail(409, m) } await tx(c.scope, async q => { await q.all('update lead_forms set error = null, polled_at = coalesce(polled_at, now()) where id = $1', [i]); await audit(q, r, c.me, 'Fetched older leads', `${f.name}: ${n}`, at) }); return { n };
  });
  /** A lead made by Meta itself, to see whether everything arrives. It never becomes a contact. */
  app.post(B + '/:id/test', async r => {
    const c = await team(r, 'admin'), i = id((r.params as any).id); await limit('leadtest:' + c.account.id, 10, 10); const x = await tx(c.scope, async q => { const f = await load(q, i); if (f.net !== 'Facebook') fail(409, 'This works only for forms of Facebook'); return { f, t: await pageToken(q, 'Facebook', f.page).then(p => p.token, e => fail(409, e.message)) } }), set = (v: string | null) => tx(c.scope, q => q.all('update lead_forms set test_id = $2 where id = $1', [i, v]));
    // While this runs, news about a lead of this form waits, else the test could come in as a real lead.
    await set('wait'); try { for (const o of (await graph(x.t, `${x.f.ext_id}/test_leads`))?.data || []) await graph(x.t, String(o.id), { method: 'DELETE' }).catch(() => {}); const n = await graph(x.t, `${x.f.ext_id}/test_leads`, { method: 'POST' }); if (!n?.id) throw new MetaError('Meta did not make a test lead'); await set(String(n.id)); return { ext: String(n.id) } } catch (e: any) { await set(null); if (!e.known) throw e; return fail(409, leadWhy(e)) }
  });
  app.get(B + '/:id/test', async r => {
    const c = await team(r), i = id((r.params as any).id), at = here(c), f = await tx(c.scope, q => load(q, i)); if (!f.test_id || f.test_id === 'wait') return { lead: null };
    if ((r.query as any).fetch) { await limit('leadtest:' + c.account.id, 10, 10); try { const t = (await tx(c.scope, q => pageToken(q, 'Facebook', f.page))).token, l = readLead(await fields(x => graph(t, `${f.test_id}?fields=${x}`)), f.ext_id); await tx(c.scope, q => keepLead(q, at, f, l, null, 'Poll')) } catch (e: any) { if (!e.known) throw e; return fail(409, leadWhy(e)) } }
    const l = await tx(c.scope, q => q.one('select answers, how, at from leads where ext_id = $1', [f.test_id])); return { lead: l || null, plan: l ? planOf(f.map, l.answers) : null };
  });
}
