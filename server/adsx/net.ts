// The networks and directories of this part: the services people connect, and how each of them is asked. After the official documentation; docs/ADSX.md names the pages.
import { connection, service, type Use } from '../connections.ts';
import { tx } from '../db.ts';
import { good, out, OutError, type Out } from '../out.ts';
import { conf, inside, SOURCES } from '../grow/base.ts';
import { LI } from '../grow/services.ts';

export const TT = 'https://business-api.tiktok.com/open_api/v1.3', DM = 'https://datamanager.googleapis.com/v1', UB = 'https://uberall.com/api', YX = 'https://api.yextapis.com/v2/accounts/me', FSQ = 'https://places-api.foursquare.com', YELP = 'https://api.yelp.com/v3', YXV = '20250204';
/** Phone numbers as hashes need this version at LinkedIn. */
export const LIV = { 'linkedin-version': '202611', 'x-restli-protocol-version': '2.0.0' };
const GOOGLE = 'Google shows a warning to people outside your organisation until your program is verified.', enc = encodeURIComponent;

/* ---- LinkedIn ---- */
/** The number of something new stands only in a header. */
export async function li(u: Use, path: string, o: { json?: object; method?: string } = {}): Promise<any> {
  const r = await u.call(`${LI}/${path}`, { ...(o.json ? { json: o.json } : {}), headers: { ...LIV, ...(o.method ? { 'x-restli-method': o.method } : {}) }, ms: 60_000 }), j = good(r, 'LinkedIn refused this'), id = r.headers.get('x-restli-id') || r.headers.get('x-linkedin-id'); return id ? { ...j, id: decodeURIComponent(id) } : j;
}
export const urn = (kind: string, id: string) => /^urn:li:/.test(id) ? id : `urn:li:${kind}:${id}`;

/* ---- TikTok ---- */
/** TikTok answers 200 even when it says no: the code tells. */
export class TikError extends OutError { code: number; known = true; again: boolean; constructor(m: string, code = 0, status = 0) { super(m, status); this.code = code; this.again = status >= 500 || status === 429 || code === 40100 || code === 50000 } }
export const tikOk = (r: Out): any => { if (r.ok && r.json?.code === 0) return r.json.data ?? {}; throw new TikError(String(r.json?.message || `TikTok did not answer (${r.status})`).slice(0, 300), Number(r.json?.code) || 0, r.status) };
export const tik = async (u: Pick<Use, 'call'>, path: string, o: { get?: Record<string, unknown>; json?: object; body?: FormData } = {}) => tikOk(await u.call(`${TT}/${path}${o.get ? '?' + new URLSearchParams(Object.entries(o.get).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])) : ''}`, { ...(o.json ? { json: o.json } : o.body ? { body: o.body } : {}), ms: 90_000 }));

/* ---- What people connect ---- */
SOURCES.tiktokads = { kind: 'gr_tiktokads', list: c => c.accounts || [] };
service('gr_tiktokads', { name: 'TikTok ads', about: 'Make campaigns with a video, read what they cost, start and pause them, change budgets, and report results.', icon: 'megaphone', oauth: { provider: 'tiktokads', scope: '' },
  approval: 'TikTok has to accept your program at TikTok for Business before other people can connect their ad accounts.',
  check: async u => {
    const ids: string[] = u.secret.ids || [];
    if (!ids.length) throw new OutError('This person has no ad account at TikTok'); const l = (await tik(u, 'advertiser/info/', { get: { advertiser_ids: ids.slice(0, 100), fields: ['advertiser_id', 'name', 'currency'] } })).list || [];
    if (!l.length) throw new OutError('This person has no ad account at TikTok'); return { label: l[0].name || 'TikTok', config: { accounts: l.map((a: any) => ({ id: String(a.advertiser_id), name: a.name || String(a.advertiser_id), currency: a.currency || 'USD' })) } };
  } });
service('ax_gdata', { name: 'Google results and audiences', about: 'Tells Google Ads which clicks became customers, and keeps audiences up to date. It is a sign-in of its own, besides the one for Google Ads.', icon: 'target', oauth: { provider: 'google', scope: 'https://www.googleapis.com/auth/datamanager' },
  approval: 'Turn on the Data Manager API in your Google Cloud project first. ' + GOOGLE });
const seat = async (u: Use) => { const l = (await li(u, 'adAccounts?q=search&pageSize=100')).elements || []; if (!l.length) throw new OutError('This person has no ad account at LinkedIn'); return { label: l[0].name as string, config: { accounts: l.map((a: any) => ({ id: String(a.id), name: String(a.name || a.id), currency: a.currency || 'USD' })) } } };
service('ax_liresults', { name: 'LinkedIn results', about: 'Tells LinkedIn which people from its ads became customers.', icon: 'target', oauth: { provider: 'linkedin', scope: 'r_ads rw_conversions' }, approval: 'LinkedIn has to accept your program for its Conversions API. You ask for it in the developer portal of LinkedIn.', check: seat });
service('ax_lipeople', { name: 'LinkedIn audiences', about: 'Keeps audiences at LinkedIn up to date with your contacts.', icon: 'users', oauth: { provider: 'linkedin', scope: 'r_ads rw_dmp_segments' }, approval: 'LinkedIn gives access to its audiences API only to programs that it has chosen. You apply for it separately.', check: seat });
service('ax_lileads', { name: 'LinkedIn lead forms', about: 'Brings the answers to lead forms on LinkedIn in as contacts, about every ten minutes.', icon: 'clipboard-list', oauth: { provider: 'linkedin', scope: 'r_ads r_marketing_leadgen_automation' }, approval: 'LinkedIn has to accept your program for its Lead Sync API. You ask for it in the developer portal of LinkedIn.', check: seat });

/* Directories */
export const ub = async (key: string, path: string, o: { json?: object; method?: string } = {}) => { const r = await out(`${UB}/${path}`, { ...o, headers: { privateKey: key }, ms: 60_000 }); if (r.ok && r.json?.status === 'SUCCESS') return r.json.response ?? {}; throw new OutError(String(r.json?.message || `Uberall refused this (${r.status})`).slice(0, 300), r.status, r.json) };
export const yx = async (key: string, path: string, o: { json?: object; method?: string } = {}) => { const [p, q = ''] = path.split('?') as [string, string?], r = await out(`${YX}/${p}?${q ? q + '&' : ''}api_key=${enc(key)}&v=${YXV}`, { ...o, ms: 60_000 }); if (r.ok) return r.json?.response ?? {}; throw new OutError(String(r.json?.meta?.errors?.[0]?.message || `Yext refused this (${r.status})`).slice(0, 300), r.status, r.json) };
service('ax_uberall', { name: 'Uberall', about: 'A paid service that updates many directories at once. With your own key, the correct details go from here to all directories of your plan.', icon: 'store', keys: [['key', 'Private API key', true, 'Uberall gives it to its customers and partners.'], ['business', 'Business ID at Uberall', false, 'The number of the business to which the location belongs.']],
  approval: 'You need a contract with Uberall.', check: async u => { const b = String(u.config.business).replace(/\D/g, ''); if (!b) throw new OutError('Enter the number of the business'); const l = (await ub(u.secret.key, `businesses?businessIds=${b}&max=1`)).businesses || []; if (!l.length) throw new OutError('Uberall does not know this business'); return { label: l[0].name || 'Uberall', config: { business: b } } } });
service('ax_yext', { name: 'Yext', about: 'A paid service that updates many directories at once. With your own key, the correct details go from here to all directories of your plan.', icon: 'store', keys: [['key', 'API key', true, 'Make an app in the developer console of Yext, with access to entities and listings.']],
  approval: 'You need a contract with Yext.', check: async u => { await yx(u.secret.key, 'entities?limit=1&entityTypes=location'); return { label: '••••' + String(u.secret.key).slice(-4) } } });
export const fsq = (key: string, path: string) => out(`${FSQ}/${path}`, { headers: { authorization: 'Bearer ' + key, 'x-places-api-version': '2025-06-17', accept: 'application/json' } });
export const yelp = (key: string, path: string) => out(`${YELP}/${path}`, { headers: { authorization: 'Bearer ' + key } });
service('ax_foursquare', { name: 'Foursquare check', about: 'Looks up what Foursquare shows about your business and compares it with the correct details. It only reads.', icon: 'scan-search', level: 'both', keys: [['key', 'Service API key', true, 'Make it in the developer console of Foursquare. Foursquare charges your account for calls above its free ones.']],
  check: async u => { good(await fsq(u.secret.key, 'places/search?query=coffee&limit=1'), 'Foursquare refused this key'); return { label: '••••' + String(u.secret.key).slice(-4) } } });
service('ax_yelp', { name: 'Yelp check', about: 'Looks up what Yelp shows about your business and compares it with the correct details. It only reads.', icon: 'scan-search', level: 'both', keys: [['key', 'API key', true, 'Make an app in the developer area of Yelp. Yelp charges for its API after a trial.']],
  check: async u => { good(await yelp(u.secret.key, 'categories/restaurants'), 'Yelp refused this key'); return { label: '••••' + String(u.secret.key).slice(-4) } } });
/** Which ad account of LinkedIn a sign-in works with: the one that is chosen in the ad manager, else the only one there is. */
export async function liAccount(at: { agency: string; account: string }, u: Use): Promise<{ id: string; name: string; currency: string } | null> { const l = u.config.accounts || [], want = (await tx(inside(at), conf)).picks.linkedinads; return l.find((x: any) => x.id === want) || (l.length === 1 ? l[0] : null) }
/** Google wants to know through which manager account the sign-in reaches the ad account. */
export async function gSeat(at: { agency: string; account: string }): Promise<string | null> { const t = await connection(at, 'gr_adstoken') || await connection({ agency: at.agency }, 'gr_adstoken'); return t ? String(t.config.login) : null }
/** Requests to the Data Manager API of Google. */
export const gd = async (u: Use, path: string, o: { json?: object; headers?: Record<string, string> } = {}) => good(await u.call(`${DM}/${path}`, { ...o, ms: 60_000 }), 'Google refused this');
