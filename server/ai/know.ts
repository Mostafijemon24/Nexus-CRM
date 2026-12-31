// What the agents know. Texts, questions, tables, files and websites are cut into short parts; an agent gets everything when it is little, and searches when it is much.
import { within } from '../within.ts';
import { inflateRawSync } from 'node:zlib';
import { call } from '../campaigns.ts';
import { parseCsv } from '../csv.ts';
import { tx, type Q } from '../db.ts';
import type { At } from '../talk.ts';

export type Part = { title: string; url?: string; body: string };
const SIZE = 1100;
/** Cuts at headings, then at paragraphs, then at sentences. Every part keeps its heading. */
export function cut(text: string, title = '', url?: string): Part[] {
  const out: Part[] = []; let head = title, buf = ''; const push = () => { const b = buf.trim(); if (b) out.push({ title: head.slice(0, 200), url, body: b }); buf = '' };
  for (const p of text.replace(/\r/g, '').replace(/\0/g, '').split(/\n{2,}|\n(?=#{1,4} )/)) {
    const h = /^#{1,4} (.+)/.exec(p); if (h) { push(); head = title && title !== h[1] ? `${title}: ${h[1]!.trim()}` : h[1]!.trim() } const body = h ? p.slice(h[0].length).trim() : p.trim(); if (!body) continue;
    for (const s of body.length > SIZE ? body.match(/[^.!?。！？।؟\n]{1,900}(?:[.!?。！？।؟\n]+|$)/g) || [body.slice(0, SIZE)] : [body]) { if (buf.length + s.length > SIZE) push(); buf += (buf ? body.length > SIZE ? '' : '\n' : '') + s }
  } push(); return out;
}
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', bull: '•', middot: '·' };
const ent = (s: string) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, k) => k[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) || 32 : Number(k.slice(1)) || 32)) : ENT[k.toLowerCase()] ?? m);
/** The words of a web page, without menus, scripts and footers. */
export const pageText = (html: string) => within(() => words(html));
function words(html: string) {
  const title = ent((/<title[^>]*>([^<]*)/i.exec(html)?.[1] || '').trim()).slice(0, 200), links = [...html.matchAll(/<a\b[^>]*?\shref\s*=\s*["']?([^"'\s>]+)/gi)].map(m => ent(m[1]!)), about = ent(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)/i.exec(html)?.[1] || '');
  let s = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript|svg|template|iframe|nav|footer|form|head)\b[\s\S]*?<\/\1\s*>/gi, ' '); const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(s); if (main && main[1]!.replace(/<[^>]+>/g, '').trim().length > 200) s = main[1]!;
  s = s.replace(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, n, x) => `\n\n${'#'.repeat(Number(n))} ${x.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}\n\n`).replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/(td|th)>/gi, ' | ').replace(/<br\s*\/?>|<\/(tr|li|dt|dd)>/gi, '\n').replace(/<\/?(p|div|section|article|header|table|ul|ol|dl|blockquote|aside)\b[^>]*>/gi, '\n\n').replace(/<[^>]+>/g, '');
  return { title, links, text: (about ? about + '\n\n' : '') + ent(s).replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() };
}
const PAGE = { method: 'GET', headers: { accept: 'text/html', 'accept-language': '*' }, ms: 15000, max: 3e6 };
async function get(url: string) { for (let i = 0, u = url; i < 5; i++) { const r = await call(u, PAGE); if (r.status >= 300 && r.status < 400 && r.location) { u = new URL(r.location, u).href; continue } return { ...r, url: u } } throw new Error('This address leads round in circles') }
/** Reads one website, page by page, and never leaves it. Pages that the owner closed for robots are left out. */
export async function readSite(start: string, max: number): Promise<{ parts: Part[]; pages: number }> {
  const first = await get(start); if (first.status !== 200) throw new Error(`The website answered with ${first.status}`); const root = new URL(first.url), host = root.host.replace(/^www\./, ''), seen = new Set<string>(), todo = [root.origin + root.pathname + root.search], parts: Part[] = [], bodies = new Set<string>(); let pages = 0;
  const rob = await call(root.origin + '/robots.txt', { method: 'GET', ms: 8000, max: 100_000 }).catch(() => null), no: string[] = []; if (rob?.status === 200) { let all = false; for (const l of rob.text.split('\n')) { const m = /^\s*(user-agent|disallow)\s*:\s*(\S*)/i.exec(l); if (!m) continue; if (/agent/i.test(m[1]!)) all = m[2] === '*'; else if (all && m[2]) no.push(m[2].replace(/\*.*$/, '')) } }
  while (todo.length && pages < max && seen.size < max * 3) {
    const u = todo.shift()!; if (seen.has(u)) continue; seen.add(u); const p = new URL(u).pathname; if (no.some(x => x && p.startsWith(x))) continue;
    const r = seen.size === 1 ? first : await get(u).catch(() => null); if (!r || r.status !== 200 || new URL(r.url).host.replace(/^www\./, '') !== host || !/<(html|body|p|div)\b/i.test(r.text)) continue; const t = pageText(r.text); if (t.text.length > 40 && !bodies.has(t.text)) { bodies.add(t.text); parts.push(...cut(t.text, t.title, u)); pages++ }
    for (const l of t.links) { let x: URL; try { x = new URL(l, r.url) } catch { continue } if (!/^https?:$/.test(x.protocol) || x.host.replace(/^www\./, '') !== host || /\.(jpe?g|png|gif|webp|svg|pdf|zip|docx?|xlsx?|mp[34]|css|js|ico|xml|json)$/i.test(x.pathname) || /\/(wp-admin|wp-login|cart|checkout|login|feed)\b/i.test(x.pathname)) continue; const y = root.origin + x.pathname + x.search; if (!seen.has(y) && todo.length < 2000) todo.push(y) }
  }
  if (!parts.length) throw new Error('No text was found on this website. Pages that are drawn only by scripts cannot be read.'); return { parts, pages };
}

/** One file out of a zip, which is what a Word document is. null: the first one. */
export function unzip(b: Buffer, want: string | null) {
  let e = b.length - 22; while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0) return null; let p = b.readUInt32LE(e + 16);
  for (let i = b.readUInt16LE(e + 10); i > 0 && p + 46 <= b.length && b.readUInt32LE(p) === 0x02014b50; i--) { const how = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20), n = b.readUInt16LE(p + 28), at = b.readUInt32LE(p + 42), name = b.toString('utf8', p + 46, p + 46 + n); if (want === null || name === want) { const s = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), d = b.subarray(s, s + size); return how === 8 ? inflateRawSync(d, { maxOutputLength: 50e6 }) : how === 0 ? d : null } p += 46 + n + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32) } return null;
}
/** The text of a file, or a plain reason why there is none. */
export async function fileText(name: string, b: Buffer): Promise<string> {
  const ext = (/\.(\w+)$/.exec(name)?.[1] || '').toLowerCase(); let s = '';
  try {
    if (ext === 'pdf') { const { extractText, getDocumentProxy } = await import('unpdf'); const d = await getDocumentProxy(new Uint8Array(b)); if (d.numPages > 500) throw new Error('too many'); s = (await extractText(d, { mergePages: false })).text.join('\n\n'); if (s.replace(/\s/g, '').length < 20) return Promise.reject(new Error('There is no text in this PDF. It may be a scan, a picture of paper.')) }
    else if (ext === 'docx') { const x = unzip(b, 'word/document.xml')?.toString('utf8') || ''; s = within(() => ent(x.replace(/<w:pStyle w:val="(?:Heading|Titre|berschrift|Ttulo)\w*?(\d)"\/>/g, '\u0001').replace(/<w:tab\/>/g, '\t').replace(/<w:br\/>/g, '\n').replace(/<\/w:tc>/g, ' | ').replace(/<\/w:p>/g, '\n\n').replace(/<[^>]+>/g, '')).replace(/([^\n]*)\u0001([^\n]*)/g, '## $1$2')) }
    else if (['txt', 'md', 'csv', 'tsv'].includes(ext)) s = b.toString('utf8'); else if (ext === 'html' || ext === 'htm') s = pageText(b.toString('utf8')).text;
    else return Promise.reject(new Error(/^xls/.test(ext) ? 'Save this table as CSV first, then add it here' : ext === 'doc' ? 'Save this document as DOCX or PDF first, then add it here' : 'This kind of file cannot be read. Use PDF, DOCX, TXT, CSV or HTML.'));
  } catch { throw new Error('This file could not be read. It may be damaged or have a password.') }
  s = s.replace(/\0/g, '').trim(); if (!s) throw new Error('There is no text in this file'); return s.slice(0, 2_000_000);
}
/** Each row of a table becomes one sentence with the names of the columns, so that a row is still understood on its own. */
export const tableParts = (rows: string[][], title: string): Part[] => { const [h = [], ...l] = rows; let out: Part[] = [], buf = ''; for (const r of l) { const s = r.map((v, i) => v.trim() ? `${(h[i] || '').trim() || i + 1}: ${v.trim()}` : '').filter(Boolean).join('; '); if (buf.length + s.length > SIZE && buf) { out.push({ title, body: buf }); buf = '' } buf += (buf ? '\n' : '') + s.slice(0, 3000) } if (buf) out.push({ title, body: buf }); return out };
export const partsOf = (s: { kind: string; name: string; data: any }): Part[] => s.kind === 'faq' ? (s.data.items || []).filter((x: any) => x.q && x.a).map((x: any) => ({ title: String(x.q).slice(0, 300), body: String(x.a) })) : s.kind === 'table' || /\.(csv|tsv)$/i.test(s.data.file || '') ? tableParts(s.kind === 'table' ? s.data.rows || [] : parseCsv(s.data.text || ''), s.name) : cut(String(s.data.text || ''), s.name);

/** Puts the parts of one source in place of the old ones. */
export async function store(q: Q, at: At, source: string, parts: Part[]) {
  const l = parts.slice(0, 5000); await q.all('delete from ai_chunks where source_id = $1', [source]); for (let i = 0; i < l.length; i += 200) { const p = l.slice(i, i + 200); await q.all(`insert into ai_chunks (agency_id, account_id, source_id, n, title, url, body) select $1, $2, $3, $4 + x.n, x.t, nullif(x.u, ''), x.b from unnest($5::int[], $6::text[], $7::text[], $8::text[]) x(n, t, u, b)`, [at.agency, at.account, source, i, p.map((_, k) => k), p.map(x => x.title), p.map(x => x.url || ''), p.map(x => x.body)]) }
  await q.all('update ai_sources set size = $2, updated_at = now() where id = $1', [source, l.reduce((n, x) => n + x.title.length + x.body.length, 0)]);
}
/** The worker reads websites that are new or due again. */
export async function readSources() {
  const l = await tx({ scope: 'system' }, q => q.all(`update ai_sources set status = 'Reading', lease_until = now() + interval '20 minutes' where id in (select id from ai_sources where kind = 'website' and next_at <= now() and (lease_until is null or lease_until < now()) order by next_at limit 3 for update skip locked) returning *`));
  await Promise.all(l.map(async s => {
    const at = { agency: s.agency_id, account: s.account_id }; let error: string | null = null, got: Awaited<ReturnType<typeof readSite>> | null = null; try { got = await readSite(s.config.url, Math.min(200, Math.max(1, Number(s.config.max) || 50))) } catch (e) { error = String((e as Error).message).slice(0, 300) }
    await tx({ scope: 'account', ...at }, async q => { const c = await q.one('select id, size from ai_sources where id = $1 for update', [s.id]); if (!c) return; if (got) await store(q, at, s.id, got.parts); // an old copy stays when the website is down for a moment
      await q.all(`update ai_sources set status = $2, error = $3, lease_until = null, data = data || $4, next_at = case config->>'every' when 'day' then now() + interval '1 day' when 'week' then now() + interval '7 days' when 'month' then now() + interval '30 days' end where id = $1`, [s.id, error && !c.size ? 'Failed' : 'Ready', error, got ? { pages: got.pages, read: new Date().toISOString() } : {}]) });
  }));
}

export type Know = { all?: boolean; ids?: string[] };
const chosen = (q: Q, k: Know) => q.all(`select id, name, kind, size from ai_sources where status <> 'Waiting' and size > 0 and ($1 or id = any($2::uuid[])) order by created_at, id`, [k?.all !== false, k?.ids || []]);
/** Everything as one text when it is little; otherwise null, and the agent searches. */
export async function knowledge(q: Q, k: Know): Promise<{ text: string | null; ids: string[]; names: string[] }> {
  const l = await chosen(q, k), ids = l.map(x => x.id as string), size = l.reduce((n, x) => n + x.size, 0), names = l.map(x => x.name as string); if (!l.length) return { text: '', ids, names }; if (size > 12_000) return { text: null, ids, names };
  return { ids, names, text: (await q.all('select title, body from ai_chunks where source_id = any($1::uuid[]) order by source_id, n', [ids])).map(x => `### ${x.title}\n${x.body}`).join('\n\n') };
}
/** Finds parts by their words. Languages without spaces between words are compared by pairs of letters. */
export async function search(q: Q, ids: string[], query: string, n = 6): Promise<(Part & { source: string })[]> {
  const words = [...new Set((query.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []).filter(w => w.length > 1))].slice(0, 30), pairs = words.flatMap(w => /[\u3040-\u30ff\u3400-\u9fff\u0e00-\u0e7f]/.test(w) ? Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2)) : w.length > 3 ? [w.slice(0, Math.max(4, Math.ceil(w.length * .7)))] : []).slice(0, 60); if (!words.length || !ids.length) return [];
  const l = await q.all(`select c.title, c.url, c.body, s.name as source, ts_rank_cd(c.words, w) as r from ai_chunks c join ai_sources s on s.id = c.source_id, to_tsquery('simple', $2) w where c.source_id = any($1::uuid[]) and c.words @@ w order by r desc limit 30`, [ids, words.map(w => `'${w.replace(/['\\]/g, '')}':*`).join(' | ')]);
  const more = pairs.length ? await q.all(`select c.title, c.url, c.body, s.name as source, 0 as r from ai_chunks c join ai_sources s on s.id = c.source_id where c.source_id = any($1::uuid[]) and lower(c.title || ' ' || c.body) like any($2) limit 60`, [ids, pairs.map(p => `%${p.replace(/[\\%_]/g, '\\$&')}%`)]) : [];
  const keys = [...new Set([...words.map(w => w.length > 4 ? w.slice(0, Math.ceil(w.length * .7)) : w), ...pairs])], seen = new Map<string, any>(); for (const x of [...l, ...more]) { const k = x.title + '\n' + x.body; if (seen.has(k)) continue; const t = x.title.toLowerCase(), b = x.body.toLowerCase(); seen.set(k, { ...x, s: keys.reduce((n, w) => n + (t.includes(w) ? 2 : 0) + (b.includes(w) ? 1 : 0), 0) + Number(x.r) }) }
  return [...seen.values()].sort((a, b) => b.s - a.s).slice(0, n).map(x => ({ title: x.title, url: x.url || undefined, body: x.body, source: x.source }));
}
