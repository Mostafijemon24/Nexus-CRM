// Who may fill in a form and when, what counts as spam, and what may be there only once. Everything here is decided on the server, also for direct requests.
import vm from 'node:vm';
import type { FastifyRequest } from 'fastify';
import { sign, unsign } from '../crypto.ts';
import type { Q } from '../db.ts';
import { draw, esc } from '../draw.ts';
import type { At, Home } from '../fill.ts';
import { fail } from '../http.ts';
import { t } from '../words.ts';

/** A pattern that a customer wrote runs in a box with a time limit, because some patterns would never come to an end. */
export const matches = (re: string, s: string) => { try { return vm.runInNewContext('new RegExp(p, "u").test(s)', { p: `^(?:${re})$`, s }, { timeout: 60 }) === true } catch { return false } };
draw.foHook.re = matches;

/** Another part of the program can ask for a proof that a person sends the form (a bot check). Returns null when all is well, or what to tell. on: whether the check is wanted for this form. */
export const GUARDS: ((r: FastifyRequest, x: { at: At; form: string; body: any; on: boolean }) => Promise<string | null>)[] = [];

const parts = (zone: string, d = new Date()) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map(x => [x.type, x.value])); return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` } };
/** Why a form takes no answers right now, or null. */
export async function shut(q: Q, form: string, doc: any, h: Pick<Home, 'timezone' | 'lang'>): Promise<string | null> {
  const s = doc.set || {}, n = parts(h.timezone), now = `${n.day}T${n.time}`, lang = doc.lang || h.lang, say = (x: string) => String(s.closed || '').trim().slice(0, 1000) || t(lang, x), at = (v: unknown) => /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(String(v)) ? String(v).slice(0, 16) : '';
  if (at(s.from) && now < at(s.from)) return say('This form is not open yet.'); if (at(s.until) && now > at(s.until)) return say('This form is closed.');
  const w = s.hours; if (w?.on) { const d = new Date(n.day + 'T12:00:00Z').getUTCDay(), a = String(w.a || '00:00'), b = String(w.b || '23:59'), days = (Array.isArray(w.days) ? w.days : []).map(Number), night = a > b; if (days.length && !days.includes(night && n.time < b ? (d + 6) % 7 : d) || (night ? n.time < a && n.time >= b : n.time < a || n.time >= b)) return say('This form is not open at this time.') }
  if (Number(s.max) > 0 && (await q.one(`select count(*)::int as n from form_entries where form_id = $1 and state = 'ok'`, [form]))!.n >= Number(s.max)) return say('This form is closed. All places are taken.'); return null;
}
/** Only one request at a time may take the last place of a form. Forms without such a rule do not wait for each other. */
export const inLine = (q: Q, form: string, doc: any) => Number(doc.set?.max) > 0 || doc.set?.once || draw.fall(doc).some((f: any) => f.uniq || f.cap && Object.keys(f.cap).length) ? q.all('select pg_advisory_xact_lock(hashtext($1))', ['form:' + form]) : null;
const has = `exists (select 1 from form_entries e, jsonb_array_elements(e.answers) x where e.form_id = $1 and e.state = 'ok' and x->>'id' = $2`;
/** Choices that have no free places left: { question: [choice] } */
export async function full(q: Q, form: string, doc: any) {
  const o: Record<string, string[]> = {}; for (const f of draw.fall(doc)) if (f.cap && Array.isArray(f.o)) for (const x of f.o) { const n = Number(f.cap[x]); if (f.cap[x] !== undefined && f.cap[x] !== '' && n >= 0 && (await q.one(`select count(*)::int as n from form_entries e where e.form_id = $1 and e.state = 'ok' and e.answers @> $2::jsonb or e.form_id = $1 and e.state = 'ok' and e.answers @> $3::jsonb`, [form, JSON.stringify([{ id: f.id, a: draw.fplain(x) }]), JSON.stringify([{ id: f.id, a: [draw.fplain(x)] }])]))!.n >= n) (o[f.id] ??= []).push(x) }
  return o;
}
/** Answers that may be there only once, and places that are gone. { question: words } */
export async function taken(q: Q, form: string, doc: any, answers: { id: string; a: any }[]) {
  const bad: Record<string, string> = {}, F = draw.fall(doc), gone = F.some((f: any) => f.cap) ? await full(q, form, doc) : {};
  for (const a of answers) { const f = F.find((x: any) => x.id === a.id); if (f?.uniq && typeof a.a !== 'object' && await q.one(`select 1 where ${has} and lower(trim(x->>'a')) = lower(trim($3)))`, [form, f.id, String(a.a)])) bad[f.id] = 'This answer was already given by somebody else.'; if (gone[a.id]?.some(x => [].concat(a.a).includes(draw.fplain(x) as never))) bad[a.id] = 'This choice is full. Choose another one.' }
  return bad;
}
/** The moment somebody opened the form, signed, so that nobody can pretend to have taken longer. */
export const stamp = (form: string) => sign({ k: 'fo-at', f: form, at: Date.now() }, 2 * 86400_000);
export const took = (s: unknown, form: string) => { const x = unsign(String(s || '')); return x?.k === 'fo-at' && x.f === form ? Math.max(0, Math.round((Date.now() - x.at) / 1000)) : null };
/** Why these answers look like spam, or null. */
export async function spam(q: Q, form: string, rule: any, said: { id: string; a: any; t: string }[], mail: string, secs: number | null) {
  if (!rule || typeof rule !== 'object') return null; const words = said.filter(a => ['text', 'area', 'name', 'address', 'repeat', 'group', 'url'].includes(a.t)).map(a => typeof a.a === 'string' ? a.a : JSON.stringify(a.a)).join('\n').slice(0, 60_000), low = words.toLowerCase(), list = (v: unknown) => String(v || '').split(/[\n,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean).slice(0, 500);
  for (const w of list(rule.words)) { const i = low.indexOf(w); if (i > -1) for (let k = i; k > -1; k = low.indexOf(w, k + 1)) if (!/[\p{L}\d]/u.test(low[k - 1] || ' ') && !/[\p{L}\d]/u.test(low[k + w.length] || ' ')) return `Blocked word: ${w}` }
  for (const m of list(rule.from)) if (mail && (m.includes('@') && !m.startsWith('@') ? mail === m : mail.endsWith('@' + m.replace(/^@/, '')))) return `Blocked sender: ${m}`;
  if (rule.links !== '' && rule.links != null && (words.match(/https?:\/\/|www\./gi) || []).length > Number(rule.links)) return 'Too many links';
  if (Number(rule.secs) > 0 && (secs === null || secs < Number(rule.secs))) return 'Sent too fast';
  if (rule.same && said.length && await q.one(`select 1 from form_entries where form_id = $1 and at > now() - interval '1 hour' and (select jsonb_agg(x->'a') from jsonb_array_elements(answers) x) = (select jsonb_agg(x) from jsonb_array_elements($2::jsonb) x) limit 1`, [form, JSON.stringify(said.map(a => a.a))])) return 'The same answers were sent before'; return null;
}
/** The password of a form. */
export const keyOf = (form: string) => 'nx-f-' + form, openFor = (cookie: string | undefined, form: string) => { const x = unsign(cookie || ''); return x?.k === 'fo-pw' && x.f === form }, passFor = (form: string) => sign({ k: 'fo-pw', f: form }, 7 * 86400_000);
export const doneKey = (form: string) => 'nx-o-' + form;
/** A small form in the place of one that cannot be shown right now. */
export const closedDoc = (doc: any, text: string, link = '') => ({ th: doc.th || {}, after: {}, pages: [{ t: '', f: [{ id: 'closed', t: 'para', l: text, w: 'full' }, ...(link ? [{ id: 'open', t: 'html', x: `<a href="${esc(link)}">${esc(link)}</a>`, l: '', w: 'full' }] : [])] }], shut: true });
/** The link with which a contact finds their own details already filled in. */
export const knownLink = (at: At, contact: string) => sign({ k: 'fo-who', g: at.agency, c: at.account, p: contact }, 90 * 86400_000);
export async function knownOf(q: Q, at: At, doc: any, k: unknown) {
  const x = doc.set?.known ? unsign(String(k || '')) : null; if (x?.k !== 'fo-who' || x.g !== at.agency || x.c !== at.account) return null; const c = await q.one('select id, name, email, phone, company, custom from contacts where id = $1 and deleted_at is null', [x.p]); if (!c) return null;
  const hidden = new Set((await q.all('select key from custom_fields where sensitive')).map(f => 'custom.' + f.key)), l = String(c.name || '').trim().split(/\s+/), real = c.name && !/@|^\+?\d/.test(c.name), v: Record<string, any> = { name: real ? c.name : '', first: real ? l.slice(0, -1).join(' ') || l[0] : '', last: real && l.length > 1 ? l.at(-1) : '', email: c.email, phone: c.phone, company: c.company }, o: Record<string, any> = {};
  for (const f of draw.fall(doc)) { const m = f.map || (['email', 'phone', 'name'].includes(f.t) ? f.t : ''); if (!m || m === 'none' || hidden.has(m)) continue; const y = m.startsWith('custom.') ? c.custom?.[m.slice(7)] : v[m]; if (y != null && y !== '') o[f.id] = y } return { contact: c.id as string, values: o };
}
/** Refuses with the words of the form itself. */
export const refuse = (text: string) => fail(403, text);
