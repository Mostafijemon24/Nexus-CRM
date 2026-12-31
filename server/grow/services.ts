// The outside services of marketing and reputation: what they are for, what they need, and how we find out whose login it is.
import { service } from '../connections.ts';
import { good, out, OutError } from '../out.ts';
import { GRAPH } from '../meta/graph.ts';

/** One version for everything that goes to Meta. The changes of v24 to v27 were checked for every address used here: nothing that is used has gone. */
export const FB = GRAPH, LI = 'https://api.linkedin.com/rest', ADS = 'https://googleads.googleapis.com/v26', PLACES = 'https://places.googleapis.com/v1', THREADS = 'https://graph.threads.net/v1.0', BSKY = 'https://bsky.social/xrpc';
export const LIH = { 'linkedin-version': '202607', 'x-restli-protocol-version': '2.0.0' };
const GOOGLE = 'Google shows a warning to people outside your organisation until your program is verified.';

service('gr_facebook', { name: 'Facebook and Instagram', about: 'Publish posts, read numbers and comments, and read and answer recommendations of your page. Instagram needs a business account that is linked to the page.', icon: 'facebook',
  oauth: { provider: 'facebook', scope: 'pages_show_list,pages_read_engagement,pages_manage_posts,pages_manage_engagement,pages_read_user_content,read_insights,instagram_basic,instagram_content_publish,instagram_manage_comments,instagram_manage_insights' },
  approval: 'Until Meta has reviewed your program (app review and business verification), only people with a role in it can connect their pages.',
  check: async u => {
    const m = good(await u.call(`${FB}/me?fields=name`)), l = good(await u.call(`${FB}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username}&limit=100`)).data || []; if (!l.length) throw new OutError('This person does not manage a Facebook page');
    u.secret.pages = Object.fromEntries(l.map((p: any) => [p.id, p.access_token])); return { label: m.name, config: { pages: l.map((p: any) => ({ id: p.id, name: p.name, ig: p.instagram_business_account?.id || null, ig_name: p.instagram_business_account?.username || null })) } };
  } });
service('gr_linkedin', { name: 'LinkedIn page', about: 'Publish posts on the page of your company and read their numbers.', icon: 'share-2', oauth: { provider: 'linkedin', scope: 'r_organization_social w_organization_social rw_organization_admin' },
  approval: 'LinkedIn has to accept your program for its Community Management API before anybody can connect a page.',
  check: async u => {
    const l = good(await u.call(`${LI}/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=50`, { headers: LIH })).elements || [], orgs = []; for (const e of l.slice(0, 20)) { const urn = e.organization || e.organizationTarget, r = await u.call(`${LI}/organizations/${String(urn).split(':').pop()}`, { headers: LIH }); orgs.push({ id: urn, name: r.json?.localizedName || urn }) }
    if (!orgs.length) throw new OutError('This person does not manage a LinkedIn page'); return { label: orgs.map(o => o.name).join(', '), config: { orgs } };
  } });
service('gr_business', { name: 'Google Business Profile', about: 'Read and answer Google reviews, publish posts, and change hours, description and photos.', icon: 'store', oauth: { provider: 'google', scope: 'https://www.googleapis.com/auth/business.manage' },
  approval: 'Google has to unlock the Business Profile APIs for your project first. You ask for it with a form; without it the allowed number of requests is zero. ' + GOOGLE,
  check: async u => {
    const places: any[] = [], names: string[] = []; for (const a of (good(await u.call('https://mybusinessaccountmanagement.googleapis.com/v1/accounts?pageSize=20')).accounts || [])) { names.push(a.accountName); const l = good(await u.call(`https://mybusinessbusinessinformation.googleapis.com/v1/${a.name}/locations?pageSize=100&readMask=name,title,storefrontAddress,metadata`)).locations || []; for (const x of l) if (!places.some(p => p.loc === x.name)) places.push({ id: `${a.name}/${x.name}`, loc: x.name, name: [x.title, x.storefrontAddress?.locality].filter(Boolean).join(', '), review: x.metadata?.newReviewUri || null, map: x.metadata?.mapsUri || null }) }
    if (!places.length) throw new OutError('This person does not manage a business on Google'); return { label: names[0] || 'Google', config: { places } };
  } });
service('gr_youtube', { name: 'YouTube', about: 'Upload videos to your channel and read their numbers.', icon: 'video', oauth: { provider: 'google', scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly' },
  approval: 'Videos stay private until YouTube has audited your program. ' + GOOGLE,
  check: async u => { const l = good(await u.call('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true')).items || []; if (!l.length) throw new OutError('This Google account has no YouTube channel'); return { label: l[0].snippet.title, config: { channels: l.map((c: any) => ({ id: c.id, name: c.snippet.title })) } } } });
service('gr_tiktok', { name: 'TikTok', about: 'Publish videos on your TikTok account.', icon: 'video', oauth: { provider: 'tiktok', scope: 'user.info.basic video.publish' },
  approval: 'Until TikTok has audited your program, everything it publishes can be seen only by the owner of the account.',
  check: async u => { const m = good(await u.call('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name')).data?.user; if (!m) throw new OutError('TikTok did not say whose account this is'); return { label: m.display_name, config: { me: { id: m.open_id, name: m.display_name } } } } });
service('gr_x', { name: 'X', about: 'Publish posts with pictures or a video, and read their numbers.', icon: 'share-2', oauth: { provider: 'x', scope: 'tweet.read tweet.write users.read media.write offline.access' },
  approval: 'X charges the owner of the program for the use of its API, and limits how many posts can be made.',
  check: async u => { const m = good(await u.call('https://api.x.com/2/users/me')).data; return { label: '@' + m.username, config: { me: { id: m.id, name: '@' + m.username } } } } });
service('gr_threads', { name: 'Threads', about: 'Publish posts on Threads and read their numbers.', icon: 'share-2', oauth: { provider: 'threads', scope: 'threads_basic threads_content_publish threads_manage_replies threads_manage_insights' },
  approval: 'Until Meta has reviewed your program, only its testers can connect their account. The sign-in is valid for 60 days and is renewed by itself.',
  check: async u => { const m = good(await u.call(`${THREADS}/me?fields=id,username`)); return { label: '@' + m.username, config: { me: { id: m.id, name: '@' + m.username } } } } });
service('gr_pinterest', { name: 'Pinterest', about: 'Publish pictures on one of your boards.', icon: 'image', oauth: { provider: 'pinterest', scope: 'boards:read pins:read pins:write user_accounts:read' },
  approval: 'With trial access from Pinterest, only you see the pins. Pinterest has to give your program standard access.',
  check: async u => { const m = good(await u.call('https://api.pinterest.com/v5/user_account')), b = good(await u.call('https://api.pinterest.com/v5/boards?page_size=100')).items || []; if (!b.length) throw new OutError('Make a board on Pinterest first'); return { label: m.username, config: { boards: b.map((x: any) => ({ id: x.id, name: x.name })) } } } });
export const skyLogin = async (user: string, pass: string) => good(await out(`${BSKY}/com.atproto.server.createSession`, { json: { identifier: user.replace(/^@/, ''), password: pass } }));
service('gr_bluesky', { name: 'Bluesky', about: 'Publish posts with pictures and read their numbers.', icon: 'share-2', keys: [['user', 'Name', false, 'For example yourbusiness.bsky.social'], ['pass', 'App password', true, 'Make one in Bluesky under Settings, Privacy and security, App passwords. Do not use your main password.']],
  check: async u => { const s = await skyLogin(u.config.user, u.secret.pass); return { label: s.handle, config: { me: { id: s.did, name: '@' + s.handle } } } } });

service('gr_metaads', { name: 'Meta ads', about: 'Read campaigns on Facebook and Instagram and what they cost, start and pause them, and change budgets.', icon: 'megaphone', oauth: { provider: 'facebook', scope: 'ads_read,ads_management,pages_show_list,pages_manage_ads' },
  approval: 'Until Meta has reviewed your program and given it advanced access to ads, only people with a role in it can connect.',
  check: async u => { const m = good(await u.call(`${FB}/me?fields=name`)), l = good(await u.call(`${FB}/me/adaccounts?fields=id,name,currency&limit=100`)).data || []; if (!l.length) throw new OutError('This person has no ad account at Meta'); const p = await u.call(`${FB}/me/accounts?fields=id,name&limit=100`); return { label: m.name, config: { accounts: l.map((a: any) => ({ id: a.id, name: a.name || a.id, currency: a.currency })), pages: (p.json?.data || []).map((x: any) => ({ id: x.id, name: x.name })) } } } });
service('gr_adstoken', { name: 'Google Ads developer token', about: 'Google gives this token to the owner of a manager account, under Tools, API Center. It is needed besides the sign-in.', icon: 'key', level: 'both', keys: [['login', 'Number of the manager account', false, 'Ten digits, for example 123-456-7890'], ['token', 'Developer token', true]],
  approval: 'A new token reaches only test accounts. Google has to approve it for basic access before it works with real campaigns.', check: async u => { const n = String(u.config.login).replace(/\D/g, ''); if (n.length !== 10) throw new OutError('The number of the manager account has ten digits'); return { label: n, config: { login: n } } } });
service('gr_googleads', { name: 'Google Ads', about: 'Read campaigns and what they cost, start and pause them, and change budgets.', icon: 'megaphone', oauth: { provider: 'google', scope: 'https://www.googleapis.com/auth/adwords' }, approval: 'Besides this sign-in Google asks for a developer token. ' + GOOGLE });
service('gr_linkedinads', { name: 'LinkedIn ads', about: 'Read campaigns and what they cost, start and pause them, and change budgets.', icon: 'megaphone', oauth: { provider: 'linkedin', scope: 'r_ads rw_ads r_ads_reporting' },
  approval: 'LinkedIn has to accept your program for its Advertising API. Development access works with five ad accounts.',
  check: async u => { const l = good(await u.call(`${LI}/adAccounts?q=search&pageSize=100`, { headers: LIH })).elements || []; if (!l.length) throw new OutError('This person has no ad account at LinkedIn'); return { label: l[0].name, config: { accounts: l.map((a: any) => ({ id: String(a.id), name: a.name, currency: a.currency })) } } } });
service('gr_search', { name: 'Google Search Console', about: 'Shows at which position your website stands in Google, and how often people see and click it.', icon: 'search', oauth: { provider: 'google', scope: 'https://www.googleapis.com/auth/webmasters.readonly' }, approval: GOOGLE,
  check: async u => { const l = (good(await u.call('https://www.googleapis.com/webmasters/v3/sites')).siteEntry || []).filter((s: any) => s.permissionLevel !== 'siteUnverifiedUser'); if (!l.length) throw new OutError('This Google account has no website in Search Console'); return { label: l[0].siteUrl.replace(/^sc-domain:|^https?:\/\/|\/$/g, ''), config: { sites: l.map((s: any) => ({ id: s.siteUrl, name: s.siteUrl.replace(/^sc-domain:/, '') })) } } } });
export const mask = (m: string) => ({ 'x-goog-fieldmask': m });
service('gr_places', { name: 'Google Places', about: 'Finds businesses near you and shows the public rating of others. Google charges your own Google Cloud account for each search.', icon: 'map-pin', level: 'both', keys: [['key', 'API key', true, 'Make it in the Google Cloud console and turn on Places API (New).']],
  check: async u => { good(await out(`${PLACES}/places:searchText`, { json: { textQuery: 'coffee', pageSize: 1 }, headers: { 'x-goog-api-key': u.secret.key, ...mask('places.id') } })); return { label: '••••' + String(u.secret.key).slice(-4) } } });
