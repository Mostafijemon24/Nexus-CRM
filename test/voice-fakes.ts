// The other ends of a call for tests: a phone with real WebRTC (as Meta, or as a browser), and pretend companies for speech. People and machines "speak" in tones, so a test can hear who it was.
import { WebSocketServer, type WebSocket } from 'ws';
import { createDecoder, createEncoder, Application } from 'libopus-wasm';
import { MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, RtpHeader, RtpPacket } from 'werift';
import { numbers, unwav } from '../server/voice-bridge/sound.ts';
import type { outFake } from './fakes.ts';

export const tone = (hz: number, ms: number, rate = 48_000, loud = 9000) => Int16Array.from({ length: Math.round(rate * ms / 1000) }, (_, i) => loud * Math.sin(2 * Math.PI * hz * i / rate));
/** The tone in a piece of sound, or 0 when it is quiet. */
export function pitch(x: Int16Array, rate = 48_000) { let up = 0, first = -1, last = 0, e = 0; for (let i = 1; i < x.length; i++) { e += x[i]! * x[i]!; if (x[i - 1]! < 0 && x[i]! >= 0) { if (first < 0) first = i; else up++; last = i } } return Math.sqrt(e / x.length) < 200 || !up ? 0 : up * rate / (last - first) }
const near = (a: number, b: number) => Math.abs(a - b) < b * .05;

/** lite: like Meta, it never sends the first check. */
export class Phone {
  pc: RTCPeerConnection; track = new MediaStreamTrack({ kind: 'audio' }); enc: any; dec: any; plays: Int16Array[] = []; ear: Int16Array[] = []; keys: number[] = []; on = true; got = 0; clock: NodeJS.Timeout | null = null; seq = 1; ts = 0; ready: Promise<unknown>;
  static all: Phone[] = [];
  constructor(lite = false) {
    Phone.all.push(this);
    this.pc = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false, iceUseIpv6: false, iceLite: lite, iceInterfaceAddresses: { udp4: process.env.PHONE_IP || '127.0.0.1' }, codecs: { audio: [new RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2, payloadType: 111 }), new RTCRtpCodecParameters({ mimeType: 'audio/telephone-event', clockRate: 8000, channels: 1, payloadType: 126 })] } });
    this.ready = Promise.all([createEncoder({ channels: 1, sampleRate: 48000, application: Application.Voip }), createDecoder({ channels: 1, sampleRate: 48000 })]).then(([e, d]) => { this.enc = e; this.dec = d });
    this.pc.onTrack.subscribe(t => { t.onReceiveRtp.subscribe(p => { if (p.header.payloadType === 126) { if (p.header.marker) this.keys.push(p.payload[0]!); return } this.got++; if (this.dec && this.on) { this.ear.push(this.dec.decode(p.payload).slice()); if (this.ear.length > 1500) this.ear.shift() } }) });
  }
  async offer() { this.pc.addTransceiver(this.track, { direction: 'sendrecv' }); await this.pc.setLocalDescription(await this.pc.createOffer()); return this.pc.localDescription!.sdp }
  async answer(sdp: string) { await this.pc.setRemoteDescription({ type: 'offer', sdp }); const w = this.pc.getTransceivers()[0]!; w.setDirection('sendrecv'); await w.sender.replaceTrack(this.track); await this.pc.setLocalDescription(await this.pc.createAnswer()); return this.pc.localDescription!.sdp }
  async take(sdp: string) { await this.pc.setRemoteDescription({ type: 'answer', sdp }) }
  /** Sends sound without a break, like a real microphone. */
  async start() { await this.ready; let next = Date.now(); this.clock = setInterval(() => { while (next <= Date.now()) { next += 20; const x = this.plays.shift() || new Int16Array(960); this.ts += 960; this.track.writeRtp(new RtpPacket(new RtpHeader({ payloadType: 111, sequenceNumber: this.seq = this.seq + 1 & 65535, timestamp: this.ts, ssrc: 1 }), Buffer.from(this.enc.encode(x)))) } }, 5); return this }
  say(hz: number, ms: number) { const x = tone(hz, ms); for (let i = 0; i + 960 <= x.length; i += 960) this.plays.push(x.subarray(i, i + 960)) }
  key(k: number) { const s = this.pc.getTransceivers()[0]!.sender; for (let i = 0; i < 4; i++) void s.dtlsTransport.sendRtp(Buffer.from([k, i > 1 ? 138 : 10, 0, 160 * (i + 1)]), new RtpHeader({ payloadType: 126, sequenceNumber: this.seq = this.seq + 1 & 65535, timestamp: this.ts, marker: !i, ssrc: s.ssrc })) }
  /** The tone of the last 200 milliseconds. */
  hears() { const l = this.ear.slice(-10); if (l.length < 10) return 0; const x = new Int16Array(l.length * 960); l.forEach((p, i) => x.set(p, i * 960)); return pitch(x) }
  async until(hz: number | null, ms = 6000) { const end = Date.now() + ms; while (Date.now() < end) { const h = this.hears(); if (hz === null ? h === 0 : near(h, hz)) return Date.now(); await new Promise(r => setTimeout(r, 15)) } throw new Error(`Did not hear ${hz}, but ${this.hears()}`) }
  close() { if (this.clock) clearInterval(this.clock); this.clock = null; this.pc.close().catch(() => {}); this.on = false }
}

/** Tones that callers use, and what they mean. */
export const SAID: Record<number, string> = { 300: 'I want to book a visit', 500: 'Please connect me with a person', 700: 'What do you charge?', 900: 'Goodbye' };
const meaning = (x: Int16Array, rate: number) => { const h = pitch(x.subarray(x.length * .3 | 0, x.length * .6 | 0), rate), k = Object.keys(SAID).find(k => near(h, Number(k))); return k ? SAID[Number(k)]! : '' };
/** Deepgram writes down and reads aloud: every sentence is a tone of 1200 Hz, 40 ms for each letter. */
export function speechFake(F: Awaited<ReturnType<typeof outFake>>) {
  const s = { heard: [] as string[], spoken: [] as string[], asks: [] as any[], bad: false, hz: 1200, each: 40 };
  F.answer(/^POST api\.deepgram\.com\/v1\/listen$/, a => { s.asks.push(Object.fromEntries(a.query)); return { status: 500, json: {} } }); F.answer(/^POST api\.deepgram\.com\/v1\/speak$/, a => { if (s.bad) return { status: 402, json: { err_msg: 'Not enough credit' } }; s.asks.push(Object.fromEntries(a.query)); s.spoken.push(a.body.text); return { data: Buffer.from(tone(s.hz, Math.min(6000, a.body.text.length * s.each), 24_000).buffer), type: 'audio/l16' } });
  // outFake gives bodies as text, which would break sound, so this one listens before it.
  const old = F.server.listeners('request')[0] as any; F.server.removeAllListeners('request'); F.server.on('request', (r: any, w: any) => { if (!String(r.url).startsWith('/api.deepgram.com/v1/listen')) return old(r, w); const l: Buffer[] = []; r.on('data', (d: Buffer) => l.push(d)); r.on('end', () => { s.asks.push(Object.fromEntries(new URL(r.url, 'http://x').searchParams)); const v = unwav(Buffer.concat(l)), t = v ? meaning(v.pcm, v.rate) : ''; s.heard.push(t); w.writeHead(200, { 'content-type': 'application/json' }); w.end(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: t }] }] } })) }) }); return s;
}
/** AI that talks by itself. It answers with a tone of 1600 Hz and calls the tools it is told to. */
export function liveFake(F: Awaited<ReturnType<typeof outFake>>) {
  const s = { ws: [] as WebSocket[], got: [] as any[], heads: [] as any[], urls: [] as string[], no: '', tool: {} as Record<string, [string, object]>, hz: 1600, bad: 0 }, W = new WebSocketServer({ noServer: true });
  F.server.on('upgrade', (r, sock, head) => W.handleUpgrade(r, sock, head, w => { s.ws.push(w); s.heads.push(r.headers); s.urls.push(r.url!); /openai/.test(r.url!) ? openai(w) : gemini(w) }));
  /** Finds words in the sound that streams in. */
  const listener = (rate: number, begin: () => void, end: (t: string) => void) => { let buf: Int16Array[] = [], on = false, quiet = 0; return (x: Int16Array) => { const l = pitch(x, rate) > 0; if (l) { quiet = 0; if (!on) { on = true; buf = []; begin() } } if (on) { buf.push(x); if (!l && ++quiet > 15) { on = false; const a = new Int16Array(buf.reduce((n, b) => n + b.length, 0)); let k = 0; for (const b of buf) { a.set(b, k); k += b.length } end(meaning(a.subarray(0, a.length - 15 * x.length), rate)) } } } }, sound = (ms: number) => Buffer.from(tone(s.hz, ms, 24_000).buffer);
  function openai(w: WebSocket) {
    const go = (o: object) => { if (w.readyState === 1) w.send(JSON.stringify(o)) }; let n = 0, active = false; const speak = (text: string) => { active = true; const item_id = 'item_' + ++n; go({ type: 'response.created' }); for (let i = 0; i < 10; i++) go({ type: 'response.output_audio.delta', item_id, delta: sound(200).toString('base64') }); go({ type: 'response.output_audio_transcript.done', item_id, transcript: text }); active = false; go({ type: 'response.done', response: { usage: { input_tokens: 100, output_tokens: 50 } } }) };
    const ear = listener(24_000, () => go({ type: 'input_audio_buffer.speech_started', audio_start_ms: 0, item_id: 'u' + ++n }), t => { go({ type: 'conversation.item.input_audio_transcription.completed', transcript: t }); const f = s.tool[t]; if (f) { go({ type: 'response.created' }); go({ type: 'response.function_call_arguments.done', call_id: 'call_' + ++n, name: f[0], arguments: JSON.stringify(f[1]) }); go({ type: 'response.done', response: {} }) } else speak('An answer to: ' + t) });
    w.on('message', (d: Buffer) => { const m = JSON.parse(d.toString()); if (m.type === 'input_audio_buffer.append') return ear(numbers(Buffer.from(m.audio, 'base64'))); s.got.push(m); if (m.type === 'session.update') go(s.no ? { type: 'error', error: { message: s.no } } : { type: 'session.updated', session: {} }); if (m.type === 'response.create') { if (active) return go({ type: 'error', error: { message: 'Conversation already has an active response' } }); speak(/: "(.*)"$/s.exec(m.response?.instructions || '')?.[1] || 'Go on.') } }); go({ type: 'session.created' });
  }
  function gemini(w: WebSocket) {
    const go = (o: object) => w.readyState === 1 && w.send(Buffer.from(JSON.stringify(o))), speak = (text: string) => { for (let i = 0; i < 10; i++) go({ serverContent: { modelTurn: { parts: [{ inlineData: { data: sound(200).toString('base64'), mimeType: 'audio/pcm;rate=24000' } }] } } }); go({ serverContent: { outputTranscription: { text } } }); go({ serverContent: { turnComplete: true }, usageMetadata: { promptTokenCount: 80, responseTokenCount: 20 } }) };
    const ear = listener(16_000, () => go({ serverContent: { interrupted: true } }), t => { go({ serverContent: { inputTranscription: { text: t } } }); const f = s.tool[t]; if (f) go({ toolCall: { functionCalls: [{ id: 'f1', name: f[0], args: f[1] }] } }); else speak('An answer to: ' + t) });
    w.on('message', (d: Buffer) => { const m = JSON.parse(d.toString()); if (m.realtimeInput?.audio) { if (m.realtimeInput.audio.mimeType !== 'audio/pcm;rate=16000') s.bad++; return ear(numbers(Buffer.from(m.realtimeInput.audio.data, 'base64'))) } s.got.push(m); if (m.setup) go({ setupComplete: {} }); if (m.realtimeInput?.text) speak(m.realtimeInput.text); if (m.toolResponse) speak('Done.') });
  }
  return Object.assign(s, { close: () => { for (const w of s.ws) w.terminate(); W.close() } });
}
