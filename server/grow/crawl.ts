// Looks at a website like a search engine does, and says what to change. Only pages that robots.txt allows, a few at a time.
import { within } from '../within.ts';
import { call } from '../campaigns.ts';

const AGENT = 'Nexus-CRM website check', PAGES = 20;
export type Issue = { id: string; level: 'high' | 'medium' | 'low'; title: string; how: string; pages: string[]; n?: number };
type Page = { url: string; status: number; ms: number; title: string; desc: string; h1: number; view: boolean; lang: boolean; canon: string; noindex: boolean; noalt: number; imgs: number; schema: string[]; words: number; links: string[]; http: number; phone: boolean; form: boolean; size: number };
const T: Record<string, [Issue['level'], string, string]> = {
  https: ['high', 'The website does not use a safe connection', 'Turn on HTTPS at your hosting company and send all visitors of the http address to it.'],
  noindex: ['high', 'Pages are hidden from search engines', 'Take the word "noindex" out of the robots tag of these pages if people should find them.'],
  broken: ['high', 'Links lead to pages that do not exist', 'Correct the links, or send visitors of the old address to the right page.'],
  title: ['high', 'Pages have no title', 'Write a title of up to 60 signs that says what the page offers and where.'],
  slow: ['high', 'The server answers slowly', 'Ask your hosting company, use a cache, or move to a faster server. Aim for less than 0.8 seconds.'],
  mobile: ['high', 'Pages are not made for phones', 'Add the viewport tag and check the layout on a small screen.'],
  twins: ['medium', 'Several pages have the same title', 'Give each page a title of its own.'],
  long: ['low', 'Titles are too long', 'Search engines cut titles after about 60 signs. Put the important words first.'],
  desc: ['medium', 'Pages have no description', 'Write one or two sentences of up to 155 signs. They are often shown below the title in the search results.'],
  h1: ['medium', 'The main heading is missing or there are several', 'Give each page exactly one H1 heading.'],
  alt: ['medium', 'Pictures have no description', 'Describe in a few words what each picture shows. People who cannot see it and search engines need it.'],
  thin: ['medium', 'Pages have very little text', 'Answer the questions that your customers ask. A page with less than 150 words is rarely found.'],
  schema: ['medium', 'Search engines get no data about your business', 'Add structured data of the type LocalBusiness with name, address, phone and opening hours to the home page.'],
  sitemap: ['medium', 'There is no sitemap', 'Make a sitemap.xml and enter it in Google Search Console.'],
  robots: ['low', 'There is no robots.txt', 'Add a robots.txt file that names your sitemap.'],
  ai: ['medium', 'AI assistants are not allowed to read the website', 'Your robots.txt keeps out the readers of AI assistants. Take these lines away if they should name your business.'],
  canon: ['low', 'Pages do not say which address is the main one', 'Add a canonical link to each page.'],
  lang: ['low', 'The language of the pages is not given', 'Add the lang attribute to the html tag.'],
  mixed: ['low', 'Safe pages load unsafe files', 'Change the addresses of pictures and files from http to https.'],
  phone: ['medium', 'The phone number cannot be tapped', 'Make the phone number a link, so that people can call with one tap.'],
};
const WEIGHT = { high: 10, medium: 5, low: 2 };
const text = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;|&#34;/g, '"').replace(/&#0?39;|&rsquo;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
const attr = (tag: string, n: string) => { const m = new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : null };
export const readPage = (url: string, status: number, ms: number, h: string): Page => within(() => look(url, status, ms, h), 1000);
function look(url: string, status: number, ms: number, h: string): Page {
  const body = h.replace(/<!--[\s\S]*?-->/g, ''), plain = body.replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' '), tags = (n: string) => plain.match(new RegExp(`<${n}\\b[^>]*>`, 'gi')) || [], metas = tags('meta'), meta = (n: string) => { const m = metas.find(t => (attr(t, 'name') || attr(t, 'property') || '').toLowerCase() === n); return m ? attr(m, 'content') || '' : '' }, imgs = tags('img'), schema: string[] = [];
  for (const m of body.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) try { const walk = (x: any, d = 0) => { if (!x || typeof x !== 'object' || d > 6) return; if (Array.isArray(x)) return x.forEach(y => walk(y, d + 1)); if (x['@type']) schema.push(...[].concat(x['@type']).map(String)); Object.values(x).forEach(y => walk(y, d + 1)) }; walk(JSON.parse(m[1]!)) } catch { /* broken data does not count */ }
  const links: string[] = []; for (const a of tags('a')) { const r = attr(a, 'href'); if (!r || /^(#|mailto:|tel:|javascript:|data:)/i.test(r)) continue; try { const u = new URL(r.replace(/&amp;/g, '&'), url); u.hash = ''; links.push(u.href) } catch { /* not an address */ } }
  const link = tags('link').find(t => /canonical/i.test(attr(t, 'rel') || ''));
  return { url, status, ms, size: h.length, title: text(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] || '').slice(0, 300), desc: meta('description').slice(0, 500), h1: tags('h1').length, view: /width/i.test(meta('viewport')), lang: !!attr(/<html\b[^>]*>/i.exec(body)?.[0] || '', 'lang'), canon: link ? attr(link, 'href') || '' : '', noindex: /noindex/i.test(meta('robots')), imgs: imgs.length, noalt: imgs.filter(i => attr(i, 'alt') === null).length, schema: [...new Set(schema)], words: text(/<body\b[\s\S]*/i.exec(plain)?.[0] || plain).split(' ').filter(w => w.length > 1).length, links: [...new Set(links)], http: url.startsWith('https:') ? (body.match(/<(?:img|script|iframe|source)\b[^>]*\bsrc\s*=\s*["']http:\/\//gi) || []).length : 0, phone: /href\s*=\s*["']?tel:/i.test(body), form: /<form\b/i.test(body) };
}
type Rules = { bots: string[]; no: string[]; yes: string[] }[];
export function readRobots(s: string): { rules: Rules; maps: string[] } {
  const rules: Rules = [], maps: string[] = []; let g: Rules[number] | null = null, open = false; for (const line of s.split(/\r?\n/)) { const m = /^\s*([a-z-]+)\s*:\s*(.*?)\s*(#.*)?$/i.exec(line); if (!m) continue; const k = m[1]!.toLowerCase(), v = m[2]!; if (k === 'sitemap') maps.push(v); else if (k === 'user-agent') { if (!open) { g = { bots: [], no: [], yes: [] }; rules.push(g); open = true } g!.bots.push(v.toLowerCase()) } else { open = false; if (g && v) { if (k === 'disallow') g.no.push(v); if (k === 'allow') g.yes.push(v) } } } return { rules, maps };
}
/** A * stands for anything, a $ at the end for the end. Looks for one part after the other, so many stars cost nothing. */
function fits(rule: string, path: string) {
  const end = rule.endsWith('$'), l = (end ? rule.slice(0, -1) : rule).split('*'), last = l.length > 1 ? l.pop()! : null; if (!path.startsWith(l[0]!)) return false; let at = l[0]!.length;
  if (last === null) return !end || at === path.length; for (const x of l.slice(1)) { const i = path.indexOf(x, at); if (i < 0) return false; at = i + x.length }
  return end ? path.length - last.length >= at && path.endsWith(last) : path.indexOf(last, at) >= 0;
}
/** The longest rule wins, as the standard says. */
export function mayRead(rules: Rules, bot: string, path: string) {
  const own = rules.filter(g => g.bots.includes(bot)), l = own.length ? own : rules.filter(g => g.bots.includes('*')), hit = (p: string) => fits(p, path) ? p.length : -1; const best = (k: 'no' | 'yes') => Math.max(-1, ...l.flatMap(g => g[k].map(hit))); return best('yes') >= best('no');
}
/** One address, following up to five forwards. Never throws. */
async function open(url: string, max = 600_000) { let at = url, first = Date.now(); for (let i = 0; i < 6; i++) { const t = Date.now(); try { const r = await call(at, { method: 'GET', headers: { 'user-agent': AGENT, accept: 'text/html,application/xhtml+xml,*/*;q=0.5' }, ms: 15_000, max }); if (r.status >= 300 && r.status < 400 && r.location) { at = new URL(r.location, at).href; continue } return { url: at, status: r.status, text: r.text, ms: Date.now() - t, all: Date.now() - first } } catch (e) { return { url: at, status: 0, text: '', ms: Date.now() - t, all: 0, error: (e as Error).message } } } return { url: at, status: 310, text: '', ms: 0, all: 0, error: 'The address forwards in a circle' } }

export async function crawl(start: string, most = PAGES) {
  const end = Date.now() + 90_000, u0 = new URL(start), rob = await open(u0.origin + '/robots.txt', 100_000), has = rob.status === 200 && !/<html/i.test(rob.text), { rules, maps } = has ? readRobots(rob.text) : { rules: [], maps: [] }; if (!mayRead(rules, 'nexus-crm', u0.pathname)) throw new Error('This website does not allow checks in its robots.txt');
  const home = await open(start); if (!home.status || home.status >= 400) throw new Error(home.error || 'The website did not answer with a page'); const u = new URL(home.url), same = (x: string) => { try { return new URL(x).host.replace(/^www\./, '') === u.host.replace(/^www\./, '') } catch { return false } };
  const map = await open(maps.find(same) || u.origin + '/sitemap.xml'), locs = map.status === 200 ? [...map.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(m => m[1]!.replace(/&amp;/g, '&')) : [], hasMap = map.status === 200 && /<(urlset|sitemapindex)\b/i.test(map.text);
  const pages = [readPage(home.url, home.status, home.ms, home.text)], seen = new Set([home.url, start]), broken: { url: string; on: string }[] = [], list: { url: string; on: string }[] = [], add = (l: string[], on: string) => { for (const x of l) if (!seen.has(x) && same(x) && !/\.(jpe?g|png|gif|webp|svg|pdf|zip|mp4|mp3|css|js|xml|docx?|xlsx?)(\?|$)/i.test(x) && list.length < 400 && mayRead(rules, 'nexus-crm', new URL(x).pathname)) { seen.add(x); list.push({ url: x, on }) } };
  add(pages[0]!.links, home.url); if (!/<sitemapindex/i.test(map.text)) add(locs, 'sitemap.xml');
  while (list.length && pages.length + broken.length < most && Date.now() < end) { const l = await Promise.all(list.splice(0, Math.min(3, most - pages.length - broken.length)).map(async x => ({ x, r: await open(x.url) }))); for (const { x, r } of l) { if (r.status === 404 || r.status === 410) broken.push({ url: x.url, on: x.on }); else if (r.status === 200 && /<html|<body|<!doctype/i.test(r.text)) { seen.add(r.url); if (pages.some(p => p.url === r.url)) continue; const p = readPage(r.url, r.status, r.ms, r.text); pages.push(p); add(p.links, p.url) } } }
  const secure = home.url.startsWith('https:'), plain = secure ? await open(u.origin.replace('https:', 'http:') + '/', 1000) : null, issues: Issue[] = [], put = (id: string, l: string[], n?: number) => { if (l.length) issues.push({ id, level: T[id]![0], title: T[id]![1], how: T[id]![2], pages: l.slice(0, 10), n: n ?? l.length }) }, of = (f: (p: Page) => boolean) => pages.filter(f).map(p => p.url), whole = [home.url], shown = pages.filter(p => !p.noindex), titles = new Map<string, string[]>(); for (const p of shown) if (p.title) titles.set(p.title, [...titles.get(p.title) || [], p.url]);
  put('https', secure && plain!.url.startsWith('https:') || (secure && plain!.status === 0) ? [] : whole); put('noindex', of(p => p.noindex)); put('broken', [...new Set(broken.map(b => `${b.url} ← ${b.on}`))]); put('title', of(p => !p.title)); const mid = [...pages].sort((a, b) => a.ms - b.ms)[Math.floor(pages.length / 2)]!.ms; put('slow', mid > 800 ? of(p => p.ms > 800) : []); put('mobile', of(p => !p.view));
  put('twins', [...titles.values()].filter(l => l.length > 1).flat()); put('long', of(p => [...p.title].length > 65)); put('desc', shown.filter(p => !p.desc).map(p => p.url)); put('h1', of(p => p.h1 !== 1)); put('alt', of(p => p.noalt > 0), pages.reduce((n, p) => n + p.noalt, 0)); put('thin', shown.filter(p => p.words < 150).map(p => p.url)); put('schema', pages.some(p => p.schema.some(s => /Business|Organization|Dentist|Physician|Medical|Store|Restaurant|Service|Attorney|Salon|Hotel/i.test(s))) ? [] : whole);
  put('sitemap', hasMap ? [] : whole); put('robots', has ? [] : whole); const bots = ['gptbot', 'oai-searchbot', 'claudebot', 'claude-searchbot', 'perplexitybot', 'google-extended'].filter(b => !mayRead(rules, b, '/')); put('ai', bots.length ? bots : []); put('canon', of(p => !p.canon)); put('lang', of(p => !p.lang)); put('mixed', of(p => p.http > 0)); put('phone', pages.some(p => p.phone) ? [] : whole);
  const one = new Set(['https', 'schema', 'sitemap', 'robots', 'ai', 'phone']), lost = issues.reduce((n, i) => n + WEIGHT[i.level] * (one.has(i.id) ? 1 : .4 + .6 * Math.min(1, i.pages.length / Math.min(10, pages.length))), 0), rank = { high: 0, medium: 1, low: 2 };
  return { score: Math.max(0, Math.round(100 - lost)), ms: mid, issues: issues.sort((a, b) => rank[a.level] - rank[b.level]), url: home.url, pages: pages.map(p => ({ url: p.url, title: p.title, desc: p.desc, ms: p.ms, words: p.words, h1: p.h1, schema: p.schema, size: p.size })) };
}
