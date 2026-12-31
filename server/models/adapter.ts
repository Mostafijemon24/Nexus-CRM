// Speaks with the other AI companies. The rest of the program talks the way Claude does; here that is turned into what each company wants, and its answer is turned back.
import { createHash, randomBytes } from 'node:crypto';
import { nameOf, said, send, type Desk, type Facts, type Sent } from './companies.ts';

/** What went wrong. lost: nobody knows whether the company charges for it. */
export class Trouble extends Error { why: 'key' | 'busy' | 'failed'; again: boolean; lost: boolean; note: string; constructor(why: Trouble['why'], message: string, note = message, o: { again?: boolean; lost?: boolean } = {}) { super(message); this.why = why; this.note = note; this.again = o.again ?? why === 'busy'; this.lost = !!o.lost } }
export type Wish = { system: string; tools?: any[]; messages: any[]; max: number; effort?: string; schema?: object; web?: number; ms: number; retries: number };
export type Said = { blocks: any[]; stop: string; used: { in: number; out: number; read: number } | null; cost?: number };
type Block = any;
const rest = (ms: number) => new Promise(r => setTimeout(r, ms)), listOf = (c: unknown): Block[] => typeof c === 'string' ? c ? [{ type: 'text', text: c }] : [] : Array.isArray(c) ? c : [], flat = (c: unknown) => typeof c === 'string' ? c : listOf(c).map(b => b.type === 'text' ? b.text : '').filter(Boolean).join('\n');

/* What a model did not accept is remembered, so that the next request leaves it out at once. */
type Ways = { form?: 'object' | 'words'; no: Set<string>; most?: number; words?: 'max_tokens' | 'max_completion_tokens' }; const WAYS = new Map<string, Ways>();
const waysOf = (d: Desk, model: string) => { const k = `${d.company}:${d.url || ''}:${model}`; let w = WAYS.get(k); if (!w) { if (WAYS.size > 1000) WAYS.clear(); WAYS.set(k, w = { no: new Set() }) } return w };
/** Changes how we ask after a refusal that is about the way of asking. False: it was about something else. */
function learn(w: Ways, d: Desk, note: string, o: Wish): boolean {
  const once = (k: string) => { if (w.no.has(k)) return false; w.no.add(k); return true }, most = /(?:at most|maximum(?: value)?(?: of| is)?|less than or equal to|up to)\D{0,20}([\d,]{3,7})(?: completion| output)? ?tokens/i.exec(note);
  if (/max_completion_tokens/.test(note) && /unsupported|not supported|unrecognized|unknown|extra|instead|not permitted/i.test(note)) { const to = /use ['"`]?max_completion_tokens/i.test(note) || /unsupported parameter: ['"`]?max_tokens/i.test(note) ? 'max_completion_tokens' as const : 'max_tokens' as const; if (w.words !== to) { w.words = to; return true } }
  if (most) { const n = Number(most[1]!.replace(/,/g, '')); if (n >= 256 && n < o.max && n !== w.most) { w.most = n; return true } }
  if (/stream_options/i.test(note)) return once('usage'); if (/reasoning|thinking/i.test(note)) return once('think'); if (/\bstrict\b|invalid schema/i.test(note) && once('strict')) return true;
  if (o.schema && /response_?format|json_?schema|responseJsonSchema|response_json_schema|structured|schema|json mode/i.test(note)) { if (!w.form && d.company !== 'deepseek') { w.form = 'object'; return true } if (w.form !== 'words') { w.form = 'words'; return true } }
  return false;
}
async function post(d: Desk, path: string, model: string, o: Wish, body: (w: Ways) => object): Promise<Sent> {
  const w = waysOf(d, model), n = nameOf(d.company), end = Date.now() + o.ms * (o.retries + 1) + 20_000; let left = o.retries, learnt = 0;
  for (;;) {
    const at = Date.now(); let r: Sent; try { r = await send(d, path, { json: body(w), ms: o.ms }) } catch (e) { const late = Date.now() - at >= o.ms * .95, m = String((e as Error).message); if (!late && left-- > 0) { await rest(600); continue } throw new Trouble('busy', d.company === 'aiserver' ? m : `${n} is busy or cannot be reached. Try again in a minute.`, m, { lost: late }) }
    if (r.ok && !(r.json?.error && !r.json?.choices && !r.json?.candidates)) return r; const s = r.ok ? Number(r.json.error.code) || 500 : r.status, note = said(r);
    if (s === 401 || s === 400 && /api.?key.{0,20}(not valid|invalid)|API_KEY_INVALID/i.test(note) || s === 403 && !/moderat|flagged|region|country/i.test(note)) throw new Trouble('key', `${n} does not accept this AI key. Check it in the settings.`, note);
    if (s === 402 || s === 429 && /insufficient_quota|exceeded your current quota|billing|balance/i.test(note + JSON.stringify(r.json?.error?.code ?? ''))) throw new Trouble('key', `There is no money left in the account at ${n}, or its limit is reached`, note);
    if ((s === 429 || s === 408 || s >= 500) && left-- > 0 && Date.now() < end) { await rest(Math.min(r.again || 700 * 2 ** (o.retries - left), 15_000)); continue } if (s === 429 || s === 408 || s >= 500) throw new Trouble('busy', `${n} is busy or cannot be reached. Try again in a minute.`, note);
    if (s === 400 || s === 422) { if (learnt++ < 6 && learn(w, d, note, o)) continue; if (/context|too long|too many tokens|maximum.{0,20}length/i.test(note)) throw new Trouble('failed', 'This text is too long', note); if (o.messages.some(m => listOf(m.content).some(b => b.type === 'image' || b.type === 'document'))) throw new Trouble('failed', 'This model could not read the picture or the file. Choose another model for this.', note); if (o.tools?.length && /tool|function/i.test(note)) throw new Trouble('failed', 'This model cannot use tools, and this job needs them. Choose another model.', note) }
    if (s === 404) throw new Trouble('failed', `${n} does not have this model any more, or your key may not use it. Choose another one.`, note); throw new Trouble('failed', `${n} could not do this`, note);
  }
}
/** Whether a form can be enforced to the letter: every object says all of its fields and allows no others. */
const exact = (s: any): boolean => !s || typeof s !== 'object' ? true : Array.isArray(s) ? s.every(exact) : (s.type !== 'object' && !s.properties || s.additionalProperties === false && Object.keys(s.properties || {}).every(k => (s.required || []).includes(k))) && Object.values(s).every(exact);
const asWords = (schema: object) => `\n\nAnswer with one JSON object and nothing else: no introduction, no comment, no code fence. It must fit this JSON schema exactly:\n${JSON.stringify(schema)}`;
/** Reads JSON also when a model put it in a code fence or said something around it. */
export function readJson(t: string): any { const s = t.trim(), f = /```(?:json)?\s*([\s\S]*?)```/.exec(s); for (const x of [s, f?.[1], s.slice(s.search(/[{[]/), Math.max(s.lastIndexOf('}'), s.lastIndexOf(']')) + 1)]) if (x) try { return JSON.parse(x) } catch {} return undefined }
/** What does not fit the form, or null. Only what the program relies on. */
export function misfit(s: any, v: any, at = 'answer'): string | null {
  if (!s || typeof s !== 'object') return null; if (s.anyOf || s.oneOf) { const l = s.anyOf || s.oneOf; return l.some((x: any) => !misfit(x, v, at)) ? null : `${at} has the wrong kind` } if (s.enum && !s.enum.includes(v)) return `${at} must be one of ${s.enum.slice(0, 20).join(', ')}`;
  const t = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [], is = (x: string) => x === 'array' ? Array.isArray(v) : x === 'null' ? v === null : x === 'integer' ? Number.isInteger(v) : x === 'object' ? !!v && typeof v === 'object' && !Array.isArray(v) : typeof v === x; if (t.length && !t.some(is)) return `${at} must be ${t.join(' or ')}`;
  if (Array.isArray(v)) { for (const [i, x] of v.entries()) { const m = misfit(s.items, x, `${at}[${i}]`); if (m) return m } return null } if (v && typeof v === 'object') { for (const k of s.required || []) if (!(k in v)) return `${at}.${k} is missing`; for (const [k, x] of Object.entries(v)) if (s.properties?.[k]) { const m = misfit(s.properties[k], x, `${at}.${k}`); if (m) return m } } return null;
}
const MARK = 'md', own = (m: any, tag: string) => m.role === 'assistant' && Array.isArray(m.content) ? m.content.find((b: any) => b.type === MARK && b.of === tag)?.raw : undefined;
/** Claude does not know the notes that other companies leave in a conversation. */
export const clean = <T extends any[]>(l: T): T => l.some(m => Array.isArray(m.content) && m.content.some((b: any) => b.type === MARK)) ? l.map(m => { if (!Array.isArray(m.content)) return m; const c = m.content.filter((b: any) => b.type !== MARK); return { ...m, content: c.length ? c : [{ type: 'text', text: '(No words)' }] } }) as T : l;
const safeId = (v: unknown) => { const s = String(v || ''); return /^[\w-]{1,64}$/.test(s) ? s : 'c_' + createHash('sha256').update(s || randomBytes(9)).digest('hex').slice(0, 20) };

/* ---- Everybody who speaks like OpenAI ---- */
const dataUrl = (s: any) => s?.type === 'url' ? s.url : `data:${s?.media_type};base64,${s?.data}`;
const partOf = (b: Block): any => b.type === 'text' ? { type: 'text', text: b.text } : b.type === 'image' ? { type: 'image_url', image_url: { url: dataUrl(b.source) } } : b.type === 'document' ? b.source?.type === 'text' ? { type: 'text', text: b.source.data } : { type: 'file', file: { filename: b.title || 'document.pdf', file_data: dataUrl(b.source) } } : null;
function chat(d: Desk, model: string, o: Wish, w: Ways): any {
  const c = d.company, tag = `${c}:${model}`, form = o.schema ? w.form || (c === 'deepseek' ? 'object' : 'schema') : null, ids = (v: string) => c === 'mistral' && !/^[a-zA-Z0-9]{9}$/.test(v) ? createHash('sha256').update(v).digest('hex').slice(0, 9) : v, stream = o.max > 8000 && !w.no.has('stream'), strict = !w.no.has('strict');
  const messages: any[] = [{ role: 'system', content: o.system + (form && form !== 'schema' ? asWords(o.schema!) : '') }];
  for (const m of o.messages) {
    if (m.role === 'assistant') { const raw = own(m, tag); if (raw) { messages.push(c === 'mistral' && raw.tool_calls ? { ...raw, tool_calls: raw.tool_calls.map((x: any) => ({ ...x, id: ids(x.id) })) } : raw); continue } const l = listOf(m.content), t = l.filter(b => b.type === 'text').map(b => b.text).join(''), calls = l.filter(b => b.type === 'tool_use').map(b => ({ id: ids(b.id), type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } })); if (t || calls.length) messages.push({ role: 'assistant', content: t || (calls.length ? null : ''), ...(calls.length ? { tool_calls: calls } : {}) }); continue }
    const l = listOf(m.content), more: any[] = []; for (const b of l) if (b.type === 'tool_result') { messages.push({ role: 'tool', tool_call_id: ids(b.tool_use_id), content: (b.is_error ? 'This did not work: ' : '') + (flat(b.content) || 'Done') }); more.push(...listOf(b.content).filter(x => x.type === 'image' || x.type === 'document').map(partOf)) } const parts = [...more, ...l.map(partOf).filter(Boolean)]; if (parts.length) messages.push({ role: 'user', content: parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('\n\n') : parts });
  }
  const top = Math.min(o.max, w.most || Infinity), length = w.words || (c === 'openai' || c === 'groq' ? 'max_completion_tokens' : 'max_tokens');
  return { model, messages, [length]: top, ...(c === 'openai' && !w.no.has('think') ? { reasoning_effort: o.effort || 'medium' } : {}), ...(c === 'openrouter' && !w.no.has('think') ? { reasoning: { effort: o.effort || 'medium' } } : {}),
    ...(o.tools?.length ? { tools: o.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema, ...(strict && t.strict && c === 'openai' && exact(t.input_schema) ? { strict: true } : {}) } })) } : {}), ...(c === 'openrouter' && o.web ? { plugins: [{ id: 'web', max_uses: o.web }] } : {}),
    ...(form === 'schema' ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: o.schema, ...(strict ? { strict: exact(o.schema) } : {}) } } } : form === 'object' ? { response_format: { type: 'json_object' } } : {}), ...(stream ? { stream: true, ...(c === 'mistral' || c === 'groq' || w.no.has('usage') ? {} : { stream_options: { include_usage: true } }) } : {}) };
}
/** Puts an answer that came in many small pieces together again. */
function gather(text: string): any {
  const msg: any = { role: 'assistant', content: '' }, out: any = { choices: [{ message: msg, finish_reason: null }] }; let any = false;
  for (const line of text.split(/\r?\n/)) { if (!line.startsWith('data:')) continue; const s = line.slice(5).trim(); if (!s || s === '[DONE]') continue; let j: any; try { j = JSON.parse(s) } catch { continue } if (j.error) return { error: j.error }; any = true; if (j.usage || j.x_groq?.usage) out.usage = j.usage || j.x_groq.usage; const ch = j.choices?.[0]; if (!ch) continue; if (ch.finish_reason) out.choices[0].finish_reason = ch.finish_reason; const x = ch.delta || {};
    if (typeof x.content === 'string') msg.content += x.content; else if (Array.isArray(x.content)) msg.content += flat(x.content); for (const k of ['reasoning_content', 'refusal', 'reasoning']) if (typeof x[k] === 'string') msg[k] = (msg[k] || '') + x[k]; if (Array.isArray(x.reasoning_details)) (msg.reasoning_details ??= []).push(...x.reasoning_details); if (Array.isArray(x.annotations)) (msg.annotations ??= []).push(...x.annotations);
    for (const t of x.tool_calls || []) { const l = msg.tool_calls ??= [], i = t.index ?? l.length, y = l[i] ??= { id: '', type: 'function', function: { name: '', arguments: '' } }; if (t.id) y.id = t.id; if (t.function?.name) y.function.name += t.function.name; if (t.function?.arguments) y.function.arguments += typeof t.function.arguments === 'string' ? t.function.arguments : JSON.stringify(t.function.arguments) } }
  if (msg.tool_calls) msg.tool_calls = msg.tool_calls.filter(Boolean); return any ? out : null;
}
async function likeOpenAI(d: Desk, model: string, o: Wish): Promise<Said> {
  const r = await post(d, '/chat/completions', model, o, w => chat(d, model, o, w)), j = r.json?.choices ? r.json : gather(r.text), ch = j?.choices?.[0]; if (!ch?.message) throw new Trouble('failed', 'The AI gave no usable answer. Try again.', said(r), { again: true, lost: true }); if (!r.json && !ch.finish_reason) throw new Trouble('busy', `${nameOf(d.company)} broke off in the middle of the answer. Try again.`, 'The answer ended too early', { lost: true });
  const m = ch.message, text = typeof m.content === 'string' ? m.content : flat(m.content), calls: any[] = (m.tool_calls || []).map((t: any) => ({ ...t, id: safeId(t.id) })), cites = (m.annotations || []).map((a: any) => a.url_citation || a.web_search_citation).filter((x: any) => x?.url).map((x: any) => ({ type: 'web_search_result_location', url: String(x.url), title: x.title || null })), blocks: any[] = [];
  blocks.push({ type: MARK, of: `${d.company}:${model}`, raw: { role: 'assistant', content: m.content ?? (calls.length ? null : ''), ...(calls.length ? { tool_calls: calls.map(({ index: _i, ...t }: any) => t) } : {}), ...(m.reasoning_content ? { reasoning_content: m.reasoning_content } : {}), ...(m.reasoning_details ? { reasoning_details: m.reasoning_details } : {}) } });
  if (text) blocks.push({ type: 'text', text, citations: cites.length ? cites : null }); for (const t of calls) { const a = t.function?.arguments; blocks.push({ type: 'tool_use', id: t.id, name: String(t.function?.name || ''), input: typeof a === 'string' ? readJson(a || '{}') ?? { unreadable: a.slice(0, 500) } : a ?? {} }) }
  const f = String(ch.finish_reason || 'stop'), stop = m.refusal || f === 'content_filter' ? 'refusal' : /length/.test(f) ? 'max_tokens' : calls.length ? 'tool_use' : f === 'error' ? 'error' : 'end_turn', u = j.usage, read = Number(u?.prompt_tokens_details?.cached_tokens ?? u?.prompt_cache_hit_tokens) || 0; if (stop === 'error') throw new Trouble('busy', `${nameOf(d.company)} broke off in the middle of the answer. Try again.`, 'The answer ended with an error', { lost: true });
  return { blocks, stop, used: u && Number.isFinite(Number(u.prompt_tokens)) ? { in: Math.max(0, Number(u.prompt_tokens) - read), out: Number(u.completion_tokens) || 0, read } : null, ...(d.company === 'openrouter' && Number(u?.cost) >= 0 && u?.cost !== null && u?.cost !== undefined ? { cost: Number(u.cost) } : {}) };
}

/* ---- Google ---- */
const REFUSED = /SAFETY|RECITATION|BLOCKLIST|PROHIBITED|SPII/;
function google(model: string, o: Wish, w: Ways): any {
  const tag = 'gemini:' + model, names = new Map<string, { name: string; ours: boolean; id?: string }>(), contents: any[] = [], part = (b: Block): any => b.type === 'text' ? { text: b.text } : b.type === 'image' || b.type === 'document' ? b.source?.type === 'text' ? { text: b.source.data } : { inlineData: { mimeType: b.source?.media_type || 'application/pdf', data: b.source?.data } } : null, put = (role: string, parts: any[]) => { if (!parts.length) return; const l = contents.at(-1); if (l?.role === role) l.parts.push(...parts); else contents.push({ role, parts }) };
  for (const m of o.messages) {
    const l = listOf(m.content);
    if (m.role === 'assistant') { const raw = own(m, tag); for (const b of l) if (b.type === 'tool_use') names.set(b.id, { name: b.name, ours: !!raw, id: b.id.startsWith('g_') ? undefined : b.id }); if (raw) { put('model', raw); continue } put('model', l.flatMap(b => b.type === 'text' && b.text ? [{ text: b.text }] : b.type === 'tool_use' ? [{ text: `(Used ${b.name} with ${JSON.stringify(b.input ?? {})})` }] : [])); continue } // Google wants its own signature on every tool call, so one that another company made is told in words
    put('user', l.flatMap(b => { if (b.type !== 'tool_result') { const p = part(b); return p ? [p] : [] } const n = names.get(b.tool_use_id), t = flat(b.content) || 'Done', files = listOf(b.content).filter(x => x.type !== 'text').map(part).filter(Boolean); return n?.ours ? [{ functionResponse: { ...(n.id ? { id: n.id } : {}), name: n.name, response: b.is_error ? { error: t } : { output: t } } }, ...files] : [{ text: `(${n?.name || 'The tool'} returned: ${t})` }, ...files] }));
  }
  const words = !!o.schema && w.form === 'words';
  return { contents, systemInstruction: { parts: [{ text: o.system + (o.schema && w.form ? asWords(o.schema) : '') }] }, ...(o.tools?.length ? { tools: [{ functionDeclarations: o.tools.map(t => ({ name: t.name, description: t.description, parametersJsonSchema: t.input_schema })) }] } : {}),
    generationConfig: { maxOutputTokens: Math.min(o.max, w.most || Infinity), ...(o.schema && !words ? { responseMimeType: 'application/json', ...(w.form ? {} : { responseJsonSchema: o.schema }) } : {}), ...(/^gemini-([3-9]|\d\d)/.test(model) && !w.no.has('think') ? { thinkingConfig: { thinkingLevel: (o.effort || 'medium').toUpperCase() } } : {}) } };
}
async function gemini(d: Desk, model: string, o: Wish): Promise<Said> {
  const flow = o.max > 8000, r = await post(d, `/models/${encodeURIComponent(model)}:${flow ? 'streamGenerateContent?alt=sse' : 'generateContent'}`, model, o, w => google(model, o, w)); let j = r.json;
  if (!j) { const parts: any[] = []; j = { candidates: [{ content: { parts } }] }; for (const line of r.text.split(/\r?\n/)) { if (!line.startsWith('data:')) continue; let x: any; try { x = JSON.parse(line.slice(5)) } catch { continue } const c = x.candidates?.[0]; if (c?.finishReason) j.candidates[0].finishReason = c.finishReason; if (x.usageMetadata) j.usageMetadata = x.usageMetadata; if (x.promptFeedback) j.promptFeedback = x.promptFeedback; for (const p of c?.content?.parts || []) { const a = parts.at(-1); if (a && typeof a.text === 'string' && typeof p.text === 'string' && !!a.thought === !!p.thought && !a.thoughtSignature) { a.text += p.text; if (p.thoughtSignature) a.thoughtSignature = p.thoughtSignature } else parts.push({ ...p }) } } }
  const c = j.candidates?.[0], raw: any[] = c?.content?.parts || [], end = String(c?.finishReason || ''), m = j.usageMetadata, read = Number(m?.cachedContentTokenCount) || 0, used = m ? { in: Math.max(0, (Number(m.promptTokenCount) || 0) - read) + (Number(m.toolUsePromptTokenCount) || 0), out: (Number(m.candidatesTokenCount) || 0) + (Number(m.thoughtsTokenCount) || 0), read } : null;
  if (j.promptFeedback?.blockReason || REFUSED.test(end)) return { blocks: [], stop: 'refusal', used }; if (!c || flow && !r.json && !end) throw new Trouble('busy', 'Google Gemini broke off in the middle of the answer. Try again.', 'The answer ended too early', { lost: true }); if (/MALFORMED|UNEXPECTED_TOOL|TOO_MANY_TOOL/.test(end)) throw new Trouble('failed', 'The AI gave no usable answer. Try again.', end, { again: true, lost: true });
  const text = raw.filter(p => typeof p.text === 'string' && !p.thought).map(p => p.text).join(''), calls = raw.filter(p => p.functionCall).map(p => ({ type: 'tool_use', id: p.functionCall.id ? safeId(p.functionCall.id) : 'g_' + randomBytes(9).toString('hex'), name: String(p.functionCall.name || ''), input: p.functionCall.args || {} }));
  return { blocks: [{ type: MARK, of: 'gemini:' + model, raw }, ...(text ? [{ type: 'text', text, citations: null }] : []), ...calls], stop: end === 'MAX_TOKENS' ? 'max_tokens' : calls.length ? 'tool_use' : 'end_turn', used };
}

/** Asks once. With a form, the answer is checked, and a model that made a mistake gets one chance to put it right. */
export async function talk(d: Desk, model: string, o: Wish): Promise<Said & { json?: any }> {
  const go = (x: Wish) => d.company === 'gemini' ? gemini(d, model, x) : likeOpenAI(d, model, x), a = await go(o); if (!o.schema || a.stop !== 'end_turn') return a;
  const read = (s: Said) => { const v = readJson(s.blocks.filter(b => b.type === 'text').map(b => b.text).join('')); return { v, no: v === undefined ? 'this is not JSON' : misfit(o.schema, v) } }, x = read(a); if (!x.no) return { ...a, json: x.v };
  const b = await go({ ...o, messages: [...o.messages, { role: 'assistant', content: a.blocks.filter(y => y.type !== MARK || d.company !== 'gemini') }, { role: 'user', content: `Your answer cannot be used: ${x.no}. Send the whole answer again as one JSON object that fits the schema, and nothing else.` }] }), y = b.stop === 'end_turn' ? read(b) : null, sum = a.used && b.used ? { in: a.used.in + b.used.in, out: a.used.out + b.used.out, read: a.used.read + b.used.read } : null, all = { ...b, used: sum, ...(a.cost !== undefined && b.cost !== undefined ? { cost: a.cost + b.cost } : {}) };
  return y && !y.no ? { ...all, json: y.v } : { ...all, stop: b.stop === 'end_turn' ? 'schema_enforcement_failed' : b.stop };
}
/** What this model cannot do and the job needs, as one sentence. */
export function cannot(company: string, name: string, f: Facts | undefined, o: { tools?: any[]; messages: any[]; web?: number; mcp?: unknown[] }, c: { see?: boolean; pdf?: boolean; web?: boolean } = {}): string | null {
  const has = (t: string) => o.messages.some(m => listOf(m.content).some(b => b.type === t || b.type === 'tool_result' && listOf(b.content).some(x => x.type === t)));
  if (o.mcp?.length) return `${name} cannot use the connected programs of this agent. That works with a Claude model.`; if (o.web && !(f?.web ?? c.web)) return `${name} cannot search the web here. That works with a Claude model or through OpenRouter.`; if (o.tools?.length && f?.tools === false) return `${name} cannot use tools, and this job needs them. Choose another model.`;
  if (has('image') && (f?.see ?? c.see) === false) return `${name} cannot look at pictures. Choose another model for this.`; if (has('document') && !(f?.pdf ?? c.pdf)) return `${name} cannot read PDF files here. Choose another model for this.`; return null;
}
