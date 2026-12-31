// The words in web pages and documents. This file needs nothing else of the program: it runs in a thread of its own, see server/apart.ts.
import { inflateRawSync } from 'node:zlib';
import { within } from '../within.ts';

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
