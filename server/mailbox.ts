// The account's own mailbox: sending over SMTP and reading new mail over IMAP.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { config } from './config.ts';
import { heard } from './ai/chat.ts';
import { tx } from './db.ts';
import { personFor, receive, secret, type Channel, type NewFile } from './talk.ts';
import { applyRules, type Mail } from './rules.ts';

export type MailLogin = { address: string; name: string; user: string; password: string; smtp_host: string; smtp_port: number; imap_host?: string; imap_port?: number; make_contacts?: boolean; signature?: string };
export class MailError extends Error { again: boolean; unsure: boolean; known = true; constructor(m: string, again = false, unsure = false) { super(m); this.again = again; this.unsure = unsure } }

const inner = new BlockList(); for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) inner.addSubnet(a, n, 'ipv4');
/** Anybody who manages an account types a server name here, so names that lead into our own network are refused. The address that was checked is the one that is used. */
export async function outside(host: string, inside = config.privateMail) {
  const l = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true }).catch(() => []); if (!l.length) throw new MailError(`The mail server ${host} was not found`, true); if (inside) return l[0]!.address;
  const ok = l.find(x => x.family === 4 ? !inner.check(x.address, 'ipv4') : /^[23][0-9a-f]{3}:/i.test(x.address) && !/^(2001:0?0?0?0?:|2002:|64:)/i.test(x.address)); if (!ok) throw new MailError('This mail server is not on the internet'); return ok.address;
}
const smtp = async (l: MailLogin) => nodemailer.createTransport({ host: await outside(l.smtp_host), port: l.smtp_port, secure: l.smtp_port === 465, requireTLS: !config.privateMail, auth: { user: l.user, pass: l.password }, tls: { servername: isIP(l.smtp_host) ? undefined : l.smtp_host, ...(config.test ? { rejectUnauthorized: false } : {}) }, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 60000 } as any);
const imap = async (l: MailLogin) => new ImapFlow({ host: await outside(l.imap_host!), port: l.imap_port || 993, secure: (l.imap_port || 993) === 993, ...((l.imap_port || 993) !== 993 && !config.privateMail ? { doSTARTTLS: true } : {}), servername: isIP(l.imap_host!) ? undefined : l.imap_host, auth: { user: l.user, pass: l.password }, tls: config.test ? { rejectUnauthorized: false } : {}, logger: false, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 60000 } as any);
function words(e: any, what: string) {
  if (e instanceof MailError) return e; const code = Number(e?.responseCode) || 0;
  if (e?.code === 'EAUTH' || e?.authenticationFailed) return new MailError(`The ${what} does not accept this user name and password`);
  if (code >= 500) return new MailError(`The mail server refused it: ${String(e.response || e.message).slice(0, 200)}`); if (code >= 400) return new MailError(`The mail server asked to wait: ${String(e.response || e.message).slice(0, 200)}`, true);
  if (/certificate|self.signed|altname/i.test(e?.message || '')) return new MailError(`The certificate of the ${what} is not right for this name`);
  if (e?.command === 'CONN' || /EDNS|ECONNREFUSED|ECONNECTION|ENOTFOUND|EHOSTUNREACH/.test(e?.code || '') || e?.code === 'ETIMEDOUT' && !e?.command) return new MailError(`The ${what} did not answer. Check the server name and the port.`, true);
  return new MailError(`The ${what} did not answer. Check the server name and the port.`, false, true);
}
/** Logs in to both, so that a wrong password is found while the person is still looking at the form. */
export async function tryMail(l: MailLogin) {
  try { const t = await smtp(l); try { await t.verify() } finally { t.close() } } catch (e) { throw words(e, 'server for sending') }
  if (l.imap_host) { let c: ImapFlow | null = null; try { c = await imap(l); c.on('error', () => {}); await c.connect(); await c.logout() } catch (e) { c?.close(); throw words(e, 'server for receiving') } }
}
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export const asHtml = (s: string) => `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5">${esc(s).replace(/https?:\/\/[^\s<]*[^\s<.,;:!?)]/g, x => `<a href="${x}">${x}</a>`).replace(/\r?\n/g, '<br>')}</div>`;
/** Returns the Message-ID. It holds our own id, so answers and returned mail find their way back. */
export async function sendMail(l: MailLogin, m: { id: string; to: string; subject: string; text: string; reply?: string | null; files?: { name: string; type: string; data: Buffer }[]; html?: string; /** of the person who wrote it; used in place of the one of the mailbox */ sign?: { text: string; html: string } | null; stop?: { link: string; word: string; more?: { link: string; word: string } }; from?: string; replyTo?: string; headers?: Record<string, string>; cc?: string[]; bcc?: string[] }) {
  const id = `<${m.id}@${l.address.split('@')[1]}>`, own = m.sign && !m.html ? `${m.text}\n\n${m.sign.text}` : l.signature && !m.html && !m.headers ? `${m.text}\n\n${l.signature}` : m.text, text = m.stop ? `${own}\n\n${m.stop.word}: ${m.stop.link}${m.stop.more ? `\n${m.stop.more.word}: ${m.stop.more.link}` : ''}` : own,
    html = m.html || (m.stop ? asHtml(own).replace(/<\/div>$/, `<p style="margin-top:28px;font-size:13px"><a href="${esc(m.stop.link)}" style="color:#585e74">${esc(m.stop.word)}</a>${m.stop.more ? ` · <a href="${esc(m.stop.more.link)}" style="color:#585e74">${esc(m.stop.more.word)}</a>` : ''}</p></div>`) : m.sign ? asHtml(m.text) + m.sign.html : asHtml(text));
  try { const t = await smtp(l); try { await t.sendMail({ from: { name: m.from || l.name, address: l.address }, to: m.to, ...(m.cc?.length ? { cc: m.cc } : {}), ...(m.bcc?.length ? { bcc: m.bcc } : {}), subject: m.subject, text, html, messageId: id, ...(m.replyTo ? { replyTo: m.replyTo } : {}), headers: { ...m.headers, ...(m.stop ? { 'List-Unsubscribe': `<${m.stop.link}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {}) }, ...(m.reply ? { inReplyTo: m.reply, references: [m.reply] } : {}), attachments: (m.files || []).map(f => ({ filename: f.name, contentType: f.type, content: f.data })) }) } finally { t.close() } } catch (e) { throw words(e, 'server for sending') }
  return id;
}

const MAX_FILE = 10e6, MAX_ALL = 15e6;
/** One mail from the mailbox. Newsletters and robots do not become contacts. */
export async function takeMail(c: Channel, source: Buffer) {
  const p = await simpleParser(source, { skipImageLinks: true }), at = { agency: c.agency_id, account: c.account_id }, scope = { scope: 'account', ...at } as const, from = p.from?.value[0], addr = (from?.address || '').toLowerCase(), h = (k: string) => String(p.headers.get(k) ?? '').toLowerCase();
  if (!addr || addr === c.config.address) return 'skipped';
  const ctype: any = p.headers.get('content-type'); if (ctype?.value === 'multipart/report' || /^(mailer-daemon|postmaster)@/.test(addr)) {
    if (/delivery-status/i.test(String(ctype?.params?.['report-type'] || 'delivery-status')) && !/^Action:\s*(delayed|delivered|relayed)/im.test(source.toString('latin1'))) { const ids = [...new Set([...source.toString('latin1').matchAll(/<([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})@/g)].map(x => x[1]!))]; if (ids.length) await tx(scope, q => q.all(`update messages set status = 'Failed', error = 'The mail came back: this address does not accept it' where id = any($1::uuid[]) and is_out and channel = 'Email' and status in ('Sent', 'Sending')`, [ids])) }
    return 'returned';
  }
  const robot = !!(p.headers.has('list') || /bulk|list|junk/.test(h('precedence')) || (h('auto-submitted') && h('auto-submitted') !== 'no') || /^(no-?reply|do-?not-?reply|notifications?)@/.test(addr)), refs = [...new Set([p.inReplyTo, ...(Array.isArray(p.references) ? p.references : [p.references])].filter(Boolean) as string[])].slice(-20);
  let all = 0; const files: NewFile[] = []; for (const a of p.attachments.slice(0, 30)) { if (a.content.length > MAX_FILE || all + a.content.length > MAX_ALL) continue; all += a.content.length; files.push({ name: a.filename || (a.contentType.startsWith('image/') ? 'image.' + a.contentType.slice(6) : 'file'), type: a.contentType, data: a.content }) }
  const own = p.headers.has('x-nexus-forwarded'), auto = h('auto-submitted') && h('auto-submitted') !== 'no', to = [p.to, p.cc].flat().flatMap(x => x?.value || []).map(x => (x.address || '').toLowerCase()).concat([h('delivered-to'), h('x-original-to')].map(x => x.replace(/[<>\s]/g, ''))).filter(Boolean);
  const mail: Mail = { id: p.messageId || `none:${c.id}:${p.date?.toISOString()}:${addr}`, from: addr, name: from?.name || '', to, subject: p.subject || '', text: p.text || '', html: typeof p.html === 'string' ? p.html : '', files };
  return await tx(scope, async q => {
    const rule = own || auto ? null : await applyRules(q, at, c, mail); if (rule && !rule.keep) return 'forwarded';
    const known = refs.length ? (await q.one(`select m.contact_id from messages m join contacts k on k.id = m.contact_id and k.deleted_at is null where m.provider_id = any($1) and m.is_out order by m.at desc limit 1`, [refs]))?.contact_id as string | undefined : undefined;
    const contact = known || await personFor(q, at, { email: addr, name: from?.name || '', source: 'Email', make: !!rule?.contact || (!robot && c.config.make_contacts !== false) }); if (!contact) return 'skipped';
    const lost = p.attachments.length - files.length, text = (p.text || '').trim() + (lost ? `\n\n[${lost} attachments were too large. They are in the mailbox.]` : '');
    const id = await receive(q, at, { contact, channel: 'Email', subject: p.subject || null, body: text, ours: c.config.address, theirs: addr, provider: mail.id, reply: p.inReplyTo || null, files }); if (!id) return 'twice'; await rule?.act?.(contact); if (!robot && !auto && !own) await heard(q, at, { contact, channel: 'Email', ours: c.config.address, theirs: addr, reply: mail.id, subject: p.subject || null }); return 'stored';
  });
}
export async function readBox(c: Channel) {
  const l = { ...c.config, password: secret(c).password } as MailLogin, box = await imap(l); box.on('error', () => {}); const save = (s: object) => tx({ scope: 'system' }, q => q.all('update channels set state = $2 where id = $1', [c.id, s]));
  try {
    await box.connect(); const lock = await box.getMailboxLock('INBOX', { readOnly: true });
    try {
      const m = box.mailbox as any, v = String(m.uidValidity), next = Number(m.uidNext); let last = Number(c.state.last);
      if (!c.state.validity) { await save({ validity: v, last: next - 1 }); return 0 } // only what arrives from now on
      if (c.state.validity !== v) last = Math.max(0, next - 100);
      if (next - 1 <= last) return 0; const l: { uid: number; date?: Date }[] = []; for await (const x of box.fetch(`${last + 1}:*`, { uid: true, internalDate: true }, { uid: true })) if (x.uid > last) l.push({ uid: x.uid, date: x.internalDate as Date }); l.sort((a, b) => a.uid - b.uid); let n = 0;
      for (const x of l.slice(0, 60)) {
        if (!x.date || +x.date > +c.created_at - 60_000) { const s = await box.fetchOne(String(x.uid), { source: { start: 0, maxLength: 25e6 } } as any, { uid: true }); if (s && s.source) { await takeMail(c, s.source).catch(e => { if (/ECONN|terminat|timeout/i.test(e.message)) throw e; console.error('mail not read:', e.message) }); n++ } }
        await save({ validity: v, last: x.uid });
      } return n;
    } finally { lock.release() }
  } catch (e) { throw words(e, 'server for receiving') } finally { await box.logout().catch(() => box.close()) }
}
/** Every mailbox about once a minute, a few at the same time. A mailbox with a problem is tried less often. */
export async function readMail() {
  const l = await tx({ scope: 'system' }, q => q.all<Channel>(`update channels set next_check = now() + interval '3 minutes' where id in (select id from channels where kind = 'email' and config ? 'imap_host' and next_check <= now() order by next_check limit 40 for update skip locked) returning *`)); let i = 0;
  await Promise.all(Array.from({ length: Math.min(8, l.length) }, async () => { while (i < l.length) { const c = l[i++]!; let error: string | null = null; try { await readBox(c) } catch (e) { error = (e as Error).message } await tx({ scope: 'system' }, q => q.all(`update channels set error = $2, checked_at = now(), next_check = now() + $3 * interval '1 second' where id = $1`, [c.id, error, error ? 300 : 45])) } }));
}
