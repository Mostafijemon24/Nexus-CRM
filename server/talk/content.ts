// Texts and pictures in the voice of the business, and the page where the keys of all providers are kept.
import type { FastifyInstance } from 'fastify';
import { NAMES } from '../ai/agent.ts';
import { ask, ready, setup } from '../ai/client.ts';
import { business } from '../ai/make.ts';
import { keep } from '../connections.ts';
import { sha } from '../crypto.ts';
import { at as atOf, j } from '../crud.ts';
import { tx } from '../db.ts';
import { account, audit, fail, id, limit, oneOf, text } from '../http.ts';
import { channel, twilioOf } from '../talk.ts';
import { conf, saveConf } from './reports.ts';
import { picture, provider, UNIT, usedNow } from './providers.ts';

export const KINDS: Record<string, string> = { 'Social post': 'A post for social networks: a first line that makes people stop, two to four short sentences, a call to act, and at most three fitting hashtags.', Email: 'An email to customers: title is the subject; the text has a greeting with {{first_name}}, short paragraphs and one clear call to act.', 'Blog outline': 'The outline of a blog article: title is the headline; the text has an introduction in one sentence, five to eight headings with two or three points each, and an ending.', 'Ad copy': 'An ad: title is a headline of at most 30 letters; the text is a description of at most 90 letters, and in a second paragraph a longer text of at most 125 letters.', SMS: 'A text message of at most 160 letters with one call to act.' };
const TONES = ['Friendly', 'Professional', 'Playful'];
export async function contentRoutes(app: FastifyInstance) {
  const U = '/api/accounts/:acc/content', maker = async (r: any, need: 'any' | 'admin' = 'any') => { const c = await account(r, need); if (c.onlyMine) fail(403, 'You do not have access to this'); return c };
  app.get(U, async r => { const c = await maker(r), z = r.query as any, off = Math.max(0, Math.floor(Number(z.offset)) || 0), k = await tx(c.scope, conf), p = await provider(atOf(c), k.picture ? [k.picture] : ['openai', 'gemini']); return await tx(c.scope, async q => ({ rows: await q.all(`select m.*, u.name as who from made_texts m left join users u on u.id = m.user_id order by m.at desc limit 50 offset ${off}`), total: (await q.one('select count(*)::int as n from made_texts'))!.n, ai: await ready(q), pictures: p?.kind || null, voice: k.voice, langs: NAMES, lang: c.account.profile?.lang || 'en' })) });
  app.put(U + '/voice', async r => { const c = await maker(r, 'admin'); await tx(c.scope, q => saveConf(q, atOf(c), { voice: String((r.body as any)?.voice || '').replace(/\0/g, '').trim().slice(0, 4000) })); return {} });
  app.post(U, async r => {
    const c = await maker(r), b = r.body as any, at = atOf(c), kind = oneOf(b?.kind, [...Object.keys(KINDS), 'Image'], 'what to make'), about = text(b?.about, 'topic', 3000, 3, 'about'), tone = oneOf(b?.tone || 'Friendly', TONES, 'a tone'), lang = NAMES[b?.lang] ? b.lang as string : 'en', n = Math.min(3, Math.max(1, Math.round(Number(b?.n)) || 1)); await limit('content:' + c.me.id, 40, 60);
    const save = (texts: object[], asset: string | null) => tx(c.scope, async q => (await q.one('insert into made_texts (agency_id, account_id, kind, about, tone, lang, texts, asset_id, user_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *', [at.agency, at.account, kind, about, tone, lang, j(texts), asset, c.me.id]))!);
    if (kind === 'Image') {
      const k = await tx(c.scope, conf), p = await provider(at, k.picture ? [k.picture] : ['openai', 'gemini']); if (!p) return fail(409, 'Connect OpenAI or Google Gemini first to make pictures'); const size = oneOf(b.size || 'square', ['square', 'wide', 'tall'], 'a format') as 'square' | 'wide' | 'tall';
      let d: Buffer; try { d = await picture(at, p, `${about}${k.voice ? `\n\nThe style of the brand: ${k.voice}` : ''}`, size) } catch (e) { return fail(409, (e as Error).message) } const type = d.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png' : d[0] === 255 && d[1] === 216 ? 'image/jpeg' : d.subarray(0, 4).toString() === 'RIFF' && d.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : null; if (!type || d.length > 12e6) return fail(409, 'The provider sent no usable picture');
      const a = (await tx(c.scope, q => q.one('insert into assets (agency_id, account_id, name, type, size, sha, data) values ($1, $2, $3, $4, $5, $6, $7) on conflict (account_id, sha) do update set name = assets.name returning id', [at.agency, at.account, about.slice(0, 100), type, d.length, sha(d), d])))!.id; return await save([], a);
    }
    const x = await tx(c.scope, async q => ({ b: await business(q, at, about), k: await conf(q) })), a = await ask(at, { feature: 'Content', user: c.me.id, max: 6000, effort: 'medium', system: `You write for a business. ${KINDS[kind]} Write like a good copywriter: concrete, short, without empty praise and without exclamation marks in every sentence. Never invent facts about the business: no opinions of customers, numbers, prices or addresses that you were not given. Where one is needed, leave a gap in square brackets. Plain text without markup.\n\nTone: ${tone}.${x.k.voice ? `\n\nThe voice of the brand:\n${x.k.voice}` : ''}\n\n<business>\n${x.b.text}\n</business>`, messages: [{ role: 'user', content: `Write in ${NAMES[lang]}. Write ${n} clearly different version${n > 1 ? 's' : ''} about:\n${about}` }], schema: { type: 'object', properties: { versions: { type: 'array', items: { type: 'object', properties: { title: { type: 'string', description: 'Empty when this kind of text has no title' }, text: { type: 'string' } }, required: ['title', 'text'], additionalProperties: false } } }, required: ['versions'], additionalProperties: false } });
    const l = (a.json.versions || []).slice(0, n).map((v: any) => ({ title: String(v.title || '').slice(0, 300), text: String(v.text || '').slice(0, 20000) })).filter((v: any) => v.text); if (!l.length) fail(409, 'The AI gave no usable answer. Try again.'); return await save(l, null);
  });
  /** An SMS text becomes a saved reply. */
  app.post(U + '/:id/snippet', async r => { const c = await maker(r); return await tx(c.scope, async q => { const x = await q.one('select * from made_texts where id = $1', [id((r.params as any).id)]), t = x?.texts[Number((r.body as any)?.n) || 0]; if (!t) return fail(404, 'Not found'); return await q.one('insert into snippets (agency_id, account_id, name, body) values ($1, $2, $3, $4) returning id', [c.agency.id, c.account.id, x!.about.slice(0, 80), t.text.slice(0, 5000)]) }) });
  app.delete(U + '/:id', async r => { const c = await maker(r); await tx(c.scope, q => q.all('delete from made_texts where id = $1 and ($2 or user_id = $3)', [id((r.params as any).id), c.admin, c.me.id])); return {} });

  /* Keys of all providers */
  const P = '/api/accounts/:acc/providers';
  app.get(P, async r => {
    const c = await account(r, 'admin'), at = atOf(c), above = await tx({ scope: 'agency', agency: c.agency.id }, q => q.all(`select kind, label, config, error from connections where account_id is null and kind = any($1)`, [Object.keys(UNIT)])); return await tx(c.scope, async q => {
      const own = await q.all(`select id, kind, label, config, error, checked_at from connections where account_id is not null and kind = any($1)`, [Object.keys(UNIT)]), s = await setup(q), tw = await twilioOf(q), phones = await q.all(`select company, coalesce(config->>'name', config->>'sid') as label, error from channels where company <> 'twilio' and (kind = 'twilio' or kind like 'phone-%') order by created_at`), em = await channel(q, 'email'), k = await conf(q), keys: any = {};
      for (const kind of Object.keys(UNIT)) { const o = own.find(x => x.kind === kind), a = above.find(x => x.kind === kind), sh = a?.config.shared; keys[kind] = { own: o ? { id: o.id, label: o.label, limit: Number(o.config.limit) || 0, error: o.error } : null, agency: a && (sh || c.top) ? { label: c.top ? a.label : '', shared: !!sh, limit: Number(a.config.limit) || 0, error: a.error } : null, used: await usedNow(q, kind), unit: UNIT[kind] } }
      return { top: c.top, keys, use: { speech: k.speech, picture: k.picture }, anthropic: s.own?.key_enc ? 'own' : s.above?.key_enc && s.above.shared ? 'agency' : null, more: s.keys.some(x => !UNIT[x.kind]), model: s.model, phones, twilio: tw ? { label: tw.config.name || tw.config.sid?.slice(-4) || '', error: tw.error } : null, email: em ? { label: em.config.address, error: em.error } : null };
    });
  });
  app.put(P + '/:kind', async r => {
    const c = await account(r, 'admin'), kind = oneOf((r.params as any).kind, Object.keys(UNIT), 'a provider'), b = r.body as any, all = b?.for === 'all', at = all ? { agency: c.agency.id } : atOf(c), max = Math.min(1e9, Math.max(0, Math.round(Number(b?.limit)) || 0)); if (all && !c.top) fail(403, 'Only the agency can share a key with all sub-accounts'); await limit('connect:' + c.me.id, 30, 10); const S = all ? { scope: 'agency', agency: c.agency.id } as const : c.scope, W = `kind = $1 and account_id is ${all ? 'null' : 'not null'}`;
    if (String(b?.key || '').trim()) { let x: { id: string }; try { x = await keep(at, kind, { key: text(b.key, 'key', 400, 8, 'key') }, { limit: max, ...(all ? { shared: true } : {}) }, null) } catch (e) { return fail(400, (e as Error).message, 'key') } await tx(S, q => q.all(`delete from connections where ${W} and id <> $2`, [kind, x.id])) }
    else if (!await tx(S, q => q.one(`update connections set config = config || $2 where ${W} returning id`, [kind, { limit: max, ...(all ? { shared: true } : {}) }]))) fail(400, 'Paste the key', 'key');
    await tx(c.scope, q => audit(q, r, c.me, 'Saved provider keys', kind, at)); return {};
  });
  app.delete(P + '/:kind', async r => { const c = await account(r, 'admin'), kind = oneOf((r.params as any).kind, Object.keys(UNIT), 'a provider'), all = (r.query as any).for === 'all'; if (all && !c.top) fail(403, 'Only the agency can share a key with all sub-accounts'); await tx(all ? { scope: 'agency', agency: c.agency.id } : c.scope, q => q.all(`delete from connections where kind = $1 and account_id is ${all ? 'null' : 'not null'}`, [kind])); await tx(c.scope, q => audit(q, r, c.me, 'Removed provider keys', kind, atOf(c))); return {} });
  app.put(P, async r => { const c = await account(r, 'admin'), b = r.body as any; await tx(c.scope, q => saveConf(q, atOf(c), { speech: oneOf(b?.speech || '', ['', 'deepgram', 'openai'], 'a provider'), picture: oneOf(b?.picture || '', ['', 'openai', 'gemini'], 'a provider') })); return {} });
}
