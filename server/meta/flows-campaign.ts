// WhatsApp campaigns: who can be reached and why others cannot, the daily limit, the pace, and what became of the messages.
import { tx, type Q } from '../db.ts';
import { audience } from '../flows.ts';
import { homeOf, type At } from '../fill.ts';
import { fail } from '../http.ts';
import { channel } from '../talk.ts';
import { e164 } from '../twilio.ts';
import { DAYS, waGate } from '../meta-wa/gate.ts';
import { queueTemplate, varsOf, wordsOf } from './out.ts';

/** How many different people may get a message in 24 hours although they did not write first (Messaging limits, in the words Meta sends them). */
const LIMIT: Record<string, number> = { TIER_50: 50, TIER_250: 250, TIER_1K: 1000, TIER_2K: 2000, TIER_10K: 10_000, TIER_15K: 15_000, TIER_100K: 100_000, TIER_UNLIMITED: Infinity, TIER_NO_ACCESS: 0 };
/** A new business starts with 250, so this is assumed as long as Meta has not told the limit. */
export const limitOf = (tier: string | null | undefined) => LIMIT[String(tier || '').toUpperCase()] ?? 250;
/** Meta did not want to deliver these to keep people from getting too much advertising. Nothing is wrong with them. */
export const HELD = ['131049', '130472', '131066'];
const HELD_SQL = `('${HELD.join("', '")}')`;
/** A tenth of the limit stays free for reminders and for messages of the team. */
const FREE = 0.9;
export async function dayOf(q: Q): Promise<{ limit: number | null; known: boolean; used: number; left: number; again: Date | null }> {
  // All numbers of a business share one limit.
  const nums = await q.all('select tier from wa_numbers'), known = nums.some(n => n.tier && String(n.tier).toUpperCase() !== 'TIER_NOT_SET'), limit = Math.max(0, ...nums.filter(n => !known || (n.tier && String(n.tier).toUpperCase() !== 'TIER_NOT_SET')).map(n => limitOf(n.tier)));
  const u = (await q.one(`select count(distinct m.contact_id)::int as n, min(m.at) + interval '24 hours 1 minute' as again from messages m where m.channel = 'WhatsApp' and m.is_out and m.at > now() - interval '24 hours' and m.status in ('Waiting', 'Sending', 'Sent', 'Delivered') and m.extra ? 'template' and not exists (select 1 from messages i where i.contact_id = m.contact_id and i.channel = 'WhatsApp' and not i.is_out and i.at between m.at - interval '24 hours' and m.at)`))!;
  return { limit: Number.isFinite(limit) ? limit : null, known, used: u.n, left: Number.isFinite(limit) ? Math.max(0, Math.floor(limit * FREE) - u.n) : Infinity, again: u.again };
}

/* +1 is not only the United States. These area codes belong to Canada and the Caribbean. */
const NOT_US = new Set('204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 403 416 418 428 431 437 438 450 460 468 474 506 514 519 548 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905 942 242 246 264 268 284 345 441 473 649 658 664 721 758 767 784 809 829 849 868 869 876'.split(' '));
/** WhatsApp delivers no marketing templates to numbers of the United States (Per-user marketing template message limits). */
export const inUS = (phone: string | null | undefined) => { const m = /^\+?1(\d{3})\d{7}$/.exec(String(phone || '')); return !!m && !NOT_US.has(m[1]!) };
export const WHY = { off: 'Wants no WhatsApp messages', ads: 'Has turned off marketing messages in WhatsApp', phone: 'No full phone number', twice: 'Has the same number as another contact', us: 'WhatsApp delivers no marketing messages to numbers in the United States', agree: 'Has not agreed to WhatsApp messages', news: 'Chose not to get news on WhatsApp' } as const;
export type Reach = { ok: string[]; out: { id: string; name: string; why: string }[] };
/** Goes through the chosen people. Who has agreed: they said yes to WhatsApp messages (kept with the proof), or they wrote to us there themselves. */
export async function reach(q: Q, a: any, o: { marketing: boolean; only?: string }): Promise<Reach> {
  const c = await channel(q, 'whatsapp'), dial = c?.config.dial || '', ids = o.only ? [o.only] : await audience(q, a), r: Reach = { ok: [], out: [] }, seen = new Set<string>();
  const l = await q.all(`select c.id, c.name, c.phone, c.no_wa, p.phone as wa, p.theirs, coalesce(p.no_ads, false) as no_ads, p.in_at, coalesce(w.news_wa, true) as news, y.given
    from unnest($1::uuid[]) with ordinality as u(id, n) join contacts c on c.id = u.id left join rp_wishes w on w.contact_id = c.id
    left join lateral (select max(x.phone) as phone, (array_agg(x.theirs order by x.in_at desc nulls last))[1] as theirs, bool_or(x.no_ads) as no_ads, max(x.in_at) as in_at from net_people x where x.contact_id = c.id and x.channel = 'WhatsApp') p on true
    left join lateral (select x.given from rp_consents x where x.contact_id = c.id and x.what = 'WhatsApp' order by x.at desc, x.id limit 1) y on true where c.deleted_at is null order by u.n`, [ids]);
  for (const k of l) {
    const phone = k.wa || (k.phone ? e164(k.phone, dial) : null), key = phone || k.theirs, why = k.no_wa ? WHY.off : !key ? WHY.phone : seen.has(key) ? WHY.twice : o.marketing && k.no_ads ? WHY.ads : o.marketing && !k.news ? WHY.news : o.marketing && inUS(phone) ? WHY.us : a?.agreed !== false && !k.given && !k.in_at ? WHY.agree : null;
    if (why) r.out.push({ id: k.id, name: k.name, why }); else { seen.add(key); r.ok.push(k.id) }
  } return r;
}
const templates = async (q: Q, c: any) => { const ids = [c.template_id, c.template_b].filter(Boolean), l = ids.length ? await q.all('select * from wa_templates where id = any($1::uuid[])', [ids]) : []; return { a: l.find(t => t.id === c.template_id), b: c.template_b ? l.find(t => t.id === c.template_b) : null } };
export async function waReach(q: Q, c: any): Promise<Reach> { const t = await templates(q, c); return await reach(q, c.audience, { marketing: t.a?.kind !== 'UTILITY' || (!!t.b && t.b.kind !== 'UTILITY') }) }
/** Writes down who gets it, and also who cannot, with the reason. */
export async function waFill(q: Q, at: At, c: any): Promise<number> {
  const r = await waReach(q, c), put = (l: unknown[], w: string, from: number) => q.all(`insert into campaign_people (agency_id, account_id, campaign_id, contact_id, n, status, reason) select $1, $2, $3, (x->>'id')::uuid, $5 + o, $6, x->>'why' from jsonb_array_elements($4::jsonb) with ordinality as u(x, o) on conflict do nothing`, [at.agency, at.account, c.id, JSON.stringify(l), from, w]);
  if (r.ok.length) { await put(r.ok.map(id => ({ id })), 'Waiting', 0); await put(r.out.map(({ id, why }) => ({ id, why })), 'Skipped', r.ok.length) } return r.ok.length;
}
const STATE: Record<string, string> = { DRAFT: 'WhatsApp has not approved this template yet', PENDING: 'WhatsApp has not approved this template yet', REJECTED: 'WhatsApp has refused this template', PAUSED: 'WhatsApp has paused this template because of low quality', DISABLED: 'WhatsApp has turned this template off because of low quality' };
/** The gate of the queue decides about low quality. It is asked before, so that a held back campaign does not pile up messages that would all go out in one moment later. */
const LOW = { wait: `The quality of this WhatsApp number is low, so campaigns are held back. It goes on by itself when the quality is better, for up to ${DAYS} days.`, stop: `The quality of this WhatsApp number has been low for more than ${DAYS} days, so the campaign was paused. Look at the quality of the number before you go on.` };
export type Held = keyof typeof LOW | null;
/** The number that sends, and whether the protection of its quality stops campaigns now. */
async function sender(q: Q, c: any) { const ch = await channel(q, 'whatsapp'), n = ch && await q.one('select ext_id from wa_numbers order by ext_id is not distinct from $1 desc, is_main desc, created_at limit 1', [c.wa_number || null]); const g = n && await waGate(q, { contact_id: NOBODY, ours: n.ext_id, bulk: true }); return { ch, n, low: (g ? g.wait ? 'wait' : 'stop' : null) as Held, again: g?.wait } }
const NOBODY = '00000000-0000-0000-0000-000000000000';
/** For the page: whether low quality holds this campaign back, in words. */
export const waHeld = async (q: Q, c: any) => { const { low } = await sender(q, c); return low && LOW[low] };
/** Everything that has to be right before it starts. */
export async function waReady(q: Q, c: any) {
  const { n, low } = await sender(q, c); if (!n) fail(409, 'Connect WhatsApp first'); if (low === 'stop') fail(409, LOW.stop); const t = await templates(q, c); if (!t.a) fail(400, 'Choose a template first', 'template_id'); if (c.template_b && !t.b) fail(400, 'Choose the second template', 'template_b');
  for (const [k, x] of [['a', t.a], ['b', t.b]] as const) { if (!x) continue; if (x.status !== 'APPROVED') fail(409, STATE[x.status] || STATE.DRAFT!); if (x.kind === 'AUTHENTICATION') fail(400, 'Templates for codes cannot be used in a campaign', 'template_id'); const v = varsOf(x.parts).find(v => !String(c.vals?.[k]?.[v.key] ?? x.fills?.[v.key] ?? '').trim()); if (v) fail(400, 'Fill in every value of the template', `${k}:${v.key}`); const h = x.parts.find((p: any) => String(p.type).toUpperCase() === 'HEADER'); if (h && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(h.format).toUpperCase()) && !x.asset_id) fail(409, 'Choose the picture of this template first') }
}
/** One portion. Called by the campaign worker with the row locked. */
export async function waPart(q: Q, at: At, c: any, p: { gap: number; n: number }): Promise<number> {
  const stop = (why: string) => q.all(`update campaigns set status = 'Paused', error = $2, note = null where id = $1`, [c.id, why]), rest = (when: Date, note: string) => q.all('update campaigns set next_at = $2, note = $3 where id = $1', [c.id, when, note]);
  const { ch, n, low, again } = await sender(q, c); if (!ch || !n) { await stop('WhatsApp is not connected'); return 0 } if (low === 'stop') { await stop(LOW.stop); return 0 } if (low) { await rest(again!, LOW.wait); return 0 }
  const t = await templates(q, c); for (const x of [t.a, c.template_b ? t.b : t.a]) if (x?.status !== 'APPROVED') { await stop(x ? STATE[x.status] || STATE.DRAFT! : 'The template of this campaign is gone'); return 0 }
  const bad = (await q.one(`select count(*)::int n, count(*) filter (where status = 'Failed')::int f from (select status from messages where campaign_id = $1 and status not in ('Waiting', 'Sending') and coalesce(error_code, '') not in ${HELD_SQL} order by at desc limit 20) x`, [c.id]))!; if (bad.n >= 20 && bad.f >= 16 && !c.audience.anyway) { await stop('Most of the last messages were not delivered. Look at them before you go on.'); return 0 }
  const d = await dayOf(q); if (d.left < 1) { await rest(new Date(Math.max(Date.now() + 15 * 60_000, +(d.again || 0))), 'The daily limit of WhatsApp is reached. The campaign goes on by itself.'); return 0 }
  const people = await q.all(`select p.id, p.contact_id, p.n from campaign_people p where p.campaign_id = $1 and p.status = 'Waiting' order by p.n limit $2 for update of p`, [c.id, Math.min(p.n, d.left)]), h = await homeOf(q, at), marketing = { a: t.a!.kind !== 'UTILITY', b: t.b ? t.b.kind !== 'UTILITY' : false };
  for (const k of people) {
    const v = t.b ? k.n % 2 ? 'a' as const : 'b' as const : 'a' as const, now = await reach(q, c.audience, { marketing: marketing[v], only: k.contact_id }), no = now.out[0]?.why || (now.ok.length ? null : 'This contact was deleted');
    const r = no ? { why: no } : await queueTemplate(q, at, { contact: k.contact_id, template: t[v]!.id, values: c.vals?.[v] || {}, ours: null, prefer: n.ext_id, auto: 'Campaign', campaign_id: c.id, bulk: true, quiet: true, variant: t.b ? v.toUpperCase() : null, home: h });
    await q.all('update campaign_people set status = $2, reason = $3 where id = $1', [k.id, 'why' in r ? 'Skipped' : 'Sent', 'why' in r ? r.why : null]);
  }
  const left = !!await q.one(`select 1 from campaign_people where campaign_id = $1 and status = 'Waiting' limit 1`, [c.id]);
  await q.all(`update campaigns set next_at = now() + $2 * interval '1 second', note = null, status = case when $3 then status else 'Done' end, done_at = case when $3 then null else now() end where id = $1`, [c.id, p.gap, left]); return people.length;
}
/** What the page of the campaign shows on top of the usual numbers. */
export async function waResults(q: Q, i: string) {
  const one = async (s: string) => (await q.one(s, [i]))!, IN = `b.campaign_id = $1 and a.contact_id = b.contact_id and a.channel = 'WhatsApp' and not a.is_out and a.at between b.at and b.at + interval '7 days'`;
  return {
    ...await one(`select count(*) filter (where status in ('Sent', 'Delivered'))::int as went, count(*) filter (where status = 'Delivered')::int as delivered, count(opened_at)::int as seen, count(*) filter (where status = 'Failed' and error_code in ${HELD_SQL})::int as held, count(*) filter (where status in ('Waiting', 'Sending'))::int as line from messages where campaign_id = $1`),
    answered: (await one(`select count(distinct a.contact_id)::int as n from messages a, messages b where ${IN}`)).n,
    taps: await q.all(`select coalesce(a.extra->'tap'->>'title', a.body) as title, b.variant, count(distinct a.contact_id)::int as people from messages a, messages b where ${IN} and a.extra ? 'tap' and coalesce(a.extra->'tap'->>'title', a.body) in (select z->>'title' from jsonb_array_elements(coalesce(b.extra->'buttons', '[]')) z) group by 1, 2 order by 3 desc limit 20`, [i]),
    out: (await one(`select count(distinct b.contact_id)::int as n from messages b where b.campaign_id = $1 and (b.error_code = '131050' or exists (select 1 from rp_consents x where x.contact_id = b.contact_id and x.what = 'WhatsApp' and not x.given and x.at between b.at and b.at + interval '7 days'))`)).n,
    fails: await q.all(`select coalesce(error, 'Unknown problem') as why, count(*)::int as n from messages where campaign_id = $1 and status = 'Failed' and coalesce(error_code, '') not in ${HELD_SQL} group by 1 order by 2 desc limit 20`, [i]),
    parts: await q.all(`select b.variant, count(*) filter (where b.status in ('Sent', 'Delivered'))::int as sent, count(*) filter (where b.status = 'Delivered')::int as delivered, count(b.opened_at)::int as seen, count(distinct a.contact_id)::int as answered from messages b left join lateral (select a.contact_id from messages a where ${IN.replace('b.campaign_id = $1 and ', '')} limit 1) a on true where b.campaign_id = $1 and b.variant is not null group by 1 order by 1`, [i]),
    day: await dayOf(q),
  };
}
/** For the forms of campaigns, bulk actions and sequences: what can be sent. */
export async function waChoices(q: Q) {
  const ch = await channel(q, 'whatsapp'); if (!ch) return { on: false, numbers: [], templates: [] };
  return { on: true, numbers: await q.all('select ext_id as id, phone, name, quality, is_main from wa_numbers order by is_main desc, created_at'), templates: (await q.all('select id, name, lang, kind, status, parts, fills, asset_id from wa_templates order by status = $1 desc, lower(name), lang limit 500', ['APPROVED'])).map(t => ({ id: t.id, name: t.name, lang: t.lang, kind: t.kind, status: t.status, text: wordsOf(t.parts, {}), vars: varsOf(t.parts), fills: t.fills, asset: t.asset_id, media: ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(t.parts.find((p: any) => String(p.type).toUpperCase() === 'HEADER')?.format || '').toUpperCase()), buttons: (t.parts.find((p: any) => String(p.type).toUpperCase() === 'BUTTONS')?.buttons || []).map((b: any) => ({ title: b.text || b.type, tap: String(b.type).toUpperCase() === 'QUICK_REPLY' })) })) };
}
