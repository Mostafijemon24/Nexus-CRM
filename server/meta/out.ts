// Sending on WhatsApp, Messenger and Instagram. queueNet puts a message in line; the background program sends it with sendNet, like every other message.
import { tx, type Q } from '../db.ts';
import { merge, values, type Home } from '../fill.ts';
import { clean, fileLink, queue, type At, type NewFile } from '../talk.ts';
import { CLOSED, freeNow, humanNow, isNet, NETS, pageToken, waToken, wayTo, type Net, type Way } from './base.ts';
import { graph, MetaError } from './graph.ts';
import { sendTik, TK_MOST } from '../adsx/tiktok-out.ts';

/** What can stand in messages.extra of something we send. to: the ID there of the message this one answers. */
export type Extra = {
  /** a login code, sealed, until the message is sent */ hide?: string;
  buttons?: { id: string; title: string }[]; list?: { button: string; rows: { id: string; title: string; about?: string }[] }; link?: { title: string; url: string }; head?: string; foot?: string;
  template?: { id: string; name: string; lang: string; named?: boolean; values: Record<string, string>; asset?: string | null; media?: string | null; place?: { name: string; address: string; lat: string; lng: string } | null };
  flow?: { id: string; button: string; token: string }; ask?: 'call' | 'place' | 'phone'; react?: { emoji: string; to: string };
  /** The answer to a comment that goes into the inbox of the person. */ comment?: string; [k: string]: unknown;
};
export const MAXLEN: Record<Net, number> = { WhatsApp: 4096, Facebook: 2000, Instagram: 1000, TikTok: 6000 };
const up = (v: unknown) => String(v || '').toUpperCase(), cut = (s: string, n: number) => clean(s, n * 4).trim().slice(0, n);
/** What a network takes: the type it calls a file, and how big it may be. Null: it does not take it. */
export function fileAs(net: Net, type: string, size: number): { as: string; why?: string } {
  const t = type.toLowerCase().split(';')[0]!, img = /^image\/(jpeg|png|webp)$/.test(t), mb = size / 1048576, too = (n: number) => mb > n ? `Files of this kind may have ${n} MB here` : undefined;
  if (net === 'WhatsApp') return img ? { as: 'image', why: too(5) } : /^video\/(mp4|3gpp)$/.test(t) ? { as: 'video', why: too(16) } : /^audio\/(aac|amr|mpeg|mp4|ogg)$/.test(t) ? { as: 'audio', why: too(16) } : { as: 'document', why: too(100) };
  if (net === 'Instagram') return /^image\/(jpeg|png)$/.test(t) ? { as: 'image', why: too(8) } : t.startsWith('video/') ? { as: 'video', why: too(25) } : t.startsWith('audio/') ? { as: 'audio', why: too(25) } : t === 'application/pdf' ? { as: 'file', why: too(25) } : { as: 'file', why: 'Instagram only takes pictures, videos, sound and PDF files' };
  if (net === 'TikTok') return { as: 'image', why: /^image\/(jpeg|png)$/.test(t) ? too(3) : 'TikTok only takes JPG and PNG pictures' };
  return { as: t.startsWith('image/') ? 'image' : t.startsWith('video/') ? 'video' : t.startsWith('audio/') ? 'audio' : 'file', why: too(25) };
}

export type Send = { contact: string; net: Net; body?: string; extra?: Extra; files?: NewFile[]; ours?: string | null; user?: string | null; auto?: string | null; when?: Date | null; bulk?: boolean; quiet?: boolean; flow_id?: string | null; step?: string | null; run_id?: string | null; campaign_id?: string | null; variant?: string | null; reply?: string | null; way?: Way };
/** Puts a message in line. Returns its ID, or why it cannot go out. Text and files are single messages there, so one call can make several; the ID is the first. */
export async function queueNet(q: Q, at: At, m: Send): Promise<{ id: string } | { why: string }> {
  const w = m.way || await wayTo(q, m.contact, m.net, m.ours); if ('why' in w) return w; const x = m.extra || {}, body = String(m.body || '').trim();
  if (!x.template && !x.comment && !m.when && !freeNow(w) && !(m.user && humanNow(m.net, w))) return { why: CLOSED[m.net] };
  if (m.net === 'TikTok' && (await q.one(`select count(*)::int as n from messages where contact_id = $1 and channel = 'TikTok' and ours = $2 and is_out and status in ('Scheduled', 'Waiting', 'Sending', 'Sent', 'Delivered') and at > $3`, [m.contact, w.ours, w.in_at]))!.n + (m.files?.length || 0) + (body ? 1 : 0) > TK_MOST) return { why: `TikTok allows ${TK_MOST} messages after each message of a person. You can write again as soon as this person writes.` };
  if (body.length > (x.buttons || x.link ? 1024 : MAXLEN[m.net]) || (m.net === 'Instagram' && Buffer.byteLength(body) > 1000)) return { why: `A message on this channel may have ${(x.buttons || x.link ? 1024 : MAXLEN[m.net]).toLocaleString('en-US')} characters` };
  for (const f of m.files || []) { const a = fileAs(m.net, f.type, f.data.length); if (a.why) return { why: a.why } }
  const base = { contact: m.contact, channel: m.net, ours: w.ours, theirs: w.theirs, user: m.user, auto: m.auto, when: m.when, bulk: m.bulk, quiet: m.quiet, flow_id: m.flow_id, step: m.step, run_id: m.run_id, campaign_id: m.campaign_id, variant: m.variant, reply: m.reply }, files = m.files || [];
  // WhatsApp shows a text under a picture, a video or a document. Everywhere else the text is a message of its own.
  const under = m.net === 'WhatsApp' && files.length > 0 && body.length <= 1024 && !m.extra && fileAs(m.net, files[0]!.type, 0).as !== 'audio'; let first = '';
  if (!under && (body || m.extra)) first = await queue(q, at, { ...base, body, extra: m.extra || null });
  for (const [i, f] of files.entries()) { const id = await queue(q, at, { ...base, body: under && !i ? body : '', files: [f] }); first ||= id }
  return first ? { id: first } : { why: 'Write a message first' };
}

/** The variables of a template: where they stand, and an example. {"key": "body.1", ...} */
export function varsOf(parts: any[]): { key: string; name: string; example: string }[] {
  const l: { key: string; name: string; example: string }[] = [], names = (s: string) => [...new Set([...String(s || '').matchAll(/\{\{\s*([\w]+)\s*\}\}/g)].map(m => m[1]!))];
  for (const p of parts) { const t = String(p.type).toLowerCase(), e = p.example || {};
    if ((t === 'header' && String(p.format || 'TEXT').toUpperCase() === 'TEXT') || t === 'body') { const pos = t === 'body' ? e.body_text?.[0] || [] : e.header_text || [], named = e.body_text_named_params || e.header_text_named_params || []; for (const [i, n] of names(p.text).entries()) l.push({ key: `${t}.${n}`, name: n, example: String(named.find((x: any) => x.param_name === n)?.example ?? pos[i] ?? '') }) }
    if (t === 'buttons') for (const [i, b] of (p.buttons || []).entries()) { if (String(b.type).toUpperCase() === 'URL' && /\{\{/.test(b.url || '')) l.push({ key: `button.${i}`, name: b.text, example: String([b.example].flat()[0] ?? '') }); if (['COPY_CODE', 'OTP'].includes(String(b.type).toUpperCase())) l.push({ key: `button.${i}`, name: b.text || 'Code', example: String([b.example].flat()[0] ?? '') }) } }
  return l;
}
/** The words that somebody sees, for our own list of messages. */
export function wordsOf(parts: any[], v: Record<string, string>) { const f = (p: any) => String(p.text || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, n) => v[`${String(p.type).toLowerCase()}.${n}`] ?? m), g = (t: string) => parts.find(p => String(p.type).toUpperCase() === t), h = g('HEADER'), b = g('BODY'), o = g('FOOTER'); return [h?.text && f(h), b && f(b), o?.text].filter(Boolean).join('\n\n') }
export type TemplateSend = Omit<Send, 'net' | 'body' | 'extra'> & { template: string; values?: Record<string, string>; data?: any; /** the number to use when the person has not written to another one of ours */ prefer?: string | null; home?: Home; /** a code that only the person sees */ hide?: string; /** more names that can stand in the values */ own?: Record<string, string> };
/** An approved template to one person, with the names and dates filled in. Works at any time. */
export async function queueTemplate(q: Q, at: At, m: TemplateSend): Promise<{ id: string } | { why: string }> {
  const t = await q.one('select * from wa_templates where id = $1', [m.template]); if (!t) return { why: 'This template is gone' }; if (t.status !== 'APPROVED') return { why: 'WhatsApp has not approved this template' };
  const w = m.way || await wayTo(q, m.contact, 'WhatsApp', m.ours || m.prefer); if ('why' in w) return w; if (t.kind === 'MARKETING' && w.no_ads) return { why: 'This person has turned off marketing messages from this business in WhatsApp' };
  const v = { ...await values(q, at, m.contact, m.data || {}, m.home), ...m.own }, got: Record<string, string> = {}, vars = varsOf(t.parts);
  // WhatsApp refuses empty values, line breaks, tabs and more than four spaces in a row.
  for (const x of vars) { const s = merge(m.values?.[x.key] ?? t.fills?.[x.key] ?? '', v).replace(/[\n\r\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, 600); if (!s) return { why: `The value for {{${x.name}}} is empty for this person` }; got[x.key] = s }
  const head = t.parts.find((p: any) => String(p.type).toUpperCase() === 'HEADER'), media = head && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(head.format).toUpperCase()) ? String(head.format).toLowerCase() : null; if (media && !t.asset_id) return { why: 'Choose the picture of this template first' }; if (up(head?.format) === 'LOCATION' && !t.place) return { why: 'Choose the place of this template first' };
  // The answer to a form names only this token, so it is the number of our own form.
  const open = (t.parts.find((p: any) => up(p.type) === 'BUTTONS')?.buttons || []).find((b: any) => up(b.type) === 'FLOW'), form = open ? (await q.one('select id from wa_flows where ext_id = $1', [String(open.flow_id)]))?.id || null : null;
  return await queueNet(q, at, { ...m, net: 'WhatsApp', way: w, files: [], body: wordsOf(t.parts, got), extra: { template: { id: t.id, name: t.name, lang: t.lang, named: vars.some(x => x.key.split('.')[0] !== 'button' && !/^\d+$/.test(x.name)), values: got, asset: t.asset_id, media, ...(up(head?.format) === 'LOCATION' ? { place: t.place } : {}) }, ...(form ? { token: form } : {}), ...(m.hide ? { hide: m.hide } : {}), buttons: (t.parts.find((p: any) => String(p.type).toUpperCase() === 'BUTTONS')?.buttons || []).map((b: any, i: number) => ({ id: String(i), title: b.text || b.type })) } });
}

/* ---- The requests ---- */
type File = { id: string; name: string; type: string; data: Buffer };
const upload = async (token: string, phone: string, f: Pick<File, 'name' | 'type' | 'data'>) => { const b = new FormData(); b.append('messaging_product', 'whatsapp'); b.append('type', f.type); b.append('file', new Blob([new Uint8Array(f.data)], { type: f.type }), f.name); return (await graph(token, `${phone}/media`, { method: 'POST', body: b, ms: 90_000 })).id as string };
const param = (t: NonNullable<Extra['template']>, part: string) => Object.entries(t.values).filter(([k]) => k.startsWith(part + '.')).map(([k, text]) => ({ type: 'text', ...(t.named ? { parameter_name: k.slice(part.length + 1) } : {}), text }));
/** Picks the body of a WhatsApp message. Exported for the tests. */
export function waBody(m: { body: string; extra: Extra | null; theirs: string; phone?: string | null; reply_to?: string | null }, parts: any[] = []): any {
  const x = m.extra || {}, to = m.phone || (/^\+?\d+$/.test(m.theirs) ? m.theirs : null), base = { messaging_product: 'whatsapp', recipient_type: 'individual', ...(to ? { to: to.replace(/\D/g, '') } : { recipient: m.theirs }), ...(m.reply_to ? { context: { message_id: m.reply_to } } : {}) }, body = { text: m.body }, more = { ...(x.head ? { header: { type: 'text', text: cut(x.head, 60) } } : {}), ...(x.foot ? { footer: { text: cut(x.foot, 60) } } : {}) };
  if (x.react) return { ...base, type: 'reaction', reaction: { message_id: x.react.to, emoji: x.react.emoji } };
  if (x.template) {
    const t = x.template, c: any[] = [], h = param(t, 'header'), b = param(t, 'body'); if (h.length) c.push({ type: 'header', parameters: h }); if (t.place) c.push({ type: 'header', parameters: [{ type: 'location', location: { latitude: t.place.lat, longitude: t.place.lng, name: t.place.name, address: t.place.address } }] }); if (b.length) c.push({ type: 'body', parameters: b });
    const btn = parts.find(p => String(p.type).toUpperCase() === 'BUTTONS')?.buttons || []; for (const [k, v] of Object.entries(t.values)) if (k.startsWith('button.')) { const i = k.slice(7), kind = String(btn[Number(i)]?.type || 'URL').toUpperCase(); c.push(kind === 'COPY_CODE' ? { type: 'button', sub_type: 'copy_code', index: i, parameters: [{ type: 'coupon_code', coupon_code: v }] } : { type: 'button', sub_type: 'url', index: i, parameters: [{ type: 'text', text: v }] }) }
    for (const [i, b] of btn.entries()) if (String(b.type).toUpperCase() === 'FLOW') c.push({ type: 'button', sub_type: 'flow', index: String(i), parameters: [{ type: 'action', action: { flow_token: String(x.token || 'form') } }] });
    return { ...base, type: 'template', template: { name: t.name, language: { code: t.lang }, components: c } };
  }
  if (x.flow) return { ...base, type: 'interactive', interactive: { type: 'flow', ...more, body, action: { name: 'flow', parameters: { flow_message_version: '3', flow_id: x.flow.id, flow_cta: cut(x.flow.button, 30), flow_token: x.flow.token } } } };
  if (x.ask) return { ...base, type: 'interactive', interactive: x.ask === 'call' ? { type: 'call_permission_request', action: { name: 'call_permission_request' }, body } : x.ask === 'place' ? { type: 'location_request_message', body, action: { name: 'send_location' } } : { type: 'request_contact_info', body, action: { name: 'request_contact_info' } } };
  if (x.link) return { ...base, type: 'interactive', interactive: { type: 'cta_url', ...more, body, action: { name: 'cta_url', parameters: { display_text: cut(x.link.title, 20), url: x.link.url } } } };
  if (x.list) return { ...base, type: 'interactive', interactive: { type: 'list', ...more, body, action: { button: cut(x.list.button, 20), sections: [{ title: cut(x.list.button, 24), rows: x.list.rows.slice(0, 10).map(r => ({ id: r.id.slice(0, 200), title: cut(r.title, 24), ...(r.about ? { description: cut(r.about, 72) } : {}) })) }] } } };
  if (x.buttons?.length) return { ...base, type: 'interactive', interactive: { type: 'button', ...more, body, action: { buttons: x.buttons.slice(0, 3).map(b => ({ type: 'reply', reply: { id: b.id.slice(0, 256), title: cut(b.title, 20) } })) } } };
  return { ...base, type: 'text', text: { body: m.body, preview_url: /https?:\/\//.test(m.body) } };
}
export function dmBody(net: Net, m: { body: string; extra: Extra | null; user_id: string | null }, free: boolean, file?: { as: string; url: string }): any {
  const x = m.extra || {}, b = x.buttons || x.list?.rows;
  return { ...(free || x.comment ? { messaging_type: 'RESPONSE' } : { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' }), message: file ? { attachment: { type: file.as, payload: { url: file.url } } } : x.link ? { attachment: { type: 'template', payload: { template_type: 'button', text: m.body.slice(0, 640), buttons: [{ type: 'web_url', url: x.link.url, title: cut(x.link.title, 20) }] } } } : { text: m.body, ...(x.ask === 'phone' && net === 'Facebook' ? { quick_replies: [{ content_type: 'user_phone_number' }] } : b?.length ? { quick_replies: b.slice(0, 13).map(r => ({ content_type: 'text', title: cut(r.title, 20), payload: r.id.slice(0, 1000) })) } : {}) } };
}
/** What has to be read from the database before sending: with the tokens. Runs in the scope of the account. */
export async function readyNet(q: Q, at: At, m: any): Promise<{ way: any; token: string; via: string; parts: any[]; asset: File | null }> {
  const net = m.channel as Net, x = (m.extra || {}) as Extra, way = await q.one('select * from net_people where contact_id = $1 and channel = $2 and ours = $3 order by theirs = $4 desc limit 1', [m.contact_id, net, m.ours, m.theirs]);
  if (net === 'TikTok') return { way, token: '', via: m.ours, parts: [], asset: null };
  if (net !== 'WhatsApp') { const p = await pageToken(q, net, m.ours); return { way, token: p.token, via: p.page.id, parts: [], asset: null } }
  const { token } = await waToken(q); if (!await q.one('select 1 from wa_numbers where ext_id = $1', [m.ours])) throw new MetaError('This WhatsApp number is not connected any more');
  return { way, token, via: m.ours, parts: x.template ? (await q.one('select parts from wa_templates where id = $1', [x.template.id]))?.parts || [] : [], asset: x.template?.asset ? await q.one<any>('select id, name, type, data from assets where id = $1', [x.template.asset]) : null };
}
/** Sends one message and returns the ID that Meta gave it. */
export async function sendNet(at: At, m: any, r: Awaited<ReturnType<typeof readyNet>>, files: File[]): Promise<{ provider: string }> {
  const net = m.channel as Net, x = (m.extra || {}) as Extra, free = !!r.way && freeNow(r.way);
  if (!x.template && !x.comment && !free && !(m.user_id && r.way && humanNow(net, r.way))) throw new MetaError(CLOSED[net]);
  if (net === 'TikTok') { if (x.react) throw new MetaError('TikTok does not offer this'); return await sendTik(at, m, r.way?.talk || null, files) }
  if (net !== 'WhatsApp') {
    if (x.react) return { provider: `react:${m.id}:${(await graph(r.token, `${r.via}/messages`, { json: { recipient: { id: m.theirs }, sender_action: x.react.emoji ? 'react' : 'unreact', payload: { message_id: x.react.to, ...(x.react.emoji ? { reaction: 'love' } : {}) } } }))?.recipient_id || ''}` };
    const f = files[0], a = await graph(r.token, `${r.via}/messages`, { json: { recipient: x.comment ? { comment_id: x.comment } : { id: m.theirs }, ...dmBody(net, m, free, f ? { as: fileAs(net, f.type, 0).as, url: fileLink(at, f.id) } : undefined) }, ms: 60_000 });
    // After an answer to a comment Meta tells under which ID this person will write in the inbox.
    if (x.comment && a.recipient_id && String(a.recipient_id) !== m.theirs) await tx({ scope: 'account', ...at }, async q => { await q.all(`insert into net_people (agency_id, account_id, contact_id, channel, ours, theirs) values ($1, $2, $3, $4, $5, $6) on conflict (account_id, channel, ours, theirs) do nothing`, [at.agency, at.account, m.contact_id, net, m.ours, String(a.recipient_id)]); await q.all('update messages set theirs = $2 where id = $1', [m.id, String(a.recipient_id)]) }).catch(() => {});
    return { provider: String(a.message_id) };
  }
  const b = waBody({ ...m, phone: r.way?.phone || null }, r.parts), f = files[0];
  if (f && !m.extra) { const as = fileAs(net, f.type, 0).as, id = await upload(r.token, r.via, f); delete b.text; Object.assign(b, { type: as, [as]: { id, ...(m.body && as !== 'audio' ? { caption: m.body } : {}), ...(as === 'document' ? { filename: f.name } : {}) } }) }
  if (x.template?.media && r.asset) { const id = await upload(r.token, r.via, r.asset); b.template.components.unshift({ type: 'header', parameters: [{ type: x.template.media, [x.template.media]: { id, ...(x.template.media === 'document' ? { filename: r.asset.name } : {}) } }] }) }
  // Meta sends this back with every news about the message, so it is found even before its ID is stored here.
  b.biz_opaque_callback_data = m.id; const a = await graph(r.token, `${r.via}/messages`, { json: b, ms: 60_000 }); return { provider: String(a.messages?.[0]?.id || '') };
}
/** Meta said no. What this means for the next messages is remembered. */
export async function refused(q: Q, m: any, code: number, error: string | null) {
  if (m.channel === 'TikTok') { if ([40102, 40104, 40105].includes(code)) await q.all(`update channels set error = $1 where kind = 'tiktok'`, [error]); return }
  if (code === 131050) await q.all('update net_people set no_ads = true where contact_id = $1 and channel = $2', [m.contact_id, m.channel]);
  if (code === 131047 || (code === 10 && m.channel !== 'WhatsApp')) await q.all('update net_people set until = least(until, now()) where contact_id = $1 and channel = $2 and ours = $3', [m.contact_id, m.channel, m.ours]);
  if (code === 132015 || code === 132016) await q.all('update wa_templates set status = $2 where id = $1', [m.extra?.template?.id || null, code === 132015 ? 'PAUSED' : 'DISABLED']);
  if (code === 190 || [131042, 131031, 368].includes(code)) await q.all('update channels set error = $2 where kind = $1', [m.channel === 'WhatsApp' ? 'whatsapp' : 'meta', error]);
}
/** A heart on a message of somebody. An empty text takes it back. */
export async function react(at: At, message: string, emoji: string) {
  const scope = { scope: 'account', ...at } as const, x = await tx(scope, async q => { const m = await q.one('select * from messages where id = $1 and not is_out and provider_id is not null', [message]); return m && isNet(m.channel) ? { m, r: await readyNet(q, at, m) } : null }); if (!x) throw new MetaError('This message cannot be marked');
  if (!x.r.way || !freeNow(x.r.way)) throw new MetaError(CLOSED[x.m.channel as Net]); const extra = { react: { emoji, to: x.m.provider_id } };
  if (x.m.channel === 'WhatsApp') await graph(x.r.token, `${x.r.via}/messages`, { json: waBody({ body: '', extra, theirs: x.m.theirs, phone: x.r.way.phone }) }); else await sendNet(at, { ...x.m, extra, user_id: null }, x.r, []);
  await tx(scope, q => q.all(`update messages set extra = case when $2 = '' then coalesce(extra, '{}') - 'mine' else coalesce(extra, '{}') || jsonb_build_object('mine', $2::text) end where id = $1`, [message, emoji]));
}
/** What the composer has to know about one person: which of these channels work, until when, and the approved templates. */
export async function netsOf(q: Q, contact: string) {
  const on = await q.all('select kind, config from channels where kind in (\'whatsapp\', \'meta\', \'tiktok\')'), have = NETS.filter(n => n === 'WhatsApp' ? on.some(c => c.kind === 'whatsapp') : n === 'TikTok' ? on.some(c => c.kind === 'tiktok') : on.some(c => c.kind === 'meta' && c.config.pages?.some((p: any) => p.on && (n === 'Facebook' || p.ig)))), l = [];
  for (const n of have) { const w = await wayTo(q, contact, n), ok = !('why' in w); l.push({ ch: n, why: ok ? null : w.why, free: ok && freeNow(w), human: ok && humanNow(n, w), until: ok ? w.until : null, ours: ok ? w.ours : null, phone: ok ? w.phone : null, no_ads: ok && w.no_ads, max: MAXLEN[n] }) }
  const t = have.includes('WhatsApp') ? (await q.all(`select id, name, lang, kind, parts, fills, asset_id from wa_templates where status = 'APPROVED' order by name, lang`)).map(x => ({ id: x.id, name: x.name, lang: x.lang, kind: x.kind, text: wordsOf(x.parts, {}), vars: varsOf(x.parts), fills: x.fills })) : [];
  return { list: l, templates: t, numbers: have.includes('WhatsApp') ? await q.all('select ext_id as id, phone, name, is_main from wa_numbers order by is_main desc, created_at') : [] };
}
