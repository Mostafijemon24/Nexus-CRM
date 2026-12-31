// The page where an account or an agency connects AI companies, brings in their models, and says which one does which job.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AiError, ask, FIRST, setup, type Setup } from '../ai/client.ts';
import { config } from '../config.ts';
import { keep, secretOf, type At } from '../connections.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { account, agency, audit, fail, limit, oneOf, text } from '../http.ts';
import { talk } from './adapter.ts';
import { COMPANIES, KINDS, KNOWN, list, nameOf, priced, split, tidy, type Facts } from './companies.ts';
import { FILMS } from './film.ts';
import { choices, deskOf, isModel, JOBS, way } from './pick.ts';

type Who = { scope: Scope; at: At; me: any; own: boolean };
const enter = async (r: FastifyRequest): Promise<Who> => { if ((r.params as any).acc) { const c = await account(r, 'admin'); return { scope: c.scope, at: { agency: c.agency.id, account: c.account.id }, me: c.me, own: true } } const c = await agency(r); return { scope: c.scope, at: { agency: c.agency.id }, me: c.me, own: false } };
const row = (q: Q, w: Who, model = FIRST) => q.all('insert into ai_settings (agency_id, account_id, model) values ($1, $2, $3) on conflict (agency_id, account_id) do nothing', [w.at.agency, w.at.account || null, model]);
const mine = (w: Who) => `account_id is ${w.own ? 'not null' : 'null'}`, log = (q: Q, r: FastifyRequest, w: Who, what: string, item: string) => audit(q, r, w.me, what, item, { agency: w.at.agency, ...(w.at.account ? { account: w.at.account } : {}) });
const money = (v: unknown, field: string) => { const n = Number(v); return v === '' || v === null || v === undefined || !Number.isFinite(n) || n < 0 || n > 10_000 ? fail(400, 'Enter a price in US dollars for one million tokens', field) : Math.round(n * 1e6) / 1e6 };
/** The model that is taken when nothing was chosen yet. Only one with a known price. */
const START: Record<string, string> = { openai: 'openai:gpt-6-sol', gemini: 'gemini:gemini-3.8-flash', deepseek: 'deepseek:deepseek-v4-pro', groq: 'groq:openai/gpt-oss-120b' };
/** A model that may be chosen: there is a key for it, and somebody knows its price. */
export const pickable = (s: Setup, v: unknown, own: boolean, field = 'model'): string => {
  if (!isModel(v)) return fail(400, 'Choose a model', field); const [c, bare] = split(v); if (c === 'anthropic') return v; const f = own ? way(s, v)?.facts : s.keys.some(k => k.kind === c) ? { ...KNOWN[v], ...s.above?.facts?.[v] } : null; if (own ? !way(s, v) : !f) return fail(400, `${nameOf(c)} is not connected, so its models cannot be chosen`, field);
  return priced(f as Facts) ? v : fail(400, `Enter the price of ${f?.name || bare} first, so that the limits work`, field);
};
const overview = async (q: Q, w: Who) => {
  const s = await setup(q), me = w.own ? s.own : s.above, off: string[] = s.above?.rules?.off || [], shown = (k: any) => k ? { label: k.label, error: k.error, url: k.config.url || '' } : null;
  return { own: w.own, models: choices(s, !w.own), model: w.own ? s.model : s.above?.model || FIRST, other: me?.other || '', jobs: me?.jobs || {}, names: JOBS, off, inside: config.privateAi, above: w.own ? { model: s.above?.model || '', other: s.above?.other || '', jobs: s.above?.jobs || {} } : null, shared: !!s.above?.shared,
    claude: { own: me?.key_end || '', error: me?.error || null, agency: w.own && !!(s.above?.key_enc && s.above.shared) },
    companies: Object.entries(COMPANIES).map(([kind, c]) => ({ kind, name: c.name, about: c.about, help: c.key, site: c.site, web: !!c.web, pdf: !!c.pdf, mine: shown(s.keys.find(k => k.kind === kind && !!k.account_id === w.own)), agency: w.own && !!s.above?.shared && s.keys.some(k => k.kind === kind && !k.account_id), off: off.includes(kind) })),
    films: Object.entries(FILMS).map(([id, f]) => ({ id, name: f.name, company: f.company, sec: me?.facts?.[id]?.sec ?? (w.own ? s.above?.facts?.[id]?.sec : null) ?? null, known: f.price[f.sound === 'choice' ? f.qualities[0] + '+' : f.qualities[0]!], from: f.from, at: f.at })), film: { runway: { mine: shown(s.keys.find(k => k.kind === 'runway' && !!k.account_id === w.own)), agency: w.own && s.keys.some(k => k.kind === 'runway' && !k.account_id) } } };
};
const words = (e: unknown) => e instanceof AiError ? e.message : (e as any)?.why ? (e as Error).message : '';

export async function modelRoutes(app: FastifyInstance) {
  for (const P of ['/api/accounts/:acc/ai/companies', '/api/agency/ai/companies']) {
    app.get(P, async r => { const w = await enter(r); return await tx(w.scope, q => overview(q, w)) });
    app.put(P + '/:kind', async r => {
      const w = await enter(r), kind = oneOf((r.params as any).kind, KINDS, 'a company'), b = r.body as any, old = await tx(w.scope, async q => { if (w.own && ((await setup(q)).above?.rules?.off || []).includes(kind)) fail(403, 'Your agency does not allow this company'); return await q.one(`select * from connections where kind = $1 and ${mine(w)} order by created_at desc limit 1`, [kind]) }); await limit('connect:' + w.me.id, 30, 10);
      const server = kind === 'aiserver', key = String(b?.key || '').trim(), use = key || old && (!server || b?.keep) ? key || secretOf(old as any).key || '' : ''; if (!server && !key) fail(400, 'Paste the key', 'key'); if (key && !/^[\x21-\x7e]{8,400}$/.test(key)) fail(400, 'This does not look like a key. Copy it again.', 'key'); const conf: any = { ...(old?.config.limit ? { limit: old.config.limit } : {}), ...(w.own ? {} : { shared: true }), ...(server ? { url: tidy(b?.url) } : {}) };
      let x: { id: string }; try { x = await keep(w.at, kind, { key: use }, conf, null) } catch (e) { return fail(400, (e as Error).message, server ? 'url' : 'key') }
      return await tx(w.scope, async q => {
        await q.all(`delete from connections where kind = $1 and ${mine(w)} and id <> $2`, [kind, x.id]); await log(q, r, w, 'Connected an AI company', nameOf(kind)); if (kind === 'runway') return {};
        // Whoever has no other model that works starts with one of this company.
        const s = await setup(q), start = START[kind]; if (start && (w.own ? !s.key : !s.above?.key_enc && split(s.above?.model || FIRST)[0] === 'anthropic')) { await row(q, w, start); await q.all(`update ai_settings set model = $1, updated_at = now() where ${mine(w)}`, [start]); return { model: start } } return {};
      });
    });
    app.delete(P + '/:kind', async r => { const w = await enter(r), kind = oneOf((r.params as any).kind, KINDS, 'a company'); await tx(w.scope, async q => { await q.all(`delete from connections where kind = $1 and ${mine(w)}`, [kind]); await log(q, r, w, 'Removed an AI company', nameOf(kind)) }); return {} });
    /* What the company offers, with the price where somebody knows it */
    app.get(P + '/:kind/models', async r => {
      const w = await enter(r), kind = oneOf((r.params as any).kind, Object.keys(COMPANIES), 'a company'); await limit('models:' + w.me.id, 40, 10); const s = await tx(w.scope, q => setup(q)), k = w.own ? way(s, kind + ':x') : null, rowOf = w.own ? k?.row : s.keys.find(x => x.kind === kind); if (!rowOf) return fail(409, 'Connect this company first');
      const l = await list(deskOf({ row: rowOf, company: kind } as any)), facts = (w.own ? s.own : s.above)?.facts || {}, seen = new Set(l.map(x => x.id)), more = Object.keys(facts).filter(m => split(m)[0] === kind && facts[m].sec === undefined && !seen.has(split(m)[1])).map(m => ({ ...facts[m], id: split(m)[1], gone: true }));
      return { fixed: w.own && k?.key === 'agency', rows: [...more, ...l].map(x => { const id = `${kind}:${x.id}`, f = { ...x, ...(k?.key === 'agency' ? s.above?.facts?.[id] : facts[id]) }; return { id, name: f.name || x.id, about: f.about || '', in: f.in ?? null, out: f.out ?? null, read: f.read ?? null, from: f.from || '', at: f.at || '', see: f.see ?? COMPANIES[kind]!.see ?? null, tools: f.tools ?? null, added: k?.key === 'agency' ? !!s.above?.facts?.[id] || !!KNOWN[id] : !!facts[id] || !!KNOWN[id], own: !!facts[id], gone: !!(x as any).gone } }).sort((a, b) => Number(b.added) - Number(a.added) || a.name.localeCompare(b.name)) };
    });
    /* Adds a model to the choice, or changes its price */
    app.put(P + '/:kind/models', async r => {
      const w = await enter(r), kind = oneOf((r.params as any).kind, Object.keys(COMPANIES), 'a company'), b = r.body as any, id = `${kind}:${String(b?.id || '')}`; if (!isModel(id)) fail(400, 'Choose a model', 'id'); const yes = (v: unknown) => v === true || v === 'yes' ? true : v === false || v === 'no' ? false : undefined, i = money(b.in, 'in'), o = money(b.out, 'out'), k = KNOWN[id], same = k && k.in === i && k.out === o || b.from === 'openrouter.ai' && kind === 'openrouter';
      const f: Facts = { name: text(b.name || b.id, 'a name', 120, 1, 'name'), in: i, out: o, ...(b.read === '' || b.read === null || b.read === undefined ? {} : { read: money(b.read, 'read') }), from: same ? k?.from || 'openrouter.ai' : 'person', at: new Date().toISOString().slice(0, 10), ...(yes(b.see) === undefined ? {} : { see: yes(b.see) }), ...(yes(b.tools) === undefined ? {} : { tools: yes(b.tools) }) };
      await tx(w.scope, async q => { await row(q, w); const x = (await q.one(`select id, facts from ai_settings where ${mine(w)} for update`))!; if (Object.keys(x.facts).length >= 200 && !x.facts[id]) fail(400, 'There are already 200 models. Take some away first.'); await q.all('update ai_settings set facts = facts || $2::jsonb, updated_at = now() where id = $1', [x.id, JSON.stringify({ [id]: { ...f, ...(k && !same ? { long: null } : {}) } })]); await log(q, r, w, 'Saved an AI model', `${f.name}, ${i} / ${o} USD`) }); return { id };
    });
    app.delete(P + '/:kind/models', async r => { const w = await enter(r), id = `${(r.params as any).kind}:${String((r.query as any).id || '')}`; await tx(w.scope, async q => { await q.all(`update ai_settings set facts = facts - $1, updated_at = now() where ${mine(w)}`, [id]); await log(q, r, w, 'Removed an AI model', split(id)[1]) }); return {} });
    /* What a second of film costs. Empty: the price that the program knows. */
    app.put(P + '/:kind/film', async r => {
      const w = await enter(r), b = r.body as any, id = String(b?.id || ''), f = FILMS[id]; if (!f || f.company !== (r.params as any).kind) return fail(400, 'Choose a model', 'id'); const v = b.sec === '' || b.sec === null || b.sec === undefined ? null : Number(b.sec); if (v !== null && !(v > 0 && v <= 100)) fail(400, 'Enter a price in US dollars for one second', 'sec');
      await tx(w.scope, async q => { await row(q, w); await q.all(v === null ? `update ai_settings set facts = facts - $1 where ${mine(w)}` : `update ai_settings set facts = facts || jsonb_build_object($1::text, jsonb_build_object('sec', $2::numeric)) where ${mine(w)}`, v === null ? [id] : [id, v]); await log(q, r, w, 'Changed the price of a video model', `${f.name}${v === null ? '' : `, ${v} USD`}`) }); return {};
    });
    /* Which model does which job, who answers when it does not, and what accounts may use */
    app.put(P, async r => {
      const w = await enter(r), b = r.body as any; await tx(w.scope, async q => {
        const s = await setup(q), one = (v: unknown, f: string) => v ? pickable(s, v, w.own, f) : '', jobs: any = {}; for (const k of Object.keys(JOBS)) { const x = b?.jobs?.[k] || {}, m = one(x.model, `${k}-model`), o = one(x.other, `${k}-other`); if (m || o) jobs[k] = { ...(m ? { model: m } : {}), ...(o ? { other: o } : {}) } }
        const other = one(b?.other, 'other'), off = w.own ? null : { off: (Array.isArray(b?.off) ? b.off : []).filter((k: string) => k === 'anthropic' || k === 'runway' || COMPANIES[k]).slice(0, 20) }, model = b?.model ? pickable(s, b.model, w.own) : null; await row(q, w);
        await q.all(`update ai_settings set jobs = $1, other = $2, rules = coalesce($3::jsonb, rules), model = coalesce($4, model), updated_at = now() where ${mine(w)}`, [jobs, other || null, off && JSON.stringify(off), model]); await log(q, r, w, 'Chose the AI models', model ? nameOf(split(model)[0]) : '');
      }); return {};
    });
    /* A real question, so that people see whether it answers, how fast, and what it costs */
    app.post(P + '/try', async r => {
      const w = await enter(r), m = String((r.body as any)?.model || ''); if (!isModel(m)) fail(400, 'Choose a model', 'model'); await limit('aitry:' + w.me.id, 20, 10); const began = Date.now(), system = 'You are being tried out. Answer in one short, friendly sentence.', messages = [{ role: 'user' as const, content: 'Say hello and tell me which model you are.' }];
      try {
        if (w.own) { const a = await ask(w.at as { agency: string; account: string }, { feature: 'Trying a model', model: m, only: true, max: 2000, effort: 'low', system, messages, user: w.me.id, ms: 60_000, retries: 0 }); return { ok: true, text: a.text.slice(0, 600), cost: a.cost, ms: Date.now() - began } }
        const s = await tx(w.scope, q => setup(q)), [c, bare] = split(m); if (c === 'anthropic') return fail(409, 'The key is checked when you save it. A Claude model can be tried in an account.'); const k = s.keys.find(x => x.kind === c) || fail(409, 'Connect this company first'); // The agency has no wallet and no ledger of its own, so this one question is not written down.
        const a = await talk(deskOf({ row: k, company: c } as any), bare, { system, messages, max: 2000, effort: 'low', ms: 60_000, retries: 0 }); return { ok: a.stop !== 'refusal', text: a.blocks.filter(b => b.type === 'text').map(b => b.text).join('').slice(0, 600), cost: a.cost ?? null, ms: Date.now() - began };
      } catch (e) { const t = words(e); if (!t) throw e; return { ok: false, text: t, ms: Date.now() - began } }
    });
  }
}
