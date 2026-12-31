// Calls over WhatsApp: what Meta tells us about them, who rings, and how a call ends. After wa__calling_user-initiated-calls and wa__calling_business-initiated-calls.
import { tx, type Q } from '../db.ts';
import { notify } from '../notify.ts';
import { touch, type At } from '../talk.ts';
import { e164 } from '../twilio.ts';
import { waToken, whoWrote, wroteNow } from './base.ts';
import { ringPhones } from '../mobile/push.ts';
import { graph } from './graph.ts';
import type { News } from './in.ts';
import { queueNet } from './out.ts';
import { carry } from '../wavoice/way.ts';

/** What the numbers of errors mean for people. After wa__calling_troubleshooting. */
export const SAYS: Record<number, string> = {
  138000: 'Calls are not turned on for this number at WhatsApp', 138001: 'This person cannot be called on WhatsApp. They may not use WhatsApp, or use it on a device that cannot take calls.', 138002: 'Too many calls are running on this number at the moment', 138003: 'A call with this person is already running', 138004: 'WhatsApp could not connect the call. Try again.', 138005: 'This number has made too many calls. Try again later.',
  138006: 'This person has not allowed calls yet', 138007: 'The call could not be connected in time', 138009: 'WhatsApp does not allow another request for a call yet', 138012: 'WhatsApp allows no more calls to this person today', 138013: 'WhatsApp does not let this number call people. People can still call you.', 138014: 'WhatsApp has paused calls for this number because of low quality', 138015: 'WhatsApp does not allow calls for this number yet. It needs a daily limit of at least 2,000 people.',
  138017: 'This person has already allowed calls for good', 138018: 'Calls cannot be turned on yet. The app at Meta has to be subscribed to the news about calls.', 138019: 'WhatsApp could not set up the call on the other phone', 138020: 'The other phone could not reach WhatsApp', 138021: 'WhatsApp ended the call because no sound arrived', 138022: 'WhatsApp ended the call because the other phone sent no sound', 138023: 'The call was answered, but no sound could be connected', 138037: 'This number has reached its limit of calls for 24 hours',
  131044: 'WhatsApp needs a payment method at Meta for this call', 131055: 'This number takes its calls through its own phone system (SIP), so they cannot be answered here', 131030: 'This test number may only call people on its list at Meta', 131009: 'WhatsApp did not accept this request',
};
export const said = (e: any): string => SAYS[Number(e?.code)] || String(e?.error_data?.details || e?.message || 'WhatsApp could not do this').slice(0, 300);
export const plus = (s: unknown) => s ? e164('+' + String(s).replace(/\D/g, '')) : null;
const SYS = { scope: 'system' } as const, sec = (v: unknown) => Number(v) > 0 ? new Date(Math.min(Number(v) * 1000, Date.now())) : new Date(), one = (q: Q, ext: string) => q.one('select * from wa_calls where ext_id = $1 for update', [ext]);
/** News and people work on the same call at the same time. */
export const alone = (q: Q, at: At, ext: string) => q.all('select pg_advisory_xact_lock(hashtext($1))', [`wa_call:${at.account}:${ext}`]);
export const RING = 10;
/** Who hears it ring: the same rule as for the phone. Who looks after the contact comes first. */
export const ringing = async (q: Q, ring: string[], contact: string) => (await q.all(`select m.user_id, (m.user_id = k.owner_id) as first, bool_or(m.account_id is not null) as here from memberships m, contacts k where k.id = $2 and (case when cardinality($1::uuid[]) > 0 then m.user_id = any($1) else (m.account_id is not null or m.role <> 'staff') and (not (m.only_assigned and m.role = 'user') or m.user_id = k.owner_id) end) and not (pf_acts(k.account_id, 'ring') and pf_gone(k.account_id, m.user_id) is not null) group by 1, 2 order by 2 desc nulls last, 3 desc limit ${RING}`, [ring, contact])).map(x => x.user_id as string);

/** Asks Meta to do something with a call. path and body: wa__calling_reference, POST /{phone}/calls. */
export async function doCall(at: At, ours: string, body: object) { const { token } = await tx({ scope: 'account', ...at }, q => waToken(q)); return await graph(token, `${ours}/calls`, { json: { messaging_product: 'whatsapp', ...body }, ms: 15_000 }) }
/** Ends it at Meta. When that is not possible the call is over there anyway. */
export const hangUp = (at: At, c: { ours: string; ext_id: string | null }, action: 'terminate' | 'reject' = 'terminate') => c.ext_id ? doCall(at, c.ours, { call_id: c.ext_id, action }).then(() => true, () => false) : Promise.resolve(false);

type End = { seconds?: number | null; why?: string | null; status?: 'No answer' | 'Busy' | 'Failed' };
/** The one place where a call ends. Doing it twice changes nothing. */
export async function endCall(q: Q, at: At, c: any, o: End = {}) {
  if (!(await q.one(`update wa_calls set state = 'ended', ended_at = now(), why = $2, offer = null, answer = null where id = $1 and state <> 'ended' returning id`, [c.id, o.why || null])) || !c.message_id) return;
  const live = c.live_at || Number(o.seconds) > 0, extra = JSON.stringify(o.why ? { why: o.why } : {});
  if (live) { await q.all(`update messages set status = 'Answered', seconds = $2, extra = coalesce(extra, '{}') || $3::jsonb where id = $1 and status in ('Ringing', 'In progress')`, [c.message_id, Math.max(1, Math.round(Number(o.seconds) || (Date.now() - +(c.live_at || new Date())) / 1000)), extra]); return }
  if (c.is_out) { await q.all(`update messages set status = $2, extra = coalesce(extra, '{}') || $3::jsonb where id = $1 and status in ('Ringing', 'In progress')`, [c.message_id, o.status || (o.why ? 'Failed' : 'No answer'), extra]); return }
  await missed(q, at, c, extra);
}
async function missed(q: Q, at: At, c: any, extra: string) {
  const m = await q.one(`update messages set status = 'Missed', extra = coalesce(extra, '{}') || $2::jsonb where id = $1 and status in ('Ringing', 'In progress') returning contact_id, (select name from contacts k where k.id = contact_id) as name, (select owner_id from contacts k where k.id = contact_id) as owner`, [c.message_id, extra]); if (!m) return;
  await touch(q, at, m.contact_id, { channel: 'Call', text: 'Missed call', out: false, unread: true });
  // Whoever looks after the contact is told, else everybody who heard it ring.
  await notify(q, at, { kind: 'wa_missed', title: 'Missed WhatsApp call', text: m.name, to: m.owner ? [m.owner] : c.ring, go: 'inbox/' + m.contact_id, contact: m.contact_id });
  // A call opens the 24 hours in which free messages are allowed (wa__calling_pricing), so an answer in words is possible.
  const n = await q.one('select missed_text from wa_numbers where ext_id = $1', [c.ours]); if (!n?.missed_text) return;
  if (await q.one(`select 1 from messages where contact_id = $1 and auto = 'Missed call' and at > now() - interval '30 minutes'`, [m.contact_id])) return; await queueNet(q, at, { contact: m.contact_id, net: 'WhatsApp', ours: c.ours, body: n.missed_text, auto: 'Missed call' });
}
/** The other side answered, or our answer was taken. */
export async function goLive(q: Q, c: any, at = new Date()) { if (await q.one(`update wa_calls set state = 'live', live_at = coalesce(live_at, $2), beat_at = now() where id = $1 and state <> 'ended' and state <> 'live' returning id`, [c.id, at])) await q.all(`update messages set status = 'In progress' where id = $1 and status = 'Ringing'`, [c.message_id]) }

export async function callNews(q: Q, at: At, n: News): Promise<void> {
  const v = n.body || {}, errors: any[] = v.errors || [];
  for (const c of v.calls || []) {
    if (!c.id) continue; const out = c.direction === 'BUSINESS_INITIATED', k = out ? 'to' : 'from', who = (v.contacts || []).find((x: any) => (c[k + '_user_id'] && x.user_id === c[k + '_user_id']) || (c[k] && x.wa_id === c[k])) || (v.contacts?.length === 1 ? v.contacts[0] : null); await alone(q, at, c.id);
    if (c.event === 'connect') await (out ? theirAnswer(q, at, n.ours, c) : comesIn(q, at, n.ours, c, who)); if (c.event === 'terminate') await over(q, at, n.ours, c, who, out, c.errors || errors);
  }
  for (const s of v.statuses || []) {
    if (!s.id || s.type && s.type !== 'call') continue; await alone(q, at, s.id); const c = await one(q, s.id) || await waiting(q, at, n.ours, s.id, s.biz_opaque_callback_data); if (!c || c.state === 'ended') continue;
    if (s.status === 'RINGING') await q.all('update wa_calls set shown = true where id = $1', [c.id]); if (s.status === 'ACCEPTED') await goLive(q, c, sec(s.timestamp)); if (s.status === 'REJECTED') await endCall(q, at, c, { status: 'Busy', why: 'The other person declined the call' });
  }
  // A problem without a call, for example no payment method. The settings show it.
  if (errors.length && !v.calls?.length) await q.all(`update wa_numbers set call_state = coalesce(call_state, '{}') || jsonb_build_object('error', $2::text) where ext_id = $1`, [n.ours, said(errors[0])]);
}
/** Meta can tell us about our own call before it has answered our request. What it says is kept under its ID until then. */
async function waiting(q: Q, at: At, ours: string, ext: string, note?: string) {
  if (/^[0-9a-f-]{36}$/.test(note || '')) { const c = await q.one('update wa_calls set ext_id = $2 where id = $1 and ext_id is null returning *', [note, ext]); if (c) return c }
  return await q.one(`insert into wa_calls (agency_id, account_id, ours, ext_id, is_out, state) values ($1, $2, $3, $4, true, 'ringing') on conflict (account_id, ext_id) do nothing returning *`, [at.agency, at.account, ours, ext]);
}
async function theirAnswer(q: Q, at: At, ours: string, c: any) { const x = await one(q, c.id) || await waiting(q, at, ours, c.id, c.biz_opaque_callback_data); if (x && x.state !== 'ended' && c.session?.sdp) await q.all('update wa_calls set answer = $2 where id = $1', [x.id, String(c.session.sdp)]) }
async function written(q: Q, at: At, ours: string, c: any, who: any) {
  const phone = plus(c.from || who?.wa_id), theirs = c.from_user_id || who?.user_id || phone; if (!theirs) return null; const p = await whoWrote(q, at, 'WhatsApp', { ours, theirs, phone, username: who?.profile?.username, name: who?.profile?.name, source: 'WhatsApp call' }); await wroteNow(q, p.id, sec(c.timestamp));
  const n = await q.one('select phone, ring, call_set from wa_numbers where ext_id = $1', [ours]), m = (await q.one(`insert into messages (agency_id, account_id, contact_id, channel, is_out, status, ours, theirs, provider_id, extra) values ($1, $2, $3, 'Call', false, 'Ringing', $4, $5, $6, $7) on conflict do nothing returning id`, [at.agency, at.account, p.contact, n?.phone || ours, phone || (who?.profile?.username ? '@' + who.profile.username : null), 'call:' + c.id, { via: 'WhatsApp', ours, user: theirs }]))?.id; return m ? { m, contact: p.contact, n } : null;
}
async function comesIn(q: Q, at: At, ours: string, c: any, who: any) {
  if (await one(q, c.id)) return; const w = await written(q, at, ours, c, who); if (!w) return; const old = Date.now() - +sec(c.timestamp) > 60_000, how = old ? { bridged: false, plan: null } : await carry(q, at, ours, w.n?.call_set);
  const x = (await q.one(`insert into wa_calls (agency_id, account_id, message_id, contact_id, ours, ext_id, is_out, state, offer, ring, record, bridged, plan) values ($1, $2, $3, $4, $5, $6, false, 'ringing', $7, $8, $9, $10, $11) returning *`, [at.agency, at.account, w.m, w.contact, ours, c.id, c.session?.sdp || null, await ringing(q, w.n?.ring || [], w.contact), !!w.n?.call_set?.record, how.bridged, how.plan]))!;
  if (old || !c.session?.sdp) await endCall(q, at, x); else {
    await touch(q, at, w.contact, { channel: 'Call', text: 'Incoming call', out: false }); const k = await q.one('select name, phone from contacts where id = $1', [w.contact]); if (how.plan?.after !== 0) ringPhones(at, x.ring || [], { name: k?.name || '', phone: k?.phone, call: w.m, other: true });
  }
}
async function over(q: Q, at: At, ours: string, c: any, who: any, out: boolean, errors: any[]) {
  const seconds = Number(c.duration) || (c.start_time && c.end_time ? Number(c.end_time) - Number(c.start_time) : 0), failed = [c.status].flat().some(s => String(s).toUpperCase() === 'FAILED'), why = errors[0] ? said(errors[0]) : failed ? 'The call could not be connected' : null; let x = await one(q, c.id);
  if (!x && out) x = await waiting(q, at, ours, c.id, c.biz_opaque_callback_data);
  // The end came before the beginning: it is a missed call, and a beginning that comes later does not ring any more.
  if (!x) { const w = await written(q, at, ours, c, who); x = await q.one(`insert into wa_calls (agency_id, account_id, message_id, contact_id, ours, ext_id, is_out, state) values ($1, $2, $3, $4, $5, $6, false, 'ringing') returning *`, [at.agency, at.account, w?.m || null, w?.contact || null, ours, c.id]) }
  if (x.state === 'ended' && seconds && x.message_id) await q.all(`update messages set seconds = $2 where id = $1 and status = 'Answered'`, [x.message_id, seconds]); else await endCall(q, at, x, { seconds, why });
}

/** Calls that nobody ends: no news came, or the browser with the call is gone. Runs in the background, and whenever a browser asks, so it also works when the background program has stopped. */
const LATE = `state <> 'ended' and ((state = 'ringing' and at < now() - interval '75 seconds') or (state = 'taken' and beat_at < now() - interval '30 seconds') or (state = 'live' and beat_at < now() - interval '45 seconds') or (state = 'ringing' and is_out and tab is not null and beat_at < now() - interval '45 seconds'))`;
export async function sweep(at?: At) {
  const l = await tx(at ? { scope: 'account', ...at } : SYS, q => q.all(`select id, agency_id, account_id, message_id, ours, ext_id, state, is_out from wa_calls where ${LATE} limit 50`));
  for (const c of l) { const a = { agency: c.agency_id, account: c.account_id }; if (c.message_id && (c.state !== 'ringing' || c.is_out)) await hangUp(a, c); await tx({ scope: 'account', ...a }, async q => { const x = await q.one(`select *, extract(epoch from beat_at - live_at)::float8 as talked from wa_calls where id = $1 and ${LATE} for update`, [c.id]); if (x) await endCall(q, a, x, x.live_at ? { seconds: Math.max(1, x.talked), why: 'The browser with this call was closed or lost its connection' } : {}) }) }
}
/** Puts the pieces of finished recordings together, also of those whose browser never said that it is done. */
export async function join(q: Q, id: string, seconds?: number) {
  const s = await q.one('select * from wa_sounds where id = $1 and data is null for update', [id]); if (!s) return; const d = await q.one(`select string_agg(data, ''::bytea order by n) as data, count(*)::int as n from wa_sound_parts where sound_id = $1`, [id]); await q.all('delete from wa_sound_parts where sound_id = $1', [id]);
  if (!d?.data) { await q.all('delete from wa_sounds where id = $1', [id]); return } const long = Math.max(1, Math.round(seconds || (+s.beat_at - +s.at) / 1000)); await q.all('update wa_sounds set data = $2, seconds = $3 where id = $1', [id, d.data, long]);
  await q.all(`update messages set record = true, recordings = recordings || jsonb_build_array(jsonb_build_object('sid', 'own:' || $2::text, 'seconds', $3::int, 'kind', 'call')) where id = $1`, [s.message_id, s.key, long]);
}
export async function callRound() {
  await sweep(); for (const s of await tx(SYS, q => q.all(`select id, agency_id, account_id from wa_sounds where data is null and beat_at < now() - interval '3 minutes' limit 20`))) await tx({ scope: 'account', agency: s.agency_id, account: s.account_id }, q => join(q, s.id));
}
/** The sound of a recording that was made here, or null when it lies somewhere else. */
export const ownSound = async (q: Q, message: string, sid: string): Promise<{ data: Buffer; type: string } | null> => /^own:/.test(sid) ? await q.one('select data, type from wa_sounds where message_id = $1 and key = $2 and data is not null', [message, sid.slice(4)]) || null : null;
/** Sends it to the browser, also in pieces, because players jump to a place. */
export function giveSound(r: { headers: any }, p: any, s: { data: Buffer; type: string }) {
  const n = s.data.length, m = /^bytes=(\d*)-(\d*)$/.exec(String(r.headers.range || '')); p.type(s.type).header('cache-control', 'private, no-store').header('accept-ranges', 'bytes'); if (!m || (!m[1] && !m[2])) return p.send(s.data);
  const a = m[1] ? Number(m[1]) : Math.max(0, n - Number(m[2])), b = m[1] && m[2] ? Math.min(n - 1, Number(m[2])) : n - 1; if (a > b) return p.status(416).header('content-range', `bytes */${n}`).send(''); return p.status(206).header('content-range', `bytes ${a}-${b}/${n}`).send(s.data.subarray(a, b + 1));
}
