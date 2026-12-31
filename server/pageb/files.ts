// Designs out and in. Out: as a file of our own with its pictures, or as plain HTML and CSS that opens anywhere. In: a file of our own, HTML, a ZIP file with HTML, or a page by its address.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { call } from '../campaigns.ts';
import { urlFor } from '../config.ts';
import { token } from '../crypto.ts';
import { at, type Acc } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { draw, esc } from '../draw.ts';
import { homeOf } from '../fill.ts';
import { agencyHost, audit, fail, id, limit, text } from '../http.ts';
import { pack } from '../mobile/pic.ts';
import { drawPage } from '../pages.ts';
import { doc as shape, maker } from '../routes/designs.ts';
import { lottieOf } from '../more1/lottie.ts';
import { DIR, kindOf, putMedia, SMALL } from '../sites/media.ts';
import { frame, pathOf, settings } from '../sites/web.ts';
import { apart } from '../apart.ts';
import { findIn } from '../apart-jobs.ts';
import type { Read } from './html.ts';
import { withParts } from './live.ts';
import { refsOf, type Refs } from './refs.ts';
import { isZip } from './zip.ts';

const animation = (d: Buffer) => { try { return lottieOf(d) } catch { return null } };
const MOST = 60 * 1048576, UID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'application/pdf': 'pdf', 'application/json': 'json', 'font/woff2': 'woff2' };
type File = { name: string; data: Buffer | string };
const each = (d: any, f: (b: any, sec: boolean) => void) => { for (const p of d.steps || []) for (const s of p.s || []) { f(s, true); for (const b of draw.pxFlat([s])) f(b, false) } }, fresh = (name: string) => `${name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'page'}-${token().replace(/[^a-z0-9]/gi, '').slice(0, 5).toLowerCase()}`, fileName = (s: string) => s.normalize('NFKD').replace(/[^\w -]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'design';

/** Every string of a design, one after the other, also inside lists. */
const swap = (x: any, f: (s: string) => string): any => typeof x === 'string' ? f(x) : Array.isArray(x) ? x.map(y => swap(y, f)) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, swap(v, f)])) : x;
/* ---- Out ---- */
/** The pictures and files that a text names, ready for the ZIP file. big: names of what was too large to come along. */
async function filesOf(q: Q, s: string): Promise<{ map: Map<string, string>; files: File[]; big: string[] }> {
  const map = new Map<string, string>(), files: File[] = [], big: string[] = []; let sum = 0; const ids = (r: string) => [...new Set([...s.matchAll(new RegExp(`/${r}/(${UID})`, 'g'))].map(m => m[1]!))].slice(0, 1000);
  const add = (url: string, name: string, type: string, data: Buffer) => { if (!EXT[type]) return; if ((sum += data.length) > MOST) { big.push(name); return } const n = `pictures/${files.length + 1}.${EXT[type]}`; map.set(url, n); files.push({ name: n, data }) };
  for (const i of ids('a')) { const x = await q.one('select name, type, data from assets where id = $1', [i]); if (x) add('/a/' + i, x.name, x.type, x.data) }
  for (const i of ids('media')) { const x = await q.one('select name, type, size, data, disk from media_files where id = $1', [i]); if (!x) continue; if (Number(x.size) + sum > MOST) { big.push(x.name); continue } const d = x.data || (x.disk ? await readFile(join(DIR, x.disk)).catch(() => null) : null); if (d) add('/media/' + i, x.name, x.type, d) }
  return { map, files, big };
}
/** A design without the numbers of this account: things it points to are written down by their name. */
function plain(d: any, refs: Refs) {
  d = structuredClone(d); each(d, (b, sec) => { delete b.g; delete b.gx; delete b.tell; if (Array.isArray(b.pr)) b.pr = b.pr.map(([i, n]: any) => [refs.name('product', i), n]).filter((x: any) => x[0]); for (const f of sec ? [] : draw.PXP[b.t] || []) if (f[2] === 'r' && f[3] !== 'part' && f[3] !== 'people' && b[f[0]]) { const n = refs.name(f[3], b[f[0]]); if (n) b[f[0]] = n; else delete b[f[0]] } }); return { th: d.th, meta: d.meta || {}, steps: d.steps };
}
type Out = { kind: 'page' | 'funnel' | 'email' | 'website'; name: string; pages: { id: string; slug: string; name: string; path: string; is_on: boolean; draft: any }[]; settings?: any };
async function ownFile(q: Q, o: Out): Promise<File[]> {
  const refs = await refsOf(q, ['cal', 'form', 'pay', 'timer', 'store', 'blog', 'product', 'stage']), docs: any[] = []; for (const p of o.pages) docs.push(plain(await withParts(q, p.draft), refs)); const f = await filesOf(q, JSON.stringify([docs, o.settings])), nice = (s: string) => f.map.get(s) ?? (new RegExp(`^/(a|media)/${UID}$`).test(s) ? '' : s), no = new Map(o.pages.map((p, i) => [p.id, `page:${i}`]));
  return [{ name: 'design.json', data: JSON.stringify({ nexus: 1, kind: o.kind, name: o.name, ...(o.kind === 'website' ? { settings: swap(o.settings, s => no.get(s) ?? nice(s)), pages: o.pages.map((p, i) => ({ name: p.name, path: p.path, design: swap(docs[i], nice) })) } : { design: swap(docs[0], nice) }), ...(f.big.length ? { missing: f.big } : {}) }, null, 1) }, ...f.files];
}
const web = (n: string) => readFileSync(new URL('../../web/' + n, import.meta.url)), FONTS = [...web('css/fonts.css').toString().matchAll(/fonts\/([\w-]+\.woff2)/g)].map(m => m[1]!);
/** Countdowns and videos of a page that stands alone. The rest is in page-parts.js. */
const ALONE = `for(const el of document.querySelectorAll('[data-cd]')){const end=new Date(el.dataset.cd+'T23:59:59').getTime(),b=el.querySelectorAll('b'),t=()=>{const s=Math.max(0,Math.floor((end-Date.now())/1000));[s/86400,s/3600%24,s/60%60,s%60].forEach((n,i)=>b[i].textContent=String(Math.floor(n)).padStart(2,'0'))};t();setInterval(t,1000)}
document.addEventListener('click',e=>{const v=e.target.closest('[data-video]');if(!v)return;const i=document.createElement('iframe');i.src=v.dataset.video;i.allow='autoplay; fullscreen; picture-in-picture';i.allowFullscreen=true;i.title=v.getAttribute('aria-label');i.style.cssText='display:block;width:100%;aspect-ratio:16/9;border:0;border-radius:10px';v.parentElement.replaceWith(i)});
`;
/** Plain HTML, CSS and pictures. What needs a server, such as a form, leads to the page on our server. */
async function htmlFiles(q: Q, c: Acc, o: Out): Promise<File[]> {
  const base = urlFor(agencyHost(c.agency)), h = await homeOf(q, at(c)), raw: { file: string; html: string }[] = [], codes: File[] = [], nameOf = (p: Out['pages'][number], i: number, step: number) => (i === home ? 'index' : p.path || fileName(p.name).toLowerCase()) + (step ? `-${step + 1}` : '') + '.html', s = o.kind === 'website' ? settings(o.settings) : null, home = s ? Math.max(0, o.pages.findIndex(p => p.id === s.home)) : 0, slugs = Object.fromEntries(o.pages.map(p => [p.slug, p.id])), forms = await q.all('select id, slug, is_on from forms where deleted_at is null'), server = new Set<string>();
  const live = s ? { ...s, pages: o.pages.map(p => ({ design: p.id, path: p.path, name: p.name })) } : null;
  for (const [i, p] of o.pages.entries()) for (const [k] of (p.draft.steps || []).slice(0, 60).entries()) {
    const f = live ? frame(live, '', p.id, s!.lang || h.lang, o.name) : null, there = p.is_on ? `${base}/p/${p.slug}${k ? '/' + (k + 1) : ''}` : '';
    let x = await drawPage(q, at(c), { id: p.id, name: p.name, live: p.draft } as any, k, n => nameOf(p, i, n), f && s ? { css: f.css, top: f.top, end: f.end, lang: s.lang || h.lang, links: y => f.own(y, slugs), name: s.seo.title || o.name, about: s.seo.about, image: '', index: s.seo.index, head: '' } : undefined) || ''; if (!x) continue;
    const words = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(x)?.[1]; let w: any = {}; try { w = JSON.parse(words || '{}').words } catch { /* Without words the English ones are used. */ }
    const link = (u: string, l: string) => u ? `<p style="text-align:center"><a href="${esc(u)}" target="_blank" rel="noopener" style="display:inline-block;padding:13px 24px;border-radius:10px;background:${draw.themeOf(p.draft.th).c};color:#fff;font-weight:700;text-decoration:none">${esc(l)}</a></p>` : '';
    x = x.replace(/<div id="rp-cookies"[\s\S]*?<\/div><\/div>/, () => { server.add('The question about cookies'); return '' }).replace(/ data-rp-src="/g, ' src="').replace(/<script\b(?![^>]*src="\/js\/(page-parts|sites-live|page-lottie)\.js")[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link rel="stylesheet" href="\/css\/(?!fonts|page-parts|sites-live)[\w-]+\.css">/g, '')
      .replace(/<div data-form="([^"]+)"[^>]*><\/div>/g, (_m, i: string) => { server.add('Forms'); const f = forms.find(f => f.id === i); return link(f ? f.is_on ? `${base}/f/${f.slug}` : '' : there, 'Open the form') })
      .replace(/<form class="si-of"[\s\S]*?<\/form>/g, () => { server.add('Orders and payments'); return link(there, 'Go to the order') })
      .replace(/<iframe src="\/code\/[^"]*\/([^"/]+)"([^>]*)>/g, (_m, b: string, r: string) => { const y = draw.pxFlat(p.draft.steps[k].s).find(z => z.id === decodeURIComponent(b)), n = `code/${codes.length + 1}.html`; if (!y) return ''; codes.push({ name: n, data: `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0">${String(y.x || '')}</body>` }); return `<iframe src="${n}"${r}>` })
      .replace('</body>', `${words ? `<script type="application/json" id="data">${JSON.stringify({ words: w }).replace(/</g, '\\u003c')}</script>` : ''}<script src="js/page.js" defer></script></body>`).replace(/<meta name="robots" content="noindex">/, m => p.draft.meta?.index === false ? m : '');
    if (/data-px-find=/.test(x)) server.add('Search'); if (/<iframe src="[^"]*\/book\//.test(x)) server.add('Booking calendars');
    // Addresses of our own pages become file names, everything else on our server gets its full address.
    x = x.replace(/(href|src|poster|data-px-find)="\/(?!\/)([^"]*)"/g, (m, a: string, u: string) => { if (/^(css|js)\//.test(u)) return `${a}="${u}"`; if (new RegExp(`^(a|media)/${UID}`).test(u)) return m; const [, z = '', n, rest = ''] = /^([a-z0-9-]*)(?:\/(\d{1,2}))?\/?([?#].*)?$/.exec(u) || [, '-']; const j = s && a === 'href' ? z === '' ? home : o.pages.findIndex(y => y.path === z) : -1; return j >= 0 ? `${a}="${nameOf(o.pages[j]!, j, n ? Number(n) - 1 : 0)}${rest}"` : `${a}="${esc(base)}/${u}"` });
    raw.push({ file: nameOf(p, i, k), html: x });
  }
  if (!raw.length) return fail(400, 'Add at least one page first'); const f = await filesOf(q, raw.map(r => r.html).join('\n')), put = (t: string) => t.replace(new RegExp(`/(?:a|media)/${UID}`, 'g'), m => f.map.get(m) || base + m), css = ['fonts', 'page-parts', 'sites-live'].map(n => ({ name: `css/${n}.css`, data: web(`css/${n}.css`) })), all = raw.map(r => r.html).join('');
  return [...raw.map(r => ({ name: r.file, data: put(r.html) })), ...css.filter(x => all.includes(x.name)), ...(all.includes('js/page-parts.js') ? [{ name: 'js/page-parts.js', data: web('js/page-parts.js') }] : []), ...(all.includes('js/sites-live.js') ? [{ name: 'js/sites-live.js', data: web('js/sites-live.js') }] : []), ...(all.includes('js/page-lottie.js') ? [{ name: 'js/page-lottie.js', data: web('js/page-lottie.js') }, { name: 'vendor/lottie-light.min.js', data: web('vendor/lottie-light.min.js') }, { name: 'vendor/lottie-light.LICENSE.txt', data: web('vendor/lottie-light.LICENSE.txt') }] : []), { name: 'js/page.js', data: ALONE }, ...FONTS.map(n => ({ name: 'fonts/' + n, data: web('fonts/' + n) })), ...codes, ...f.files,
    { name: 'README.txt', data: `${o.name}\n\nOpen index.html in a browser, or put all files on a web server.\n${all.includes('js/page-lottie.js') ? '\nAnimations move only when the files are on a web server, not when index.html is opened from a folder.\n' : ''}${server.size ? `\nThese parts need the CRM and lead to it:\n${[...server].map(x => '- ' + x).join('\n')}\n` : ''}${f.big.length ? `\nToo large to come along, they are still loaded from the CRM:\n${f.big.map(x => '- ' + x).join('\n')}\n` : ''}` }];
}
/* ---- In ---- */
type Pics = { map: Map<string, string>; disk: string[]; miss: number };
/** Keeps pictures and files in the media of the account. What they are is decided by what is in them. */
async function keepFiles(q: Q, c: Acc, l: [string, Buffer][]): Promise<Pics> {
  const o: Pics = { map: new Map(), disk: [], miss: 0 }; for (const [k, d] of l) { const type = kindOf(d) || animation(d); if (!type || !EXT[type] || (type.startsWith('image/') && d.length > SMALL)) { o.miss++; continue } const disk = d.length > SMALL ? randomUUID() : null; if (disk) { await mkdir(DIR, { recursive: true }); await writeFile(join(DIR, disk), d); o.disk.push(disk) } const x = await putMedia(q, c, { name: posix.basename(k).replace(/[?#].*$/, '').slice(0, 120) || 'Picture', type, data: disk ? null : d, size: d.length, disk }); o.map.set(k, (x.src === 'asset' ? '/a/' : '/media/') + x.id) } return o;
}
const fromData = (u: string) => { const m = /^data:image\/(?:png|jpe?g|gif|webp);base64,([\w+/=\s]+)$/i.exec(u); return m ? Buffer.from(m[1]!, 'base64') : null };
/** Reads a design from outside into a new one of our own. Things are looked for by name in this account. */
const tidy = (d: any, kind: 'page' | 'email', refs: Refs | null, pics: Map<string, string>, left: Set<string>, home: string) => { const x = draw.pxTidy(d, kind, { ref: (k, v) => !refs || k === 'part_of' || new RegExp(`^${UID}$`).test(v) ? '' : refs.id(k, v), pic: (u, k) => { const y = pics.get(u) || ''; return k === 'a' ? y.startsWith('/a/') ? y : '' : y.startsWith('/media/') ? y : '' } }); for (const y of x.left) left.add(y); return swap(x.doc, s => s.replaceAll('§B', esc(home))) };
/** Fetches something from an address that somebody typed. Addresses inside our own network are refused by call(). */
async function fetchAt(u: string, o: { max: number; accept: string; bytes?: boolean }) { for (let i = 0; i < 4; i++) { const a = await call(u, { method: 'GET', headers: { accept: o.accept }, max: o.max, bytes: o.bytes, ms: 12_000 }); if (a.status >= 300 && a.status < 400 && a.location) { u = new URL(a.location, u).href; continue } return a.status === 200 && !(o.bytes && a.text.length >= o.max) ? { text: a.text, url: u } : null } return null }
const some = async <T, R>(l: T[], n: number, f: (x: T) => Promise<R>) => { const out: R[] = []; let i = 0; await Promise.all(Array.from({ length: Math.min(n, l.length) }, async () => { while (i < l.length) { const k = i++; out[k] = await f(l[k]!) } })); return out };

const PAGE = 'This page could not be read. It is too large or damaged.';
export default async function files(app: FastifyInstance) {
  const W = '/api/accounts/:acc/web', page = async (q: Q, i: string) => { const d = await q.one('select id, kind, name, slug, is_on, draft from designs where id = $1 and deleted_at is null', [i]) || fail(404, 'Not found'); return { d, funnel: !!await q.one('select 1 from web_funnels where design_id = $1', [i]) } };
  const outOf = async (q: Q, what: string, i: string): Promise<Out> => { if (what === 'site') { const s = await q.one('select id, name, draft from web_sites where id = $1 and deleted_at is null', [i]); if (!s) return fail(404, 'Not found'); return { kind: 'website', name: s.name, settings: settings(s.draft), pages: (await q.all('select y.id, y.slug, y.name, y.is_on, y.draft, p.path from web_pages p join designs y on y.id = p.design_id and y.deleted_at is null where p.site_id = $1 order by p.position, y.name', [i])) as any } } const { d, funnel } = await page(q, i); return { kind: d.kind === 'email' ? 'email' : funnel ? 'funnel' : 'page', name: d.name, pages: [{ ...d, path: '' } as any] } };
  const send = (p: any, name: string, l: File[]) => p.type('application/zip').header('content-disposition', `attachment; filename="${name}"`).header('cache-control', 'private, no-store').send(pack(l));
  app.get(W + '/export/:what/:id', async (r, p) => {
    const c = await maker(r), z = r.params as any, html = (r.query as any).as === 'html', i = id(z.id); if (!['design', 'site'].includes(z.what)) return fail(404, 'Not found'); await limit('export:' + c.account.id, 60, 60);
    const x = await tx(c.scope, async q => { const o = await outOf(q, z.what, i); if (html && o.kind === 'email') fail(400, 'Use Get the HTML for an email'); const l = html ? await htmlFiles(q, c, o) : await ownFile(q, o); await audit(q, r, c.me, html ? 'Exported a design as HTML' : 'Exported a design', o.name, at(c)); return { l, name: `${fileName(o.name)}${html ? '-html' : '.nexus'}.zip` } }); return send(p, x.name, x.l);
  });
  /** The same for an email that belongs to an automation or a campaign: it comes along in the request. */
  app.post(W + '/export', { bodyLimit: 4e6 }, async (r, p) => { const c = await maker(r), b = r.body as any, name = text(b?.name || 'Email', 'a name', 120, 1, 'name'), d = shape(b?.draft, ['steps']); await limit('export:' + c.account.id, 60, 60); return send(p, fileName(name) + '.nexus.zip', await tx(c.scope, async q => { const l = await ownFile(q, { kind: b.kind === 'page' ? 'page' : 'email', name, pages: [{ id: '', slug: '', name, path: '', is_on: false, draft: d }] }); await audit(q, r, c.me, 'Exported a design', name, at(c)); return l })) });

  await app.register(async one => {
    one.addContentTypeParser('application/octet-stream', { bodyLimit: MOST, parseAs: 'buffer' }, (_r, b, done) => done(null, b));
    /** One file, whatever it is. into: page or email, for HTML that does not say what it is. Nothing goes online by this. */
    one.post(W + '/import', { bodyLimit: MOST }, async r => {
      const c = await maker(r), b = r.body as Buffer, z = r.query as any, into = z.into === 'email' ? 'email' as const : 'page' as const; if (!Buffer.isBuffer(b) || !b.length) return fail(400, 'Choose a file'); await limit('import:' + c.account.id, 40, 60);
      const zip = isZip(b) ? new Map([...await apart('zip', { data: b }, { who: c.account.id, sorry: 'This ZIP file is damaged' })].map(([n, x]) => [n, Buffer.from(x.buffer, x.byteOffset, x.byteLength)])) : null, own = zip?.get('design.json') || (!zip && /^\s*\{/.test(b.subarray(0, 200).toString()) ? b : null), left = new Set<string>(); let disk: string[] = [], j: any = null; if (own) { if (own.length > 20e6) fail(413, 'This file is too large'); try { j = JSON.parse(own.toString('utf8')) } catch { fail(400, 'This file is damaged') } if (j?.nexus !== 1) fail(400, 'This is not a design from this program') }
      const pages = own ? [] : zip ? [...zip.keys()].filter(n => /\.html?$/i.test(n) && !/(^|\/)code\/\d+\.html$/.test(n)).sort((a, y) => Number(!/(^|\/)index\.html?$/i.test(a)) - Number(!/(^|\/)index\.html?$/i.test(y)) || a.split('/').length - y.split('/').length || a.localeCompare(y)).slice(0, 40) : ['']; if (!own && !pages.length) return fail(400, 'There is no page in this ZIP file'); if (!own && !zip && !/<[a-z!][\s\S]*>/i.test(b.subarray(0, 20000).toString('utf8'))) return fail(400, 'Use a file from this program, an HTML file, or a ZIP file with HTML');
      const wanted = text(z.name || j?.name || 'Import', 'a name', 80, 1, 'name');
      const design = async (q: Q, name: string, kind: 'page' | 'email', d: any) => (await q.one('insert into designs (agency_id, account_id, kind, name, slug, draft) values ($1, $2, $3, $4, $5, $6) returning id', [c.agency.id, c.account.id, kind, name.slice(0, 120), kind === 'email' ? null : fresh(name), shape(d, ['steps'])]))!.id as string;
      const website = async (q: Q, name: string, l: { name: string; path: string; draft: any }[], set: (ids: string[]) => any) => { if ((await q.one('select count(*)::int n from web_sites where deleted_at is null'))!.n >= 200) fail(409, 'There is no room for more of these'); const s = (await q.one('insert into web_sites (agency_id, account_id, name, slug) values ($1, $2, $3, $4) returning id', [c.agency.id, c.account.id, name, fresh(name)]))!.id, ids: string[] = [], used = new Set<string>(); for (const [i, p] of l.entries()) { let path = p.path; for (let k = 2; used.has(path); k++) path = `${p.path || 'page'}-${k}`; used.add(path); const d = await design(q, p.name, 'page', p.draft); ids.push(d); await q.all('insert into web_pages (agency_id, account_id, site_id, design_id, path, position) values ($1, $2, $3, $4, $5, $6)', [c.agency.id, c.account.id, s, d, path, i]) } await q.all('update web_sites set draft = $2 where id = $1', [s, settings(set(ids))]); return s as string };
      const path = (v: unknown, n: number) => { try { return pathOf(v) } catch { return `page-${n + 1}` } }, titled = (v: unknown, n: number) => String(v || '').replace(/\0/g, '').trim().slice(0, 120) || `Page ${n + 1}`;
      // The pages are read before anything is written, so that no connection to the database waits for them.
      const many = pages.length > 1 && into === 'page' && !z.look, paths = pages.map((n, i) => /(^|\/)index\.html?$/i.test(n) && !i ? '' : path(posix.basename(n).replace(/\.html?$/i, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, ''), i)), todo: { r: Read; dir: string }[] = [], data = new Map<string, Buffer>();
      if (!own) {
        const take = many ? pages : pages.slice(0, 1), css = Object.fromEntries([...zip || []].filter(([n]) => !/\.(png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp[34]|webm|js|html?|json|pdf|xml|txt)$/i.test(n)).map(([n, x]) => [n, x.subarray(0, 3e6).toString('utf8')])), l = await apart('pages', { pages: take.map(name => ({ name, html: (zip ? zip.get(name)! : b).toString('utf8') })), css, kind: into, names: pages, paths: many ? paths : null }, { who: c.account.id, sorry: PAGE });
        l.forEach((x, i) => { const dir = posix.dirname(take[i] || 'x'); for (const u of x.pics) { const d = /^data:/.test(u) ? fromData(u) : zip?.get(findIn(dir, u)); if (d) data.set(/^data:/.test(u) ? u : dir + '\n' + u, d) } for (const y of x.left) left.add(y); todo.push({ r: x, dir }) });
      }
      try {
        return await tx(c.scope, async q => {
          const h = await homeOf(q, at(c)); let res: { kind: string; id: string } = { kind: into, id: '' }, draft: any = null;
          if (own) {
            const refs = await refsOf(q, ['cal', 'form', 'pay', 'timer', 'store', 'blog', 'product', 'stage']), names = new Set<string>(), data: [string, Buffer][] = []; swap([j.design, j.pages, j.settings], s => { if (/^pictures\/\d+\.\w{3,5}$/.test(s) || /^data:image\//.test(s)) names.add(s); return s }); for (const n of [...names].slice(0, 1200)) { const d = n[0] === 'p' ? zip?.get(n) : fromData(n); if (d) data.push([n, d]); else if (n[0] === 'p') left.add('Pictures that are missing in the file') } const f = await keepFiles(q, c, data); disk = f.disk; if (f.miss) left.add('Pictures that are missing in the file'); if (Array.isArray(j.missing) && j.missing.length) left.add('Files that were too large to come along');
            if (z.look) { if (j.kind === 'website') fail(400, 'This file holds a whole website. Bring it in under Websites.'); if ((j.kind === 'email') !== (into === 'email')) fail(400, into === 'email' ? 'This file holds a page, not an email' : 'This file holds an email, not a page'); draft = tidy(j.design, into, refs, f.map, left, h.name) }
            else if (j.kind === 'website') { const l = (Array.isArray(j.pages) ? j.pages : []).slice(0, 100).map((p: any, i: number) => ({ name: titled(p?.name, i), path: path(p?.path, i), draft: tidy(p?.design, 'page', refs, f.map, left, h.name) })); if (!l.length) fail(400, 'There is no page in this file'); res = { kind: 'website', id: await website(q, wanted, l, ids => swap(j.settings || {}, s => { const m = /^page:(\d{1,3})$/.exec(s); return m ? ids[Number(m[1])] || '' : f.map.get(s) ?? (/^\/(a|media)\//.test(s) || new RegExp(`^${UID}$`).test(s) ? '' : s) })) } }
            else { const kind = j.kind === 'email' ? 'email' as const : 'page' as const, d = await design(q, wanted, kind, tidy(j.design, kind, refs, f.map, left, h.name)); const fun = kind === 'page' && (j.kind === 'funnel' || !!z.funnel); if (fun) await q.all('insert into web_funnels (agency_id, account_id, design_id) values ($1, $2, $3)', [c.agency.id, c.account.id, d]); res = { kind: fun ? 'funnel' : kind, id: d } }
          } else {
            const f = await keepFiles(q, c, [...data]), made = todo.map(({ r: x, dir }) => { const m = new Map<string, string>(); x.pics.forEach((u, i) => { const y = f.map.get(/^data:/.test(u) ? u : dir + '\n' + u); if (y) m.set('in:' + i, y); else left.add('Pictures that are missing in the file') }); return { title: x.title, n: x.sections.length, draft: tidy({ th: x.th, meta: into === 'email' ? { subject: x.title } : { title: x.title, about: x.about, lang: x.lang }, steps: [{ n: 'Page', s: x.sections }] }, into, null, m, left, h.name) } }); disk = f.disk; if (!made.some(m => m.n)) return fail(400, 'No words were found on this page. It may be drawn by a script.');
            if (z.look) draft = made.find(m => m.n)!.draft; else if (many) res = { kind: 'website', id: await website(q, wanted, made.map((m, i) => ({ name: titled(m.title && made.filter(o => o.title === m.title).length < 2 ? m.title.split(/ [|–-] /)[0] : i ? (paths[i]!.charAt(0).toUpperCase() + paths[i]!.slice(1)).replace(/-/g, ' ') : 'Home', i), path: paths[i]!, draft: m.draft })), ids => ({ header: { on: false }, footer: { on: false }, home: ids[0], look: made[0]!.draft.th })) }; else { const d = await design(q, wanted, into, made[0]!.draft); if (z.funnel && into === 'page') await q.all('insert into web_funnels (agency_id, account_id, design_id) values ($1, $2, $3)', [c.agency.id, c.account.id, d]); res = { kind: z.funnel && into === 'page' ? 'funnel' : into, id: d } }
          }
          await audit(q, r, c.me, 'Imported a design', wanted, at(c)); return { ...res, ...(draft ? { draft } : {}), left: [...left].slice(0, 30) };
        });
      } catch (e) { for (const n of disk) await unlink(join(DIR, n)).catch(() => {}); throw e }
    });
  });
  /** A page somewhere else, as a design to go on with. Its pictures only come along when somebody says that they may. */
  app.post(W + '/import-page', async r => {
    const c = await maker(r), b = r.body as any; let u = text(b?.url, 'a web address', 500, 4, 'url'); if (!/^https?:\/\//i.test(u)) u = 'https://' + u; await limit('importpage:' + c.account.id, 20, 60); let a: Awaited<ReturnType<typeof fetchAt>>; try { a = await fetchAt(u, { max: 3e6, accept: 'text/html' }) } catch (e: any) { return fail(400, /not a web address/.test(e.message) ? 'Enter a full web address' : 'This page could not be opened', 'url') } if (!a) return fail(400, 'This page could not be opened', 'url');
    const near = (x: string) => { try { return new URL(x, a!.url).href } catch { return '' } }, sheets = await some((await apart('sheets', { html: a.text }, { who: c.account.id, sorry: PAGE })).map(near).filter(Boolean), 4, async x => (await fetchAt(x, { max: 8e5, accept: 'text/css' }).catch(() => null))?.text || ''), x = await apart('page', { html: a.text, at: a.url, sheets }, { who: c.account.id, sorry: PAGE }); if (!x.sections.length) return fail(400, 'No words were found on this page. It may be drawn by a script.', 'url');
    const left = new Set(x.left), got: [string, Buffer][] = []; let sum = 0; if (b?.pics === true) for (const [i, d] of (await some(x.pics.slice(0, 40), 4, async p => { if (/^data:/.test(p)) return fromData(p); if (sum > 40e6) return null; const y = await fetchAt(p, { max: 8e6, accept: 'image/*', bytes: true }).catch(() => null); const d = y ? Buffer.from(y.text, 'latin1') : null; sum += d?.length || 0; return d })).entries()) if (d) got.push([x.pics[i]!, d]);
    return await tx(c.scope, async q => { const f = await keepFiles(q, c, got), m = new Map<string, string>(); x.pics.forEach((p, i) => { const y = f.map.get(p); if (y) m.set('in:' + i, y) }); if (x.pics.length > m.size) left.add('Pictures'); const d = tidy({ th: x.th, meta: { title: x.title, about: x.about, lang: x.lang }, steps: [{ n: 'Page', s: x.sections }] }, 'page', null, m, left, (await homeOf(q, at(c))).name); return { title: x.title, about: x.about, lang: x.lang, th: d.th, sections: d.steps[0].s, left: [...left] } });
  });
}
