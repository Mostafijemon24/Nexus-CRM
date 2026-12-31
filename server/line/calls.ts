// A running call: pause of the recording, hold, asking a colleague, three people, and passing it on.
// A call starts as two connected phones. Only when somebody has to wait or a third person joins it is moved to a room: first the side that was dialled, then the other one, which comes to our server by itself as soon as it is alone.
import type { FastifyInstance } from 'fastify';
import { at as atOf, type Acc } from '../crud.ts';
import { config } from '../config.ts';
import { tx, type Q } from '../db.ts';
import { account, fail, id, isId, limit } from '../http.ts';
import { ringPhones } from '../mobile/push.ts';
import { MINE, mineOf } from '../routes/inbox.ts';
import { loginOf } from '../routes/channels.ts';
import { noCall, phoneOf, type At, type Channel } from '../talk.ts';
import { e164, el, hookUrl, identity, plain, TwilioError, twiml } from '../twilio.ts';
import { bring, rewatch, watch, type Ear, findRoom, hangup, hold, last, record, redirect, remove, room, setTape, tapes, type Tape } from './phone.ts';
import { allowed, conf, waiting } from './settings.ts';
import { lacks, nameOf } from '../carriers/base.ts';

export type Hook = { c: Channel; at: At; b: Record<string, string>; z: Record<string, string>; q: Q };
type Line = { message_id: string; cust: string | null; person: string | null; parent: 'cust' | 'person'; room: string | null; conf: string | null; moving: boolean; passing: boolean; part_at: Date | null; rec: 'off' | 'on' | 'paused'; own: boolean; sids: Tape[]; rec_at: Date | null; held_at: Date | null; help: Help | null; watch: Watch | null };
/** Somebody of the team who listens in. */
type Watch = { k: string; state: 'ringing' | 'in'; sid?: string; user: string; name: string; how: Ear };
type Help = { k: string; state: 'ringing' | 'talking' | 'joined' | 'gone'; sid?: string; user?: string; phone?: string; name: string; why?: string };
/* What is done beside a request. Tests wait for it. */
const BUSY = new Set<Promise<unknown>>(); export const later = (f: () => Promise<unknown>) => { const x = new Promise(r => setTimeout(r, 0)).then(f).catch(e => console.error('call:', e.message)).finally(() => BUSY.delete(x)); BUSY.add(x) };
export const calm = async () => { while (BUSY.size) await Promise.all([...BUSY]) };
const nap = (ms: number) => new Promise(r => setTimeout(r, config.test ? 5 : ms)), over = (s?: string) => ['completed', 'canceled', 'busy', 'failed', 'no-answer'].includes(s || '');
const secs = (v: unknown) => Math.max(0, Math.round(Number(v)) || 0), J = JSON.stringify;
export const log = (q: Q, at: At, message: string, kind: string, user: string | null = null, who: string | null = null) => q.all('insert into line_log (agency_id, account_id, message_id, kind, user_id, who) values ($1, $2, $3, $4, $5, $6)', [at.agency, at.account, message, kind, user, who]);
const line = (q: Q, message: string, lock = false) => q.one<Line>(`select * from line_calls where message_id = $1${lock ? ' for update' : ''}`, [message]);

/* ---- What Twilio tells us. These run inside the hooks of server/routes/hooks.ts ---- */
/** Somebody has taken the call. Only what is given is changed. */
export async function began(h: Hook, m: any, o: { cust?: string | null; person?: string | null; parent?: 'cust' | 'person'; room?: string; talking?: boolean }) {
  await h.q.all(`insert into line_calls as l (message_id, agency_id, account_id, cust, person, parent, room, part_at, rec) values ($1, $2, $3, $4, $5, coalesce($6, 'cust'), $7, case when $8 then now() end, case when $8 and $9 then 'on' else 'off' end)
    on conflict (message_id) do update set cust = coalesce(excluded.cust, l.cust), person = coalesce(excluded.person, l.person), parent = coalesce($6, l.parent), room = coalesce(excluded.room, l.room), part_at = coalesce(excluded.part_at, l.part_at), passing = case when $8 then false else l.passing end, rec = case when l.rec = 'off' then excluded.rec else l.rec end`, [m.id, h.at.agency, h.at.account, o.cust || null, o.person || null, o.parent || null, o.room || null, !!o.talking, !!m.record]);
}
/** The customer's side of a call, as far as it is known when somebody of the team picks up. */
export const custOf = (h: Hook, m: any): string => h.b.ParentCallSid || m.ln?.cust || (m.is_out && m.leg_id) || m.provider_id;
/** dial() starts no second recording beside one that runs, and none that somebody has paused. */
export const mayTape = (m: any) => !(m.ln && (m.ln.own || m.ln.rec === 'paused'));
const door = (h: Hook, m: any, name: string) => twiml(el('Dial', { action: hookUrl(h.c.hook, 'left', { m: m.id }) }, room(plain(name))), el('Hangup'));
/** Called first whenever two connected phones come apart. A text: this side goes there. Null: the call is over in the normal way. */
export async function apart(h: Hook, m: any): Promise<string | null> {
  const x = m.ln as Line | null, me = h.b.CallSid || ''; if (!x || !x.person && !x.passing) return null;
  if (x.moving && x.room && !over(h.b.CallStatus) && (me === x.cust || me === x.person)) { await h.q.all(`update messages set seconds = coalesce(seconds, 0) + $2 where id = $1`, [m.id, secs(h.b.DialCallDuration)]); await h.q.all('update line_calls set moving = false, part_at = now() where message_id = $1', [m.id]); return door(h, m, x.room) }
  // The person who passed the call on. The call itself goes on without them.
  if (me && me !== x.cust && (me !== x.person || x.passing)) return twiml(el('Hangup')); return null;
}
async function finish(q: Q, m: any, x: Line, c: Channel) {
  await q.all(`update messages set status = 'Answered', seconds = coalesce(seconds, 0) + $2 where id = $1 and status = 'In progress'`, [m.id, x.part_at ? secs((Date.now() - +new Date(x.part_at)) / 1000) : 0]); await q.all('update line_calls set room = null, conf = null, part_at = null, moving = false, held_at = null, help = null, watch = null where message_id = $1', [m.id]);
  if (x.help?.sid && x.help.state === 'ringing') { const s = x.help.sid; later(() => hangup(loginOf(c), s)) }
}
/** Twilio says that a leg has ended. True when that is not the end of the call, or when everything is done already. */
export async function endedElsewhere(h: Hook, m: any): Promise<boolean> {
  const x = await line(h.q, m.id), me = h.b.CallSid || ''; if (!x || !x.person && !x.passing) return false; if (me !== x.cust && (me !== x.person || x.passing)) return m.status === 'In progress'; if (x.room && x.part_at && m.seconds != null && m.status === 'In progress') { await finish(h.q, m, x, h.c); return true } return false;
}
export const LINE_HOOKS: Record<string, (h: Hook, call: (h: any) => Promise<any>) => Promise<string>> = {
  async room(h, call) { const m = await call(h), x = m.ln as Line | null; return x?.room && m.status === 'In progress' ? door(h, m, x.room) : twiml(el('Hangup')) },
  async left(h, call) { const m = await call(h), x = await line(h.q, m.id, true); if (x?.room && !x.passing && (h.b.CallSid === x.cust || h.b.CallSid === x.person)) await finish(h.q, m, x, h.c); return twiml(el('Hangup')) },
  hold: h => waiting(h.q, h.at, hookUrl(h.c.hook, 'hold', { m: h.z.m || '' })),
  /** News about somebody who listens in. */
  async watcher(h, call) { const m = await call(h), x = await line(h.q, m.id, true), w = x?.watch, s = h.b.CallStatus || ''; if (!w || w.k !== h.z.k) return ''; if (/^(in-progress|answered)$/.test(s)) await h.q.all('update line_calls set watch = $2 where message_id = $1', [m.id, { ...w, sid: h.b.CallSid || w.sid, state: 'in' }]); else if (over(s)) await h.q.all('update line_calls set watch = null where message_id = $1', [m.id]); return '' },
  /** News about the third person. */
  async helper(h, call) {
    const m = await call(h), x = await line(h.q, m.id, true), p = x?.help, s = h.b.CallStatus || ''; if (!x || !p || p.k !== h.z.k) return '';
    if (/^(in-progress|answered)$/.test(s)) { if (p.state === 'ringing') { await h.q.all('update line_calls set help = $2 where message_id = $1', [m.id, { ...p, sid: h.b.CallSid, state: 'talking' }]); await log(h.q, h.at, m.id, 'answer', p.user || null, p.name) } return '' }
    if (over(s)) { const was = p.state; if (was === 'gone') return ''; await h.q.all('update line_calls set help = $2 where message_id = $1', [m.id, was === 'joined' ? null : { ...p, state: 'gone', why: was === 'talking' ? 'left' : s === 'busy' ? 'busy' : 'no answer' }]); await log(h.q, h.at, m.id, 'gone', p.user || null, p.name) } return '';
  },
};
/** The customer's side has left the old conversation and asks where to go. */
export async function passed(h: Hook, m: any) {
  const x = m.ln as Line | null; await h.q.all(`update messages set status = 'In progress', seconds = case when $2::int > 0 then coalesce(seconds, 0) + $2 else seconds end where id = $1`, [m.id, x?.part_at ? secs((Date.now() - +new Date(x.part_at)) / 1000) : 0]); if (!x) return;
  // A recording between two phones ends here. dial() starts the next one, unless it was paused.
  await h.q.all(`update line_calls set person = null, parent = 'cust', room = null, conf = null, part_at = null, held_at = null, moving = false, passing = true, help = null, watch = null, sids = case when own then sids else '[]' end where message_id = $1`, [m.id]); m.ln = { ...x, person: null, room: null };
}

/* ---- What the team does ---- */
export type On = { c: Acc; at: At; t: Channel; m: any; x: Line };
const SEE = `(${MINE} or m.user_id = $1 or l.help->>'user' = $1::text)`;
async function find(r: any): Promise<{ c: Acc; m: any; t: Channel | null }> {
  const c = await account(r); return await tx(c.scope, async q => { const m = await q.one(`select m.*, c.name, to_jsonb(l) as ln from messages m join contacts c on c.id = m.contact_id left join line_calls l on l.message_id = m.id where ${SEE} and m.id = $2 and m.channel = 'Call'`, [mineOf(c), id(r.params.id)]) || fail(404, 'Not found'); return { c, t: await phoneOf(q, m) || null, m } });
}
/** A running call, for the person who is in it or for an admin. */
async function running(r: any): Promise<On> {
  const { c, m, t } = await find(r), x = m.ln as Line | null; await limit('line:' + c.me.id, 60, 1); if (m.status !== 'In progress' || !t || !x?.cust || !x.person || x.passing) return fail(409, 'This call is not running any more'); if (m.user_id !== c.me.id && !c.admin) fail(403, 'Only the person who is on this call can do this'); return { c, at: atOf(c), t, m, x };
}
const set = (o: On, s: string, v: unknown[] = []) => tx(o.c.scope, q => q.all(`update line_calls set ${s} where message_id = $1`, [o.m.id, ...v]));
/** Twilio says no: the person reads why. */
export const said = async <T>(f: () => Promise<T>): Promise<T> => { try { return await f() } catch (e) { if (e instanceof TwilioError) return fail(409, e.status === 404 ? 'This call is not running any more' : e.message); throw e } };
/** Somebody is in the room only a moment after they were sent there. */
const soon = async <T>(f: () => Promise<T>): Promise<T> => { for (let i = 0; ; i++) try { return await f() } catch (e) { if (!(e instanceof TwilioError) || e.status !== 404 || i >= 12) throw e; await nap(600) } };
/** One thing at a time in a call. A step that hangs lets go after half a minute. */
export async function alone<T>(r: any, f: (o: On) => Promise<T>): Promise<T> {
  const o = await running(r); if (!(await tx(o.c.scope, q => q.one(`update line_calls set busy_until = now() + interval '30 seconds' where message_id = $1 and (busy_until is null or busy_until < now()) returning 1 as ok`, [o.m.id])))) fail(409, 'One moment, the last step is still running'); try { o.x = (await tx(o.c.scope, q => line(q, o.m.id)))!; return await f(o) } finally { await set(o, 'busy_until = null') }
}
/** The room of this call at Twilio. The call is moved there when it is not in one yet. */
async function toRoom(o: On): Promise<string> {
  const l = loginOf(o.t), name = o.x.room || o.m.id; if (o.x.room && o.x.conf) return o.x.conf;
  if (!o.x.room) {
    const child = o.x.parent === 'person' ? o.x.cust! : o.x.person!; await set(o, 'room = $2, moving = true', [name]);
    try { await redirect(l, child, hookUrl(o.t.hook, 'room', { m: o.m.id })) } catch (e) { await set(o, 'room = null, moving = false'); throw e }
  }
  let sid: string | null = null; for (let i = 0; i < 14 && !sid; i++) { sid = await findRoom(l, name); if (!sid) await nap(500) } if (!sid) return fail(409, 'This did not work. Try again in a moment.'); await set(o, 'conf = $2', [sid]);
  // The recording between the two phones has ended with the move. The next one belongs to the customer's side and stays with it.
  if (!o.x.room && !o.x.own && o.x.rec !== 'off') { if (o.x.rec === 'on') { const s = await record(l, o.x.cust!, hookUrl(o.t.hook, 'recorded', { m: o.m.id, own: '1' })).catch(() => null); await set(o, `own = $2, rec = $3, sids = '[]'`, [!!s, s ? 'on' : 'off']); if (!s) await tx(o.c.scope, q => log(q, o.at, o.m.id, 'pause', null, nameOf(o.t))) } else await set(o, `sids = '[]'`) }
  o.x = { ...o.x, room: name, conf: sid }; return sid;
}
const holdOn = async (o: On, conf: string) => { if (o.x.held_at) return; await soon(() => hold(loginOf(o.t), conf, o.x.cust!, hookUrl(o.t.hook, 'hold', { m: o.m.id }))); await tx(o.c.scope, async q => { await q.all('update line_calls set held_at = now() where message_id = $1', [o.m.id]); await log(q, o.at, o.m.id, 'hold', o.c.me.id) }) };
const holdOff = async (o: On, conf: string) => { if (!o.x.held_at) return; await soon(() => hold(loginOf(o.t), conf, o.x.cust!, null)); await tx(o.c.scope, async q => { await q.all('update line_calls set held_at = null where message_id = $1', [o.m.id]); await log(q, o.at, o.m.id, 'unhold', o.c.me.id) }) };
async function whom(o: { c: Acc; at: At; t: Channel; m: any }, b: any): Promise<{ user?: string; phone?: string; name: string }> {
  return await tx(o.c.scope, async q => {
    if (b?.phone) { const p = e164(b.phone, o.t.config.dial); if (!p) return fail(400, 'Enter a full phone number with its country code', 'phone'); if (await q.one('select 1 from numbers where phone = $1', [p])) fail(400, 'This is one of your own numbers', 'phone'); if (p === o.m.theirs) fail(400, 'This is the number of the customer', 'phone'); const no = await noCall(q, o.at.account, o.t, p); if (no) fail(402, no); return { phone: p, name: p } }
    const u = id(b?.user_id); if (u === o.c.me.id) fail(400, 'Choose somebody else', 'user_id'); const p = await q.one('select u.name from users u join memberships m on m.user_id = u.id where u.id = $1 limit 1', [u]); if (!p) return fail(400, 'Choose somebody from the team', 'user_id'); return { user: u, name: p.name };
  });
}
/** Gives the call away without asking first. */
export async function passOn(c: Acc, m: any, t: Channel | null, b: any): Promise<{ name: string }> {
  const at = atOf(c), x = await tx(c.scope, q => line(q, m.id)), leg = x?.cust || (m.is_out ? m.leg_id : m.provider_id); if (!t || !leg || m.status !== 'In progress' || x?.passing) return fail(409, 'This call is not running any more');
  const w = await whom({ c, at, t, m }, b), s = (v: string) => tx(c.scope, q => q.all(`update line_calls set ${v} where message_id = $1`, [m.id])); if (x) await s('passing = true');
  try { await redirect(loginOf(t), leg, hookUrl(t.hook, 'transfer', { m: m.id, ...(w.user ? { u: w.user } : { p: w.phone! }) })) } catch (e) { if (x) await s('passing = false'); if (e instanceof TwilioError) return fail(409, e.message); throw e }
  if (x?.help?.sid) { const h = x.help.sid; later(() => hangup(loginOf(t), h)) } if (w.user) ringPhones(at, [w.user], { name: m.name, phone: m.theirs, call: m.id }); await tx(c.scope, q => log(q, at, m.id, 'pass', c.me.id, w.name)); return { name: w.name };
}

/** Every recording that may be running: a pause that forgets one would be worse than none. */
async function running_(o: On) { const l = loginOf(o.t), w = [...new Set([o.x.cust, o.x.person, o.m.provider_id].filter(Boolean).map(s => 'Calls/' + s)), ...(o.x.room ? ['Conferences/' + await toRoom(o)] : [])]; return (await Promise.all(w.map(p => tapes(l, p)))).flat() }
async function pause(o: On, quiet: boolean): Promise<Tape[]> {
  const l = loginOf(o.t), all = await running_(o), done: Tape[] = []; for (const s of all.filter(s => s.status === 'paused')) done.push({ where: s.where, sid: s.sid }); let left = false;
  for (const s of all.filter(s => s.status === 'in-progress' || s.status === 'processing')) if (await setTape(l, s, false, quiet)) done.push({ where: s.where, sid: s.sid }); else if (s.status === 'in-progress') left = true;
  if (!all.length) { const s = { where: 'Calls/' + (o.x.own ? o.x.cust : o.m.provider_id), sid: 'Twilio.CURRENT' }; if (await setTape(l, s, false, quiet)) done.push(s) }
  if (left || !done.length) { for (const s of done) await setTape(l, s, true).catch(() => {}); return fail(409, 'The recording could not be paused. Do not ask for private details now.') } return done;
}
async function goOn(o: On) { const l = loginOf(o.t); let n = 0; for (const s of o.x.sids) if (await setTape(l, s, true)) n++; if (n) return o.x.own; await record(l, o.x.cust!, hookUrl(o.t.hook, 'recorded', { m: o.m.id, own: '1' })); return true }

export async function callRoutes(app: FastifyInstance) {
  const K = '/api/accounts/:acc/calls/:id/line';
  app.get(K, async r => {
    const { c, m, t } = await find(r), x = m.ln as Line | null; return await tx(c.scope, async q => {
      const s = await conf(q), on = m.status === 'In progress' && !!x?.cust && !!x.person && !x.passing, h = x?.help; const p = m.user_id ? await q.one('select name from users where id = $1', [m.user_id]) : null;
      const d = await q.one(`select d.machine, d.dropped, i.status as item, i.outcome from dial_calls d left join call_items i on i.message_id = d.message_id where d.message_id = $1`, [m.id]);
      return { on, status: m.status, rec: x?.rec || 'off', since: x?.rec === 'paused' ? x.rec_at : null, held: x?.held_at || null, help: h ? { state: h.state, name: h.name, user: h.user || null, why: h.why } : null, watch: x?.watch && (c.admin || x.watch.how !== 'listen') ? { name: x.watch.name, how: x.watch.how, mine: x.watch.user === c.me.id, state: x.watch.state } : null, mine: m.user_id === c.me.id, admin: c.admin, out: m.is_out, asked: h?.user === c.me.id && h.state !== 'gone', who: p?.name || null, no: lacks(t), pause: allowed(s.pause, c.admin) && !lacks(t).pause, start: allowed(s.start, c.admin) && !lacks(t).start, remind: s.remind, dial: d || null };
    });
  });
  app.get(K + '/log', async r => { const { c, m } = await find(r); return await tx(c.scope, q => q.all('select l.kind, l.at, l.who, u.name from line_log l left join users u on u.id = l.user_id where l.message_id = $1 order by l.at, l.id limit 200', [m.id])) });
  app.post(K + '/record', async r => {
    const to = String((r.body as any)?.to || ''); return await alone(r, async o => said(async () => {
      const s = await tx(o.c.scope, conf), x = o.x, may = allowed(x.rec === 'off' ? s.start : s.pause, o.c.admin); if (!may) fail(403, x.rec === 'off' ? 'You may not start a recording' : 'You may not pause the recording');
      if (to === 'pause') { if (x.rec === 'paused') return {}; if (x.rec !== 'on') fail(409, 'This call is not recorded'); const l = await pause(o, s.gap !== 'skip'); await tx(o.c.scope, async q => { await q.all(`update line_calls set rec = 'paused', rec_at = now(), sids = $2 where message_id = $1`, [o.m.id, J(l)]); await log(q, o.at, o.m.id, 'pause', o.c.me.id) }); return {} }
      if (to !== 'on') return fail(400, 'Choose what to do'); if (x.rec === 'on') return {};
      const was = x.rec, own = was === 'paused' ? await goOn(o) : (await record(loginOf(o.t), x.cust!, hookUrl(o.t.hook, 'recorded', { m: o.m.id, own: '1' })), true);
      await tx(o.c.scope, async q => { await q.all(`update line_calls set rec = 'on', rec_at = now(), own = $2, sids = '[]' where message_id = $1`, [o.m.id, own]); await q.all('update messages set record = true where id = $1', [o.m.id]); await log(q, o.at, o.m.id, was === 'off' ? 'start' : 'resume', o.c.me.id) }); return {};
    }));
  });
  app.post(K + '/hold', async r => { const on = !!(r.body as any)?.on; return await alone(r, o => said(async () => { if (on === !!o.x.held_at) return {}; if (!on && o.x.help && o.x.help.state !== 'gone') fail(409, 'Go back to the customer first'); const f = await toRoom(o); if (on) await holdOn(o, f); else { await holdOff(o, f); if (o.x.help) await set(o, 'help = null') } return {} })) });
  /** The customer waits, and somebody else is asked first. */
  app.post(K + '/ask', async r => await alone(r, o => said(async () => {
    if (o.x.help && o.x.help.state !== 'gone') fail(409, 'Somebody else is already in this call'); const w = await whom(o, r.body), f = await toRoom(o), k = Math.random().toString(36).slice(2, 12); await holdOn(o, f); const help: Help = { k, state: 'ringing', ...w }; await tx(o.c.scope, async q => { await q.all('update line_calls set help = $2 where message_id = $1', [o.m.id, help]); await log(q, o.at, o.m.id, 'ask', o.c.me.id, w.name) });
    const to = w.phone || `client:${identity(o.at.account, w.user!)}?${new URLSearchParams({ m: o.m.id, name: o.m.name, contact: o.m.contact_id, ask: o.c.me.name })}`;
    try { const sid = await bring(loginOf(o.t), f, { from: o.m.ours, to, report: hookUrl(o.t.hook, 'helper', { m: o.m.id, k }), seconds: 40 }); await set(o, `help = help || $2 `, [{ sid }]) } catch (e) { await set(o, 'help = null'); throw e }
    /* Only the page is called here, so a phone that rings by itself gets the notice too. */ if (w.user) ringPhones(o.at, [w.user], { name: o.m.name, phone: o.m.theirs, call: o.m.id, other: true }); return { name: w.name };
  })));
  const helped = (o: On, ...s: Help['state'][]) => { const h = o.x.help; if (!h?.sid || !s.includes(h.state)) return fail(409, 'The other person is not in this call'); return h as Help & { sid: string } };
  /** All three talk. */
  app.post(K + '/join', async r => await alone(r, o => said(async () => { const h = helped(o, 'talking'), f = await toRoom(o); await holdOff(o, f); await tx(o.c.scope, async q => { await q.all('update line_calls set help = $2 where message_id = $1', [o.m.id, { ...h, state: 'joined' }]); await log(q, o.at, o.m.id, 'join', o.c.me.id, h.name) }); return {} })));
  /** The other person takes over, and the one who asked leaves. */
  app.post(K + '/through', async r => await alone(r, o => said(async () => {
    const h = helped(o, 'talking', 'joined'), l = loginOf(o.t), f = await toRoom(o), old = o.x.person!; await soon(() => last(l, f, h.sid, true)); await soon(() => last(l, f, old, false)); await holdOff(o, f);
    await tx(o.c.scope, async q => { await q.all('update line_calls set person = $2, help = null where message_id = $1', [o.m.id, h.sid]); if (h.user) await q.all('update messages set user_id = $2 where id = $1', [o.m.id, h.user]); await log(q, o.at, o.m.id, 'pass', o.c.me.id, h.name) }); const e = o.x.watch; if (e?.sid && e.how !== 'talk') await rewatch(l, f, e.sid, e.how, h.sid).catch(() => {}); await remove(l, f, old); return { name: h.name };
  })));
  /** An admin listens to the call of a colleague, speaks only to the colleague, or joins in. The first time the call moves to a room, which both of them may hear as a short pause. */
  app.post(K + '/watch', async r => {
    const how = String((r.body as any)?.how || ''); return await alone(r, o => said(async () => {
      if (!o.c.admin) fail(403, 'Only an admin can listen in'); if (o.m.user_id === o.c.me.id) fail(400, 'This is your own call'); const no = lacks(o.t).watch; if (no) fail(409, no); const w = o.x.watch, l = loginOf(o.t), f = how === 'stop' && !w ? '' : await toRoom(o);
      if (how === 'stop') { if (w) { if (w.user !== o.c.me.id) fail(409, 'Somebody else listens to this call'); await set(o, 'watch = null'); if (w.sid) await hangup(l, w.sid) } return {} }
      if (!['listen', 'whisper', 'talk'].includes(how)) return fail(400, 'Choose what to do'); const as = how as Ear;
      if (w) { if (w.user !== o.c.me.id) return fail(409, 'Somebody else already listens to this call'); if (!w.sid || w.state !== 'in') return fail(409, 'One moment, the last step is still running'); await soon(() => rewatch(l, f, w.sid!, as, o.x.person!)); await tx(o.c.scope, async q => { await q.all('update line_calls set watch = $2 where message_id = $1', [o.m.id, { ...w, how }]); await log(q, o.at, o.m.id, 'ear-' + how, o.c.me.id) }); return {} }
      const k = Math.random().toString(36).slice(2, 12), me: Watch = { k, state: 'ringing', user: o.c.me.id, name: o.c.me.name, how: as }; await set(o, 'watch = $2', [me]); const to = `client:${identity(o.at.account, o.c.me.id)}?${new URLSearchParams({ m: o.m.id, name: o.m.name, contact: o.m.contact_id, watch: '1' })}`;
      try { const sid = await watch(l, f, { from: o.m.ours, to, report: hookUrl(o.t.hook, 'watcher', { m: o.m.id, k }), how: as, coach: o.x.person! }); await set(o, 'watch = watch || $2', [{ sid }]) } catch (e) { await set(o, 'watch = null'); throw e }
      await tx(o.c.scope, q => log(q, o.at, o.m.id, 'ear-' + how, o.c.me.id)); return {};
    }));
  });
  /** Back to the customer, without the other person. */
  app.post(K + '/back', async r => await alone(r, o => said(async () => { const h = o.x.help, f = await toRoom(o); if (h) await set(o, 'help = null'); if (h?.sid && h.state !== 'gone') await hangup(loginOf(o.t), h.sid); await holdOff(o, f); if (h) await tx(o.c.scope, q => log(q, o.at, o.m.id, 'back', o.c.me.id, h.name)); return {} })));
}
