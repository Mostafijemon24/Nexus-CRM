// Three lines: three people ring at once, and the first one who picks up talks to the person of the team, who waits in a small conference.
import type { FastifyInstance } from 'fastify';
import { at as atOf } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, fail, id, isId, limit } from '../http.ts';
import { channel, noCall, touch, type At, type Channel } from '../talk.ts';
import { api, e164, el, hookUrl, plain, say, taped, twiml, whoIs } from '../twilio.ts';
import { loginOf } from '../routes/channels.ts';
import { claim, itemView, ratio, settle } from './dialer.ts';
import { began } from '../line/calls.ts';
import { modeOf } from '../line/machine.ts';
import { pick } from '../line/pools.ts';

type Hook = { c: Channel; at: At; b: Record<string, string>; z: Record<string, string>; q: Q };
const room = (h: { c: Channel }, r: any, o: object) => el('Conference', { beep: false, waitUrl: '', startConferenceOnEnter: true, endConferenceOnExit: true, ...o }, plain(r.id));
/** The person of the team is in the room: now the three phones ring. */
export async function lineJoined(h: Hook): Promise<string> {
  const w = whoIs(h.b.From || ''), r = isId(h.b.round) ? await h.q.one(`update dial_rounds set started = true, leg = $3 where id = $1 and user_id = $2 and not started and not ended and at > now() - interval '3 minutes' returning *`, [h.b.round, w?.account === h.at.account ? w.user : null, h.b.CallSid || null]) : null; if (!r) return twiml(el('Reject'));
  const l = (await h.q.one('select record from call_lists where id = $1', [r.list_id]))!, one = (await h.q.one('select m.id from dial_calls d join messages m on m.id = d.message_id where d.round = $1 limit 1', [r.id]));
  // After this answer is stored, so that a phone that is picked up at once finds everything here.
  work(ring(h.at, r.id)); return twiml(el('Dial', { action: hookUrl(h.c.hook, 'line', { r: r.id, e: '1' }) }, room(h, r, l.record && one ? { record: 'record-from-start', recordingStatusCallback: hookUrl(h.c.hook, 'line', { r: r.id, rec: '1' }) } : {})));
}
const BUSY = new Set<Promise<unknown>>(), work = (p: Promise<unknown>) => { const x = p.catch(() => {}).finally(() => BUSY.delete(x)); BUSY.add(x) };
export const settled = async () => { while (BUSY.size) await Promise.all([...BUSY]) };
async function ring(at: At, round: string) {
  const S = { scope: 'account', ...at } as const, d = await tx(S, async q => { /* started is looked at afterwards: only then this waits for the answer that is being stored */ const r = await q.one('select * from dial_rounds where id = $1 for update', [round]), c = await channel(q, 'twilio'); return r?.started && !r.ended && c ? { c, amd: await q.one('select id, machine, voicemail, voicemail_sound from call_lists where id = $1', [r.list_id]) as any, l: await q.all(`select m.id, m.ours, m.theirs from dial_calls d join messages m on m.id = d.message_id where d.round = $1 and d.result = 'Ringing' order by d.at, d.id`, [round]) } : null }); if (!d) return; const mode = d.amd && modeOf(d.amd);
  await Promise.all(d.l.map(async m => {
    try { const x = await api(loginOf(d.c), 'POST', '/Calls.json', { To: m.theirs, From: m.ours, Timeout: '25', Url: hookUrl(d.c.hook, 'line', { m: m.id, r: round }), Method: 'POST', StatusCallback: hookUrl(d.c.hook, 'ended', {}), StatusCallbackMethod: 'POST', ...(mode ? { MachineDetection: mode, AsyncAmd: 'true', AsyncAmdStatusCallback: hookUrl(d.c.hook, 'machine', { m: m.id, l: d.amd.id }), AsyncAmdStatusCallbackMethod: 'POST' } : {}) }); const late = await tx(S, async q => { await q.all('update messages set provider_id = $2, leg_id = $2 where id = $1', [m.id, x.sid]); return !!await q.one('select 1 from dial_rounds where id = $1 and (ended or winner is not null) and winner is distinct from $2', [round, m.id]) }); if (late) await stop(d.c, [x.sid]) }
    catch (e) { await tx(S, q => q.all(`update messages set status = 'Failed', error = $2 where id = $1 and status = 'Ringing'`, [m.id, (e as Error).message.slice(0, 300)])) }
  }));
}
/** Ends calls that still ring. A call that was picked up in the same moment is not cut off here: it hears the short message. */
const stop = (c: Channel, sids: string[]) => Promise.all(sids.map(s => api(loginOf(c), 'POST', `/Calls/${s}.json`, { Status: 'canceled' }).catch(() => {})));
/** The others of a round go back into the list. Returns the calls that have to be stopped. */
async function close(q: Q, round: string, winner: string | null): Promise<string[]> {
  const l = await q.all(`select d.id, d.result, d.list_id, d.contact_id, m.id as message, m.status, m.leg_id from dial_calls d join messages m on m.id = d.message_id where d.round = $1 and m.id is distinct from $2 for update of d`, [round, winner]), sids: string[] = [];
  for (const x of l) { if (x.result === 'Ringing') { await q.all(`update dial_calls set result = 'Ended' where id = $1`, [x.id]); await q.all(`update messages set status = 'No answer' where id = $1 and status = 'Ringing'`, [x.message]); if (x.leg_id && x.status === 'Ringing') sids.push(x.leg_id) } const i = await q.one(`select id from call_items where list_id = $1 and contact_id = $2 and message_id = $3 and status = 'Calling'`, [x.list_id, x.contact_id, x.message]); if (i) await settle(q, i.id, 'No answer') } return sids;
}
/** One of the three has picked up, or the room is empty again. */
export async function lineAnswered(h: Hook): Promise<string> {
  const r = isId(h.z.r) ? await h.q.one('select * from dial_rounds where id = $1 for update', [h.z.r]) : null; if (!r) return twiml(el('Hangup'));
  if (h.z.rec) { if (h.b.RecordingSid && r.winner && h.b.RecordingStatus === 'completed') await h.q.all(`update messages set recordings = recordings || jsonb_build_array(jsonb_build_object('sid', $2::text, 'seconds', $3::int, 'kind', 'call')) where id = $1 and not recordings @> jsonb_build_array(jsonb_build_object('sid', $2::text))`, [r.winner, h.b.RecordingSid, Math.max(0, Math.round(Number(h.b.RecordingDuration)) || 0)]); return '' }
  if (h.z.e) { await h.q.all('update dial_rounds set ended = true where id = $1', [r.id]); if (!r.winner) { const s = await close(h.q, r.id, null); work(stop(h.c, s)) } return twiml(el('Hangup')) }
  const m = isId(h.z.m) ? await h.q.one(`select m.*, d.id as call from messages m join dial_calls d on d.message_id = m.id and d.round = $2 where m.id = $1`, [h.z.m, r.id]) : null; if (!m) return twiml(el('Hangup')); const n = await h.q.one('select notice, lang from numbers where phone = $1', [m.ours]), sid = h.b.CallSid || null;
  if (r.winner && r.winner !== m.id || r.ended) {
    const a = (await h.q.one('select name from accounts where id = $1', [h.at.account]))!, l = await h.q.one('select lang from call_lists where id = $1', [r.list_id]); await h.q.all(`update dial_calls set result = 'Abandoned' where id = $1`, [m.call]); await h.q.all(`update messages set status = 'No answer', provider_id = $2, leg_id = $2, error = 'This person picked up, but nobody of the team was free' where id = $1`, [m.id, sid]);
    return twiml(say(`This is ${a.name}. We are sorry, all our lines are busy. We will try again another time. Goodbye.`, l?.lang?.startsWith('en') ? l.lang : 'en-US'), el('Hangup'));
  }
  if (!r.winner) { await h.q.all('update dial_rounds set winner = $2 where id = $1', [r.id, m.id]); await h.q.all(`update dial_calls set result = 'Connected' where id = $1`, [m.call]); await h.q.all(`update messages set status = 'In progress', provider_id = $2, leg_id = $2 where id = $1`, [m.id, sid]); await h.q.all(`update call_items set locked_at = now() where message_id = $1`, [m.id]); await began(h as any, m, { cust: sid, person: r.leg, room: r.id, talking: true }); const s = await close(h.q, r.id, m.id); work(stop(h.c, s)) }
  return twiml(m.record ? say(n?.notice || taped(n?.lang), n?.lang || 'en-US') : '', el('Dial', {}, room(h, r, {})), el('Hangup'));
}

export async function lineRoutes(app: FastifyInstance) {
  const L = '/api/accounts/:acc/call-lists';
  app.post(L + '/:id/round', async r => {
    const c = await account(r), at = atOf(c); await limit('round:' + c.me.id, 30, 5); return await tx(c.scope, async q => {
      const l = await q.one('select * from call_lists where id = $1', [id((r.params as any).id)]); if (!l) return fail(404, 'Not found'); if (l.lines !== 3) fail(400, 'This list calls one person at a time'); await q.all('select pg_advisory_xact_lock(hashtext($1))', ['dial:' + c.me.id]);
      if (!(await ratio(q)).ok) fail(409, 'Too many people picked up while nobody was free in the last 30 days. Call with one line until it is below 3%.'); if (await q.one(`select 1 from dial_rounds where user_id = $1 and not ended and at > now() - interval '2 hours' and (started or at > now() - interval '1 minute')`, [c.me.id])) fail(409, 'Finish the present call first');
      const t = await channel(q, 'twilio'), n = await q.one('select phone from numbers where voice and channel_id = $1 limit 1', [t?.id || null]); if (!t?.config.app || !n) return fail(409, 'Connect a phone number for calls first'); const no = await noCall(q, c.account.id, t); if (no) fail(402, no);
      await q.all(`update call_items set status = 'Waiting', user_id = null, locked_at = null where list_id = $1 and user_id = $2 and status = 'Calling'`, [l.id, c.me.id]); const ids = await claim(q, c, l, t.config.dial, 3); if (!ids.length) return { round: null };
      const d = (await q.one('insert into dial_rounds (agency_id, account_id, list_id, user_id) values ($1, $2, $3, $4) returning id', [at.agency, at.account, l.id, c.me.id]))!, out = [];
      for (const i of ids) { const k = (await q.one('select c.id, c.name, c.phone from call_items i join contacts c on c.id = i.contact_id where i.id = $1', [i]))!, to = e164(k.phone, t.config.dial), n = (await pick(q, at, { kind: 'voice', use: 'dialer', to, contact: k.id, asked: l.phone, of: t.id }))!, away = await noCall(q, c.account.id, t, to); if (away) { if (!out.length) fail(403, away); await q.all(`update call_items set status = 'Waiting', user_id = null, locked_at = null where id = $1`, [i]); continue } if (n.when) { if (!out.length) fail(409, 'Every number of the pool has reached its limit for today'); await q.all(`update call_items set status = 'Waiting', user_id = null, locked_at = null where id = $1`, [i]); continue } const m = (await q.one(`insert into messages (agency_id, account_id, contact_id, channel, is_out, status, ours, theirs, user_id, record) values ($1, $2, $3, 'Call', true, 'Ringing', $4, $5, $6, $7) returning id`, [at.agency, at.account, k.id, n.phone, to, c.me.id, l.record]))!; await touch(q, at, k.id, { channel: 'Call', text: 'Outgoing call', out: true }); await q.all('insert into dial_calls (agency_id, account_id, list_id, contact_id, message_id, user_id, round) values ($1, $2, $3, $4, $5, $6, $7)', [at.agency, at.account, l.id, k.id, m.id, c.me.id, d.id]); await q.all('update call_items set message_id = $2, tries = tries + 1 where id = $1', [i, m.id]); out.push({ id: i, name: k.name, phone: k.phone }) }
      return { round: d.id, people: out };
    });
  });
  const mine = async (q: Q, c: any, r: any) => await q.one('select * from dial_rounds where id = $1 and user_id = $2 for update', [id(r.params.round), c.me.id]) || fail(404, 'Not found');
  app.get(L + '/rounds/:round', async r => {
    const c = await account(r), x = await tx(c.scope, async q => {
      const d = await mine(q, c, r); if (d.winner) { const m = (await q.one('select m.id, m.contact_id, m.theirs, m.record, k.name, i.id as item from messages m join contacts k on k.id = m.contact_id left join call_items i on i.message_id = m.id where m.id = $1', [d.winner]))!; return { state: 'talking', message: m, item: m.item ? await itemView(q, c, m.item) : null } }
      const l = await q.all('select m.status, m.error, k.name from dial_calls d join messages m on m.id = d.message_id join contacts k on k.id = m.contact_id where d.round = $1', [d.id]); if (d.ended || !l.some(m => m.status === 'Ringing')) { await q.all('update dial_rounds set ended = true where id = $1', [d.id]); await close(q, d.id, null); return { state: 'nobody', error: l.every(m => m.status === 'Failed') ? l[0]?.error : null } } return { state: 'ringing', people: l };
    }); return x;
  });
  app.post(L + '/rounds/:round/end', async r => { const c = await account(r), x = await tx(c.scope, async q => { const d = await mine(q, c, r), t = await channel(q, 'twilio'); await q.all('update dial_rounds set ended = true where id = $1', [d.id]); return { t, s: d.winner ? [] : await close(q, d.id, null) } }); if (x.t) await stop(x.t, x.s); return {} });
}
