// Directories: Uberall and Yext update many of them with an own key; the Facebook page is changed directly; Foursquare and Yelp are looked up; the rest gets a file.
import type { FastifyInstance } from 'fastify';
import { connection } from '../connections.ts';
import { at as here } from '../crud.ts';
import { csvCell } from '../csv.ts';
import { tx } from '../db.ts';
import { audit, email, fail, limit, maybe, oneOf, text } from '../http.ts';
import { good } from '../out.ts';
import { graph } from '../meta/graph.ts';
import { channel, secret } from '../talk.ts';
import { e164 } from '../twilio.ts';
import { atOf, inside, put, say, sorry, SYS, type At } from '../grow/base.ts';
import { against, facts, putFound, type Week } from '../grow/google.ts';
import { team } from '../grow/social.ts';
import { fsq, ub, yelp, yx } from './net.ts';
import { dialOf, setOfAds } from './who.ts';

type Place = { street: string; no: string; zip: string; city: string; state: string; country: string; email: string; about: string; more: string };
type All = { name: string; address: string; phone: string; website: string; week: Week; place: Place; e164: string | null };
const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'], enc = encodeURIComponent, EMPTY: Place = { street: '', no: '', zip: '', city: '', state: '', country: '', email: '', about: '', more: '' };
const NEED = 'Fill in the address in parts first: street, city and country';
/** 24:00 is written as the last minute of the day where a service does not know it. */
const last = (t: string) => t === '24:00' ? '23:59' : t, line1 = (p: Place) => p.country === 'US' || p.country === 'CA' || p.country === 'GB' || p.country === 'AU' ? [p.no, p.street].filter(Boolean).join(' ') : [p.street, p.no].filter(Boolean).join(' ');
async function all(at: At): Promise<All> { const f = await facts(at); return await tx(inside(at), async q => ({ ...f, place: { ...EMPTY, ...(await setOfAds(q)).place }, e164: e164(f.phone, await dialOf(q)) })) }
const whole = (a: All) => { if (!a.place.street || !a.place.city || !a.place.country) fail(409, NEED); return a };

/* ---- Uberall and Yext ---- */
const PROV = ['uberall', 'yext'] as const; type Prov = typeof PROV[number]; type Row = { name: string; state: 'Live' | 'Updating' | 'Needs you' | 'Linked' | 'Not listed'; url: string | null; note: string };
const keyOf = async (at: At, p: Prov) => await connection(at, 'ax_' + p) || fail(409, 'Connect this provider first');
const UBSTATE: Record<string, Row['state']> = { SYNCED: 'Live', SUBMITTED: 'Updating', UPDATING: 'Updating', LINKED: 'Linked', ACTION_REQUIRED: 'Needs you' }, UBDO: Record<string, string> = { CONNECT: 'Connect this directory at Uberall', VERIFY: 'Verify this entry', CLAIM: 'Claim this entry', ADD_MANDATORY_FIELDS: 'A required detail is missing', ACCESS: 'Give access to this entry' }, YXSTATE: Record<string, Row['state']> = { LIVE: 'Live', WAITING_ON_YEXT: 'Updating', WAITING_ON_PUBLISHER: 'Updating', WAITING_ON_CUSTOMER: 'Needs you', UNAVAILABLE: 'Not listed', OPTED_OUT: 'Not listed' };
const words = (s: string) => s.toLowerCase().split(/[_\s]+/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
async function read(at: At, p: Prov, ext: string): Promise<Row[]> {
  const u = await keyOf(at, p); if (p === 'uberall') return ((await ub(u.secret.key, `locations/${enc(ext)}/listings-details/list`)).listingsResponse || []).map((x: any) => ({ name: x.typeName || words(String(x.type)), state: UBSTATE[x.status] || 'Updating', url: /^https?:/.test(x.listingUrl || '') ? x.listingUrl : null, note: UBDO[x.action] || '' }));
  return ((await yx(u.secret.key, `listings/listings?locationIds=${enc(ext)}&limit=100`)).listings || []).map((x: any) => ({ name: words(String(x.publisherId)), state: YXSTATE[x.status] || 'Updating', url: /^https?:/.test(x.listingUrl || '') ? x.listingUrl : null, note: x.status === 'WAITING_ON_CUSTOMER' ? 'Look at this entry at Yext' : '' }));
}
/** Sends the correct details. ext: the entry that is there already, or null for a new one. */
async function send(at: At, p: Prov, ext: string | null, cat: string): Promise<string> {
  const u = await keyOf(at, p), a = whole(await all(at)), L = a.place, open = Object.keys(a.week).length > 0;
  if (p === 'uberall') {
    const json: any = { name: a.name, street: L.street, ...(L.no ? { streetNo: L.no } : {}), zip: L.zip, city: L.city, ...(L.state ? { province: L.state } : {}), country: L.country, ...(a.e164 ? { phone: a.e164 } : {}), ...(a.website ? { website: a.website } : {}), ...(L.email ? { email: L.email } : {}), ...(L.about ? { descriptionShort: L.about } : {}), ...(L.more ? { descriptionLong: L.more } : {}), ...(open ? { openingHours: DAYS.map((d, i) => { const h = a.week[d]; return h?.length ? { dayOfWeek: i + 1, closed: false, from1: h[0]![0], to1: last(h[0]![1]), ...(h[1] ? { from2: h[1][0], to2: last(h[1][1]) } : {}) } : { dayOfWeek: i + 1, closed: true } }) } : {}) };
    const id = ext ? (await ub(u.secret.key, `locations/${enc(ext)}`, { method: 'PATCH', json }), ext) : String((await ub(u.secret.key, 'locations', { json: { ...json, businessId: Number(u.config.business), identifier: at.account, categories: [Number(cat)] } })).location?.id || ''); if (!id) fail(409, 'Uberall gave no number for the new entry'); await ub(u.secret.key, `locations/${enc(id)}/sync`, { json: {} }); return id;
  }
  const json: any = { name: a.name, address: { line1: line1(L), city: L.city, ...(L.state ? { region: L.state } : {}), postalCode: L.zip, countryCode: L.country }, ...(a.e164 ? { mainPhone: a.e164 } : {}), ...(open ? { hours: Object.fromEntries(DAYS.map(d => [d.toLowerCase(), a.week[d]?.length ? { openIntervals: a.week[d]!.map(([s, e]) => ({ start: s, end: last(e) })) } : { isClosed: true }])) } : {}) };
  if (ext) { await yx(u.secret.key, `entities/${enc(ext)}`, { method: 'PUT', json }); return ext } const id = `crm-${at.account}`; await yx(u.secret.key, 'entities?entityType=location', { json: { meta: { id }, ...json } }); return id;
}
const kept = (at: At, p: Prov, ext: string, rows: Row[] | null, sent: boolean) => tx(inside(at), q => q.all(`insert into ax_places (agency_id, account_id, provider, ext_id, rows, sent_at, read_at) values ($1, $2, $3, $4, coalesce($5::jsonb, '[]'), case when $6 then now() end, case when $5::jsonb is not null then now() end) on conflict (account_id, provider) do update set ext_id = excluded.ext_id, rows = coalesce($5::jsonb, ax_places.rows), sent_at = coalesce(excluded.sent_at, ax_places.sent_at), read_at = coalesce(excluded.read_at, ax_places.read_at), error = null`, [at.agency, at.account, p, ext, rows && JSON.stringify(rows.slice(0, 300)), sent]));
/** Twice a day: what the providers say about each directory. */
export async function readPlaces() { for (const x of await tx(SYS, q => q.all(`select p.id, p.agency_id, p.account_id, p.provider, p.ext_id from ax_places p where coalesce(p.read_at, '2000-01-01') < now() - interval '12 hours' and exists (select 1 from connections c where c.account_id = p.account_id and c.kind = 'ax_' || p.provider) limit 200`))) { const at = atOf(x); try { await kept(at, x.provider, x.ext_id, await read(at, x.provider, x.ext_id), false) } catch (e) { await tx(inside(at), q => q.all('update ax_places set error = $2, read_at = now() where id = $1', [x.id, sorry(e)])) } } }

/* ---- One directory at a time ---- */
const ONE = ['Foursquare', 'Yelp', 'Facebook'] as const, D3 = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
/** The page of the business: the login of the inbox may change it, the one for posts may not. */
async function page(at: At) { const x = await tx(inside(at), async q => { const c = await channel(q, 'meta'), p = (c?.config.pages || []).find((y: any) => y.on), token = c && p && secret(c).pages?.[p.id]; return token ? { id: String(p.id), token: token as string } : null }); return x || fail(409, 'Connect your Facebook page under Facebook and Instagram first') }
const fbWeek = (h: any): Week => { const w: Week = {}; D3.forEach((d, i) => { for (const n of [1, 2]) { const a = h?.[`${d}_${n}_open`], b = h?.[`${d}_${n}_close`]; if (a && b) (w[DAYS[i]!] ??= []).push([a, b === '00:00' ? '24:00' : b]) } }); return w };
async function look(at: At, name: typeof ONE[number]): Promise<Record<string, string>> {
  if (name === 'Facebook') { const a = await all(at), p = await page(at), x = await graph(p.token, `${p.id}?fields=name,phone,website,location,hours,link`), l = x.location || {}, found = against(a, { title: x.name || '', phone: x.phone || '', address: [l.street, l.city, l.state, l.zip].filter(Boolean).join(', '), week: fbWeek(x.hours) }); await putFound(at, name, /^https:/.test(x.link || '') ? x.link : null, found); return found }
  const kind = name === 'Yelp' ? 'ax_yelp' : 'ax_foursquare', u = await connection(at, kind) || await connection({ agency: at.agency }, kind) || fail(409, `Connect ${name} first`), a = whole(await all(at)), L = a.place, none = { name: 'Missing', address: 'Missing', phone: 'Missing' };
  if (name === 'Yelp') {
    if (!L.state) fail(409, 'Yelp needs the state or region too'); const r = good(await yelp(u.secret.key, 'businesses/matches?' + new URLSearchParams({ name: a.name.slice(0, 64), address1: line1(L).slice(0, 64), city: L.city, state: L.state, country: L.country, ...(L.zip ? { postal_code: L.zip } : {}), limit: '1' })), 'Yelp refused this'), b = r.businesses?.[0]; if (!b) { await putFound(at, name, null, none); return none }
    const x = good(await yelp(u.secret.key, `businesses/${enc(b.id)}`), 'Yelp refused this'), found = against(a, { title: x.name || '', phone: x.phone || '', address: (x.location?.display_address || []).join(', ') }); await putFound(at, name, /^https:\/\/(www\.)?yelp\./.test(x.url || '') ? String(x.url).split('?')[0]! : null, found); return found;
  }
  const r = await fsq(u.secret.key, 'places/match?' + new URLSearchParams({ name: a.name, address: line1(L), city: L.city, cc: L.country, ...(L.state ? { state: L.state } : {}), ...(L.zip ? { postal_code: L.zip } : {}) })); if (r.status === 404) { await putFound(at, name, null, none); return none } const x = good(r, 'Foursquare refused this'), y = x.place || x; if (!y?.name) { await putFound(at, name, null, none); return none }
  const l = y.location || {}, found = against(a, { title: y.name, phone: y.tel || '', address: l.formatted_address || [l.address, l.locality, l.region, l.postcode].filter(Boolean).join(', ') }); await putFound(at, name, y.fsq_place_id ? `https://foursquare.com/v/${enc(y.fsq_place_id)}` : null, found); return found;
}

/* ---- Files for uploading by hand ---- */
const hour = (t: string) => { const [h, m] = last(t).split(':').map(Number) as [number, number]; return `${String(h % 12 || 12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` };
const SHEET: Record<string, (a: All, at: At) => [string, string][]> = {
  bing: (a, at) => [['StoreId', at.account], ['BusinessName', a.name], ['AddressLine1', line1(a.place)], ['AddressLine2', ''], ['City', a.place.city], ['StateOrProvince', a.place.state], ['Country', a.place.country], ['ZipCode', a.place.zip], ['PhoneNumber', a.phone], ['MainWebSite', a.website], ['Description', a.place.about], ['OperatingHours', DAYS.filter(d => a.week[d]?.length).map(d => a.week[d]!.map(([s, e]) => `${d.charAt(0)}${d.slice(1, 3).toLowerCase()} ${hour(s)}-${hour(e)}`).join('; ')).join('; ')]],
  all: (a, at) => [['Store code', at.account], ['Business name', a.name], ['Address line 1', line1(a.place)], ['City', a.place.city], ['State or region', a.place.state], ['Postal code', a.place.zip], ['Country', a.place.country], ['Phone', a.e164 || a.phone], ['Website', a.website], ['Email', a.place.email], ['Short description', a.place.about], ['Long description', a.place.more], ...DAYS.map(d => [words(d), a.week[d]?.map(x => x.join('-')).join(', ') || (Object.keys(a.week).length ? 'Closed' : '')] as [string, string])],
};
const P = '/api/accounts/:acc/listing-';
export default async function (app: FastifyInstance) {
  app.get(P + 'more', async r => { const c = await team(r), at = here(c), a = await all(at); return await tx(c.scope, async q => { const l = await q.all(`select kind, label, error from connections where kind in ('ax_uberall', 'ax_yext', 'ax_foursquare', 'ax_yelp')`), rows = await q.all('select provider, ext_id, rows, sent_at, read_at, error from ax_places'), up = await tx({ scope: 'agency', agency: c.agency.id }, q2 => q2.all(`select kind from connections where account_id is null and kind in ('ax_foursquare', 'ax_yelp')`)); return { place: a.place, admin: c.admin, facebook: !!((await channel(q, 'meta'))?.config.pages || []).some((p: any) => p.on), look: ONE.filter(n => n !== 'Facebook' && (l.some(x => x.kind === 'ax_' + n.toLowerCase()) || up.some(x => x.kind === 'ax_' + n.toLowerCase()))), providers: Object.fromEntries(PROV.map(p => [p, { on: l.some(x => x.kind === 'ax_' + p), ...rows.find(x => x.provider === p) }])) } }) });
  app.put(P + 'place', async r => { const c = await team(r, 'admin'), b = r.body as any, at = here(c), place: Place = { street: text(b?.street, 'a street', 120, 1, 'street'), no: maybe(b.no, 'no', 20) || '', zip: maybe(b.zip, 'zip', 20) || '', city: text(b.city, 'a city', 80, 1, 'city'), state: maybe(b.state, 'state', 60) || '', country: /^[A-Za-z]{2}$/.test(String(b.country || '')) ? String(b.country).toUpperCase() : fail(400, 'Enter the two letters of the country', 'country'), email: b.email ? email(b.email) : '', about: maybe(b.about, 'about', 200) || '', more: maybe(b.more, 'more', 1000) || '' };
    await tx(c.scope, async q => { await q.all('insert into ax_settings (agency_id, account_id, place) values ($1, $2, $3) on conflict (account_id) do update set place = excluded.place', [at.agency, at.account, JSON.stringify(place)]); await put(q, at, 'facts', { address: [line1(place), place.city, [place.state, place.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') }); await audit(q, r, c.me, 'Changed the correct business details', '', at) }); return {} });
  /** Entries that are there already at the provider, and its kinds of business. */
  app.get(P + 'entries/:p', async r => { const c = await team(r, 'admin'), at = here(c), p = oneOf((r.params as any).p, PROV, 'a provider'), z = r.query as any; await limit('ax-entries:' + c.account.id, 60, 5); const u = await keyOf(at, p); return await say((async () => {
    if (p === 'uberall') { if (z.cat) { const l = (await ub(u.secret.key, `categories?q=${enc(String(z.cat).slice(0, 60))}&language=en&max=20`)).results; return (Array.isArray(l) ? l : l?.results || []).filter((x: any) => x.selectable !== false).map((x: any) => ({ id: String(x.id), name: x.name })); } return ((await ub(u.secret.key, `locations?businessIds=${u.config.business}&max=100`)).locations || []).map((x: any) => ({ id: String(x.id), name: [x.name, x.street, x.city].filter(Boolean).join(', ') })) }
    return ((await yx(u.secret.key, 'entities?entityTypes=location&limit=50')).entities || []).map((x: any) => ({ id: String(x.meta?.id), name: [x.name, x.address?.line1, x.address?.city].filter(Boolean).join(', ') })) })()) });
  app.post(P + 'send/:p', async r => {
    const c = await team(r, 'admin'), at = here(c), p = oneOf((r.params as any).p, PROV, 'a provider'), b = r.body as any, had = await tx(c.scope, q => q.one('select ext_id from ax_places where provider = $1', [p])); if (b?.sure !== true) fail(400, 'Confirm this first', 'sure'); await limit('ax-send:' + c.account.id, 10, 10);
    const ext = had?.ext_id || (b.ext && b.ext !== 'new' ? /^[\w .:-]{1,200}$/.test(String(b.ext)) ? String(b.ext) : fail(400, 'Choose an entry', 'ext') : null), cat = String(b.cat || ''); if (!ext && p === 'uberall' && !/^\d+$/.test(cat)) fail(400, 'Choose what kind of business it is', 'cat'); const id = await say(send(at, p, ext, cat)); await kept(at, p, id, null, true); const rows = await read(at, p, id).catch(() => null); if (rows) await kept(at, p, id, rows, false); await tx(c.scope, q => audit(q, r, c.me, 'Sent the correct details to a directory provider', p === 'yext' ? 'Yext' : 'Uberall', at)); return {};
  });
  app.post(P + 'read/:p', async r => { const c = await team(r), at = here(c), p = oneOf((r.params as any).p, PROV, 'a provider'), x = await tx(c.scope, q => q.one('select ext_id from ax_places where provider = $1', [p])) || fail(409, 'Send the details once first'); await limit('ax-send:' + c.account.id, 10, 10); await kept(at, p, x.ext_id, await say(read(at, p, x.ext_id)), false); return {} });
  app.delete(P + 'entry/:p', async r => { const c = await team(r, 'admin'), p = oneOf((r.params as any).p, PROV, 'a provider'); await tx(c.scope, q => q.all('delete from ax_places where provider = $1', [p])); return {} });
  app.post(P + 'look/:n', async r => { const c = await team(r), n = oneOf((r.params as any).n, ONE, 'a directory'); await limit('ax-look:' + c.account.id, 15, 10); return await say(look(here(c), n)) });
  app.post(P + 'facebook', async r => {
    const c = await team(r, 'admin'), at = here(c), a = await all(at), p = await page(at), L = a.place; await limit('ax-send:' + c.account.id, 10, 10); const hours: Record<string, string> = {}; DAYS.forEach((d, i) => (a.week[d] || []).slice(0, 2).forEach(([s, e], n) => { hours[`${D3[i]}_${n + 1}_open`] = s; hours[`${D3[i]}_${n + 1}_close`] = e === '24:00' && s !== '00:00' ? '00:00' : e }));
    const json = { ...(a.e164 ? { phone: a.e164 } : {}), ...(a.website ? { website: a.website } : {}), ...(Object.keys(hours).length ? { hours } : {}), ...(L.street && L.city ? { location: { street: line1(L), city: L.city, ...(L.state ? { state: L.state } : {}), country: L.country, zip: L.zip } } : {}) }; if (!Object.keys(json).length) fail(409, 'Fill in the correct details first'); await say(graph(p.token, p.id, { json })); await tx(c.scope, q => audit(q, r, c.me, 'Sent the correct details to Facebook', Object.keys(json).join(', '), at)); return await say(look(at, 'Facebook'));
  });
  app.get(P + 'file/:k', async (r, res) => { const c = await team(r), k = String((r.params as any).k).replace(/\.csv$/, ''), f = SHEET[k] || fail(404, 'Not found'), l = f(whole(await all(here(c))), here(c)); res.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="directory-${k}.csv"`); return '\ufeff' + l.map(x => csvCell(x[0])).join(',') + '\r\n' + l.map(x => csvCell(x[1])).join(',') + '\r\n' });
}
