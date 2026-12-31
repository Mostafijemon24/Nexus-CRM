// The AI companies besides Anthropic: where they are, how one signs in, which models they have and what those cost.
import { call } from '../campaigns.ts';
import { config } from '../config.ts';
import { service, type Use } from '../connections.ts';
import { Fail } from '../http.ts';
import { out, OutError, why } from '../out.ts';

/** Dollars for a million tokens. over: from this many read tokens on, the prices in long count for the whole answer. */
export type Price = { in: number; out: number; read?: number; long?: { over: number; in: number; out: number; read?: number } | null };
/** What is known about a model. A missing answer (undefined) means that the company does not say it. */
export type Facts = Price & { name?: string; about?: string; /** where the price comes from: the list of the company, this program, or a person */ from?: string; at?: string; see?: boolean; pdf?: boolean; tools?: boolean; web?: boolean; most?: number };
export type Company = { name: string; about: string; base: string; key: string; site: string; page: string; /** Reads PDF files. */ pdf?: boolean; see?: boolean; web?: boolean };
const DAY = '2026-12-31', both = 'both' as const;
/** base: from the official packages of each company: openai 7.83, @google/genai 3.12, @openrouter/sdk 1.5, @mistralai/mistralai 4.4, groq-sdk 1.6; DeepSeek from api-docs.deepseek.com. */
export const COMPANIES: Record<string, Company> = {
  openai: { name: 'OpenAI', about: 'The GPT models. The same key also writes down calls and makes pictures.', base: 'https://api.openai.com/v1', key: 'Made at platform.openai.com under API keys. It starts with sk-.', site: 'https://platform.openai.com/api-keys', page: 'developers.openai.com', pdf: true, see: true },
  gemini: { name: 'Google Gemini', about: 'The Gemini models. The same key also makes pictures and films.', base: 'https://generativelanguage.googleapis.com/v1beta', key: 'Made at aistudio.google.com under Get API key.', site: 'https://aistudio.google.com/apikey', page: 'ai.google.dev', pdf: true, see: true },
  openrouter: { name: 'OpenRouter', about: 'One key for the models of many companies. It tells us the price of each model itself.', base: 'https://openrouter.ai/api/v1', key: 'Made at openrouter.ai under Keys.', site: 'https://openrouter.ai/keys', page: 'openrouter.ai', pdf: true, web: true },
  mistral: { name: 'Mistral', about: 'Models from a company in France.', base: 'https://api.mistral.ai/v1', key: 'Made at console.mistral.ai under API keys.', site: 'https://console.mistral.ai', page: 'docs.mistral.ai' },
  deepseek: { name: 'DeepSeek', about: 'Low prices. The company is in China.', base: 'https://api.deepseek.com', key: 'Made at platform.deepseek.com under API keys.', site: 'https://platform.deepseek.com', page: 'api-docs.deepseek.com' },
  groq: { name: 'Groq', about: 'Open models with very quick answers.', base: 'https://api.groq.com/openai/v1', key: 'Made at console.groq.com under API Keys.', site: 'https://console.groq.com/keys', page: 'console.groq.com' },
  aiserver: { name: 'Own model server', about: 'Ollama, vLLM, LM Studio or any other server that speaks like OpenAI.', base: '', key: 'Only when your server asks for one.', site: '', page: '' },
};
/** Prices that stood on the pages of the companies on this day. A person can change each of them. Where two prices were found, the higher one stands here. */
const from = (c: string, p: Facts): Facts => ({ ...p, from: COMPANIES[c]!.page, at: DAY }), far = (i: number, o: number, read?: number) => ({ in: i, out: o, ...(read === undefined ? {} : { read }), long: { over: 272_000, in: i * 2, out: o * 1.5, ...(read === undefined ? {} : { read: read * 2 }) } });
export const KNOWN: Record<string, Facts> = {
  'openai:gpt-6-sol': from('openai', { name: 'GPT-6 Sol', about: 'Good at most things.', ...far(2, 10, .2) }), 'openai:gpt-6-luna': from('openai', { name: 'GPT-6 Luna', about: 'Fast and very cheap. For simple questions.', ...far(.1, .5, .01) }), 'openai:gpt-6-astra': from('openai', { name: 'GPT-6 Astra', about: 'Understands best, at the highest price.', ...far(10, 50) }), 'openai:gpt-5.5': from('openai', { name: 'GPT-5.5', about: 'The generation before.', ...far(5, 30, .5) }),
  'gemini:gemini-3.8-flash': from('gemini', { name: 'Gemini 3.8 Flash', about: 'Good at most things. This is the price from January 2027.', in: 1.5, out: 7.5, read: .15 }), 'gemini:gemini-3.5-flash-lite': from('gemini', { name: 'Gemini 3.5 Flash-Lite', about: 'Fast and cheap. For simple questions.', in: .3, out: 2.5, read: .03 }), 'gemini:gemini-3.1-pro-preview': from('gemini', { name: 'Gemini 3.1 Pro', about: 'For difficult questions. Still a preview at Google.', in: 2, out: 12, read: .2, long: { over: 200_000, in: 4, out: 18, read: .4 } }),
  'deepseek:deepseek-flash': from('deepseek', { name: 'DeepSeek Flash', about: 'The price of the busy hours. It is half at other times.', in: .3, out: 1.2, read: .006 }), 'deepseek:deepseek-v4-pro': from('deepseek', { name: 'DeepSeek V4 Pro', about: 'The price of the busy hours. It is half at other times.', in: 1.32, out: 3.96, read: .044 }),
  'groq:openai/gpt-oss-120b': from('groq', { name: 'GPT-OSS 120B', about: 'An open model.', in: .33, out: .71, read: .17, see: false }), 'groq:openai/gpt-oss-20b': from('groq', { name: 'GPT-OSS 20B', about: 'A small open model.', in: .17, out: .36, read: .09, see: false }),
};
export const split = (m: string): [string, string] => { const i = m.indexOf(':'); return i < 0 ? ['anthropic', m] : [m.slice(0, i), m.slice(i + 1)] };
export const nameOf = (c: string) => c === 'anthropic' ? 'Anthropic' : COMPANIES[c]?.name || (c === 'runway' ? 'Runway' : c);
export const priced = (f?: Facts | null): f is Facts => !!f && Number.isFinite(f.in) && Number.isFinite(f.out);
export function cost(f: Facts, u: { in: number; out: number; read: number }) { const p = f.long && u.in + u.read > f.long.over ? f.long : f; return (u.in * p.in + u.read * (p.read ?? p.in) + u.out * p.out) / 1e6 }

export type Sent = { status: number; ok: boolean; json: any; text: string; again: number };
export type Desk = { company: string; key: string; url?: string };
/** The web address of an own server, without what people often copy along. */
export const tidy = (v: unknown) => { let u: URL; try { u = new URL(String(v || '').trim()) } catch { throw new Fail(400, 'Enter the web address of the server, for example http://192.168.1.20:11434/v1', 'url') } if (!/^https?:$/.test(u.protocol) || u.username || u.search || u.hash || u.href.length > 300) throw new Fail(400, 'Enter the web address of the server, for example http://192.168.1.20:11434/v1', 'url'); return u.href.replace(/\/(chat\/completions|models)\/?$/, '').replace(/\/+$/, '') };
/** One request. An address that somebody typed in goes through the guard that refuses our own network, unless the owner of the platform allowed it. */
export async function send(d: Desk, path: string, o: { json?: unknown; ms: number; method?: string }): Promise<Sent> {
  const headers: Record<string, string> = d.company === 'gemini' ? { 'x-goog-api-key': d.key } : d.key ? { authorization: 'Bearer ' + d.key } : {}, wait = (h: string | null | undefined) => { const n = Number(h); return n > 0 && n < 3600 ? n * 1000 : 0 };
  if (d.company !== 'aiserver') { const r = await out(COMPANIES[d.company]!.base + path, { headers, ms: o.ms, method: o.method, ...(o.json === undefined ? {} : { json: o.json }) }); return { status: r.status, ok: r.ok, json: r.json, text: r.text, again: wait(r.headers.get('retry-after')) } }
  const r = await call(d.url + path, { method: o.method || (o.json === undefined ? 'GET' : 'POST'), headers: { accept: 'application/json', ...headers, ...(o.json === undefined ? {} : { 'content-type': 'application/json' }) }, ...(o.json === undefined ? {} : { body: JSON.stringify(o.json) }), ms: o.ms, max: 8e6, inside: config.privateAi }).catch(e => { throw new OutError(/not on the internet/.test(e.message) ? 'This address is inside a private network. The owner of the platform has to allow that first.' : /not found/.test(e.message) ? 'There is no server at this address' : 'The model server did not answer') });
  let json: any = null; try { json = JSON.parse(r.text) } catch {} return { status: r.status, ok: r.status >= 200 && r.status < 300, json, text: r.text, again: wait(String(r.headers['retry-after'] || '')) };
}
export const said = (r: Sent) => { const e = r.json?.error ?? r.json?.message ?? r.json?.detail, m = typeof e === 'string' ? e : e?.metadata?.raw || e?.message || (Array.isArray(r.json) ? r.json[0]?.error?.message : '') || (Array.isArray(e) ? e.map((x: any) => x.msg).join('. ') : ''); return String(m || `Status ${r.status}`).replace(/\b(sk|gsk|key)[-_][\w-]{6,}/g, '$1-…').slice(0, 300) };

const NOT = /embed|whisper|tts|transcri|audio|realtime|image|moderation|guard|ocr|instruct|dall-e|sora|veo|omni|lyria|robotics|live|search|computer|codex|aqa|speech|rerank/i, num = (v: unknown) => { const n = Number(v); return v !== undefined && v !== null && v !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e6) / 1e6 : undefined };
export type Listed = Facts & { id: string };
/** The models that a key may use, as the company names them. */
export async function list(d: Desk): Promise<Listed[]> {
  const r = await send(d, d.company === 'gemini' ? '/models?pageSize=1000' : '/models', { ms: 20_000 }).catch(e => { throw new Fail(409, (e as Error).message) }); if (!r.ok) throw new Fail(409, r.status === 401 || r.status === 403 ? `${nameOf(d.company)} does not accept this key` : `${nameOf(d.company)}: ${said(r)}`);
  const raw: any[] = d.company === 'gemini' ? r.json?.models || [] : r.json?.data || (Array.isArray(r.json) ? r.json : r.json?.models) || [], today = new Date().toISOString().slice(0, 10), seen = new Set<string>();
  return raw.flatMap((m): Listed[] => {
    const id = String(m.id || m.name || m.model || '').replace(/^models\//, ''), plus = (f: Partial<Facts>): Listed[] => [{ ...KNOWN[`${d.company}:${id}`], ...f, id } as Listed]; if (!id || id.length > 160 || seen.has(id)) return []; seen.add(id);
    if (d.company === 'openrouter') { const p = m.pricing || {}, i = num(p.prompt), o = num(p.completion), can: string[] = m.supported_parameters || [], ins: string[] = m.architecture?.input_modalities || []; if (m.architecture?.output_modalities && !m.architecture.output_modalities.includes('text')) return []; return plus({ name: String(m.name || id).slice(0, 120), ...(i !== undefined && o !== undefined ? { in: i, out: o, ...(num(p.input_cache_read) === undefined ? {} : { read: num(p.input_cache_read) }), from: 'openrouter.ai', at: today } : {}), see: ins.includes('image'), pdf: true, tools: can.includes('tools'), web: true, ...(m.top_provider?.max_completion_tokens ? { most: Number(m.top_provider.max_completion_tokens) } : {}) }) }
    if (d.company === 'gemini') { if (!(m.supportedGenerationMethods || []).includes('generateContent') || NOT.test(id)) return []; return plus({ name: KNOWN['gemini:' + id]?.name || String(m.displayName || id).slice(0, 120), ...(m.outputTokenLimit ? { most: Number(m.outputTokenLimit) } : {}) }) }
    if (d.company === 'mistral') { const k = m.capabilities; if (k && !k.completion_chat || NOT.test(id)) return []; return plus({ name: String(m.name || id).slice(0, 120), ...(k ? { see: !!k.vision, tools: !!k.function_calling } : {}) }) }
    if (d.company !== 'aiserver' && (NOT.test(id) || d.company === 'openai' && !/^(gpt-|o\d|chatgpt)/.test(id))) return []; return plus({ name: KNOWN[`${d.company}:${id}`]?.name || id });
  }).slice(0, 1000);
}
const hint = (k: string) => '…' + String(k).slice(-4), check = (company: string) => async (u: Use) => {
  if (company === 'openrouter') { const r = await send({ company, key: u.secret.key }, '/key', { ms: 20_000 }); if (!r.ok) throw new OutError('OpenRouter does not accept this key'); return { label: hint(u.secret.key) } } // its list of models is open to everybody, so it says nothing about a key
  await list({ company, key: u.secret.key || '', url: u.config.url }); return { label: company === 'aiserver' ? new URL(u.config.url).host : hint(u.secret.key) };
};
for (const [k, icon] of [['openrouter', 'sparkles'], ['mistral', 'sparkles'], ['deepseek', 'sparkles'], ['groq', 'sparkles'], ['aiserver', 'cpu']] as const) service(k, { name: COMPANIES[k]!.name, about: COMPANIES[k]!.about, icon, level: both, hidden: true, keys: [['key', 'API key', true, COMPANIES[k]!.key]], check: check(k) });
/** Films. The address and the version of the API: @runwayml/sdk 4.32. */
export const RUNWAY = 'https://api.dev.runwayml.com', runway = (key: string) => ({ authorization: 'Bearer ' + key, 'x-runway-version': '2024-11-06' });
service('runway', { name: 'Runway', about: 'Makes short films from words or from a picture.', icon: 'video', level: both, hidden: true, keys: [['key', 'API key', true, 'Made at dev.runwayml.com under API Keys. It starts with key_.']], check: async u => { const r = await u.call(RUNWAY + '/v1/organization', { headers: runway(u.secret.key) }); if (!r.ok) throw new OutError(why(r, 'Runway does not accept this key')); return { label: hint(u.secret.key) } } });
export const KINDS = [...Object.keys(COMPANIES), 'runway'];
