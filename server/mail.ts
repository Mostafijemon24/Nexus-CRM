import nodemailer from 'nodemailer';
import { config } from './config.ts';

const t = config.smtp ? nodemailer.createTransport(config.smtp) : null;
export const canMail = () => !!t;
export type MailExtra = { from?: string; replyTo?: string; ics?: { name: string; text: string } };
/** Invitations, resets, backup alerts and messages about bookings. Returns false when it could not be sent. */
export async function mail(to: string, subject: string, text: string, from?: string | MailExtra) {
  const x: MailExtra = typeof from === 'string' ? { from } : from || {};
  if (config.test) { outbox.push({ to, subject, text, ...x }); return true }
  if (!t) return false;
  const addr = config.mailFrom.replace(/^.*<|>.*$/g, '');
  try { await t.sendMail({ to, subject, text, from: x.from ? { name: x.from, address: addr } : config.mailFrom, ...(x.replyTo ? { replyTo: x.replyTo } : {}), ...(x.ics ? { attachments: [{ filename: x.ics.name, content: x.ics.text, contentType: 'text/calendar; charset=utf-8' }] } : {}) }); return true } catch (e) { console.error('mail not sent:', (e as Error).message); return false }
}
/** Only in the automated tests: what would have been sent. */
export const outbox: ({ to: string; subject: string; text: string } & MailExtra)[] = [];
