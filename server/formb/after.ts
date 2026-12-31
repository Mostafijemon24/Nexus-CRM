// What happens after a form was sent: emails with the answers, an answer to the visitor, automations, and the page of one answer for a PDF file.
import type { Q } from '../db.ts';
import { draw, esc } from '../draw.ts';
import { answerText, homeOf, locale, merge, rtl, values, type At, type Home, type Values } from '../fill.ts';
import { deliver, start } from '../flows.ts';
import { isId, limit } from '../http.ts';
import { paper } from '../bits/pdf.ts';
import { t } from '../words.ts';

const MAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const list = (v: unknown) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map(x => String(x).trim().toLowerCase()).filter(x => MAIL.test(x)))].slice(0, 10);
type Answer = { id: string; q: string; a: any; t?: string };
export const lines = (l: Answer[]) => l.map(a => `${a.q}\n${answerText(a.a)}`).join('\n\n');
/** The names that can stand in a text about these answers. */
export async function valuesOf(q: Q, at: At, h: Home, e: { id: string; contact: string | null; answers: Answer[]; score: number; total: number | null; form: string }): Promise<Values> {
  const v: Values = e.contact ? await values(q, at, e.contact, { entry: e.id }, h) : { business: h.name, business_phone: h.profile.phone || '', business_email: h.profile.email || '' };
  for (const a of e.answers) v['answer.' + a.id] = answerText(a.a); return { ...v, answers: lines(e.answers), score: String(e.score), total: String(e.total ?? ''), form: e.form };
}
/** The emails that were set up, and the ones that a rule asks for. */
export async function letters(q: Q, at: At, h: Home, doc: any, acts: { k: string; v?: any }[], e: Parameters<typeof valuesOf>[3] & { mail: string; lang: string }) {
  const A = doc.after || {}, l = [...(Array.isArray(A.mail) ? A.mail : []).slice(0, 10).filter((m: any) => m && !m.off), ...acts.filter(a => a.k === 'mail').map(a => ({ to: a.v }))], reply = A.reply?.on && MAIL.test(e.mail) ? A.reply : null; if (!l.length && !reply) return; const v = await valuesOf(q, at, h, e), done = new Set<string>();
  for (const m of l) for (const to of list(m.to)) { if (done.has(to)) continue; done.add(to); await deliver(q, at, 'mail', `entry:${e.id}:to:${to}`, { to, from: h.name, reply: e.mail || undefined, subject: merge(m.subject, v).replace(/[\r\n]+/g, ' ').slice(0, 200) || `${t(h.lang, 'New answers')}: ${e.form}`, text: (merge(m.text, v) || lines(e.answers)).slice(0, 50_000), ...(m.pdf ? { pdf: { kind: 'entry', id: e.id } } : {}) }) }
  // Nobody can use the form to flood the mailbox of somebody else.
  if (reply && await limit(`fo-reply:${at.account}:${e.mail}`, 3, 60).then(() => true, () => false)) await deliver(q, at, 'mail', `entry:${e.id}:reply`, { to: e.mail, from: h.name, reply: h.profile.email || undefined, subject: merge(reply.subject, v).replace(/[\r\n]+/g, ' ').slice(0, 200) || t(e.lang, 'We have your answers'), text: (merge(reply.text, v) || t(e.lang, 'Thank you. We have your answers.')).slice(0, 50_000), ...(reply.pdf ? { pdf: { kind: 'entry', id: e.id } } : {}) });
}
/** Automations that a rule of the form starts. */
export async function flows(q: Q, at: At, acts: { k: string; v?: any }[], contact: string | null, data: { entry: string; form: string }) {
  if (contact) for (const i of new Set(acts.filter(a => a.k === 'flow').map(a => a.v))) if (isId(i)) { const w = await q.one('select id, version from workflows where id = $1 and is_on and deleted_at is null', [i]); if (w) await start(q, at, w as any, contact, { data, about: data.entry }) }
}
/** An address that opens after sending. Answers can stand in it, but they can never change where it leads. */
export const goTo = (url: unknown, doc: any, V: any, vis: Set<string>) => { const s = String(url || '').trim(), i = s.search(/[?#]/), head = i < 0 ? s : s.slice(0, i), o = { vis }; const put = (x: string) => x.replace(/\{\{[^{}]*\}\}/g, m => encodeURIComponent(draw.foPipe(m, doc, V, o))); const u = draw.safeUrl(/^(https?:\/\/)?[^/]*\{\{/i.test(head) ? '' : put(s)); return /^(https?:|\/)/.test(u) ? u : '' };

/** One answer as a page for paper. */
export async function entryPage(q: Q, at: At, id: string) {
  const e = await q.one('select e.*, coalesce(f.name, d.name) as form, f.live as doc, f.draft from form_entries e left join forms f on f.id = e.form_id left join designs d on d.id = e.design_id where e.id = $1', [id]); if (!e) return null;
  const h = await homeOf(q, at), lang = e.lang || h.lang, files = await q.all(`select id, question, name, type, case when type in ('image/png', 'image/jpeg', 'image/webp') and size < 3000000 then data end as data from entry_files where entry_id = $1 order by created_at`, [id]), th = e.doc?.th || {}, c = /^#[0-9a-f]{6}$/i.test(th.c) ? th.c : '#2f5bff', logo = /^\/a\/[0-9a-f-]{36}$/.test(th.logo || h.look?.logo || '') ? th.logo || h.look?.logo : '', f = new Intl.DateTimeFormat(locale(lang), { dateStyle: 'long', timeStyle: 'short', timeZone: h.timezone });
  const show = (a: any) => { const p = files.filter(x => x.question === a.id && x.data); return p.length ? p.map(x => `<img src="data:${x.type};base64,${x.data.toString('base64')}" alt="${esc(x.name)}">`).join('') : a.v && Array.isArray(a.a) ? `<ul>${a.a.map((x: any) => `<li>${esc(x)}</li>`).join('')}</ul>` : esc(answerText(a.a) || '–') };
  return `<!DOCTYPE html><html lang="${esc(locale(lang))}"${rtl(lang) ? ' dir="rtl"' : ''}><head><meta charset="utf-8"><title>${esc(e.form)}</title>${paper(h.profile.country)}<link rel="stylesheet" href="/css/fonts.css"><style>body{margin:0;color:#161a2b;font-size:14px;line-height:1.5}header{display:flex;justify-content:space-between;gap:20px;padding-bottom:14px;border-bottom:3px solid ${c}}header img{max-height:54px}h1{margin:18px 0 4px;font-size:24px}p{margin:0 0 16px;color:#585e74}dl{margin:0}dl>div{padding:9px 0;border-bottom:1px solid #dfe3ee;break-inside:avoid}dt{color:#585e74;font-size:12px}dd{margin:2px 0 0;font-weight:600;white-space:pre-line;overflow-wrap:anywhere}dd img{display:block;max-width:100%;max-height:320px;margin-top:6px}ul{margin:0;padding-inline-start:18px}</style></head><body><header><b>${esc(h.name)}</b>${logo ? `<img src="${esc(logo)}" alt="">` : ''}</header><h1>${esc(e.form)}</h1><p>${esc(f.format(e.at))}${e.outcome ? ` · ${esc(e.outcome)}` : ''}</p><dl>${(e.answers as any[]).map(a => `<div><dt>${esc(a.q)}</dt><dd>${show(a)}</dd></div>`).join('')}</dl></body></html>`;
}
