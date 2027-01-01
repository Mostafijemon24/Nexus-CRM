// The program in the browser, sent in one piece. The files in web/ stay apart for people who work on them; here they are put together, packed small, and given an address with their own fingerprint.
// That address never changes its content, so a browser keeps it and asks only for the small first page. A new version has a new address.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { config } from './config.ts';

const br = promisify(brotliCompress), gz = promisify(gzip), mark = (t: string) => createHash('sha256').update(t).digest('hex').slice(0, 16), KEEP = 'public, max-age=31536000, immutable';
type Piece = { type: string; text: string; br?: Promise<Buffer>; gz?: Promise<Buffer> };
const piece = (type: string, text: string): Piece => ({ type: type + '; charset=utf-8', text });
async function put(r: FastifyRequest, p: FastifyReply, x: Piece, cache: string) {
  const ok = String(r.headers['accept-encoding'] || ''), b = Buffer.from(x.text); p.type(x.type).header('cache-control', cache).header('vary', 'accept-encoding');
  if (/\bbr\b/.test(ok)) return p.header('content-encoding', 'br').send(await (x.br ??= br(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_SIZE_HINT]: b.length } })));
  if (/\bgzip\b/.test(ok)) return p.header('content-encoding', 'gzip').send(await (x.gz ??= gz(b, { level: 6 }))); return p.send(b);
}
/** One page of the program with its scripts and styles put together in the order in which they stand in it. */
export function pack(web: string, name: string) {
  const html = readFileSync(web + name, 'utf8'), get = (kind: RegExp) => [...html.matchAll(kind)].map(m => m[1]!), js = get(/<script src="(\/js\/[^"]+)"><\/script>/g), css = get(/<link rel="stylesheet" href="(\/css\/[^"]+)">/g);
  // A line of its own after each file, in case one ends with a comment.
  const J = js.map(f => readFileSync(web + f.slice(1), 'utf8')).join('\n;\n'), C = css.map(f => readFileSync(web + f.slice(1), 'utf8')).join('\n'), j = `/js/all-${mark(J)}.js`, c = `/css/all-${mark(C)}.css`; let a = 0, b = 0;
  const words = readdirSync(web + 'js/lang').sort().map(f => readFileSync(web + 'js/lang/' + f, 'utf8')).join();
  const page = html.replace(/<link rel="stylesheet" href="\/css\/[^"]+">\n?/g, () => a++ ? '' : `<link rel="stylesheet" href="${c}">`).replace(/<script src="\/js\/[^"]+"><\/script>\n?/g, () => b++ ? '' : `<script src="${j}" defer></script>`).replace('<html ', `<html data-words="${mark(words)}" `);
  return { page: piece('text/html', page), tag: `"${mark(page)}"`, files: new Map([[j, piece('text/javascript', J)], [c, piece('text/css', C)]]), from: [name, ...js, ...css].map(f => web + f.replace(/^\//, '')) };
}
export default function assets(app: FastifyInstance, web: string) {
  let now: ReturnType<typeof pack> | undefined, at = 0, seen = 0; const words = new Map<string, Piece & { at: number; mark: string }>();
  // While somebody works on the program, a changed file counts after a second. On a real server the files never change while it runs.
  const all = () => { if (now && (config.https || Date.now() - at < 1000)) return now; at = Date.now(); const t = now ? now.from.reduce((n, f) => Math.max(n, statSync(f).mtimeMs), 0) : 1; if (!now || t !== seen) { now = pack(web, 'index.html'); seen = now.from.reduce((n, f) => Math.max(n, statSync(f).mtimeMs), 0) } return now };
  app.get('/', async (r, p) => { const x = all(); p.header('etag', x.tag); if (r.headers['if-none-match'] === x.tag) return p.status(304).header('cache-control', 'no-cache').send(); return put(r, p, x.page, 'no-cache') });
  const file = async (r: FastifyRequest, p: FastifyReply) => { const u = r.url.split('?')[0]!, x = all().files.get(u); if (!x) return p.status(404).header('cache-control', 'no-store').send({ error: 'Not found' }); return put(r, p, x, KEEP) };
  app.get('/js/all-:mark.js', file); app.get('/css/all-:mark.css', file);
  app.get('/js/lang/:name.js', async (r, p) => {
    const n = (r.params as any).name, f = web + 'js/lang/' + n + '.js'; if (!/^[a-z]{2}$/.test(n)) return p.callNotFound(); let t = 0; try { t = statSync(f).mtimeMs } catch { return p.callNotFound() }
    // Read as data, a dictionary of this size is ready in half the time.
    let x = words.get(n); if (!x || x.at !== t) { const s = readFileSync(f, 'utf8'), d = JSON.parse(s.slice(s.indexOf('={') + 1, s.lastIndexOf('}') + 1)); words.set(n, x = { ...piece('text/javascript', `I18N.${n}=JSON.parse(${JSON.stringify(JSON.stringify(d)).replace(/[\u2028\u2029]/g, c => c === '\u2028' ? '\\u2028' : '\\u2029')});`), at: t, mark: '' }); x.mark = `"${mark(x.text)}"` }
    if ((r.query as any).v) return put(r, p, x, KEEP); p.header('etag', x.mark); if (r.headers['if-none-match'] === x.mark) return p.status(304).header('cache-control', 'no-cache').send(); return put(r, p, x, 'no-cache');
  });
}
