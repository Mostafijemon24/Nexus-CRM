// What an account wants for its phone calls: who may pause a recording, and what people hear while they wait.
import type { FastifyInstance } from 'fastify';
import { baseHost, urlFor } from '../config.ts';
import { sign, unsign } from '../crypto.ts';
import { at as atOf } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, isId, oneOf, text } from '../http.ts';
import type { At } from '../talk.ts';
import { VOICE } from '../talk/menus.ts';
import { el, plain, say, twiml } from '../twilio.ts';

const WHO = ['all', 'admins', 'off'] as const, HOLD = ['tune', 'own', 'text'] as const;
export const FIRST = { pause: 'all' as (typeof WHO)[number], start: 'admins' as (typeof WHO)[number], remind: 2, gap: 'silence' as 'silence' | 'skip', hold: 'tune' as (typeof HOLD)[number], words: 'Thank you for waiting. We will be with you in a moment.', lang: 'en-US' };
export type Conf = typeof FIRST & { sound: string | null };
export const conf = async (q: Q): Promise<Conf> => { const r = await q.one('select data, hold_sound from line_settings'); return { ...FIRST, ...r?.data, sound: r?.hold_sound || null } };
export const allowed = (who: string, admin: boolean) => who === 'all' || (who === 'admins' && admin);

/** What can be chosen: the sounds of the media storage that Twilio can play. */
export const sounds = (q: Q) => q.all(`select id, name from media_files where type in ('audio/mpeg', 'audio/wav') and size <= 8000000 order by lower(name) limit 300`);
/** A sound of the media storage that Twilio can play. Twilio plays MP3 and WAV. */
export async function soundOf(q: Q, v: unknown, field = 'sound') { const f = isId(v) ? await q.one('select id, type, size from media_files where id = $1', [v]) : null; if (!f) return fail(400, 'Choose a sound', field); if (!/^audio\/(mpeg|wav)$/.test(f.type)) fail(400, 'Use an MP3 or WAV sound', field); if (Number(f.size) > 8e6) fail(400, 'Use a sound of up to 8 MB', field); return f.id as string }
export const tuneUrl = (at: At, sound: string | null) => `${urlFor(baseHost!)}/hooks/tune/${sign({ k: 'tune', g: at.agency, c: at.account, f: sound || '' }, 2 * 86400_000)}`;
export const play = (at: At, sound: string | null, times = 1) => el('Play', { loop: times }, plain(tuneUrl(at, sound)));
/** What somebody hears on hold. again: the address of this text, so that it starts over. */
export async function waiting(q: Q, at: At, again: string) {
  const c = await conf(q); if (c.hold === 'own' && c.sound && await q.one('select 1 from media_files where id = $1', [c.sound])) return twiml(play(at, c.sound, 0));
  if (c.hold === 'text' && c.words) return twiml(say(c.words, c.lang), play(at, null), el('Redirect', { method: 'POST' }, plain(again))); return twiml(play(at, null, 0));
}

let tune: Buffer | null = null;
/** The music that comes with the program: a calm row of chords, made here, so that nobody has rights in it. 8,000 samples in a second, because a phone carries no more. */
export function melody() {
  if (tune) return tune; const R = 8000, beat = .5, chords = [[261.63, 329.63, 392, 493.88], [220, 261.63, 329.63, 392], [174.61, 220, 261.63, 329.63], [196, 246.94, 293.66, 392]], order = [0, 1, 2, 3, 2, 1, 2, 1], n = Math.round(chords.length * 2 * order.length * beat * R), mix = new Float64Array(n);
  const tone = (f: number, from: number, long: number, loud: number) => { const a = Math.round(from * R), z = Math.round(long * R); for (let i = 0; i < z; i++) { const t = i / R, up = Math.min(1, t / .02), down = Math.exp(-t * 3 / long) * Math.min(1, (z - i) / (R * .05)); mix[(a + i) % n]! += loud * up * down * (Math.sin(2 * Math.PI * f * t) + .25 * Math.sin(4 * Math.PI * f * t)) } };
  for (let c = 0; c < chords.length * 2; c++) { const l = chords[c % chords.length]!, t = c * order.length * beat; tone(l[0]! / 2, t, order.length * beat, .22); order.forEach((k, i) => tone(l[k]! * (c > 3 && i % 4 === 3 ? 2 : 1), t + i * beat, 1.6, .16)) }
  const b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(R, 24); b.writeUInt32LE(R * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  let top = 0; for (const x of mix) top = Math.max(top, Math.abs(x)); mix.forEach((x, i) => b.writeInt16LE(Math.round(x / top * 15000), 44 + i * 2)); return tune = b;
}

export async function settingRoutes(app: FastifyInstance) {
  const K = '/api/accounts/:acc/line/settings';
  app.get(K, async r => { const c = await account(r, 'admin'); return await tx(c.scope, async q => { const s = await conf(q); return { ...s, tune: tuneUrl(atOf(c), null).replace(/^https?:\/\/[^/]+/, ''), sound_name: s.sound ? (await q.one('select name from media_files where id = $1', [s.sound]))?.name : null, voices: VOICE, sounds: await sounds(q) } }) });
  app.put(K, async r => {
    const c = await account(r, 'admin'), b = r.body as any, hold = oneOf(b?.hold, HOLD, 'what people hear'); await tx(c.scope, async q => {
      const d = { pause: oneOf(b.pause, WHO, 'who may do this'), start: oneOf(b.start, WHO, 'who may do this'), remind: Math.min(60, Math.max(0, Math.round(Number(b.remind)) || 0)), gap: b.gap === 'skip' ? 'skip' : 'silence', hold, words: hold === 'text' ? text(b.words, 'what people hear', 600, 1, 'words') : String(b.words || FIRST.words).slice(0, 600), lang: VOICE[b.lang] ? b.lang : 'en-US' }, sound = hold === 'own' ? await soundOf(q, b.sound) : null;
      await q.all('insert into line_settings (account_id, agency_id, data, hold_sound) values ($1, $2, $3, $4) on conflict (account_id) do update set data = excluded.data, hold_sound = coalesce(excluded.hold_sound, line_settings.hold_sound), updated_at = now()', [c.account.id, c.agency.id, d, sound]); await audit(q, r, c.me, 'Changed the settings for calls', '', atOf(c));
    }); return {};
  });
  /** Twilio fetches the music here, with a link that stops working after two days. */
  app.get('/hooks/tune/:token', async (r, p) => {
    const t = unsign((r.params as any).token); if (t?.k !== 'tune') return fail(404, 'Not found'); p.header('cache-control', 'public, max-age=86400').header('x-content-type-options', 'nosniff'); if (!t.f) return p.type('audio/wav').send(melody());
    const f = await tx({ scope: 'account', agency: t.g, account: t.c }, q => q.one('select type, data from media_files where id = $1 and data is not null', [t.f])); if (!f || !/^audio\//.test(f.type)) return p.type('audio/wav').send(melody()); return p.type(f.type).send(f.data);
  });
}
