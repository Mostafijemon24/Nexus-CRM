// Campaigns: one message to many people, at a pace that mailboxes and phone companies accept. And everything that goes to other places: the team's own email, forwarded mail, webhooks.
import { frame } from './gaps/look.ts';
import { homeSkin } from './gaps/skin.ts';
import { barred, hipaaOf } from './law/hipaa.ts';
import { request as https } from 'node:https';
import { request as http } from 'node:http';
import { isIP } from 'node:net';
import { config } from './config.ts';
import { tx, type Q } from './db.ts';
import { audience } from './flows.ts';
import { homeOf, mailOf, merge, values, type At } from './fill.ts';
import { canMail, mail } from './mail.ts';
import { asHtml, outside, sendMail, type MailLogin } from './mailbox.ts';
import { channel, queue, secret } from './talk.ts';
import { e164 } from './twilio.ts';
import { waFill, waPart, waReach } from './meta/flows-campaign.ts';
import { pick } from './line/pools.ts';
import { pdfTry } from './bits/pdf.ts';

const SYS = { scope: 'system' } as const;
/** So many at a time, so many seconds apart. */
export const pace = (perHour: number) => { const gap = Math.max(20, Math.ceil(3600 / perHour)); return { gap, n: Math.max(1, Math.round(perHour * gap / 3600)) } };
/** The people who can get it. */
export const getters = async (q: Q, c: any): Promise<string[]> => c.channel === 'WhatsApp' ? (await waReach(q, c)).ok : await audience(q, c.audience, c.channel);
/** Writes down who gets it. From here on the list does not change any more. */
export async function fill(q: Q, at: At, c: any) { if (c.channel === 'WhatsApp') return await waFill(q, at, c); const l = await audience(q, c.audience, c.channel); await q.all('insert into campaign_people (agency_id, account_id, campaign_id, contact_id, n) select $1, $2, $3, x, o from unnest($4::uuid[]) with ordinality as u(x, o) on conflict do nothing', [at.agency, at.account, c.id, l]); return l.length }
async function part(at: At, id: string) {
  return await tx({ scope: 'account', ...at }, async q => {
    const c = await q.one(`select * from campaigns where id = $1 and status in ('Scheduled', 'Sending') and coalesce(next_at, send_at) <= now() for update skip locked`, [id]); if (!c) return 0;
    const stop = (why: string) => q.all(`update campaigns set status = 'Paused', error = $2 where id = $1`, [id, why]), h = await homeOf(q, at), a = c.audience;
    if (a.from && a.to) { const o = (await q.one('select open_until(now(), 0, $1::jsonb, $2) as t, now() as now', [JSON.stringify(Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(d => [d, [[a.from, a.to]]]))), h.timezone]))!; if (+o.t > +o.now) { await q.all('update campaigns set next_at = $2 where id = $1', [id, o.t]); return 0 } }
    if (c.status === 'Scheduled') { await fill(q, at, c); await q.all(`update campaigns set status = 'Sending', started_at = coalesce(started_at, now()), error = null where id = $1`, [id]) }
    if (c.channel === 'WhatsApp') return await waPart(q, at, c, pace(c.per_hour));
    const ch = await channel(q, c.channel === 'SMS' ? 'twilio' : 'email'), nums = c.channel === 'SMS' ? await q.all('select id, phone from numbers where sms order by is_main desc, created_at') : [], from = nums[0]; if (!ch || (c.channel === 'SMS' && !from)) { await stop(c.channel === 'SMS' ? 'Text messages are not connected' : 'Email is not connected'); return 0 }
    // Many failures in a row mean that something is wrong with the connection, not with the people.
    const bad = (await q.one(`select count(*)::int n, count(*) filter (where status = 'Failed')::int f from (select status from messages where campaign_id = $1 and status not in ('Waiting', 'Sending') order by at desc limit 20) x`, [id]))!; if (bad.n >= 20 && bad.f >= 16 && !a.anyway) { await stop('Most of the last messages were not delivered. Look at them before you go on.'); return 0 }
    const p = pace(c.per_hour), people = await q.all(`select p.id, p.contact_id, p.n, k.email, k.phone, k.no_sms, k.no_email, k.deleted_at from campaign_people p join contacts k on k.id = p.contact_id where p.campaign_id = $1 and p.status = 'Waiting' order by p.n limit $2 for update of p`, [id, p.n]), made = new Map<string, Awaited<ReturnType<typeof mailOf>>>(); let full: Date | null = null;
    for (const k of people) {
      const to = c.channel === 'SMS' ? e164(k.phone, ch.config.dial) : (k.email || '').toLowerCase(), why = k.deleted_at ? 'This contact was deleted' : (c.channel === 'SMS' ? k.no_sms : k.no_email) ? 'They do not want messages' : !to ? 'No address' : null;
      if (why) { await q.all(`update campaign_people set status = 'Skipped', reason = $2 where id = $1`, [k.id, why]); continue }
      const num = c.channel === 'SMS' ? await pick(q, at, { kind: 'sms', use: 'campaigns', to, contact: k.contact_id, asked: c.number_id }) : null; if (num?.when) { full = num.when; break } // every number is used up for today
      const v = await values(q, at, k.contact_id, {}, h), variant = c.subject_b ? (k.n % 2 ? 'A' : 'B') : null, raw = variant === 'B' ? c.subject_b : c.subject, base = { contact: k.contact_id, auto: 'Campaign', campaign_id: id, bulk: true, quiet: true, variant };
      if (c.channel === 'SMS') await queue(q, at, { ...base, channel: 'SMS', body: merge(c.body, v).slice(0, 1600), ours: num!.phone, theirs: to! });
      else { const subject = merge(raw || '', v).replace(/[\r\n]+/g, ' ').slice(0, 300) || h.name; let m = c.design?.steps ? made.get('d') : null; if (c.design?.steps && !m) made.set('d', m = await mailOf(q, at, c.design, c.subject || '', h)); await queue(q, at, { ...base, channel: 'Email', subject, body: m ? merge(m.text, v) : merge(c.body, v), ours: ch.config.address, theirs: to!, mail_id: m?.id, vars: m?.vars(v) }) }
      await q.all(`update campaign_people set status = 'Sent' where id = $1`, [k.id]);
    }
    const left = !!(await q.one(`select 1 from campaign_people where campaign_id = $1 and status = 'Waiting' limit 1`, [id]));
    await q.all(`update campaigns set next_at = coalesce($4, now() + $2 * interval '1 second'), status = case when $3 then status else 'Done' end, done_at = case when $3 then null else now() end where id = $1`, [id, p.gap, left, full]); return people.length;
  });
}
export async function campaigns() {
  const l = await tx(SYS, q => q.all(`select id, agency_id, account_id from campaigns where status in ('Scheduled', 'Sending') and coalesce(next_at, send_at) <= now() and may(account_id, 'flows') order by coalesce(next_at, send_at) limit 50`));
  for (const x of l) await part({ agency: x.agency_id, account: x.account_id }, x.id).catch(e => console.error('campaign:', e.message));
}

/* ---- Deliveries ---- */
const AGAIN = [1, 5, 30, 120, 480];
/** Calls an address that somebody typed in. Addresses inside our own network are refused, and it goes exactly to the address that was checked. */
type Raw = { status: number; data: Buffer; location: string; headers: Record<string, string | string[] | undefined> };
/** One request to an address that was checked, and to no other: a name that leads somewhere else a moment later does not help. cut: the end of a long answer is left off. Otherwise a long answer is refused. */
async function dial(url: string, o: { method: string; headers?: Record<string, string>; body?: string; ms: number; max: number; inside: boolean; cut?: boolean }): Promise<Raw> {
  const u = new URL(url); if (!/^https?:$/.test(u.protocol) || u.username) throw new Error('This is not a web address'); const host = u.hostname.replace(/^\[|\]$/g, ''), ip = await outside(host, o.inside).catch(e => { throw new Error(String(e.message).replace(/mail server/g, 'address')) });
  return await new Promise((ok, no) => {
    const r = (u.protocol === 'https:' ? https : http)({ host: ip, servername: /^[\d.:]+$/.test(host) ? undefined : host, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, method: o.method, headers: { 'user-agent': 'Nexus-CRM', ...o.headers, host: u.host, ...(o.body !== undefined ? { 'content-length': Buffer.byteLength(o.body) } : {}) }, timeout: o.ms }, s => { const l: Buffer[] = []; let n = 0; s.on('data', (d: Buffer) => { if (n < o.max || !o.cut) { l.push(d); n += d.length } else s.destroy(); if (n > o.max && !o.cut) { no(new Error('This file is too large')); s.destroy() } }); s.on('close', () => o.cut || s.complete ? ok({ status: s.statusCode || 0, data: Buffer.concat(l), location: String(s.headers.location || ''), headers: s.headers }) : no(new Error('The other side stopped before the end'))); s.on('error', no) });
    const timer = setTimeout(() => r.destroy(new Error('It took too long to answer')), o.ms); r.on('timeout', () => r.destroy(new Error('It took too long to answer'))); r.on('error', no); r.on('close', () => clearTimeout(timer)); r.end(o.body);
  });
}
export async function call(url: string, o: { method: string; headers?: Record<string, string>; body?: string; ms?: number; max?: number; /** For pictures: text then holds one character for each byte. */ bytes?: boolean; /** Our own network is allowed. Only when the owner of the platform said so. */ inside?: boolean }): Promise<{ status: number; text: string; location: string; headers: Record<string, string | string[] | undefined> }> {
  const r = await dial(url, { ...o, ms: o.ms || 15_000, max: o.max || 4000, inside: o.inside ?? config.test, cut: true }); return { status: r.status, text: r.data.toString(o.bytes ? 'latin1' : 'utf8'), location: r.location, headers: r.headers };
}
/** A file at an address that came from outside, for example in the news of a phone company. Only https, every address on the way is checked, and keys are never carried to another place. */
export async function fetchFrom(url: string, o: { headers?: Record<string, string>; ms?: number; max: number }): Promise<{ status: number; ok: boolean; data: Buffer; type: string; headers: Raw['headers'] }> {
  let at = new URL(url), headers = o.headers || {}; const end = Date.now() + (o.ms || 15_000);
  for (let i = 0; i < 5; i++) {
    if (at.protocol !== 'https:' || at.username) throw new Error('This is not a web address'); const host = at.hostname.replace(/^\[|\]$/g, ''); if (config.test) { if (!config.outApi) throw new Error('There is no connection to other services in tests'); if (isIP(host)) await outside(host, false) }
    const r = await dial(config.test ? `${config.outApi}/${at.host}${at.pathname}${at.search}` : at.href, { method: 'GET', headers, ms: Math.max(1, end - Date.now()), max: o.max, inside: config.test });
    if (![301, 302, 303, 307, 308].includes(r.status) || !r.location) return { status: r.status, ok: r.status > 199 && r.status < 300, data: r.data, type: String(r.headers['content-type'] || '').split(';')[0]!.trim().toLowerCase(), headers: r.headers };
    const to = new URL(r.location, at); if (to.origin !== at.origin) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() === 'range')); at = to;
  }
  throw new Error('This address leads round in circles');
}
const FORBIDDEN = /^(host|content-length|transfer-encoding|connection|upgrade|expect|te|trailer)$/i;
async function one(d: any) {
  const at = { agency: d.agency_id, account: d.account_id }, p = d.payload; let error: string | null = null, gone = false;
  try {
    const h = await tx({ scope: 'account', ...at }, async q => ({ no: await barred(q, at.account, d.kind === 'webhook' ? 'webhook' : p.forward || (!canMail() && !config.test) ? 'mail' : 'sysmail'), h: await hipaaOf(q, at.account) })); if (h.no) { gone = true; throw new Error(h.no) } if (h.h?.cover && d.kind === 'mail' && (d.run_id || p.forward || /^entry:/.test(d.key || ''))) { p.subject = `You have news in ${p.from || 'your account'}`; p.text = 'Log in to read it.'; delete p.html; delete p.head; d.files = null; if (/^entry:/.test(d.key || '')) delete p.pdf }
    if (d.kind === 'webhook') {
      const own = Object.fromEntries(String(p.headers || '').split(/\r?\n/).map(l => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] }).filter(([k, v]) => k && v && /^[\w-]+$/.test(k) && !FORBIDDEN.test(k))), text = typeof p.body === 'string', body = p.method === 'GET' ? undefined : text ? p.body : JSON.stringify(p.body);
      const r = await call(p.url, { method: p.method, headers: { ...(body === undefined ? {} : { 'content-type': text && !/^\s*[[{]/.test(p.body) ? 'text/plain; charset=utf-8' : 'application/json' }), 'x-nexus-delivery': d.id, ...own }, body }); if (r.status < 200 || r.status > 299) { gone = r.status >= 400 && r.status < 500 && ![408, 425, 429].includes(r.status); throw new Error(`The other side answered with ${r.status}`) }
    } else {
      const box = await tx({ scope: 'account', ...at }, q => channel(q, 'email')), pdf = await pdfTry(at, p.pdf, d.tries), skin = p.forward || p.html ? undefined : await tx({ scope: 'account', ...at }, q => homeSkin(q, at)), fr = skin ? frame(p.text || '', skin) : null, head = p.head ? `---------- ${p.head.from} ----------\n${p.head.to}\n\n` : '';
      if (p.forward || (!canMail() && !config.test)) {
        if (!box) { gone = true; throw new Error('Email is not connected') }
        await sendMail({ ...box.config, password: secret(box).password } as MailLogin, { id: d.id, to: p.to, subject: p.subject, text: head + p.text, html: p.html ? asHtml(head) + p.html : fr ? fr.html : asHtml(head + p.text), from: p.from, replyTo: p.reply, headers: p.forward ? { 'X-Nexus-Forwarded': '1', 'Auto-Submitted': 'auto-forwarded' } : { 'Auto-Submitted': 'auto-generated' }, files: [...(d.files || []).map((f: any) => ({ name: f.name, type: f.type, data: Buffer.from(f.data, 'base64') })), ...pdf] });
      } else if (!await mail(p.to, String(p.subject).replace(/[\r\n]+/g, ' '), p.text, { from: p.from, replyTo: p.reply, files: pdf, skin })) throw new Error('The email could not be sent');
    }
  } catch (e: any) { error = String(e.message || 'Unknown problem').slice(0, 300) }
  const wait = gone ? undefined : AGAIN[d.tries - 1];
  await tx(SYS, q => q.all(`update deliveries set status = $2, error = $3, next_at = now() + coalesce($4::int, 0) * interval '1 minute', files = case when $2 = 'Waiting' then files end, payload = case when $2 = 'Sent' and kind = 'mail' then jsonb_build_object('to', payload->'to', 'subject', payload->'subject') else payload end where id = $1`, [d.id, !error ? 'Sent' : wait ? 'Waiting' : 'Failed', error, wait ?? null]));
}
export async function deliveries() {
  const l = await tx(SYS, q => q.all(`with j as (select id from deliveries where status in ('Waiting', 'Sending') and next_at <= now() order by next_at limit 40 for update skip locked) update deliveries d set status = 'Sending', tries = tries + 1, next_at = now() + interval '10 minutes' from j where d.id = j.id returning d.*`)); let i = 0;
  await Promise.all(Array.from({ length: Math.min(6, l.length) }, async () => { while (i < l.length) await one(l[i++]).catch(e => console.error('delivery:', e.message)) }));
}
/** Once an hour: what nobody needs any more. */
export const tidy = () => tx(SYS, async q => { await q.all(`delete from deliveries where status in ('Sent', 'Failed') and at < now() - interval '30 days'`); await q.all(`delete from sign_ups where status = 'Open' and created_at < now() - interval '14 days'`); await q.all(`delete from workflow_runs where test and started_at < now() - interval '14 days'`) });
