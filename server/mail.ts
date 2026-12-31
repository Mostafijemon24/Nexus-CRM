import nodemailer from 'nodemailer';
import { config } from './config.ts';
import { frame, type Skin } from './gaps/look.ts';

const t = config.smtp ? nodemailer.createTransport(config.smtp) : null;
export const canMail = () => !!t;
let last: { error: string | null; at: string | null } = { error: null, at: null };
/** How the last email went, for the owner of the server. */
export const mailState = () => last;
export type MailExtra = { from?: string; replyTo?: string; ics?: { name: string; text: string }; files?: { name: string; type: string; data: Buffer }[]; /** Name, logo and colour of the sender. The text is always sent too. */ skin?: Skin };
/** Invitations, resets, backup alerts and messages about bookings. Returns false when it could not be sent. */
export async function mail(to: string, subject: string, text: string, from?: string | MailExtra) {
  const x: MailExtra = typeof from === 'string' ? { from } : { ...from };
  const f = x.skin ? frame(text, x.skin) : null; delete x.skin;
  if (config.test) { outbox.push({ to, subject, text, ...x, ...(f ? { html: f.html } : {}) }); return true }
  if (!t) return false;
  const addr = config.mailFrom.replace(/^.*<|>.*$/g, '');
  try { await t.sendMail({ to, subject, text, from: x.from ? { name: x.from, address: addr } : config.mailFrom, ...(x.replyTo ? { replyTo: x.replyTo } : {}), ...(f ? { html: f.html } : {}), ...(x.ics || x.files?.length || f?.inline.length ? { attachments: [...(f?.inline || []).map(i => ({ filename: 'logo.' + i.type.slice(6), content: i.data, contentType: i.type, cid: i.cid })), ...(x.ics ? [{ filename: x.ics.name, content: x.ics.text, contentType: 'text/calendar; charset=utf-8' }] : []), ...(x.files || []).map(f => ({ filename: f.name, content: f.data, contentType: f.type }))] } : {}) }); last = { error: null, at: new Date().toISOString() }; return true } catch (e) { last = { error: (e as Error).message.slice(0, 200), at: new Date().toISOString() }; console.error('mail not sent:', (e as Error).message); return false }
}
/** Only in the automated tests: what would have been sent. */
export const outbox: ({ to: string; subject: string; text: string; html?: string } & MailExtra)[] = [];
