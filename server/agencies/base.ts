// Small things that all files of the agency level share: settings by subject, and the plain branded page that clients see and print.
import { agencySkin } from '../gaps/look.ts';
import type { FastifyRequest } from 'fastify';
import { baseHost, config, urlFor } from '../config.ts';
import { esc } from '../draw.ts';
import type { Q } from '../db.ts';
import { agencyHost, type Agency } from '../http.ts';
import { canMail, mail } from '../mail.ts';
import { MailError, sendMail, type MailLogin } from '../mailbox.ts';
import { shell } from '../pages.ts';
import { LANGS } from '../words.ts';
import { connection } from '../connections.ts';
import { opt } from './guard.ts';
import { randomUUID } from 'node:crypto';
import { paper, pdfButton } from '../bits/pdf.ts';
import type { NewFile } from '../talk.ts';
import { t } from '../words.ts';

export const SYS = { scope: 'system' } as const;
export const saveOpt = (q: Q, agency: string, key: string, value: object) => q.all('insert into agency_opts (agency_id, key, value) values ($1, $2, $3) on conflict (agency_id, key) do update set value = excluded.value, updated_at = now()', [agency, key, value]);
export const page = (r: FastifyRequest) => Math.max(0, Math.min(1e6, Math.floor(Number((r.query as any).offset) || 0)));
export const whole = (v: unknown, min: number, max: number, or: number) => { const n = Number(v); return v === '' || v == null || !Number.isFinite(n) ? or : Math.min(max, Math.max(min, Math.round(n))) };
export const langIn = (r: FastifyRequest) => { const x = String((r.query as any)?.lang || ''); if (LANGS.includes(x)) return x; for (const l of String(r.headers['accept-language'] || '').toLowerCase().split(',')) { const k = l.trim().slice(0, 2); if (LANGS.includes(k)) return k } return 'en' };
export const homeUrl = (a: Agency) => urlFor(agencyHost(a));

/** An email from the agency itself: through its own mail service when it has one, else through the server. */
export async function agencyMail(a: Agency, m: { to: string; subject: string; text: string; replyTo?: string; files?: NewFile[] }): Promise<string | null> {
  const c = config.test && !process.env.TEST_AGENCY_MAIL ? null : await connection({ agency: a.id }, 'agency-mail');
  if (c) { try { await sendMail({ address: c.config.address, name: a.brand?.sender || a.name, user: c.config.user, password: c.secret.password, smtp_host: c.config.host, smtp_port: Number(c.config.port) } as MailLogin, { id: randomUUID(), to: m.to, subject: m.subject, text: m.text, replyTo: m.replyTo, files: m.files }); return null } catch (e) { return e instanceof MailError ? e.message : 'The email could not be sent' } }
  if (!canMail() && !config.test) return 'Email is not set up on this server'; return await mail(m.to, m.subject, m.text, { from: a.brand?.sender || a.name, replyTo: m.replyTo, files: m.files, skin: agencySkin(a) }) ? null : 'The email could not be sent';
}
const ink = (c: string) => parseInt(c.slice(1, 3), 16) * .299 + parseInt(c.slice(3, 5), 16) * .587 + parseInt(c.slice(5, 7), 16) * .114 > 150 ? '#0b0e18' : '#fff';
/** A page under the name of the agency that also works on paper. body is safe HTML. */
export async function sheet(q: Q, a: Agency, o: { lang: string; title: string; body: string }) {
  const c = await opt(q, a.id, 'company'), color = /^#[0-9a-f]{6}$/i.test(a.brand?.color || '') ? a.brand.color : '#2f5bff', logo = /^data:image\/(png|jpeg|webp);base64,[\w+/=]+$/.test(a.brand?.logo || '') ? a.brand.logo : '';
  return shell({ lang: o.lang, title: `${o.title} · ${a.name}`, head: paper(c.country), css: `:root{--c:${color};--on:${ink(color)}}body{font:16px/1.55 "Hanken Grotesk","Hind Siliguri",Arial,sans-serif;background:#f1f3f9;color:#161a2b}main{max-width:820px;margin:28px auto;background:#fff;border:1px solid #dfe3ee;border-radius:14px;padding:clamp(20px,5vw,48px)}header{display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap;align-items:flex-start;border-bottom:3px solid var(--c);padding-bottom:18px;margin-bottom:26px}header img{max-height:52px;max-width:220px}header b{font-size:20px}address{font-style:normal;font-size:14px;color:#585e74;text-align:end}h1{font-size:28px;line-height:1.2;margin:0 0 6px}h2{font-size:19px;margin:28px 0 10px}p{margin:0 0 12px}.mut{color:#585e74}.big{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin:20px 0}.big div{border:1px solid #dfe3ee;border-radius:10px;padding:12px 14px}.big span{display:block;font-size:14px;color:#585e74}.big strong{font-size:25px}.big em{font-style:normal;font-size:13px;color:#585e74;display:block}table{width:100%;border-collapse:collapse}th,td{text-align:start;padding:9px 8px;border-bottom:1px solid #dfe3ee;vertical-align:top}th{font-size:14px;color:#585e74;font-weight:600}.n{text-align:end}.ring{display:flex;gap:20px;align-items:center;margin:18px 0}.ring b{font-size:54px;line-height:1;color:#161a2b}.barr{height:12px;border-radius:6px;background:#e6e9f3;overflow:hidden;margin:6px 0 14px}.barr i{display:block;height:100%;background:var(--c)}ul.ck{list-style:none;padding:0;margin:0}ul.ck li{padding:11px 0 11px 34px;border-bottom:1px solid #dfe3ee;position:relative}ul.ck li:before{content:"✓";position:absolute;left:4px;font-weight:700;color:#1d7a46}ul.ck li.no:before{content:"!";color:#b3261e}ul.ck small{display:block;color:#585e74;font-size:14px}[dir=rtl] ul.ck li{padding:11px 34px 11px 0}[dir=rtl] ul.ck li:before{left:auto;right:4px}footer{margin-top:34px;font-size:14px;color:#585e74}a{color:#1f4fd1}a.b[data-pdf]{margin-top:22px}a.b{display:inline-block;background:var(--c);color:var(--on);padding:12px 22px;border-radius:9px;text-decoration:none;font-weight:700}@media print{body{background:#fff}main{margin:0;border:0;padding:0;max-width:none}a.b,.noprint{display:none}li,tr,.big div{break-inside:avoid}}@media(max-width:560px){address{text-align:start}main{margin:0;border-radius:0;border:0}}`,
    body: `<main><header>${logo ? `<img src="${esc(logo)}" alt="${esc(a.name)}">` : `<b>${esc(a.name)}</b>`}<address>${[c.legal && c.legal !== a.name ? c.legal : logo ? a.name : '', c.address, c.country, c.phone, c.email].filter(Boolean).map(esc).join('<br>')}</address></header>${o.body}${pdfButton(t(o.lang, 'Download PDF'), 'b noprint')}</main>` });
}
export { baseHost };
