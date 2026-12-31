// What Meta tells us: messages, deliveries, reactions, opt-outs. Comments and leads are in social.ts, numbers and templates in whatsapp.ts, calls in calls.ts.
// Everything is stored first and worked off a moment later, so Meta gets its answer at once and nothing is lost when the server stops.
import { agentOn, heard } from '../ai/chat.ts';
import { tx, type Q } from '../db.ts';
import { fetchFrom } from '../campaigns.ts';
import { answerWord } from '../rules.ts';
import { ownStop, receive, stepBack, touch, type At, type Channel, type NewFile } from '../talk.ts';
import { e164, spellings } from '../twilio.ts';
import { NAMES, offOf, pageToken, waToken, whoWrote, wroteNow, type Net } from './base.ts';
import { callNews } from './calls.ts';
import { graph, metaError } from './graph.ts';
import { queueNet, refused } from './out.ts';
import { commented, leadCame } from './social.ts';
import { hello } from '../meta-wa/hello.ts';
import { accountNews } from './whatsapp.ts';
import { book, oldFile, oldNews, oldPieces } from '../bits/history.ts';

export type News = { id: string; agency_id: string; account_id: string; channel_id: string; what: string; ours: string; body: any; tries: number; at: Date };
/** Thrown when something has to be looked at again a little later. */
export class Later extends Error {}
/** WhatsApp only tells the second. What has just come keeps the order in which it came. */
const came = (v: unknown) => { const d = sec(v); return Date.now() - +d < 60_000 ? new Date() : d };
const MOST = 30 * 1048576, sec = (v: unknown) => { const n = Number(v); return n > 0 ? new Date(Math.min(n * (n > 1e11 ? 1 : 1000), Date.now())) : new Date() };
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'video/mp4': 'mp4', 'application/pdf': 'pdf' };
const plus = (s: unknown) => s ? e164('+' + String(s).replace(/\D/g, '')) : null;

/* ---- Sorting what came ---- */
/** Cuts one delivery of Meta into pieces that can each be worked off alone. to: the business account, page or Instagram account it is for. */
export function pieces(b: any): { to: string; what: string; ours: string; body: any }[] {
  const l: { to: string; what: string; ours: string; body: any }[] = [], net: Net = b?.object === 'instagram' ? 'Instagram' : 'Facebook';
  for (const e of b?.entry || []) { const to = String(e.id || '');
    if (b.object === 'whatsapp_business_account') for (const c of e.changes || []) {
      const v = c.value || {}, ours = String(v.metadata?.phone_number_id || ''), who = (m: any, k = 'from') => (v.contacts || []).find((x: any) => (m[k + '_user_id'] && x.user_id === m[k + '_user_id']) || (m[k] && x.wa_id === m[k])) || (v.contacts?.length === 1 ? v.contacts[0] : null);
      if (c.field === 'messages') { for (const m of v.messages || []) l.push({ to, what: 'wa', ours, body: { m, who: who(m) } }); if (v.statuses?.length) l.push({ to, what: 'wa_status', ours, body: { list: v.statuses } }); for (const x of v.errors || []) l.push({ to, what: 'wa_error', ours, body: x }) }
      else if (c.field === 'smb_message_echoes') for (const m of v.message_echoes || []) l.push({ to, what: 'wa_echo', ours, body: { m, who: who(m, 'to') } });
      else if (c.field === 'user_preferences') for (const x of v.user_preferences || []) l.push({ to, what: 'wa_wish', ours, body: x });
      else if (c.field === 'user_id_update') for (const x of v.user_id_update || []) l.push({ to, what: 'wa_id', ours, body: x });
      else if (c.field === 'history' || c.field === 'smb_app_state_sync') l.push(...oldPieces(c.field, v, to));
      else if (c.field === 'calls') l.push({ to, what: 'wa_call', ours, body: v });
      else l.push({ to: String(v.waba_info?.waba_id || to), what: 'wa_account', ours: ours || to, body: { field: c.field, value: v } });
    } else {
      for (const m of e.messaging || []) l.push({ to, what: 'dm', ours: to, body: { net, ...m } });
      for (const c of e.changes || []) if (c.field === 'leadgen') l.push({ to, what: 'lead', ours: to, body: c.value || {} }); else if (c.field === 'feed' ? c.value?.item === 'comment' : ['comments', 'live_comments'].includes(c.field)) l.push({ to, what: 'comment', ours: to, body: { net, ...c.value } }); else if (c.value?.sender && c.value?.recipient) l.push({ to, what: 'dm', ours: to, body: { net, ...c.value } });
    }
  }
  return l;
}
/** Stores the pieces for one connection and returns their numbers. */
export const keepNews = async (q: Q, c: Pick<Channel, 'id' | 'agency_id' | 'account_id'>, l: { what: string; ours: string; body: any }[]) => (await q.all(`insert into meta_news (agency_id, account_id, channel_id, what, ours, body, next_at) select $1, $2, $3, x->>'what', x->>'ours', x->'body', now() + interval '30 seconds' from jsonb_array_elements($4::jsonb) with ordinality t (x, n) order by n returning id`, [c.agency_id, c.account_id, c.id, JSON.stringify(l).replace(/\\u0000/g, '')])).map(x => String(x.id));

/* ---- Working it off ---- */
const lines = new Map<string, Promise<unknown>>();
/** One after the other for each connection, in the order in which it came. */
export function soonNews(channel: string, at: At, ids: string[]) { const p = (lines.get(channel) || Promise.resolve()).then(async () => { for (const id of ids) await workNews(at, id).catch(e => console.error('meta:', e.message)) }); lines.set(channel, p); p.finally(() => { if (lines.get(channel) === p) lines.delete(channel) }); return p }
/** The background program does what was left behind. */
export async function newsRound() { const l = await tx({ scope: 'system' }, q => q.all('select id, agency_id, account_id from meta_news where next_at <= now() order by id limit 300')); for (const x of l) await workNews({ agency: x.agency_id, account: x.account_id }, x.id).catch(e => console.error('meta:', e.message)) }
const AGAIN = [20, 60, 300, 1800, 7200, 21600];
export async function workNews(at: At, id: string): Promise<void> {
  const scope = { scope: 'account', ...at } as const, n = await tx(scope, q => q.one<News>(`update meta_news set tries = tries + 1, next_at = now() + interval '3 minutes' where id = $1 and next_at < now() + interval '31 seconds' returning *`, [id])); if (!n) return;
  try { const f = await before(scope, n); await tx(scope, async q => { if (!await q.one('select 1 from meta_news where id = $1 for update', [id])) return; await DO[n.what]?.(q, at, n, f); await q.all('delete from meta_news where id = $1', [id]) }) }
  catch (e: any) { const wait = AGAIN[n.tries - 1]; if (!(e instanceof Later) && !e.known) console.error('meta:', n.what, e.message); await tx(scope, q => wait ? q.all(`update meta_news set next_at = now() + $2 * interval '1 second', error = $3 where id = $1`, [id, wait, String(e.message).slice(0, 300)]) : q.all('delete from meta_news where id = $1', [id])) }
}
export type Got = { files: NewFile[]; lost: string[]; name?: string | null; username?: string | null; more?: any };
/** The same for news that other files bring. */
export const ASK: Record<string, (scope: any, n: News) => Promise<Got>> = {};
/** Fetches files and names before the database is touched. */
async function before(scope: any, n: News): Promise<Got> {
  if (ASK[n.what]) return ASK[n.what]!(scope, n); const g: Got = { files: [], lost: [] };
  if (n.what === 'wa' || n.what === 'wa_echo' || n.what === 'wa_oldfile') {
    const m = n.body.m, k = ['image', 'video', 'audio', 'document', 'sticker'].find(t => m[t]?.id), x = k && m[k]; if (!x) return g; const { token } = await tx(scope, q => waToken(q)), a = await graph(token, String(x.id)).catch(e => { if (e.again) throw e; return null });
    if (!a?.url || Number(a.file_size) > MOST) { g.lost.push(a ? 'too big' : k!); return g } const r = await fetchFrom(a.url, { headers: { authorization: 'Bearer ' + token }, ms: 90_000, max: MOST }).catch(e => { if (/too large/.test(e.message)) return null; throw metaError({ message: 'The file could not be fetched', is_transient: true }, 0) }); if (!r) { g.lost.push('too big'); return g } if (!r.ok) throw metaError({ message: 'The file could not be fetched', is_transient: true }, r.status);
    const type = String(x.mime_type || a.mime_type || 'application/octet-stream').split(';')[0]!; g.files.push({ name: x.filename || `${k}.${EXT[type] || type.split('/')[1] || 'bin'}`, type, data: r.data });
  }
  if (n.what === 'dm') {
    const { net, sender, message: m } = n.body as { net: Net; sender: any; message: any }, echo = m?.is_echo, theirs = String((echo ? n.body.recipient : sender)?.id || ''); let i = 0;
    for (const a of m?.attachments || []) { const u = a.payload?.url, kind = String(a.type); if (!u || !/^https:/.test(u) || !['image', 'video', 'audio', 'file', 'sticker', 'story_mention', 'ig_reel', 'reel'].includes(kind) || g.files.length >= 10) continue; const r = await fetchFrom(u, { ms: 60_000, max: MOST }).catch(() => null), type = r?.type || 'application/octet-stream'; if (!r?.ok || type === 'text/html') { g.lost.push(kind); continue } g.files.push({ name: `${kind === 'file' ? decodeURIComponent(new URL(u).pathname.split('/').pop() || 'file').slice(-80) : `${kind}-${++i}.${EXT[type] || type.split('/')[1] || 'bin'}`}`, type, data: r.data }) }
    if (theirs && !await tx(scope, q => q.one('select 1 from net_people where channel = $1 and theirs = $2 and name is not null', [net, theirs]))) { const p = await tx(scope, q => pageToken(q, net, n.ours)).catch(() => null), a = p && await graph(p.token, `${theirs}?fields=${net === 'Facebook' ? 'first_name,last_name' : 'name,username'}`).catch(() => null); if (a) { g.name = a.name || [a.first_name, a.last_name].filter(Boolean).join(' ') || null; g.username = a.username || null } }
  }
  if (n.what === 'lead' || n.what === 'comment') g.more = await (n.what === 'lead' ? leadCame : commented).ask?.(scope, n); return g;
}

/** What somebody wrote or tapped, in words. */
export function wordsIn(m: any): { text: string; extra: any } {
  const t = String(m.type || 'text'), x = m[t] || {}, extra: any = {}; let text = '';
  if (t === 'text') text = x.body || ''; else if (t === 'button') { text = x.text || ''; extra.tap = { id: x.payload || '', title: x.text || '' } }
  else if (t === 'interactive') { const r = x.button_reply || x.list_reply; if (r) { text = r.title; extra.tap = { id: String(r.id || ''), title: r.title } } else if (x.nfm_reply) { let d: any = {}; try { d = JSON.parse(x.nfm_reply.response_json || '{}') } catch {} extra.flow = d; text = 'Filled in a form' } else if (x.call_permission_reply) { const c = x.call_permission_reply; extra.call = { yes: c.response === 'accept', until: c.expiration_timestamp || null, always: !!c.is_permanent }; text = c.response === 'accept' ? 'Allowed calls' : 'Did not allow calls' } }
  else if (t === 'location') { extra.place = { lat: x.latitude, lng: x.longitude, name: x.name || '', address: x.address || '' }; text = [x.name, x.address].filter(Boolean).join(', ') || `${x.latitude}, ${x.longitude}` }
  else if (t === 'contacts') { extra.cards = (Array.isArray(x) ? x : []).slice(0, 10).map((c: any) => ({ name: c.name?.formatted_name || '', phones: (c.phones || []).map((p: any) => p.phone || p.wa_id).filter(Boolean), emails: (c.emails || []).map((p: any) => p.email).filter(Boolean) })); text = extra.cards.map((c: any) => [c.name, ...c.phones, ...c.emails].filter(Boolean).join(', ')).join('\n') }
  else if (t === 'order') { extra.order = x; text = [x.text, ...(x.product_items || []).map((p: any) => `${p.quantity} × ${p.product_retailer_id} (${p.item_price} ${p.currency})`)].filter(Boolean).join('\n') }
  else if (['image', 'video', 'document', 'audio', 'sticker'].includes(t)) text = x.caption || '';
  else if (t === 'request_welcome') text = 'Opened the chat'; else { text = 'A message of a kind that cannot be shown here'; extra.odd = true }
  const r = m.referral; if (r) extra.ad = { id: r.source_id || r.ad_id || null, title: r.headline || r.ads_context_data?.ad_title || '', text: r.body || '', url: r.source_url || '', ref: r.ref || '', click: r.ctwa_clid || null, post: r.source_type === 'post' };
  if (m.context?.id) extra.to = m.context.id; if (m.context?.forwarded || m.context?.frequently_forwarded) extra.passed = true; return { text, extra };
}
/** The same steps for every channel, after a message was stored: opt-outs, words with an answer, agents. */
export async function afterMessage(q: Q, at: At, o: { contact: string; net: Net; ours: string; theirs: string; text: string; tap?: boolean }) {
  const w = o.text ? await ownStop(q, o.text) : null; if (w) { await q.all(`select set_config('app.how', $1, true)`, [`${NAMES[o.net]} message: ${o.text.slice(0, 40)}`]); await q.all(`update contacts set ${offOf(o.net)} = $2 where id = $1`, [o.contact, w === 'stop']); return }
  if (o.text && await answerWord(q, at, { contact: o.contact, text: o.text, ours: o.ours, theirs: o.theirs, channel: o.net })) return; if (await agentOn(q, o.net)) { await heard(q, at, { contact: o.contact, channel: o.net, ours: o.ours, theirs: o.theirs }); return }
  if (o.net !== 'WhatsApp') return; if (await hello(q, at, o)) return; const n = await q.one(`select n.away, pf_until(a.id, now(), 0, n.hours, a.timezone) > now() as closed from wa_numbers n join accounts a on a.id = n.account_id where n.ext_id = $1 and n.hours is not null and n.away is not null`, [o.ours]);
  if (n?.closed && !await q.one(`select 1 from messages where contact_id = $1 and auto = 'Away message' and at > now() - interval '12 hours'`, [o.contact])) await queueNet(q, at, { contact: o.contact, net: o.net, ours: o.ours, body: n.away, auto: 'Away message' });
}
const tell = (q: Q, at: At, kind: string, contact: string, data: object) => q.all('select emit($1, $2, $3, $4, $5)', [at.agency, at.account, kind, contact, JSON.stringify(data)]);
export const mine = (q: Q, ext: string) => q.one('select id, contact_id, at, is_out, status, channel from messages where provider_id = $1', [ext]);
/** A heart on a message stands with that message; it is not a message of its own. */
async function reacted(q: Q, ext: string, emoji: string | null) { const m = await mine(q, ext); if (m) await q.all(`update messages set extra = case when $2::text is null then coalesce(extra, '{}') - 'heart' else coalesce(extra, '{}') || jsonb_build_object('heart', $2::text) end where id = $1`, [m.id, emoji || null]) }
export const readTo = (q: Q, net: Net, ours: string, theirs: string, t: Date) => q.all(`update messages set opened_at = $4, status = 'Delivered' where channel = $1 and ours = $2 and theirs = $3 and is_out and at <= $4 and opened_at is null and status in ('Sent', 'Delivered')`, [net, ours, theirs, t]);

export const DO: Record<string, (q: Q, at: At, n: News, g: Got) => Promise<unknown>> = {
  async wa(q, at, n, g) {
    const { m, who } = n.body, phone = plus(m.from || who?.wa_id), user = m.from_user_id || who?.user_id || null, theirs = user || phone; if (!theirs || !m.id) return; const net = 'WhatsApp' as const, t = String(m.type);
    if (t === 'system') { const s = m.system || {}; if (s.user_id || s.wa_id) await moved(q, n.ours, s.previous_user_id || user, phone, s.user_id || null, plus(s.wa_id)); return }
    if (t === 'reaction') return reacted(q, String(m.reaction?.message_id || ''), m.reaction?.emoji || null);
    if (t === 'edit' || t === 'revoke') { const o = await mine(q, String(m[t]?.original_message_id || '')); if (!o) { if (n.tries < 3) throw new Later('The message is not here yet'); return } if (o.is_out) return; await q.all(t === 'edit' ? `update messages set body = $2, extra = coalesce(extra, '{}') || '{"edited": true}' where id = $1` : `update messages set body = '', extra = coalesce(extra, '{}') || '{"gone": true}' where id = $1 and $2::text is not null`, [o.id, t === 'edit' ? wordsIn(m.edit.message || {}).text : '']); if (t === 'revoke') await q.all('delete from files where message_id = $1', [o.id]); return }
    const { text, extra } = wordsIn(m), p = await whoWrote(q, at, net, { ours: n.ours, theirs, phone, username: who?.profile?.username, name: who?.profile?.name, source: extra.ad ? 'WhatsApp ad' : 'WhatsApp' });
    // Somebody who shares their own card gives us their number.
    if (!phone && extra.cards?.length === 1 && extra.cards[0].phones[0] && m.contacts?.[0]?.phones?.[0]?.wa_id) { const own = plus(m.contacts[0].phones[0].wa_id); if (own && (!who?.profile?.name || extra.cards[0].name === who.profile.name)) { await q.all('update net_people set phone = $2 where id = $1', [p.id, own]); await q.all('update contacts set phone = $2, updated_at = now() where id = $1 and phone is null', [p.contact, own]) } }
    const id = await receive(q, at, { contact: p.contact, channel: net, body: text + (g.lost.length ? `${text ? '\n' : ''}[1 files could not be fetched]` : ''), ours: n.ours, theirs, provider: m.id, files: g.files, extra, at: came(m.timestamp) }); if (!id) return; await wroteNow(q, p.id, sec(m.timestamp));
    if (extra.call) await q.all(`update net_people set call_until = case when $2 then coalesce($3, now() + interval '7 days') end, call_no = not $2 where id = $1`, [p.id, extra.call.yes, extra.call.always ? new Date('2100-01-01') : extra.call.until ? sec0(extra.call.until) : null]);
    if (extra.ad) await tell(q, at, 'meta_ad', p.contact, { message: id, channel: net, ad: extra.ad.id, title: extra.ad.title, text }); if (extra.tap) await tell(q, at, 'meta_tap', p.contact, { message: id, channel: net, tap: extra.tap.id, title: extra.tap.title, text }); if (extra.flow) await accountNews.filled(q, at, { contact: p.contact, message: id, answers: extra.flow });
    if (t === 'request_welcome') await hello(q, at, { contact: p.contact, ours: n.ours });
    else if (!extra.call && !extra.flow && t !== 'request_welcome') await afterMessage(q, at, { contact: p.contact, net, ours: n.ours, theirs, text });
  },
  /** The business answered in the WhatsApp app on its own phone. */
  async wa_echo(q, at, n, g) {
    const { m, who } = n.body, phone = plus(m.to || who?.wa_id), theirs = m.to_user_id || who?.user_id || phone; if (!theirs || !m.id || await mine(q, m.id)) return; const { text, extra } = wordsIn(m), p = await whoWrote(q, at, 'WhatsApp', { ours: n.ours, theirs, phone, username: who?.profile?.username, name: who?.profile?.name });
    await byUs(q, at, { contact: p.contact, net: 'WhatsApp', ours: n.ours, theirs, body: text, extra, provider: m.id, files: g.files, at: came(m.timestamp), auto: 'WhatsApp Business app' });
  },
  async wa_status(q, _at, n) {
    for (const s of n.body.list) {
      const to = ({ sent: 'Sent', delivered: 'Delivered', read: 'Delivered', played: 'Delivered', failed: 'Failed' } as any)[s.status]; if (!to) continue; const e = s.errors?.[0], bad = to === 'Failed', x = e ? metaError(e) : null, ours = /^[0-9a-f-]{36}$/.test(s.biz_opaque_callback_data || '') ? s.biz_opaque_callback_data : null;
      const m = await q.one(`update messages set status = case when $3 = 'Sent' and status = 'Delivered' then status else $3 end, provider_id = coalesce(provider_id, $2), error = $4, error_code = $5, opened_at = case when $6 then coalesce(opened_at, $7) else opened_at end, extra = case when $8::jsonb is null then extra else coalesce(extra, '{}') || jsonb_build_object('price', $8::jsonb) end where (id = $1 or ($1::uuid is null and provider_id = $2)) and channel in ('WhatsApp') and is_out and status in ('Waiting', 'Sending', 'Sent', 'Delivered', 'Failed') and not ($3 = 'Failed' and status = 'Delivered') returning *`, [ours, String(s.id || ''), to, bad ? x?.message || 'WhatsApp did not deliver this message' : null, bad && x?.code ? String(x.code) : null, s.status === 'read' || s.status === 'played', sec(s.timestamp), s.pricing ? JSON.stringify({ kind: s.pricing.category || null, pay: s.pricing.billable !== false, type: s.pricing.type || null }) : null]);
      if (!m) continue; if (bad && x) await refused(q, m, x.code, x.message); if (s.recipient_user_id && m.theirs !== s.recipient_user_id) await moved(q, n.ours, null, plus(s.recipient_id) || m.theirs, s.recipient_user_id, null);
      if (s.status === 'delivered' && s.pricing) await accountNews.priced(q, _at, m, s.pricing);
    }
  },
  async wa_wish(q, _at, n) { const x = n.body; if (x.category === 'marketing_messages') await q.all(`update net_people set no_ads = $3 where channel = 'WhatsApp' and ((theirs = $1 and $1 is not null) or (phone = $2 and $2 is not null))`, [x.user_id || null, plus(x.wa_id), x.value === 'stop']) },
  async wa_id(q, _at, n) { const x = n.body, id = x.user_id || {}; await moved(q, n.ours, id.previous || x.previous_user_id || null, plus(x.wa_id), id.current || (typeof id === 'string' ? id : null), null) },
  async wa_error(q, _at, n) { const e = metaError(n.body); await q.all('update channels set error = $2 where id = $1', [n.channel_id, e.message]) },
  wa_old: (q, at, n) => oldNews(q, at, n, wordsIn), wa_oldfile: (q, at, n, g) => oldFile(q, at, n, g, wordsIn), wa_book: (q, at, n) => book(q, at, n),
  wa_call: (q, at, n) => callNews(q, at, n), wa_account: (q, at, n) => accountNews(q, at, n), comment: (q, at, n, g) => commented(q, at, n, g.more), lead: (q, at, n, g) => leadCame(q, at, n, g.more),
  async dm(q, at, n, g) {
    const b = n.body, net = b.net as Net, m = b.message, echo = !!m?.is_echo, theirs = String((echo ? b.recipient : b.sender)?.id || ''), when = sec(b.timestamp); if (!theirs || theirs === n.ours) return; if ((await q.one(`select 1 from channels c, jsonb_array_elements(c.config->'pages') p where c.id = $1 and $2 in (p->>'id', p->>'ig') and p->>'messages' = 'false'`, [n.channel_id, n.ours]))) return; // messages are turned off for this page
    if (b.read) { const last = b.read.mid ? await mine(q, b.read.mid) : null, t = last ? last.at : b.read.watermark ? sec(b.read.watermark) : null; if (t) await readTo(q, net, n.ours, theirs, t); return }
    if (b.delivery) return q.all(`update messages set status = 'Delivered' where channel = $1 and ours = $2 and theirs = $3 and is_out and status = 'Sent' and (provider_id = any($4) or at <= $5)`, [net, n.ours, theirs, b.delivery.mids || [], b.delivery.watermark ? sec(b.delivery.watermark) : new Date(0)]);
    if (b.reaction) return reacted(q, String(b.reaction.mid || ''), b.reaction.action === 'unreact' ? null : b.reaction.emoji || '❤️');
    if (b.message_edit) return q.all(`update messages set body = $2, extra = coalesce(extra, '{}') || '{"edited": true}' where provider_id = $1 and not is_out`, [b.message_edit.mid, String(b.message_edit.text || '')]);
    if (m?.is_deleted) return q.all(`update messages set body = '', extra = coalesce(extra, '{}') || '{"gone": true}' where provider_id = $1`, [m.mid]);
    if (echo) {
      if (!m.mid || await mine(q, m.mid)) return; const c = await q.one('select config from channels where id = $1', [n.channel_id]); if (m.app_id && String(m.app_id) === String(c?.config.app_id || '')) return; if (n.tries < 2) throw new Later('This may be a message of ours that is being stored');
      const p = await whoWrote(q, at, net, { ours: n.ours, theirs, name: g.name, username: g.username }); return byUs(q, at, { contact: p.contact, net, ours: n.ours, theirs, body: m.text || '', extra: null, provider: m.mid, files: g.files, at: came(b.timestamp), auto: net === 'Facebook' ? 'Facebook page inbox' : 'Instagram app' });
    }
    const post = b.postback, ref = m?.referral || post?.referral || b.referral, tap = post ? { id: String(post.payload || ''), title: post.title || '' } : m?.quick_reply ? { id: String(m.quick_reply.payload || ''), title: m.text || '' } : null, ad = ref && (ref.ad_id || ref.ref) ? { id: ref.ad_id || null, title: ref.ads_context_data?.ad_title || '', text: '', url: '', ref: ref.ref || '', click: null } : null;
    if (!m?.mid && !post) { if (!ref) return; const p = await q.one('select contact_id from net_people where channel = $1 and ours = $2 and theirs = $3', [net, n.ours, theirs]); if (p && ad) await tell(q, at, 'meta_ad', p.contact_id, { channel: net, ad: ad.id, title: ad.title, ref: ad.ref, text: '' }); return }
    const shares = (m?.attachments || []).filter((a: any) => ['share', 'post', 'ig_post', 'fallback', 'template'].includes(a.type)).map((a: any) => a.payload?.title || a.title || a.payload?.url || a.url).filter(Boolean), text = [post ? post.title : m.text, ...shares].filter(Boolean).join('\n'), extra: any = {}; if (tap) extra.tap = tap; if (ad) extra.ad = ad; if (m?.reply_to?.mid) extra.to = m.reply_to.mid; if (m?.reply_to?.story) extra.story = m.reply_to.story.url || true; if ((m?.attachments || []).some((a: any) => a.type === 'story_mention')) extra.mention = true; if (m?.is_unsupported) extra.odd = true;
    const lost = g.lost.length ? `[${g.lost.length} files could not be fetched]` : '', p = await whoWrote(q, at, net, { ours: n.ours, theirs, name: g.name, username: g.username, source: ad?.id ? `${NAMES[net]} ad` : NAMES[net] });
    const id = await receive(q, at, { contact: p.contact, channel: net, body: [text || (extra.odd ? 'A message of a kind that cannot be shown here' : ''), lost].filter(Boolean).join('\n'), ours: n.ours, theirs, provider: String(m?.mid || post?.mid || `post:${theirs}:${b.timestamp}`), files: g.files, extra, at: came(b.timestamp) }); if (!id) return; await wroteNow(q, p.id, when);
    if (ad) await tell(q, at, 'meta_ad', p.contact, { message: id, channel: net, ad: ad.id, title: ad.title, ref: ad.ref, text }); if (tap) await tell(q, at, 'meta_tap', p.contact, { message: id, channel: net, tap: tap.id, title: tap.title, text }); if (net === 'Facebook' && /^\+?\d{7,15}$/.test(tap?.id || '')) { const own = plus(tap!.id); await q.all('update net_people set phone = coalesce(phone, $2) where id = $1', [p.id, own]); await q.all('update contacts set phone = $2, updated_at = now() where id = $1 and phone is null', [p.contact, own]) } await afterMessage(q, at, { contact: p.contact, net, ours: n.ours, theirs, text });
  },
};
const sec0 = (v: unknown) => new Date(Number(v) * 1000);
/** A person got another number or another ID. The conversation stays with the same contact. */
async function moved(q: Q, ours: string, before: string | null, phone: string | null, id: string | null, next: string | null) {
  const l = await q.all(`select * from net_people where channel = 'WhatsApp' and ours = $1 and ((theirs = $2 and $2 is not null) or ((phone = $3 or theirs = $3) and $3 is not null)) limit 1`, [ours, before, phone]), o = l[0]; if (!o) return;
  if (id && id !== o.theirs && !await q.one(`select 1 from net_people where channel = 'WhatsApp' and ours = $1 and theirs = $2`, [ours, id])) await q.all('update net_people set theirs = $2, phone = coalesce($3, phone, case when theirs like $4 then theirs end) where id = $1', [o.id, id, next || phone, '+%']); else if (next || phone) await q.all('update net_people set phone = $2 where id = $1', [o.id, next || phone]);
  if (next && o.phone) await q.all(`update contacts set phone = $2, updated_at = now() where id = $1 and (phone is null or regexp_replace(phone, '\\D', '', 'g') = any($3))`, [o.contact_id, next, spellings(o.phone)]);
}
/** Something the business wrote outside of this program. Agents step back, as with any other person. */
export async function byUs(q: Q, at: At, m: { contact: string; net: Net; ours: string; theirs: string; body: string; extra: any; provider: string; files: NewFile[]; at: Date; auto: string }) {
  const id = (await q.one(`insert into messages (agency_id, account_id, contact_id, channel, is_out, status, body, ours, theirs, provider_id, auto, extra, at) values ($1, $2, $3, $4, true, 'Sent', $5, $6, $7, $8, $9, $10, $11) on conflict (account_id, provider_id) where provider_id is not null do nothing returning id`, [at.agency, at.account, m.contact, m.net, m.body, m.ours, m.theirs, m.provider, m.auto, m.extra, m.at]))?.id; if (!id) return;
  for (const f of m.files) await q.all('insert into files (agency_id, account_id, message_id, name, type, size, data) values ($1, $2, $3, $4, $5, $6, $7)', [at.agency, at.account, id, f.name.replace(/[/\\\r\n"]/g, '_').slice(0, 150) || 'file', f.type.slice(0, 100), f.data.length, f.data]); await touch(q, at, m.contact, { channel: m.net, text: m.body || m.files[0]?.name || '', out: true }); await q.all('update conversations set waiting_since = null, answer_by = null where contact_id = $1', [m.contact]); await stepBack(q, m.contact);
}
