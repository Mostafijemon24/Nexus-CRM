// One end of a call that speaks WebRTC: Meta, or the browser of somebody in the team. After wa__calling_reference and the SDP part of Meta's documentation:
// Meta is ICE-lite and never starts, so we send the checks; Opus with 48 kHz and 20 ms; one voice; keys of the phone come as RTP events.
import { createDecoder, createEncoder, Application } from 'libopus-wasm';
import { MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, RtpHeader, RtpPacket, type RTCRtpTransceiver } from 'werift';
import { voice } from './set.ts';
import { FRAME, Line, SILENT } from './sound.ts';

const NONE = Buffer.alloc(0), KEYS = '0123456789*#ABCD', AHEAD = 3, MOST = 12;
export class Leg {
  pc: RTCPeerConnection; way!: RTCRtpTransceiver; track = new MediaStreamTrack({ kind: 'audio' }); enc: Awaited<ReturnType<typeof createEncoder>> | null = null; dec: Awaited<ReturnType<typeof createDecoder>> | null = null; ready: Promise<void>;
  wait = new Map<number, Buffer>(); next = -1; play = false; heard = new Line(); seq = Math.random() * 60000 | 0; time = Math.random() * 2 ** 31 >>> 0; keys: { ts: number; ev: number } | null = null; pts: number[] = []; opus = 111; dtmf = { pt: 0, rate: 8000 };
  /** Nothing is sent before the other side has really taken the call. */
  open = false; closed = false; got = 0; lost = 0; late = 0; line = Promise.resolve();
  onKey: (k: string) => void = () => {}; onGone: () => void = () => {}; onUp: () => void = () => {};
  /** When both sides had described themselves. 0: not yet, or the line stands. */
  since = 0;
  /** The library does not always say that a line never came about, so we look by ourselves. */
  never() { return this.since > 0 && Date.now() - this.since > 20_000 }
  constructor() {
    this.pc = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false, iceUseIpv6: voice.v6, iceUseTcp: false, icePortRange: voice.ports, bundlePolicy: 'max-bundle', iceNomination: 'regular', iceNominationDelayMs: 0, ...(voice.bind ? { iceInterfaceAddresses: { udp4: voice.bind } } : {}), ...(voice.ip ? { iceAdditionalHostAddresses: [voice.ip] } : {}),
      codecs: { audio: [new RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2, payloadType: 111, parameters: 'minptime=10;useinbandfec=1' }), new RTCRtpCodecParameters({ mimeType: 'audio/telephone-event', clockRate: 8000, channels: 1, payloadType: 126, parameters: '0-16' })] } });
    this.pc.connectionStateChange.subscribe(s => { if (s === 'connected') { this.since = 0; this.onUp() } if ((s === 'failed' || s === 'closed') && !this.closed) this.onGone() });
    this.pc.onTrack.subscribe(t => { t.onReceiveRtp.subscribe(p => this.come(p)) });
    this.ready = Promise.all([createEncoder({ channels: 1, sampleRate: 48000, application: Application.Voip, bitrate: 32_000, complexity: 5, fec: true, packetLossPercent: 5 }), createDecoder({ channels: 1, sampleRate: 48000 })]).then(([e, d]) => { if (this.closed) { e.free(); d.free(); return } this.enc = e; this.dec = d });
  }
  get up() { return this.pc.connectionState === 'connected' }
  /** They describe themselves first, we answer. */
  async answer(sdp: string) { await this.pc.setRemoteDescription({ type: 'offer', sdp }); this.way = this.pc.getTransceivers()[0]!; this.way.setDirection('sendrecv'); await this.way.sender.replaceTrack(this.track); await this.pc.setLocalDescription(await this.pc.createAnswer()); this.read(); await this.ready; return this.words() }
  async offer() { this.way = this.pc.addTransceiver(this.track, { direction: 'sendrecv' }); await this.pc.setLocalDescription(await this.pc.createOffer()); await this.ready; return this.words() }
  async take(sdp: string) { await this.pc.setRemoteDescription({ type: 'answer', sdp }); this.read() }
  words() { return this.pc.localDescription!.sdp }
  /** Which numbers both sides use for Opus and for keys. */
  read() { if (!this.up) this.since = Date.now(); const l = this.way.codecs, k = l.find(c => /telephone-event/i.test(c.mimeType) && c.clockRate === 8000) || l.find(c => /telephone-event/i.test(c.mimeType)); this.opus = l.find(c => /opus/i.test(c.mimeType))?.payloadType ?? 111; this.dtmf = { pt: k?.payloadType || 0, rate: k?.clockRate || 8000 }; this.pts = l.filter(c => /telephone-event/i.test(c.mimeType)).map(c => c.payloadType) }
  come(p: RtpPacket) {
    const h = p.header, d = p.payload; if (!d.length || this.closed) return; if (this.pts.includes(h.payloadType)) { if (this.play) this.wait.set(h.sequenceNumber, NONE); if (d.length >= 4 && this.keys?.ts !== h.timestamp) { this.keys = { ts: h.timestamp, ev: d[0]! }; const k = KEYS[d[0]!]; if (k) this.onKey(k) } return } if (h.payloadType !== this.opus) return;
    this.got++; if (this.next >= 0) { const far = h.sequenceNumber - this.next << 16 >> 16; if (far < 0 && far > -200) { this.late++; return } if (Math.abs(far) > 200) { this.wait.clear(); this.next = -1; this.play = false } } this.wait.set(h.sequenceNumber, d);
    if (this.next < 0 || !this.play) { const s = [...this.wait.keys()]; this.next = s.reduce((a, b) => (b - a << 16 >> 16) < 0 ? b : a) } if (!this.play && this.wait.size >= AHEAD) this.play = true;
  }
  /** What this person said in the next 20 ms, or null. A lost piece is filled in from the one after it. */
  hear(): Int16Array | null {
    if (!this.dec) return null; for (let k = 0; this.play && this.heard.size < FRAME && k < 4; k++) {
      while (this.wait.size > MOST) { this.wait.delete(this.next); this.next = this.next + 1 & 65535 }
      const d = this.wait.get(this.next), after = this.wait.get(this.next + 1 & 65535); try { if (d && !d.length) { k-- } else if (d) this.heard.put(this.dec.decode(d).slice()); else if (after?.length) { this.lost++; this.heard.put(this.dec.decode(after, { decodeFec: true, frameSize: FRAME }).slice()) } else if (this.wait.size) { this.lost++; this.heard.put(this.dec.decodePacketLoss(FRAME).slice()) } else { this.play = false; break } } catch { this.lost++ } this.wait.delete(this.next); this.next = this.next + 1 & 65535;
    } return this.heard.take();
  }
  say(x: Int16Array | null) {
    this.time = this.time + FRAME >>> 0; if (!this.open || !this.enc || this.closed || !this.up) return; const d = this.enc.encode(x || SILENT);
    this.send(this.opus, Buffer.from(d), this.time, false);
  }
  send(payloadType: number, d: Buffer, timestamp: number, marker: boolean) {
    this.seq = this.seq + 1 & 65535; const p = new RtpPacket(new RtpHeader({ payloadType, sequenceNumber: this.seq, timestamp, marker, ssrc: this.way.sender.ssrc }), d);
    // The library writes the number of the first codec on every packet, so keys go straight to the encrypted line.
    if (payloadType === this.opus) try { this.track.writeRtp(p) } catch {} else this.way.sender.dtlsTransport?.sendRtp(d, p.header).catch(() => {});
  }
  /** A key of the phone, after RFC 4733: 160 ms, the end three times. */
  key(k: string) {
    const ev = KEYS.indexOf(k); if (ev < 0 || !this.dtmf.pt || !this.open) return; this.line = this.line.then(async () => { const ts = this.time, u = this.dtmf.rate / 50; for (let i = 1; i <= 10 && !this.closed; i++) { const end = i > 7, n = Math.min(i, 8) * u, b = Buffer.from([ev, (end ? 128 : 0) | 10, n >> 8, n & 255]); this.send(this.dtmf.pt, b, ts, i === 1); if (!end) await new Promise(r => setTimeout(r, 20)) } await new Promise(r => setTimeout(r, 60)) });
  }
  close() { if (this.closed) return; this.closed = true; this.enc?.free(); this.dec?.free(); this.enc = this.dec = null; this.wait.clear(); this.pc.close().catch(() => {}) }
}
