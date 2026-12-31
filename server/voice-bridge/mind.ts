// What an AI agent knows and may do during a call, whichever way it hears and speaks. The words live in the database, like those of calls that Twilio carries.
import { tx, type Q } from '../db.ts';
import { answer, context, run, situation, system, tellPeople, toolsOf, type Ctx, type Line } from '../ai/agent.ts';
import { AiError } from '../ai/client.ts';
import { fillers } from '../ai/voice.ts';
import { homeOf } from '../fill.ts';
import type { At } from '../talk.ts';
import { taped } from '../twilio.ts';

export type Turn = { text: string; do: '' | 'end' | 'transfer'; broken?: string };
export class Mind {
  at: At; id = ''; doc: any; name = ''; out = false; w: ReturnType<typeof fillers>; hello = ''; first = ''; began = Date.now(); c: Ctx | null = null; line = Promise.resolve(); told = false; use: any = {}; closed = false;
  constructor(at: At, a: { name: string; live: any }) { this.at = at; this.doc = a.live; this.name = a.name; this.w = fillers(a.live.voice.lang) }
  tx<T>(f: (q: Q) => Promise<T>) { return tx({ scope: 'account', ...this.at }, f) }
  /** The agent takes the call that this message is about. */
  static async take(at: At, a: { id: string; name: string; live: any }, m: { id: string; contact_id: string; ours: string | null; theirs: string | null; is_out: boolean }, o: { via?: string; why?: string } = {}) {
    const x = new Mind(at, a), d = a.live; x.out = m.is_out; await x.tx(async q => {
      x.hello = d.greeting || `${(await homeOf(q, at)).name}.`; x.first = [d.record && (d.notice || taped(d.voice?.lang)), d.say_ai && x.w.ai, x.hello].filter(Boolean).join(' ');
      x.id = (await q.one(`insert into ai_talks (agency_id, account_id, agent_id, contact_id, channel, message_id, out, data) values ($1, $2, $3, $4, 'Call', $5, $6, $7) on conflict (message_id) where message_id is not null do update set updated_at = now() returning id`, [at.agency, at.account, a.id, m.contact_id, m.id, m.is_out, { ours: m.ours, theirs: m.theirs, turn: 0, ...(o.via ? { via: o.via } : {}), ...(o.why ? { why: o.why.slice(0, 1000) } : {}) }]))!.id;
      await q.all(`update messages set auto = 'AI agent' where id = $1`, [m.id]);
    }); return x;
  }
  /** A call that Twilio carries: the talk is there already, with its first words. */
  static async open(at: At, id: string) { return await tx({ scope: 'account', ...at }, async q => { const t = await q.one(`select t.*, g.name, g.live from ai_talks t join ai_agents g on g.id = t.agent_id where t.id = $1 and t.channel = 'Call'`, [id]); if (!t) return null; const x = new Mind(at, t as any), d = t.live; x.id = id; x.out = t.out; x.hello = d.greeting || `${(await homeOf(q, at)).name}.`; x.first = [d.record && (d.notice || taped(d.voice?.lang)), d.say_ai && x.w.ai, x.hello].filter(Boolean).join(' '); x.told = (t.lines || []).length > 0; return x }) }
  get late() { return Date.now() - this.began > this.doc.longest * 60_000 }
  /** Writes down what was said, in the order in which it was said. */
  wrote(r: 'us' | 'them', x: string) { x = x.trim().slice(0, 4000); if (!x) return this.line; const l = JSON.stringify([{ r, x, at: new Date().toISOString() }]); return this.line = this.line.then(() => this.tx(q => q.all('update ai_talks set lines = lines || $2::jsonb, updated_at = now() where id = $1', [this.id, l]))).then(() => {}, e => console.error('call agent:', e.message)) }
  async load(q: Q) { const t = (await q.one('select t.*, g.name from ai_talks t join ai_agents g on g.id = t.agent_id where t.id = $1', [this.id]))!; this.c = await context(q, this.at, { kind: 'voice', name: t.name, doc: this.doc }, { channel: 'Call', talk: t as any, contact: t.contact_id, known: !!t.data.theirs || t.out }); return t }
  extra(t: any, more = '') { return [t.out ? `You called this person yourself.${t.data.why ? ` The reason for the call: ${t.data.why}` : ''}` : '', more, this.late ? 'The time for this call is over. Say what comes next, say goodbye and use end_call.' : ''].filter(Boolean).join(' ') }
  /** One answer of the text AI, with everything it may do. */
  async think(more = ''): Promise<Turn> {
    await this.line; const x = await this.tx(async q => { const t = await this.load(q); return { late: this.late, c: this.c!, words: await situation(q, this.c!, t.lines as Line[], { extra: (this.extra(t, more) + ' Say what you say next.').trim() }) } });
    try { const text = await answer(x.c, x.words, { feature: 'Phone agent', ref: this.id, max: 2500, ms: 25_000, retries: 1 }), e = x.c.end; await this.hand(e); const to = e.transfer ? 'transfer' as const : e.hang || x.late ? 'end' as const : '' as const; return { text: text || (to ? '' : this.w.hello), do: to } }
    catch (e: any) { if (!(e instanceof AiError)) console.error('call agent:', e.message); const why = e instanceof AiError ? e.message : 'The AI agent could not answer'; await this.broke(why); return { text: this.w.sorry, do: this.doc.act.transfer ? 'transfer' : 'end', broken: why } }
  }
  async hand(e: Ctx['end']) { if (e.hand) await this.team(`ai-call:${this.id}:hand`, 'A caller waits for a person', e.hand) }
  async broke(why: string) { await this.team(`ai-call:${this.id}:broken`, 'The AI agent could not finish a call', why) }
  async team(key: string, title: string, text: string) { await this.tx(async q => { const r = await q.one('update ai_talks set reason = $2 where id = $1 returning contact_id', [this.id, text.slice(0, 300)]); if (r && !this.closed) await tellPeople(q, this.at, await homeOf(q, this.at), this.doc.act.tell || [], r.contact_id, key, title, text) }).catch(e => console.error('call agent:', e.message)) }
  /** For companies whose AI talks by itself: what it has to know, and which tools it has. */
  async brief() { return await this.tx(async q => { const t = await this.load(q), c = this.c!; return { words: system(c) + '\n\n' + await situation(q, c, t.lines as Line[], { extra: [this.extra(t), 'You are now in the middle of this call and speak with the caller directly.'].filter(Boolean).join(' ') }), tools: toolsOf(c).map((x: any) => ({ name: x.name as string, about: x.description as string, needs: x.input_schema as object })) } }) }
  async tool(name: string, input: any): Promise<{ says: string; turn: Turn | null }> {
    const c = this.c!; c.end = {}; let says: string; try { says = await run(c, name, input || {}) } catch (e: any) { console.error('call agent:', e.message); return { says: 'This did not work. Tell the caller honestly.', turn: null } } const e = c.end; await this.hand(e); return { says, turn: e.transfer ? { text: e.say || '', do: 'transfer' } : e.hang ? { text: e.say || '', do: 'end' } : null };
  }
  note(data: object) { return this.tx(q => q.all('update ai_talks set data = data || $2, updated_at = now() where id = $1', [this.id, data])).then(() => {}, e => console.error('call agent:', e.message)) }
}
