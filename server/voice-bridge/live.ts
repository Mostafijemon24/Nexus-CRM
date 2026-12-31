// AI that hears and speaks by itself, without steps in between.
// OpenAI Realtime: names of events and fields from openai/openai-openapi and the types of the library openai 7.83. Gemini Live: from googleapis/js-genai (live.ts, types.ts) and its samples.
import { WebSocket } from 'ws';
import { config } from '../config.ts';
import { provider, type Prov } from '../talk/providers.ts';
import { liveModel, noteModel } from '../wavoice/speech.ts';
import { Brain, minute } from './brain.ts';
import type { Turn } from './mind.ts';
import { bytes, higher, lower, numbers, RATE } from './sound.ts';

/** A line to another company. In tests it goes to the pretend one. */
export const wire = (url: string, headers: Record<string, string> = {}) => { const u = new URL(url); if (config.test && !config.outApi) throw new Error('There is no connection to other services in tests'); return new WebSocket(config.outApi ? `${config.outApi.replace(/^http/, 'ws')}/${u.host}${u.pathname}${u.search}` : url, { headers, handshakeTimeout: 6000, maxPayload: 8e6 }) };
const exact = (s: string) => `Say exactly the following words, all of them and nothing else: ${JSON.stringify(s)}`, CODE = (l: string) => { const k = l.split('-')[0]!; return k === 'cmn' ? 'zh' : k };
abstract class Live extends Brain {
  ws: WebSocket | null = null; p!: Prov; ready = false; clock: NodeJS.Timeout | null = null; last = Date.now(); hush = 0; theirs = Promise.resolve(); down: (x: Int16Array) => Int16Array = x => x; model = ''; bye: NodeJS.Timeout | null = null; ups = new Map<number, (x: Int16Array) => Int16Array>();
  send(o: object) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o)) }
  abstract say(text: string): void; abstract tell(text: string): void;
  async open(kind: 'openai' | 'gemini') { const p = await provider(this.mind.at, [kind]); if (!p) throw new Error('The company for this voice is not connected'); this.p = p; this.model = await liveModel(p) || ''; if (!this.model) throw new Error('This account has no model that can talk'); if (!await minute(this.mind, p)) throw new Error('The monthly limit for this provider is reached') }
  /** Opens the line and waits until the other side is ready. */
  link(ws: WebSocket, hello: () => void, each: (m: any) => void, set: (m: any) => boolean | Error) {
    this.ws = ws; return new Promise<void>((ok, no) => { const t = setTimeout(() => no(new Error('The company for this voice did not answer in time')), 8000);
      ws.on('open', hello); ws.on('message', (d: Buffer) => { let m: any; try { m = JSON.parse(d.toString()) } catch { return } if (!this.ready) { const r = set(m); if (r instanceof Error) { clearTimeout(t); no(r); return ws.close() } if (r) { this.ready = true; clearTimeout(t); this.start(); ok() } } if (!this.done) each(m) });
      ws.on('error', (e: Error) => { clearTimeout(t); if (this.ready) this.lost(e.message); else no(new Error('The company for this voice refused the connection')) }); ws.on('close', (_c: number, why: Buffer) => { clearTimeout(t); if (this.ready) this.lost(String(why || '')); else no(new Error(String(why || '').slice(0, 200) || 'The company for this voice refused the connection')) }) });
  }
  lost(why: string) { if (this.done) return; this.done = true; this.close(); void this.mind.broke('The voice service ended the connection' + (why ? `: ${why.slice(0, 200)}` : '')); this.on.broken('The voice service ended the connection') }
  start() { let n = 0; this.clock = setInterval(async () => { if (++n % 60 === 0 && !await minute(this.mind, this.p)) this.finish('The time for this call is over. Say so kindly, say goodbye and use end_call.'); if (this.mind.late) this.finish('The time for this call is over. Say what comes next, say goodbye and use end_call.');
    if (this.waits) { this.last = Date.now(); return } if (Date.now() - this.last > 10_000 && !this.out.size) { this.last = Date.now(); if (++this.hush > 2) this.end({ text: this.mind.w.bye, do: 'end' }); else this.say(this.mind.w.hello) } }, 1000) }
  finish(words: string) { if (this.bye || this.done) return; this.tell(words); this.bye = setTimeout(() => { if (!this.done) this.on.over() }, 30_000) }
  /** The last sentence, and then the end or the next person. */
  end(t: Turn) { this.ending = t; if (t.text) this.say(t.text); else this.then(t) }
  ending: Turn | null = null;
  put(b: Buffer, rate: number) { if (this.waits || this.done || RATE % rate) return; let u = this.ups.get(rate); if (!u) this.ups.set(rate, u = higher(RATE / rate)); this.last = Date.now(); this.out.put(u(numbers(b))) }
  key(k: string) { if (this.ready && !this.waits) { this.mind.wrote('them', `[pressed ${k}]`); this.tell(`The caller pressed the key ${k} on the phone.`) } }
  close() { if (this.clock) clearInterval(this.clock); if (this.bye) clearTimeout(this.bye); this.ws?.close(); void this.mind.note({ use: this.mind.use }) }
  override stop() { if (this.done) return; super.stop(); this.close() }
  resume(note: string) { this.waits = false; this.ending = null; this.last = Date.now(); this.tell(note) }
}

export class OpenAI extends Live {
  item = ''; from = 0; busy = false; next: object[] = []; wrote = '';
  async begin(first: boolean) {
    await this.open('openai'); const m = this.mind, b = await m.brief(), note = await noteModel(this.p), l = CODE(m.doc.voice.lang); m.use = { ...m.use, by: 'openai', model: this.model }; this.down = lower(2);
    await this.link(wire('wss://api.openai.com/v1/realtime?model=' + encodeURIComponent(this.model), { authorization: 'Bearer ' + this.p.use.secret.key }), () => this.send({ type: 'session.update', session: { type: 'realtime', model: this.model, output_modalities: ['audio'], instructions: b.words, tools: b.tools.map(t => ({ type: 'function', name: t.name, description: t.about, parameters: t.needs })), tool_choice: 'auto', audio: {
      input: { format: { type: 'audio/pcm', rate: 24000 }, turn_detection: { type: 'server_vad', create_response: true, interrupt_response: true }, ...(note ? { transcription: { model: note, ...(note === 'gpt-transcribe' ? { languages: [l] } : { language: l }) } } : {}) }, output: { format: { type: 'audio/pcm', rate: 24000 }, voice: m.doc.voice.name || 'marin' } } } }), x => this.got(x), x => x.type === 'error' ? new Error(String(x.error?.message || 'OpenAI refused this').slice(0, 300)) : x.type === 'session.updated');
    if (first) this.say(m.first);
  }
  /** Only one answer can be made at a time, so the next one waits for the end of the first. */
  make(response: object) { if (this.busy) { this.next.push(response); return } this.busy = true; this.send({ type: 'response.create', response }) }
  say(text: string) { this.make({ instructions: exact(text), tool_choice: 'none' }) }
  tell(text: string) { this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] } }); this.make({}) }
  hear(x: Int16Array | null) { if (!this.ready || this.waits || this.done) return; this.send({ type: 'input_audio_buffer.append', audio: bytes(this.down(x || new Int16Array(960))).toString('base64') }) }
  got(m: any) {
    if (m.type === 'response.output_audio.delta') { if (m.item_id !== this.item) { this.item = m.item_id; this.from = this.played + this.out.size } this.put(Buffer.from(m.delta, 'base64'), 24_000) }
    if (m.type === 'input_audio_buffer.speech_started') { this.last = Date.now(); this.hush = 0; if (this.out.size && this.item && !this.ending) { const ms = Math.max(0, Math.floor((this.played - this.from) / 48)); this.out.clear(); this.on.clear?.(); this.send({ type: 'conversation.item.truncate', item_id: this.item, content_index: 0, audio_end_ms: ms }); this.item = '' } }
    if (m.type === 'conversation.item.input_audio_transcription.completed') { this.last = Date.now(); this.mind.wrote('them', String(m.transcript || '')) }
    if (m.type === 'response.output_audio_transcript.done') this.mind.wrote('us', String(m.transcript || ''));
    if (m.type === 'response.created') this.busy = true;
    if (m.type === 'response.function_call_arguments.done') this.tools.push(m);
    if (m.type === 'response.done') { const u = m.response?.usage, s = this.mind.use; if (u) { s.in = (s.in || 0) + (u.input_tokens || 0); s.out = (s.out || 0) + (u.output_tokens || 0) } this.busy = false; const l = this.tools; this.tools = []; if (l.length) void this.work(l); else { if (this.ending && !this.next.length) this.then(this.ending); const n = this.next.shift(); if (n) this.make(n) } }
    if (m.type === 'error' && !/cancel|truncat|already has an active/i.test(m.error?.message || '')) console.error('OpenAI call:', String(m.error?.message || '').slice(0, 300));
  }
  tools: any[] = [];
  async work(l: any[]) { let t: Turn | null = null; for (const m of l) { let z: any = {}; try { z = JSON.parse(m.arguments || '{}') } catch {} const r = await this.mind.tool(m.name, z); t = r.turn || t; this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: m.call_id, output: r.says } }) } if (this.done) return; if (t) this.end(t); else this.make({}) }
}

export class Gemini extends Live {
  us = ''; them = '';
  async begin(first: boolean) {
    await this.open('gemini'); const m = this.mind, b = await m.brief(); m.use = { ...m.use, by: 'gemini', model: this.model }; this.down = lower(3);
    await this.link(wire('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' + encodeURIComponent(this.p.use.secret.key)), () => this.send({ setup: { model: 'models/' + this.model, generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: m.doc.voice.name || 'Kore' } } } }, systemInstruction: { parts: [{ text: b.words }] }, tools: [{ functionDeclarations: b.tools.map(t => ({ name: t.name, description: t.about, parametersJsonSchema: t.needs })) }], inputAudioTranscription: {}, outputAudioTranscription: {} } }), x => this.got(x), x => !!x.setupComplete);
    if (first) this.say(m.first);
  }
  say(text: string) { this.tell(exact(text)) }
  tell(text: string) { this.send({ realtimeInput: { text } }) }
  hear(x: Int16Array | null) { if (!this.ready || this.waits || this.done) return; this.send({ realtimeInput: { audio: { data: bytes(this.down(x || new Int16Array(960))).toString('base64'), mimeType: 'audio/pcm;rate=16000' } } }) }
  wrote() { if (this.them.trim()) this.mind.wrote('them', this.them); if (this.us.trim()) this.mind.wrote('us', this.us); this.us = this.them = '' }
  got(m: any) {
    const s = m.serverContent; if (s) {
      if (s.interrupted && !this.ending) { this.out.clear(); this.on.clear?.() } for (const p of s.modelTurn?.parts || []) if (p.inlineData?.data) this.put(Buffer.from(p.inlineData.data, 'base64'), Number(/rate=(\d+)/.exec(p.inlineData.mimeType || '')?.[1]) || 24_000);
      if (s.inputTranscription?.text) { this.last = Date.now(); this.hush = 0; if (this.us) this.wrote(); this.them += s.inputTranscription.text } if (s.outputTranscription?.text) this.us += s.outputTranscription.text; if (s.turnComplete || s.interrupted) { this.wrote(); if (this.ending && s.turnComplete) this.then(this.ending) }
    }
    const u = m.usageMetadata, k = this.mind.use; if (u) { k.in = Math.max(k.in || 0, u.promptTokenCount || 0); k.out = (k.out || 0) + (u.responseTokenCount || 0) } if (m.toolCall?.functionCalls?.length) void this.work(m.toolCall.functionCalls);
  }
  async work(l: any[]) { let t: Turn | null = null; const functionResponses: object[] = []; for (const f of l) { const r = await this.mind.tool(f.name, f.args); t = r.turn || t; functionResponses.push({ id: f.id, name: f.name, response: { output: t?.text ? `${r.says} ${exact(t.text)}` : r.says } }) } if (this.done) return; this.ending = t; this.send({ toolResponse: { functionResponses } }) }
}
