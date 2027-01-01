// Microsoft Advertising (Bing): connect with own keys, campaigns with what they cost, a search campaign that is made paused, and results that are sent back.
// Addresses, headers and fields come from the official client github.com/BingAds/BingAds-Python-SDK (openapi_client, version 13.0.31) and from github.com/MicrosoftDocs/bingads. Nothing is taken from anywhere else.
import { gunzipSync } from 'node:zlib';
import { config } from '../config.ts';
import { unzip } from '../ai/know.ts';
import { connection, service, type Use } from '../connections.ts';
import { parseCsv } from '../csv.ts';
import { tx } from '../db.ts';
import { fail } from '../http.ts';
import { good, out, OutError, type Out } from '../out.ts';
import { DESKS, type Camp, type Day } from '../grow/ads.ts';
import { inside, major, minor, SOURCES, type At, type Pick } from '../grow/base.ts';

const HOST = { camp: 'https://campaign.api.bingads.microsoft.com/CampaignManagement/v13', cust: 'https://clientcenter.api.bingads.microsoft.com/CustomerManagement/v13', rep: 'https://reporting.api.bingads.microsoft.com/Reporting/v13' }, n = (v: unknown) => Number(String(v ?? '').replace(/[,%]/g, '')) || 0;
type Acc = { id: string; name: string; currency: string; customer: string; zone: string };
SOURCES.microsoftads = { kind: 'gr_microsoftads', list: c => c.accounts || [] };
service('gr_mstoken', { name: 'Microsoft Advertising developer token', about: 'Microsoft gives this token in its Developer Portal to people who have an account at Microsoft Advertising. It is needed besides the sign-in, and one is enough for all your clients.', icon: 'key', level: 'both', keys: [['token', 'Developer token', true]] });
service('gr_microsoftads', { name: 'Microsoft Advertising', about: 'Read campaigns on Bing and what they cost, make search campaigns, start and pause them, change budgets, and report results.', icon: 'megaphone', oauth: { provider: 'microsoft', scope: 'https://ads.microsoft.com/msads.manage offline_access' }, approval: 'Besides this sign-in Microsoft asks for a developer token.' });

/* ---- How it is asked ---- */
/** What was wrong, whether the whole request was refused or only a part of it. */
const wrong = (j: any): string => [...(j?.Errors || []), ...(j?.OperationErrors || []), ...(j?.BatchErrors || []), ...(j?.PartialErrors || []), ...(j?.NestedPartialErrors || []).flatMap((x: any) => x?.BatchErrors || (x ? [x] : []))].filter(Boolean).map((x: any) => String(x.Message || x.ErrorCode || '')).filter(Boolean).slice(0, 3).join(' ');
export const msOk = (r: Out): any => { const w = wrong(r.json); if (r.ok && !w) return r.json ?? {}; throw new OutError((w || `Microsoft refused this (${r.status})`).slice(0, 300), r.ok ? 400 : r.status, r.json) };
const tokenOf = async (at: At) => await connection(at, 'gr_mstoken') || await connection({ agency: at.agency }, 'gr_mstoken') || fail(409, 'The developer token of Microsoft Advertising is missing');
const ask = async (at: At, u: Use, url: string, json: object, acc?: Acc, method = 'POST') => msOk(await u.call(url, { method, json, headers: { developertoken: (await tokenOf(at)).secret.token, 'api-revision': '2026-11-09', ...(acc ? { customeraccountid: acc.id, customerid: acc.customer } : {}) }, ms: 60_000 }));
/** Everything of one ad account. */
export const msFor = (at: At, p: Pick) => { const a = p.it as Acc; return (path: string, json: object, method?: string) => ask(at, p.u, /^https:/.test(path) ? path : `${HOST.camp}/${path}`, json, a, method) };
/** The ad accounts of the person who signed in. They can only be read with the developer token. */
export async function msAccounts(at: At) {
  const u = await connection(at, 'gr_microsoftads') || fail(409, 'Microsoft Advertising is not connected'), me = String((await ask(at, u, `${HOST.cust}/User/Query`, { UserId: null })).User?.Id || ''); if (!me) throw new OutError('Microsoft did not say who signed in');
  const l = (await ask(at, u, `${HOST.cust}/Accounts/Search`, { Predicates: [{ Field: 'UserId', Operator: 'Equals', Value: me }], PageInfo: { Index: 0, Size: 1000 } })).Accounts || [], accounts: Acc[] = l.filter((x: any) => x && !/Inactive|Suspended/i.test(x.AccountLifeCycleStatus || '')).map((x: any) => ({ id: String(x.Id), name: String(x.Name || x.Number || x.Id), currency: String(x.CurrencyCode || 'USD'), customer: String(x.ParentCustomerId), zone: String(x.TimeZone || '') }));
  await tx(inside(at), q => q.all(`update connections set config = config || $2::jsonb, error = null, checked_at = now() where id = $1`, [u.row!.id, JSON.stringify({ accounts })])); return accounts.length;
}

/* ---- Campaigns and numbers ---- */
const date = (s: string) => { const [Year, Month, Day] = s.split('-').map(Number); return { Year, Month, Day } }, pause = (ms: number) => new Promise(ok => setTimeout(ok, ms)), WAIT = config.test ? 5 : 4000;
const COLS = ['TimePeriod', 'CampaignId', 'CampaignName', 'Spend', 'Impressions', 'Clicks', 'Conversions', 'Revenue'];
DESKS.microsoft = { key: 'microsoftads', name: 'Microsoft', accounts: msAccounts,
  open: async (at, p) => ({ cur: p.it.currency || 'USD', call: msFor(at, p) as any }),
  read: async (d, p, from, to) => {
    const camps: Camp[] = ((await d.call('Campaigns/QueryByAccountId', { AccountId: p.it.id, CampaignType: 'Search, Shopping, DynamicSearchAds, Audience, PerformanceMax' })).Campaigns || []).filter(Boolean).map((x: any) => ({ ext: String(x.Id), name: String(x.Name), status: x.Status === 'Active' || x.Status === 'BudgetPaused' ? 'Active' : x.Status === 'Deleted' || x.Status === 'Suspended' ? 'Ended' : 'Paused', budget: n(x.BudgetId) > 0 || x.BudgetType === 'LifetimeBudgetStandard' || !(n(x.DailyBudget) > 0) ? null : minor(x.DailyBudget, d.cur) }));
    // The numbers are a file that Microsoft writes first. Its address is good for five minutes.
    const i = (await d.call(`${HOST.rep}/GenerateReport/Submit`, { ReportRequest: { Type: 'CampaignPerformanceReportRequest', ReportName: 'Campaigns by day', Format: 'Csv', FormatVersion: '2.0', ReturnOnlyCompleteData: false, ExcludeReportHeader: true, ExcludeReportFooter: true, ExcludeColumnHeaders: false, Aggregation: 'Daily', Scope: { AccountIds: [p.it.id] }, Time: { CustomDateRangeStart: date(from), CustomDateRangeEnd: date(to) }, Columns: COLS } })).ReportRequestId;
    let s: any = null; for (let k = 0; k < 30 && s?.Status !== 'Success'; k++) { if (k) await pause(WAIT); s = (await d.call(`${HOST.rep}/GenerateReport/Poll`, { ReportRequestId: i })).ReportRequestStatus; if (s?.Status === 'Error') throw new OutError('Microsoft could not make the report. Try again later.') } if (s?.Status !== 'Success') throw new OutError('Microsoft is still writing the report. Try again in a few minutes.');
    const days: Day[] = []; if (s.ReportDownloadUrl) {
      if (!/^https:\/\//.test(s.ReportDownloadUrl)) throw new OutError('Microsoft gave no address for the report'); const r = await out(s.ReportDownloadUrl, { ms: 90_000 }); if (!r.ok) throw new OutError('The report could not be loaded', r.status); const [head, ...rows] = parseCsv((unzip(r.data, null) || r.data).toString('utf8')), c = (k: string) => head!.indexOf(k); if (!head || COLS.some(k => c(k) < 0)) throw new OutError('The report of Microsoft has another shape than expected');
      for (const x of rows) if (/^\d{4}-\d{2}-\d{2}$/.test(x[c('TimePeriod')]!)) days.push({ ext: x[c('CampaignId')]!, name: x[c('CampaignName')]!, day: x[c('TimePeriod')]!, spend: minor(n(x[c('Spend')]), d.cur), impressions: n(x[c('Impressions')]), clicks: n(x[c('Clicks')]), leads: n(x[c('Conversions')]), value: minor(n(x[c('Revenue')]), d.cur) });
    } return { camps, days };
  },
  state: async (d, p, c, on) => { await d.call('Campaigns', { AccountId: p.it.id, Campaigns: [{ Id: c.ext_id, Status: on ? 'Active' : 'Paused' }] }, 'PUT') },
  money: async (d, p, c, budget) => { if (c.budget === null) fail(409, 'The budget of this campaign can only be changed at the ad network'); await d.call('Campaigns', { AccountId: p.it.id, Campaigns: [{ Id: c.ext_id, DailyBudget: Number(major(budget, d.cur)) }] }, 'PUT') } };

/* ---- Places ---- */
type Place = { id: string; name: string; type: string };
let places: { at: number; l: Place[] } | null = null;
/** Countries, states and cities as Microsoft numbers them. The list is one file, the same for everybody, and is kept for a day. */
export async function msPlaces(call: ReturnType<typeof msFor>, find: string): Promise<{ urn: string; name: string }[]> {
  if (!places || places.at < Date.now() - 864e5) {
    const f = await call('GeoLocationsFileUrl/Query', { Version: '2.0', LanguageLocale: 'en', CompressionType: 'GZip' }); if (!/^https:\/\//.test(f.FileUrl || '')) throw new OutError('Microsoft gave no address for its list of places'); const r = await out(f.FileUrl, { ms: 90_000 }); if (!r.ok) throw new OutError('The list of places could not be loaded', r.status);
    const [head, ...rows] = parseCsv((r.data[0] === 0x1f ? gunzipSync(r.data, { maxOutputLength: 200e6 }) : r.data).toString('utf8')), [i, m, t, s] = ['Location Id', 'Bing Display Name', 'Location Type', 'Status'].map(k => head?.indexOf(k) ?? -1) as [number, number, number, number]; if (i < 0 || m < 0 || t < 0) throw new OutError('The list of places of Microsoft has another shape than expected');
    places = { at: Date.now(), l: rows.filter(x => ['Country', 'State', 'City', 'MetroArea', 'County'].includes(x[t]!) && (s < 0 || x[s] === 'Active')).map(x => ({ id: x[i]!, name: x[m]!.split('|').join(', '), type: x[t]! })) };
  }
  const low = find.toLowerCase(), RANK = ['Country', 'State', 'City', 'MetroArea', 'County']; return places.l.filter(x => x.name.toLowerCase().includes(low)).sort((a, b) => Number(b.name.toLowerCase().startsWith(low)) - Number(a.name.toLowerCase().startsWith(low)) || RANK.indexOf(a.type) - RANK.indexOf(b.type) || a.name.length - b.name.length).slice(0, 25).map(x => ({ urn: x.id, name: x.name }));
}

/* ---- A search campaign ---- */
/** The languages that Microsoft names for search ads. Some of its others are not open to everybody. */
export const MSLANGS = ['English', 'Danish', 'Dutch', 'Finnish', 'French', 'German', 'Italian', 'Norwegian', 'Portuguese', 'Spanish', 'Swedish', 'TraditionalChinese', 'All'];
export type MsMake = { name: string; budget: number; bid: number; lang: string; places: string[]; url: string; heads: string[]; texts: string[]; words: string[]; goal: string };
const first = (l: any, what: string) => { const i = l?.[0]; if (!i) throw new OutError(`Microsoft did not make the ${what}`); return String(i) };
export async function msMake(call: ReturnType<typeof msFor>, acc: Acc, cur: string, m: MsMake): Promise<Camp> {
  if (!acc.zone) throw new OutError('The time zone of the ad account is not known. Read the accounts again.'); const text = (t: string) => ({ Asset: { Type: 'TextAsset', Text: t } });
  const camp = first((await call('Campaigns', { AccountId: acc.id, Campaigns: [{ Name: m.name, Status: 'Paused', CampaignType: 'Search', BudgetType: 'DailyBudgetStandard', DailyBudget: Number(major(m.budget, cur)), TimeZone: acc.zone, Languages: [m.lang], BiddingScheme: { Type: 'MaxClicks', MaxCpc: { Amount: Number(major(m.bid, cur)) } } }] })).CampaignIds, 'campaign');
  try {
    await call('CampaignCriterions', { CriterionType: 'Targets', CampaignCriterions: m.places.map(i => ({ Type: 'BiddableCampaignCriterion', CampaignId: camp, Criterion: { Type: 'LocationCriterion', LocationId: i }, CriterionBid: { Type: 'BidMultiplier', Multiplier: 0 } })) });
    const group = first((await call('AdGroups', { CampaignId: camp, AdGroups: [{ Name: m.name, Status: 'Active', Network: 'OwnedAndOperatedAndSyndicatedSearch' }] })).AdGroupIds, 'ad group');
    await call('Keywords', { AdGroupId: group, Keywords: m.words.map(t => ({ Text: t, MatchType: 'Phrase', Status: 'Active' })) });
    first((await call('Ads', { AdGroupId: group, Ads: [{ Type: 'ResponsiveSearch', Status: 'Active', FinalUrls: [m.url], Headlines: m.heads.map(text), Descriptions: m.texts.map(text) }] })).AdIds, 'ad');
  } catch (e) { await call('Campaigns', { AccountId: acc.id, CampaignIds: [camp] }, 'DELETE').catch(() => {}); throw e } // no half campaign stays behind
  return { ext: camp, name: m.name, status: 'Paused', budget: m.budget, goal: m.goal };
}

/* ---- Results ---- */
const KIND: Record<string, string> = { lead: 'SubmitLeadForm', stage: 'Other', booked: 'BookAppointment', showed: 'Other', won: 'Purchase', paid: 'Purchase' };
/** The goals that take results from outside. tagged: Microsoft adds the number of the click to the address; without it nobody is recognized. */
export async function msGoals(call: ReturnType<typeof msFor>) {
  const l = (await call('ConversionGoals/QueryByIds', { ConversionGoalIds: null, ConversionGoalTypes: 'OfflineConversion' })).ConversionGoals || [], a = (await call('AccountProperties/Query', { AccountPropertyNames: ['MSCLKIDAutoTaggingEnabled'] })).AccountProperties || [];
  return { list: l.filter((x: any) => x?.Name && x.Status !== 'Deleted' && x.Status !== 'Paused').map((x: any) => ({ id: String(x.Name), name: String(x.Name) })), tagged: /^true$/i.test(String(a.find((x: any) => x?.Name === 'MSCLKIDAutoTaggingEnabled')?.Value)) };
}
export async function msGoal(call: ReturnType<typeof msFor>, event: string, name: string, cur: string) { first((await call('ConversionGoals', { ConversionGoals: [{ Type: 'OfflineConversion', Name: name, Status: 'Active', Scope: 'Account', CountType: event === 'paid' ? 'All' : 'Unique', ConversionWindowInMinutes: 129600, GoalCategory: KIND[event] || 'Other', Revenue: { Type: 'VariableValue', CurrencyCode: cur } }] })).ConversionGoalIds, 'goal'); return { id: name, name } }
export const msResult = (call: ReturnType<typeof msFor>, o: { goal: string; click: string; at: Date; money: { value: number; currency: string } | null }) => call('OfflineConversions/Apply', { OfflineConversions: [{ ConversionName: o.goal, MicrosoftClickId: o.click, ConversionTime: new Date(o.at).toISOString(), ...(o.money ? { ConversionValue: o.money.value, ConversionCurrencyCode: o.money.currency } : {}) }] });
