// Lead forms on LinkedIn: read about every ten minutes. They stand beside those of Facebook and become contacts, deals and notes in the same way.
import type { FastifyInstance } from 'fastify';
import { connection, told } from '../connections.ts';
import { at as here } from '../crud.ts';
import { tx } from '../db.ts';
import { atOf, inside, sorry, SYS, type At } from '../grow/base.ts';
import { team } from '../grow/social.ts';
import { fail, limit } from '../http.ts';
import { keepLead, putForm, type Lead, type Question } from '../meta-social/leads.ts';
import { li, liAccount, urn } from './net.ts';

/** LinkedIn writes texts either plainly or once for each language. */
const words = (v: any): string => typeof v === 'string' ? v : v?.localized ? words(Object.values(v.localized)[0]) : v?.text ? words(v.text) : '';
const TYPE: Record<string, string> = { FIRST_NAME: 'FIRST_NAME', LAST_NAME: 'LAST_NAME', EMAIL: 'EMAIL', WORK_EMAIL: 'WORK_EMAIL', PHONE_NUMBER: 'PHONE', WORK_PHONE_NUMBER: 'WORK_PHONE_NUMBER', COMPANY_NAME: 'COMPANY_NAME' };
export const readForm = (x: any) => ({ ext: 'li:' + x.id, name: String(x.name || 'Form').slice(0, 200), status: x.state ? String(x.state) === 'PUBLISHED' ? 'ACTIVE' : String(x.state) : null, questions: ((x.content?.questions || x.questions || []) as any[]).slice(0, 100).map((q): Question => { const o = q.questionDetails?.multipleChoiceQuestionDetails?.options || q.questionDetails?.multipleChoice?.options, label = words(q.question) || words(q.label) || String(q.name || q.predefinedField || 'Question'); return { key: String(q.questionId), label: label.slice(0, 300), type: TYPE[q.predefinedField] || 'CUSTOM', ...(Array.isArray(o) ? { options: o.slice(0, 200).map((y: any) => ({ key: String(y.id), value: words(y.text) || String(y.id) })) } : {}) } }) });
export const readLead = (x: any): Lead | null => {
  const form = /leadGenForm:(\d+)/.exec(String(x.versionedLeadGenFormUrn || ''))?.[1], r = x.formResponse || {}; if (!form || !x.id) return null;
  return { ext: 'li:' + x.id, form: 'li:' + form, ad: null, at: new Date(Number(x.submittedAt) || Date.now()), data: (r.answers || []).map((a: any) => { const d = a.answerDetails || {}; return { name: String(a.questionId), values: d.textQuestionAnswer ? [String(d.textQuestionAnswer.answer ?? '')] : (d.multipleChoiceAnswer?.options || []).map(String) } }), checks: (r.consentResponses || []).map((c: any) => ({ key: String(c.consentId), yes: c.accepted === true })) };
};
export async function readLeads(at: At) {
  const u = await connection(at, 'ax_lileads'); if (!u) return 0; const S = inside(at); let n = 0;
  try {
    const acc = await liAccount(at, u); if (!acc) throw new Error('Choose the ad account of LinkedIn in the ad manager'); const owner = `(sponsoredAccount:${encodeURIComponent(urn('sponsoredAccount', acc.id))})`, page = async (path: string, max: number) => { const l: any[] = []; for (let start = 0; start < max; start += 100) { const r = await li(u, `${path}&count=100&start=${start}`); l.push(...r.elements || []); if ((r.elements || []).length < 100) break } return l };
    const forms = async () => { const l = (await page(`leadForms?q=owner&owner=${owner}`, 500)).filter(x => x.id && x.state !== 'DRAFT').map(readForm); await tx(S, async q => { for (const f of l) { const r = await putForm(q, at, acc.id, f); if (r.net !== 'LinkedIn') await q.all(`update lead_forms set net = 'LinkedIn' where id = $1`, [r.id]) } }); await told(at, u.row!.id, null, { forms: new Date().toISOString() }) };
    // Leads from before LinkedIn was connected are not taken in.
    const since = +new Date(u.row!.created_at) - 60_000, l = (await page(`leadFormResponses?q=owner&owner=${owner}&leadType=(leadType:SPONSORED)`, 1000)).filter(x => !x.testLead).map(readLead).filter(x => !!x && +x.at >= since).sort((a, b) => +a!.at - +b!.at) as Lead[];
    const known = new Set((await tx(S, q => q.all(`select ext_id from lead_forms where net = 'LinkedIn'`))).map(x => x.ext_id)), old = Date.parse(u.row!.state?.forms || '2000-01-01') < Date.now() - 6 * 3600_000; if (old || l.some(x => !known.has(x.form))) await forms();
    for (const x of l) n += await tx(S, async q => { const f = await q.one('select * from lead_forms where ext_id = $1 and is_on', [x.form]); return f && await keepLead(q, at, f, x, null, 'Poll') ? 1 : 0 });
    await tx(S, q => q.all(`update lead_forms set polled_at = now(), error = null where net = 'LinkedIn' and page = $1`, [acc.id])); await told(at, u.row!.id, null, { leads: new Date().toISOString() });
  } catch (e) { await told(at, u.row!.id, sorry(e), { leads: new Date().toISOString() }) } return n;
}
export async function pollLinkedIn() { for (const x of await tx(SYS, q => q.all(`select agency_id, account_id from connections where kind = 'ax_lileads' and account_id is not null and coalesce((state->>'leads')::timestamptz, '2000-01-01') < now() - interval '10 minutes' limit 50`))) await readLeads(atOf(x)) }
export default async function (app: FastifyInstance) {
  app.post('/api/accounts/:acc/ads-leads-read', async r => { const c = await team(r), at = here(c), u = await connection(at, 'ax_lileads') || fail(409, 'Connect the lead forms of LinkedIn first'); await limit('ax-leads:' + c.account.id, 6, 10); await told(at, u.row!.id, null, { forms: null }); const n = await readLeads(at); return { n, error: (await tx(c.scope, q => q.one('select error from connections where id = $1', [u.row!.id])))?.error || null } });
}
