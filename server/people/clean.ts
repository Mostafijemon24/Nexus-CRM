// Data rules and automatic tidying of contacts. Used wherever details of a contact are saved: by hand, by an import, by a form.
import { fail } from '../http.ts';
import type { Q } from '../db.ts';
import { e164 } from '../twilio.ts';

export type Rule = { field: string; rule: 'filled' | 'email' | 'phone' | 'number' | 'unique'; moment: string; stage_id: string | null };
export type Rules = { tidy: { spaces?: boolean; names?: boolean; phones?: boolean }; dial: string; rules: Rule[] };
export const BASE: Record<string, string> = { name: 'name', email: 'email address', phone: 'phone number', company: 'company', source: 'source', owner_id: 'person who looks after the contact' }, DEAL: Record<string, string> = { value: 'value', close_on: 'expected date', source: 'source', contact_id: 'contact' };
export async function rulesOf(q: Q): Promise<Rules> {
  const s = await q.one('select tidy from people_settings'), rules = await q.all('select field, rule, moment, stage_id from data_rules order by created_at'), phones = !!s?.tidy?.phones;
  return { tidy: s?.tidy || {}, rules: rules as Rule[], dial: phones ? String((await q.one(`select config->>'dial' as d from channels where kind = 'twilio'`))?.d || '') : '' };
}
const caps = (s: string) => s === s.toLowerCase() || s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (_m, a, b) => a + b.toUpperCase()) : s;
/** Changes the details that were typed, as far as this account wants it. */
export function tidy<T extends { name?: string | null; phone?: string | null; company?: string | null; source?: string | null }>(x: T, r: Rules): T {
  if (r.tidy.spaces) for (const k of ['name', 'company', 'source'] as const) if (x[k]) x[k] = x[k]!.replace(/\s+/g, ' ').trim();
  if (r.tidy.names && x.name && !/[@\d]/.test(x.name)) x.name = caps(x.name); if (r.tidy.phones && x.phone) x.phone = e164(x.phone, r.dial) || x.phone; return x;
}
const GOOD: Record<string, [RegExp, string]> = { email: [/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/, 'Enter a full email address'], phone: [/^\+?[\d\s().\/-]{7,24}$/, 'Enter a full phone number'], number: [/^-?\d+([.,]\d+)*$/, 'Enter a number'] };
export const value = (x: any, f: string) => { const v = f.startsWith('custom.') ? x.custom?.[f.slice(7)] : x[f]; return v === true ? 'yes' : v === false || v === null || v === undefined ? '' : String(v).trim() };
/** Whether one value fits one rule. The sentence says what is wrong. */
export const broken = (r: Pick<Rule, 'rule'>, v: string): string | null => r.rule === 'filled' ? v ? null : 'This detail is required by a data rule' : r.rule === 'unique' || !v ? null : GOOD[r.rule]![0].test(v) && (r.rule !== 'phone' || v.replace(/\D/g, '').length >= 7) ? null : GOOD[r.rule]![1];
const FIELD = /^(name|email|phone|company|source|custom\.[a-z0-9_]{1,60})$/;
export const column = (f: string) => { if (!FIELD.test(f)) throw new Error('This field is not known: ' + f); return f.startsWith('custom.') ? `c.custom->>'${f.slice(7)}'` : 'c.' + f };
/** Checks many at once. For each row the first problem, or nothing. */
export async function checkAll(q: Q, r: Rules, rows: any[], o: { formats?: boolean; id?: string } = {}): Promise<Map<number, { field: string; why: string }>> {
  const bad = new Map<number, { field: string; why: string }>(), set = (i: number, field: string, why: string) => { if (!bad.has(i)) bad.set(i, { field, why }) };
  for (const u of r.rules) {
    if (u.moment !== 'always' || u.field.startsWith('deal.') || (o.formats && (u.rule === 'filled' || u.rule === 'unique'))) continue;
    if (u.rule !== 'unique') { rows.forEach((x, i) => { const w = broken(u, value(x, u.field)); if (w) set(i, u.field, w) }); continue }
    if (u.field === 'owner_id') continue; const l = rows.map(x => value(x, u.field).toLowerCase()), had = new Set((await q.all(`select distinct lower(${column(u.field)}) as v from contacts c where c.deleted_at is null and lower(${column(u.field)}) = any($1) and ($2::uuid is null or c.id <> $2)`, [[...new Set(l.filter(Boolean))], o.id || null])).map(x => x.v));
    l.forEach((v, i) => { if (v && had.has(v)) set(i, u.field, 'Another contact already has this'); if (v) had.add(v) });
  } return bad;
}
/** One contact that a person of the team saves. Throws with the field that is wrong. */
export async function check(q: Q, r: Rules, x: any, contact?: string) { const w = (await checkAll(q, r, [x], { id: contact })).get(0); if (w) fail(400, w.why, w.field.replace(/^custom\./, '')) }

/** Rules that a deal has to pass before it is won, lost or comes into a stage. Looks at the deal and at its contact. */
export async function dealCheck(q: Q, deal: string, to: { status?: string; stage?: string }) {
  const moments = [to.status === 'Won' && 'won', to.status === 'Lost' && 'lost'].filter(Boolean), l = await q.all<Rule>('select field, rule, moment, stage_id from data_rules where moment = any($1::text[]) or stage_id = $2 order by created_at', [moments, to.stage || null]); if (!l.length) return;
  const d = (await q.one(`select value::float8 as value, to_char(close_on, 'YYYY-MM-DD') as close_on, source, contact_id from deals where id = $1`, [deal]))!, k = d.contact_id ? await q.one('select * from contacts where id = $1', [d.contact_id]) : null;
  for (const r of l) {
    const own = r.field.startsWith('deal.'), f = own ? r.field.slice(5) : r.field, v = own ? f === 'value' && !d.value ? '' : value(d, f) : value(k || {}, f), label = own ? DEAL[f] : f.startsWith('custom.') ? (await q.one('select label from custom_fields where key = $1', [f.slice(7)]))?.label : BASE[f]; if (!label) continue;
    if (r.rule === 'unique') { if (!own && f !== 'owner_id' && v && await q.one(`select 1 from contacts c where c.deleted_at is null and c.id <> $2 and lower(${column(f)}) = $1`, [v.toLowerCase(), d.contact_id])) fail(409, `A data rule stops this: another contact has the same ${label}`); continue }
    if (broken(r, v)) fail(409, r.rule === 'filled' ? own ? `A data rule stops this: fill in the ${label} of the deal first` : k ? `A data rule stops this: fill in the ${label} of the contact first` : 'A data rule stops this: choose a contact for the deal first' : `A data rule stops this: the ${label} is not complete`);
  }
}
