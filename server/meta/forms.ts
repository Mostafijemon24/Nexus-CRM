// Forms that open inside WhatsApp (Meta calls them Flows): building, publishing, sending, and what happens with the answers.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { at, j } from '../crud.ts';
import { csvCell } from '../csv.ts';
import { tx, type Q } from '../db.ts';
import { answerText, merge, values, type At } from '../fill.ts';
import { account, audit, fail, id, isId, limit, text } from '../http.ts';
import { notify } from '../notify.ts';
import type { Card } from '../registry.ts';
import { every, graph } from './graph.ts';
import { queueNet, type Send } from './out.ts';
import { acc, metaDo, waToken } from './templates.ts';

/** The newest version in ms__guides_changelogs.txt. */
export const VERSION = '7.3';
export const CATS = ['SIGN_UP', 'SIGN_IN', 'APPOINTMENT_BOOKING', 'LEAD_GENERATION', 'CONTACT_US', 'CUSTOMER_SUPPORT', 'SURVEY', 'OTHER'];
const TYPES = ['heading', 'text', 'caption', 'picture', 'short', 'long', 'email', 'phone', 'number', 'date', 'one', 'many', 'drop', 'consent'] as const;
/** l: the question or the text. h: help under it. r: must be answered. o: choices. map: name, first, last, email, phone, company, custom.<key> or tag. tag: what a ticked consent adds. */
export type El = { id: string; t: typeof TYPES[number]; l: string; h?: string; r?: boolean; o?: string[]; map?: string; tag?: string; pic?: string; /** the page that opens at Read more, next to a consent */ url?: string };
export type Doc = { screens: { id: string; t: string; ok: string; els: El[] }[] };
const str = (v: unknown, n: number) => String(v ?? '').replace(/\0/g, '').slice(0, n), rid = () => randomBytes(4).toString('hex').slice(0, 6), ASKS = new Set(['short', 'long', 'email', 'phone', 'number', 'date', 'one', 'many', 'drop', 'consent']), PICKS = new Set(['one', 'many', 'drop']);
export function readDoc(b: any): Doc {
  const ids = new Set<string>(), one = (v: unknown) => { let i = /^[a-z0-9]{3,12}$/.test(String(v)) ? String(v) : rid(); while (ids.has(i)) i = rid(); ids.add(i); return i };
  const screens = (Array.isArray(b?.screens) ? b.screens : []).slice(0, 10).map((s: any) => ({ id: one(s?.id), t: str(s?.t, 80), ok: str(s?.ok, 60), els: (Array.isArray(s?.els) ? s.els : []).filter((e: any) => TYPES.includes(e?.t)).slice(0, 60).map((e: any): El => ({ id: one(e.id), t: e.t, l: str(e.l, 4200), ...(ASKS.has(e.t) ? { h: str(e.h, 120), r: !!e.r, map: /^(name|first|last|email|phone|company|tag|custom\.[\w-]{1,60})$/.test(e.map) ? e.map : '' } : {}), ...(PICKS.has(e.t) ? { o: (Array.isArray(e.o) ? e.o : []).slice(0, 200).map((x: unknown) => str(x, 80)) } : {}), ...(e.t === 'consent' ? { tag: str(e.tag, 60), url: str(e.url, 1000).trim() } : {}), ...(e.t === 'picture' ? { pic: /^\/a\/[0-9a-f-]{36}$/.test(e.pic) ? e.pic : '' } : {}) })) }));
  return { screens: screens.length ? screens : [{ id: one(''), t: 'Your details', ok: 'Send', els: [] }] };
}
/** The name of a question inside Meta: readable, and still found when the words of the question change. */
export const keyOf = (e: El) => `${e.l.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30).replace(/_+$/, '') || 'question'}_${e.id}`;
const letters = (i: number) => 'SCREEN_' + String.fromCharCode(65 + i), LAB: Record<string, number> = { short: 20, long: 20, email: 20, phone: 20, number: 20, date: 40, one: 30, many: 30, drop: 20 }, SHORT: Record<string, string> = { short: 'Your answer', long: 'Your answer', email: 'Email', phone: 'Phone number', number: 'Number', date: 'Date', one: 'Choose one', many: 'Choose', drop: 'Choose' };
/** The form as Meta wants it. pics: picture → base64. A long question stands above its field, because labels are short there. */
export function flowJson(d: Doc, pics: Record<string, string> = {}): any {
  const last = d.screens.length - 1, say = (type: string, t: string) => ({ type, text: t.trim() });
  const el = (e: El): any[] => {
    const l = e.l.trim(), name = keyOf(e), long = l.length > (LAB[e.t] || 999), above = long ? [say('TextBody', l)] : [], label = long ? SHORT[e.t]! : l, base = { label, name, required: !!e.r }, help = e.h?.trim() ? { 'helper-text': e.h.trim() } : {}, src = (e.o || []).map(o => o.trim()).filter(Boolean).map(o => ({ id: o, title: o }));
    switch (e.t) {
      case 'heading': return [say('TextHeading', l)]; case 'text': return [say('TextBody', l)]; case 'caption': return [say('TextCaption', l)];
      case 'picture': return pics[e.pic || ''] ? [{ type: 'Image', src: pics[e.pic!], 'scale-type': 'contain', ...(l ? { 'alt-text': l } : {}) }] : [];
      case 'long': return [...above, { type: 'TextArea', ...base, ...help }]; case 'date': return [...above, { type: 'CalendarPicker', ...base, ...help }];
      case 'one': return [...above, { type: 'RadioButtonsGroup', ...base, 'data-source': src }]; case 'many': return [...above, { type: 'CheckboxGroup', ...base, 'data-source': src }]; case 'drop': return [...above, { type: 'Dropdown', ...base, 'data-source': src }];
      case 'consent': return [{ type: 'OptIn', ...base, ...(e.url?.trim() ? { 'on-click-action': { name: 'open_url', url: e.url.trim() } } : {}) }];
      default: return [...above, { type: 'TextInput', ...base, 'input-type': e.t === 'short' ? 'text' : e.t, ...help }];
    }
  };
  return { version: VERSION, screens: d.screens.map((s, i) => ({ id: letters(i), title: s.t.trim(), ...(i === last ? { terminal: true, success: true } : {}), data: {}, layout: { type: 'SingleColumnLayout', children: [{ type: 'Form', name: 'form', children: [...s.els.flatMap(el), { type: 'Footer', label: s.ok.trim(), 'on-click-action': i < last ? { name: 'navigate', next: { type: 'screen', name: letters(i + 1) }, payload: {} } : { name: 'complete', payload: Object.fromEntries(d.screens.flatMap((x, k) => x.els.filter(e => ASKS.has(e.t)).map(e => [keyOf(e), k === i ? `\${form.${keyOf(e)}}` : `\${screen.${letters(k)}.form.${keyOf(e)}}`]))) } }] }] } })) };
}
/** What Meta would refuse, before it is asked. at: the number of the screen or the question. */
export function wrong(d: Doc, files: Record<string, { type: string; size: number }> = {}): { at: string; text: string }[] {
  const l: { at: string; text: string }[] = [], no = (at: string, text: string) => l.push({ at, text }); if (!d.screens.some(s => s.els.some(e => ASKS.has(e.t)))) no(d.screens[0]!.id, 'Add at least one question'); let total = 0;
  for (const s of d.screens) {
    if (!s.t.trim()) no(s.id, 'Write a title for this screen'); if (!s.ok.trim()) no(s.id, 'Write the text of the button'); else if (s.ok.trim().length > 35) no(s.id, 'The text of the button may have 35 characters'); if (!s.els.length) no(s.id, 'This screen is empty');
    const n = (...t: string[]) => s.els.filter(e => t.includes(e.t)).length; if (flowJson({ screens: [s] }).screens[0].layout.children[0].children.length > 50) no(s.id, 'A screen may have 50 parts. Move some to another screen.'); if (n('picture') > 3) no(s.id, 'A screen may have three pictures'); if (n('consent') > 5) no(s.id, 'A screen may have five consents');
    for (const e of s.els) { const t = e.l.trim(); if (!t && e.t !== 'picture') no(e.id, ASKS.has(e.t) ? 'Write the question' : 'Write the text'); const max = ({ heading: 80, caption: 409, text: 4096, consent: 120 } as any)[e.t] || 4096; if (t.length > max) no(e.id, `This text may have ${max} characters`); if ((e.h || '').trim().length > 80) no(e.id, 'The help text may have 80 characters'); if (/\$\{/.test(t)) no(e.id, 'The signs ${ cannot be used here'); if (e.url?.trim() && !/^https:\/\/[^\s/]+\.[^\s]+$/.test(e.url.trim())) no(e.id, 'The link has to begin with https://');
      if (PICKS.has(e.t)) { const o = (e.o || []).map(x => x.trim()).filter(Boolean); if (!o.length) no(e.id, 'Add at least one choice'); if (o.length > (e.t === 'drop' ? 200 : 20)) no(e.id, `This question may have ${e.t === 'drop' ? 200 : 20} choices`); if (o.some(x => x.length > 30)) no(e.id, 'A choice may have 30 characters'); if (new Set(o).size < o.length) no(e.id, 'Two choices are the same') }
      if (e.t === 'picture') { const f = files[e.pic || '']; if (!f) no(e.id, 'Choose a picture'); else { total += f.size; if (!/png|jpeg/.test(f.type)) no(e.id, 'WhatsApp takes PNG and JPG pictures here'); if (f.size > 300 * 1024) no(e.id, 'The picture may have 300 KB. Make it smaller first.') } } }
  }
  if (total > 1024 * 1024) no(d.screens[0]!.id, 'All pictures together may have 1 MB'); return l;
}
/** One of our own forms as a starting point. What WhatsApp cannot ask is left out and named. */
export function fromForm(f: any, custom: Set<string>): { doc: Doc; lost: string[] } {
  const lost: string[] = [], T: Record<string, El['t']> = { name: 'short', email: 'email', phone: 'phone', text: 'short', area: 'long', select: 'drop', radio: 'one', check: 'many', date: 'date', number: 'number', consent: 'consent', heading: 'heading', para: 'text', url: 'short', address: 'long', stars: 'one', nps: 'drop' }, bare = (s: unknown) => String(s || '').replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const screens = (f.pages || []).map((p: any, i: number, all: any[]) => ({ id: '', t: bare(p.t).slice(0, 60) || 'Your details', ok: i < all.length - 1 ? 'Continue' : 'Send', els: (p.f || []).flatMap((x: any): any[] => { const t = T[x.t], l = bare(x.l || x.text || x.h); if (!t) { if (x.t !== 'hidden' && x.t !== 'divider') lost.push(l || x.t); return [] } const map = x.map && x.map !== 'none' ? x.map : ['name', 'email', 'phone'].includes(x.t) ? x.t : ''; return [{ id: '', t, l, h: ASKS.has(t) && x.h ? bare(x.h).slice(0, 80) : '', r: !!x.r, map: !map.startsWith('custom.') || custom.has(map.slice(7)) ? map : '', o: x.t === 'stars' ? ['5', '4', '3', '2', '1'] : x.t === 'nps' ? ['10', '9', '8', '7', '6', '5', '4', '3', '2', '1', '0'] : [...new Set((x.o || []).map((o: any) => bare(typeof o === 'string' ? o.split(' = ')[0] : o?.t || o?.l).slice(0, 30)).filter(Boolean))] }] }) })).filter((s: any) => s.els.length);
  return { doc: readDoc({ screens }), lost };
}

/* ---- At Meta ---- */
/** What Meta finds wrong, with the place in our own words. */
const ERR: Record<string, string> = { INVALID_PROPERTY_VALUE: 'A value is not allowed' };
export function plainErrors(l: any, d: Doc): { at: string | null; text: string }[] {
  return (Array.isArray(l) ? l : []).slice(0, 30).map((e: any) => { const path = String(e.pointers?.[0]?.path || ''), n = path.match(/screens\s*\[(\d+)\]/), k = [...path.matchAll(/children\s*\[(\d+)\]/g)].at(-1), s = n ? d.screens[Number(n[1])] : undefined; let at: string | null = s?.id || null, where = s ? `Screen ${s.t}` : '';
    if (s && k) { let i = Number(k[1]); for (const x of s.els) { const c = flowJson({ screens: [{ ...s, els: [x] }] }).screens[0].layout.children[0].children.length - 1; if (i < c) { at = x.id; where += `, ${x.l.slice(0, 40)}`; break } i -= c } }
    return { at, text: `${where ? where + ': ' : ''}${ERR[e.error] || 'Meta does not accept this'}. Meta says: ${String(e.message || e.error || '').slice(0, 300)}` } });
}
const FLOW = 'id,name,categories,status,validation_errors,json_version,health_status';
const pics = async (q: Q, d: Doc) => { const ids = [...new Set(d.screens.flatMap(s => s.els.map(e => e.pic || '')).filter(Boolean))].map(p => p.slice(3)), l = ids.length ? await q.all<any>('select id, type, size::float8 as size, data from assets where id = any($1::uuid[])', [ids]) : []; return { files: Object.fromEntries(l.map(f => ['/a/' + f.id, { type: f.type, size: f.size }])), data: Object.fromEntries(l.map(f => ['/a/' + f.id, f.data.toString('base64')])) } };
const row = async (q: Q, i: string, lock = '') => await q.one(`select * from wa_flows where id = $1 ${lock}`, [i]) || fail(404, 'Not found');
/** Puts the newest state of the form at Meta. Returns the number there and what Meta finds wrong. */
async function push(a: At, i: string): Promise<{ ext: string; errors: { at: string | null; text: string }[]; token: string }> {
  const x = await tx(acc(a), async q => { const f = await row(q, i); if (!f.own) fail(409, 'This form was made at Meta. It can only be changed there.'); if (['DEPRECATED', 'BLOCKED'].includes(f.status)) fail(409, f.status === 'BLOCKED' ? 'WhatsApp has blocked this form' : 'This form is retired. Duplicate it instead.'); const d = f.doc as Doc, p = await pics(q, d), w = wrong(d, p.files); if (w.length) fail(400, w[0]!.text, w[0]!.at); return { f, d, p, w: await waToken(q) } });
  const { token, c } = x.w, body = Buffer.from(JSON.stringify(flowJson(x.d, x.p.data))); let ext = x.f.ext_id as string | null;
  const r = await metaDo(async () => {
    if (!ext) { ext = String((await graph(token, `${c.config.waba}/flows`, { json: { name: x.f.name, categories: x.f.cats } })).id); await tx(acc(a), q => q.all('update wa_flows set ext_id = $2, synced_at = now() where id = $1', [i, ext])) } else await graph(token, ext, { json: { name: x.f.name, categories: x.f.cats } });
    const b = new FormData(); b.append('name', 'flow.json'); b.append('asset_type', 'FLOW_JSON'); b.append('file', new Blob([new Uint8Array(body)], { type: 'application/json' }), 'flow.json'); return await graph(token, `${ext}/assets`, { method: 'POST', body: b, ms: 60_000 });
  }), errors = plainErrors(r?.validation_errors, x.d);
  // A published form goes back to a draft at Meta as soon as something new arrives, until it is published again.
  await tx(acc(a), q => q.all(`update wa_flows set errors = $2, status = 'DRAFT', live = doc, synced_at = now() where id = $1`, [i, j(errors)])); return { ext: ext!, errors, token };
}
export async function syncForms(a: At): Promise<{ n: number }> {
  const start = Date.now(), { c, token } = await tx(acc(a), q => waToken(q)), l = await every(token, `${c.config.waba}/flows?fields=${FLOW}&limit=100`, 2000);
  return await tx(acc(a), async q => {
    const mine = await q.all('select * from wa_flows for update'), ids = new Set(l.map(f => String(f.id)));
    for (const f of l) { const m = mine.find(x => x.ext_id === String(f.id)), status = String(f.status || 'DRAFT').toUpperCase(); if (m) { if (+(m.synced_at || 0) > start - 5000) continue; if (m.status !== status && ['BLOCKED', 'THROTTLED'].includes(status)) await notify(q, a, { kind: 'wa_template', title: status === 'BLOCKED' ? 'WhatsApp blocked a form' : 'WhatsApp slowed down a form', text: m.name, go: `wa-form/${m.id}` }); await q.all('update wa_flows set status = $2, health = $3, name = case when own then name else $4 end, synced_at = now() where id = $1', [m.id, status, f.health_status ? j(f.health_status) : null, String(f.name || m.name)]) }
      else await q.all(`insert into wa_flows (agency_id, account_id, ext_id, name, cats, status, health, own, synced_at) values ($1, $2, $3, $4, $5, $6, $7, false, now())`, [a.agency, a.account, String(f.id), String(f.name || 'Form'), (f.categories || []).filter((x: string) => CATS.includes(x)), status, f.health_status ? j(f.health_status) : null]) }
    for (const m of mine) if (m.ext_id && !ids.has(m.ext_id) && +(m.synced_at || 0) < start - 60_000) await q.all(m.own ? `update wa_flows set ext_id = null, status = 'DRAFT', errors = '[]', preview = null where id = $1` : 'delete from wa_flows where id = $1', [m.id]);
    return { n: l.length };
  });
}

/* ---- Sending and answers ---- */
/** Sends a form to one person as a message with a button. Works within 24 hours after they wrote; at other times a template with a form button does it. */
export async function sendForm(q: Q, a: At, m: Omit<Send, 'net' | 'body' | 'extra' | 'files'> & { form: string; text: string; label?: string; data?: any }): Promise<{ id: string } | { why: string }> {
  const { form, text: words, label, data, ...rest } = m, f = isId(form) ? await q.one('select id, ext_id, name, status, button from wa_flows where id = $1', [form]) : null; if (!f) return { why: 'This form is gone' }; if (!f.ext_id || !['PUBLISHED', 'THROTTLED'].includes(f.status)) return { why: 'This form is not published yet' };
  const body = merge(words, await values(q, a, m.contact, data || {})).trim(); if (!body) return { why: 'Write a message first' }; return await queueNet(q, a, { ...rest, net: 'WhatsApp', body: body.slice(0, 1024), extra: { flow: { id: f.ext_id, button: (label || f.button || 'Open').trim().slice(0, 30), token: f.id } } });
}
const pretty = (k: string) => { const s = k.replace(/_[a-z0-9]{6}$/, '').replace(/[_-]+/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1) };
/** Somebody has filled in a form: the answers are kept, and the contact is brought up to date. */
export async function filled(q: Q, a: At, o: { contact: string; message: string; answers: any }) {
  const { flow_token: token, ...got } = o.answers && typeof o.answers === 'object' ? o.answers : {} as any, f = isId(token) ? await q.one('select * from wa_flows where id = $1', [token]) : null, els = [f?.live, f?.doc].flatMap((d: Doc | null) => d?.screens?.flatMap(s => s.els) || []), find = (k: string) => els.find((e: El) => keyOf(e) === k) || els.find((e: El) => k.endsWith('_' + e.id)), list: { id: string; q: string; a: unknown }[] = [], set: Record<string, unknown> = {}, tags = new Set<string>((f?.after?.tags || []) as string[]);
  const keys = Object.keys(got).slice(0, 200), order = (k: string) => { const i = els.findIndex((e: El) => k.endsWith('_' + e.id)); return i < 0 ? 999 : i }; for (const k of keys.sort((x, y) => order(x) - order(y))) { const v = got[k]; if (v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length)) continue; const e = find(k) as El | undefined, z = Array.isArray(v) ? v.slice(0, 200).map(x => str(x, 200)) : typeof v === 'boolean' ? v : typeof v === 'object' ? str(JSON.stringify(v), 2000) : str(v, 4000); list.push({ id: e?.id || k.slice(0, 80), q: e?.l || pretty(k), a: z });
    if (e?.map === 'tag') for (const x of [z].flat()) if (typeof x === 'string' && x.trim()) tags.add(x.trim().slice(0, 60)); if (e?.map && e.map !== 'tag') set[e.map] = z; if (e?.t === 'consent' && z === true && e.tag?.trim()) tags.add(e.tag.trim()) }
  const n = await q.one('insert into wa_answers (agency_id, account_id, flow_id, contact_id, message_id, form, answers) values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing returning id', [a.agency, a.account, f?.id || null, o.contact, o.message, f?.name || '', j(list)]); if (!n) return;
  await q.all(`update messages set extra = coalesce(extra, '{}') || jsonb_build_object('answers', $2::jsonb, 'form', $3::text) where id = $1`, [o.message, j(list), f?.name || '']);
  const defs = Object.keys(set).some(k => k.startsWith('custom.')) ? await q.all('select key, type, options from custom_fields') : [], custom: any = {}; for (const d of defs) { const v = set['custom.' + d.key]; if (v === undefined) continue; const s = answerText(v).trim(); if (d.type === 'toggle') custom[d.key] = v === true || /^(true|yes|1|on)$/i.test(s); else if (d.type === 'number') { if (s && Number.isFinite(Number(s))) custom[d.key] = Number(s) } else if (d.type === 'select') { const x = d.options.find((x: string) => x.toLowerCase() === s.toLowerCase()); if (x) custom[d.key] = x } else if (d.type !== 'date' || /^\d{4}-\d\d-\d\d$/.test(s)) custom[d.key] = s.slice(0, 2000) }
  const t = (k: string, max: number) => typeof set[k] === 'string' ? (set[k] as string).trim().slice(0, max) : '', name = t('name', 160) || [t('first', 80), t('last', 80)].filter(Boolean).join(' '), mail = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(t('email', 254)) ? t('email', 254).toLowerCase() : '', phone = t('phone', 30).replace(/[^\d+]/g, '');
  // The person wrote from their own phone, so their new answers replace what an own field held. Name, email and phone are only filled when they are still missing.
  await q.all(`update contacts set email = coalesce(email, nullif($2, '')), phone = coalesce(phone, nullif($3, '')), company = coalesce(nullif(company, ''), nullif($4, '')), name = case when $5 <> '' and (name = phone or name = email or name ~ '^(@|\\+?[0-9 ()-]+$)') then $5 else name end, custom = custom || $6::jsonb, tags = array(select distinct unnest(tags || $7::text[])), updated_at = now() where id = $1`, [o.contact, mail, /^\+\d{8,15}$/.test(phone) ? phone : '', t('company', 160), name, j(custom), [...tags]]);
  const who = (await q.one('select name from contacts where id = $1', [o.contact]))?.name || ''; await q.all('select emit($1, $2, $3, $4, $5)', [a.agency, a.account, 'wa_form', o.contact, j({ form: f?.id || null, name: f?.name || '', answer: n.id, message: o.message, text: list.map(x => `${x.q}: ${answerText(x.a)}`).join('\n').slice(0, 4000) })]);
  await notify(q, a, { kind: 'wa_form', title: 'Somebody filled in a WhatsApp form', text: [who, f?.name].filter(Boolean).join(': '), go: `conversations/${o.contact}`, contact: o.contact });
}
/** For the page of a contact. */
export async function formCard(q: Q, _a: At, contact: string): Promise<Card | null> {
  const l = await q.all('select id, form, answers, at from wa_answers where contact_id = $1 order by at desc limit 5', [contact]); if (!l.length) return null;
  return { title: 'WhatsApp forms', icon: 'clipboard-list', go: 'conversations/' + contact, rows: l.flatMap(x => [{ text: x.form || 'WhatsApp form', note: x.at.toISOString().slice(0, 10), ...(x.form ? {} : { tr: true as const }) }, ...x.answers.slice(0, 12).map((y: any) => ({ text: answerText(y.a).slice(0, 300), note: String(y.q).slice(0, 120) }))]) };
}

/* ---- Routes ---- */
export async function formRoutes(app: FastifyInstance) {
  const B = '/api/accounts/:acc/wa-forms', pid = (r: any) => id(r.params.id), LIST = `x.id, x.ext_id, x.name, x.status, x.own, x.cats, x.button, x.health, x.errors, x.updated_at, x.doc is distinct from x.live as changed, (select count(*)::int from wa_answers w where w.flow_id = x.id) as answers, (select max(at) from wa_answers w where w.flow_id = x.id) as last`;
  const show = async (q: Q, f: any) => { const d = readDoc(f.doc), p = await pics(q, d); return { id: f.id, ext_id: f.ext_id, name: f.name, status: f.status, own: f.own, cats: f.cats, button: f.button, after: f.after, errors: f.errors, health: f.health, rev: f.rev, form_id: f.form_id, changed: !f.live || j(f.live) !== j(f.doc), doc: d, wrong: f.own ? wrong(d, p.files) : [] } };
  app.get(B, async r => { const c = await account(r, 'admin'), off = Math.max(0, Math.floor(Number((r.query as any).offset)) || 0), s = String((r.query as any).q || '').trim(), like = s ? `%${s.toLowerCase().slice(0, 80).replace(/[\\%_]/g, '\\$&')}%` : null; return await tx(c.scope, async q => ({ total: (await q.one('select count(*)::int n from wa_flows where $1::text is null or lower(name) like $1', [like]))!.n, rows: await q.all(`select ${LIST} from wa_flows x where $1::text is null or lower(x.name) like $1 order by x.updated_at desc, x.id limit 50 offset ${off}`, [like]), ...(off ? {} : { linked: !!await q.one(`select 1 from channels where kind = 'whatsapp' and config ? 'waba'`), synced: (await q.one('select max(synced_at) as t from wa_flows'))!.t, forms: await q.all(`select id, name from forms where deleted_at is null order by name limit 300`) }) })) });
  /** For the inbox and the automations: what can be sent now. */
  app.get(B + '/ready', async r => { const c = await account(r); return await tx(c.scope, q => q.all(`select id, name, button, status from wa_flows where ext_id is not null and status in ('PUBLISHED', 'THROTTLED') order by name limit 300`)) });
  app.post(B + '/sync', async r => { const c = await account(r, 'admin'); await limit('wasync:' + c.account.id, 10, 10); return await metaDo(() => syncForms(at(c))) });
  app.post(B, async r => {
    const c = await account(r, 'admin'), b = r.body as any; return await tx(c.scope, async q => {
      if ((await q.one('select count(*)::int n from wa_flows'))!.n >= 1000) fail(409, 'There is no room for more forms'); let doc = readDoc({ screens: [{ t: 'Your details', ok: 'Send', els: [{ t: 'heading', l: 'Tell us about you' }, { t: 'short', l: 'Full name', r: true, map: 'name' }, { t: 'email', l: 'Email', map: 'email' }] }] }), lost: string[] = [], from: any = null, name = String(b?.name || '').trim();
      if (b?.form) { from = await q.one('select id, name, draft from forms where id = $1 and deleted_at is null', [id(b.form)]) || fail(404, 'Not found'); const x = fromForm(from.draft, new Set((await q.all('select key from custom_fields')).map(k => k.key))); doc = x.doc; lost = x.lost; name ||= from.name } else if (b?.copy) { from = await row(q, id(b.copy)); if (!from.own) fail(409, 'This form was made at Meta. It can only be changed there.'); doc = readDoc(from.doc); name ||= from.name + ' 2' }
      name = text(name, 'a name', 100, 1, 'name'); const n = (await q.one('insert into wa_flows (agency_id, account_id, name, doc, form_id, cats, after, button, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id', [c.agency.id, c.account.id, name, j(doc), b?.form ? from.id : null, b?.copy ? from.cats : ['OTHER'], j(b?.copy ? from.after : {}), b?.copy ? from.button : 'Open the form', c.me.id]))!.id; await audit(q, r, c.me, 'Added a WhatsApp form', name, at(c)); return { id: n, lost };
    });
  });
  app.get(B + '/:id', async r => { const c = await account(r, 'admin'); return await tx(c.scope, async q => ({ ...await show(q, await row(q, pid(r))), fields: await q.all('select key, label, type from custom_fields order by label'), tags: (await q.all('select distinct unnest(tags) as t from contacts where deleted_at is null order by 1 limit 200')).map(x => x.t), linked: !!await q.one(`select 1 from channels where kind = 'whatsapp' and config ? 'waba'`), answers: (await q.one('select count(*)::int n from wa_answers where flow_id = $1', [pid(r)]))!.n, used: await q.all(`select id, title, name from wa_templates where parts::text like $1 limit 20`, [`%${pid(r)}%`]) })) });
  app.put(B + '/:id', async r => {
    const c = await account(r, 'admin'), b = r.body as any; return await tx(c.scope, async q => { const f = await row(q, pid(r), 'for update'); if (Number(b?.rev) !== f.rev) fail(409, 'Somebody else has changed this form', 'rev'); if (!f.own) fail(409, 'This form was made at Meta. It can only be changed there.');
      const cats = (Array.isArray(b.cats) ? b.cats : f.cats).filter((x: string) => CATS.includes(x)).slice(0, 8), tags = [...new Set((Array.isArray(b.after?.tags) ? b.after.tags : []).map((t: unknown) => str(t, 60).trim()).filter(Boolean))].slice(0, 20); return await show(q, await q.one('update wa_flows set name = $2, doc = $3, cats = $4, after = $5, button = $6, rev = rev + 1, updated_at = now() where id = $1 returning *', [f.id, text(b.name, 'a name', 100, 1, 'name'), j(readDoc(b.doc)), cats.length ? cats : ['OTHER'], j({ tags }), text(b.button || 'Open', 'the text of the button', 25, 1, 'button')])) });
  });
  const busy = (c: any) => limit('waform:' + c.account.id, 60, 60);
  app.post(B + '/:id/publish', async r => {
    const c = await account(r, 'admin'), i = pid(r); await busy(c); const p = await push(at(c), i); if (p.errors.length) return { errors: p.errors }; await metaDo(() => graph(p.token, `${p.ext}/publish`, { method: 'POST' }));
    await tx(c.scope, async q => { const f = await q.one(`update wa_flows set status = 'PUBLISHED', errors = '[]', preview = null, synced_at = now(), updated_at = now() where id = $1 returning name`, [i]); await audit(q, r, c.me, 'Published a WhatsApp form', f?.name, at(c)) }); return { status: 'PUBLISHED' };
  });
  /** Meta's own preview, where the form can be tried. For a published form it shows what is published, so that nothing changes by looking. */
  app.post(B + '/:id/preview', async r => {
    const c = await account(r, 'admin'), i = pid(r); await busy(c); const f = await tx(c.scope, q => row(q, i)); let ext = f.ext_id as string | null, token: string; if (f.own && (!ext || f.status === 'DRAFT')) { const p = await push(at(c), i); if (p.errors.length) return { errors: p.errors }; ({ ext, token } = p) } else token = (await tx(c.scope, q => waToken(q))).token;
    const x = await metaDo(() => graph(token, `${ext}?fields=preview.invalidate(false)`)), url = String(x?.preview?.preview_url || ''); if (!/^https:\/\//.test(url)) fail(502, 'Meta did not give a preview'); await tx(c.scope, q => q.all('update wa_flows set preview = $2, preview_until = $3 where id = $1', [i, url, x.preview.expires_at && !Number.isNaN(+new Date(x.preview.expires_at)) ? new Date(x.preview.expires_at) : null])); return { url };
  });
  app.post(B + '/:id/retire', async r => { const c = await account(r, 'admin'), i = pid(r), x = await tx(c.scope, async q => { const f = await row(q, i); if (!['PUBLISHED', 'THROTTLED'].includes(f.status) || !f.ext_id) fail(409, 'Only a published form can be retired'); return { f, w: await waToken(q) } }); await metaDo(() => graph(x.w.token, `${x.f.ext_id}/deprecate`, { method: 'POST' })); await tx(c.scope, async q => { await q.all(`update wa_flows set status = 'DEPRECATED', synced_at = now() where id = $1`, [i]); await audit(q, r, c.me, 'Retired a WhatsApp form', x.f.name, at(c)) }); return {} });
  /** Meta only deletes drafts. A retired form can be taken off our list; its answers stay with the contacts. */
  app.delete(B + '/:id', async r => { const c = await account(r, 'admin'), i = pid(r), x = await tx(c.scope, async q => { const f = await row(q, i); if (f.ext_id && f.status !== 'DRAFT') fail(409, 'Meta only deletes drafts. Retire this form instead.'); return { f, w: f.ext_id ? await waToken(q).catch(() => null) : null } }); if (x.f.ext_id && x.w) await metaDo(() => graph(x.w!.token, x.f.ext_id, { method: 'DELETE' })); await tx(c.scope, async q => { await q.all('delete from wa_flows where id = $1', [i]); await audit(q, r, c.me, 'Deleted a WhatsApp form', x.f.name, at(c)) }); return {} });
  app.post(B + '/:id/send', async r => { const c = await account(r), b = r.body as any; return await tx(c.scope, async q => { const k = await q.one('select 1 from contacts where id = $1 and deleted_at is null and ($2::uuid is null or owner_id = $2)', [id(b?.contact), c.onlyMine ? c.me.id : null]); if (!k) fail(404, 'Not found'); const n = isId(b?.number) ? await q.one('select ext_id from wa_numbers where id = $1', [b.number]) : /^\d{5,30}$/.test(b?.number || '') ? await q.one('select ext_id from wa_numbers where ext_id = $1', [b.number]) : null, x = await sendForm(q, at(c), { contact: b.contact, form: pid(r), text: text(b.text, 'the message', 1024, 1, 'text'), label: String(b.label || ''), user: c.me.id, ours: n?.ext_id }); return 'why' in x ? fail(409, x.why) : x }) });
  app.get(B + '/:id/answers', async r => { const c = await account(r, 'admin'), off = Math.max(0, Math.floor(Number((r.query as any).offset)) || 0); return await tx(c.scope, async q => { const f = await row(q, pid(r)); return { name: f.name, total: (await q.one('select count(*)::int n from wa_answers where flow_id = $1', [f.id]))!.n, rows: await q.all(`select w.id, w.at, w.answers, w.contact_id, k.name as contact from wa_answers w left join contacts k on k.id = w.contact_id where w.flow_id = $1 order by w.at desc, w.id limit 50 offset ${off}`, [f.id]) } }) });
  app.get(B + '/:id/answers.csv', async (r, p) => { const c = await account(r, 'admin'), csv = await tx(c.scope, async q => { const f = await row(q, pid(r)), l = await q.all('select w.at, w.answers, k.name as contact, k.phone from wa_answers w left join contacts k on k.id = w.contact_id where w.flow_id = $1 order by w.at limit 100000', [f.id]), cols = new Map<string, string>(); for (const e of l) for (const a of e.answers) cols.set(a.id, a.q); await audit(q, r, c.me, 'Exported answers', `${f.name}: ${l.length}`, at(c)); return [['Date', 'Contact', 'Phone', ...cols.values()], ...l.map(e => [e.at.toISOString(), e.contact, e.phone, ...[...cols.keys()].map(k => answerText(e.answers.find((a: any) => a.id === k)?.a))])].map(x => x.map(csvCell).join(',')).join('\r\n') }); return p.type('text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="whatsapp-form.csv"').send(csv) });
  app.delete(B + '/:id/answers/:answer', async r => { const c = await account(r, 'admin'); await tx(c.scope, async q => { if (!(await q.all('delete from wa_answers where id = $1 and flow_id = $2 returning id', [id((r.params as any).answer), pid(r)])).length) fail(404, 'Not found'); await audit(q, r, c.me, 'Deleted an answer', '', at(c)) }); return {} });
}
