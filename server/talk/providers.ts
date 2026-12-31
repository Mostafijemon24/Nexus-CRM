// Keys of outside companies for speech, voices and pictures. A key belongs to one account, or the agency shares its own with all of them.
import { service, connection, type Use } from '../connections.ts';
import { tx, type Q } from '../db.ts';
import { Fail } from '../http.ts';
import { good, out, why, OutError } from '../out.ts';
import type { At } from '../talk.ts';
import { barred, providerOf } from '../law/hipaa.ts';

const both = 'both' as const;
service('openai', { name: 'OpenAI', about: 'Answers and writes, writes down phone calls, makes pictures, and can talk on calls as the voice of your AI agent.', icon: 'sparkles', level: both, keys: [['key', 'API key', true, 'Made at platform.openai.com under API keys. It starts with sk-.']], check: async u => { good(await u.call('https://api.openai.com/v1/models', { headers: { authorization: 'Bearer ' + u.secret.key } }), 'OpenAI does not accept this key'); return { label: hint(u.secret.key) } } });
service('gemini', { name: 'Google Gemini', about: 'Answers and writes, makes pictures and films, reads aloud, and can talk on calls as the voice of your AI agent.', icon: 'sparkles', level: both, keys: [['key', 'API key', true, 'Made at aistudio.google.com under Get API key.']], check: async u => { good(await u.call('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers: { 'x-goog-api-key': u.secret.key } }), 'Google does not accept this key'); return { label: hint(u.secret.key) } } });
service('deepgram', { name: 'Deepgram', about: 'Writes down phone calls, with a separate line for each person.', icon: 'mic', level: both, keys: [['key', 'API key', true, 'Made at console.deepgram.com under API Keys.']], check: async u => { good(await u.call('https://api.deepgram.com/v1/projects', { headers: { authorization: 'Token ' + u.secret.key } }), 'Deepgram does not accept this key'); return { label: hint(u.secret.key) } } });
service('elevenlabs', { name: 'ElevenLabs', about: 'Natural voices for your call menus.', icon: 'volume-2', level: both, keys: [['key', 'API key', true, 'Made at elevenlabs.io under API keys. It needs the rights for text to speech and voices.']], check: async u => { good(await u.call('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': u.secret.key } }), 'ElevenLabs does not accept this key'); return { label: hint(u.secret.key) } } });
const hint = (k: string) => '…' + String(k).slice(-4);

/** What a monthly limit counts. */
export const UNIT: Record<string, string> = { openai: 'minutes and pictures', gemini: 'minutes and pictures', deepgram: 'minutes', elevenlabs: 'letters' };
export type Prov = { kind: string; use: Use; own: boolean };
/** The first of these companies for which there is a key: the account's own one before that of the agency. */
export async function provider(at: At, kinds: string[]): Promise<Prov | null> {
  for (const kind of kinds) { const u = await connection(at, kind); if (u) return { kind, use: u, own: true } } for (const kind of kinds) { const u = await connection({ agency: at.agency }, kind); if (!u?.config.shared) continue; const no = await tx({ scope: 'account', ...at }, q => barred(q, at.account, providerOf(kind))); if (no) throw new OutError(no); return { kind, use: u, own: false } } return null;
}
const month = () => new Date().toISOString().slice(0, 7);
export const usedNow = async (q: Q, kind: string) => Number((await q.one('select n::float8 as n from provider_use where kind = $1 and month = $2', [kind, month()]))?.n || 0);
/** Throws when the limit for this month would be passed. The use is written down first, so that two at once cannot pass it. give: take it back when it did not work. */
export async function spend(at: At, p: Prov, n: number) {
  const max = Number(p.use.config.limit) || 0, ok = await tx({ scope: 'account', ...at }, q => q.one(`insert into provider_use (agency_id, account_id, kind, month, n) select $1, $2, $3, $4, $5::numeric where $6::numeric = 0 or $5::numeric <= $6::numeric on conflict (account_id, kind, month) do update set n = provider_use.n + excluded.n where $6::numeric = 0 or provider_use.n + excluded.n <= $6::numeric returning id`, [at.agency, at.account, p.kind, month(), n, max]));
  if (!ok) throw new Fail(409, 'The monthly limit for this provider is reached'); return { give: () => tx({ scope: 'account', ...at }, q => q.all('update provider_use set n = greatest(0, n - $3::numeric) where kind = $1 and month = $2', [p.kind, month(), n])) };
}

export type Line = { who: 'us' | 'them'; x: string; s: number };
/** Turns the sound of a call into lines. Twilio records both people on their own channel: the first is the one who started this leg. */
export async function transcribe(at: At, p: Prov, sound: Buffer, o: { seconds: number; first: 'us' | 'them'; /** Both people are on one channel. */ mono?: boolean; /** mp3 when it is not said. */ type?: string }): Promise<Line[]> {
  const other = o.first === 'us' ? 'them' as const : 'us' as const, held = await spend(at, p, Math.max(1, Math.ceil(o.seconds / 60)));
  try {
    if (p.kind === 'deepgram') {
      const r = good(await out('https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&utterances=true&detect_language=true' + (o.mono ? '&diarize=true' : '&multichannel=true'), { headers: { authorization: 'Token ' + p.use.secret.key, 'content-type': o.type || 'audio/mpeg' }, body: sound, ms: 180_000 }), 'Deepgram could not read this recording');
      return (r.results?.utterances || []).map((u: any) => ({ who: o.mono ? Number(u.speaker) === 0 ? 'them' as const : 'us' as const : Number(u.channel) === 0 ? o.first : other, x: String(u.transcript || '').trim(), s: Math.round(Number(u.start) || 0) })).filter((l: Line) => l.x).sort((a: Line, b: Line) => a.s - b.s);
    }
    if (sound.length > 25e6) throw new OutError('This recording is too long for OpenAI. Use Deepgram for long calls.');
    const have = await models(p, 'openai'), model = ['gpt-4o-transcribe-diarize', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe', 'whisper-1'].find(m => have.includes(m)) || have.find(m => /transcri/.test(m)); if (!model) throw new OutError('This OpenAI account has no model for speech');
    const f = new FormData(), split = /diarize/.test(model); f.append('model', model); f.append('file', new Blob([new Uint8Array(sound)], { type: o.type || 'audio/mpeg' }), 'call.' + (o.type ? o.type.split('/')[1]!.replace('mp4', 'm4a') : 'mp3')); f.append('response_format', split ? 'diarized_json' : model === 'whisper-1' ? 'verbose_json' : 'json'); if (split) f.append('chunking_strategy', 'auto');
    const r = good(await out('https://api.openai.com/v1/audio/transcriptions', { headers: { authorization: 'Bearer ' + p.use.secret.key }, body: f, ms: 240_000 }), 'OpenAI could not read this recording'), one = r.segments?.[0]?.speaker;
    // Without channels nobody knows who speaks. The one who speaks first is taken as the person who was called or who answered.
    return r.segments?.length ? r.segments.map((x: any) => ({ who: one === undefined || x.speaker === one ? other : o.first, x: String(x.text || '').trim(), s: Math.round(Number(x.start) || 0) })).filter((l: Line) => l.x) : String(r.text || '').trim() ? [{ who: other, x: String(r.text).trim(), s: 0 }] : [];
  } catch (e) { await held.give(); throw e }
}
export async function models(p: Prov, kind: 'openai' | 'gemini'): Promise<string[]> {
  return kind === 'openai' ? (good(await out('https://api.openai.com/v1/models', { headers: { authorization: 'Bearer ' + p.use.secret.key } }), 'OpenAI does not accept this key').data || []).map((m: any) => String(m.id)) : (good(await out('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': p.use.secret.key } }), 'Google does not accept this key').models || []).map((m: any) => String(m.name).replace(/^models\//, ''));
}
const newest = (l: string[]) => l.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
/** A picture from words. */
export async function picture(at: At, p: Prov, words: string, size: 'square' | 'wide' | 'tall'): Promise<Buffer> {
  const held = await spend(at, p, 1); try {
    if (p.kind === 'gemini') {
      const l = (await models(p, 'gemini')).filter(m => /image/.test(m) && /^gemini/.test(m)), model = newest(l.filter(m => /flash/.test(m))) || newest(l); if (!model) throw new OutError('This Google account has no model for pictures');
      const r = good(await out(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { headers: { 'x-goog-api-key': p.use.secret.key }, json: { contents: [{ parts: [{ text: `${words}\n\nFormat: ${{ square: 'square, 1:1', wide: 'landscape, 3:2', tall: 'portrait, 2:3' }[size]}.` }] }] }, ms: 180_000 }), 'Google could not make this picture'), d = r.candidates?.[0]?.content?.parts?.find((x: any) => x.inlineData?.data)?.inlineData.data; if (!d) throw new OutError('Google declined to make this picture'); return Buffer.from(d, 'base64');
    }
    const model = newest((await models(p, 'openai')).filter(m => /^gpt-image/.test(m) && !/mini/.test(m))) || newest((await models(p, 'openai')).filter(m => /^gpt-image/.test(m))); if (!model) throw new OutError('This OpenAI account has no model for pictures');
    const r = good(await out('https://api.openai.com/v1/images/generations', { headers: { authorization: 'Bearer ' + p.use.secret.key }, json: { model, prompt: words, n: 1, size: { square: '1024x1024', wide: '1536x1024', tall: '1024x1536' }[size] }, ms: 240_000 }), 'OpenAI could not make this picture'); if (!r.data?.[0]?.b64_json) throw new OutError('OpenAI declined to make this picture'); return Buffer.from(r.data[0].b64_json, 'base64');
  } catch (e) { await held.give(); throw e }
}
export const voices = async (p: Prov) => (good(await out('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': p.use.secret.key } }), 'ElevenLabs does not accept this key').voices || []).map((v: any) => ({ id: String(v.voice_id), name: String(v.name) })).slice(0, 200) as { id: string; name: string }[];
export async function speech(at: At, p: Prov, voice: string, text: string): Promise<Buffer> {
  const held = await spend(at, p, text.length), r = await out('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(voice), { headers: { 'xi-api-key': p.use.secret.key, accept: 'audio/mpeg' }, json: { text, model_id: 'eleven_multilingual_v2' }, ms: 60_000 }).catch(async e => { await held.give(); throw e }); if (!r.ok) { await held.give(); throw new OutError(r.json?.detail?.message || why(r, 'ElevenLabs could not read this text'), r.status) } return r.data;
}
