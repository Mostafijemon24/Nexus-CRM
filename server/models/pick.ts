// Which model of which company does a job: what the agent says, then what the account chose, then what the agency chose. And who answers when the first one does not.
import { FIRST, keyName, MODELS, type Setup } from '../ai/client.ts';
import { open } from '../crypto.ts';
import { secretOf } from '../connections.ts';
import { COMPANIES, KNOWN, priced, split, type Desk, type Facts } from './companies.ts';

/** Jobs as people see them. */
export const JOBS: Record<string, string> = { chat: 'Agents that write with customers', voice: 'Phone agents', write: 'Writing texts', build: 'Building pages, forms and automations', sum: 'Summaries and reports', score: 'Decisions and scoring' };
const OF: Record<string, string> = { 'Website chat': 'chat', 'Email agent': 'chat', 'Text messages': 'chat', 'Testing an agent': 'chat', 'Agent test: customer': 'chat', 'Background agent': 'chat', 'Ask AI': 'chat', 'Phone agent': 'voice', 'Call summary': 'sum', 'Summary of a contact': 'sum', 'Report explained': 'sum', 'Call report': 'sum', 'Automation: decision': 'score', 'Agent: decision': 'score', 'Agent test: judge': 'score', 'Mood of reviews': 'score', 'Business card': 'score', Receipt: 'score', 'Describe an agent': 'write', 'Suggested answer': 'chat', 'Form with AI': 'build', 'Design by chat': 'build', 'Page with AI': 'build', 'Email with AI': 'build', 'Automation with AI': 'build', 'Course with AI': 'build' };
export const jobOf = (feature: string) => OF[feature] || (/phone|voice|whatsapp call/i.test(feature) ? 'voice' : /agent|chat|messenger|instagram|whatsapp$/i.test(feature) ? 'chat' : 'write');
/** Whether this can be the name of a model. Whether it may be used is decided when it is used. */
export const isModel = (v: unknown): v is string => { const [c, m] = split(String(v || '')); return c === 'anthropic' ? !!MODELS[m] : !!COMPANIES[c] && /^[\w.:/@+~-]{1,160}$/.test(m) };
export type Route = { model: string; company: string; bare: string; key: 'own' | 'agency'; row: any; facts?: Facts };
/** The way to a model for this account, or null when there is no key for it or the agency does not allow its company. */
export function way(s: Setup, model: unknown): Route | null {
  if (!isModel(model)) return null; const [company, bare] = split(model); if ((s.above?.rules?.off || []).includes(company)) return null;
  if (company === 'anthropic') { const row = s.own?.key_enc ? s.own : s.above?.key_enc && s.above.shared ? s.above : null; return row && { model, company, bare, key: row === s.own ? 'own' : 'agency', row } }
  const l = s.keys.filter(k => k.kind === company), row = l.find(k => k.account_id) || (s.above?.shared ? l.find(k => !k.account_id) : null); if (!row) return null; const key = row.account_id ? 'own' as const : 'agency' as const;
  return { model, company, bare, key, row, facts: factsOf(s, model, key) };
}
/** On the key of the agency only the agency says what a model costs, otherwise an account could set its own price to nothing. */
export const factsOf = (s: Setup, model: string, key: 'own' | 'agency'): Facts | undefined => { const f = (key === 'own' ? s.own?.facts?.[model] : null) || s.above?.facts?.[model]; return f || KNOWN[model] ? { ...KNOWN[model], ...f } : undefined };
export function routes(s: Setup, feature: string, wish?: string | null): Route[] {
  const j = jobOf(feature), a = s.own?.jobs?.[j] || {}, b = s.above?.jobs?.[j] || {}, first = [wish, a.model, b.model, s.own?.model, s.above?.model, FIRST].map(m => way(s, m)).find(Boolean), second = [a.other, b.other, s.own?.other, s.above?.other].map(m => way(s, m)).find(x => x && x.model !== first?.model);
  return [first, second].filter(Boolean) as Route[];
}
/** How to speak with the company. Only for the moment of the request. */
export const deskOf = (r: Route): Desk => { if (r.company === 'anthropic') return { company: r.company, key: open(r.row.key_enc, keyName(r.row.id)) }; const x = secretOf(r.row); return { company: r.company, key: x.key || '', url: r.row.config.url } };
export type Choice = { id: string; name: string; about: string; company: string; in: number | null; out: number | null; from: string; at: string };
/** Models to choose from: those of Claude, and those of every company with a key that have a price or were added. */
export function choices(s: Setup, all = false): Choice[] {
  const has = (c: string) => all ? s.keys.some(k => k.kind === c) : !!way(s, c + ':x'), off = all ? [] : s.above?.rules?.off || [], words = (f: any) => Object.keys(f || {}).filter(m => f[m].sec === undefined), ids = new Set([...Object.keys(KNOWN), ...words(s.above?.facts), ...words(s.own?.facts)]);
  return [...(off.includes('anthropic') ? [] : Object.entries(MODELS).map(([id, m]) => ({ id, name: m.name, about: m.about, company: 'anthropic', in: m.in, out: m.out, from: 'claude.com', at: '' }))), ...[...ids].filter(m => isModel(m) && has(split(m)[0])).map(id => { const [c, bare] = split(id), f = all ? { ...KNOWN[id], ...s.above?.facts?.[id] } as Facts : way(s, id)?.facts; return { id, name: f?.name || bare, about: f?.about || '', company: c, in: priced(f) ? f.in : null, out: priced(f) ? f.out : null, from: f?.from || '', at: f?.at || '' } })];
}
