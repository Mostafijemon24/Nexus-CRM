// The only place that talks to the AI service. Every request first sets its highest price aside, so no limit can be passed, and ends as one line in the ledger.
import { barred } from '../law/hipaa.ts';
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.ts';
import { open } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { Fail } from '../http.ts';
import { mail } from '../mail.ts';
import { t } from '../words.ts';
import { deliver } from '../flows.ts';
import { homeOf } from '../fill.ts';
import type { At } from '../talk.ts';
import { clean, cannot, talk, Trouble } from '../models/adapter.ts';
import { COMPANIES, cost, priced, type Facts } from '../models/companies.ts';
import { deskOf, routes, way, type Route } from '../models/pick.ts';

type Beta = Anthropic.Beta.BetaMessageParam;
export type Msg = Beta; export type Tool = Anthropic.Beta.BetaTool; export type Block = Anthropic.Beta.BetaContentBlock;
/** Prices in US dollars for a million tokens. long: when the request is longer than 100,000 tokens. */
type Price = { in: number; out: number; read: number };
export const MODELS: Record<string, Price & { name: string; about: string; fallback: boolean; long?: Price }> = {
  'claude-opus-5-6': { name: 'Claude Opus 5.6', about: 'Understands best. For difficult questions.', in: 4, out: 20, read: .2, fallback: true },
  'claude-opus-5-5': { name: 'Claude Opus 5.5', about: 'For companies whose agreement says that nothing may be stored.', in: 4, out: 20, read: .2, fallback: true },
  'claude-sonnet-5-6': { name: 'Claude Sonnet 5.6', about: 'Good answers at half the price.', in: 2, out: 10, read: .1, fallback: true },
  'claude-haiku-5-5': { name: 'Claude Haiku 5.5', about: 'Fast and very cheap. For simple questions.', in: .1, out: .5, read: .01, fallback: false, long: { in: .5, out: 2.5, read: .05 } },
};
export const FIRST = 'claude-opus-5-6';
const OTHER: Record<string, Price> = { 'claude-opus-5': { in: 5, out: 25, read: .5 }, 'claude-opus-4-8': { in: 5, out: 25, read: .5 }, 'claude-sonnet-5-5': { in: 2, out: 10, read: .1 }, 'claude-sonnet-5': { in: 2, out: 10, read: .2 } }, HIGHEST: Price = { in: 5, out: 25, read: .5 };
type Used = { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
export function price(model: string, u: Used) {
  const m = MODELS[model], read = u.cache_read_input_tokens || 0, write = u.cache_creation_input_tokens || 0, p = m ? m.long && u.input_tokens + read + write > 100_000 ? m.long : m : OTHER[model] || HIGHEST;
  return (u.input_tokens * p.in + write * p.in * 1.25 + read * p.read + u.output_tokens * p.out) / 1e6;
}
/** What Anthropic takes for one search on the web, in US dollars. */
const SEARCH = .01;
/** An answer can be made of several tries: when one model declines, another one answers. Each try has the price of its own model. */
export function total(model: string, u: Anthropic.Beta.BetaUsage) {
  const l = (u.iterations || []).filter((i: any) => i.type === 'message' || i.type === 'fallback_message').map((i: any) => ({ model: i.model || model, u: i as Used })); if (!l.length) l.push({ model, u });
  const sum = (k: keyof Used) => l.reduce((n, x) => n + (Number(x.u[k]) || 0), 0);
  return { cost: l.reduce((n, x) => n + price(x.model, x.u), 0) + (u.server_tool_use?.web_search_requests || 0) * SEARCH, in: sum('input_tokens'), out: sum('output_tokens'), read: sum('cache_read_input_tokens'), write: sum('cache_creation_input_tokens') };
}

export type Why = 'none' | 'limit' | 'key' | 'busy' | 'refused' | 'failed';
/** again: it makes sense to try the same thing later. */
export class AiError extends Fail { why: Why; again: boolean; constructor(why: Why, message: string, again = false) { super(why === 'busy' ? 503 : 409, message); this.why = why; this.again = again } }
const LIMITS: Record<string, string> = { account: 'This account has reached its AI limit for this month', cap: 'This account has used up what the agency allows for AI this month', agency: 'The agency has reached its AI limit for this month' };

/** keys: those of other companies. key: whose key pays for the first choice; null when there is none. */
export type Setup = { model: string; key: 'own' | 'agency' | null; own: any; above: any; keys: any[] };
export async function setup(q: Q): Promise<Setup> {
  const l = await q.all('select * from ai_settings'), own = l.find(x => x.account_id), above = l.find(x => !x.account_id), s: Setup = { own, above, keys: await q.all('select * from md_keys()'), key: null, model: own?.model || above?.model || FIRST };
  const first = routes(s, '')[0]; if (first) { s.key = first.key; if (!way(s, s.model)) s.model = first.model } return s;
}
export const keyName = (id: string) => 'ai:' + id;
export const ready = async (q: Q) => { const s = await setup(q); return !!s.key || Object.values(s.own?.jobs || {}).concat(Object.values(s.above?.jobs || {})).some((j: any) => way(s, j?.model)) };
const clients = new Map<string, Anthropic>();
export const clientFor = (apiKey: string) => { let c = clients.get(apiKey); if (!c) { if (clients.size > 200) clients.clear(); clients.set(apiKey, c = new Anthropic({ apiKey, ...(config.aiApi ? { baseURL: config.aiApi } : {}), maxRetries: 2 })) } return c };

/** A rough number that is always too high: a token is about 4 letters in English and about one in other scripts. */
const tokens = (v: unknown): number => { let n = 0; const walk = (x: any) => { if (typeof x === 'string') for (let i = 0; i < x.length; i++) n += x.charCodeAt(i) > 0x24f ? 1 : .4; else if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') { if (x.type === 'base64' || x.type === 'image') { n += 6000; return } for (const [k, y] of Object.entries(x)) { n += k.length * .4 + 2; walk(y) } } }; walk(v); return Math.ceil(n) + 800 };
export type Ask = { feature: string; system: string; tools?: Tool[]; messages: Msg[]; max: number; effort?: 'low' | 'medium' | 'high'; schema?: object; model?: string | null; ref?: string | null; user?: string | null; ms?: number; retries?: number; /** Only this model, without the second choice: for trying it out. */ only?: boolean;
  /** How many searches on the web the AI may do for one answer. */ web?: number;
  /** Servers of other companies whose tools the AI may use. allow: the names of those tools. */ mcp?: { name: string; url: string; token?: string; allow: string[] }[] };
export type Answer = { text: string; json: any; blocks: Block[]; stop: string; cost: number };

/** A company that did not answer a moment ago is not asked first again for a minute, when there is a second choice. */
const down = new Map<string, number>(), spot = (r: Route) => `${r.company}:${r.row.id}`;
/** What somebody outside wrote goes to the AI between tags that say so. It must not be able to end them itself. */
export const bare = (s: unknown) => String(s ?? '').replace(/<(?=\s*\/?\s*(knowledge|ticket|review|business|conversation|message|contact|person|results)\b)/gi, '‹');
export async function ask(at: At, a: Ask): Promise<Answer> {
  let l = await tx({ scope: 'account', ...at }, async q => routes(await setup(q), a.feature, a.model)); if (a.only) l = l.filter(r => r.model === a.model).slice(0, 1); if (!l.length) throw new AiError('none', 'No AI key is connected yet');
  if (l[1] && (down.get(spot(l[0]!)) || 0) > Date.now()) l = [l[1]!, l[0]!]; let first: unknown;
  for (const [i, r] of l.entries()) {
    try { const x = await once(at, a, r, i === 0 && l.length > 1); down.delete(spot(r)); return x } catch (e) {
      const no = e instanceof AiError ? e.why : ''; if (no === 'busy' || no === 'key') { if (down.size > 5000) down.clear(); down.set(spot(r), Date.now() + 60_000) } first ??= e; if (i === l.length - 1 || !/^(busy|key|none|failed)$/.test(no) || (e as AiError).message === 'This text is too long' && l[1]!.company === r.company) throw first;
      console.error(`AI: ${r.model} did not answer (${(e as Error).message}), ${l[1]!.model} is asked now`);
    }
  }
  throw first;
}
/** What must be true before anything is charged. */
export async function guard(q: Q, at: At, feature: string, key: string, company = 'ai') {
  const bar = await barred(q, at.account, company === 'anthropic' ? 'ai' : company, true); if (bar) throw new AiError('none', bar);
  const m0 = (await q.one(`select wallet_open($1) as money, may($1, 'ai') as may`, [at.account]))!; if (!m0.may) throw new AiError('limit', 'This is not part of your plan'); if ((await q.one('select rp_over($1, $2) as x', [at.account, /^(Phone agent|Call summary)$/.test(feature) ? 'voice' : 'ai']))!.x) throw new AiError('limit', 'The AI limit of this month is reached. It can be changed under Spending limits.'); if (key === 'agency' && !m0.money) throw new AiError('limit', 'The wallet is empty. Add money to it first.');
}
export const overLimit = async (at: At, hold: string) => { if (!LIMITS[hold]) return; await warn(at, hold).catch(e => console.error('AI warning:', e.message)); throw new AiError('limit', LIMITS[hold]!) };
/** One request to one model. more: there is a second choice, so nobody should wait long for this one. */
async function once(at: At, a: Ask, way: Route, more_: boolean): Promise<Answer> {
  if (way.company !== 'anthropic') return await other(at, a, way, more_);
  const scope = { scope: 'account', ...at } as const;
  const { model, key, hold, secret } = await tx(scope, async q => {
    await guard(q, at, a.feature, way.key, way.company); const model = way.model, m = MODELS[model]!, size = tokens([a.system, a.tools, a.messages, a.schema]), p = m.long && size > 90_000 ? m.long : m, est = (size * p.in * 1.25 + a.max * p.out) / 1e6 * (a.web || a.mcp?.length ? 2 : 1) + (a.web || 0) * SEARCH; // what is found outside is read as well
    const h = (await q.one('select ai_hold($1, $2, $3, $4, $5, $6) as h', [a.feature, model, way.key, est.toFixed(6), a.ref || null, a.user || null]))!.h as string;
    return { model, key: way.key, hold: h, secret: open(way.row.key_enc, keyName(way.row.id)) };
  });
  await overLimit(at, hold);
  const began = Date.now(), done = (status: string, note: string | null, m: string, u: { cost: number; in: number; out: number; read: number; write: number }) => tx(scope, q => q.all('select ai_done($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [hold, status, note, m, u.in, u.out, u.read, u.write, u.cost.toFixed(6), Date.now() - began])), zero = { cost: 0, in: 0, out: 0, read: 0, write: 0 };
  let started = false, r: Anthropic.Beta.BetaMessage;
  const more: any[] = [...(a.web ? [{ type: 'web_search_20260318', name: 'web_search', max_uses: a.web }] : []), ...(a.mcp || []).map(m => ({ type: 'mcp_toolset', mcp_server_name: m.name, default_config: { enabled: false }, configs: Object.fromEntries(m.allow.map(n => [n, { enabled: true }])) }))], betas = [...(MODELS[model]!.fallback ? ['server-side-fallback-2026-07-01'] : []), ...(a.mcp?.length ? ['mcp-client-2026-09-15'] : [])];
  try {
    const body: any = {
      model, max_tokens: a.max, messages: clean(a.messages), system: [{ type: 'text', text: a.system, cache_control: { type: 'ephemeral' } }], output_config: { effort: a.effort || 'medium', ...(a.schema ? { format: { type: 'json_schema', schema: a.schema } } : {}) },
      ...(a.tools?.length || more.length ? { tools: [...a.tools || [], ...more] } : {}), ...(a.mcp?.length ? { mcp_servers: a.mcp.map(m => ({ type: 'url', url: m.url, name: m.name, ...(m.token ? { authorization_token: m.token } : {}) })) } : {}), ...(MODELS[model]!.fallback ? { fallbacks: 'default' } : {}), ...(betas.length ? { betas } : {}),
    }, o = { timeout: more_ && a.ms && a.ms < 60_000 ? Math.round(a.ms * .6) : a.ms || 180_000, maxRetries: more_ ? Math.min(1, a.retries ?? 1) : a.retries ?? 2 }, c = clientFor(secret);
    if (a.max > 8000) { const s = c.beta.messages.stream(body, o); s.on('streamEvent', () => { started = true }); r = await s.finalMessage() } else r = await c.beta.messages.create(body, o) as Anthropic.Beta.BetaMessage;
  } catch (e: any) {
    // Without an answer nobody knows what was charged. Then the highest price counts, so the limit stays safe.
    const lost = started || e instanceof Anthropic.APIConnectionTimeoutError, [err, note] = words(e); if (lost) await tx(scope, q => q.all('select ai_done($1, $2, $3, $4, 0, 0, 0, 0, ai_estimate($1), $5)', [hold, 'Interrupted', note, model, Date.now() - began])); else await done('Failed', note, model, zero);
    if (err.why === 'key') await setError(at, key, err.message); if (err.why === 'failed') console.error('AI:', note); throw err;
  }
  const u = total(model, r.usage), refused = r.stop_reason === 'refusal'; await done(refused ? 'Refused' : 'Done', refused ? 'The AI declined to answer this' : null, r.model || model, u);
  await warn(at).catch(e => console.error('AI warning:', e.message));
  const stop = String(r.stop_reason), text = r.content.filter(b => b.type === 'text').map(b => (b as any).text).join('').trim(), out: Answer = { text, json: null, blocks: r.content, stop, cost: u.cost };
  if (refused) throw new AiError('refused', 'The AI declined to answer this'); if (stop === 'schema_enforcement_failed') throw new AiError('failed', 'The AI gave no usable answer. Try again.', true); if (stop === 'model_context_window_exceeded') throw new AiError('failed', 'This text is too long');
  if (a.schema) { if (stop === 'max_tokens') throw new AiError('failed', 'The answer became too long. Ask for something smaller.'); const last = r.content.filter(b => b.type === 'text').at(-1) as any; try { out.json = JSON.parse(last.text) } catch { throw new AiError('failed', 'The AI gave no usable answer. Try again.', true) } }
  return out;
}
/** The same for the models of other companies. The money is set aside and written down in the same way. */
async function other(at: At, a: Ask, r: Route, more: boolean): Promise<Answer> {
  const scope = { scope: 'account', ...at } as const, own = (a.tools || []).filter(t => !(t as any).type || (t as any).type === 'custom'), web = a.web || ((a.tools || []).length > own.length ? 3 : 0), f = r.facts as Facts, name = f?.name || r.bare, no = cannot(r.company, name, f, { tools: own, messages: a.messages, web, mcp: a.mcp }, COMPANIES[r.company]); if (no) throw new AiError('failed', no); if (!priced(f)) throw new AiError('failed', `Nobody knows what ${name} costs. Enter its price in the AI settings first, so that the limits work.`);
  const size = tokens([a.system, own, a.messages, a.schema]), max = Math.min(a.max, f.most || Infinity), est = cost(f, { in: f.long && size > f.long.over * .9 ? Math.max(size, f.long.over + 1) : size, out: max, read: 0 }) * (web || a.schema ? 2 : 1) + web * SEARCH, hold = await tx(scope, async q => { await guard(q, at, a.feature, r.key, r.company); return (await q.one('select ai_hold($1, $2, $3, $4, $5, $6) as h', [a.feature, r.model, r.key, est.toFixed(6), a.ref || null, a.user || null]))!.h as string }); await overLimit(at, hold);
  const began = Date.now(), done = (status: string, note: string | null, u: { cost: number; in: number; out: number; read: number }) => tx(scope, q => q.all('select ai_done($1, $2, $3, $4, $5, $6, $7, 0, $8, $9)', [hold, status, note, r.model, u.in, u.out, u.read, u.cost.toFixed(6), Date.now() - began])), told = (text: string | null) => tx(scope, q => q.all('select md_told($1, $2)', [r.row.id, text])); let x: Awaited<ReturnType<typeof talk>>;
  try { x = await talk(deskOf(r), r.bare, { system: a.system, tools: own, messages: a.messages, max, effort: a.effort, schema: a.schema, web, ms: more && a.ms && a.ms < 60_000 ? Math.round(a.ms * .6) : a.ms || 180_000, retries: more ? Math.min(1, a.retries ?? 1) : a.retries ?? 2 }) } catch (e) {
    const t = e instanceof Trouble ? e : new Trouble('failed', 'The AI service could not do this', String((e as Error)?.message)); if (t.lost) await tx(scope, q => q.all('select ai_done($1, $2, $3, $4, 0, 0, 0, 0, ai_estimate($1), $5)', [hold, 'Interrupted', t.note.slice(0, 300), r.model, Date.now() - began])); else await done('Failed', t.note.slice(0, 300), { cost: 0, in: 0, out: 0, read: 0 });
    if (t.why === 'key') await told(t.message); if (t.why === 'failed') console.error('AI:', t.note); throw new AiError(t.why, t.message, t.again);
  }
  // A server that does not count: our own rough count is taken, which is rather too high.
  const text = x.blocks.filter(b => b.type === 'text').map(b => b.text).join('').trim(), used = x.used || { in: size, out: tokens(x.blocks.filter(b => b.type !== 'md')), read: 0 }, paid = x.cost ?? cost(f, used), refused = x.stop === 'refusal'; await done(refused ? 'Refused' : 'Done', refused ? 'The AI declined to answer this' : null, { ...used, cost: paid }); if (r.row.error) await told(null);
  await warn(at).catch(e => console.error('AI warning:', e.message));
  if (refused) throw new AiError('refused', 'The AI declined to answer this'); if (x.stop === 'schema_enforcement_failed') throw new AiError('failed', 'The AI gave no usable answer. Try again.', true); if (a.schema && x.stop === 'max_tokens') throw new AiError('failed', 'The answer became too long. Ask for something smaller.');
  return { text, json: x.json ?? null, blocks: x.blocks as Block[], stop: x.stop, cost: paid };
}
function words(e: any): [AiError, string] {
  const note = String(e?.message || 'Unknown problem').replace(/sk-[\w-]+/g, 'sk-…').slice(0, 300);
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return [new AiError('key', 'Anthropic does not accept this AI key. Check it in the settings.'), note];
  if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.InternalServerError || e instanceof Anthropic.APIConnectionError) return [new AiError('busy', 'The AI service is busy or cannot be reached. Try again in a minute.', true), note];
  if (/credit balance/i.test(note)) return [new AiError('key', 'There is no money left in the account at Anthropic'), note]; if (/retention/i.test(note)) return [new AiError('key', 'Your agreement with Anthropic does not allow this model. Choose Claude Opus 5.5 in the settings.'), note];
  return [new AiError('failed', 'The AI service could not do this'), note];
}
const setError = (at: At, key: string, text: string | null) => key === 'own' ? tx({ scope: 'account', ...at }, q => q.all('update ai_settings set error = $1 where account_id is not null', [text])) : tx({ scope: 'agency', agency: at.agency }, q => q.all('update ai_settings set error = $1 where account_id is null', [text]));

/** Asks the service whether a key works. Costs nothing. */
export async function tryKey(key: string) { try { await clientFor(key).models.list({ limit: 1 }, { timeout: 15000, maxRetries: 1 }) } catch (e) { clients.delete(key); throw words(e)[0] } }

/** Tells the admins once a month when 80% and when everything is used. */
async function warn(at: At, hit = '') {
  const month = new Date().toISOString().slice(0, 7), base = await tx({ scope: 'account', ...at }, async q => {
    const s = await setup(q), u = (await q.one('select own::float8, shared::float8, all_shared::float8 from ai_spent()'))!, cap = s.key === 'agency' ? Number((await q.one('select cap_usd from ai_caps'))?.cap_usd ?? s.above.each_usd) : Infinity, mine = Number(s.own?.limit_usd ?? 20);
    const part = Math.max(mine ? u.own / mine : 1, cap ? u.shared / cap : 1), level = hit === 'account' || hit === 'cap' || part >= 1 ? 100 : part >= .8 ? 80 : 0, was = String(s.own?.warned || ''), told = was.startsWith(month) ? Number(was.split(':')[1]) : 0;
    if (level > told) {
      await q.all(`insert into ai_settings (agency_id, account_id, model, warned) values ($1, $2, $3, $4) on conflict (agency_id, account_id) do update set warned = excluded.warned`, [at.agency, at.account, s.model, `${month}:${level}`]);
      const h = await homeOf(q, at); for (const p of await q.all(`select distinct u.id, u.email, u.lang from users u join memberships m on m.user_id = u.id where m.account_id is not null and m.role = 'admin' or m.account_id is null and m.role in ('owner', 'admin')`)) await deliver(q, at, 'mail', `ai:${month}:${level}:${p.id}`, { to: p.email, from: h.name, subject: `${t(p.lang, level === 100 ? 'The AI limit for this month is reached' : '80% of the AI limit for this month is used')}: ${h.name}`, text: `${t(p.lang, level === 100 ? 'AI agents do not answer any more until the next month begins or the limit is raised.' : 'When the limit is reached, AI agents stop until the next month.')}\n\n${h.base}/#set-ai` });
    }
    return { key: s.key, spent: u.all_shared, limit: Number(s.above?.limit_usd || 0) };
  });
  if (base.key !== 'agency') return; const level = hit === 'agency' || base.spent >= base.limit ? 100 : base.spent >= base.limit * .8 ? 80 : 0; if (!level) return;
  const l = await tx({ scope: 'agency', agency: at.agency }, async q => { const r = await q.one(`update ai_settings set warned = $1 where account_id is null and (warned not like $2 or split_part(warned, ':', 2)::int < $3) returning id`, [`${month}:${level}`, month + ':%', level]); return r ? await q.all(`select u.email, u.lang, g.name from users u join memberships m on m.user_id = u.id join agencies g on g.id = m.agency_id where m.account_id is null and m.role in ('owner', 'admin')`) : [] });
  for (const p of l) await mail(p.email, `${t(p.lang, level === 100 ? 'The AI limit for this month is reached' : '80% of the AI limit for this month is used')}: ${p.name}`, t(p.lang, level === 100 ? 'AI agents do not answer any more until the next month begins or the limit is raised.' : 'When the limit is reached, AI agents stop until the next month.'));
}
