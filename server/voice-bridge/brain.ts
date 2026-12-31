// The part of a call that hears and speaks for the AI agent. Two ways: step by step (words from sound, our text AI, sound from words), or a company whose AI talks by itself.
import type { Prov } from '../talk/providers.ts';
import { spend } from '../talk/providers.ts';
import { aloud, hears, speaks, words } from '../wavoice/speech.ts';
import type { Mind, Turn } from './mind.ts';
import { Ear, FRAME, higher, Line, lower, RATE } from './sound.ts';

export type Calls = { /** put the caller through */ pass(): void; /** the call is over */ over(): void; /** it cannot go on */ broken(why: string): void; /** what was sent already is thrown away */ clear?(): void };
export abstract class Brain {
  mind: Mind; on: Calls; out = new Line(); waits = false; done = false; after: (() => void) | null = null; played = 0;
  constructor(mind: Mind, on: Calls) { this.mind = mind; this.on = on }
  abstract begin(first: boolean): Promise<void>; abstract hear(x: Int16Array | null): void; abstract key(k: string): void; abstract resume(note: string): void;
  /** The next 20 ms, or null when it is silent. */
  speak(): Int16Array | null { if (this.waits || this.done) return null; const x = this.out.take(); if (x) this.played += FRAME; else this.quiet(); return x }
  quiet() { const f = this.after; if (f) { this.after = null; f() } }
  pause() { this.waits = true; this.out.clear(); this.after = null }
  stop() { this.done = true; this.out.clear(); this.after = null }
  /** After the last word: the call ends, or somebody else takes over. */
  then(t: Turn) { if (t.do === 'transfer') this.after = () => this.on.pass(); else if (t.do === 'end') this.after = () => this.on.over() }
}

/* ---- Step by step ---- */
const cut = (s: string) => s.replace(/[*_#`]/g, '').split(/(?<=[.!?。！？।؟…])\s+|\n+/).map(x => x.trim()).filter(Boolean).reduce<string[]>((l, x) => { const n = l.length - 1; if (n >= 0 && l[n]!.length < 25) l[n] += ' ' + x; else l.push(x); return l }, []);
const ups = (rate: number) => { if (RATE % rate) throw new Error('This sound has a speed that is not known'); return higher(RATE / rate) }, said = new Map<string, Int16Array>();
export class Steps extends Brain {
  ear = new Ear(); before: Int16Array[] = []; now: Int16Array[] = []; seq = 0; busy = 0; saying: { text: string; from: number }[] = []; to = 0; idle = 0; calls = 0; started = false; hearP: Prov | null = null; voice: Awaited<ReturnType<typeof speaks>> = null; hold: NodeJS.Timeout | null = null; line = Promise.resolve();
  async begin(first: boolean) {
    const d = this.mind.doc; [this.hearP, this.voice] = await Promise.all([hears(this.mind.at), speaks(this.mind.at, d.voice.lang, d.voice.own)]); if (!this.hearP || !this.voice) return this.on.broken('No company for speech is connected');
    this.started = true; if (first) await this.say(this.mind.first, { do: '', text: '' }, this.mind.told ? '' : this.mind.first);
  }
  get talks() { return this.out.size > 0 || this.saying.length > 0 }
  async sound(text: string, keep = false): Promise<Int16Array> { const v = this.voice!, k = `${v.p.kind}:${v.voice}:${this.mind.doc.voice.lang}:${text}`, h = said.get(k); if (h) return h; const r = await aloud(this.mind.at, v, text, this.mind.doc.voice.lang), x = ups(r.rate)(r.pcm); if (keep) { if (said.size > 60) said.clear(); said.set(k, x) } return x }
  /** Says something, one sentence after the other. The next one is fetched while the first is heard. lines: what is written down; empty: it is there already. */
  async say(text: string, t: Turn, line = text) {
    const n = this.seq, l = cut(text), keep = text === this.mind.first || text === this.mind.w.wait || text === this.mind.w.hello || text === this.mind.w.bye || text === this.mind.w.sorry, all = l.map((x, i) => i < 2 ? this.sound(x, keep) : null); all.forEach(p => p?.catch(() => {})); if (!l.length) { this.then(t); return }
    this.saying = []; this.to = this.played; const wrote = !!line; let start = this.played; this.told = wrote;
    try { for (let i = 0; i < l.length; i++) { const x = await (all[i] || this.sound(l[i]!, keep)); if (l[i + 2] && !all[i + 2]) { all[i + 2] = this.sound(l[i + 2]!, keep); all[i + 2]!.catch(() => {}) } if (n !== this.seq || this.done) return; start = Math.max(start, this.played); this.saying.push({ text: l[i]!, from: start }); start += x.length; this.out.put(x) } }
    catch (e: any) { if (n === this.seq && !this.done) { await this.mind.broke(e.message); this.on.broken(e.message) } return }
    if (n !== this.seq) return; this.after = () => { this.write(true); if (t.do === 'transfer') this.on.pass(); else if (t.do === 'end') this.on.over() };
  }
  told = false;
  /** Writes down what the caller has really heard. */
  write(all: boolean) { const l = this.saying.filter(x => all || x.from < this.played); if (this.told && l.length) this.mind.wrote('us', l.map(x => x.text).join(' ') + (all || l.length === this.saying.length && !this.out.size ? '' : ' …')); this.saying = [] }
  shut() { this.seq++; if (this.hold) clearTimeout(this.hold); this.hold = null; this.write(false); this.out.clear(); this.after = null; this.on.clear?.() }
  override pause() { this.shut(); super.pause(); this.now = []; this.ear = new Ear() }
  override stop() { if (!this.done) { this.shut(); super.stop() } }
  hear(x: Int16Array | null) {
    if (this.waits || this.done || !this.started) return; const e = this.ear, was = e.talking, f = x || new Int16Array(FRAME), r = e.hear(x, this.talks ? 10 : 5, 32);
    if (!was && !e.talking) { this.before.push(f); if (this.before.length > 16) this.before.shift() } else this.now.push(f);
    if (r === 'begin') { this.idle = 0; this.now = [...this.before, f]; this.before = []; if (this.talks || this.busy) this.shut() }
    if (r === 'end' || e.talking && this.now.length > 3000) { const l = this.now; this.now = []; if (r !== 'end') { e.talking = false; e.hits = 0 } this.turn(l) }
    if (!e.talking && !this.talks && !this.busy && ++this.idle > 400) { this.idle = 0; const end = ++this.calls > 2; this.say(end ? this.mind.w.bye : this.mind.w.hello, { text: '', do: end ? 'end' : '' }).catch(() => {}) } else if (this.talks || this.busy) this.idle = 0;
  }
  key(k: string) { if (this.waits || this.done || !this.started) return; this.shut(); this.calls = 0; this.mind.wrote('them', `[pressed ${k}]`); this.go('') }
  turn(l: Int16Array[]) {
    const n = ++this.seq; this.busy++; const all = new Int16Array(l.length * FRAME); l.forEach((x, i) => all.set(x, i * FRAME)); this.line = this.line.then(async () => { let w = ''; try { w = await words(this.mind.at, this.hearP!, lower(3)(all), this.mind.doc.voice.lang) } catch (e: any) { if (!this.done) { await this.mind.broke(e.message); this.on.broken(e.message) } return } if (this.done) return; if (w) { this.calls = 0; this.mind.wrote('them', w) } if (n !== this.seq) return; if (w) this.go('', n); else await this.say(this.mind.w.hello, { text: '', do: '' }) }).catch(e => console.error('call agent:', e.message)).finally(() => { this.busy-- });
  }
  /** Thinks and says it. When the caller goes on talking meanwhile, this answer is thrown away and the next one knows everything. */
  go(note: string, n = ++this.seq) {
    this.busy++; this.hold = setTimeout(() => { if (n === this.seq && !this.done && !this.out.size) this.sound(this.mind.w.wait, true).then(x => { if (n === this.seq && !this.done && !this.saying.length) this.out.put(x) }, () => {}) }, 3500);
    this.mind.think(note).then(async t => { if (n !== this.seq || this.done) return; if (this.hold) clearTimeout(this.hold); await this.say(t.text, t) }).catch(e => { console.error('call agent:', e.message); this.on.broken('The AI agent could not answer') }).finally(() => { this.busy-- });
  }
  resume(note: string) { this.waits = false; this.idle = 0; if (!this.started) void this.begin(false).then(() => this.go(note)); else this.go(note) }
}

/** Counts minutes with a company whose AI talks by itself. Returns false when the limit of the month is reached. */
export async function minute(m: Mind, p: Prov) { try { await spend(m.at, p, 1); m.use.minutes = (m.use.minutes || 0) + 1; return true } catch { return false } }
