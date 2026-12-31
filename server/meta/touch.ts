// A notice by WhatsApp, Messenger or Instagram from any part of the program. Inside the free time it goes out as a text, on WhatsApp otherwise as the approved template that the account chose for this purpose. When neither works, the caller uses email or a text message, and the reason is kept.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { tx, type Q } from '../db.ts';
import { homeOf, merge, values, type Values } from '../fill.ts';
import { account, agency, audit, fail, isId, limit, oneOf, text } from '../http.ts';
import { tell } from '../pay/money.ts';
import { setOf } from '../report/settings.ts';
import { channel, type At } from '../talk.ts';
import { freeNow, isNet, NAMES, NETS, waToken, wayTo, type Net, type Page } from './base.ts';
import { graph, MetaError } from './graph.ts';
import type { Attach } from '../bits/pdf.ts';
import { queueNet, queueTemplate, varsOf, wordsOf } from './out.ts';

export type By = 'Email' | 'SMS' | Net;
export const BY: readonly By[] = ['Email', 'SMS', 'WhatsApp', 'Facebook', 'Instagram'];
type Def = { name: string; about: string; group: string; kind: 'UTILITY' | 'MARKETING' | 'AUTHENTICATION'; /** The channel is chosen where the notice is made. */ pick?: true; first: 'Email' | 'SMS'; vars: string[]; text: string };
/** What a notice can be about. text: what we suggest as a template. */
export const USES = {
  booking: { name: 'Booking confirmed', about: 'After somebody books a visit, a table or a rental.', group: 'Bookings', kind: 'UTILITY', first: 'Email', vars: ['what', 'when', 'link'], text: 'Hello {{first_name}}, your booking is confirmed: {{what}}, {{when}}. You can look at it or change it here: {{link}}\nSee you soon.' },
  moved: { name: 'Booking moved', about: 'When the time of a booking changes.', group: 'Bookings', kind: 'UTILITY', first: 'Email', vars: ['what', 'when', 'link'], text: 'Hello {{first_name}}, your booking has a new time: {{what}}, {{when}}. You can look at it or change it here: {{link}}\nSee you soon.' },
  cancelled: { name: 'Booking cancelled', about: 'When a booking is cancelled.', group: 'Bookings', kind: 'UTILITY', first: 'Email', vars: ['what', 'when'], text: 'Hello {{first_name}}, your booking was cancelled: {{what}}, {{when}}. Write to us here if you have a question.' },
  reminder: { name: 'Booking reminder', about: 'Before the visit, at the time set in the calendar.', group: 'Bookings', kind: 'UTILITY', first: 'Email', vars: ['what', 'when', 'link'], text: 'Hello {{first_name}}, this is a reminder of your booking: {{what}}, {{when}}. You can change or cancel it here: {{link}}\nSee you soon.' },
  invoice: { name: 'Invoice', about: 'When you send an invoice or ask for a payment.', group: 'Payments', kind: 'UTILITY', pick: true, first: 'Email', vars: ['number', 'amount', 'link'], text: 'Hello {{first_name}}, here is your invoice {{number}} for {{amount}}. You can see it and pay here: {{link}}\nThank you.' },
  estimate: { name: 'Estimate', about: 'When you send an estimate.', group: 'Payments', kind: 'UTILITY', pick: true, first: 'Email', vars: ['number', 'amount', 'link'], text: 'Hello {{first_name}}, here is your estimate {{number}} for {{amount}}. You can see it and answer here: {{link}}\nThank you.' },
  late: { name: 'Payment reminder', about: 'When an invoice is overdue.', group: 'Payments', kind: 'UTILITY', pick: true, first: 'Email', vars: ['number', 'amount', 'link'], text: 'Hello {{first_name}}, invoice {{number}} is still open. The amount is {{amount}}. You can pay it here: {{link}}\nThank you.' },
  receipt: { name: 'Receipt', about: 'After a payment came in.', group: 'Payments', kind: 'UTILITY', first: 'Email', vars: ['number', 'amount', 'link'], text: 'Hello {{first_name}}, we have received your payment of {{amount}} for {{number}}. Your receipt is here: {{link}}\nThank you.' },
  document: { name: 'Document to sign', about: 'When you send a document.', group: 'Payments', kind: 'UTILITY', pick: true, first: 'Email', vars: ['what', 'link'], text: 'Hello {{first_name}}, please read and sign this document: {{what}}. You find it here: {{link}}\nThank you.' },
  order: { name: 'Order update', about: 'When an order comes in, is sent, is ready or is cancelled.', group: 'Shop and events', kind: 'UTILITY', first: 'Email', vars: ['text', 'number', 'link'], text: 'Hello {{first_name}}, here is news about your order: {{text}} You can see it here: {{link}}\nThank you.' },
  cart: { name: 'Cart left behind', about: 'When somebody leaves the shop before paying.', group: 'Shop and events', kind: 'MARKETING', first: 'Email', vars: ['what', 'link'], text: 'Hello {{first_name}}, you left something in your cart: {{what}}. It is still here for you: {{link}}\nReply STOP if you do not want such messages.' },
  event_in: { name: 'Registered for an event', about: 'After somebody signs up for an event or a webinar.', group: 'Shop and events', kind: 'UTILITY', first: 'Email', vars: ['what', 'when', 'link'], text: 'Hello {{first_name}}, you are registered for {{what}}, {{when}}. Here is your own link: {{link}}\nSee you there.' },
  event: { name: 'Event reminder', about: 'Before an event or a webinar starts.', group: 'Shop and events', kind: 'UTILITY', first: 'Email', vars: ['what', 'when', 'link'], text: 'Hello {{first_name}}, {{what}} starts soon: {{when}}. Here is your own link: {{link}}\nSee you there.' },
  event_text: { name: 'Text before an event', about: 'The extra text message before an event or a webinar, when you have turned it on there.', group: 'Shop and events', kind: 'UTILITY', first: 'SMS', vars: ['what', 'when', 'link'], text: 'Hello {{first_name}}, {{what}} starts soon: {{when}}. Here is your own link: {{link}}\nSee you there.' },
  event_off: { name: 'Event cancelled', about: 'When you cancel an event or a date.', group: 'Shop and events', kind: 'UTILITY', first: 'Email', vars: ['what', 'when'], text: 'Hello {{first_name}}, we are sorry. We have to cancel {{what}}, {{when}}. Write to us here if you have a question.' },
  review: { name: 'Review request', about: 'When you ask for a review or a video.', group: 'After the visit', kind: 'MARKETING', pick: true, first: 'SMS', vars: ['link'], text: 'Hello {{first_name}}, thank you for choosing {{business}}. How was it? You can tell us here: {{link}}\nReply STOP if you do not want such messages.' },
  survey: { name: 'Satisfaction survey', about: 'One question after a visit, a job or a request.', group: 'After the visit', kind: 'MARKETING', pick: true, first: 'Email', vars: ['what', 'link'], text: 'Hello {{first_name}}, one question from {{business}}: {{what}} You can answer here: {{link}}\nReply STOP if you do not want such messages.' },
  ticket: { name: 'Answer from the help desk', about: 'When a request came in on WhatsApp and you answer later than 24 hours.', group: 'Service', kind: 'UTILITY', pick: true, first: 'Email', vars: ['number', 'what', 'link'], text: 'Hello {{first_name}}, there is an answer to your request {{number}}: {{what}}. You can read it here: {{link}}\nThank you.' },
  way: { name: 'On the way', about: 'When a worker sets off to a job.', group: 'Service', kind: 'UTILITY', first: 'SMS', vars: ['worker', 'when', 'what'], text: 'Hello {{first_name}}, {{worker}} from {{business}} is on the way to you and arrives at about {{when}}.' },
  missed: { name: 'Answer to a missed call', about: 'The text for a missed call, set at each phone number.', group: 'Service', kind: 'UTILITY', first: 'SMS', vars: [], text: 'Hello, you have called {{business}} and we could not answer. Write to us here and we will help you.' },
  call_text: { name: 'Text during a call', about: 'When the AI agent on the phone sends an address or a link, or you send the booking link from the call list.', group: 'Service', kind: 'UTILITY', first: 'SMS', vars: ['text', 'link'], text: 'Hello {{first_name}}, here is what we promised you on the phone: {{text}} {{link}}\nThank you.' },
  login: { name: 'Login code', about: 'When a customer logs in to their page with a phone number.', group: 'Service', kind: 'AUTHENTICATION', first: 'SMS', vars: ['code'], text: '' },
} satisfies Record<string, Def>;
export type Use = keyof typeof USES;
const DEF = USES as Record<string, Def>, isUse = (s: unknown): s is Use => typeof s === 'string' && Object.hasOwn(USES, s);
/** What can stand for a variable, as people see it, with an example for WhatsApp. */
export const VARS: Record<string, [string, string]> = { first_name: ['First name', 'Anna'], name: ['Full name', 'Anna Miller'], business: ['Name of the business', 'Green Garden'], what: ['What it is about', 'Consultation'], when: ['Date and time', 'Monday, 4 May, 10:00'], amount: ['Amount', '$120.00'], number: ['Number', 'INV-1001'], worker: ['First name of the worker', 'Tom'], text: ['The words of the notice', 'Your order is on its way.'], link: ['Link', 'https://example.com/i/abc123'], code: ['Login code', '123456'], link_end: ['End of the link, for a button', 'i/abc123'] };
export type Opt = { use?: Use; vars?: Values; /** Another text for these channels. */ wa?: string; /** Never twice for the same key. */ once?: string; subject: string; text: string; sms?: string; key?: string; user?: string | null; auto?: string | null; /** A code that nobody in the conversation may read: see bits/hide.ts. */ hide?: string; /** This page goes with the email as a PDF file. */ pdf?: Attach; /** Comes back: what to tell the person who sent it. */ note?: string };

export const useOf = async (q: Q, use: Use) => { const x = await q.one('select mode, template_id, vals, fallback from mt_uses where use = $1', [use]); return { mode: DEF[use]!.pick ? 'Off' : x?.mode || 'Off', template: x?.template_id as string | null || null, vals: (x?.vals || {}) as Record<string, string>, fallback: (x?.fallback || DEF[use]!.first) as 'Email' | 'SMS' | 'None' } };
const flat = (s: string) => s.replace(/\{\{|\}\}/g, '').replace(/\s*\n\s*/g, ' ').trim();
/** One notice on one of these channels. */
export async function notice(q: Q, at: At, contact: string, net: Net, o: Opt, set?: Awaited<ReturnType<typeof useOf>> | null): Promise<{ id: string } | { why: string }> {
  const w = await wayTo(q, contact, net); if ('why' in w) return w; const auto = o.auto || (o.user ? null : 'Automation');
  if (o.use && DEF[o.use]!.kind === 'MARKETING') { if (w.no_ads) return { why: 'This person has turned off marketing messages from this business in WhatsApp' }; if (await q.one(`select 1 from rp_wishes where contact_id = $1 and not ${net === 'WhatsApp' ? 'news_wa' : 'news_dm'}`, [contact])) return { why: 'This person chose not to get news this way' } }
  if (freeNow(w)) return await queueNet(q, at, { contact, net, way: w, body: (o.wa || o.text).trim(), user: o.user, auto, extra: o.hide ? { hide: o.hide } : undefined });
  if (net !== 'WhatsApp') return { why: `This person has not written on ${NAMES[net]} in the last 24 hours` };
  set ??= o.use ? await useOf(q, o.use) : null; if (!set?.template) return { why: 'This person has not written in the last 24 hours, and no WhatsApp template is chosen for this' };
  if (o.use === 'login' && !w.phone && !/^\+?\d+$/.test(w.theirs)) return { why: 'WhatsApp has not told us the phone number of this person' };
  const t = await q.one('select parts, fills from wa_templates where id = $1', [set.template]); if (!t) return { why: 'This template is gone' };
  const text = flat(o.text), link = o.vars?.link || o.text.match(/https?:\/\/[^\s<>"]+/g)?.at(-1) || '', v: Values = { ...await values(q, at, contact), what: o.subject, text: flat(text.replace(link, '')).slice(0, 500), ...o.vars, link, link_end: link.replace(/^https?:\/\/[^/]+\//, '') };
  return await queueTemplate(q, at, { contact, template: set.template, way: w, user: o.user, auto, hide: o.hide, values: Object.fromEntries(varsOf(t.parts).map(x => [x.key, o.use === 'login' ? String(o.vars?.code || '') : flat(merge(set.vals[x.key] ?? t.fills?.[x.key] ?? '', v))])) });
}
/** Asked before an email or a text message is made. done: the notice is on its way, or it cannot be sent and why says so. Otherwise the caller goes on with `by`. */
export async function ahead(q: Q, at: At, contact: string, by: By, o: Opt): Promise<{ done: true; why?: string; id?: string } | { by: 'Email' | 'SMS'; why?: string }> {
  const plain = !isNet(by), set = o.use ? await useOf(q, o.use) : null; if (plain && (!set || set.mode === 'Off')) return { by };
  const net: Net = plain ? 'WhatsApp' : by, also = plain && set!.mode === 'Also', back = plain ? by : set ? set.fallback : 'None';
  if (o.once && await q.one('select 1 from mt_notices where key = $1 and message_id is not null', [o.once])) return also ? { by: by as 'Email' } : { done: true };
  const r = await notice(q, at, contact, net, o, set), ok = 'id' in r, again = ok && !also && back !== 'None' ? { by: back, subject: o.subject, text: o.text, sms: o.sms || null, user: o.user || null, auto: o.auto || null, pdf: o.pdf, hide: o.hide } : null;
  await q.all(`insert into mt_notices (agency_id, account_id, contact_id, use, key, channel, message_id, went, why, again) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (account_id, key) do update set message_id = excluded.message_id, went = excluded.went, why = excluded.why, again = excluded.again, at = now()`, [at.agency, at.account, contact, o.use || 'message', o.once || null, net, ok ? r.id : null, ok ? net : back === 'None' ? null : back, ok ? null : r.why, again]);
  if (ok) return also ? { by: by as 'Email' } : { done: true, id: r.id }; if (also) return { by: by as 'Email', why: r.why }; if (back === 'None') return { done: true, why: r.why };
  o.note = `${NAMES[net]} was not possible: ${r.why}. ${back === 'Email' ? 'An email was sent instead.' : 'A text message was sent instead.'}`.replace('..', '.'); return { by: back, why: r.why };
}
/** What goes into messages.extra, so that the conversation shows why another way was used. */
export const because = (by: By, why?: string) => why ? { notice: { asked: isNet(by) ? NAMES[by] : 'WhatsApp', why } } : null;
/** What stands next to the box on a booking page, and what is kept as proof when somebody ticks it. */
export const AGREE = 'I agree to get messages from this business on WhatsApp. I can stop them at any time.';
export async function agreed(q: Q, at: At, contact: string, person: string | null, words: string, page: unknown, ip: string) {
  const proof = (await setOf(q)).rules.proof; await q.all(`insert into rp_consents (agency_id, account_id, contact_id, person, what, given, how, words, page, ip) values ($1, $2, $3, $4, 'WhatsApp', true, 'Ticked on the booking page', $5, $6, $7)`, [at.agency, at.account, contact, person || '', words, String(page || '').split('?')[0]!.slice(0, 500), proof ? ip : null]);
}
/** Whether one of these channels can be used in this account at all. */
export const netsOn = async (q: Q): Promise<Net[]> => { const w = await channel(q, 'whatsapp'), m = await channel(q, 'meta'), tk = await channel(q, 'tiktok'), p = (m?.config.pages || []).filter((x: any) => x.on); return NETS.filter(n => n === 'WhatsApp' ? w : n === 'TikTok' ? tk : n === 'Facebook' ? p.length : p.some((x: any) => x.ig)) };
/** The channels as a list to choose from: what is connected, and what is not. */
export const waysOf = async (q: Q) => { const on = await netsOn(q); return { sms: !!await channel(q, 'twilio') && !!await q.one('select 1 from numbers where sms limit 1'), email: !!await channel(q, 'email'), wa: on.includes('WhatsApp'), fb: on.includes('Facebook'), ig: on.includes('Instagram'), tk: on.includes('TikTok') } };

export type Link = { net: Net; name: string; url: string };
/** The addresses that open a chat with this business: what is connected, with a text that is already written where the network allows it. */
export async function linksOf(q: Q, words = ''): Promise<Link[]> {
  const w = await q.one('select phone from wa_numbers order by is_main desc, created_at limit 1'), m = await channel(q, 'meta'), p = ((m?.config.pages || []) as Page[]).filter(x => x.on), fb = p[0], ig = p.find(x => x.ig && x.ig_name), s = words.trim() ? '?text=' + encodeURIComponent(words.trim()) : '', l: Link[] = [];
  if (w && await channel(q, 'whatsapp')) l.push({ net: 'WhatsApp', name: 'WhatsApp', url: `https://wa.me/${String(w.phone).replace(/\D/g, '')}${s}` });
  if (fb) l.push({ net: 'Facebook', name: 'Messenger', url: `https://m.me/${encodeURIComponent(fb.id)}${s}` });
  if (ig) l.push({ net: 'Instagram', name: 'Instagram', url: `https://ig.me/m/${encodeURIComponent(ig.ig_name!)}` }); return l;
}
/** What a website shows in its chat bubble. */
export const bubble = async (q: Q, c: any): Promise<Link[]> => { const on: Record<Net, boolean> = { WhatsApp: !!c?.links?.wa, Facebook: !!c?.links?.fb, Instagram: !!c?.links?.ig, TikTok: false }; return Object.values(on).some(Boolean) ? (await linksOf(q, String(c.links.text || ''))).filter(x => on[x.net]) : [] };

/** Meta says some seconds later that a message did not arrive. Then the other way is used, once. */
export async function touchRound() {
  const SYS = { scope: 'system' } as const; await tx(SYS, q => q.all(`update mt_notices n set again = null where again is not null and (at < now() - interval '1 day' or exists (select 1 from messages m where m.id = n.message_id and (m.status = 'Delivered' or m.opened_at is not null)))`));
  for (const n of await tx(SYS, q => q.all(`select n.id, n.agency_id, n.account_id from mt_notices n join messages m on m.id = n.message_id where n.again is not null and m.status = 'Failed' order by n.at limit 50`))) {
    const at = { agency: n.agency_id as string, account: n.account_id as string };
    await tx({ scope: 'account', ...at }, async q => {
      const x = await q.one('select * from mt_notices where id = $1 and again is not null for update skip locked', [n.id]); if (!x) return; const a = x.again, m = await q.one('select error from messages where id = $1', [x.message_id]), why = m?.error || 'The message did not arrive'; if (x.use === 'login' && Date.now() - +x.at > 15 * 60_000) return void await q.all('update mt_notices set again = null where id = $1', [x.id]); // the code is too old by now
      const no = await tell(q, at, x.contact_id, a.by, { key: 'again:' + x.id, subject: a.subject, text: a.text, sms: a.sms || undefined, pdf: a.pdf || undefined, hide: a.hide || undefined, user: a.user, auto: a.auto || 'Automation', why, news: DEF[x.use]?.kind === 'MARKETING' });
      await q.all('update mt_notices set again = null, went = $2, why = $3 where id = $1', [x.id, no ? null : a.by, no ? `${why} ${no}` : why]);
    }).catch(e => console.error('notice:', (e as Error).message));
  }
}
export const touchClean = () => tx({ scope: 'system' }, q => q.all(`delete from mt_notices where at < now() - interval '90 days'`));
/** Called when Meta reports a message as delivered. The database books it once and takes the price of the agency, if there is one. */
export const priced = async (q: Q, m: { id: string; channel?: string }, p: { category?: string }) => { await q.all('select mt_book($1, $2)', [m.id, String(p.category || '')]) };

/** The words of a login code are set by Meta. We only choose the language, and that the code works for 20 minutes. */
async function codeTemplate(c: Awaited<ReturnType<typeof account>>, r: FastifyRequest, b: any) {
  const lang = oneOf(b?.lang || 'en', LANGS, 'a language'), at = { agency: c.agency.id as string, account: c.account.id as string }, x = await tx(c.scope, async q => { const { c: ch, token } = await waToken(q).catch(() => fail(409, 'WhatsApp is not connected')); let name = 'login_code'; for (let i = 2; await q.one('select 1 from wa_templates where name = $1 and lang = $2', [name, lang]); i++) name = `login_code_${i}`; return { waba: ch.config.waba as string, token, name } });
  const a = await graph(x.token, `${x.waba}/message_templates`, { json: { name: x.name, language: lang, category: 'authentication', components: [{ type: 'body', add_security_recommendation: true }, { type: 'footer', code_expiration_minutes: 20 }, { type: 'buttons', buttons: [{ type: 'otp', otp_type: 'copy_code' }] }] } }).catch(e => fail(409, e instanceof MetaError ? e.message : 'Meta did not answer in time'));
  const parts = [{ type: 'BODY', text: '*{{1}}* is your verification code. For your security, do not share this code.', add_security_recommendation: true }, { type: 'FOOTER', text: 'This code expires in 20 minutes.', code_expiration_minutes: 20 }, { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }] }];
  return await tx(c.scope, async q => {
    const y = (await q.one(`insert into wa_templates (agency_id, account_id, ext_id, name, lang, kind, parts, fills, status, sent_at, created_by) values ($1, $2, $3, $4, $5, 'AUTHENTICATION', $6, '{}', $7, now(), $8) returning id, status`, [at.agency, at.account, String(a.id || '') || null, x.name, lang, JSON.stringify(parts), String(a.status || 'PENDING').toUpperCase(), c.me.id]))!;
    await q.all(`insert into mt_uses (agency_id, account_id, use, template_id, vals, fallback) values ($1, $2, 'login', $3, '{}', 'SMS') on conflict (account_id, use) do update set template_id = excluded.template_id, vals = '{}', updated_at = now()`, [at.agency, at.account, y.id]); await audit(q, r, c.me, 'Sent a template to WhatsApp', x.name, at); return { id: y.id, status: y.status };
  });
}

/* ---- The screen ---- */
const LANGS = ['en', 'en_US', 'en_GB', 'es', 'fr', 'de', 'it', 'pt_BR', 'nl', 'ar', 'bn', 'hi', 'ur', 'tr', 'pl'];
/** {{first_name}} becomes {{1}}: WhatsApp counts the variables. */
export function numbered(s: string) { const keys: string[] = []; return { keys, text: s.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => { if (!VARS[k] || k === 'code') fail(400, `There is no value with the name ${k}`, 'text'); if (!keys.includes(k)) keys.push(k); return `{{${keys.indexOf(k) + 1}}}` }) } }
export default async function (app: FastifyInstance) {
  const P = '/api/accounts/:acc/mt';
  app.get(P + '/links', async r => { const c = await account(r); return await tx(c.scope, q => linksOf(q)) });
  /** For the lists of providers: what is connected, under which name, and what is wrong. */
  app.get(P + '/state', async r => { const c = await account(r, 'admin'); return await tx(c.scope, async q => { const l = await q.all(`select kind, config, error from channels where kind in ('whatsapp', 'meta')`), w = l.find(x => x.kind === 'whatsapp'), m = l.find(x => x.kind === 'meta'), p = ((m?.config.pages || []) as Page[]).filter(x => x.on), g = p.filter(x => x.ig), nr = w && await q.one('select name, phone from wa_numbers order by is_main desc, created_at limit 1');
    return { wa: { on: !!w, name: nr ? [nr.name, nr.phone].filter(Boolean).join(', ') : w?.config.name || '', error: w?.error || null }, fb: { on: !!p.length, name: p.map(x => x.name).join(', '), error: p.length ? m!.error : null }, ig: { on: !!g.length, name: g.map(x => x.ig_name || x.name).join(', '), error: g.length ? m!.error : null } } }) });
  app.get('/api/agency/mt', async r => { const c = await agency(r), l = await tx({ scope: 'system' }, q => q.all(`select h.kind, h.config->'pages' as pages, h.error from channels h join accounts a on a.id = h.account_id where h.agency_id = $1 and a.status = 'Active' and h.kind in ('whatsapp', 'meta')`, [c.agency.id])), on = (x: any) => ((x.pages || []) as Page[]).filter(p => p.on), w = l.filter(x => x.kind === 'whatsapp'), f = l.filter(x => x.kind === 'meta' && on(x).length), g = f.filter(x => on(x).some(p => p.ig)), z = (k: any[]) => ({ n: k.length, bad: k.filter(x => x.error).length }); return { wa: z(w), fb: z(f), ig: z(g) } });
  app.get(P + '/ways', async r => { const c = await account(r); return await tx(c.scope, waysOf) });
  app.get(P + '/uses', async r => {
    const c = await account(r, 'admin'); return await tx(c.scope, async q => {
      const set = await q.all('select use, mode, template_id, vals, fallback from mt_uses'), n = await q.all(`select n.use, count(*) filter (where n.message_id is not null and m.status is distinct from 'Failed')::int as ok, count(*) filter (where n.message_id is null or m.status = 'Failed')::int as bad from mt_notices n left join messages m on m.id = n.message_id where n.at > now() - interval '30 days' group by 1`);
      return { ways: await waysOf(q), waba: (await channel(q, 'whatsapp'))?.config.name || null, business: (await homeOf(q, { agency: c.agency.id, account: c.account.id })).name, vars: Object.entries(VARS).filter(([k]) => k !== 'code').map(([k, [l]]) => [k, l]), langs: LANGS,
        uses: Object.entries(DEF).map(([k, d]) => { const s = set.find(x => x.use === k), z = n.find(x => x.use === k); return { ...d, use: k, mode: d.pick ? 'Off' : s?.mode || 'Off', template: s?.template_id || null, vals: s?.vals || {}, fallback: s?.fallback || d.first, ok: z?.ok || 0, bad: z?.bad || 0 } }),
        templates: (await q.all(`select id, name, lang, kind, status, parts, fills, reason from wa_templates where status <> 'DELETED' order by status = 'APPROVED' desc, name, lang`)).map(x => ({ id: x.id, name: x.name, lang: x.lang, kind: x.kind, status: x.status, reason: x.reason, fills: x.fills, text: wordsOf(x.parts, {}), vars: varsOf(x.parts) })),
        last: await q.all(`select n.id, n.use, n.channel, n.went, coalesce(n.why, m.error) as why, n.at, n.contact_id, k.name from mt_notices n left join contacts k on k.id = n.contact_id left join messages m on m.id = n.message_id where n.why is not null or m.status = 'Failed' order by n.at desc limit 20`) };
    });
  });
  app.put(P + '/uses/:use', async r => {
    const c = await account(r, 'admin'), b = r.body as any, use = (r.params as any).use; if (!isUse(use)) return fail(404, 'Not found'); const mode = oneOf(b?.mode || 'Off', ['Off', 'Instead', 'Also'] as const, 'when WhatsApp is used'), back = oneOf(b.fallback || DEF[use]!.first, ['Email', 'SMS', 'None'] as const, 'what is used otherwise');
    return await tx(c.scope, async q => {
      const t = isId(b.template) ? await q.one('select id, name, kind, parts from wa_templates where id = $1', [b.template]) || fail(400, 'Choose a template', 'template') : null, vals: Record<string, string> = {}, login = use === 'login'; if (t && login !== (t.kind === 'AUTHENTICATION')) fail(400, login ? 'Choose a template for login codes' : 'Templates for codes can only be used for the login', 'template');
      for (const x of t && !login ? varsOf(t.parts) : []) { const s = String(b.vals?.[x.key] ?? '').trim().slice(0, 300); if (!s) fail(400, `Choose what stands for {{${x.name}}}`, 'v_' + x.key); vals[x.key] = s }
      await q.all(`insert into mt_uses (agency_id, account_id, use, mode, template_id, vals, fallback) values ($1, $2, $3, $4, $5, $6, $7) on conflict (account_id, use) do update set mode = excluded.mode, template_id = excluded.template_id, vals = excluded.vals, fallback = excluded.fallback, updated_at = now()`, [c.agency.id, c.account.id, use, DEF[use]!.pick ? 'Off' : mode, t?.id || null, JSON.stringify(vals), back]);
      await audit(q, r, c.me, 'Changed a WhatsApp notice', DEF[use]!.name, { agency: c.agency.id, account: c.account.id }); return {};
    });
  });
  /** Sends the suggested text to WhatsApp for approval and chooses it for this notice. */
  app.post(P + '/uses/:use/template', async r => {
    const c = await account(r, 'admin'), b = r.body as any, use = (r.params as any).use; if (!isUse(use)) return fail(404, 'Not found'); await limit('mt-template:' + c.account.id, 20, 60);
    if (use === 'login') return await codeTemplate(c, r, b); const words = text(b?.text, 'the text', 1024, 5, 'text').replace(/\n{3,}/g, '\n\n'), lang = oneOf(b.lang || 'en', LANGS, 'a language'), { keys, text: body } = numbered(words), d = DEF[use]!; if (/^\s*\{\{|\}\}\s*$/.test(body)) fail(400, 'WhatsApp does not allow a text that begins or ends with a value. Add a word before or after it.', 'text'); if (/\}\}\s*\{\{/.test(body)) fail(400, 'WhatsApp does not allow two values next to each other. Put a word between them.', 'text');
    const x = await tx(c.scope, async q => { const { c: ch, token } = await waToken(q).catch(() => fail(409, 'WhatsApp is not connected')); let name = 'notice_' + use; for (let i = 2; await q.one('select 1 from wa_templates where name = $1 and lang = $2', [name, lang]); i++) name = `notice_${use}_${i}`; return { waba: ch.config.waba as string, token, name } });
    const parts = [{ type: 'BODY', text: body, ...(keys.length ? { example: { body_text: [keys.map(k => VARS[k]![1])] } } : {}) }], a = await graph(x.token, `${x.waba}/message_templates`, { json: { name: x.name, language: lang, category: d.kind, components: parts } }).catch(e => fail(409, e instanceof MetaError ? e.message : 'Meta did not answer in time'));
    return await tx(c.scope, async q => {
      const vals = Object.fromEntries(keys.map((k, i) => [`body.${i + 1}`, `{{${k}}}`])), t = (await q.one(`insert into wa_templates (agency_id, account_id, ext_id, name, lang, kind, parts, fills, status, sent_at, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), $10) returning id, status`, [c.agency.id, c.account.id, String(a.id || '') || null, x.name, lang, ['UTILITY', 'MARKETING'].includes(a.category) ? a.category : d.kind, JSON.stringify(parts), JSON.stringify(vals), String(a.status || 'PENDING').toUpperCase(), c.me.id]))!;
      await q.all(`insert into mt_uses (agency_id, account_id, use, template_id, vals, fallback) values ($1, $2, $3, $4, $5, $6) on conflict (account_id, use) do update set template_id = excluded.template_id, vals = excluded.vals, updated_at = now()`, [c.agency.id, c.account.id, use, t.id, JSON.stringify(vals), d.first]); await audit(q, r, c.me, 'Sent a template to WhatsApp', x.name, { agency: c.agency.id, account: c.account.id }); return { id: t.id, status: t.status };
    });
  });
}
