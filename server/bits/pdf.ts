// PDF files from the pages that people already print. The pages are drawn as always; a small browser in a container of its own (pdf/server.mjs) puts them on paper.
import { existsSync, readFileSync } from 'node:fs';
import type { FastifyReply } from 'fastify';
import { config } from '../config.ts';
import { tx, type Q } from '../db.ts';
import { esc } from '../draw.ts';
import { limit } from '../http.ts';
import { PDFS } from '../registry.ts';
import type { NewFile } from '../talk.ts';

type At = { agency: string; account: string };
export const pdfOn = () => !!config.pdf;
export class PdfError extends Error {}
/** Countries that print on Letter. Everybody else uses A4. */
const LETTER = /^(us|usa|u\.s\.a?\.?|united states( of america)?|ca|canada|mx|m[eé]xico|ph|philippines|co|colombia|cl|chile|pr|puerto rico)$/i;
/** Marks a page that is made for paper. plain: without page numbers, for certificates and tickets. */
export const paper = (country: unknown, plain = false) => `<meta name="pdf" content="${LETTER.test(String(country || '').trim()) ? 'letter' : 'a4'}${plain ? ' plain' : ''}">`;

const WEB = new URL('../../web/', import.meta.url), read = new Map<string, string>(), css = (f: string) => { let s = read.get(f); if (s === undefined) { const u = new URL('css/' + f, WEB); s = existsSync(u) ? readFileSync(u, 'utf8') : ''; read.set(f, s) } return s };
const faces = () => css('fonts.css').split('\n').flatMap(l => { const m = /^@font-face\{.*url\(\.\.\/fonts\/([\w.-]+)\).*unicode-range:([^};]+)/.exec(l); return m ? [{ rule: l, file: m[1]!, has: m[2]!.split(',').map(x => { const [a, b] = x.trim().slice(2).split('-'); return [parseInt(a!, 16), parseInt(b || a!, 16)] as const }) }] : [] });
/** Only the fonts whose letters are in the text: the others would make it slow. */
const fontsFor = (text: string) => { const used = [...new Set(text)].map(c => c.codePointAt(0)!); return faces().filter(f => used.some(c => c > 32 && f.has.some(([a, b]) => c >= a && c <= b))).map(f => { let s = read.get('font:' + f.file); if (!s) { s = readFileSync(new URL('fonts/' + f.file, WEB)).toString('base64'); read.set('font:' + f.file, s) } return f.rule.replace(`../fonts/${f.file}`, `data:font/woff2;base64,${s}`).replace('font-display:swap', 'font-display:block') }).join('') };
const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', PLACE = new RegExp(`((?:src|href|xlink:href)="|url\\(["']?)(?:https?:\\/\\/[^/"')]+)?\\/a\\/(${ID})`, 'g');
/** Everything the page needs goes into it, because the browser that prints it can reach nothing. */
async function whole(html: string) {
  const ids = [...new Set([...html.matchAll(PLACE)].map(m => m[2]!))].slice(0, 60), pics = new Map((ids.length ? await tx({ scope: 'auth' }, async q => { const l = []; for (const i of ids) { const x = await q.one('select id, type, data from assets where id = $1', [i]); if (x) l.push(x) } return l }) : []).map(x => [x.id as string, `data:${String(x.type).replace(/[^\w/+.-]/g, '')};base64,${x.data.toString('base64')}`]));
  let s = html.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<link rel="stylesheet" href="\/css\/([\w.-]+)">/g, (_m, f) => f === 'fonts.css' ? '' : `<style>${css(f)}</style>`).replace(PLACE, (_m, a, i) => a + (pics.get(i) || 'data:,'));
  const own = `body,button,input{font-family:"Hanken Grotesk","Hind Siliguri","Noto Sans Devanagari","Noto Sans Arabic","Noto Sans CJK SC","Noto Sans",sans-serif!important}html,body{background:#fff!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}i.sig{font-family:"Hanken Grotesk","Hind Siliguri","Noto Sans Devanagari","Noto Sans Arabic","Noto Sans CJK SC","Noto Sans",cursive!important}[data-print],[data-pdf],.noprint{display:none!important}h1,h2,h3{break-after:avoid}tr,li,img,svg{break-inside:avoid}thead{display:table-header-group}`;
  return s.replace(/<\/head>/i, () => `<style>${fontsFor(html)}${own}</style></head>`);
}
const plainText = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
export const titleOf = (html: string) => plainText(/<title>([\s\S]*?)<\/title>/.exec(html)?.[1] || '');
export const fileName = (s: string) => (s.replace(/[\\/:*?"<>|\x00-\x1f\u200e\u200f\u202a-\u202e]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100).trim() || 'document') + '.pdf';
/** Makes the file. Throws PdfError when it did not work. */
export async function toPdf(html: string): Promise<Buffer> {
  if (!config.pdf) throw new PdfError('PDF files are not set up on this server'); const kind = /<meta name="pdf" content="(\w+)( plain)?">/.exec(html), title = titleOf(html), rtl = /<html[^>]*dir="rtl"/.test(html), page = await whole(html);
  const foot = `<style>${fontsFor(title + '0')}</style><div style="width:100%;margin:0 .55in;display:flex;justify-content:space-between;gap:20px;font:8px/1.4 'Hanken Grotesk','Hind Siliguri','Noto Sans Devanagari','Noto Sans Arabic','Noto Sans CJK SC',sans-serif;color:#585e74;direction:${rtl ? 'rtl' : 'ltr'}"><span style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis">${esc(title)}</span><span dir="ltr" style="white-space:nowrap"><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;
  let r: Response, b: Buffer; try { r = await fetch(config.pdf + '/pdf', { method: 'POST', headers: { 'content-type': 'application/json', 'x-key': config.internalKey }, body: JSON.stringify({ html: page, foot, paper: kind?.[1] || 'a4', plain: !!kind?.[2] }), signal: AbortSignal.timeout(90_000) }); b = Buffer.from(await r.arrayBuffer()) } catch { throw new PdfError('The part of the server that makes PDF files does not answer') }
  if (!r.ok || b.subarray(0, 5).toString() !== '%PDF-') { console.error('pdf:', r.status, b.toString('utf8').slice(0, 300)); throw new PdfError('The PDF file could not be made') } return b;
}
/** Sends the page as a file when the address ends with ?pdf=1. */
export async function pdfReply(p: FastifyReply, html: string) {
  await limit('pdf:' + p.request.ip, 40, 10); const b = await toPdf(html), n = fileName(titleOf(html));
  return p.type('application/pdf').header('cache-control', 'no-store').header('content-disposition', `attachment; filename="${n.replace(/[^\x20-\x7e]|["%]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(n).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`).send(b);
}
export const wantsPdf = (p: FastifyReply, html: string) => pdfOn() && (p.request.query as any)?.pdf === '1' && html.includes('<meta name="pdf"');
/** Goes with a message that is on its way: what it shows, made when the message is sent. */
export type Attach = { kind: string; id: string };
/** The file for a message, or null when there is nothing (any more) or PDF files are off. */
export async function pdfFor(at: At, a: Attach): Promise<NewFile | null> {
  if (!pdfOn() || !Object.hasOwn(PDFS, a.kind)) return null; const html = await tx({ scope: 'account', ...at }, (q: Q) => PDFS[a.kind]!(q, at, a.id)); if (!html) return null;
  return { name: fileName(titleOf(html)), type: 'application/pdf', data: await toPdf(html) };
}
/** With a message the file is wanted but not needed: after some tries the message goes without it. */
export async function pdfTry(at: At, a: Attach | undefined, tries: number): Promise<NewFile[]> { if (!a) return []; try { const f = await pdfFor(at, a); return f ? [f] : [] } catch (e) { if (tries < 3) throw e; console.error('pdf left out:', (e as Error).message); return [] } }
export const pdfButton = (word: string, cls = '') => pdfOn() ? `<a href="?pdf=1" data-pdf class="${cls}">${esc(word)}</a>` : '';
