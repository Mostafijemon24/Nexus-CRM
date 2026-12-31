// Health data: what has to be asked before something is shown, sent or handed to another company. The choices are in lw_set, the SQL function lw_hipaa() reads them.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { tx, type Q } from '../db.ts';
import { urlFor } from '../config.ts';
import { agencyHost } from '../http.ts';
import { SERVICES } from '../connections.ts';
import { t } from '../words.ts';

export type Hipaa = { on: true; forced?: boolean; two: boolean; idle: number; cover: boolean; exports: 'admins' | 'agency' | 'nobody'; per_day: number; baa: 'block' | 'warn'; emergency: boolean; review: number };
/** null: this account does not keep health data. */
export const hipaaOf = async (q: Q, account: string): Promise<Hipaa | null> => (await q.one('select lw_hipaa($1) as h', [account]))!.h;

/** Companies that get data, by the name in lw_baa. */
export const PROVIDERS: Record<string, { name: string; gets: string }> = {
  hosting: { name: 'Hosting', gets: 'The server with the whole database. Encrypted data counts too.' }, storage: { name: 'Backup storage', gets: 'Copies of the database, encrypted.' }, twilio: { name: 'Twilio', gets: 'Phone numbers, texts, calls and recordings.' }, telnyx: { name: 'Telnyx', gets: 'Phone numbers, texts, calls and recordings.' }, plivo: { name: 'Plivo', gets: 'Phone numbers, texts, calls and recordings.' }, vonage: { name: 'Vonage', gets: 'Phone numbers, texts, calls and recordings.' }, mail: { name: 'Mailbox', gets: 'Emails to and from patients.' }, sysmail: { name: 'Mail server of the program', gets: 'Booking emails and news for the team.' },
  m2_lob: { name: 'Lob', gets: 'Names, postal addresses and the text of letters.' }, ai: { name: 'Anthropic (AI)', gets: 'Conversations, calls and what the AI reads.' }, google: { name: 'Google', gets: 'Calendars and what other Google services get.' }, microsoft: { name: 'Microsoft', gets: 'Calendars, and results for Microsoft Advertising.' }, meta: { name: 'Meta', gets: 'WhatsApp, Facebook and Instagram messages.' }, slack: { name: 'Slack', gets: 'News for the team.' }, webhook: { name: 'Webhooks and other programs', gets: 'What automations and the API send to other programs.' },
};
const MAP: [RegExp, string][] = [[/^(google|gr_(business|googleads|adstoken|search|places|youtube)|ax_gdata|mz_sheets|gemini)/, 'google'], [/^(outlook|gr_ms|gr_microsoft)/, 'microsoft'], [/^(meta|gr_(facebook|metaads|threads)|whatsapp|facebook|instagram)/, 'meta'], [/^twilio/, 'twilio'], [/^(phone-)?telnyx/, 'telnyx'], [/^(phone-)?plivo/, 'plivo'], [/^(phone-)?vonage/, 'vonage'], [/^agency-mail/, 'sysmail'], [/^email$/, 'mail']];
export const providerOf = (kind: string) => MAP.find(([r]) => r.test(kind))?.[1] || kind;
export const nameOf = (p: string) => PROVIDERS[p]?.name || SERVICES[p]?.name || p;
/** Why this company may not get data of the account, or null. always: also when the account chose only to be warned. */
export async function barred(q: Q, account: string, provider: string, always = false): Promise<string | null> {
  const h = await hipaaOf(q, account); if (!h || (h.baa !== 'block' && !always)) return null; return (await q.one('select lw_agreed($1, $2) as ok', [account, provider]))!.ok ? null : `No signed agreement with ${nameOf(provider)} is written down, so it gets no data`;
}
/** The phone company that carries a text or a call: the one of the number it goes out from. */
const lineOf = async (q: Q, m: any): Promise<string> => (await q.one(`select c.company from channels c where c.account_id = $1 and (c.kind = 'twilio' or c.kind like 'phone-%') order by exists (select 1 from numbers n where n.channel_id = c.id and n.phone = $2) desc, c.kind = 'twilio' desc limit 1`, [m.account_id, m.ours || '']))?.company || 'twilio';
const CHANNEL: Record<string, string> = { SMS: 'twilio', Call: 'twilio', Email: 'mail', WhatsApp: 'meta', Facebook: 'meta', Instagram: 'meta', TikTok: 'ax_tiktok' };
/** For a message to a customer that is about to leave. cover: this is sent in place of what was written, and the text itself waits behind the login. */
export async function healthGate(q: Q, m: any): Promise<{ stop?: string; cover?: { subject: string; body: string } }> {
  const h = await hipaaOf(q, m.account_id); if (!h) return {}; const p = CHANNEL[m.channel] === 'twilio' ? await lineOf(q, m) : CHANNEL[m.channel], no = p && await barred(q, m.account_id, p); if (no) return { stop: no }; if (!h.cover || m.campaign_id || m.extra?.hide) return {}; // a login code says nothing about health, and without it nobody gets behind the login
  const a = (await q.one(`select a.name, a.profile, g.slug, g.custom_domain, g.domain_ok, (select slug from member_settings s where s.account_id = a.id limit 1) as portal, (select email from contacts where id = $2) as email from accounts a join agencies g on g.id = a.agency_id where a.id = $1`, [m.account_id, m.contact_id]))!, lang = a.profile?.lang || 'en';
  const head = `${t(lang, 'You have a new message from')} ${a.name}`; return { cover: { subject: head, body: a.email ? `${head}. ${t(lang, 'Log in to read it:')} ${urlFor(agencyHost(a as any))}/portal/${a.portal || m.account_id}/messages` : `${head}. ${t(lang, 'Please call us.')}` } };
}

/* ---- Exports ---- */
const EXPORT = /(\.csv|\/(export|copy|csv|download)|\/answers|\/(bulk|backups)\/[^/]+\/file)$/, NOISE = /^(report\/(me|news|labs|limits|notify|mine)|law\/(?!private)|settings|channels|billing|plan|lang|mobile|events$|live$|meta\/(state|setup)|numbers|fields$|team$|help)/;
export const isExport = (r: FastifyRequest) => { const p = r.url.split('?')[0]!; return (r.method === 'GET' && EXPORT.test(p)) || (r.method === 'POST' && /\/bulk$/.test(p) && (r.body as any)?.kind === 'export') || (r.method === 'POST' && /\/backups$/.test(p)) };
type Seen = { agency: string; account: string; user: string | null; who: string; reason: string | null; export: boolean };
/** Called by account() when the account keeps health data: remembers who asks, so that it is written down before the answer leaves. */
export const watch = (r: FastifyRequest, s: Seen) => { (r as any).lw = s };
/** Why this export is not allowed, or null. */
export async function mayExport(q: Q, h: Hipaa, account: string, user: string, admin: boolean, top: boolean): Promise<string | null> {
  if (h.exports === 'nobody') return 'Exports are turned off in this account because it keeps health data'; if (h.exports === 'agency' ? !top : !admin) return h.exports === 'agency' ? 'Only the agency can export data of this account' : 'Only an admin can export data of this account';
  return (await q.one(`select coalesce(sum(n), 0)::int as n from lw_views where account_id = $1 and user_id = $2 and what = 'Exported' and at > now() - interval '24 hours'`, [account, user]))!.n >= h.per_day ? `Each person can export ${h.per_day} times in 24 hours here. Try again tomorrow.` : null;
}
const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** For ways in that are no screen, such as the AI connector: written down when the account keeps health data. */
export const wrote = (x: { agency: string; account: string; who: string; did: string; path: string; contact?: unknown; ip?: string }) => tx({ scope: 'account', agency: x.agency, account: x.account }, async q => { const c = ID.test(String(x.contact || '')) && String(x.contact).length === 36 ? String(x.contact) : null; if (await hipaaOf(q, x.account)) await q.all('select lw_seen($1, $2, null, $3, $4, $5, $6, $7, null, $8)', [x.agency, x.account, x.who, x.did, x.path, c, c, x.ip || null]) });
/** Before an answer leaves: who saw what. When it cannot be written down, nothing is shown. */
export async function seen(r: FastifyRequest, p: FastifyReply, body: any) {
  let s = (r as any).lw as Seen | undefined, path = r.url.split('?')[0]!; const key = (r as any).key, up = !s && /^\/api\/agency\/compliance\/(person\/([^/]+)\/([^/]+)|export\/([^/]+))$/.exec(path); if (p.statusCode >= 400 || (!s && !key && !up)) return body;
  if (key && !s && await tx({ scope: 'system' }, q => hipaaOf(q, key.account_id))) s = { agency: key.agency_id, account: key.account_id, user: null, who: 'API: ' + (key.name || String(key.id).slice(0, 8)), reason: null, export: false };
  if (up) { const acc = up[2] || up[4]!; if (ID.test(acc) && (r as any).lwMe && await tx({ scope: 'system' }, q => hipaaOf(q, acc))) s = { ...(r as any).lwMe, account: acc, reason: null, export: true } } if (!s) return body;
  const short = path.replace(/^\/api\/(accounts\/[^/]+|v1|agency)\/?/, ''); if (NOISE.test(short) && !s.export) return body; const ref = short.match(new RegExp(ID.source, 'gi'))?.at(-1) || null, contact = up ? up[3] || null : /^contacts\/([0-9a-f-]{36})/i.exec(short)?.[1] || /\/(?:person|contacts|law\/private)\/([0-9a-f-]{36})/i.exec('/' + short)?.[1] || null;
  const did = s.export ? 'Exported' : r.method === 'GET' ? ref ? 'Viewed' : 'Listed' : 'Changed'; await tx({ scope: 'account', agency: s.agency, account: s.account }, q => q.all('select lw_seen($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [s!.agency, s!.account, s!.user, s!.who, did, short.replace(new RegExp(ID.source, 'gi'), '…').slice(0, 200), ref, contact, s!.reason, r.ip])); return body;
}
