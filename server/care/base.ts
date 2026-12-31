// What the parts of customer care share: choices of the account, files, letters to customers, public pages.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sign, unsign } from '../crypto.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { esc } from '../draw.ts';
import { homeOf, type At, type Home } from '../fill.ts';
import { deliver } from '../flows.ts';
import { audit, fail, Fail, isId, text } from '../http.ts';
import type { Acc } from '../crud.ts';
import { frame, lookOf, type Look } from '../pay/pages.ts';
import { active, html, missing, placeOf } from '../routes/public.ts';
import { ahead, because, type By, type Opt } from '../meta/touch.ts';
import { channel, queue, type NewFile } from '../talk.ts';
import { e164 } from '../twilio.ts';
import { pick } from '../line/pools.ts';

export const P = '/api/accounts/:acc/care';
export const PRIO = ['Low', 'Medium', 'High', 'Urgent'] as const;
export const FIRST = {
  targets: { Urgent: [15, 240], High: [60, 1440], Medium: [240, 2880], Low: [1440, 7200] } as Record<string, [number, number]>, open: true, hold: true, mail: 'answers' as 'answers' | 'all', assign: 'owner' as 'owner' | 'fewest' | 'none', confirm: true, types: ['Question', 'Problem', 'Complaint', 'Request'] as string[], teams: [] as string[],
  fields: [] as { k: string; l: string; t: string; o: string[]; pub: boolean }[], health: { visits: 3, pay: 3, tickets: 2, ratings: 3, contact: 2, usage: 1 } as Record<string, number>, days: 180, risk: 40, watch: 65, tell: [] as string[], rate: 0, checks: [] as string[], minutes: 60, way: 'Hello {{first_name}}, {{worker}} is on the way to you and will be there at about {{arrives}}. {{business}}',
};
export type Conf = typeof FIRST;
export const conf = async (q: Q): Promise<Conf> => ({ ...FIRST, ...(await q.one('select data from care_settings'))?.data });
export const keep = (q: Q, at: At, d: Partial<Conf>) => q.all('insert into care_settings (agency_id, account_id, data) values ($1, $2, $3) on conflict (account_id) do update set data = care_settings.data || excluded.data', [at.agency, at.account, JSON.stringify(d)]);
export const next = async (q: Q, at: At, what: 'tickets' | 'jobs') => (await q.one(`insert into care_settings (agency_id, account_id, ${what}) values ($1, $2, (select coalesce(max(number), 0) + 1 from ${what === 'jobs' ? 'field_jobs' : 'tickets'})) on conflict (account_id) do update set ${what} = greatest(care_settings.${what}, (select coalesce(max(number), 0) from ${what === 'jobs' ? 'field_jobs' : 'tickets'})) + 1 returning ${what} as n`, [at.agency, at.account]))!.n as number;
export const log = (q: Q, r: FastifyRequest, c: Acc, did: string, item: unknown) => audit(q, r, c.me, did, String(item ?? ''), { agency: c.agency.id, account: c.account.id });
export const mine = (c: Acc) => c.onlyMine ? c.me.id : null;
export const whole = (v: unknown, lo: number, hi: number, or: number) => { const n = Math.round(Number(v)); return v !== '' && v != null && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : or };
export const words = (v: unknown, n = 5) => String(v || '').toLowerCase().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, n).map(s => `%${s.replace(/[\\%_]/g, '\\$&')}%`);
/** A page of a list with conditions that are put together. */
export const where = (v: unknown[] = []) => { const w = ['true']; return { v, w, add: (s: string, x: unknown) => { v.push(x); w.push(s.replaceAll('?', '$' + v.length)) }, get sql() { return w.join(' and ') } } };
export const off = (r: FastifyRequest) => Math.max(0, Math.floor(Number((r.query as any).offset)) || 0);
/** Who of the team is named with @ in a text. */
export const named = async (q: Q, s: string) => s.includes('@') ? (await q.all('select distinct u.id, u.name from users u join memberships m on m.user_id = u.id')).filter(p => s.toLowerCase().includes('@' + p.name.toLowerCase())).map(p => p.id as string) : [];
export const teamOnly = async (q: Q, v: unknown) => [...new Set((Array.isArray(v) ? v : []).filter(isId))].length ? (await q.all('select distinct user_id from memberships where user_id = any($1::uuid[])', [(v as string[]).filter(isId)])).map(x => x.user_id as string) : [];

/* Files */
const PIC = /^image\/(png|jpeg|gif|webp)$/;
/** What a picture really is, from its first bytes. */
export const picOf = (d: Buffer) => d.length > 12 ? d.readUInt32BE(0) === 0x89504e47 ? 'image/png' : d[0] === 0xff && d[1] === 0xd8 ? 'image/jpeg' : d.toString('latin1', 0, 4) === 'GIF8' ? 'image/gif' : d.toString('latin1', 0, 4) === 'RIFF' && d.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null : null;
export const readFiles = (v: unknown, o: { n?: number; mb?: number; pics?: boolean } = {}): NewFile[] => {
  const l = (Array.isArray(v) ? v : []).slice(0, o.n || 5).map((f: any) => { const data = Buffer.from(String(f?.data || '').replace(/^data:[^,]*,/, ''), 'base64'), pic = picOf(data); return { name: text(f?.name, 'file', 150, 1, 'files').replace(/[/\\\r\n"]/g, '_'), type: pic || (/^(application\/pdf|text\/(plain|csv))$/.test(String(f?.type)) ? String(f.type) : 'application/octet-stream'), data } });
  if (l.some(f => !f.data.length)) fail(400, 'This file is empty', 'files'); if (l.reduce((n, f) => n + f.data.length, 0) > (o.mb || 10) * 1e6) fail(413, 'This file is too large', 'files'); if (o.pics && l.some(f => !PIC.test(f.type))) fail(400, 'Use a PNG, JPG, GIF or WebP picture', 'files'); return l;
};
export const serve = (p: FastifyReply, f?: { name: string; type: string; data: Buffer } | null) => { if (!f) return fail(404, 'Not found'); const see = PIC.test(f.type); return p.type(see ? f.type : 'application/octet-stream').header('content-security-policy', "default-src 'none'; sandbox").header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=3600').header('content-disposition', `${see ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`).send(f.data) };

/* Letters to a customer. An answer to their own question also reaches people who do not want news: then it comes from the system and not from the mailbox. */
export async function write(q: Q, at: At, contact: string, way: By, o: Opt & { key: string; files?: NewFile[]; reply?: string | null; news?: boolean }): Promise<{ why?: string; message?: string }> {
  const z = await ahead(q, at, contact, way, o); if ('done' in z) return z.why ? { why: z.why } : { message: z.id }; const by = z.by, extra = because(way, z.why);
  const k = await q.one('select email, phone, no_sms, no_email from contacts where id = $1 and deleted_at is null', [contact]); if (!k) return { why: 'This contact was deleted' };
  if (by === 'SMS') { const c = await channel(q, 'twilio'), n = c && await pick(q, at, { kind: 'sms', use: 'automations', to: e164(k.phone, c.config.dial), contact, free: true }); if (!c || !n) return { why: 'Text messages are not connected' }; const to = e164(k.phone, c.config.dial); if (!to) return { why: 'This contact has no phone number' }; if (k.no_sms) return { why: 'This person has opted out of text messages' }; return { message: await queue(q, at, { contact, channel: 'SMS', body: (o.sms || o.text).slice(0, 1600), ours: n.phone, theirs: to, user: o.user, auto: o.auto, extra }) } }
  if (!k.email) return { why: 'This contact has no email address' }; if (k.no_email && o.news) return { why: 'This person does not want email' };
  const c = await channel(q, 'email'), subject = o.subject.replace(/[\r\n]+/g, ' ').slice(0, 300); if (c && !k.no_email) return { message: await queue(q, at, { contact, channel: 'Email', subject, body: o.text, ours: c.config.address, theirs: k.email, user: o.user, auto: o.auto, files: o.files, reply: o.reply, extra }) };
  const h = await homeOf(q, at); await deliver(q, at, 'mail', o.key, { to: k.email, from: h.name, reply: h.profile.email || undefined, subject, text: o.text }); return {};
}

/* Pages that a customer opens with a signed address */
export const YEARS = 3 * 365 * 86400_000;
export const seal = (k: string, at: At, i: string) => sign({ k, g: at.agency, c: at.account, i }, YEARS);
export const linkTo = (h: Home, k: 'ticket' | 'rate' | 'project', at: At, i: string) => `${h.base}/${k}/${seal(k, at, i)}`;
export async function inside(r: FastifyRequest, k: string): Promise<{ at: At; i: string; scope: Scope; token: string }> {
  const token = String((r.params as any).token); let x: any = null; try { x = unsign(token) } catch {} const s = await placeOf(r); if (x?.k !== k || x.g !== s.agency.id || (s.kind === 'pages' && s.account !== x.c)) return fail(404, 'Not found');
  const at = { agency: x.g as string, account: x.c as string }; await active(at); return { at, i: x.i, token, scope: { scope: 'account', ...at } };
}
export const show = async (p: FastifyReply, f: () => Promise<string | null>) => { try { const s = await f(); return s ? html(p, s) : missing(p) } catch (e) { if (e instanceof Fail) return missing(p); throw e } };
export const CSS = '<link rel="stylesheet" href="/css/care-page.css"><script src="/js/care-page.js" defer></script>';
export const sheet = (l: Look, title: string, body: string) => frame(l, title, CSS + body);
export { lookOf, type Look };
export const field = (label: string, name: string, o: { type?: string; need?: boolean; v?: string; auto?: string; area?: boolean; hint?: string; opts?: [string, string][] } = {}) => `<label class="f"><span>${esc(label)}</span>${o.area ? `<textarea name="${esc(name)}" rows="5"${o.need ? ' required' : ''}>${esc(o.v || '')}</textarea>` : o.opts ? `<select name="${esc(name)}">${o.opts.map(([a, b]) => `<option value="${esc(a)}"${a === o.v ? ' selected' : ''}>${esc(b)}</option>`).join('')}</select>` : `<input name="${esc(name)}" type="${o.type || 'text'}"${o.need ? ' required' : ''} value="${esc(o.v || '')}"${o.auto ? ` autocomplete="${o.auto}"` : ''}>`}${o.hint ? `<small>${esc(o.hint)}</small>` : ''}</label>`;
export const files = (label: string, hint: string) => `<label class="f"><span>${esc(label)}</span><input type="file" name="files" multiple><small>${esc(hint)}</small></label>`;
/** A form that care-page.js sends. Files go along. */
export const post = (url: string, inner: string, button: string, cls = '') => `<form class="pay ${cls}" data-care="${esc(url)}" novalidate>${inner}<p class="bad" role="alert" hidden></p><button class="go">${esc(button)}</button></form>`;
export const each = <T>(sys: Promise<T[]>, f: (x: T) => Promise<unknown>, name: string) => sys.then(async l => { for (const x of l) await f(x).catch(e => console.error(name + ':', (e as Error).message)); return l.length });
export const SYS = { scope: 'system' } as const;
export const inAcc = <T>(at: At, f: (q: Q) => Promise<T>) => tx({ scope: 'account', ...at }, f);
