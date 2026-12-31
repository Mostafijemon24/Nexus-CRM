// Conversations: who a message belongs to, what comes in, and sending what is waiting. Used by the server and the worker.

import { barred, healthGate } from './law/hipaa.ts';
import { reveal } from './bits/hide.ts';
import { far, held, refuse, stopped } from './agencies/guard.ts';
import { tx, type Q } from './db.ts';
import { open, sign } from './crypto.ts';
import { api, hookUrl, spellings, TwilioError, type Login } from './twilio.ts';
import { canMail } from './mail.ts';
import { sendMail, type MailLogin } from './mailbox.ts';
import { urlFor, baseHost } from './config.ts';
import { homeOf, mergeHtml, outLink, prefsLink, track } from './fill.ts';
import { t } from './words.ts';
import { gate, setOf } from './report/settings.ts';
import { readyNet, refused, sendNet } from './meta/out.ts';
import { signOf } from './profile/person.ts';
import { pdfTry } from './bits/pdf.ts';
import { otherLogin } from './carriers/base.ts';

export type At = { agency: string; account: string };
export type Channel = { id: string; agency_id: string; account_id: string; /** the phone company, when this is a phone */ company: string; kind: 'twilio' | 'email' | 'whatsapp' | 'meta'; app: string | null; config: any; secret_enc: string; hook: string; state: any; error: string | null; checked_at: Date | null; created_at: Date };
export type NewFile = { name: string; type: string; data: Buffer };
export type Incoming = { contact: string; channel: 'SMS' | 'Email' | 'Call' | 'Chat' | 'WhatsApp' | 'Facebook' | 'Instagram' | 'TikTok'; extra?: object | null; at?: Date; visitor?: string | null; body?: string; subject?: string | null; status?: string; ours?: string | null; theirs?: string | null; provider: string; reply?: string | null; files?: NewFile[]; user?: string | null };
const SYS = { scope: 'system' } as const;
export const secret = <T = any>(c: Pick<Channel, 'id' | 'secret_enc'>): T => JSON.parse(open(c.secret_enc, 'channel:' + c.id));
export const channel = (q: Q, kind: string) => q.one<Channel>('select * from channels where kind = $1', [kind]);
/** Whether a customer of this business can get an email: from this server or from the mailbox of the business. */
export const mails = async (q: Q) => canMail() || !!await channel(q, 'email');
/** Twilio, also while another phone company is the one in use. */
export const twilioOf = (q: Q) => q.one<Channel>(`select * from channels where company = 'twilio' and kind in ('twilio', 'phone-twilio')`);
/** The login for texts and calls, whatever the phone company is. */
export const loginOf = (c: Channel): Login => c.company && c.company !== 'twilio' ? otherLogin(c) : { sid: c.config.sid, token: secret(c).token };
/** The phone company that a message or a call belongs to: the one of its number. When that is gone, the one it went over. */
export const phoneOf = async (q: Q, m: { ours?: string | null; company?: string | null }) => await q.one<Channel>(`select c.* from channels c where c.kind = 'twilio' or c.kind like 'phone-%' order by exists (select 1 from numbers n where n.channel_id = c.id and n.phone = $1) desc, c.company = $2 desc, c.kind = 'twilio' desc limit 1`, [m.ours || '', m.company || 'twilio']);
export const clean = (s: unknown, max: number) => String(s ?? '').replace(/\0/g, '').slice(0, max);

/** What the list of conversations shows. A new message from outside opens it again. */
export const touch = (q: Q, at: At, contact: string, o: { channel: string; text: string; out: boolean; unread?: boolean }) => q.all(`insert into conversations (agency_id, account_id, contact_id, channel, last_text, last_out, unread) values ($1, $2, $3, $4, $5, $6, $7)
  on conflict (contact_id) do update set channel = excluded.channel, last_text = excluded.last_text, last_out = excluded.last_out, last_at = now(), unread = conversations.unread + excluded.unread, closed = conversations.closed and not excluded.unread > 0`, [at.agency, at.account, contact, o.channel, clean(o.text, 200).replace(/\s+/g, ' ').trim(), o.out, o.unread ? 1 : 0]);
/** Somebody waits for an answer from now on, when the account has a target for that. */
const waiting = (q: Q, contact: string) => q.all(`update conversations v set waiting_since = now(), answer_by = pf_until(a.id, now(), t.minutes, t.hours, a.timezone), late_told = false from targets t join accounts a on a.id = t.account_id where v.contact_id = $1 and t.account_id = v.account_id and t.is_on and v.waiting_since is null`, [contact]);
/** A person of the team has answered. The time is counted in opening hours. */
const answered = (q: Q, contact: string, message: string) => q.all(`with v as (select v.contact_id, v.waiting_since, v.answer_by, t.hours, a.timezone, a.id as acc from conversations v join targets t on t.account_id = v.account_id join accounts a on a.id = v.account_id where v.contact_id = $1 and v.waiting_since is not null for update of v), u as (update conversations c set waiting_since = null, answer_by = null, late_told = false from v where c.contact_id = v.contact_id) update messages m set answer_sec = pf_seconds(v.acc, v.waiting_since, now(), v.hours, v.timezone), answer_late = now() > v.answer_by from v where m.id = $2`, [contact, message]);

/** A person of the team writes to somebody: AI agents step back in this conversation for as long as it was chosen. */
export const stepBack = (q: Q, contact: string) => q.all(`update ai_talks t set status = 'Paused', reason = 'A person of the team answered', due_at = null, lease = null, lease_until = null, seq = seq + 1, draft = null, resume_at = now() + coalesce((g.live->'limits'->>'back')::int, 12) * interval '1 hour', updated_at = now() from ai_agents g where g.id = t.agent_id and t.contact_id = $1 and t.channel <> 'Call' and t.status in ('On', 'Paused', 'Handed over')`, [contact]);
const byHand = async (q: Q, contact: string, message: string) => { await answered(q, contact, message); await stepBack(q, contact) };
/** A message for the chat window on a website. It is there at once: the window asks for it. */
export async function say(q: Q, at: At, m: { contact: string; visitor: string; body: string; user?: string | null; auto?: string | null }) {
  const id = (await q.one(`insert into messages (agency_id, account_id, contact_id, channel, is_out, status, body, user_id, auto, visitor_id) values ($1, $2, $3, 'Chat', true, 'Sent', $4, $5, $6, $7) returning id`, [at.agency, at.account, m.contact, m.body, m.user || null, m.auto || null, m.visitor]))!.id as string;
  await touch(q, at, m.contact, { channel: 'Chat', text: m.body, out: true }); if (m.user) await byHand(q, m.contact, id); return id;
}

/** The address of this contact did not only come from somebody who said it (043_money.sql). */
export const SURE = '(email_said is distinct from lower(email))';
/** Finds the contact with this number or address, or makes one. Two messages at the same moment do not make two contacts. */
export async function personFor(q: Q, at: At, o: { phone?: string; email?: string; name?: string; dial?: string; source: string; make?: boolean; /** Only somebody whose address is sure. */ sure?: boolean }) {
  const key = o.email || o.phone || 'hidden'; await q.all('select pg_advisory_xact_lock(hashtext($1))', [`person:${at.account}:${key}`]);
  const hit = o.email ? await q.one(`select id from contacts where deleted_at is null and lower(email) = $1 and (not $2 or ${SURE}) order by ${SURE} desc, updated_at desc limit 1`, [o.email, !!o.sure])
    : o.phone ? await q.one(`select id from contacts where deleted_at is null and regexp_replace(phone, '\\D', '', 'g') = any($1) order by updated_at desc limit 1`, [spellings(o.phone, o.dial)])
    : await q.one(`select id from contacts where deleted_at is null and phone is null and email is null and source = 'Hidden number' limit 1`);
  if (hit) return hit.id as string; if (o.make === false) return null;
  return (await q.one('insert into contacts (agency_id, account_id, name, email, phone, source) values ($1, $2, $3, $4, $5, $6) returning id', [at.agency, at.account, clean(o.name, 160).trim() || o.email || o.phone || 'Hidden number', o.email || null, o.phone || null, key === 'hidden' ? 'Hidden number' : o.source]))!.id as string;
}
/** Stores something that came in. Returns null when it was already here: providers send the same thing again when they are not sure. */
export async function receive(q: Q, at: At, m: Incoming) {
  const r = await q.one(`insert into messages (agency_id, account_id, contact_id, channel, is_out, status, subject, body, ours, theirs, provider_id, reply_to, user_id, visitor_id, extra, at) values ($1, $2, $3, $4, false, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, coalesce($15, now())) on conflict (account_id, provider_id) where provider_id is not null do nothing returning id`, [at.agency, at.account, m.contact, m.channel, m.status || 'Received', m.subject ? clean(m.subject, 500) : null, clean(m.body, 100000), m.ours || null, m.theirs || null, m.provider.slice(0, 900), m.reply || null, m.user || null, m.visitor || null, m.extra || null, m.at || null]);
  if (!r) return null; await addFiles(q, at, r.id, m.files || []);
  await touch(q, at, m.contact, { channel: m.channel, text: m.channel === 'Call' ? 'Incoming call' : m.subject && !m.body?.trim() ? m.subject : m.body?.trim() || (m.files?.length ? m.files[0]!.name : ''), out: false, unread: m.channel !== 'Call' }); if (m.channel !== 'Call') await waiting(q, m.contact);
  return r.id as string;
}
export const addFiles = async (q: Q, at: At, message: string, files: NewFile[]) => { for (const f of files) await q.all('insert into files (agency_id, account_id, message_id, name, type, size, data) values ($1, $2, $3, $4, $5, $6, $7)', [at.agency, at.account, message, clean(f.name, 150).replace(/[/\\\r\n"]/g, '_') || 'file', clean(f.type, 100), f.data.length, f.data]) };

export async function queue(q: Q, at: At, m: { contact: string; channel: 'SMS' | 'Email' | 'WhatsApp' | 'Facebook' | 'Instagram' | 'TikTok'; extra?: object | null; body: string; subject?: string | null; ours: string; theirs: string; user?: string | null; auto?: string | null; when?: Date | null; reply?: string | null; files?: NewFile[]; mail_id?: string | null; vars?: object | null; bulk?: boolean; flow_id?: string | null; step?: string | null; run_id?: string | null; campaign_id?: string | null; variant?: string | null; quiet?: boolean }) {
  const id = (await q.one('insert into messages (agency_id, account_id, contact_id, channel, is_out, status, subject, body, ours, theirs, user_id, auto, send_at, reply_to, mail_id, vars, bulk, flow_id, step, run_id, campaign_id, variant, extra) values ($1, $2, $3, $4, true, $5, $6, $7, $8, $9, $10, $11, coalesce($12, now()), $13, $14, $15, $16, $17, $18, $19, $20, $21, $22) returning id', [at.agency, at.account, m.contact, m.channel, m.when ? 'Scheduled' : 'Waiting', m.subject || null, m.body, m.ours, m.theirs, m.user || null, m.auto || null, m.when || null, m.reply || null, m.mail_id || null, m.vars || null, !!m.bulk, m.flow_id || null, m.step || null, m.run_id || null, m.campaign_id || null, m.variant || null, m.extra || null]))!.id as string;
  await addFiles(q, at, id, m.files || []); if (!m.when && !m.quiet) await touch(q, at, m.contact, { channel: m.channel, text: m.body || m.files?.[0]?.name || '', out: true }); if (!m.when && m.user) await byHand(q, m.contact, id); return id;
}
export const fileLink = (at: At, id: string) => `${urlFor(baseHost)}/hooks/file/${sign({ k: 'file', g: at.agency, c: at.account, f: id }, 2 * 86400_000)}`;

/* Sending, by the worker */
/** The connection that a channel outside of texts and email goes through. */
const NETWORK: Record<string, 'whatsapp' | 'meta' | 'tiktok' | undefined> = { WhatsApp: 'whatsapp', Facebook: 'meta', Instagram: 'meta', TikTok: 'tiktok' };
const WAIT = [1, 5, 15, 60], UNSURE = 'The connection broke while this was being sent. It may have arrived. Check before you send it again.';
class Stop extends Error {}
/** When the agency pays for texts and calls, they come out of the wallet of the client. */
export const EMPTY = 'The wallet is empty. Add money to it first.';
export const canCall = async (q: Q, account: string, c: { config: any }) => c.config.payer !== 'agency' || !!(await q.one('select wallet_open($1) and wallet_left($1) > 0 as ok', [account]))!.ok;
/** Why no call may start now, or null. */
export const noCall = async (q: Q, account: string, c: { config: any; company?: string }, /** A new call to this number. alone: nobody of the team started it. */ to?: string | null, alone = false) => await stopped(q, account) || await barred(q, account, c.company || 'twilio') || (!await canCall(q, account, c) ? EMPTY : (await q.one(`select rp_over($1, 'calls') as x`, [account]))!.x ? 'The limit for call minutes of this month is reached' : !to ? null : (await q.one('select calls_over() as x', []))!.x ? 'Your agency has reached the limit for calls. Try again later.' : await far(q, (await q.one('select agency_id from accounts where id = $1', [account]))!.agency_id, to, 'calls', alone));
/** About how many parts a text has: the phone companies count each one. */
const partsOf = (s: string) => { const wide = /[^\x00-\x7f£¥èéùìòÇØøÅåÆæßÉÄÖÑÜ§¿äöñüà€¡]/.test(s), n = s.length; return n <= (wide ? 70 : 160) ? 1 : Math.ceil(n / (wide ? 67 : 153)) };
async function sendOne(m: any) {
  const at = { agency: m.agency_id, account: m.account_id }, acc = { scope: 'account', ...at } as const, sms = m.channel === 'SMS', net = NETWORK[m.channel];
  const x = await tx(acc, async q => ({ no: await refuse(q, m), h: await healthGate(q, m), g: await gate(q, m), open: net === 'whatsapp' ? (await q.one('select mt_open($1) as ok', [at.account]))!.ok : !sms || (await q.one('select wallet_hold($1, $2, $3) as ok', [at.account, m.id, partsOf(m.body || '')]))!.ok, c: sms ? await phoneOf(q, m) : await channel(q, net || 'email'), k: await q.one('select no_sms, no_email, no_wa, no_dm, deleted_at from contacts where id = $1', [m.contact_id]), files: await q.all('select id, name, type, data from files where message_id = $1 order by created_at, id', [m.id]), home: m.bulk ? await homeOf(q, at) : null, html: m.mail_id ? (await q.one('select html from mail_bodies where id = $1', [m.mail_id]))?.html as string : null, sign: m.channel === 'Email' && m.user_id && !m.bulk && !m.auto && !m.mail_id ? await signOf(q, m.user_id, await homeOf(q, at), !!m.extra?.made) : null }));
  if (x.g.wait) return void await tx(acc, q => q.all(`update messages set status = 'Waiting', send_at = $2, tries = tries - 1, segments = null, error = $3 where id = $1 and status = 'Sending'`, [m.id, x.g.wait, x.g.why || null])); if (x.g.more) m.body = (m.body || '') + x.g.more;
  let out: { provider: string; segments?: number } | null = null, error: string | null = null, code: string | null = null, again = false;
  try {
    reveal(m); if (!x.c) throw new Stop(sms ? 'Text messages are not connected any more' : net ? 'This channel is not connected any more' : 'Email is not connected any more');
    if (x.no) throw new Stop(x.no);
    if (!x.open && (net || x.c.config.payer === 'agency')) throw new Stop(EMPTY);
    if (!x.k || x.k.deleted_at) throw new Stop('This contact was deleted'); if (sms ? x.k.no_sms : net ? x.k[net === 'whatsapp' ? 'no_wa' : 'no_dm'] : x.k.no_email) throw new Stop(sms ? 'This person has opted out of text messages' : net ? 'This person does not want messages here' : 'This person does not want email');
    if (x.g.stop || x.h.stop) throw new Stop((x.g.stop || x.h.stop)!);
    // Health data stays behind the login: only a hint goes out. What was written is kept with the message.
    if (x.h.cover) { m.body = x.h.cover.body; m.subject = x.h.cover.subject; m.extra = null; x.files = []; x.html = undefined as any; await tx(acc, q => q.all(`update messages set extra = coalesce(extra, '{}') || '{"covered": true}' where id = $1`, [m.id])) }
    if (!net && !sms && m.extra?.pdf && !x.files.length) { const l = await pdfTry(at, m.extra.pdf, m.tries).catch(e => { throw Object.assign(e, { again: true, known: true }) }); if (l.length) { await tx(acc, q => addFiles(q, at, m.id, l)); x.files = l } }
    if (net) out = await sendNet(at, m, await tx(acc, q => readyNet(q, at, m)), x.files as any);
    else if (sms) { const r = await api(loginOf(x.c), 'POST', '/Messages.json', { To: m.theirs, From: m.ours, StatusCallback: hookUrl(x.c.hook, 'status', { m: m.id }), ...(m.body ? { Body: m.body } : {}), ...(x.files.length ? { MediaUrl: x.files.map(f => fileLink(at, f.id)) } : {}) }); out = { provider: r.sid, segments: Number(r.num_segments) || 1 } }
    else out = { provider: await sendMail({ ...x.c.config, password: secret(x.c).password } as MailLogin, { id: m.id, to: m.theirs, subject: m.subject || '', text: m.body, reply: m.reply_to, files: x.files, sign: x.sign, cc: m.extra?.cc, bcc: m.extra?.bcc, ...(x.home ? designed(m, x.home, x.html) : {}) }) };
  } catch (e: any) {
    error = e.unsure ? UNSURE : String(e.message || 'Unknown problem').slice(0, 300); again = !!e.again && m.tries <= WAIT.length; if ((e instanceof TwilioError || net) && e.code) code = String(e.code);
    if (!(e instanceof Stop) && !(e instanceof TwilioError) && !e.known) console.error('message not sent:', e.message);
  }
  await tx(acc, async q => {
    if (out) await q.all(`update messages set status = case when status = 'Sending' then 'Sent' else status end, provider_id = $2, segments = $3, error = null, error_code = null where id = $1`, [m.id, out.provider, out.segments || null]);
    else await q.all(`update messages set status = $2, error = $3, error_code = $4, segments = null, send_at = now() + $5 * interval '1 minute' where id = $1 and status = 'Sending'`, [m.id, again ? 'Waiting' : 'Failed', error, code, again ? WAIT[m.tries - 1] : 0]);
    if (m.extra?.hide && (out || !again)) await q.all(`update messages set extra = extra - 'hide' where id = $1`, [m.id]);
    if (net && !out) await refused(q, m, Number(code), error);
    if (code === '21610') await q.all('update contacts set no_sms = true where id = $1', [m.contact_id]);
    if (out && m.was === 'Scheduled') { await touch(q, at, m.contact_id, { channel: m.channel, text: m.extra?.hide ? '' : m.body, out: true }); if (m.user_id) await byHand(q, m.contact_id, m.id) }
  });
}
/** Emails that were not written by hand to this one person: they carry the design and a link to stop them. */
function designed(m: any, h: { base: string; lang: string }, html: string | null) {
  const link = outLink(h.base, m), word = t(h.lang, 'Unsubscribe'); return { html: html ? track(mergeHtml(html, { ...m.vars, unsubscribe_link: link }), h.base, m) : undefined, stop: { link, word, more: { link: prefsLink(h.base, m), word: t(h.lang, 'Choose what you get') } } };
}
/** bulk: campaigns and automations have their own queue, so that thousands of emails never hold up an answer that somebody wrote. */
export async function sendWaiting(bulk = false) {
  const jobs = await tx(SYS, async q => {
    // The server stopped in the middle of these. Nobody knows whether they went out, so a person decides.
    await q.all(`update messages set status = 'Failed', error = $1 where status = 'Sending' and at < now() - interval '10 minutes'`, [UNSURE]);
    const no = await held(q, bulk);
    return await q.all(`with j as (select id, status from messages where status in ('Scheduled', 'Waiting') and send_at <= now() and bulk = $1 and not (agency_id || channel = any($2::text[]) or account_id || channel = any($2) or (channel = 'Email' and agency_id || '@' || split_part(coalesce(ours, ''), '@', 2) = any($2))) order by send_at, id limit 40 for update skip locked) update messages m set status = 'Sending', tries = tries + 1, at = now() from j where m.id = j.id returning m.*, j.status as was`, [bulk, no]);
  });
  const by = new Map<string, any[]>(); for (const j of jobs.sort((a, b) => +a.send_at - +b.send_at)) by.set(j.account_id, [...by.get(j.account_id) || [], j]);
  await Promise.all([...by.values()].map(async l => { for (const m of l) await sendOne(m).catch(e => console.error('message:', e.message)) })); return jobs.length;
}
/** Calls whose end was never reported. */
export const closeCalls = () => tx(SYS, q => q.all(`update messages set status = case when status = 'In progress' then 'Answered' when is_out then 'No answer' else 'Missed' end where channel = 'Call' and ((status = 'Ringing' and at < now() - interval '15 minutes') or (status = 'In progress' and at < now() - interval '6 hours'))`));

/** STOP and START, as phone companies ask for. Only when it is the whole message. */
export const stopWord = (s: string) => { if (s.length > 200) return null; const w = s.trim().toUpperCase().replace(/[.!]+$/, ''); return ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT'].includes(w) ? 'stop' : ['START', 'UNSTOP'].includes(w) ? 'start' : null };

/** The same, with the words that this account added. */
export const ownStop = async (q: Q, s: string) => stopWord(s) || ((await setOf(q)).rules.stop.some(w => s.length < 200 && w.toLowerCase() === s.trim().toLowerCase().replace(/[.!]+$/, '')) ? 'stop' : null);
