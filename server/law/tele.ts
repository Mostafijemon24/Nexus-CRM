// Calling and texting laws of the USA: one check for everything that is sold by phone or text. The rules themselves are data (lw_rules).
import { t } from '../words.ts';
import type { Q } from '../db.ts';
import { zonesOf } from '../talk/zones.ts';
import { holidays, local, stateIn, stateOf, STATES, zonesIn } from './states.ts';

export type Kind = 'Text' | 'Call' | 'AI call';
export type Rule = { state: string; name: string; scope: 'Both' | 'Calls' | 'Texts'; week: Record<string, [string, string]>; holidays: boolean; cap: number | null; reg: string };
export type Tele = { on: boolean; consent: 'need' | 'warn' | 'off'; reg: 'block' | 'warn'; cap: number | null; known: boolean; name: boolean; field: string };
export const TELE: Tele = { on: false, consent: 'warn', reg: 'warn', cap: null, known: false, name: true, field: '' };
export type Law = { set: Tele; rules: Map<string, Rule[]>; days: Set<string>; own: string; business: string; lang: string };
export type Verdict = { stop?: string; wait?: Date; why?: string; warn?: string[]; state?: string };

export const teleOf = async (q: Q): Promise<Tele> => { const x = (await q.one(`select (select doc->'tele' from lw_set limit 1) as t, lw_new(app_account()) as fresh`))!; return { ...TELE, on: x.fresh, ...x.t } };
/** null: this account has not turned the rules on. */
export async function lawOf(q: Q, account: string, look = false): Promise<Law | null> {
  const set = await teleOf(q); if (!set.on && !look) return null; const a = (await q.one('select name, timezone, profile from accounts where id = $1', [account]))!, rules = new Map<string, Rule[]>();
  for (const r of await q.all<Rule>('select state, name, scope, week, holidays, cap, reg from lw_rules where is_on')) rules.set(r.state, [...rules.get(r.state) || [], r]);
  return { set, rules, days: new Set((await q.all(`select to_char(day, 'YYYY-MM-DD') as d, state from lw_days where day > current_date - 2`)).map(x => (x.state || '') + x.d)), own: a.timezone, business: a.name, lang: a.profile?.lang || 'en' };
}
/** The states and time zones that can be meant. null: not in the USA, so nothing here counts. */
export function whereIs(l: Law, phone: string | null, custom?: Record<string, unknown> | null) {
  const a = stateOf(phone); if (a === null) return null; const b = l.set.field && custom?.[l.set.field] ? stateIn({ state: custom[l.set.field] }) : stateIn(custom), states = [...new Set([a, b].filter(Boolean))] as string[];
  return { states, zones: [...new Set([...zonesOf(phone, l.own), ...(b && b !== a ? zonesIn(b) : [])])] };
}
const about = (r: Rule, kind: Kind) => r.scope === 'Both' || (r.scope === 'Texts') === (kind === 'Text');
const rulesFor = (l: Law, states: string[], kind: Kind) => ['US', ...states].flatMap(s => l.rules.get(s) || []).filter(r => about(r, kind));
/** The rule that forbids this moment, or null. */
export function closed(l: Law, w: { states: string[]; zones: string[] }, kind: Kind, now: Date): Rule | null {
  const here = w.zones.map(z => local(z, now)); for (const r of rulesFor(l, w.states, kind)) for (const c of here) {
    const h = r.week[c.day]; if (!h || c.time < h[0] || c.time >= h[1]) return r; if (l.days.has(c.date) || l.days.has(r.state + c.date)) return r; if (!r.holidays && holidays(Number(c.date.slice(0, 4))).has(c.date)) return r;
  } return null;
}
/** The next moment at which every rule allows it. Steps of a quarter of an hour, up to three weeks. */
export function nextTime(l: Law, w: { states: string[]; zones: string[] }, kind: Kind, from: Date): Date | null {
  if (!closed(l, w, kind, from)) return from; for (let x = Math.ceil((+from + 1) / 900_000) * 900_000, end = +from + 21 * 86400_000; x < end; x += 900_000) if (!closed(l, w, kind, new Date(x))) return new Date(x); return null;
}
const place = (r: { state: string; name: string }) => r.state === 'US' ? 'the USA' : r.name;

/** A yes that can be proven: ticked, written, confirmed, or written down with the words. A switch that the team moved back is no proof. */
export const agreed = async (q: Q, contact: string, what: 'SMS' | 'Calls') => { const x = await q.one(`select given from rp_consents where contact_id = $1 and what = $2 and how <> 'Changed by the team' order by at desc limit 1`, [contact, what]); return !!x?.given };
/** An own customer: paid something within the last 18 months. */
const customer = async (q: Q, contact: string) => !!(await q.one(`select 1 from payments where contact_id = $1 and at > now() - interval '18 months' and status in ('Paid', 'Partly refunded') limit 1`, [contact]));
/** Whether marketing may go to this person now. Service messages are not asked about here. */
export async function check(q: Q, l: Law, m: { contact: string; phone: string; kind: Kind; custom?: any; skip?: string; now?: Date }): Promise<Verdict> {
  const w = whereIs(l, m.phone, m.custom === undefined ? (await q.one('select custom from contacts where id = $1', [m.contact]))?.custom : m.custom); if (!w) return {}; const now = m.now || new Date(), text = m.kind === 'Text', state = w.states[0] || 'US', warn: string[] = [], rules = rulesFor(l, w.states, m.kind);
  const list = await q.all(`select l.kind, l.state from lw_numbers n join lw_lists l on l.id = n.list_id where n.phone = $1`, [m.phone.slice(1)]); if (list.some(x => x.kind === 'Own')) return { stop: 'This number is on your own do-not-call list', state };
  const yes = await agreed(q, m.contact, text ? 'SMS' : 'Calls'), blocked = list.find(x => x.kind === 'National') || list.find(x => w.states.includes(x.state)); if (blocked && !yes && !(l.set.known && await customer(q, m.contact))) return { stop: blocked.kind === 'National' ? 'This number is on the national do-not-call list' : `This number is on the do-not-call list of ${STATES[blocked.state]}`, state };
  if (!yes && l.set.consent !== 'off') { const why = text ? 'There is no proof that this person agreed to marketing texts' : 'There is no proof that this person agreed to marketing calls'; if (l.set.consent === 'need' || m.kind === 'AI call') return { stop: m.kind === 'AI call' ? 'There is no proof that this person agreed to calls. A call with an artificial voice needs that in the USA.' : why, state }; if (text) warn.push(why) }
  for (const r of rules) if (r.reg !== 'No' && !(text && yes) && (text || r.reg !== 'Texts without consent') && !await q.one(`select 1 from lw_regs where state = $1 and kind in ('Registration', 'Exemption') and (expires_on is null or expires_on >= current_date) limit 1`, [r.state])) { const why = `${r.name} asks for a registration before you sell by phone or text, and none is written down`; if (l.set.reg === 'block') return { stop: why, state: r.state }; warn.push(why) }
  const caps = [...rules.map(r => ({ n: r.cap, r })), { n: l.set.cap, r: null }].filter(x => x.n) as { n: number; r: Rule | null }[]; let from = now, why = '';
  if (caps.length) { const c = caps.sort((a, b) => a.n - b.n)[0]!, l24 = await q.all<{ at: Date }>(`select at from messages where contact_id = $1 and is_out and channel in ('SMS', 'Call') and status not in ('Scheduled', 'Waiting', 'Cancelled', 'Failed') and (channel = 'Call' or bulk or campaign_id is not null or flow_id is not null or auto = 'Sequence') and id is distinct from $2 and at > $3::timestamptz - interval '24 hours' order by at desc limit $4`, [m.contact, m.skip || null, now, c.n]); if (l24.length >= c.n) { from = new Date(+l24.at(-1)!.at + 86400_000 + 1000); why = c.r ? `${c.r.name} allows ${c.n} calls and texts to one person in 24 hours` : `You allow ${c.n} calls and texts to one person in 24 hours` } }
  const no = closed(l, w, m.kind, now); if (no && !why) why = `The hours for sales calls and texts in ${place(no)} are over or have not begun`; const at = nextTime(l, w, m.kind, from); if (!at) return { stop: `No allowed time was found for ${no ? place(no) : 'this person'}`, state };
  return { ...(+at > +now ? { wait: at, why } : {}), ...(warn.length ? { warn } : {}), state: no?.state || state };
}
/** Writes down what was held, stopped or only warned about. A message is written down once for each reason, a call once a day. */
export async function note(q: Q, at: { agency: string; account: string }, m: { contact: string; message?: string | null; what: Kind | 'Service' }, v: Verdict) {
  const put = (did: string, why: string, until: Date | null = null) => q.all(`insert into lw_log (agency_id, account_id, contact_id, message_id, what, did, why, state, until) select $1, $2, $3, $4::uuid, $5, $6, $7, $8, $9 where $4::uuid is not null or not exists (select 1 from lw_log where contact_id = $3 and what = $5 and did = $6 and why = $7 and at > now() - interval '1 day') on conflict do nothing`, [at.agency, at.account, m.contact, m.message || null, m.what, did, why, v.state || null, until]);
  if (v.stop) await put('Stopped', v.stop); else { if (v.wait) await put('Held', v.why || '', v.wait); for (const w of v.warn || []) await put('Warned', w) }
}

/** Starts that answer something the person did or bought. Everything an automation sends after them is service, unless the account says otherwise. */
export const SERVICE = new Set(['booked', 'visit', 'moved', 'cancelled', 'canceled', 'replied', 'missed', 'call', 'call_outcome', 'invoice', 'estimate', 'paid', 'pay_failed', 'subscription', 'document', 'ticket_new', 'ticket_status', 'project_status', 'job_status', 'course_open', 'course_done', 'group_joined', 'rental_booked', 'sh_order', 'sh_event', 'sh_webinar', 'sh_food', 'sh_table']);
/** These people asked something. What is sent within an hour is the answer, later texts sell. */
export const ANSWER = new Set(['form', 'wa_form', 'comment', 'lead_form', 'meta_ad', 'meta_tap']);
/** What an automation is for: what the account chose, else what starts it. */
export async function purpose(q: Q, flow: string, run: string | null = null): Promise<'Marketing' | 'Service'> {
  const x = await q.one(`select p.purpose, w.kind, coalesce(v.data, w.draft)->'trig' as trig from workflows w left join lw_purposes p on p.workflow_id = w.id left join versions v on v.kind = 'workflow' and v.ref = w.id and v.version = w.version where w.id = $1`, [flow]); if (!x) return 'Marketing'; if (x.purpose) return x.purpose; if (x.kind === 'emails') return 'Marketing';
  const l = (x.trig || []) as { t: string }[], quick = !!run && l.some(n => ANSWER.has(n.t)) && !!await q.one(`select 1 from workflow_runs where id = $1 and started_at > now() - interval '1 hour'`, [run]); return l.length && l.every(n => SERVICE.has(n.t) || quick && ANSWER.has(n.t) || /^(appointment|visit|booking|invoice|order|ticket)_/.test(n.t)) ? 'Service' : 'Marketing';
}
/** For gate(): a text that is on its way. */
export async function textCheck(q: Q, m: any): Promise<{ stop?: string; wait?: Date; why?: string; more?: string }> {
  const sells = !!m.campaign_id || !!m.bulk || m.auto === 'Sequence' || !!m.flow_id; if (!sells || m.channel !== 'SMS') return {}; const l = await lawOf(q, m.account_id); if (!l || stateOf(m.theirs) === null) return {}; if (m.flow_id && !m.campaign_id && await purpose(q, m.flow_id, m.run_id) === 'Service') return {};
  const v = await check(q, l, { contact: m.contact_id, phone: m.theirs, kind: 'Text', skip: m.id }); await note(q, { agency: m.agency_id, account: m.account_id }, { contact: m.contact_id, message: m.id, what: 'Text' }, v); if (v.stop) return { stop: v.stop }; if (v.wait) return { wait: v.wait, why: v.why };
  if (!l.set.name) return {}; const b = String(m.body || ''), who = b.toLowerCase().includes(l.business.toLowerCase()) ? '' : l.business, stop = /\bstop\b/i.test(b) ? '' : t(l.lang, 'Reply STOP to get no more texts.'); return who || stop ? { more: '\n' + [who, stop].filter(Boolean).join('. ') } : {};
}
/** For a call that a list or an AI agent is about to make. */
export async function callCheck(q: Q, at: { agency: string; account: string }, l: Law | null, m: { contact: string; phone: string; kind: 'Call' | 'AI call' }): Promise<Verdict> {
  if (!l) return {}; const v = await check(q, l, m); if (v.stop || v.warn || m.kind === 'AI call') await note(q, at, { contact: m.contact, what: m.kind }, v); return v;
}
/** Thrown by a call that has to wait. The job is tried again at that time. */
export class Later extends Error { until: Date; constructor(until: Date, why: string) { super(why); this.until = until } }
