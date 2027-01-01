// Audiences: a group of people at an ad network that follows a filter of the contacts here. Only hashes leave the program, and only of people who may be passed on.
import { randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { connection, type Use } from '../connections.ts';
import { at as here } from '../crud.ts';
import { tx } from '../db.ts';
import { audit, fail, id, isId, limit, maybe, oneOf, text } from '../http.ts';
import { good, OutError } from '../out.ts';
import { GRAPH } from '../meta/graph.ts';
import { pick as people } from '../routes/contacts.ts';
import { atOf, choices, inside, need, say, sorry, SYS, type At } from '../grow/base.ts';
import { team } from '../grow/social.ts';
import { gd, gSeat, li, liAccount, urn } from './net.ts';
import { dialOf, mailFor, maySql, phoneFor, setOfAds } from './who.ts';

const NETS = ['google', 'meta', 'linkedin'] as const; type Net = typeof NETS[number];
type Aud = { id: string; agency_id: string; account_id: string; net: Net; ext_account: string; ext_id: string; name: string; filter: any };
type One = { id?: string; contact: string | null; mail: string; phone: string };
/** The most people in one request. */
const BATCH: Record<Net, number> = { google: 5000, meta: 5000, linkedin: 5000 };

const gUse = async (at: At) => await connection(at, 'ax_gdata') || fail(409, 'Connect Google results and audiences first');
const gAt = async (at: At, acc: string) => { const login = await gSeat(at); return { operatingAccount: { accountType: 'GOOGLE_ADS', accountId: acc }, ...(login && login !== acc ? { loginAccount: { accountType: 'GOOGLE_ADS', accountId: login } } : {}) } };
/** Makes the empty audience at the network. */
async function make(at: At, net: Net, name: string): Promise<{ account: string; ext: string }> {
  if (net === 'google') { const u = await gUse(at), p = await need(at, 'googleads', 'Connect Google Ads first and choose an ad account'), login = await gSeat(at), r = await gd(u, `accountTypes/GOOGLE_ADS/accounts/${p.it.id}/userLists`, { json: { displayName: name, membershipDuration: '46656000s', ingestedUserListInfo: { uploadKeyTypes: ['CONTACT_ID'], contactIdInfo: { dataSourceType: 'DATA_SOURCE_TYPE_FIRST_PARTY' } } }, headers: login && login !== p.it.id ? { 'login-account': `accountTypes/GOOGLE_ADS/accounts/${login}` } : {} }); return { account: p.it.id, ext: String(r.id || String(r.name || '').split('/').pop()) } }
  if (net === 'meta') { const p = await need(at, 'metaads', 'Connect Meta ads first and choose an ad account'), r = good(await p.u.call(`${GRAPH}/${p.it.id}/customaudiences`, { json: { name, subtype: 'CUSTOM', customer_file_source: 'USER_PROVIDED_ONLY' }, ms: 60_000 })); return { account: p.it.id, ext: String(r.id) } }
  const u = await connection(at, 'ax_lipeople') || fail(409, 'Connect LinkedIn audiences first'), a = await liAccount(at, u) || fail(409, 'Choose the ad account of LinkedIn in the ad manager'); return { account: a.id, ext: String((await li(u, 'dmpSegments', { json: { name, sourcePlatform: 'DIRECT_API', account: urn('sponsoredAccount', a.id), type: 'USER', destinations: [{ destination: 'LINKEDIN' }] } })).id) };
}
/** agreed: every one of them has said yes. Only then is that told to Google. */
async function change(at: At, a: Aud, l: One[], add: boolean, agreed: boolean) {
  if (a.net === 'google') { const u = await gUse(at); await gd(u, `audienceMembers:${add ? 'ingest' : 'remove'}`, { json: { destinations: [{ ...await gAt(at, a.ext_account), productDestinationId: a.ext_id }], audienceMembers: l.map(x => ({ userData: { userIdentifiers: [...(x.mail ? [{ emailAddress: x.mail }] : []), ...(x.phone ? [{ phoneNumber: x.phone }] : [])] } })), encoding: 'HEX', ...(add && agreed ? { consent: { adUserData: 'CONSENT_GRANTED', adPersonalization: 'CONSENT_GRANTED' } } : {}), ...(add ? { termsOfService: { customerMatchTermsOfServiceStatus: 'ACCEPTED' } } : {}) } }); return }
  if (a.net === 'meta') { const p = await need(at, 'metaads', 'Connect Meta ads first and choose an ad account'); good(await p.u.call(`${GRAPH}/${a.ext_id}/users`, { method: add ? 'POST' : 'DELETE', json: { ...(add ? { session: { session_id: randomInt(1, 2 ** 47), batch_seq: 1, last_batch_flag: true, estimated_num_total: l.length } } : {}), payload: { schema: ['EMAIL', 'PHONE'], data: l.map(x => [x.mail, x.phone]) } }, ms: 60_000 })); return }
  const u: Use = await connection(at, 'ax_lipeople') || fail(409, 'Connect LinkedIn audiences first'), r = await li(u, `dmpSegments/${a.ext_id}/users`, { method: 'BATCH_CREATE', json: { elements: l.map(x => ({ action: add ? 'ADD' : 'REMOVE', userIds: [{ idType: 'SHA256_EMAIL', idValue: x.mail }] })) } }), bad = (r.elements || []).filter((x: any) => Number(x.status) >= 400); if (bad.length && bad.length === l.length) throw new OutError(String(bad[0].error?.message || 'LinkedIn refused this'), Number(bad[0].status));
}
/** Who should be in it now. People without anything to recognize them by, and those who may not be passed on, are counted. */
async function wanted(at: At, a: Pick<Aud, 'net' | 'filter'>) {
  return await tx(inside(at), async q => { const s = await setOfAds(q), f = people(a.filter, null), dial = await dialOf(q); f.v.push(s.yes_tag); const ok = maySql(s, f.v.length), l = await q.all(`select c.id, c.email, c.phone, (${ok}) as ok from contacts c where ${f.w} order by c.created_at limit 200000`, f.v), in_ = new Map<string, One>(); let no = 0, blank = 0;
    for (const c of l) { if (!c.ok) { no++; continue } const mail = mailFor(a.net, c.email), phone = a.net === 'linkedin' ? '' : phoneFor(a.net, c.phone, dial); if (mail || phone) in_.set(c.id, { contact: c.id, mail, phone }); else blank++ } return { in_, no, blank, share: s.share } });
}
export async function syncAudience(at: At, i: string) {
  // Whoever moves the time works on it. Nobody else does it in the same hour.
  const S = inside(at), a = await tx(S, q => q.one<Aud>(`update ax_audiences set next_at = now() + interval '1 hour' where id = (select id from ax_audiences where id = $1 and is_on and next_at <= now() for update skip locked) returning *`, [i])); if (!a) return;
  try {
    const w = await wanted(at, a), old = (await tx(S, q => q.all(`select id, contact_id as contact, coalesce(mail, '') as mail, coalesce(phone, '') as phone, at < now() - interval '400 days' as stale from ax_members where audience_id = $1`, [i]))) as (One & { stale: boolean })[], stay = new Set<string>(), out: One[] = [];
    for (const m of old) { const n = m.contact ? w.in_.get(m.contact) : undefined; if (n && n.mail === m.mail && n.phone === m.phone && !m.stale) stay.add(m.contact!); else out.push(m) }
    const add = [...w.in_.values()].filter(x => !stay.has(x.contact!)), max = BATCH[a.net], same = (m: One) => { const n = m.contact ? w.in_.get(m.contact) : undefined; return !!n && n.mail === m.mail && n.phone === m.phone }, kept = new Set([...w.in_.values()].flatMap(x => [x.mail, x.phone]).filter(Boolean));
    // An address that somebody else in the group has too must not be taken out.
    for (let k = 0; k < out.length; k += max) { const part = out.slice(k, k + max), go = part.filter(m => !same(m)).map(m => ({ ...m, mail: kept.has(m.mail) ? '' : m.mail, phone: kept.has(m.phone) ? '' : m.phone })).filter(m => m.mail || m.phone); if (go.length) await change(at, a, go, false, false); await tx(S, q => q.all('delete from ax_members where id = any($1::uuid[])', [part.map(m => m.id)])) }
    for (let k = 0; k < add.length; k += max) { const part = add.slice(k, k + max); await change(at, a, part, true, w.share === 'asked'); await tx(S, q => q.all(`insert into ax_members (agency_id, account_id, audience_id, contact_id, mail, phone) select $1, $2, $3, x.contact, nullif(x.mail, ''), nullif(x.phone, '') from jsonb_to_recordset($4::jsonb) as x(contact uuid, mail text, phone text) join contacts c on c.id = x.contact on conflict do nothing`, [at.agency, at.account, i, JSON.stringify(part)])) }
    await tx(S, q => q.all(`update ax_audiences set status = 'Up to date', error = null, people = $2, left_out = $3, synced_at = now(), next_at = now() + interval '6 hours' where id = $1`, [i, w.in_.size, w.no + w.blank]));
  } catch (e) { await tx(S, q => q.all(`update ax_audiences set status = 'Failed', error = $2, next_at = now() + interval '1 hour' where id = $1`, [i, /1870090|terms/i.test(JSON.stringify((e as any)?.body || '')) && a.net === 'meta' ? 'Accept the terms for custom audiences in the Ads Manager of Meta first' : sorry(e)])) }
}
export async function syncAudiences() { for (const x of await tx(SYS, q => q.all('select id, agency_id, account_id from ax_audiences where is_on and next_at <= now() order by next_at limit 20'))) await syncAudience(atOf(x), x.id) }

const B = '/api/accounts/:acc/ads-audiences';
const filterOf = (b: any) => ({ ...(b?.tag ? { tag: String(b.tag).slice(0, 40) } : {}), ...(b?.q ? { q: String(b.q).slice(0, 100) } : {}), ...(isId(b?.owner) || b?.owner === 'none' ? { owner: b.owner } : {}), ...(b?.score !== undefined && b.score !== '' && Number.isFinite(Number(b.score)) ? { score: Math.round(Number(b.score)) } : {}) });
export default async function (app: FastifyInstance) {
  app.get(B, async r => { const c = await team(r); return await tx(c.scope, async q => { const kinds = new Set((await q.all(`select kind from connections where kind in ('ax_gdata', 'gr_googleads', 'gr_metaads', 'ax_lipeople')`)).map(x => x.kind)); return { on: { google: kinds.has('ax_gdata') && kinds.has('gr_googleads'), meta: kinds.has('gr_metaads'), linkedin: kinds.has('ax_lipeople') }, share: (await setOfAds(q)).share, admin: c.admin, picks: await choices(q, ['googleads', 'metaads', 'linkedinads']), rows: await q.all('select a.id, a.net, a.name, a.filter, a.is_on, a.status, a.error, a.people, a.left_out, a.synced_at, a.created_at, (select name from users where id::text = a.filter->>\'owner\') as owner from ax_audiences a order by a.created_at desc'), tags: (await q.all('select distinct unnest(tags) as t from contacts where deleted_at is null order by 1 limit 300')).map(x => x.t), team: await q.all('select u.id, u.name from users u join memberships m on m.user_id = u.id order by u.name') } }) });
  app.post(B + '/count', async r => { const c = await team(r, 'admin'), b = r.body as any, net = oneOf(b?.net, NETS, 'a network'); await limit('ax-count:' + c.account.id, 60, 5); const w = await wanted(here(c), { net, filter: filterOf(b) }); return { people: w.in_.size, no: w.no, blank: w.blank } });
  app.post(B, async r => { const c = await team(r, 'admin'), b = r.body as any, at = here(c), net = oneOf(b?.net, NETS, 'a network'), name = text(b.name, 'a name', 100, 1, 'name'), filter = filterOf(b); if (b.sure !== true) fail(400, 'Confirm that you may do this', 'sure'); await limit('ax-aud:' + c.account.id, 10, 10); await tx(c.scope, async q => { if (!(await setOfAds(q)).share) fail(409, 'Choose first who may be passed on'); if ((await q.one('select count(*)::int n from ax_audiences'))!.n >= 50) fail(409, 'There is no room for more of these') });
    const m = await say(make(at, net, name)); return await tx(c.scope, async q => { const x = await q.one(`insert into ax_audiences (agency_id, account_id, net, ext_account, ext_id, name, filter, next_at) values ($1, $2, $3, $4, $5, $6, $7, now() + case when $3 = 'linkedin' then interval '30 seconds' else interval '0' end) returning id`, [at.agency, at.account, net, m.account, m.ext, name, JSON.stringify(filter)]); await audit(q, r, c.me, 'Made an audience', name, { agency: at.agency, account: at.account }); return x }) });
  app.put(B + '/:id', async r => { const c = await team(r, 'admin'), i = id((r.params as any).id), b = r.body as any; return await tx(c.scope, async q => { const a = await q.one('select * from ax_audiences where id = $1 for update', [i]) || fail(404, 'Not found'); if (typeof b?.is_on === 'boolean' && Object.keys(b).length === 1) await q.all('update ax_audiences set is_on = $2, next_at = now() where id = $1', [i, b.is_on]); else await q.all('update ax_audiences set name = $2, filter = $3, next_at = now() where id = $1', [i, maybe(b?.name, 'name', 100) || a.name, JSON.stringify(filterOf(b))]); return {} }) });
  app.post(B + '/:id/sync', async r => { const c = await team(r, 'admin'), i = id((r.params as any).id); await limit('ax-sync:' + c.account.id, 10, 10); await tx(c.scope, async q => { await q.one(`update ax_audiences set next_at = now() where id = $1 and is_on and (status <> 'Waiting' or next_at > now()) returning id`, [i]) || await q.one('select id from ax_audiences where id = $1', [i]) || fail(404, 'Not found') }); await syncAudience(here(c), i); return {} });
  app.delete(B + '/:id', async r => { const c = await team(r, 'admin'), i = id((r.params as any).id); await tx(c.scope, async q => { const a = await q.one('delete from ax_audiences where id = $1 returning name', [i]) || fail(404, 'Not found'); await audit(q, r, c.me, 'Deleted an audience here', a.name, { agency: c.agency.id, account: c.account.id }) }); return {} });
}
