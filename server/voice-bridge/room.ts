// One call: the caller at one end, people of the team and the AI agent at the other, and what everybody hears.
import { randomUUID } from 'node:crypto';
import { tx, type Q } from '../db.ts';
import { over as talkOver } from '../ai/voice.ts';
import { doCall, endCall, goLive, hangUp, join, ringing, said } from '../meta/calls.ts';
import { ringPhones } from '../mobile/push.ts';
import { createEncoder, Application } from 'libopus-wasm';
import { lacks } from '../wavoice/speech.ts';
import type { At } from '../talk.ts';
import { Steps, type Brain, type Calls } from './brain.ts';
import { Leg } from './leg.ts';
import { Gemini, OpenAI } from './live.ts';
import { Mind } from './mind.ts';
import { clip, FRAME, music, Ogg } from './sound.ts';

export class No extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status } }
export const rooms = new Map<string, Room>(), SYS = { scope: 'system' } as const, RINGS = 30_000;
type Person = { id: string; user: string; name: string; leg: Leg; x: Int16Array | null; mute: boolean };
const mix = (l: (Int16Array | null)[]) => { const k = l.filter(Boolean) as Int16Array[]; if (k.length < 2) return k[0] || null; const o = new Int16Array(FRAME); for (let i = 0; i < FRAME; i++) { let s = 0; for (const x of k) s += x[i]!; o[i] = clip(s) } return o };
export const brainFor = (m: Mind, on: Calls): Brain => m.doc.engine === 'openai' ? new OpenAI(m, on) : m.doc.engine === 'gemini' ? new Gemini(m, on) : new Steps(m, on);

/** Records the caller on the left and our side on the right. Waiting and talks among the team are never in it. */
class Tape {
  room: Room; key = 'snd-' + randomUUID(); ogg: Ogg; enc: any; id = ''; n = 0; frames = 0; on = true; line: Promise<unknown> = Promise.resolve(); two = new Int16Array(FRAME * 2);
  constructor(room: Room, enc: any) { this.room = room; this.enc = enc; this.ogg = new Ogg(312) }
  static async start(room: Room) { const t = new Tape(room, await createEncoder({ channels: 2, sampleRate: 48000, application: Application.Voip, bitrate: 40_000, complexity: 5 })), c = room.c; await room.tx(async q => { t.id = (await q.one('insert into wa_sounds (agency_id, account_id, message_id, key, type) values ($1, $2, $3, $4, $5) returning id', [room.at.agency, room.at.account, c.message_id, t.key, 'audio/ogg']))!.id }); t.put(t.ogg.head(2)); return t }
  put(b: Buffer | null) { if (!b) return; const n = this.n++; this.line = this.line.then(() => this.room.tx(async q => { await q.all('insert into wa_sound_parts (sound_id, agency_id, account_id, n, data) values ($1, $2, $3, $4, $5)', [this.id, this.room.at.agency, this.room.at.account, n, b]); await q.all('update wa_sounds set beat_at = now() where id = $1', [this.id]) })).catch(e => console.error('recording:', e.message)) }
  add(l: Int16Array | null, r: Int16Array | null) { if (!this.on) return; const o = this.two; for (let i = 0; i < FRAME; i++) { o[i * 2] = l ? l[i]! : 0; o[i * 2 + 1] = r ? r[i]! : 0 } this.ogg.add(Buffer.from(this.enc.encode(o))); if (++this.frames % 250 === 0) this.put(this.ogg.flush()) }
  async end() { this.on = false; this.put(this.ogg.flush(true)); this.enc.free(); await this.line; const s = this.frames / 50; await this.room.tx(async q => { if (s) await join(q, this.id, s); else await q.all('delete from wa_sounds where id = $1', [this.id]) }).catch((e: any) => console.error('recording:', e.message)) }
}

export class Room {
  id = randomUUID() as string; at: At; c: any = null; meta: Leg | null = null; people = new Map<string, Person>(); brain: Brain | null = null; mind: Mind | null = null; held = false; n = 0; tape: Tape | null = null; dead = false; live = false; fell = false; asks = new Map<string, { user: string; how: string; by: string | null; t: NodeJS.Timeout }>(); waiting: { user: string; tab: string; leg: Leg } | null = null; agent: any = null; why = ''; soon: NodeJS.Timeout[] = []; taping = false;
  constructor(at: At) { this.at = at }
  tx<T>(f: (q: Q) => Promise<T>) { return tx({ scope: 'account', ...this.at }, f) }
  use(c: any) { rooms.delete(this.id); this.c = c; this.id = c.id; rooms.set(c.id, this) }

  /* ---- Every 20 ms ---- */
  tick() {
    if (this.dead) return; const n = this.n++, m = this.meta?.hear() ?? null, l = [...this.people.values()]; for (const p of l) { const x = p.leg.hear(); p.x = p.mute ? null : x }
    const b = this.live ? this.brain : null, ai = b && !this.held ? b.speak() : null, us = mix([...l.map(p => p.x), ai]); if (this.live && !this.held) b?.hear(m);
    if (this.meta) this.meta.say(this.held ? music(n) : us); for (const p of l) p.leg.say(mix([...l.map(o => o === p ? null : o.x), this.held ? l.length < 2 ? hush(n) : null : m, ai]));
    if (this.tape && this.live && !this.held) this.tape.add(m, us);
    if (this.live && n % 50 === 0) for (const x of [this.meta, ...l.map(p => p.leg)]) if (x?.never()) { x.since = 0; x.onGone() }
  }

  /* ---- The line to Meta. After wa__calling_user-initiated-calls: first the line, then the call, and sound only after Meta has said yes ---- */
  async answer() {
    const c = this.c, leg = this.meta = new Leg(); this.wires(leg); const sdp = await leg.answer(c.offer); await this.tx(q => q.all('update wa_calls set answer = $2 where id = $1', [c.id, sdp])); const session = { sdp_type: 'answer', sdp };
    const up = new Promise<void>(ok => { const t = setTimeout(ok, 8000); this.soon.push(t); leg.onUp = () => { clearTimeout(t); ok() }; if (leg.up) leg.onUp() });
    try { await doCall(this.at, c.ours, { call_id: c.ext_id, action: 'pre_accept', session }); await up; if (this.dead) return; await doCall(this.at, c.ours, { call_id: c.ext_id, action: 'accept', session }) } catch (e: any) { return this.end(said(e)) }
    if (this.dead) return; await this.tx(q => goLive(q, c)); this.starts();
  }
  wires(leg: Leg) { leg.onGone = () => { if (this.live) void this.end('The sound was interrupted'); else if (this.c?.is_out) return }; leg.onKey = k => { if (!this.held) this.brain?.key(k) } }
  /** The other side is there. */
  starts() { if (this.live || this.dead) return; this.live = true; if (this.meta) this.meta.open = true; for (const p of this.people.values()) p.leg.open = true; if (this.agent && !this.brain) void this.think(true) }
  /** News from Meta about a call that we make. */
  async news(c: any) { if (c.answer && this.meta && this.c.is_out && !this.took) { this.took = true; try { await this.meta.take(c.answer) } catch { return this.end('The call could not be connected') } } if (c.state === 'live') this.starts() }
  took = false;

  /* ---- The AI agent ---- */
  async think(first: boolean, why = '') {
    const a = this.agent, c = this.c; if (!this.mind) { const m = await this.tx(q => q.one('select id, contact_id, ours, theirs, is_out from messages where id = $1', [c.message_id])); if (!m) return this.end(null); this.mind = await Mind.take(this.at, a, m as any, { via: 'WhatsApp', why: this.why }) }
    if (this.dead) return; if (first && a.live.record) await this.record('start').catch(e => console.error('recording:', e.message)); const b = this.brain = brainFor(this.mind, { pass: () => void this.pass(), over: () => void this.end(null), broken: w => void this.broken(w) }); try { await b.begin(first); if (!first) b.resume(why) } catch (e: any) { if (!this.dead) { await this.mind.broke(e.message); await this.broken(e.message) } }
  }
  /** The company behind the voice does not work: step by step when that is possible, then a person, then the end. */
  async broken(why: string) {
    if (this.dead || !this.mind) return; const was = this.brain; was?.stop(); this.brain = null; console.error('call agent:', why); const d = this.mind.doc;
    if ((d.engine === 'openai' || d.engine === 'gemini') && !this.fell && !(await lacks(this.at, { ...d, engine: 'steps' })).length) { this.fell = true; this.mind.doc = { ...d, engine: 'steps' }; const talked = was!.played > 0; return this.think(!talked, talked ? 'The line was interrupted for a moment. Go on where you were.' : '') }
    if (d.act.transfer && !this.passed) return this.pass(); await this.end(null);
  }
  passed = 0;
  /** From the AI agent to people: music, and it rings for those whom the agent may call. */
  async pass() {
    const d = this.mind!.doc, users = await this.tx(async q => ringing(q, d.act.to.length ? d.act.to : (await q.one('select ring from wa_numbers where ext_id = $1', [this.c.ours]))?.ring || [], this.c.contact_id)); this.passed++; if (this.dead) return; this.brain?.pause(); if (!users.length || this.passed > 2) return this.back(); await this.hold(true); await this.ask(users, 'now', null);
  }
  /** Nobody came. The agent goes on, or the call ends when there is no agent. */
  async back() { await this.hold(false); const say = 'No person could take the call now. Tell the caller that you are sorry, and offer to take a message for the team or to call back.'; if (this.brain && !this.brain.done) this.brain.resume(say); else if (this.agent && this.mind && this.passed < 2 && !this.fell) await this.think(false, say); else if (!this.people.size) await this.end(null) }

  /* ---- People ---- */
  async enter(user: string, tab: string, leg: Leg, how: string, id?: string) {
    const p: Person = { id: id || '', user, name: '', leg, x: null, mute: false }; await this.tx(async q => { p.name = (await q.one('select name from users where id = $1', [user]))?.name || ''; if (id) await q.all(`update wv_legs set state = 'on', tab = $2, beat_at = now() where id = $1`, [id, tab]); else p.id = (await q.one(`insert into wv_legs (agency_id, account_id, call_id, user_id, how, state, tab) values ($1, $2, $3, $4, $5, 'on', $6) returning id`, [this.at.agency, this.at.account, this.c.id, user, how, tab]))!.id });
    leg.open = true; leg.onGone = () => void this.leave(p.id, 'left').catch(e => console.error('call:', e.message)); this.people.set(p.id, p); return p;
  }
  /** It rings in the browsers of these people. */
  async ask(users: string[], how: 'now' | 'ask' | 'join', by: string | null) {
    const l = await this.tx(async q => { const k = await q.one('select k.name, k.phone from contacts k where k.id = $1', [this.c.contact_id]), l: { id: string; user: string }[] = []; for (const u of users) l.push({ id: (await q.one(`insert into wv_legs (agency_id, account_id, call_id, user_id, by_id, how, state) values ($1, $2, $3, $4, $5, $6, 'ringing') returning id`, [this.at.agency, this.at.account, this.c.id, u, by, how]))!.id, user: u }); return { l, k } });
    for (const x of l.l) this.asks.set(x.id, { user: x.user, how, by, t: setTimeout(() => void this.no(x.id).catch(e => console.error('call:', e.message)), RINGS) }); ringPhones(this.at, users, { name: l.k?.name || '', phone: l.k?.phone, call: this.c.message_id });
  }
  /** Not me, or no answer. */
  async no(id: string) { const a = this.asks.get(id); if (!a) return; clearTimeout(a.t); this.asks.delete(id); await this.tx(q => q.all(`update wv_legs set state = 'no' where id = $1 and state = 'ringing'`, [id])); if (this.dead || [...this.asks.values()].some(x => x.how === a.how)) return; if (a.how === 'join') return; if (this.people.size) await this.hold(false); else await this.back() }
  async clear() { const l = [...this.asks]; this.asks.clear(); for (const [, a] of l) clearTimeout(a.t); if (l.length) await this.tx(q => q.all(`update wv_legs set state = 'no' where id = any($1::uuid[]) and state = 'ringing'`, [l.map(x => x[0])])) }
  async come(id: string, user: string, tab: string, sdp: string) {
    const a = this.asks.get(id); if (!a || a.user !== user) throw new No(409, 'Somebody else took this call, or it is over'); clearTimeout(a.t); this.asks.delete(id); const leg = new Leg(); let mine: string; try { mine = await leg.answer(sdp) } catch { leg.close(); this.asks.set(id, a); a.t = setTimeout(() => void this.no(id), 5000); throw new No(400, 'This browser could not take the call') }
    if (this.dead) { leg.close(); throw new No(409, 'This call is over') } await this.clear(); await this.enter(user, tab, leg, a.how, id);
    if (a.how === 'now') { const ai = this.brain; if (ai) { ai.stop(); this.brain = null; this.agent = null } for (const p of [...this.people.values()]) if (p.id !== id) await this.out(p, 'left'); await this.owner(user); await this.hold(false) } return { sdp: mine, leg: id };
  }
  owner(user: string) { this.c.user_id = user; return this.tx(async q => { await q.all('update wa_calls set user_id = $2 where id = $1', [this.c.id, user]); await q.all('update messages set user_id = $2 where id = $1', [this.c.message_id, user]) }) }
  async out(p: Person, state: string) { this.people.delete(p.id); p.leg.onGone = () => {}; await this.tx(q => q.all('update wv_legs set state = $2 where id = $1', [p.id, state])); setTimeout(() => p.leg.close(), 200) }
  /** Somebody puts the phone down. The call goes on as long as another person or the agent is in it. */
  async leave(id: string, state = 'left') { const p = this.people.get(id); if (!p) return; if (this.people.size < 2 && !this.brain) return this.end(null); await this.out(p, state); const next = [...this.people.values()][0]; if (next && this.c.user_id === p.user) await this.owner(next.user); if (this.held) await this.hold(false) }
  me(id: string, user: string) { const p = this.people.get(id); if (!p || p.user !== user) throw new No(404, 'This call is over'); if (!this.live) throw new No(409, 'The call has not begun yet'); return p }
  async hold(on: boolean) { if (this.held === on) return; this.held = on; await this.tx(q => q.all('update wa_calls set held = $2 where id = $1', [this.c.id, on])) }
  async invite(p: Person, users: string[], how: 'now' | 'ask' | 'join') { if (this.asks.size) throw new No(409, 'It is ringing for somebody already'); if (this.people.size > 1 && how !== 'join') throw new No(409, 'Another person is in this call already'); if (this.people.size + users.length > 5) throw new No(409, 'At most five people of the team can be in one call'); const l = users.filter(u => ![...this.people.values()].some(x => x.user === u)); if (!l.length) throw new No(400, 'Choose a person'); if (how !== 'join') await this.hold(true); await this.ask(l, how, p.user) }
  async finish(p: Person, how: 'connect' | 'all' | 'back') {
    const others = [...this.people.values()].filter(x => x !== p); if (how === 'back') { await this.clear(); for (const o of others) await this.out(o, 'left'); return this.hold(false) } if (!others.length) throw new No(409, 'Nobody has answered yet'); await this.hold(false); if (how === 'connect') { await this.out(p, 'left'); await this.owner(others[0]!.user) }
  }
  async record(what: 'start' | 'pause' | 'resume' | 'stop') {
    if (what === 'start') { if (this.tape || this.taping) return; this.taping = true; try { this.tape = await Tape.start(this) } finally { this.taping = false } } else if (!this.tape) return; const t = this.tape!; if (what === 'pause') t.on = false; if (what === 'resume') t.on = true; if (what === 'stop') { this.tape = null; await t.end() }
    await this.tx(q => q.all('update wa_calls set rec = $2 where id = $1', [this.c.id, what === 'stop' ? null : what === 'pause' ? 'paused' : 'on']));
  }

  /** The one end. why: a sentence for the team, null when it simply ended. gone: Meta knows already. */
  async end(why: string | null, gone = false) {
    if (this.dead) return; this.dead = true; for (const t of this.soon) clearTimeout(t); this.brain?.stop(); if (this.mind) this.mind.closed = true; const t = this.tape; this.tape = null; await this.clear().catch(() => {}); if (t) await t.end(); await this.mind?.line;
    this.meta?.close(); for (const p of this.people.values()) p.leg.close(); this.waiting?.leg.close(); const c = this.c; if (c) { if (!gone) await hangUp(this.at, c); await this.tx(async q => { await q.all(`update wv_legs set state = 'left' where call_id = $1 and state in ('on', 'ringing')`, [c.id]); const x = await q.one('select * from wa_calls where id = $1 for update', [c.id]); if (x) await endCall(q, this.at, x, why ? { why } : {}); if (this.mind) await talkOver(q, this.at, c.message_id) }).catch(e => console.error('call:', e.message)) } rooms.delete(this.id);
  }
}
/** Very soft ticks, so that whoever has put the caller on hold knows that the line is there. */
const hush = (n: number) => n % 250 < 3 ? tone : null, tone = Int16Array.from({ length: FRAME }, (_, i) => 700 * Math.sin(2 * Math.PI * 440 * i / 48000) * Math.sin(Math.PI * i / FRAME));

let next = 0, clock: NodeJS.Timeout | null = null; export const more = new Set<{ tick(): void }>();
/** One clock for all calls. When the machine was busy it makes up for at most five steps. */
export function run() { next = Date.now(); clock ??= setInterval(() => { const now = Date.now(); if (now - next > 100) next = now - 100; while (next <= now) { next += 20; for (const r of rooms.values()) try { r.tick() } catch (e: any) { console.error('call:', e.message) } for (const r of more) r.tick() } }, 10) }
export const halt = () => { if (clock) clearInterval(clock); clock = null };
