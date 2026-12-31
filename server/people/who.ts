// The short part at the end of a tracked link that says for whom it was sent. It carries a check, so nobody can click in the name of somebody else.
import { createHmac } from 'node:crypto';
import { same } from '../crypto.ts';
const mark = (key: string, b: Buffer) => createHmac('sha256', key).update(b).digest().subarray(0, 8);
export const who = (key: string, contact: string) => { const b = Buffer.from(contact.replaceAll('-', ''), 'hex'); return Buffer.concat([b, mark(key, b)]).toString('base64url') };
export const whose = (key: string, s: string) => { const b = Buffer.from(String(s), 'base64url'); return b.length === 24 && same(b.subarray(16), mark(key, b.subarray(0, 16))) ? b.subarray(0, 16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : null };
