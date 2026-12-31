// Our sound service: it ends the calls of WhatsApp on this server, so that AI agents can take part and calls can be passed on. A program of its own, started by docker compose when it is wanted.
import { createServer } from 'node:http';
import pg from 'pg';
import { WebSocketServer, type WebSocket } from 'ws';
import { config } from '../config.ts';
import { same, sha } from '../crypto.ts';
import { guard, pool, tx } from '../db.ts';
import '../mods/index.ts';
import { ringPhones } from '../mobile/push.ts';
import { lacks } from '../wavoice/speech.ts';
import { Leg } from './leg.ts';
import { halt, No, Room, rooms, run, SYS } from './room.ts';
import { voice } from './set.ts';
import { calls, phone } from './stream.ts';

const spots = new Map<string, Room>(), later = new Map<string, NodeJS.Timeout>();
const str = (v: unknown) => typeof v === 'string' && v ? v : ((): never => { throw new No(400, 'This request is not complete') })(), room = (v: unknown) => rooms.get(str(v)) || ((): never => { throw new No(404, 'This call is over') })(), full = () => { if (rooms.size + spots.size + calls.size >= voice.most) throw new No(503, 'The sound service has no room for another call now') };

/** Takes a call that rings. The first one gets it. */
async function take(at: any, call: string, who: { user?: string; agent?: any }) {
  full(); const c = await tx({ scope: 'account', ...at }, async q => { const x = await q.one(`update wa_calls set state = 'taken', user_id = $2, beat_at = now() where id = $1 and state = 'ringing' and bridged and not is_out and ($2::uuid is null or $2 = any(ring)) and at > now() - interval '75 seconds' returning *`, [call, who.user || null]); if (x && who.user) await q.all('update messages set user_id = $2 where id = $1', [x.message_id, who.user]); return x });
  if (!c) { const y = await tx({ scope: 'account', ...at }, q => q.one('select state from wa_calls where id = $1', [call])); throw new No(409, y && y.state !== 'ended' ? 'Somebody else took this call' : 'This call is over') } clearTimeout(later.get(call)); later.delete(call); const r = new Room(at); r.use(c); r.agent = who.agent || null; return r;
}
const begins = (r: Room) => void r.answer().catch(e => { console.error('call:', e.message); return r.end('The sound service could not take this call') });

const DO: Record<string, (b: any) => Promise<object>> = {
  /** Somebody answers in the browser. */
  async take(b) { const leg = new Leg(); let sdp: string; try { sdp = await leg.answer(str(b.sdp)) } catch { leg.close(); throw new No(400, 'This browser could not take the call') } let r: Room; try { r = await take(b.at, str(b.call), { user: str(b.user) }) } catch (e) { leg.close(); throw e } const p = await r.enter(b.user, str(b.tab), leg, 'take'); leg.open = false; begins(r); return { sdp, leg: p.id } },
  /** A call that we make: first our description for Meta, then bind() when the call is written down. */
  async offer(b) {
    full(); const r = new Room(b.at); r.meta = new Leg(); r.wires(r.meta); let answer: string | null = null; const t = setTimeout(() => { if (spots.delete(r.id)) void r.end(null) }, 60_000); r.soon.push(t); spots.set(r.id, r);
    try { const sdp = await r.meta.offer(); if (b.sdp) { const leg = new Leg(); r.waiting = { user: str(b.user), tab: str(b.tab), leg }; answer = await leg.answer(str(b.sdp)) } return { room: r.id, sdp, answer } } catch { spots.delete(r.id); await r.end(null); throw new No(400, 'This browser could not start the call') }
  },
  async bind(b) {
    const r = spots.get(str(b.room)); if (!r) throw new No(409, 'This call is over'); spots.delete(r.id); clearTimeout(r.soon.pop()); const c = await tx({ scope: 'account', ...r.at }, q => q.one('select * from wa_calls where id = $1', [str(b.call)])); if (!c) { await r.end(null); throw new No(404, 'This call is over') } r.use(c); r.why = String(b.why || '');
    if (b.agent) r.agent = await tx({ scope: 'account', ...r.at }, q => q.one('select id, name, coalesce(live, draft) as live from ai_agents where id = $1', [b.agent])); let leg = null; const w = r.waiting; r.waiting = null; if (w) { leg = (await r.enter(w.user, w.tab, w.leg, 'take')).id; if (!r.live) w.leg.open = false } if (c.state === 'ended') { await r.end(null, true); return { leg } } await r.news(c); return { leg };
  },
  async drop(b) { const r = spots.get(str(b.room)); if (r) { spots.delete(r.id); await r.end(null) } return {} },
  async join(b) { return await room(b.call).come(str(b.leg), str(b.user), str(b.tab), str(b.sdp)) },
  async no(b) { const r = rooms.get(str(b.call)), a = r?.asks.get(str(b.leg)); if (r && a?.user === b.user) await r.no(b.leg); return {} },
  async hold(b) { const r = room(b.call), p = r.me(str(b.leg), b.user); void p; if (r.asks.size || r.people.size > 1 && b.on) throw new No(409, 'Finish passing on the call first'); await r.hold(!!b.on); return {} },
  async invite(b) { const r = room(b.call); await r.invite(r.me(str(b.leg), b.user), b.users, b.how); return {} },
  async finish(b) { const r = room(b.call); await r.finish(r.me(str(b.leg), b.user), b.how); return {} },
  async record(b) { const r = room(b.call); r.me(str(b.leg), b.user); await r.record(b.what); return {} },
  async key(b) { const r = room(b.call); r.me(str(b.leg), b.user); if (/^[0-9*#]$/.test(b.key)) r.meta?.key(b.key); return {} },
  /** all: the call ends for everybody. */
  async leave(b) { const r = rooms.get(str(b.call)), p = r?.people.get(str(b.leg)); if (!r || !p || p.user !== b.user) return {}; if (b.all || !r.live) await r.end(null); else await r.leave(p.id); return {} },
};

/* ---- What happens to calls elsewhere: PostgreSQL tells us, and every few seconds we look by ourselves ---- */
let looking: Promise<void> | null = null, again = false, off = false, line: pg.Client | null = null;
export async function tend() { if (looking) { again = true; return looking } looking = (async () => { do { again = false; await look().catch(e => console.error('calls:', e.message)) } while (again && !off) })().finally(() => { looking = null }); return looking }
async function look() {
  // Only rooms that were there before the question can be missing in the answer.
  const mine = [...rooms.keys()], l = await tx(SYS, q => q.all(`select *, seen <> '{}' and seen <@ no as alone from wa_calls where bridged and (state = 'ringing' and not is_out and at > now() - interval '75 seconds' or id = any($1::uuid[]))`, [mine])), here = new Set(l.map(c => c.id)); for (const i of mine) if (!here.has(i)) void rooms.get(i)?.end(null, true);
  for (const c of l) { const r = rooms.get(c.id), at = { agency: c.agency_id, account: c.account_id }; if (r) { if (c.state === 'ended') void r.end(null, true); else await r.news(c); continue } if (c.state !== 'ringing' || c.is_out || !c.plan?.agent) continue; const wait = Math.max(0, +c.at + c.plan.after * 1000 - Date.now()); if (c.alone || !c.ring.length || wait < 50) { if (!later.has(c.id) || c.alone || !c.ring.length) { clearTimeout(later.get(c.id)); later.set(c.id, setTimeout(() => {}, 0)); void ai(at, c).catch(e => { if (!(e instanceof No)) console.error('call agent:', e.message) }) } } else if (!later.has(c.id)) later.set(c.id, setTimeout(() => { later.delete(c.id); void tend() }, wait)) }
  for (const k of later.keys()) if (!l.some(c => c.id === k && c.state === 'ringing')) { clearTimeout(later.get(k)); later.delete(k) }
}
/** The agent answers. When it cannot, the team hears it ring. */
async function ai(at: any, c: any) {
  const a = await tx({ scope: 'account', ...at }, q => q.one('select id, name, live from ai_agents where id = $1 and is_on and deleted_at is null', [c.plan.agent])), miss = a ? await lacks(at, a.live) : ['gone'];
  const team = async () => { await tx({ scope: 'account', ...at }, async q => { await q.all('update wa_calls set plan = null where id = $1', [c.id]); if (c.plan.after === 0) { const k = await q.one('select name, phone from contacts where id = $1', [c.contact_id]); ringPhones(at, c.ring, { name: k?.name || '', phone: k?.phone, call: c.message_id }) } }) };
  if (!a || miss.length) { console.error('call agent:', miss.join('. ')); return team() } try { begins(await take(at, c.id, { agent: a })) } catch (e) { if (e instanceof No && e.status === 503) return team(); throw e }
}
async function listen() { if (off || line) return; const c = line = new pg.Client({ connectionString: config.appUrl }), gone = () => { if (line === c) line = null; c.end().catch(() => {}) }; c.on('error', gone); c.on('end', gone); c.on('notification', () => void tend()); try { await c.connect(); await c.query('listen wa_calls') } catch { gone() } }
const beat = () => tx(SYS, q => q.all(`update wa_calls set beat_at = now() where id = any($1::uuid[]) and state <> 'ended'`, [[...rooms.keys()]]));

/* ---- The doors: one for our own program, one for Twilio ---- */
const http = createServer(async (r, p) => {
  const give = (o: object, s = 200) => { p.writeHead(s, { 'content-type': 'application/json' }); p.end(JSON.stringify(o)) }, u = new URL(r.url || '/', 'http://x'); if (u.pathname === '/health') { const m = process.memoryUsage(); return give({ ok: !off, rooms: rooms.size + spots.size + calls.size, most: voice.most, mb: Math.round(m.rss / 1048576) }) }
  const f = r.method === 'POST' && /^\/do\/(\w+)$/.exec(u.pathname)?.[1], k = String(r.headers['x-internal-key'] || ''); if (!f || !Object.hasOwn(DO, f)) return give({ error: 'Not found' }, 404); if (!config.internalKey || !same(sha(k), sha(config.internalKey))) return give({ error: 'Not allowed' }, 403);
  try { let b = '', n = 0; for await (const x of r) { n += x.length; if (n > 200_000) throw new No(413, 'This request is too large'); b += x } give(await DO[f]!(JSON.parse(b || '{}'))) } catch (e: any) { if (!(e instanceof No)) console.error('call:', e.stack || e.message); give({ error: e instanceof No ? e.message : 'The sound service could not do this' }, e instanceof No ? e.status : 500) }
});
const doors = new WebSocketServer({ noServer: true, maxPayload: 65_536 }); http.on('upgrade', (r, s, head) => { s.on('error', () => {}); if (new URL(r.url || '/', 'http://x').pathname !== '/voice-stream' || off || calls.size + rooms.size >= voice.most) { s.destroy(); return } doors.handleUpgrade(r, s, head, (w: WebSocket) => phone(w)) });
const clocks: NodeJS.Timeout[] = [];
export async function open(port = voice.port, host = process.env.VOICE_HOST || '0.0.0.0') { run(); await listen(); clocks.push(setInterval(() => void listen().then(tend), 5000), setInterval(() => void beat().catch(() => {}), 8000)); await new Promise<void>(ok => http.listen(port, host, ok)); void tend(); return (http.address() as any).port as number }
/** Calls that still run are ended properly, so that nobody waits in silence. */
export async function shut() { off = true; clocks.forEach(clearInterval); await Promise.race([Promise.all([...rooms.values(), ...spots.values()].map(r => r.end('The sound service was restarted').catch(() => {}))), new Promise(r => setTimeout(r, 8000))]); for (const w of doors.clients) w.close(1001); await looking; halt(); const l = line; line = null; await l?.end().catch(() => {}); http.closeAllConnections(); await new Promise<void>(ok => http.close(() => ok())) }
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').slice(-3).join('/'))) {
  await guard(); process.on('unhandledRejection', e => console.error('call:', e)); for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, () => void shut().then(() => pool.end()).finally(() => process.exit(0))); console.log('sound service on port', await open()); if (!voice.ip && !voice.bind) console.log('VOICE_IP is empty: calls only work when this program sees the public address of the server itself')
}
