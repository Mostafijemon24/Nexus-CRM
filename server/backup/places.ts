// Where copies are sent besides this server: Google Drive and S3-type clouds.
import { AwsClient } from 'aws4fetch';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.ts';

export type Kind = 'Google Drive' | 'Amazon S3' | 'Cloudflare R2' | 'Backblaze B2';
export type S3 = { bucket: string; key: string; secret: string; region: string; account?: string };
export type Drive = { refresh: string; folder: string; folderId?: string };
export interface Place { put(name: string, path: string, size: number): Promise<string>; get(ref: string, to: string): Promise<void>; del(ref: string): Promise<void> }
const T = () => AbortSignal.timeout(config.test ? 20_000 : 3 * 3600_000), bad = async (r: Response, what: string) => { const t = await r.text().catch(() => ''); throw new Error(`${what} (${r.status}) ${/<Code>(\w+)</.exec(t)?.[1] || /"(?:reason|error_description|error)":\s*"([^"]+)"/.exec(t)?.[1] || ''}`.trim()) };
const save = async (r: Response, to: string) => pipeline(Readable.fromWeb(r.body as any), createWriteStream(to, { mode: 0o600 }));
const body = (path: string, size: number) => ({ body: Readable.toWeb(createReadStream(path)) as any, duplex: 'half', headers: { 'content-length': String(size), 'content-type': 'application/octet-stream' } }) as any;

// The address is always built from these patterns, never taken from what somebody typed, so it cannot point inside this network.
export const s3Url = (k: Kind, c: S3) => { if (!/^[a-z0-9.-]{3,63}$/.test(c.bucket)) throw new Error('Check the bucket name'); if (k === 'Cloudflare R2' ? !/^[a-f0-9]{32}$/.test(c.account || '') : !/^[a-z]{2}(-[a-z]+)+-\d{1,3}$/.test(c.region)) throw new Error(k === 'Cloudflare R2' ? 'Check the account ID' : 'Check the region');
  return (config.s3Api || (k === 'Amazon S3' ? `https://s3.${c.region}.amazonaws.com` : k === 'Cloudflare R2' ? `https://${c.account}.r2.cloudflarestorage.com` : `https://s3.${c.region}.backblazeb2.com`)) + '/' + c.bucket };
function s3(k: Kind, c: S3): Place {
  const a = new AwsClient({ accessKeyId: c.key, secretAccessKey: c.secret, service: 's3', region: k === 'Cloudflare R2' ? 'auto' : c.region, retries: 0 }), at = (n: string) => `${s3Url(k, c)}/${n.split('/').map(encodeURIComponent).join('/')}`;
  const go = async (n: string, o: any = {}) => { const s = await a.sign(at(n), { method: o.method, headers: { ...o.headers, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' } }); return await fetch(s.url, { method: s.method, headers: s.headers, body: o.body, duplex: o.duplex, redirect: 'error', signal: T() } as any) };
  return {
    async put(n, p, size) { if (size > 5e9) throw new Error('This copy is larger than 5 GB, which this cloud does not accept in one piece'); const r = await go(n, { method: 'PUT', ...body(p, size) }); if (!r.ok) await bad(r, 'The cloud refused the copy'); return n },
    async get(n, to) { const r = await go(n); if (!r.ok) await bad(r, 'The copy could not be read'); await save(r, to) },
    async del(n) { const r = await go(n, { method: 'DELETE' }); if (!r.ok && r.status !== 404) await bad(r, 'The old copy could not be removed') },
  };
}
const API = () => config.googleApi || 'https://www.googleapis.com', TOKEN = () => config.googleApi ? config.googleApi + '/token' : 'https://oauth2.googleapis.com/token';
export async function googleToken(p: Record<string, string>) { const r = await fetch(TOKEN(), { method: 'POST', body: new URLSearchParams({ client_id: config.google.id, client_secret: config.google.secret, ...p }), signal: AbortSignal.timeout(20_000) }); if (!r.ok) await bad(r, 'Google did not accept the sign-in. Connect it again.'); return await r.json() as { access_token: string; refresh_token?: string; scope?: string } }
function drive(c: Drive, keep: (c: Drive) => Promise<void>): Place {
  let tok = ''; const go = async (u: string, o: any = {}) => { tok ||= (await googleToken({ grant_type: 'refresh_token', refresh_token: c.refresh })).access_token; return await fetch(API() + u, { ...o, headers: { ...o.headers, authorization: 'Bearer ' + tok }, signal: T() }) };
  const folder = async () => { if (c.folderId) { const r = await go(`/drive/v3/files/${c.folderId}?fields=id,trashed`); if (r.ok && !((await r.json()) as any).trashed) return c.folderId } const r = await go('/drive/v3/files?fields=id', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: c.folder, mimeType: 'application/vnd.google-apps.folder' }) }); if (!r.ok) await bad(r, 'Google Drive did not make the folder'); c.folderId = ((await r.json()) as any).id as string; await keep(c); return c.folderId };
  return {
    async put(n, p, size) {
      const s = await go('/upload/drive/v3/files?uploadType=resumable&fields=id', { method: 'POST', headers: { 'content-type': 'application/json', 'x-upload-content-length': String(size) }, body: JSON.stringify({ name: n.split('/').pop(), parents: [await folder()] }) }), u = s.headers.get('location'); if (!s.ok || !u) return await bad(s, 'Google Drive refused the copy');
      const r = await fetch(u, { method: 'PUT', ...body(p, size), signal: T() }); if (!r.ok) await bad(r, 'Google Drive refused the copy'); return ((await r.json()) as any).id;
    },
    async get(ref, to) { const r = await go(`/drive/v3/files/${encodeURIComponent(ref)}?alt=media`); if (!r.ok) await bad(r, 'The copy could not be read'); await save(r, to) },
    async del(ref) { const r = await go(`/drive/v3/files/${encodeURIComponent(ref)}`, { method: 'DELETE' }); if (!r.ok && r.status !== 404) await bad(r, 'The old copy could not be removed') },
  };
}
export const place = (k: Kind, c: any, keep: (c: any) => Promise<void> = async () => {}): Place => k === 'Google Drive' ? drive(c, keep) : s3(k, c);
