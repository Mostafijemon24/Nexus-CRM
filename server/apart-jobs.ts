// The work of server/apart.ts, inside its own thread.
import { posix } from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { judge } from './agencies/judge.ts';
import { fileText, pageText } from './ai/text.ts';
import { readPage } from './grow/look.ts';
import { read, sheetsOf, type Read } from './pageb/html.ts';
import { openZip } from './pageb/zip.ts';
import { facts } from './report/page.ts';

/** A file of the ZIP file, as a page in the folder dir writes it. */
export const findIn = (dir: string, u: string) => { try { u = decodeURIComponent(u.replace(/[?#].*$/, '')) } catch { return '' } return posix.normalize(u[0] === '/' ? u.slice(1) : posix.join(dir, u)) };
export const JOBS = {
  zip: (i: { data: Uint8Array }) => openZip(Buffer.from(i.data.buffer, i.data.byteOffset, i.data.byteLength)) as Map<string, Uint8Array>,
  page: (i: { html: string; at?: string; sheets?: string[] }): Read => read(i.html, { kind: 'page', at: i.at, sheets: i.sheets }),
  sheets: (i: { html: string }) => sheetsOf(i.html),
  /** Several pages that belong together. paths: where they will be, when links between them should go on working. */
  pages: (i: { pages: { name: string; html: string }[]; css: Record<string, string>; kind: 'page' | 'email'; names: string[]; paths: string[] | null }): Read[] => {
    const end = Date.now() + 10_000; return i.pages.map(({ name, html }) => { const dir = posix.dirname(name || 'x'); return read(html, { kind: i.kind, ms: end - Date.now(), sheets: name ? sheetsOf(html).map(u => Object.hasOwn(i.css, findIn(dir, u)) ? i.css[findIn(dir, u)]! : '') : [], link: i.paths ? u => { if (/^[a-z]+:|^#|^\/\//i.test(u)) return ''; const k = i.names.indexOf(findIn(dir, u)); return k < 0 ? '' : `/${i.paths![k]}${/#[\w-]+$/.exec(u)?.[0] || ''}` } : undefined }) });
  },
  text: (i: { name: string; data: Uint8Array }) => fileText(i.name, Buffer.from(i.data.buffer, i.data.byteOffset, i.data.byteLength)),
  look: (i: { url: string; status: number; ms: number; html: string }) => readPage(i.url, i.status, i.ms, i.html),
  judge: (i: { html: string; seen: Parameters<typeof judge>[1] }) => judge(i.html, i.seen),
  facts,
  words: (i: { html: string }) => pageText(i.html),
};
if (!isMainThread && workerData?.apart) {
  try {
    const out = await (JOBS as any)[workerData.apart](workerData.input), whole = out instanceof Map ? [...new Set([...out.values()].filter(b => b.byteLength === b.buffer.byteLength).map(b => b.buffer))] : [];
    parentPort!.postMessage({ ok: true, out }, whole as ArrayBuffer[]);
  } catch (e: any) { parentPort!.postMessage({ ok: false, error: String(e?.message || e).slice(0, 300), status: e?.status }) }
}
