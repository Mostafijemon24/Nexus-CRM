// New campaigns at LinkedIn, TikTok and Microsoft, and Performance Max and Display at Google. Everything is made paused; starting, stopping and budgets are the same for all networks and stand in ../grow/ads.ts.
import { createHash } from 'node:crypto';
import { config } from '../config.ts';
import type { FastifyInstance } from 'fastify';
import { at as here } from '../crud.ts';
import { tx } from '../db.ts';
import { audit, fail, id, limit, maybe, oneOf, text } from '../http.ts';
import { adFile } from '../ends/files.ts';
import { MSLANGS, msFor, msMake, msPlaces, type MsMake } from '../ends/msads.ts';
import { good, out, OutError } from '../out.ts';
import { DESKS, enter, micros, putCamp, sure, type Camp, type Day } from '../grow/ads.ts';
import { major, minor, say, web, type At } from '../grow/base.ts';
import { team } from '../grow/social.ts';
import type { Use } from '../connections.ts';
import { like, sizeOf } from './pic.ts';
import { li, tik, TikError, urn } from './net.ts';

const enc = encodeURIComponent, n = (v: unknown) => Number(v) || 0, pause = (ms: number) => new Promise(ok => setTimeout(ok, ms));
type File = { name: string; type: string; data: Buffer };

/* ---- LinkedIn ---- */
/** What people choose from. LinkedIn has more, but these are the ones a small business needs. */
export const FACETS = { places: 'locations', titles: 'titles', industries: 'industries', skills: 'skills', sizes: 'staffCountRanges' } as const;
type Facet = keyof typeof FACETS;
const LIKINDS = { picture: 'A post with a picture', video: 'A post with a video', document: 'A post with a document', text: 'A small text ad' } as const, LIGOAL: Record<string, string> = { 'Website visits': 'WEBSITE_VISIT', Leads: 'LEAD_GENERATION', 'Video views': 'VIDEO_VIEW', Engagement: 'ENGAGEMENT' };
/** Which goals LinkedIn allows for which kind of ad, and what it then looks for. */
const LIGOALS: Record<keyof typeof LIKINDS, string[]> = { picture: ['Website visits', 'Leads'], video: ['Website visits', 'Video views'], document: ['Engagement', 'Leads'], text: ['Website visits'] }, LIAIM: Record<string, string> = { 'Website visits': 'MAX_CLICK', Leads: 'MAX_LEAD', 'Video views': 'MAX_VIDEO_VIEW', Engagement: 'MAX_REACH' };
const LILABEL = ['LEARN_MORE', 'SIGN_UP', 'APPLY', 'DOWNLOAD', 'REGISTER', 'SUBSCRIBE', 'JOIN'], LEADLABEL = ['LEARN_MORE', 'SIGN_UP', 'APPLY', 'DOWNLOAD', 'REGISTER', 'SUBSCRIBE', 'JOIN'];
export async function facet(u: Use, kind: Facet, q: string) {
  const f = enc('urn:li:adTargetingFacet:' + FACETS[kind]), r = await li(u, kind === 'sizes' ? `adTargetingEntities?q=adTargetingFacet&queryVersion=QUERY_USES_URNS&facet=${f}&locale=(language:en,country:US)` : `adTargetingEntities?q=typeahead&queryVersion=QUERY_USES_URNS&facet=${f}&query=${enc(q)}&locale=(language:en,country:US)`);
  return (r.elements || []).slice(0, 25).map((x: any) => ({ urn: String(x.urn), name: String(x.name) }));
}
/** The upload address is given by LinkedIn; it is only used when it is one of LinkedIn. */
async function liPicture(u: Use, owner: string, f: File) {
  const v = (await li(u, 'images?action=initializeUpload', { json: { initializeUploadRequest: { owner } } })).value, at = new URL(String(v?.uploadUrl)); if (at.protocol !== 'https:' || !/(^|\.)linkedin\.com$/.test(at.hostname)) throw new OutError('LinkedIn gave no address for the picture');
  const r = await u.call(at.href, { method: 'PUT', body: f.data as any, headers: { 'content-type': f.type }, ms: 60_000 }); if (!r.ok) throw new OutError('LinkedIn did not accept the picture', r.status); return String(v.image);
}
const liPut = (v: unknown, what: string) => { const at = new URL(String(v)); if (at.protocol !== 'https:' || !/(^|\.)linkedin\.com$/.test(at.hostname)) throw new OutError(`LinkedIn gave no address for the ${what}`); return at.href };
/** Waits until LinkedIn has read a file. Before that no ad can use it. */
async function liReady(u: Use, path: string) { for (let i = 0; i < 40; i++) { if (i) await pause(config.test ? 5 : 3000); const s = String((await li(u, path)).status); if (s === 'AVAILABLE') return; if (/FAILED/.test(s)) throw new OutError('LinkedIn could not use this file') } throw new OutError('LinkedIn is still reading the file. Try again in a few minutes.') }
async function liVideo(u: Use, owner: string, f: File) {
  const v = (await li(u, 'videos?action=initializeUpload', { json: { initializeUploadRequest: { owner, fileSizeBytes: f.data.length, uploadCaptions: false, uploadThumbnail: false } } })).value, tags: string[] = [];
  for (const x of v.uploadInstructions || []) { const r = await out(liPut(x.uploadUrl, 'video'), { method: 'PUT', body: f.data.subarray(x.firstByte, x.lastByte + 1), headers: { 'content-type': 'application/octet-stream' }, ms: 120_000 }); good(r, 'LinkedIn did not accept the video'); tags.push(String(r.headers.get('etag') || '').replace(/"/g, '')) }
  await li(u, 'videos?action=finalizeUpload', { json: { finalizeUploadRequest: { video: v.video, uploadToken: v.uploadToken || '', uploadedPartIds: tags } } }); await liReady(u, 'videos/' + enc(v.video)); return String(v.video);
}
async function liPaper(u: Use, owner: string, f: File) {
  const v = (await li(u, 'documents?action=initializeUpload', { json: { initializeUploadRequest: { owner } } })).value, r = await u.call(liPut(v?.uploadUrl, 'document'), { method: 'PUT', body: f.data as any, headers: { 'content-type': f.type }, ms: 120_000 }); if (!r.ok) throw new OutError('LinkedIn did not accept the document', r.status);
  await liReady(u, 'documents/' + enc(v.document)); return String(v.document);
}
type LiMake = { name: string; goal: string; kind: keyof typeof LIKINDS; group: string; budget: number; bid: number; bidBy: 'auto' | 'CPC' | 'CPM'; from: number; to: number | null; country: string; lang: string; aim: Partial<Record<Facet, string[]>>; head: string; text: string; label: string; url: string; form: string; picture: File | null; file: File | null };
async function liMake(u: Use, acc: { id: string }, cur: string, m: LiMake): Promise<Camp> {
  const A = `adAccounts/${acc.id}`, me = urn('sponsoredAccount', acc.id), money = (v: number) => ({ amount: major(v, cur), currencyCode: cur }), post = m.kind !== 'text', owner = post ? String((await li(u, A)).reference || '') : '';
  if (post && !owner.startsWith('urn:li:organization:')) throw new OutError('This ad account does not belong to a LinkedIn page. Choose the page in Campaign Manager first.');
  const image = m.kind === 'video' ? await liVideo(u, owner, m.file!) : m.kind === 'document' ? await liPaper(u, owner, m.file!) : m.picture ? await liPicture(u, post ? owner : me, m.picture) : '', undo: string[] = [];
  try {
    let group = m.group; if (!group) { group = String((await li(u, `${A}/adCampaignGroups`, { json: { account: me, name: m.name, status: 'ACTIVE', runSchedule: { start: m.from, ...(m.to ? { end: m.to } : {}) } } })).id); undo.push(`${A}/adCampaignGroups/${group}`) }
    const lead = m.goal === 'Leads', c = String((await li(u, `${A}/adCampaigns`, { json: {
      account: me, campaignGroup: urn('sponsoredCampaignGroup', group), name: m.name, status: 'PAUSED', politicalIntent: 'NOT_POLITICAL', objectiveType: LIGOAL[m.goal], type: m.kind === 'text' ? 'TEXT_AD' : 'SPONSORED_UPDATES', // For a document LinkedIn has no word: the first ad in the campaign decides.
      ...(m.kind === 'picture' ? { format: 'STANDARD_UPDATE' } : m.kind === 'video' ? { format: 'SINGLE_VIDEO' } : {}),
      costType: m.goal === 'Video views' ? 'CPV' : m.bidBy === 'auto' ? 'CPM' : m.bidBy, ...(m.bidBy === 'auto' ? { optimizationTargetType: LIAIM[m.goal] } : { optimizationTargetType: 'NONE', unitCost: money(m.bid) }), creativeSelection: 'OPTIMIZED', dailyBudget: money(m.budget), locale: { country: m.country, language: m.lang }, runSchedule: { start: m.from, ...(m.to ? { end: m.to } : {}) }, offsiteDeliveryEnabled: false,
      targetingCriteria: { include: { and: [{ or: { 'urn:li:adTargetingFacet:interfaceLocales': [`urn:li:locale:${m.lang}_${m.country}`] } }, ...(Object.keys(FACETS) as Facet[]).filter(k => m.aim[k]?.length).map(k => ({ or: { ['urn:li:adTargetingFacet:' + FACETS[k]]: m.aim[k]! } }))] } } } })).id); undo.unshift(`${A}/adCampaigns/${c}`);
    await li(u, `${A}/creatives?action=createInline`, { json: { creative: { campaign: urn('sponsoredCampaign', c), intendedStatus: 'ACTIVE', ...(lead ? { leadgenCallToAction: { destination: m.form, label: m.label } } : {}), inlineContent: m.kind === 'text' ? { textAd: { headline: m.head, description: m.text, landingPage: m.url, ...(image ? { image } : {}) } }
      : { post: { adContext: { dscAdAccount: me, dscStatus: 'ACTIVE' }, author: owner, commentary: m.text.replace(/[\\|{}@[\]()<>#*_~]/g, s => '\\' + s), visibility: 'PUBLIC', lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false, distribution: { feedDistribution: 'NONE', targetEntities: [], thirdPartyDistributionChannels: [] }, content: { media: { id: image, title: m.head } }, ...(m.kind === 'document' ? {} : { contentCallToActionLabel: m.label, contentLandingPage: m.url }) } } } } });
    return { ext: c, name: m.name, status: 'Paused', budget: m.budget, goal: m.goal };
  } catch (e) { for (const p of undo) await li(u, p, { json: { patch: { $set: { status: 'ARCHIVED' } } }, method: 'PARTIAL_UPDATE' }).catch(() => {}); throw e } // no half campaign stays behind
}

/* ---- Performance Max at Google ---- */
type Max = { name: string; budget: number; url: string; brand: string; heads: string[]; long: string; texts: string[]; wide: File; square: File; logo: File; words: string[]; where: string; country: string };
async function maxMake(d: any, acc: { id: string }, m: Max): Promise<Camp> {
  const c = `customers/${acc.id}`, camp = `${c}/campaigns/-2`, group = `${c}/assetGroups/-3`, geo = (await d.suggest(m.where || m.country, m.country))[0]; if (!geo) throw new OutError('Google does not know this place'); let i = -10; const made: any[] = [], tied: any[] = [], tag = Date.now().toString(36);
  const asset = (body: object, name?: string) => { const r = `${c}/assets/${i--}`; made.push({ assetOperation: { create: { resourceName: r, ...(name ? { name: `${name} ${tag}` } : {}), ...body } } }); return r }, words = (t: string, kind: string) => tied.push({ assetGroupAssetOperation: { create: { assetGroup: group, asset: asset({ textAsset: { text: t } }), fieldType: kind } } }), pic = (f: File, name: string) => asset({ type: 'IMAGE', imageAsset: { data: f.data.toString('base64') } }, name);
  for (const h of m.heads) words(h, 'HEADLINE'); words(m.long, 'LONG_HEADLINE'); for (const t of m.texts) words(t, 'DESCRIPTION'); tied.push({ assetGroupAssetOperation: { create: { assetGroup: group, asset: pic(m.wide, 'Wide picture'), fieldType: 'MARKETING_IMAGE' } } }, { assetGroupAssetOperation: { create: { assetGroup: group, asset: pic(m.square, 'Square picture'), fieldType: 'SQUARE_MARKETING_IMAGE' } } });
  const brand = asset({ textAsset: { text: m.brand } }), logo = pic(m.logo, 'Logo');
  const r = await d.call('googleAds:mutate', { mutateOperations: [
    { campaignBudgetOperation: { create: { resourceName: `${c}/campaignBudgets/-1`, name: `${m.name} ${Date.now()}`, amountMicros: micros(m.budget, d.cur), deliveryMethod: 'STANDARD', explicitlyShared: false } } },
    { campaignOperation: { create: { resourceName: camp, name: m.name, status: 'PAUSED', advertisingChannelType: 'PERFORMANCE_MAX', campaignBudget: `${c}/campaignBudgets/-1`, maximizeConversions: {}, brandGuidelinesEnabled: true, containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING' } } },
    { campaignCriterionOperation: { create: { campaign: camp, location: { geoTargetConstant: geo } } } }, ...made,
    { campaignAssetOperation: { create: { campaign: camp, asset: brand, fieldType: 'BUSINESS_NAME' } } }, { campaignAssetOperation: { create: { campaign: camp, asset: logo, fieldType: 'LOGO' } } },
    { assetGroupOperation: { create: { resourceName: group, campaign: camp, name: m.name, finalUrls: [m.url], status: 'ENABLED' } } }, ...tied, ...m.words.map(t => ({ assetGroupSignalOperation: { create: { assetGroup: group, searchTheme: { text: t } } } }))] });
  const l = r.mutateOperationResponses || [], ref = (k: string) => l.map((x: any) => x[k]?.resourceName).find(Boolean) as string; return { ext: String(ref('campaignResult')).split('/').pop()!, name: m.name, status: 'Paused', budget: m.budget, ref: ref('campaignBudgetResult'), goal: 'Performance Max' };
}

/* ---- Display at Google: pictures on other websites ---- */
type Show = Omit<Max, 'words'> & { goal: string };
async function showMake(d: any, acc: { id: string }, m: Show): Promise<Camp> {
  const c = `customers/${acc.id}`, camp = `${c}/campaigns/-2`, group = `${c}/adGroups/-3`, geo = (await d.suggest(m.where || m.country, m.country))[0]; if (!geo) throw new OutError('Google does not know this place'); const tag = Date.now().toString(36), T = (text: string) => ({ text }), pics = ([['wide', 'Wide picture', -10], ['square', 'Square picture', -11], ['logo', 'Logo', -12]] as const).map(([k, name, i]) => ({ r: `${c}/assets/${i}`, name: `${name} ${tag}`, data: m[k].data.toString('base64') }));
  const r = await d.call('googleAds:mutate', { mutateOperations: [
    { campaignBudgetOperation: { create: { resourceName: `${c}/campaignBudgets/-1`, name: `${m.name} ${Date.now()}`, amountMicros: micros(m.budget, d.cur), deliveryMethod: 'STANDARD', explicitlyShared: false } } },
    { campaignOperation: { create: { resourceName: camp, name: m.name, status: 'PAUSED', advertisingChannelType: 'DISPLAY', campaignBudget: `${c}/campaignBudgets/-1`, ...(m.goal === 'Leads' ? { maximizeConversions: {} } : { targetSpend: {} }), networkSettings: { targetGoogleSearch: false, targetSearchNetwork: false, targetContentNetwork: true }, containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING' } } },
    { campaignCriterionOperation: { create: { campaign: camp, location: { geoTargetConstant: geo } } } }, ...pics.map(p => ({ assetOperation: { create: { resourceName: p.r, name: p.name, type: 'IMAGE', imageAsset: { data: p.data } } } })),
    { adGroupOperation: { create: { resourceName: group, name: m.name, campaign: camp, status: 'ENABLED', type: 'DISPLAY_STANDARD' } } },
    { adGroupAdOperation: { create: { adGroup: group, status: 'ENABLED', ad: { finalUrls: [m.url], responsiveDisplayAd: { marketingImages: [{ asset: pics[0]!.r }], squareMarketingImages: [{ asset: pics[1]!.r }], squareLogoImages: [{ asset: pics[2]!.r }], headlines: m.heads.map(T), longHeadline: T(m.long), descriptions: m.texts.map(T), businessName: m.brand } } } } }] });
  const l = r.mutateOperationResponses || [], ref = (k: string) => l.map((x: any) => x[k]?.resourceName).find(Boolean) as string; return { ext: String(ref('campaignResult')).split('/').pop()!, name: m.name, status: 'Paused', budget: m.budget, ref: ref('campaignBudgetResult'), goal: 'Display' };
}

/* ---- TikTok ---- */
const utc = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' '), TTLABEL = ['LEARN_MORE', 'SIGN_UP', 'CONTACT_US', 'BOOK_NOW', 'SHOP_NOW', 'GET_QUOTE'];
const every = async (u: Use, path: string, get: Record<string, unknown>) => { const l: any[] = []; for (let page = 1; page <= 20; page++) { const r = await tik(u, path, { get: { ...get, page, page_size: 100 } }); l.push(...r.list || []); if (page >= n(r.page_info?.total_page)) break } return l };
DESKS.tiktok = { key: 'tiktokads', name: 'TikTok',
  open: async (_at, p) => ({ cur: p.it.currency || 'USD', call: async () => { throw new Error('unused') } }),
  read: async (d, p, from, to) => {
    const camps = (await every(p.u, 'campaign/get/', { advertiser_id: p.it.id })).map(x => ({ ext: String(x.campaign_id), name: String(x.campaign_name), status: /DELETE/.test(x.secondary_status || '') ? 'Ended' as const : x.operation_status === 'ENABLE' ? 'Active' as const : 'Paused' as const, budget: ['BUDGET_MODE_DAY', 'BUDGET_MODE_DYNAMIC_DAILY_BUDGET'].includes(x.budget_mode) && n(x.budget) > 0 ? minor(x.budget, d.cur) : null }));
    // TikTok gives at most thirty days at once when they are parted by day.
    const days: Day[] = [], DAY = 864e5; for (let a = Date.parse(from); a <= Date.parse(to); a += 30 * DAY) { const s = new Date(a).toISOString().slice(0, 10), e = new Date(Math.min(Date.parse(to), a + 29 * DAY)).toISOString().slice(0, 10);
      for (const x of await every(p.u, 'report/integrated/get/', { advertiser_id: p.it.id, report_type: 'BASIC', service_type: 'AUCTION', data_level: 'AUCTION_CAMPAIGN', dimensions: ['campaign_id', 'stat_time_day'], metrics: ['campaign_name', 'spend', 'impressions', 'clicks', 'conversion'], start_date: s, end_date: e })) { const ext = String(x.dimensions.campaign_id), k = x.metrics || {}; days.push({ ext, name: k.campaign_name || camps.find(c => c.ext === ext)?.name || ext, day: String(x.dimensions.stat_time_day).slice(0, 10), spend: minor(k.spend, d.cur), impressions: n(k.impressions), clicks: n(k.clicks), leads: n(k.conversion), value: 0 }) } }
    return { camps, days };
  },
  state: async (_d, p, c, on) => { await tik(p.u, 'campaign/status/update/', { json: { advertiser_id: p.it.id, campaign_ids: [c.ext_id], operation_status: on ? 'ENABLE' : 'DISABLE' } }) },
  money: async (d, p, c, budget) => { if (c.budget === null) fail(409, 'The budget of this campaign can only be changed at the ad network'); await tik(p.u, 'campaign/update/', { json: { advertiser_id: p.it.id, campaign_id: c.ext_id, budget: Number(major(budget, d.cur)) } }) } };
const send = async (u: Use, acc: string, f: File, kind: 'image' | 'video') => { const b = new FormData(); b.set('advertiser_id', acc); b.set('upload_type', 'UPLOAD_BY_FILE'); b.set(kind + '_signature', createHash('md5').update(f.data).digest('hex')); b.set('file_name', `${Date.now().toString(36)}-${f.name.replace(/[^\w.-]+/g, '-').slice(-60)}`); b.set(kind + '_file', new Blob([new Uint8Array(f.data)], { type: f.type }), kind === 'video' ? 'video.mp4' : f.type === 'image/png' ? 'cover.png' : 'cover.jpg'); return await tik(u, `file/${kind}/ad/upload/`, { body: b }) };
type TtMake = { name: string; budget: number; places: string[]; url: string; text: string; label: string; who: { id: string; type: string; bc: string }; video: File; cover: File | null; from: Date; to: Date | null };
async function ttMake(u: Use, acc: { id: string }, cur: string, m: TtMake): Promise<Camp> {
  const advertiser_id = acc.id, up = await send(u, acc.id, m.video, 'video'), video = String((Array.isArray(up) ? up[0] : up)?.video_id || ''); if (!video) throw new OutError('TikTok did not accept the video'); let cover = m.cover ? String((await send(u, acc.id, m.cover, 'image')).image_id || '') : '';
  // Without a picture of our own TikTok proposes one from the video, as soon as it has read it.
  for (let i = 0; !cover && i < 6; i++) { if (i) await pause(2500); try { cover = String((await tik(u, 'file/video/suggestcover/', { get: { advertiser_id, video_id: video, poster_number: 1 } })).list?.[0]?.id || '') } catch (e) { if (i === 5 || !(e instanceof TikError)) throw e } } if (!cover) throw new OutError('TikTok is still reading the video. Try again in a few minutes, or add a cover picture.');
  const key = () => String(Date.now()) + String(Math.floor(Math.random() * 1e4)).padStart(4, '0'), camp = String((await tik(u, 'campaign/create/', { json: { advertiser_id, request_id: key(), campaign_name: m.name, objective_type: 'TRAFFIC', budget_mode: 'BUDGET_MODE_DAY', budget: Number(major(m.budget, cur)), budget_optimize_on: true, operation_status: 'DISABLE' } })).campaign_id);
  try {
    const g = String((await tik(u, 'adgroup/create/', { json: { advertiser_id, request_id: key(), campaign_id: camp, adgroup_name: m.name, promotion_type: 'WEBSITE', placement_type: 'PLACEMENT_TYPE_NORMAL', placements: ['PLACEMENT_TIKTOK'], location_ids: m.places, billing_event: 'CPC', optimization_goal: 'CLICK', bid_type: 'BID_TYPE_NO_BID', pacing: 'PACING_MODE_SMOOTH', ...(m.to ? { schedule_type: 'SCHEDULE_START_END', schedule_end_time: utc(m.to) } : { schedule_type: 'SCHEDULE_FROM_NOW' }), schedule_start_time: utc(m.from), operation_status: 'ENABLE' } })).adgroup_id);
    await tik(u, 'ad/create/', { json: { advertiser_id, adgroup_id: g, creatives: [{ ad_name: m.name, ad_text: m.text, ad_format: 'SINGLE_VIDEO', identity_id: m.who.id, identity_type: m.who.type, ...(m.who.type === 'BC_AUTH_TT' ? { identity_authorized_bc_id: m.who.bc } : {}), video_id: video, image_ids: [cover], call_to_action: m.label, landing_page_url: m.url, operation_status: 'ENABLE' }] } });
  } catch (e) { await tik(u, 'campaign/status/update/', { json: { advertiser_id, campaign_ids: [camp], operation_status: 'DELETE' } }).catch(() => {}); throw e }
  return { ext: camp, name: m.name, status: 'Paused', budget: m.budget, goal: 'Website visits' };
}

const B = '/api/accounts/:acc/ads-make', list = (v: unknown, max: number, len: number, name: string) => String(v || '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, max).map(s => s.length > len ? fail(400, 'This text is too long', name) as never : s);
const day = (v: unknown, name: string) => { if (!v) return null; const d = new Date(String(v) + 'T00:00:00Z'); return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !isNaN(+d) ? d : fail(400, 'Enter a date', name) };
export default async function (app: FastifyInstance) {
  /** What the form of a network needs, read live: campaign groups, lead forms, company sizes; or who speaks at TikTok. */
  // Files that are here already and that an ad can use: the media library, the films of the studio, and what was sent for posts.
  app.get('/api/accounts/:acc/ads-files', async r => {
    const c = await team(r, 'admin'), kind = oneOf((r.query as any).kind, ['image', 'video', 'document'] as const, 'a kind of file');
    return await tx(c.scope, q => q.all(kind === 'image' ? `select id, name, size::float8 as size, created_at from assets where type in ('image/png', 'image/jpeg') order by created_at desc limit 90` : kind === 'video' ? `select id, name, size::float8 as size, created_at from media_files where type = 'video/mp4' order by created_at desc limit 90` : `select id, name, size::float8 as size, created_at from media_files where type = 'application/pdf' order by created_at desc limit 90`));
  });
  app.get(B + '/:k', async r => {
    const c = await team(r, 'admin'), k = oneOf((r.params as any).k, ['linkedin', 'tiktok', 'microsoft'], 'a platform'), e = await enter(here(c), k), u = e.p.u, id = e.p.it.id; await limit('ax-form:' + c.account.id, 60, 5); if (k === 'microsoft') return { currency: e.d.cur, langs: MSLANGS };
    if (k === 'tiktok') return { currency: e.d.cur, who: (await say(tik(u, 'identity/get/', { get: { advertiser_id: id, page: 1, page_size: 100 } }))).identity_list?.map((x: any) => ({ id: String(x.identity_id), type: String(x.identity_type), bc: String(x.identity_authorized_bc_id || ''), name: String(x.display_name || '') })) || [], labels: TTLABEL };
    const [g, f, sizes] = await Promise.all([say(li(u, `adAccounts/${id}/adCampaignGroups?q=search&pageSize=100`)), li(u, `leadForms?q=owner&owner=(sponsoredAccount:${enc(urn('sponsoredAccount', id))})&count=100&start=0`).catch(() => null), facet(u, 'sizes', '').catch(() => [])]);
    return { currency: e.d.cur, groups: (g.elements || []).filter((x: any) => x.status === 'ACTIVE').map((x: any) => ({ id: String(x.id), name: x.name })), forms: f ? (f.elements || []).filter((x: any) => x.state !== 'ARCHIVED' && x.state !== 'DRAFT').map((x: any) => ({ id: `urn:li:adForm:${x.id}`, name: x.name })) : null, sizes, labels: LILABEL };
  });
  app.get(B + '/:k/find', async r => {
    const c = await team(r, 'admin'), k = oneOf((r.params as any).k, ['linkedin', 'tiktok', 'microsoft'], 'a platform'), z = r.query as any, q = text(z.q, 'what you look for', 80, 2, 'q'), e = await enter(here(c), k); await limit('ax-find:' + c.account.id, 120, 5); if (k === 'microsoft') return await say(msPlaces(msFor(here(c), e.p), q)); if (k === 'linkedin') return await say(facet(e.p.u, oneOf(z.kind, ['places', 'titles', 'industries', 'skills'], 'a list'), q));
    const all = (await say(regions(e.p.u, e.p.it.id))), name = new Map(all.map(x => [x.id, x.name])), low = q.toLowerCase(); return all.filter(x => x.name.toLowerCase().includes(low)).sort((a, b) => a.name.length - b.name.length).slice(0, 25).map(x => ({ urn: x.id, name: x.up && name.get(x.up) ? `${x.name}, ${name.get(x.up)}` : x.name }));
  });
  app.post(B, async r => {
    const c = await team(r, 'admin'), b = r.body as any, kind = oneOf(b?.provider, ['linkedin', 'tiktok', 'max', 'display', 'microsoft'], 'a platform'), k = kind === 'max' || kind === 'display' ? 'google' : kind, at: At = here(c), e = await enter(at, k), cur = e.d.cur as string, budget = minor(b.budget, cur), name = text(b.name, 'a name', 120, 1, 'name'); if (!(budget > 0) || budget > 1e10) fail(400, 'Enter an amount', 'budget'); if (b.fair !== true) fail(400, 'Confirm that this is not political advertising', 'fair');
    const TAKES = { image: [/^image\/(png|jpeg)$/, 'Add a picture, JPEG or PNG', 30e6], video: [/^video\/(mp4|quicktime)$/, 'Add a video, MP4', 200e6], document: [/^application\/pdf$/, 'Add a document, PDF', 100e6] } as const;
    const file = async (v: unknown, type: keyof typeof TAKES, field: string, need = true): Promise<File | null> => { const [re, say, most] = TAKES[type]; if (!v) return need ? fail(400, say, field) : null; return await tx(c.scope, q => adFile(q, id(v), re, most)) || fail(400, say, field) };
    const now = new Date(), from = day(b.from, 'from'), to = day(b.to, 'to'), start = from && +from > +now ? from : new Date(+now + 60_000); if (to && +to <= +start) fail(400, 'The last day has to be after the first one', 'to'); const country = /^[A-Z]{2}$/.test(String(b.country || '').toUpperCase()) ? String(b.country).toUpperCase() : ['tiktok', 'microsoft'].includes(kind) ? '' : fail(400, 'Enter the two letters of the country', 'country');
    let go: () => Promise<Camp>;
    if (kind === 'linkedin') {
      const ad = oneOf(b.kind || 'picture', Object.keys(LIKINDS) as (keyof typeof LIKINDS)[], 'a kind of ad'), goal = oneOf(b.goal, LIGOALS[ad], 'a goal'), aim: LiMake['aim'] = {}; for (const f of Object.keys(FACETS) as Facet[]) { const l = Array.isArray(b.aim?.[f]) ? b.aim[f].slice(0, 100).map(String) : []; if (l.some((x: string) => !/^urn:li:[A-Za-z]+:[\w(),:%.-]{1,80}$/.test(x))) fail(400, 'Choose from the list', f); if (l.length) aim[f] = l } if (!aim.places) fail(400, 'Choose at least one place', 'places');
      const bidBy = oneOf(ad === 'document' || goal === 'Video views' ? 'auto' : b.bidBy || 'auto', ['auto', 'CPC', 'CPM'] as const, 'a way to pay'), bid = bidBy === 'auto' ? 0 : minor(b.bid, cur); if (bidBy !== 'auto' && !(bid > 0)) fail(400, 'Enter an amount', 'bid'); if (ad === 'text' && bidBy === 'auto') fail(400, 'A text ad needs a bid of your own', 'bidBy'); const lead = goal === 'Leads', form = lead ? /^urn:li:adForm:\d+$/.test(String(b.form)) ? String(b.form) : fail(400, 'Choose a lead form', 'form') : '';
      const m: LiMake = { name, goal, kind: ad, group: /^\d+$/.test(String(b.group || '')) ? String(b.group) : '', budget, bid, bidBy, from: +start, to: to ? +to : null, country, lang: /^[a-z]{2}$/.test(String(b.lang || 'en')) ? String(b.lang || 'en') : 'en', aim, head: text(b.heads, 'a headline', ad === 'text' ? 25 : 200, 1, 'heads'), text: text(b.texts, 'the text of the ad', ad === 'text' ? 75 : 3000, 1, 'texts'), label: oneOf(b.label || 'LEARN_MORE', lead ? LEADLABEL : LILABEL, 'a button'), url: (lead && !b.url) || ad === 'document' ? '' : web(b.url), form, picture: ad === 'picture' || ad === 'text' ? await file(b.picture, 'image', 'picture', ad === 'picture') : null, file: ad === 'video' ? await file(b.video, 'video', 'video') : ad === 'document' ? await file(b.document, 'document', 'document') : null };
      if (ad === 'picture' && !m.url) fail(400, 'Enter a full web address', 'url'); go = () => liMake(e.p.u, e.p.it, cur, m);
    } else if (kind === 'tiktok') {
      const places = Array.isArray(b.places) ? b.places.slice(0, 50).map(String) : []; if (!places.length || places.some((x: string) => !/^\d+$/.test(x))) fail(400, 'Choose at least one place', 'places'); if (/\p{Extended_Pictographic}/u.test(name)) fail(400, 'TikTok does not allow emoji in the name', 'name'); const who = (await say(tik(e.p.u, 'identity/get/', { get: { advertiser_id: e.p.it.id, page: 1, page_size: 100 } }))).identity_list?.find((x: any) => String(x.identity_id) === String(b.who)) || fail(400, 'Choose who the ad comes from', 'who');
      const m: TtMake = { name, budget, places, url: web(b.url), text: text(b.texts, 'the text of the ad', 100, 1, 'texts'), label: oneOf(b.label || 'LEARN_MORE', TTLABEL, 'a button'), who: { id: String(who.identity_id), type: String(who.identity_type), bc: String(who.identity_authorized_bc_id || '') }, video: (await file(b.video, 'video', 'video'))!, cover: await file(b.picture, 'image', 'picture', false), from: start, to }; go = () => ttMake(e.p.u, e.p.it, cur, m);
    } else if (kind === 'microsoft') {
      const places = Array.isArray(b.places) ? b.places.slice(0, 50).map(String) : []; if (!places.length || places.some((x: string) => !/^\d+$/.test(x))) fail(400, 'Choose at least one place', 'places'); const bid = minor(b.bid, cur); if (!(bid > 0) || bid > budget) fail(400, 'Enter an amount that is not above the budget', 'bid');
      const m: MsMake = { name, budget, bid, lang: oneOf(b.lang || 'English', MSLANGS, 'a language'), places, url: web(b.url), heads: list(b.heads, 15, 30, 'heads'), texts: list(b.texts, 4, 90, 'texts'), words: list(b.words, 50, 80, 'words'), goal: 'Website visits' }; if (m.heads.length < 3) fail(400, 'Microsoft needs at least three headlines', 'heads'); if (m.texts.length < 2) fail(400, 'Microsoft needs at least two descriptions', 'texts'); if (!m.words.length) fail(400, 'Enter at least one search word', 'words'); go = () => msMake(msFor(at, e.p), e.p.it as any, cur, m);
    } else {
      const show = kind === 'display', m: Max = { name, budget, url: web(b.url), brand: text(b.brand, 'the name of the business', 25, 1, 'brand'), heads: list(b.heads, show ? 5 : 15, 30, 'heads'), long: text(b.long, 'a long headline', 90, 1, 'long'), texts: list(b.texts, 5, 90, 'texts'), words: list(b.words, 25, 80, 'words'), where: maybe(b.where, 'where', 100) || '', country, wide: (await file(b.wide, 'image', 'wide'))!, square: (await file(b.picture, 'image', 'picture'))!, logo: (await file(b.logo, 'image', 'logo'))! };
      if (m.heads.length < (show ? 1 : 3)) fail(400, show ? 'Enter a headline' : 'Google needs at least three headlines', 'heads'); if (m.texts.length < (show ? 1 : 2)) fail(400, show ? 'Enter a description' : 'Google needs at least two descriptions', 'texts'); if (!like(m.wide.data, 1.91, show ? 0.01 : 0.03)) fail(400, 'This picture has to be about twice as wide as high, for example 1200 by 628', 'wide'); if (!like(m.square.data, 1, show ? 0.01 : 0.03)) fail(400, 'This picture has to be square, for example 1200 by 1200', 'picture'); if (!like(m.logo.data, 1, show ? 0.01 : 0.03) || sizeOf(m.logo.data)!.w < 128) fail(400, 'The logo has to be square and at least 128 by 128', 'logo'); const goal = show ? oneOf(b.goal || 'Website visits', ['Website visits', 'Leads'], 'a goal') : ''; go = () => show ? showMake(e.d, e.p.it, { ...m, goal }) : maxMake(e.d, e.p.it, m);
    }
    sure(b, budget); await limit('gr-admake:' + c.account.id, 10, 10); const x = await say(go()); return await tx(c.scope, async q => { await audit(q, r, c.me, 'Made an ad campaign', `${name}, ${major(budget, cur)} ${cur}`, { agency: c.agency.id, account: c.account.id }); return await putCamp(q, at, k, e.p.it.id, cur, x) });
  });
}
/** The places of TikTok are one long list. It is kept for an hour. */
const kept = new Map<string, { at: number; l: { id: string; name: string; up: string }[] }>();
async function regions(u: Use, acc: string): Promise<{ id: string; name: string; up: string }[]> { const k = kept.get(acc); if (k && k.at > Date.now() - 3600_000) return k.l; const l = ((await tik(u, 'tool/region/', { get: { advertiser_id: acc, placements: ['PLACEMENT_TIKTOK'], objective_type: 'TRAFFIC', promotion_type: 'WEBSITE', level_range: 'ALL', language: 'en' } })).region_info || []).map((x: any) => ({ id: String(x.location_id), name: String(x.name), up: String(x.parent_id || '') })); if (kept.size > 50) kept.clear(); kept.set(acc, { at: Date.now(), l }); return l }
