import nodemailer from 'nodemailer';
import { config } from './config.ts';

const t = config.smtp ? nodemailer.createTransport(config.smtp) : null;
export const canMail = () => !!t;
/** System messages only: invitations, resets, backup alerts. Returns false when it could not be sent. */
export async function mail(to: string, subject: string, text: string, from?: string) {
  if (!t) return false;
  const addr = config.mailFrom.replace(/^.*<|>.*$/g, '');
  try { await t.sendMail({ to, subject, text, from: from ? { name: from, address: addr } : config.mailFrom }); return true } catch (e) { console.error('mail not sent:', (e as Error).message); return false }
}
