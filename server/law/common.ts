// Small helpers of the module for rules and access.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { at, type Acc } from '../crud.ts';
import type { Q } from '../db.ts';
import { audit, fail } from '../http.ts';

export const B = '/api/accounts/:acc/law';
export const log = (q: Q, r: any, c: Acc, did: string, item = '') => audit(q, r, c.me, did, item, at(c));
export const day = (v: unknown, name: string, need = false): string | null => { const s = String(v || '').trim(); if (!s) return need ? fail(400, 'Choose a date', name) : null; if (!/^(19|20)\d\d-\d\d-\d\d$/.test(s) || Number.isNaN(+new Date(s)) || new Date(s).toISOString().slice(0, 10) !== s) fail(400, 'This is not a date', name); return s };
export const iso = (d: Date) => d.toISOString().slice(0, 10), plus = (from: string | Date, days: number) => iso(new Date(+new Date(from) + days * 86400_000));
/** One month later, or the last day of the next month when it is shorter. */
export const months = (from: Date, n: number) => { const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + n, 1)), last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); d.setUTCDate(Math.min(from.getUTCDate(), last)); return iso(d) };
/** The part of the settings with this name is replaced. */
export const keepSet = (q: Q, c: { agency: { id: string }; account: { id: string } }, part: string, v: unknown) => q.all(`insert into lw_set (agency_id, account_id, doc) values ($1, $2, jsonb_build_object($3::text, $4::jsonb)) on conflict (account_id) do update set doc = lw_set.doc || excluded.doc, updated_at = now()`, [c.agency.id, c.account.id, part, JSON.stringify(v)]);

const KINDS: [string, (b: Buffer) => boolean][] = [['application/pdf', b => b.subarray(0, 5).toString('latin1') === '%PDF-'], ['image/png', b => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'], ['image/jpeg', b => b.subarray(0, 3).toString('hex') === 'ffd8ff'], ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', b => b.subarray(0, 4).toString('hex') === '504b0304']];
/** A signed paper: PDF, picture or Word, up to 10 MB. What it is, is read from the file and not from its name. */
export function paper(b: unknown, name: unknown) {
  if (!Buffer.isBuffer(b) || !b.length) return fail(400, 'Choose a file', 'file'); const k = KINDS.find(x => x[1](b)); if (!k) return fail(400, 'Choose a PDF, a picture or a Word file', 'file');
  return { file: b, file_type: k[0], file_name: String(name || 'agreement').replace(/[\0-\x1f"\\/]/g, '').trim().slice(0, 120) || 'agreement' };
}
export const papers = (app: FastifyInstance) => app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 10 * 1048576 }, (_r, b, done) => done(null, b));
export const sendPaper = (p: FastifyReply, x: any) => x?.file ? p.type(x.file_type).header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(x.file_name)}`).header('cache-control', 'no-store').header('content-security-policy', "default-src 'none'; sandbox").send(x.file) : fail(404, 'Not found');
