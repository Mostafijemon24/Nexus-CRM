// Conversations: who a message belongs to, what comes in, and sending what is waiting. Used by the server and the worker.

import { tx, type Q } from './db.ts';
import { open, sign } from './crypto.ts';
import { api, hookUrl, spellings, TwilioError, type Login } from './twilio.ts';
import { sendMail, type MailLogin } from './mailbox.ts';
import { urlFor, baseHost } from './config.ts';

export type At = { agency: string; account: string };
export type Channel = { id: string; agency_id: string; account_id: string; kind: 'twilio' | 'email'; config: any; secret_enc: string; hook: string; state: any; error: string | null; checked_at: Date | null; created_at: Date };
export type NewFile = { name: string; type: string; data: Buffer };
export type Incoming = { contact: string; channel: 'SMS' | 'Email' | 'Call'; body?: string; subject?: string | null; status?: string; ours?: string | null; theirs?: string | null; provider: string; reply?: string | null; files?: NewFile[]; user?: string | null };
const SYS = { scope: 'system' } as const;
export const secret = <T = any>(c: Pick<Channel, 'id' | 'secret_enc'>): T => JSON.parse(open(c.secret_enc, 'channel:' + c.id));
export const channel = (q: Q, kind: string) => q.one<Channel>('select * from channels where kind = $1', [kind]);
export const clean = (s: unknown, max: number) => String(s ?? '').replace(/\0/g, '').slice(0, max);

/** What the list of conversations shows. A new message from outside opens it again. */
export const touch = (q: Q, at: At, contact: string, o: { channel: string; text: string; out: boolean; unread?: boolean }) => q.all(`insert into conversations (agency_id, account_id, contact_id, channel, last_text, last_out, unread) values ($1, $2, $3, $4, $5, $6, $7)
  on conflict (contact_id) do update set channel = excluded.channel, last_text = excluded.last_text, last_out = excluded.last_out, last_at = now(), unread = conversations.unread + excluded.unread, closed = conversations.closed and not excluded.unread > 0`, [at.agency, at.account, contact, o.channel, clean(o.text, 200).replace(/\s+/g, ' ').trim(), o.out, o.unread ? 1 : 0]);

/** Finds the contact with this number or address, or makes one. Two messages at the same moment do not make two contacts. */
export async function personFor(q: Q, at: At, o: { phone?: string; email?: string; name?: string; dial?: string; source: string; make?: boolean }) {
  const key = o.email || o.phone || 'hidden'; await q.all('select pg_advisory_xact_lock(hashtext($1))', [`person:${at.account}:${key}`]);
  const hit = o.email ? await q.one(`select id from contacts where deleted_at is null and lower(email) = $1 order by updated_at desc limit 1`, [o.email])
    : o.phone ? await q.one(`select id from contacts where deleted_at is null and regexp_replace(phone, '\\D', '', 'g') = any($1) order by updated_at desc limit 1`, [spellings(o.phone, o.dial)])
    : await q.one(`select id from contacts where deleted_at is null and phone is null and email is null and source = 'Hidden number' limit 1`);
  if (hit) return hit.id as string; if (o.make === false) return null;
  return (await q.one('insert into contacts (agency_id, account_id, name, email, phone, source) values ($1, $2, $3, $4, $5, $6) returning id', [at.agency, at.account, clean(o.name, 160).trim() || o.email || o.phone || 'Hidden number', o.email || null, o.phone || null, key === 'hidden' ? 'Hidden number' : o.source]))!.id as string;
}
/** Stores something that came in. Returns null when it was already here: providers send the same thing again when they are not sure. */
export async function receive(q: Q, at: At, m: Incoming) {
  const r = await q.one(`insert into messages (agency_id, account_id, contact_id, channel, is_out, status, subject, body, ours, theirs, provider_id, reply_to, user_id) values ($1, $2, $3, $4, false, $5, $6, $7, $8, $9, $10, $11, $12) on conflict (account_id, provider_id) where provider_id is not null do nothing returning id`, [at.agency, at.account, m.contact, m.channel, m.status || 'Received', m.subject ? clean(m.subject, 500) : null, clean(m.body, 100000), m.ours || null, m.theirs || null, m.provider.slice(0, 900), m.reply || null, m.user || null]);
  if (!r) return null; await addFiles(q, at, r.id, m.files || []);
  await touch(q, at, m.contact, { channel: m.channel, text: m.channel === 'Call' ? 'Incoming call' : m.subject && !m.body?.trim() ? m.subject : m.body?.trim() || (m.files?.length ? m.files[0]!.name : ''), out: false, unread: m.channel !== 'Call' });
  return r.id as string;
}
export const addFiles = async (q: Q, at: At, message: string, files: NewFile[]) => { for (const f of files) await q.all('insert into files (agency_id, account_id, message_id, name, type, size, data) values ($1, $2, $3, $4, $5, $6, $7)', [at.agency, at.account, message, clean(f.name, 150).replace(/[/\\\r\n"]/g, '_') || 'file', clean(f.type, 100), f.data.length, f.data]) };

export async function queue(q: Q, at: At, m: { contact: string; channel: 'SMS' | 'Email'; body: string; subject?: string | null; ours: string; theirs: string; user?: string | null; auto?: string | null; when?: Date | null; reply?: string | null; files?: NewFile[] }) {
  const id = (await q.one('insert into messages (agency_id, account_id, contact_id, channel, is_out, status, subject, body, ours, theirs, user_id, auto, send_at, reply_to) values ($1, $2, $3, $4, true, $5, $6, $7, $8, $9, $10, $11, coalesce($12, now()), $13) returning id', [at.agency, at.account, m.contact, m.channel, m.when ? 'Scheduled' : 'Waiting', m.subject || null, m.body, m.ours, m.theirs, m.user || null, m.auto || null, m.when || null, m.reply || null]))!.id as string;
  await addFiles(q, at, id, m.files || []); if (!m.when) await touch(q, at, m.contact, { channel: m.channel, text: m.body || m.files?.[0]?.name || '', out: true }); return id;
}
export const fileLink = (at: At, id: string) => `${urlFor(baseHost)}/hooks/file/${sign({ k: 'file', g: at.agency, c: at.account, f: id }, 2 * 86400_000)}`;

/* Sending, by the worker */
const WAIT = [1, 5, 15, 60], UNSURE = 'The connection broke while this was being sent. It may have arrived. Check before you send it again.';
class Stop extends Error {}
async function sendOne(m: any) {
  const at = { agency: m.agency_id, account: m.account_id }, acc = { scope: 'account', ...at } as const;
  const x = await tx(acc, async q => ({ c: await channel(q, m.channel === 'SMS' ? 'twilio' : 'email'), k: await q.one('select no_sms, no_email, deleted_at from contacts where id = $1', [m.contact_id]), files: await q.all('select id, name, type, data from files where message_id = $1 order by created_at, id', [m.id]) }));
  let out: { provider: string; segments?: number } | null = null, error: string | null = null, code: string | null = null, again = false;
  try {
    if (!x.c) throw new Stop(m.channel === 'SMS' ? 'Text messages are not connected any more' : 'Email is not connected any more');
    if (!x.k || x.k.deleted_at) throw new Stop('This contact was deleted'); if (m.channel === 'SMS' ? x.k.no_sms : x.k.no_email) throw new Stop(m.channel === 'SMS' ? 'This person has opted out of text messages' : 'This person does not want email');
    if (m.channel === 'SMS') { const l: Login = { sid: x.c.config.sid, token: secret(x.c).token }, r = await api(l, 'POST', '/Messages.json', { To: m.theirs, From: m.ours, StatusCallback: hookUrl(x.c.hook, 'status', { m: m.id }), ...(m.body ? { Body: m.body } : {}), ...(x.files.length ? { MediaUrl: x.files.map(f => fileLink(at, f.id)) } : {}) }); out = { provider: r.sid, segments: Number(r.num_segments) || 1 } }
    else out = { provider: await sendMail({ ...x.c.config, password: secret(x.c).password } as MailLogin, { id: m.id, to: m.theirs, subject: m.subject || '', text: m.body, reply: m.reply_to, files: x.files }) };
  } catch (e: any) {
    error = e.unsure ? UNSURE : String(e.message || 'Unknown problem').slice(0, 300); again = !!e.again && m.tries <= WAIT.length; if (e instanceof TwilioError && e.code) code = String(e.code);
    if (!(e instanceof Stop) && !(e instanceof TwilioError) && !e.known) console.error('message not sent:', e.message);
  }
  await tx(acc, async q => {
    if (out) await q.all(`update messages set status = case when status = 'Sending' then 'Sent' else status end, provider_id = $2, segments = $3, error = null, error_code = null where id = $1`, [m.id, out.provider, out.segments || null]);
    else await q.all(`update messages set status = $2, error = $3, error_code = $4, send_at = now() + $5 * interval '1 minute' where id = $1 and status = 'Sending'`, [m.id, again ? 'Waiting' : 'Failed', error, code, again ? WAIT[m.tries - 1] : 0]);
    if (code === '21610') await q.all('update contacts set no_sms = true where id = $1', [m.contact_id]);
    if (out && m.was === 'Scheduled') await touch(q, at, m.contact_id, { channel: m.channel, text: m.body, out: true });
  });
}
export async function sendWaiting() {
  const jobs = await tx(SYS, async q => {
    // The server stopped in the middle of these. Nobody knows whether they went out, so a person decides.
    await q.all(`update messages set status = 'Failed', error = $1 where status = 'Sending' and at < now() - interval '10 minutes'`, [UNSURE]);
    return await q.all(`with j as (select id, status from messages where status in ('Scheduled', 'Waiting') and send_at <= now() order by send_at, id limit 40 for update skip locked) update messages m set status = 'Sending', tries = tries + 1, at = now() from j where m.id = j.id returning m.*, j.status as was`);
  });
  const by = new Map<string, any[]>(); for (const j of jobs.sort((a, b) => +a.send_at - +b.send_at)) by.set(j.account_id, [...by.get(j.account_id) || [], j]);
  await Promise.all([...by.values()].map(async l => { for (const m of l) await sendOne(m).catch(e => console.error('message:', e.message)) })); return jobs.length;
}
/** Calls whose end was never reported. */
export const closeCalls = () => tx(SYS, q => q.all(`update messages set status = case when status = 'In progress' then 'Answered' when is_out then 'No answer' else 'Missed' end where channel = 'Call' and ((status = 'Ringing' and at < now() - interval '15 minutes') or (status = 'In progress' and at < now() - interval '6 hours'))`));

/** STOP and START, as phone companies ask for. Only when it is the whole message. */
export const stopWord = (s: string) => { const w = s.trim().toUpperCase().replace(/[.!]+$/, ''); return ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT'].includes(w) ? 'stop' : ['START', 'UNSTOP'].includes(w) ? 'start' : null };
