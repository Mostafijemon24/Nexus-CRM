// Answering machines. Twilio listens beside the call (asynchronous detection), so nobody waits in silence, and tells us a few seconds later who has picked up.
import { merge, values } from '../fill.ts';
import type { Q } from '../db.ts';
import { fail } from '../http.ts';
import { loginOf } from '../routes/channels.ts';
import type { At } from '../talk.ts';
import { settle } from '../talk/dialer.ts';
import { el, hookUrl, say } from '../twilio.ts';
import { later, log, type Hook } from './calls.ts';
import { hangup, instruct } from './phone.ts';
import { play, soundOf } from './settings.ts';

/** Twilio waits for the beep only when a message is left. Otherwise it answers sooner. */
export const modeOf = (l: { machine: string; voicemail: string; voicemail_sound: string | null }) => l.machine === 'off' ? null : l.machine === 'drop' && (l.voicemail || l.voicemail_sound) ? 'DetectMessageEnd' : 'Enable';
export const kindOf = (s = ''): 'Person' | 'Machine' | 'Fax' | 'Unknown' => s === 'human' ? 'Person' : s === 'fax' ? 'Fax' : s.startsWith('machine') ? 'Machine' : 'Unknown';
/** What goes to the phone of a person who is called from a list with one line. */
export async function machineOf(h: Hook, m: any): Promise<Record<string, string>> {
  const l = await h.q.one(`select l.id, l.machine, l.voicemail, l.voicemail_sound from call_items i join call_lists l on l.id = i.list_id where i.contact_id = $1 and i.user_id = $2 and i.status = 'Calling' order by i.locked_at desc limit 1`, [m.contact_id, m.user_id]) as any, mode = l && modeOf(l);
  return mode ? { machineDetection: mode, amdStatusCallback: hookUrl(h.c.hook, 'machine', { m: m.id, l: l.id }), amdStatusCallbackMethod: 'POST' } : {};
}
/** The recorded message of a list: its own sound, or its text with the words of this person. */
export const message = async (q: Q, at: At, l: any, contact: string) => l.voicemail_sound ? play(at, l.voicemail_sound) : l.voicemail ? say(merge(l.voicemail, await values(q, at, contact)), l.lang) : '';

/** What to do about answering machines, from the form of a list. */
export async function machineFrom(q: Q, b: any) { const m = ['off', 'go', 'hang', 'drop'].includes(b.machine) ? b.machine as string : 'off', sound = b.voicemail_sound ? await soundOf(q, b.voicemail_sound, 'voicemail_sound') : null; if (m === 'drop' && !sound && !String(b.voicemail || '').trim()) fail(400, 'Write the message or choose a sound', 'voicemail'); return { machine: m, voicemail_sound: sound } }

export async function heardMachine(h: Hook, call: (h: any) => Promise<any>): Promise<string> {
  const m = await call(h), x = m.ln, d = await h.q.one('select * from dial_calls where message_id = $1 for update', [m.id]), l = await h.q.one('select * from call_lists where id::text = $1', [h.z.l || '']), k = kindOf(h.b.AnsweredBy), leg = x?.cust || m.leg_id || h.b.CallSid; if (!d || !l || d.machine) return '';
  await h.q.all(`update dial_calls set machine = $2, result = case when $2 in ('Machine', 'Fax') and result = 'Abandoned' then 'Ended' else result end where id = $1`, [d.id, k]); if (k !== 'Machine' && k !== 'Fax') return ''; await log(h.q, h.at, m.id, 'machine');
  // The person of the team has already decided something else, or this was not the call that was put through.
  if (l.machine === 'go' || l.machine === 'off' || m.status !== 'In progress' || !leg || x?.help || x?.passing) return '';
  const words = l.machine === 'drop' && k === 'Machine' ? await message(h.q, h.at, l, m.contact_id) : '', t = loginOf(h.c), o = words ? 'Left voicemail' : 'No answer'; later(() => words ? instruct(t, leg, words, el('Hangup')) : hangup(t, leg));
  await h.q.all(`update messages set status = 'No answer', note = coalesce(nullif(note, ''), $2) where id = $1`, [m.id, words ? 'An answering machine took the call. Your message was left there.' : 'An answering machine took the call']);
  await h.q.all(`update dial_calls set dropped = $2, outcome = $3, result = case when round is null then result else 'Ended' end where id = $1`, [d.id, !!words, o]);
  const i = await h.q.one(`select id from call_items where list_id = $1 and message_id = $2 and status = 'Calling'`, [l.id, m.id]); if (i) { await settle(h.q, i.id, o); await h.q.all('select emit($1, $2, $3, $4, $5)', [h.at.agency, h.at.account, 'call_outcome', m.contact_id, JSON.stringify({ outcome: o, list: l.id, text: '' })]) } return '';
}
