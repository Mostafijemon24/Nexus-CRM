// Calls to services whose address stands in the program. For an address that somebody typed in, use call() in server/campaigns.ts: it refuses addresses inside our own network.
import { config } from './config.ts';

export type Out = { status: number; ok: boolean; json: any; text: string; headers: Headers; data: Buffer };
export class OutError extends Error { status: number; body: any; constructor(message: string, status = 0, body: any = null) { super(message); this.status = status; this.body = body } }
/** Reads an answer, but never more than max bytes: the other side does not decide how much memory we need. */
async function bytes(r: Response, max: number) {
  if (Number(r.headers.get('content-length')) > max) { await r.body?.cancel().catch(() => {}); throw new Error('too long') } if (!r.body) return Buffer.alloc(0);
  const l: Uint8Array[] = []; let n = 0; for await (const x of r.body as any as AsyncIterable<Uint8Array>) { if ((n += x.length) > max) throw new Error('too long'); l.push(x) } return Buffer.concat(l, n);
}
/** json, form or body: what is sent. max: the longest answer in bytes. ms: how long to wait. Never throws because of the answer, only when there is none. */
export async function out(url: string, o: { method?: string; headers?: Record<string, string>; json?: unknown; form?: Record<string, string>; body?: any; ms?: number; max?: number } = {}): Promise<Out> {
  const u = new URL(url); if (config.test && !config.outApi) throw new OutError('There is no connection to other services in tests');
  const to = config.outApi ? `${config.outApi}/${u.host}${u.pathname}${u.search}` : url, body = o.json !== undefined ? JSON.stringify(o.json) : o.form ? new URLSearchParams(o.form) : o.body;
  let r: Response, data: Buffer; try { r = await fetch(to, { method: o.method || (body === undefined ? 'GET' : 'POST'), headers: { ...(o.json !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers }, body, signal: AbortSignal.timeout(o.ms || 25_000), redirect: 'follow' }); data = await bytes(r, o.max || 50 * 1048576) } catch { throw new OutError('The other side did not answer') }
  const text = data.toString('utf8'); let json: any = null; try { json = JSON.parse(text) } catch {} return { status: r.status, ok: r.ok, json, text, headers: r.headers, data };
}
/** The sentence in which most services say what was wrong. */
export const why = (r: Out, or = 'The other side refused this') => String(r.json?.error?.message || r.json?.error_description || r.json?.message || (typeof r.json?.error === 'string' && r.json.error) || `${or} (${r.status})`).slice(0, 300);
export const good = (r: Out, or?: string) => { if (!r.ok) throw new OutError(why(r, or), r.status, r.json); return r.json };
