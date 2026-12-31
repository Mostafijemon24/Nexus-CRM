// What Twilio tells us and asks us. These addresses are open to the internet, so nothing is believed before its signature is checked.
import { caller as spamCaller } from '../more2/outside.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { far } from '../agencies/guard.ts';
import { unsign } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { fail, isId } from '../http.ts';
import { heard } from '../ai/chat.ts';
import { AI_HOOKS, outgoing, over, take, voiceFor } from '../ai/voice.ts';
import { answerWord } from '../rules.ts';
import { ahead, because } from '../meta/touch.ts';
import { enter, menuFor, pressed, rang, type Help } from '../talk/menus.ts';
import { lineAnswered, lineJoined } from '../talk/lines.ts';
import { noCall, ownStop, queue, personFor, receive, secret, touch, type At, type Channel, type NewFile } from '../talk.ts';
import { e164, el, hookUrl, identity, media, plain, say, signed, taped, twiml, whoIs, wordsFor } from '../twilio.ts';
import { ringPhones } from '../mobile/push.ts';
import { withPhones } from '../native/ring.ts';
import { apart, began, custOf, endedElsewhere, LINE_HOOKS, mayTape, passed } from '../line/calls.ts';
import { heardMachine, machineOf } from '../line/machine.ts';
import { sourceFor, touched } from '../line/sources.ts';
import { barred } from '../gaps/calls.ts';
import { bump, FREES, queueHooks, taken } from '../gaps/queue.ts';

/** What phone companies send when the caller hides the number: the words ANONYMOUS, RESTRICTED, BLOCKED, UNKNOWN and UNAVAILABLE on the keypad. */
const HIDDEN = new Set(['+266696687', '+7378742833', '+2562533', '+8656696', '+86282452253']);
const GREETING = 'We cannot take your call right now. Please leave a message after the tone.', MAX_RING = 10;
type Hook = { c: Channel; at: At; b: Record<string, string>; z: Record<string, string>; q: Q; /** known for spam calls */ bad?: boolean };

/** Everybody whose browser rings for a number. People who may only see their own contacts are left out, unless it is theirs or they were chosen by name. */
const ringing = async (q: Q, n: any, contact: string) => (await q.all(`select m.user_id, (m.user_id = k.owner_id) as first, bool_or(m.account_id is not null) as here from memberships m, contacts k where k.id = $2 and (case when cardinality($1::uuid[]) > 0 then m.user_id = any($1) else (m.account_id is not null or m.role <> 'staff') and (not (m.only_assigned and m.role = 'user') or m.user_id = k.owner_id) end) and not (pf_acts(k.account_id, 'ring') and pf_gone(k.account_id, m.user_id) is not null) group by 1, 2 order by 2 desc nulls last, 3 desc limit ${MAX_RING}`, [n.ring, contact])).map(x => x.user_id as string);
const client = (h: Hook, m: any, name: string, users: string[]) => users.map(u => el('Client', { statusCallback: hookUrl(h.c.hook, 'leg', { m: m.id, u }), statusCallbackEvent: 'answered' }, el('Identity', {}, identity(h.at.account, u)) + el('Parameter', { name: 'm', value: m.id }) + el('Parameter', { name: 'name', value: name }) + el('Parameter', { name: 'contact', value: m.contact_id }) + (h.bad ? el('Parameter', { name: 'bad', value: '1' }) : '')));
const dial = (h: Hook, m: any, n: any, step: number, inside: string, o: object = {}) => el('Dial', { timeout: n?.ring_seconds || 25, answerOnBridge: true, action: hookUrl(h.c.hook, 'dialed', { m: m.id, step: String(step) }), ...(m.record && mayTape(m) ? { record: 'record-from-answer-dual', recordingStatusCallback: hookUrl(h.c.hook, 'recorded', { m: m.id }) } : {}), ...o }, inside);
const numberOf = (q: Q, phone: string) => q.one('select * from numbers where phone = $1', [phone]);
const call = async (h: Hook) => { const m = isId(h.z.m) ? await h.q.one(`select m.*, k.name, to_jsonb(l) as ln from messages m join contacts k on k.id = m.contact_id left join line_calls l on l.message_id = m.id where m.id = $1 and m.channel = 'Call'`, [h.z.m]) : null; return m || fail(404, 'Not found') };
const secs = (v: unknown) => Math.max(0, Math.round(Number(v)) || 0);
const voicemail = (h: Hook, m: any, n: any) => twiml(n?.greeting ? say(n.greeting, n.lang) : say(GREETING, 'en-US'), el('Record', { action: hookUrl(h.c.hook, 'voicemail', { m: m.id }), maxLength: 180, playBeep: true, finishOnKey: '#' }), el('Hangup'));

/** Nobody of the team took the call: the AI agent does when there is one, and has not had this call already. Otherwise the voicemail. */
async function nobody(h: Hook, m: any, n: any) { const a = n && m.auto !== 'AI agent' ? await voiceFor(h.q, h.at, n.id, 'missed') : null; return a ? await take(h, a, m) : voicemail(h, m, n) }

/** The end of a call that nobody took. It becomes unread, and the caller gets a text message when that is set up. */
async function missed(h: Hook, m: any, status: 'Missed' | 'Voicemail') {
  const was = await h.q.one(`with o as (select status from messages where id = $1 for update) update messages m set status = $2 from o where m.id = $1 and o.status in ('Ringing', 'In progress', 'Missed') and o.status <> $2 returning o.status as s`, [m.id, status]); if (!was) return;
  if (was.s !== 'Missed') await touch(h.q, h.at, m.contact_id, { channel: 'Call', text: status === 'Missed' ? 'Missed call' : 'Voicemail', out: false, unread: true }); else return void await h.q.all('update conversations set last_text = $2 where contact_id = $1', [m.contact_id, 'Voicemail']);
  const n = await numberOf(h.q, m.ours), k = await h.q.one('select no_sms from contacts where id = $1', [m.contact_id]); if (!n?.missed_text || !m.theirs) return;
  if (await h.q.one(`select 1 from messages where contact_id = $1 and auto = 'Missed call' and at > now() - interval '30 minutes'`, [m.contact_id])) return;
  const z = await ahead(h.q, h.at, m.contact_id, 'SMS', { use: 'missed', subject: 'Missed call', text: n.missed_text, auto: 'Missed call' }); if ('done' in z || !n.sms || k?.no_sms) return;
  await queue(h.q, h.at, { contact: m.contact_id, channel: 'SMS', body: n.missed_text, ours: n.phone, theirs: m.theirs, auto: 'Missed call', extra: because('SMS', z.why) });
}
const HOOKS: Record<string, (h: Hook) => Promise<string>> = {
  async status(h) {
    const s = h.b.MessageStatus || h.b.SmsStatus, sid = h.b.MessageSid || '', bad = s === 'failed' || s === 'undelivered', code = Number(h.b.ErrorCode) || 0; if (!isId(h.z.m)) return '';
    const to = bad ? 'Failed' : s === 'delivered' || s === 'read' ? 'Delivered' : s === 'sent' ? 'Sent' : ''; if (!to) return '';
    const m = await h.q.one(`update messages set status = $2, provider_id = coalesce(provider_id, $3), error = $4, error_code = $5 where id = $1 and channel = 'SMS' and is_out and (provider_id is null or provider_id = $3 or status = 'Sending') and (status in ('Sending', 'Sent') or (status = 'Failed' and provider_id is null) or (status = 'Failed' and $2 = 'Delivered')) returning contact_id`, [h.z.m, to, sid, bad ? h.b.ErrorText || wordsFor(code, 'The phone company did not deliver this message') : null, bad && code ? String(code) : null]);
    if (m && code === 21610) await h.q.all('update contacts set no_sms = true where id = $1', [m.contact_id]); return '';
  },
  async sms(h) {
    const from = e164(h.b.From) || h.b.From || '', to = h.b.To || '', sid = h.b.MessageSid || h.b.SmsSid || ''; if (!sid || !from) return twiml(); if (await h.q.one('select 1 from messages where provider_id = $1', [sid]) || await barred(h.q, from)) return twiml();
    const files: NewFile[] = (h as any).files || [], lost = (h as any).lost as number, src = await sourceFor(h.q, to), contact = (await personFor(h.q, h.at, { phone: from, dial: h.c.config.dial, source: src?.name || 'Text message' }))!, stored = await receive(h.q, h.at, { contact, channel: 'SMS', body: (h.b.Body || '') + (lost ? `\n[${lost} files could not be fetched]` : ''), ours: to, theirs: from, provider: sid, files });
    if (stored && src) await touched(h.q, h.at, contact, 'text', src); const w = h.b.OptOutType ? ({ STOP: 'stop', START: 'start' } as any)[h.b.OptOutType.toUpperCase()] : await ownStop(h.q, h.b.Body || ''); if (stored && w) await h.q.all(`select set_config('app.how', $1, true)`, ['Text message: ' + String(h.b.Body || w).slice(0, 40)]); if (stored && w) await h.q.all('update contacts set no_sms = $2 where id = $1', [contact, w === 'stop']); else if (stored && !await answerWord(h.q, h.at, { contact, text: h.b.Body || '', ours: to, theirs: from })) await heard(h.q, h.at, { contact, channel: 'SMS', ours: to, theirs: from }); return twiml();
  },
  async voice(h) {
    const n = await numberOf(h.q, h.b.To || ''); if (!n || !h.b.CallSid) return twiml(el('Reject')); const from = HIDDEN.has(h.b.From || '') ? null : e164(h.b.From), sid = h.b.CallSid; if (await barred(h.q, from)) return twiml(el('Reject')); const bad = await spamCaller(h.q, h.at, h.b.AddOns, from); if (bad === 'block') return twiml(el('Reject')); h.bad = bad === 'warn';
    let m = await h.q.one('select m.*, k.name from messages m join contacts k on k.id = m.contact_id where m.provider_id = $1', [sid]);
    const src = await sourceFor(h.q, n.phone); if (!m) { const contact = (await personFor(h.q, h.at, { phone: from || undefined, dial: h.c.config.dial, source: src?.name || 'Call' }))!; if (src) await touched(h.q, h.at, contact, 'call', src); await receive(h.q, h.at, { contact, channel: 'Call', status: 'Ringing', ours: n.phone, theirs: from, provider: sid }); m = await h.q.one('update messages m set record = $2 from contacts k where k.id = m.contact_id and m.provider_id = $1 returning m.*, k.name', [sid, n.record]) }
    const v = await menuFor(h.q, n.phone); if (v) return enter(h, v, m, n, HELP);
    const a = await voiceFor(h.q, h.at, n.id, 'first'); if (a) return take(h, a, m);
    const users = await ringing(h.q, n, m.contact_id), first = n.record && n.notice ? say(n.notice, n.lang) : ''; if (src?.forward && !await far(h.q, h.at.agency, src.forward, 'calls')) return twiml(first, dial(h, m, n, 2, el('Number', { statusCallback: hookUrl(h.c.hook, 'taken', { m: m.id }), statusCallbackEvent: 'answered' }, plain(src.forward)), { callerId: n.phone }));
    if (users.length) { ringPhones(h.at, users, { name: m.name, phone: from, call: m.id }); return twiml(first, dial(h, m, n, 1, client(h, m, m.name, users).join(''))) } if (n.forward && !await far(h.q, h.at.agency, n.forward, 'calls')) return twiml(first, forward(h, m, n)); return nobody(h, m, n);
  },
  /** After ringing: the call was taken, or the next thing is tried. */
  async dialed(h) {
    const m = await call(h), n = await numberOf(h.q, m.ours), step = Number(h.z.step) || 1, else_ = await apart(h, m); if (else_) return else_;
    if (h.b.DialCallStatus === 'completed') { await h.q.all(`update messages set status = 'Answered', seconds = coalesce(seconds, 0) + $2 where id = $1 and status in ('Ringing', 'In progress')`, [m.id, secs(h.b.DialCallDuration)]); return twiml(el('Hangup')) }
    if (h.b.CallStatus === 'completed' || h.b.CallStatus === 'canceled') { if (!m.is_out && m.status === 'Ringing') await missed(h, m, 'Missed'); if (m.is_out && m.ln) await closed(h, m); return twiml() } // the caller has hung up
    if (step === 3) { const t = await h.q.one('select g.live from ai_talks t join ai_agents g on g.id = t.agent_id where t.message_id = $1', [m.id]), to = e164(t?.live?.act?.phone, h.c.config.dial); if (to) return twiml(dial(h, m, n, 2, el('Number', { url: hookUrl(h.c.hook, 'screen', { m: m.id }) }, plain(to)), { callerId: m.ours })) }
    if (step === 1 && n?.forward && !await far(h.q, h.at.agency, n.forward, 'calls')) return twiml(forward(h, m, n)); if (m.is_out) { if (m.ln) await closed(h, m); return twiml(el('Hangup')) } return nobody(h, m, n);
  },
  /** On a forwarded phone somebody has to press a key, so that the voicemail of a mobile phone does not take the call. */
  async screen(h) { const m = await call(h), n = await numberOf(h.q, m.ours); return twiml(el('Gather', { numDigits: 1, timeout: 10, action: hookUrl(h.c.hook, 'taken', { m: m.id }) }, say(`Call for ${n?.label || 'you'}. Press any key to take it.`, 'en-US')), el('Hangup')) },
  async taken(h) { const m = await call(h); await taken(h.q, m.id); await h.q.all(`update messages set status = 'In progress' where id = $1 and status = 'Ringing'`, [m.id]); await began(h, m, { cust: custOf(h, m), person: h.b.CallSid, parent: 'cust', talking: true }); return twiml() },
  async leg(h) { const m = await call(h); await taken(h.q, m.id); if (isId(h.z.u)) await h.q.all(`update messages set status = 'In progress', user_id = (select id from users where id = $2 and exists (select 1 from memberships where user_id = $2)), leg_id = case when is_out then leg_id else $3 end where id = $1 and status in ('Ringing', 'In progress')`, [m.id, h.z.u, h.b.CallSid || null]); await began(h, m, { cust: custOf(h, m), person: h.b.CallSid, parent: 'cust', talking: true }); return '' },
  async voicemail(h) { const m = await call(h), s = secs(h.b.RecordingDuration); if (h.b.RecordingSid && s > 0) { await h.q.all(ADD, [m.id, h.b.RecordingSid, s, 'voicemail']); await missed(h, m, 'Voicemail') } return twiml(el('Hangup')) },
  async recorded(h) { const m = await call(h); if (h.b.RecordingSid && h.b.RecordingStatus !== 'failed' && h.b.RecordingStatus !== 'absent') await h.q.all(h.z.own ? ADD.replace(`'kind', $4::text`, `'kind', $4::text, 'own', true`) : ADD, [m.id, h.b.RecordingSid, secs(h.b.RecordingDuration), 'call']); return '' },
  /** Twilio reports the end of every call here, also when something above never arrived. */
  async ended(h) {
    const m = await h.q.one(`select m.*, k.name from messages m join contacts k on k.id = m.contact_id where m.provider_id = $1 and m.channel = 'Call'`, [h.b.CallSid || '']); if (!m || !['completed', 'busy', 'failed', 'no-answer', 'canceled'].includes(h.b.CallStatus || '')) return ''; if (await endedElsewhere(h, m)) return '';
    if (m.status === 'In progress') await h.q.all(`update messages set status = 'Answered', seconds = coalesce(seconds, $2) where id = $1`, [m.id, secs(h.b.CallDuration)]); else if (m.status === 'Ringing') { if (m.is_out) await h.q.all(`update messages set status = 'No answer' where id = $1`, [m.id]); else await missed(h, m, 'Missed') } await over(h.q, h.at, m.id); return '';
  },
  /** The AI agent puts the caller through: the browsers ring, then the other phone, then the voicemail. */
  async 'ai-pass'(h) {
    const m = await call(h), t = await h.q.one('select g.live from ai_talks t join ai_agents g on g.id = t.agent_id where t.message_id = $1', [m.id]), n = await numberOf(h.q, m.ours), out = e164(t?.live?.act?.phone, h.c.config.dial), to = out && !await far(h.q, h.at.agency, out, 'calls') ? out : null, users = t?.live?.act?.to?.length ? await ringing(h.q, { ring: t.live.act.to }, m.contact_id) : to ? [] : await ringing(h.q, n || { ring: [] }, m.contact_id);
    await h.q.all(`update messages set status = 'In progress' where id = $1`, [m.id]); if (users.length) return twiml(dial(h, m, n, to ? 3 : 2, client(h, m, m.name, users).join(''))); return to ? twiml(dial(h, m, n, 2, el('Number', { url: hookUrl(h.c.hook, 'screen', { m: m.id }) }, plain(to)), { callerId: m.ours })) : voicemail(h, m, n);
  },
  'ai-out': h => outgoing(h),
  /** A call that somebody started in the browser. It was written down a moment ago by the same person. */
  async out(h) {
    if (h.b.round) return lineJoined(h);
    const w = whoIs(h.b.From || ''), i = h.b.m; if (!w || w.account !== h.at.account || !isId(i)) return twiml(el('Reject'));
    const m = await h.q.one(`update messages m set provider_id = $3 from contacts k where k.id = m.contact_id and m.id = $1 and m.user_id = $2 and m.channel = 'Call' and m.is_out and m.status = 'Ringing' and (m.provider_id is null or m.provider_id = $3) and m.at > now() - interval '3 minutes' returning m.*, k.name`, [i, w.user, h.b.CallSid || '']); if (!m) return twiml(el('Reject')); const n = await numberOf(h.q, m.ours);
    const no = await noCall(h.q, h.at.account, h.c); if (no) { await h.q.all(`update messages set status = 'Failed', error = $2 where id = $1`, [m.id, no]); return twiml(el('Reject')) }
    await began(h, m, { person: h.b.CallSid, parent: 'person' });
    return twiml(dial(h, m, { ring_seconds: 45 }, 1, el('Number', { ...await machineOf(h, m), statusCallback: hookUrl(h.c.hook, 'other', { m: m.id }), statusCallbackEvent: 'answered', ...(m.record ? { url: hookUrl(h.c.hook, 'notice', { m: m.id }) } : {}) }, plain(m.theirs)), { callerId: m.ours, action: hookUrl(h.c.hook, 'done', { m: m.id }) }));
  },
  async notice(h) { const m = await call(h), n = await numberOf(h.q, m.ours); return twiml(say(n?.notice || taped(n?.lang), n?.lang || 'en-US')) },
  async other(h) { const m = await call(h); await h.q.all(`update messages set status = 'In progress', leg_id = $2 where id = $1 and status = 'Ringing'`, [m.id, h.b.CallSid || null]); await began(h, m, { cust: h.b.CallSid, talking: true }); return '' },
  async done(h) {
    const m = await call(h), else_ = await apart(h, m); if (else_) return else_; const s = h.b.DialCallStatus, to = s === 'completed' ? 'Answered' : s === 'busy' ? 'Busy' : s === 'failed' ? 'Failed' : 'No answer';
    await h.q.all(`update messages set status = $2, seconds = case when $2 = 'Answered' then coalesce(seconds, 0) + $3 else seconds end, error = case when $2 = 'Failed' then 'The phone company could not connect this call' end where id = $1 and status in ('Ringing', 'In progress')`, [m.id, to, secs(h.b.DialCallDuration)]); return twiml(el('Hangup'));
  },
  menu: h => pressed(h, HELP), 'menu-rang': h => rang(h, HELP), line: h => lineAnswered(h),
  async transfer(h) { const m = await call(h), n = await numberOf(h.q, m.ours), p = e164(h.z.p); if (!isId(h.z.u) && !p) return twiml(el('Hangup')); await passed(h, m); if (p) return twiml(dial(h, m, n, 2, el('Number', { statusCallback: hookUrl(h.c.hook, 'taken', { m: m.id }), statusCallbackEvent: 'answered' }, plain(p)), { callerId: m.ours })); return twiml(dial(h, m, n, 2, client(h, m, m.name, [h.z.u!]).join(''))) },
  machine: h => heardMachine(h, call), ...queueHooks(() => HELP), ...Object.fromEntries(Object.entries(LINE_HOOKS).map(([k, f]) => [k, (h: Hook) => f(h, call)])),
};
const closed = (h: Hook, m: any) => h.q.all(`update messages set status = 'Answered' where id = $1 and status = 'In progress'`, [m.id]);
const HELP: Help = { ringing, client, dial, missed, call, numberOf };
const ADD = `update messages set recordings = recordings || jsonb_build_array(jsonb_build_object('sid', $2::text, 'seconds', $3::int, 'kind', $4::text)) where id = $1 and not recordings @> jsonb_build_array(jsonb_build_object('sid', $2::text))`;
const forward = (h: Hook, m: any, n: any) => dial(h, m, n, 2, el('Number', { url: hookUrl(h.c.hook, 'screen', { m: m.id }) }, plain(n.forward)), { callerId: n.phone });

/** The same answers for another phone company, whose request was checked and put into the words of Twilio in server/carriers. */
export async function answerFor(c: Channel, what: string, b: Record<string, string>, z: Record<string, string>, extra: object = {}): Promise<string> {
  const at = { agency: c.agency_id, account: c.account_id }, ai = Object.hasOwn(AI_HOOKS, what) ? AI_HOOKS[what] : null, f = Object.hasOwn(HOOKS, what) ? HOOKS[what] : null; if (ai) return await ai({ c, at, b, z }); if (!f) return fail(404, 'Not found');
  const x = await tx({ scope: 'account', ...at }, q => f({ c, at, b, z, q, ...extra })) || ''; if (FREES.has(what)) bump(c, at); return x;
}

export default async function (app: FastifyInstance) {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 256 * 1024 }, (_r, s, done) => done(null, Object.fromEntries(new URLSearchParams(String(s)))));
  app.post('/hooks/twilio/:hook/:what', async (r: FastifyRequest, p) => {
    const { hook, what } = r.params as any, ai = Object.hasOwn(AI_HOOKS, what) ? AI_HOOKS[what] : null, f = Object.hasOwn(HOOKS, what) ? HOOKS[what] : null, c = (f || ai) && /^[0-9a-f]{48}$/.test(hook) ? await tx({ scope: 'auth' }, q => q.one<Channel>(`select * from channels where hook = $1 and company = 'twilio' and kind in ('twilio', 'phone-twilio')`, [hook])) : null; if (!c || !(f || ai)) return fail(404, 'Not found');
    const b = (r.body && typeof r.body === 'object' ? r.body : {}) as Record<string, string>, token = secret(c).token; if (!signed(token, String(r.headers['x-twilio-signature'] || ''), r.raw.url || '', b)) return fail(403, 'This request was not signed by Twilio');
    const at = { agency: c.agency_id, account: c.account_id }, extra: any = {}; if (ai) return p.type('text/xml; charset=utf-8').send(await withPhones(at, await ai({ c, at, b, z: r.query as any })));
    if (what === 'sms' && Number(b.NumMedia) > 0) { const l = await Promise.allSettled(Array.from({ length: Math.min(10, Number(b.NumMedia)) }, async (_, i) => { const type = b['MediaContentType' + i] || 'application/octet-stream'; return { name: `file-${i + 1}.${type.split('/')[1]?.replace(/[^\w]+.*/, '') || 'bin'}`, type, data: await media({ sid: c.config.sid, token }, b['MediaUrl' + i] || '', 10e6) } })); extra.files = l.filter(x => x.status === 'fulfilled').map(x => (x as any).value); extra.lost = l.length - extra.files.length }
    const x = await withPhones(at, await tx({ scope: 'account', ...at }, q => f!({ c, at, b, z: r.query as any, q, ...extra }))); if (FREES.has(what)) bump(c, at); return p.type(x ? 'text/xml; charset=utf-8' : 'text/plain').send(x);
  });
  /** Pictures that go out in a text message. Twilio fetches them here with a link that stops working after two days. */
  app.get('/hooks/file/:token', async (r, p) => { const t = unsign((r.params as any).token); if (t?.k !== 'file') return fail(404, 'Not found'); const f = await tx({ scope: 'account', agency: t.g, account: t.c }, q => q.one('select type, data from files where id = $1', [t.f])); if (!f) return fail(404, 'Not found'); // Whoever sent the file also named its kind. A page or a script of theirs must never run at our own address.
    const t2 = String(f.type).split(';')[0]!.trim().toLowerCase(), ok = /^(image\/(?!svg)[\w.+-]+|audio\/[\w.+-]+|video\/[\w.+-]+|text\/(vcard|x-vcard|plain|csv|calendar)|application\/(pdf|zip|msword|rtf|vnd\.[\w.-]+))$/.test(t2);
    return p.type(ok ? t2 : 'application/octet-stream').header('content-security-policy', "default-src 'none'; sandbox").header('content-disposition', ok ? 'inline' : 'attachment').header('cache-control', 'private').send(f.data) });
}
