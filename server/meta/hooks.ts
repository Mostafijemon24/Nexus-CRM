// The addresses that Meta calls. Nothing is believed before its signature is checked with the secret of the app.
import type { FastifyInstance } from 'fastify';
import { open, same } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { fail, isId } from '../http.ts';
import { type Channel } from '../talk.ts';
import { signKey } from './base.ts';
import { signOf, verifyWord } from './graph.ts';
import { keepNews, pieces, soonNews } from './in.ts';

const SYS = { scope: 'system' } as const, equal = (a: string, b: string) => same(Buffer.from(a), Buffer.from(b));
type Owner = { word: string; key: string; to: (q: Q, id: string, wa: boolean) => Promise<Channel[]> };
async function owner(kind: string, id: string): Promise<Owner | null> {
  if (kind === 'app') { const k = isId(id) ? await tx(SYS, q => q.one('select id, secret_enc from app_keys where id = $1', [id])) : null; if (!k) return null; const key = open(k.secret_enc, 'app:' + k.id); return { word: verifyWord(k.id, key), key, to: (q, x, wa) => q.all<Channel>(wa ? `select * from channels where kind = 'whatsapp' and app = $1 and config->>'waba' = $2` : `select * from channels where kind = 'meta' and app = $1 and exists (select 1 from jsonb_array_elements(config->'pages') p where (p->>'on')::boolean and $2 in (p->>'id', p->>'ig'))`, [k.id, x]) } }
  const c = kind === 'own' && /^[0-9a-f]{48}$/.test(id) ? await tx({ scope: 'auth' }, q => q.one<any>(`select * from channels where hook = $1 and kind in ('whatsapp', 'meta')`, [id])) : null; if (!c) return null; const key = await tx(SYS, q => signKey(q, c)); if (!key) return null;
  return { word: verifyWord(c.hook, key), key, to: async (_q, x) => (c.kind === 'whatsapp' ? c.config.waba === x : c.config.pages?.some((p: any) => p.on && [p.id, p.ig].includes(x))) ? [c] : [] };
}
export default async function (app: FastifyInstance) {
  app.removeAllContentTypeParsers(); app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 3 * 1048576 }, (_r, b, done) => done(null, b));
  app.get('/hooks/meta/:kind/:id', async (r, p) => { const { kind, id } = r.params as any, z = r.query as Record<string, string>, o = await owner(kind, id); if (!o || z['hub.mode'] !== 'subscribe' || !equal(String(z['hub.verify_token'] || ''), o.word)) return fail(403, 'This word does not fit'); return p.type('text/plain').send(String(z['hub.challenge'] || '').slice(0, 200)) });
  app.post('/hooks/meta/:kind/:id', async (r, p) => {
    const { kind, id } = r.params as any, o = await owner(kind, id); if (!o) return fail(404, 'Not found'); const raw = Buffer.isBuffer(r.body) ? r.body : Buffer.alloc(0); if (!equal(String(r.headers['x-hub-signature-256'] || ''), signOf(raw, o.key))) return fail(403, 'This request was not signed by Meta');
    let b: any; try { b = JSON.parse(raw.toString('utf8')) } catch { return fail(400, 'This is not JSON') } const l = pieces(b), wa = b?.object === 'whatsapp_business_account', go: [Channel, string[], boolean][] = [];
    await tx(SYS, async q => { for (const to of new Set(l.map(x => x.to))) for (const c of await o.to(q, to, wa)) for (const call of [true, false]) { const some = l.filter(x => x.to === to && (x.what === 'wa_call') === call); if (some.length) go.push([c, await keepNews(q, c, some), call]) } });
    for (const [c, ids, call] of go) soonNews(call ? c.id + ':calls' : c.id, /* a call must not wait for a large file */ { agency: c.agency_id, account: c.account_id }, ids); return p.type('text/plain').send('ok');
  });
}
