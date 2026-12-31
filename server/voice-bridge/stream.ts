// Ordinary phone calls of Twilio for AI that hears and speaks by itself. Messages after Twilio's own samples (twilio/media-streams, twilio-samples/speech-assistant-openai-realtime-api-node): connected, start, media, dtmf, stop; back: media and clear. Sound: µ-law, 8,000 a second.
import type { WebSocket } from 'ws';
import { same, sha } from '../crypto.ts';
import { tx } from '../db.ts';
import type { Brain } from './brain.ts';
import { Mind } from './mind.ts';
import { brainFor, more, SYS } from './room.ts';
import { fromLine, higher, Line, lower, toLine } from './sound.ts';

export const calls = new Set<object>();
export function phone(w: WebSocket) {
  let sid = '', brain: Brain | null = null, mind: Mind | null = null, gone = false, begun = false, /** a little sound is kept in hand, because pieces come unevenly */ flows = false; const inn = new Line(), up = higher(6), down = lower(6), send = (o: object) => { if (w.readyState === 1) w.send(JSON.stringify({ ...o, streamSid: sid })) }, late = setTimeout(() => w.close(1008), 8000);
  const me = { tick() { if (!brain || gone) return; flows ||= inn.size >= 480; const x = flows ? inn.take(160, true) : null; if (!x) flows = false; brain.hear(x && up(x)); if (inn.size > 1600) inn.take(inn.size - 480); const y = brain?.speak(); if (y) send({ event: 'media', media: { payload: toLine(down(y)).toString('base64') } }) } };
  /** The talk says what comes next; then the line closes and Twilio asks our program. */
  const next = async (what: string) => { if (gone) return; brain?.stop(); await mind?.line; await mind?.note({ next: what }); setTimeout(() => w.close(1000), what === 'fallback' ? 0 : 400) };
  calls.add(me); more.add(me);
  const shut = () => { if (gone) return; gone = true; clearTimeout(late); brain?.stop(); calls.delete(me); more.delete(me) }; w.on('close', shut); w.on('error', shut);
  w.on('message', async (d: Buffer) => {
    let m: any; try { m = JSON.parse(d.toString()) } catch { return } if (m.event === 'media' && brain) return inn.put(fromLine(Buffer.from(String(m.media?.payload || ''), 'base64'))); if (m.event === 'dtmf') return brain?.key(String(m.dtmf?.digit || '')); if (m.event === 'stop') return w.close(1000);
    if (m.event !== 'start' || begun) return; begun = true; sid = String(m.start?.streamSid || m.streamSid || ''); clearTimeout(late);
    // The ticket works once. Without it nobody gets in, whatever they know about the address.
    const [id, ticket] = String(m.start?.customParameters?.token || '').split('.'), t = /^[0-9a-f-]{36}$/.test(id || '') && ticket ? await tx(SYS, async q => { const t = await q.one(`select id, agency_id, account_id, data from ai_talks where id = $1 and status = 'On' and channel = 'Call' and data->>'ticket' is not null and created_at > now() - interval '10 minutes' for update`, [id]); if (!t || !same(Buffer.from(t.data.ticket, 'hex'), sha(ticket))) return null; await q.all(`update ai_talks set data = data - 'ticket' where id = $1`, [id]); return t }).catch(() => null) : null; if (!t || gone) return w.close(1008);
    mind = await Mind.open({ agency: t.agency_id, account: t.account_id }, t.id); if (!mind || gone) return w.close(1008); brain = brainFor(mind, { pass: () => void next('transfer'), over: () => void next('end'), broken: () => void next('fallback'), clear: () => send({ event: 'clear' }) }); try { await brain.begin(true); await mind.note({ started: true }) } catch (e: any) { console.error('call agent:', e.message); await next('fallback') }
  });
}
