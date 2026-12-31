// Speech for calls that run through our own sound service: words from sound, sound from words, and which company does it. Addresses and fields come from the official libraries of these companies:
// @deepgram/sdk 5.24, openai 7.83 with openai/openai-openapi, @google/genai 3.12 with Google's own description of the API, @elevenlabs/elevenlabs-js 2.86.
import { good, out, OutError } from '../out.ts';
import type { At } from '../talk.ts';
import { models, provider, spend, voices, type Prov } from '../talk/providers.ts';
import { numbers, unwav, wav } from '../voice-bridge/sound.ts';

/** Voices of Deepgram for each language, from the list in its library. */
export const AURA: Record<string, string[]> = { en: ['thalia', 'andromeda', 'helena', 'apollo', 'arcas', 'aries', 'asteria', 'athena', 'luna', 'orion', 'zeus'], es: ['celeste', 'estrella', 'nestor', 'javier', 'diana', 'selena'], de: ['julius', 'viktoria', 'elara', 'lara', 'fabian', 'kara'], fr: ['agathe', 'hector'], it: ['livia', 'dionisio', 'melia', 'flavio'], nl: ['rhea', 'sander', 'beatrix', 'lars'], ja: ['fujin', 'izanami', 'uzume', 'ebisu'] };
export const OPENAI_VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'], GEMINI_VOICES = ['Kore', 'Leda', 'Puck', 'Charon', 'Orus'];
const two = (lang: string) => { const l = lang.split('-')[0]!; return l === 'cmn' ? 'zh' : l }, key = (p: Prov) => p.use.secret.key as string;

export const hears = (at: At) => provider(at, ['deepgram', 'openai']);
/** Who reads aloud. want: 'elevenlabs:<voice>', 'deepgram:<name>' or 'gemini:<name>', or empty for the first that knows the language. */
export async function speaks(at: At, lang: string, want = ''): Promise<{ p: Prov; voice: string } | null> {
  const [kind, voice] = want.split(':'); if (kind && voice) { const p = await provider(at, [kind]); if (p && (kind !== 'deepgram' || AURA[two(lang)]?.includes(voice))) return { p, voice } }
  const eleven = await provider(at, ['elevenlabs']); if (eleven) { const v = await first(eleven); if (v) return { p: eleven, voice: v } } const aura = AURA[two(lang)]?.[0]; if (aura) { const p = await provider(at, ['deepgram']); if (p) return { p, voice: aura } } const g = await provider(at, ['gemini']); return g ? { p: g, voice: GEMINI_VOICES[0]! } : null;
}
const known = new Map<string, { at: number; v: any }>(), keep = async <T>(k: string, f: () => Promise<T>): Promise<T> => { const h = known.get(k); if (h && Date.now() - h.at < 3600_000) return h.v; const v = await f(); if (known.size > 300) known.clear(); known.set(k, { at: Date.now(), v }); return v };
const first = (p: Prov) => keep('voice:' + key(p), async () => (await voices(p))[0]?.id || ''), list = (p: Prov, k: 'openai' | 'gemini') => keep(`models:${k}:` + key(p), () => models(p, k));
const newest = (l: string[]) => [...l].sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];

/** What somebody said. x: 16,000 samples a second. */
export async function words(at: At, p: Prov, x: Int16Array, lang: string): Promise<string> {
  const held = await spend(at, p, Math.round(x.length / 16_000 / 60 * 1000) / 1000 || .001), sound = wav(x, 16_000), l = two(lang); try {
    if (p.kind === 'deepgram') { const go = (q: string) => out(`https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&${q}`, { headers: { authorization: 'Token ' + key(p), 'content-type': 'audio/wav' }, body: sound, ms: 12_000 }); let r = await go('language=' + encodeURIComponent(l)); if (r.status === 400) r = await go('detect_language=true'); return String(good(r, 'Deepgram could not hear this').results?.channels?.[0]?.alternatives?.[0]?.transcript || '').trim() }
    const have = await list(p, 'openai'), model = ['gpt-transcribe', 'gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1'].find(m => have.includes(m)); if (!model) throw new OutError('This OpenAI account has no model for speech'); const f = new FormData(); f.append('model', model); f.append('file', new Blob([new Uint8Array(sound)], { type: 'audio/wav' }), 'words.wav'); f.append('response_format', 'json'); f.append(model === 'gpt-transcribe' ? 'languages[]' : 'language', l);
    return String(good(await out('https://api.openai.com/v1/audio/transcriptions', { headers: { authorization: 'Bearer ' + key(p) }, body: f, ms: 15_000 }), 'OpenAI could not hear this').text || '').trim();
  } catch (e) { await held.give(); throw e }
}
/** Reads aloud. Gives samples and how many of them make a second. */
export async function aloud(at: At, s: { p: Prov; voice: string }, text: string, lang: string): Promise<{ pcm: Int16Array; rate: number }> {
  const { p, voice } = s, l = two(lang), n = p.kind === 'elevenlabs' ? text.length : Math.max(.01, Math.round(text.length / 9) / 100), held = await spend(at, p, n); try {
    if (p.kind === 'elevenlabs') {
      const m = await keep('eleven:' + key(p), async () => good(await out('https://api.elevenlabs.io/v1/models', { headers: { 'xi-api-key': key(p) } }), 'ElevenLabs does not accept this key') as any[]), can = (id: string) => m.some(x => x.model_id === id && x.can_do_text_to_speech && (x.languages || []).some((y: any) => y.language_id === l)), model = ['eleven_flash_v2_5', 'eleven_multilingual_v2', 'eleven_v3'].find(can) || 'eleven_multilingual_v2';
      const r = await out(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=pcm_24000`, { headers: { 'xi-api-key': key(p) }, json: { text, model_id: model, ...(model === 'eleven_flash_v2_5' ? { language_code: l } : {}) }, ms: 15_000 }); if (!r.ok) throw new OutError(r.json?.detail?.message || 'ElevenLabs could not read this text', r.status); return { pcm: numbers(r.data), rate: 24_000 };
    }
    if (p.kind === 'deepgram') { const r = await out(`https://api.deepgram.com/v1/speak?model=aura-2-${voice}-${l}&encoding=linear16&sample_rate=24000&container=none`, { headers: { authorization: 'Token ' + key(p) }, json: { text: text.slice(0, 1900) }, ms: 15_000 }); if (!r.ok) throw new OutError(r.json?.err_msg || 'Deepgram could not read this text', r.status); return { pcm: numbers(r.data), rate: 24_000 } }
    const model = newest((await list(p, 'gemini')).filter(m => /^gemini.*-tts$|^gemini.*tts-preview/.test(m) && /flash/.test(m))) || newest((await list(p, 'gemini')).filter(m => /^gemini.*tts/.test(m))); if (!model) throw new OutError('This Google account has no model that reads aloud');
    const r = good(await out(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { headers: { 'x-goog-api-key': key(p) }, json: { contents: [{ parts: [{ text }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } }, ms: 20_000 }), 'Google could not read this text'), d = r.candidates?.[0]?.content?.parts?.find((x: any) => x.inlineData?.data)?.inlineData; if (!d) throw new OutError('Google declined to read this text'); const b = Buffer.from(d.data, 'base64'), w = unwav(b); return w || { pcm: numbers(b), rate: Number(/rate=(\d+)/.exec(d.mimeType || '')?.[1]) || 24_000 };
  } catch (e) { await held.give(); throw e }
}

/** The model for a talk without steps in between, or null when this account of the company has none. */
export async function liveModel(p: Prov): Promise<string | null> {
  if (p.kind === 'openai') { const have = await list(p, 'openai'); return ['gpt-realtime-2.1', 'gpt-realtime-1.5', 'gpt-realtime-2', 'gpt-realtime'].find(m => have.includes(m)) || newest(have.filter(m => /^gpt-realtime(-\d+(\.\d+)?)?$/.test(m))) || null }
  const l = await keep('live:' + key(p), async () => (good(await out('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': key(p) } }), 'Google does not accept this key').models || []).filter((m: any) => (m.supportedGenerationMethods || []).includes('bidiGenerateContent')).map((m: any) => String(m.name).replace(/^models\//, '')) as string[]); return newest(l.filter(m => /native-audio|live/.test(m) && !/translat/.test(m))) || newest(l) || null;
}
/** The model of OpenAI that writes down what the caller says while they talk. */
export const noteModel = async (p: Prov) => { const have = await list(p, 'openai'); return ['gpt-transcribe', 'gpt-4o-mini-transcribe', 'gpt-4o-transcribe'].find(m => have.includes(m)) || null };
export const NEEDS = { hear: 'WhatsApp calls need a company that writes down speech: connect Deepgram or OpenAI in Settings under AI and channel providers', speak: 'WhatsApp calls need a company that reads aloud: connect ElevenLabs, Deepgram or Google Gemini in Settings under AI and channel providers', openai: 'Connect OpenAI first, in Settings under AI and channel providers', gemini: 'Connect Google Gemini first, in Settings under AI and channel providers' };
/** What is missing before this agent can speak through our service. Empty: nothing. */
export async function lacks(at: At, d: any): Promise<string[]> { if (d.engine === 'openai' || d.engine === 'gemini') return await provider(at, [d.engine]) ? [] : [NEEDS[d.engine as 'openai']]; return [...(await hears(at) ? [] : [NEEDS.hear]), ...(await speaks(at, d.voice.lang, d.voice.own) ? [] : [NEEDS.speak])] }
