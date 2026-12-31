// What all parts of WhatsApp, Messenger and Instagram have in common: the connections, who somebody is there, and whether they may be written to.
import { open } from '../crypto.ts';
import { appKeys } from '../connections.ts';
import type { Q } from '../db.ts';
import { channel, clean, personFor, secret, type At, type Channel } from '../talk.ts';
import { e164, spellings } from '../twilio.ts';
import { MetaError } from './graph.ts';

export type Net = 'WhatsApp' | 'Facebook' | 'Instagram' | 'TikTok';
export const NETS: readonly Net[] = ['WhatsApp', 'Facebook', 'Instagram', 'TikTok'];
export const isNet = (s: unknown): s is Net => NETS.includes(s as Net);
/** As people know it: messages from a Facebook page are called Messenger. */
export const NAMES: Record<Net, string> = { WhatsApp: 'WhatsApp', Facebook: 'Messenger', Instagram: 'Instagram', TikTok: 'TikTok' };
export const kindOf = (n: Net) => n === 'WhatsApp' ? 'whatsapp' : n === 'TikTok' ? 'tiktok' : 'meta', offOf = (n: Net) => n === 'WhatsApp' ? 'no_wa' : 'no_dm';
/** config of a whatsapp channel: { waba, name, dial, payer?, app_id }; secret: { token, app_secret? (own keys) }.
 *  config of a meta channel: { pages: [{ id, name, ig, ig_name, on, comments, leads }] }; secret: { token, pages: { [page]: token } }. */
export type Page = { id: string; name: string; ig: string | null; ig_name: string | null; on: boolean };
export type Way = { id?: string; ours: string; theirs: string; phone: string | null; until: Date | null; in_at: Date | null; no_ads: boolean };

/** The key with which Meta signs what it sends to this channel. */
export async function signKey(q: Q, c: Channel & { app: string | null }): Promise<string | null> { const s = secret(c); if (s.app_secret) return s.app_secret; if (!c.app) return null; const k = await q.one('select id, secret_enc from app_keys where id = $1', [c.app]); return k ? open(k.secret_enc, 'app:' + k.id) : null }
export const metaKeys = (q: Q) => appKeys(q, 'facebook');
export async function pageToken(q: Q, net: Net, ours: string): Promise<{ page: Page; token: string }> {
  const c = await channel(q, 'meta'), p = (c?.config.pages as Page[] | undefined)?.find(x => x.on && (net === 'Facebook' ? x.id === ours : x.ig === ours)), token = c && p && secret(c).pages?.[p.id]; if (!c || !p || !token) throw new MetaError(net === 'Facebook' ? 'This Facebook page is not connected any more' : 'This Instagram account is not connected any more'); return { page: p, token };
}
export async function waToken(q: Q): Promise<{ c: Channel; token: string }> { const c = await channel(q, 'whatsapp'); if (!c) throw new MetaError('WhatsApp is not connected'); return { c, token: secret(c).token } }

/** Finds who wrote, or makes a contact. A person can be known by the ID, by the phone number, or both; the first message that tells us both joins them. */
export async function whoWrote(q: Q, at: At, net: Net, o: { ours: string; theirs: string; phone?: string | null; username?: string | null; name?: string | null; source?: string }): Promise<{ id: string; contact: string; fresh: boolean }> {
  await q.all('select pg_advisory_xact_lock(hashtext($1))', [`outside:${at.account}:${net}:${o.phone || o.theirs}`]);
  const phone = o.phone || null, l = await q.all(`select o.id, o.contact_id, o.theirs, o.ours, c.deleted_at from net_people o join contacts c on c.id = o.contact_id where o.channel = $1 and (o.theirs = $2 or ($3::text is not null and (o.phone = $3 or o.theirs = $3))) order by c.deleted_at is null desc, o.ours = $4 desc, o.in_at desc nulls last`, [net, o.theirs, phone, o.ours]), here = l.find(x => x.ours === o.ours && !x.deleted_at);
  if (here) { await q.all('update net_people set theirs = case when not exists (select 1 from net_people z where z.channel = $6 and z.ours = $7 and z.theirs = $2 and z.id <> $1) then $2 else theirs end, phone = coalesce($3, phone), username = coalesce($4, username), name = coalesce($5, name) where id = $1', [here.id, o.theirs, phone, o.username || null, o.name || null, net, o.ours]); if (phone) await q.all(`update contacts set phone = $2, updated_at = now() where id = $1 and phone is null`, [here.contact_id, phone]); return { id: here.id, contact: here.contact_id, fresh: false } }
  const other = l.find(x => !x.deleted_at)?.contact_id as string | undefined, name = clean(o.name || (o.username ? '@' + o.username : ''), 160).trim(); let contact = other, fresh = false;
  if (!contact && phone) {
    // The full number wins. After that, people whose number was typed without the country code are known too.
    const has = (dial: string) => q.one(`select id from contacts where deleted_at is null and regexp_replace(phone, '\\D', '', 'g') = any($1) limit 1`, [spellings(phone, dial)]); let dial = '', before = await has('');
    if (!before && (dial = (await q.one(`select config->>'dial' as d from channels where config->>'dial' <> '' order by kind = $1 desc limit 1`, [kindOf(net)]))?.d || '')) before = await has(dial);
    fresh = !before; contact = (await personFor(q, at, { phone, dial, name, source: o.source || NAMES[net] }))! }
  if (!contact) { fresh = true; contact = (await q.one('insert into contacts (agency_id, account_id, name, source) values ($1, $2, $3, $4) returning id', [at.agency, at.account, name || `${NAMES[net]} ${o.theirs.slice(-4)}`, o.source || NAMES[net]]))!.id as string }
  const r = (await q.one(`insert into net_people (agency_id, account_id, contact_id, channel, ours, theirs, phone, username, name) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (account_id, channel, ours, theirs) do update set contact_id = excluded.contact_id, phone = coalesce(excluded.phone, net_people.phone) returning id`, [at.agency, at.account, contact, net, o.ours, o.theirs, phone, o.username || null, o.name || null]))!; return { id: r.id, contact, fresh };
}
export const wroteNow = (q: Q, id: string, at = new Date(), hours = 24) => q.all(`update net_people set in_at = greatest(in_at, $2), until = greatest(until, $2 + $3 * interval '1 hour') where id = $1`, [id, at, hours]);

/** How this person can be reached on one of these channels: the number, page or account they last wrote to. For WhatsApp a phone number is enough. */
export async function wayTo(q: Q, contact: string, net: Net, ours?: string | null): Promise<Way | { why: string }> {
  const k = await q.one('select phone, no_wa, no_dm, deleted_at from contacts where id = $1', [contact]); if (!k || k.deleted_at) return { why: 'This contact was deleted' }; if (k[offOf(net)]) return { why: `This person does not want messages on ${NAMES[net]}` };
  const c = await channel(q, kindOf(net)); if (!c) return { why: `${NAMES[net]} is not connected` };
  const l = await q.all<Way>('select id, ours, theirs, phone, until, in_at, no_ads from net_people where contact_id = $1 and channel = $2 order by ours is not distinct from $3 desc, in_at desc nulls last', [contact, net, ours || null]);
  if (net === 'TikTok') return l.find(x => x.ours === c.config.business) || { why: 'This person has never written to you on TikTok. Only they can start.' };
  if (net !== 'WhatsApp') { const on = new Set((c.config.pages as Page[]).filter(p => p.on).map(p => net === 'Facebook' ? p.id : p.ig)), w = l.find(x => on.has(x.ours)); return w || { why: `This person has never written to you on ${NAMES[net]}. Only they can start.` } }
  const nums = await q.all('select ext_id from wa_numbers order by ext_id is not distinct from $1 desc, is_main desc, created_at', [ours || null]); if (!nums.length) return { why: 'WhatsApp is not connected' }; const w = l.find(x => nums.some(n => n.ext_id === x.ours) && (!ours || x.ours === ours)); if (w) return w;
  const phone = k.phone ? e164(k.phone, c.config.dial) : null, near = l[0]; if (!phone && !near) return { why: 'This contact has no full phone number' }; return { ours: nums[0]!.ext_id, theirs: near?.theirs || phone!, phone: phone || near?.phone || null, until: null, in_at: null, no_ads: !!near?.no_ads };
}
/** Free: any message may go out. human: a person of the team may still answer for seven days on Messenger and Instagram. */
export const freeNow = (w: Pick<Way, 'until'>) => !!w.until && +w.until > Date.now();
export const humanNow = (net: Net, w: Pick<Way, 'in_at'>) => net !== 'WhatsApp' && net !== 'TikTok' && !!w.in_at && +w.in_at + 7 * 86400_000 > Date.now();
export const CLOSED: Record<Net, string> = { WhatsApp: 'More than 24 hours have passed since this person wrote. WhatsApp only allows an approved template now.', Facebook: 'More than 24 hours have passed since this person wrote. Messenger does not allow this message any more.', Instagram: 'More than 24 hours have passed since this person wrote. Instagram does not allow this message any more.', TikTok: 'More than 48 hours have passed since this person wrote. TikTok does not allow this message any more.' };
