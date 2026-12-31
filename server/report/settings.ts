// The choices of an account, and what they mean for every message, call and AI answer. Used by the server and by the background program.
import { waGate } from '../meta-wa/gate.ts';
import { textCheck } from '../law/tele.ts';
import type { Q } from '../db.ts';
import type { Place } from '../registry.ts';

export type Limit = { max: number | null; act: 'stop' | 'tell' };
export const WHAT = ['sms', 'email', 'whatsapp', 'calls', 'ai', 'voice'] as const;
export const NAMES: Record<string, string> = { sms: 'Text messages', email: 'Emails', whatsapp: 'WhatsApp messages', calls: 'Call minutes', ai: 'AI answers and texts', voice: 'AI phone agents' };
export const BASE = {
  limits: { warn: 80, sms: { max: null, act: 'stop' }, email: { max: null, act: 'stop' }, whatsapp: { max: null, act: 'stop' }, calls: { max: null, act: 'stop' }, ai: { max: null, act: 'stop' }, voice: { max: null, act: 'stop' } } as { warn: number } & Record<typeof WHAT[number], Limit>,
  rules: { optin: false, optin_since: null as string | null, proof: true, across: false, words: '', quiet: { on: false, from: '21:00', to: '08:00', sunday: false }, line: '', stop: [] as string[], keep: { messages: 0, recordings: 0, forms: 0, people: 0, deleted: 0 }, idle: 0, cookie: { on: false, text: '', block: true } },
  lang: { langs: [] as string[], own: true, field: '' }, labs: {} as Record<string, boolean>, links: [] as { name: string; url: string }[], off: [] as string[], launch: [] as string[],
};
export type Set_ = typeof BASE;
const deep = (a: any, b: any): any => { if (Array.isArray(a) || !a || typeof a !== 'object') return b === undefined ? a : b; const o = { ...a }; for (const [k, v] of Object.entries(b || {})) o[k] = k in a ? deep(a[k], v) : v; return o };
export const withBase = (doc: any): Set_ => deep(BASE, doc || {});
export const setOf = async (q: Q): Promise<Set_> => withBase((await q.one('select doc from rp_settings limit 1'))?.doc);
export const saveSet = (q: Q, at: Place, part: keyof Set_, v: unknown) => q.all(`insert into rp_settings (agency_id, account_id, doc) values ($1, $2, jsonb_build_object($3::text, $4::jsonb)) on conflict (account_id) do update set doc = rp_settings.doc || excluded.doc, updated_at = now()`, [at.agency, at.account, part, JSON.stringify(v)]);
/** True the first time only. */
export const once = async (q: Q, at: Place, key: string) => !!(await q.one('insert into rp_once (agency_id, account_id, key) values ($1, $2, $3) on conflict do nothing returning id', [at.agency, at.account, key.slice(0, 200)]));

/** What may not go out right now. stop: never. wait: at this time. more: is added to the text. */
export async function gate(q: Q, m: { contact_id: string; channel: string; bulk?: boolean; campaign_id?: string | null; flow_id?: string | null; user_id?: string | null; body?: string | null; id: string; account_id: string; ours?: string | null }): Promise<{ stop?: string; wait?: Date; why?: string; more?: string }> {
  const sms = m.channel === 'SMS', net = !sms && m.channel !== 'Email'; const wa = m.channel === 'WhatsApp'; if (wa && (await q.one(`select rp_over($1, 'whatsapp') as x`, [m.account_id]))!.x) return { stop: 'The limit for WhatsApp messages of this month is reached' }; if (!net && (await q.one('select rp_over($1, $2) as x', [m.account_id, sms ? 'sms' : 'email']))!.x) return { stop: sms ? 'The limit for text messages of this month is reached' : 'The limit for emails of this month is reached' };
  if (wa) { const x = await waGate(q, m); if (x) return x }
  const law = await textCheck(q, m); if (law.stop || law.wait) return law;
  if (!m.campaign_id && !m.flow_id && !m.bulk) return law;
  const s = await setOf(q), news = !!m.campaign_id || !!(m.flow_id && (await q.one('select kind from workflows where id = $1', [m.flow_id]))?.kind === 'emails');
  if (news) {
    const w = await q.one('select * from rp_wishes where contact_id = $1', [m.contact_id]);
    if (w && !(sms ? w.news_sms : wa ? w.news_wa : net ? w.news_dm : w.news_email)) return { stop: 'This person chose not to get news this way' };
    if (w?.often === 'month' && await q.one(`select 1 from messages where contact_id = $1 and id <> $2 and channel = $3 and is_out and campaign_id is distinct from $4 and (campaign_id is not null or flow_id in (select id from workflows where kind = 'emails')) and status in ('Sent', 'Delivered') and at > now() - interval '30 days' limit 1`, [m.contact_id, m.id, m.channel, m.campaign_id || null])) return { stop: 'This person wants news once a month at most' };
    if (!sms && !net && s.rules.optin && await q.one(`select 1 from contacts c where c.id = $1 and c.created_at >= $2::timestamptz and not exists (select 1 from rp_consents x where x.contact_id = c.id and x.what = 'Email' and x.given and x.how = 'Confirmed by email')`, [m.contact_id, s.rules.optin_since || new Date(0)])) return { stop: 'This person has not confirmed the email address yet' };
  }
  const z = s.rules.quiet; if (z.on && !m.user_id) { const o = await q.one<{ t: Date; now: Date }>('select open_until(now(), 0, $1::jsonb, a.timezone) as t, now() as now from accounts a where a.id = $2', [JSON.stringify(openHours(z)), m.account_id]); if (o && +o.t > +o.now) return { wait: o.t } }
  return sms && m.campaign_id && s.rules.line && !/\bstop\b/i.test(m.body || '') && !/\bstop\b/i.test(law.more || '') ? { more: (law.more || '') + '\n' + s.rules.line } : law;
}
/** The hours in which messages may go out, for each day of the week. */
export const openHours = (z: { from: string; to: string; sunday: boolean }) => Object.fromEntries([1, 2, 3, 4, 5, 6, 7].filter(d => !(z.sunday && d === 7)).map(d => [d, z.from > z.to ? [[z.to, z.from]] : [['00:00', z.from], [z.to, '23:59']].filter(([a, b]) => a! < b!)]));

const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|ecosia|baidu|yandex|startpage|brave)\./, SOCIAL: [RegExp, string][] = [[/(^|\.)(facebook|fb)\./, 'Facebook'], [/(^|\.)instagram\./, 'Instagram'], [/(^|\.)(linkedin|lnkd)\./, 'LinkedIn'], [/(^|\.)(tiktok)\./, 'TikTok'], [/(^|\.)(twitter\.com|x\.com|t\.co)$/, 'X'], [/(^|\.)(youtube\.com|youtu\.be)$/, 'YouTube'], [/(^|\.)pinterest\./, 'Pinterest']];
const cap = (s: string) => /^[a-z]/.test(s) ? s[0]!.toUpperCase() + s.slice(1) : s, cut = (s: string | null, n = 120) => s ? s.replace(/[\0-\x1f]/g, '').trim().slice(0, n) || null : null;
/** Reads from an address and the page before it where a visitor came from. */
export function cameFrom(page: unknown, ref: unknown) {
  let u: URL | null = null, r: URL | null = null; try { u = new URL(String(page || '')) } catch {} try { r = new URL(String(ref || '')) } catch {} const g = (k: string) => cut(u?.searchParams.get(k) ?? null), host = r && r.hostname.replace(/^www\./, ''), own = !!u && !!r && r.hostname === u.hostname;
  let source = g('utm_source'), medium = g('utm_medium'), klass = 'Direct'; const social = host && !own ? SOCIAL.find(([x]) => x.test(host))?.[1] : null;
  if (!source) { if (g('gclid') || g('gbraid') || g('wbraid')) { source = 'Google'; medium ??= 'cpc' } else if (g('msclkid')) { source = 'Bing'; medium ??= 'cpc' } else if (social) { source = social; medium ??= 'social' } else if (g('fbclid')) { source = 'Facebook'; medium ??= 'social' } else if (host && !own) { source = SEARCH.test(host) ? cap(host.match(SEARCH)![2]!) : host; medium ??= SEARCH.test(host) ? 'organic' : 'referral' } }
  const m = (medium || '').toLowerCase(); if (/cpc|ppc|paid|display|ads?$|cpm|banner/.test(m)) klass = 'Paid'; else if (/organic|seo/.test(m)) klass = 'Organic'; else if (/mail|newsletter/.test(m)) klass = 'Email'; else if (/social/.test(m) || (source && SOCIAL.some(([, n]) => n.toLowerCase() === source!.toLowerCase()))) klass = 'Social'; else if (source) klass = 'Referral';
  return { source: source ? cap(source) : null, medium, campaign: g('utm_campaign'), term: g('utm_term'), content: g('utm_content'), class: klass, page: u && /^https?:$/.test(u.protocol) ? cut(u.origin + u.pathname, 500) : null };
}
/** Keeps where somebody came from who just sent a form, booked or wrote in the chat. */
export async function saw(q: Q, at: Place, contact: string | null, kind: 'form' | 'booking' | 'chat', page: unknown, ref: unknown) {
  if (!contact) return; const c = cameFrom(page, ref); await q.all('insert into rp_touches (agency_id, account_id, contact_id, kind, source, medium, campaign, term, content, class, page) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)', [at.agency, at.account, contact, kind, c.source, c.medium, c.campaign, c.term, c.content, c.class, c.page]);
}
/** The language for a visitor: the first one of the browser that this account offers, else the usual one. */
export async function tongue(q: Q, r: { headers: any }, usual: string) {
  const s = (await setOf(q)).lang; if (!s.own || !s.langs.length) return usual; const l = [usual, ...s.langs];
  for (const x of String(r.headers['accept-language'] || '').split(',')) { const k = x.trim().slice(0, 2).toLowerCase(); if (l.includes(k)) return k } return usual;
}
