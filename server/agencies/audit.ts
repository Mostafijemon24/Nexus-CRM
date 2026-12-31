// Looks at the website of a business the way a visitor and a search engine do. Everything it says was seen in the page itself; it guesses nothing about places in Google.
import { apart } from '../apart.ts';
import { call } from '../campaigns.ts';
import { CHECKS } from './judge.ts';

export { CHECKS };
export type Audit = { url: string; at: string; score: number; areas: { name: string; score: number }[]; checks: { key: string; ok: boolean; note?: string }[]; ms: number; size: number };
const share = (l: Audit['checks']) => { const w = l.reduce((n, c) => n + CHECKS[c.key]![1], 0); return w ? Math.round(l.reduce((n, c) => n + (c.ok ? CHECKS[c.key]![1] : 0), 0) / w * 100) : 0 };
export async function lookAt(site: string): Promise<Audit> {
  const open = async (url: string) => { let at = url; for (let i = 0; i < 6; i++) { const t = Date.now(), r = await call(at, { method: 'GET', headers: { accept: 'text/html', 'user-agent': 'Mozilla/5.0 (compatible; WebsiteCheck/1.0)' }, ms: 15000, max: 1_500_000 }); if (r.status >= 300 && r.status < 400 && r.location) { at = new URL(r.location, at).href; continue } return { ...r, url: at, ms: Date.now() - t } } throw new Error('The website sends visitors in a circle') };
  const host = site.replace(/^https?:\/\//i, '').replace(/\/.*$/, ''), path = site.replace(/^https?:\/\/[^/]*/i, '').replace(/^[^/]*/, '') || '/'; let first: Awaited<ReturnType<typeof open>> | null = null;
  try { first = await open(`https://${host}${path}`) } catch {} const plain = await open(`http://${host}${path}`).catch(e => { if (!first) throw e; return null }), r = first && first.status < 400 ? first : plain || first!; if (r.status >= 400) throw new Error(`The website answered with ${r.status}`);
  const map = await call(new URL('/sitemap.xml', r.url).href, { method: 'GET', ms: 8000, max: 2000 }).catch(() => null), checks = await apart('judge', { html: r.text, seen: { https: r.url.startsWith('https:'), redirect: !plain || plain.url.startsWith('https:'), ms: r.ms, sitemap: !!map && (map.status === 200 && /<(urlset|sitemapindex)/i.test(map.text) || (map.status >= 300 && map.status < 400 && /sitemap/i.test(map.location))) } }, { ms: 3000, mb: 256, sorry: 'This page could not be read. It is too large or damaged.' });

  return { url: r.url, at: new Date().toISOString(), score: share(checks), areas: [...new Set(Object.values(CHECKS).map(c => c[0]))].map(name => ({ name, score: share(checks.filter(c => CHECKS[c.key]![0] === name)) })), checks, ms: r.ms, size: Buffer.byteLength(r.text) };
}
