// Brand boards, templates that were saved, and the creator studio.
import type { FastifyInstance } from 'fastify';
import { at, crud, j } from '../crud.ts';
import { connection, service, told } from '../connections.ts';
import { tx, type Q } from '../db.ts';
import { audit, fail, limit, maybe, oneOf, text } from '../http.ts';
import { good, OutError } from '../out.ts';
import { picture, provider } from '../talk/providers.ts';
import { maker } from '../routes/designs.ts';
import { ask, ready } from '../ai/client.ts';
<<<<<<< HEAD
import { putMedia } from './media.ts';
import { NOT, rights } from '../profile/base.ts';
=======
import { kindOf, putMedia } from './media.ts';
>>>>>>> step-9

const FONTS = ['Modern', 'Friendly', 'Classic', 'Clear', 'Hanken Grotesk'], hex = (v: unknown, d = '') => /^#[0-9a-f]{6}$/i.test(String(v)) ? String(v).toLowerCase() : d, pic = (v: unknown) => /^\/a\/[0-9a-f-]{36}$/.test(String(v)) ? String(v) : '';
export const PICTURES = 'openai_images', SIZES = ['1080x1080', '1080x1350', '1080x1920', '1200x628', '1920x1080', '1280x720'];
service(PICTURES, { name: 'OpenAI pictures', about: 'Makes pictures from a description, with your own key at OpenAI. OpenAI bills you for each picture.', icon: 'image', keys: [['key', 'API key', true, 'You find it at platform.openai.com under API keys.']], check: async (use: any) => { good(await use.call('https://api.openai.com/v1/models/gpt-image-1', { headers: { authorization: 'Bearer ' + use.secret.key } }), 'OpenAI did not accept this key'); return { label: 'OpenAI' } } });
/** How the business wants to sound, for everything that AI writes. */
export const voiceOf = async (q: Q) => { const v = (await q.one('select data from brands where is_default limit 1'))?.data?.voice; return !v ? '' : [v.tone && `Tone: ${v.tone}`, v.say && `Words and phrases to use: ${v.say}`, v.avoid && `Never use: ${v.avoid}`].filter(Boolean).join('\n') };
export async function brands(app: FastifyInstance) {
  crud(app, { path: 'web/brands', table: 'brands', what: 'a brand board', order: 'x.is_default desc, lower(x.name)', search: ['x.name'], max: 50,
    read: async (b, q, c, old) => {
      if (!c.top && !(await rights(q, c.agency.id)).brand) fail(403, NOT);
      await q.all('select pg_advisory_xact_lock(hashtext($1))', ['brands:' + c.account.id]); const d = b.data || {}, v = d.voice || {}, first = !await q.one('select 1 from brands where is_default and id is distinct from $1', [old?.id || null]), def = first || !!b.is_default; if (def) await q.all('update brands set is_default = false where is_default and id is distinct from $1', [old?.id || null]);
      return { name: text(b.name, 'a name', 80, 1, 'name'), is_default: def, updated_at: new Date(), data: j({ c: hex(d.c, '#2f5bff'), ink: hex(d.ink, '#161a2b'), paper: hex(d.paper, '#ffffff'), bg: hex(d.bg, '#f1f3f9'), more: (Array.isArray(d.more) ? d.more : []).map((x: unknown) => hex(x)).filter(Boolean).slice(0, 8), ff: FONTS.includes(d.ff) ? d.ff : 'Hanken Grotesk', hf: FONTS.includes(d.hf) ? d.hf : 'Hanken Grotesk', r: Math.min(40, Math.max(0, Math.round(Number(d.r)) || 0)), logo: pic(d.logo), mark: pic(d.mark), dark: pic(d.dark === undefined ? old?.data?.dark : d.dark), voice: { tone: maybe(v.tone, 'tone', 300) || '', say: maybe(v.say, 'say', 500) || '', avoid: maybe(v.avoid, 'avoid', 500) || '' } }) };
    }, gone: async (q, _c, x) => { if (x.is_default) await q.all('update brands set is_default = true where id = (select id from brands where id <> $1 order by created_at limit 1)', [x.id]) } });

  /* Own templates. Whoever opens the gallery gets them with the ones of the program. */
  const T = '/api/accounts/:acc/web/templates', TK = ['page', 'email', 'form', 'survey', 'quiz', 'site', 'funnel'] as const;
  app.get(T, async r => { const c = await maker(r), k = String((r.query as any).kind || ''); return await tx(c.scope, async q => ({ rows: await q.all('select id, kind, name, data, created_at from web_templates where ($1 = \'\' or kind = $1) order by created_at desc limit 200', [k]) })) });
  app.post(T, { bodyLimit: 4e6 }, async r => { const c = await maker(r), b = r.body as any, kind = oneOf(b?.kind, TK, 'a kind'), d = b?.data; if (!d || typeof d !== 'object' || JSON.stringify(d).length > 3e6 || !(Array.isArray(d.steps) || Array.isArray(d.pages))) return fail(400, 'This request is not complete'); return await tx(c.scope, async q => { if ((await q.one('select count(*)::int n from web_templates'))!.n >= 200) fail(409, 'There is no room for more of these'); const x = await q.one('insert into web_templates (agency_id, account_id, kind, name, data) values ($1, $2, $3, $4, $5) returning id', [c.agency.id, c.account.id, kind, text(b.name, 'a name', 120, 1, 'name'), d]); await audit(q, r, c.me, 'Saved a template', b.name, at(c)); return x }) });
  app.delete(T + '/:id', async r => { const c = await maker(r); await tx(c.scope, async q => { const x = await q.one('delete from web_templates where id::text = $1 returning name', [(r.params as any).id]); if (!x) return fail(404, 'Not found'); await audit(q, r, c.me, 'Deleted a template', x.name, at(c)) }); return {} });

  /* Creator studio */
  crud(app, { path: 'web/creations', table: 'creations', what: 'a design', order: 'x.updated_at desc', search: ['x.name'], filter: { kind: 'x.kind = ?' }, max: 2000,
    read: b => { const d = b.data || {}; if (JSON.stringify(d).length > 400_000 || !Array.isArray(d.pages) || d.pages.length > 10) fail(400, 'This is too large to save. Put fewer pictures in it.'); return { name: text(b.name, 'a name', 120, 1, 'name'), kind: oneOf(b.kind, ['Graphic', 'Image', 'Video', 'Carousel'] as const, 'a type'), size: oneOf(b.size, SIZES, 'a size'), about: maybe(b.about, 'about', 1000) || '', data: j(d), updated_at: new Date() } },
    extra: async (q, c) => ({ brands: await q.all('select id, name, data, is_default from brands order by is_default desc, lower(name)'), pictures: !!await q.one('select 1 from connections where kind = $1 and user_id is null', [PICTURES]) || !!await q.one(`select 1 from md_keys() where kind in ('openai', 'gemini')`), ai: await ready(q), business: { name: c.account.name } }) });
  /** A picture from a description. The key belongs to the account, and so does the bill. */
  app.post('/api/accounts/:acc/web/picture', async r => {
    const c = await maker(r), b = r.body as any, about = text(b?.about, 'what the picture should show', 1000, 3, 'about'), size = ['1024x1024', '1024x1536', '1536x1024'].includes(b?.size) ? b.size : '1024x1024'; await limit('picture:' + c.account.id, 30, 60); const u = await connection(at(c), PICTURES), [wide, tall] = [size === '1536x1024', size === '1024x1536'], keep = async (d: Buffer) => { const type = kindOf(d); if (!type || !/^image\/(png|jpeg|webp)$/.test(type) || d.length > 8e6) return fail(502, 'No picture came back'); const [w, h] = size.split('x').map(Number); return await tx(c.scope, async q => { const f = await putMedia(q, c, { name: about.slice(0, 80), type, data: d, size: d.length, wide: w, high: h }); await audit(q, r, c.me, 'Made a picture with AI', about.slice(0, 100), at(c)); return { url: '/a/' + f.id } }) };
    // Without a key only for this, the keys for all AI work are used: the company that was chosen for pictures first.
    if (!u?.row) { const first = await tx(c.scope, q => q.one(`select data->>'picture' as picture from talk_settings where account_id = app_account()`)), p = await provider(at(c), first?.picture === 'gemini' ? ['gemini', 'openai'] : ['openai', 'gemini']); if (!p) return fail(409, 'Connect OpenAI or Google Gemini first, in AI settings'); return await keep(await picture(at(c), p, about, wide ? 'wide' : tall ? 'tall' : 'square').catch(e => e instanceof OutError ? fail(502, e.message) : Promise.reject(e))) }
    const x = await u.call('https://api.openai.com/v1/images/generations', { json: { model: 'gpt-image-1', prompt: about, size, n: 1 }, headers: { authorization: 'Bearer ' + u.secret.key }, ms: 120_000 }).catch(e => fail(502, e.message)); if (!x.ok) { const m = String(x.json?.error?.message || 'OpenAI refused this').slice(0, 300); if (x.status === 401) await told(at(c), u.row.id, m); return fail(502, m) }
    const d = Buffer.from(String(x.json?.data?.[0]?.b64_json || ''), 'base64'); if (d.subarray(0, 4).toString('hex') !== '89504e47' || d.length > 8e6) return fail(502, 'OpenAI sent no picture'); const [w, h] = size.split('x').map(Number); return await tx(c.scope, async q => { const f = await putMedia(q, c, { name: about.slice(0, 80), type: 'image/png', data: d, size: d.length, wide: w, high: h }); await audit(q, r, c.me, 'Made a picture with AI', about.slice(0, 100), at(c)); return { url: '/a/' + f.id } });
  });
  /** Words for a graphic or the slides of a carousel. */
  app.post('/api/accounts/:acc/web/words', async r => {
    const c = await maker(r), b = r.body as any, about = text(b?.about, 'what it is about', 1000, 3, 'about'), n = Math.min(8, Math.max(1, Math.round(Number(b?.slides)) || 1)); await limit('aimake:' + c.account.id, 40, 60); const voice = await tx(c.scope, voiceOf);
    const o = await ask(at(c), { feature: 'Creator studio', user: c.me.id, max: 2000, system: `You write the few words that stand on social media pictures. Headlines have at most 8 words, texts at most 20. Never invent facts, prices, numbers or opinions of customers. No exclamation marks.${voice ? `\nHow this business sounds:\n${voice}` : ''}`, messages: [{ role: 'user', content: `Business: ${c.account.name}\nMake ${n} ${n > 1 ? 'slides that belong together' : 'picture'} about: ${about}` }], schema: { type: 'object', additionalProperties: false, required: ['slides'], properties: { slides: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title', 'text'], properties: { title: { type: 'string' }, text: { type: 'string' } } } } } } });
    return { slides: (Array.isArray(o.json?.slides) ? o.json.slides : []).slice(0, n).map((x: any) => ({ title: String(x?.title || '').slice(0, 120), text: String(x?.text || '').slice(0, 300) })) };
  });
}
