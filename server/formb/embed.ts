// One script for one form on any website: inside the text, as a window, from the side, as a bar, or behind a button.
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { tx } from '../db.ts';
import { homeOf } from '../fill.ts';
import { find } from '../routes/public.ts';
import { draw } from '../draw.ts';
import { t } from '../words.ts';

const SHOW = readFileSync(new URL('../../web/js/form-embed.js', import.meta.url), 'utf8');
export async function embedRoutes(app: FastifyInstance) {
  app.get('/f/:slug/embed.js', async (r, p) => {
    const head = () => p.type('text/javascript; charset=utf-8').header('cache-control', 'public, max-age=300').header('cross-origin-resource-policy', 'cross-origin'); let x; try { x = await find(r, 'forms', { slug: String((r.params as any).slug).toLowerCase() }) } catch { return head().code(404).send('') }
    const cfg = await tx(x.scope, async q => { const h = await homeOf(q, x.at), f = (await q.one('select slug, name, live from forms where id = $1', [x.id]))!, l = f.live.lang || h.lang, c = /^#[0-9a-f]{6}$/i.test(f.live.th?.c) ? f.live.th.c : '#2f5bff'; return { base: h.base, slug: f.slug, name: f.live.title || f.name, close: t(l, 'Close'), text: t(l, 'Contact us'), c, ink: draw.inkOn(c) } });
    return head().send(`(()=>{const cfg=${JSON.stringify(cfg).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, '')};\n${SHOW}\n})()`);
  });
}
