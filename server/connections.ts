// Logins at outside services. A module says which services it uses with service(); everything else (keys, sign-in, new tokens, errors) happens here.
import { barred, providerOf } from './law/hipaa.ts';
import { createHash, createHmac } from 'node:crypto';
import { config, baseHost, urlFor } from './config.ts';
import { open, seal } from './crypto.ts';
import { tx, type Q, type Scope } from './db.ts';
import { good, out, OutError, type Out } from './out.ts';

export type At = { agency: string; account?: string | null };
type Provider = { name: string; auth: string; token: string; more?: Record<string, string>; site: string; /** what the client ID is called there */ idName?: string; /** the keys go in the header */ basic?: boolean; /** PKCE */ proof?: boolean; /** scopes are parted by commas */ commas?: boolean; /** where a short token becomes a long one */ long?: (token: string, k: { id: string; secret: string }) => string; /** what else is entered with the keys: [name, label, how, help, choices]. A secret one is kept encrypted. */ extra?: [string, string, 'secret' | 'select', string, [string, string][]?][]; /** where this provider sends its news, once the keys are here */ hook?: (key: string) => string;
  /** this provider wants JSON with its own names, and answers with { code, data } */ ask?: (k: { id: string; secret: string }, form: Record<string, string>) => { url: string; json: object };
  /** the header in which the login goes, when it is not Authorization */ head?: string;
  /** uses the keys that were entered for this other provider */ same?: string };
/** Where people sign in. {tenant} and such are filled in from what was entered with the keys. */
export const PROVIDERS: Record<string, Provider> = {
  google: { name: 'Google', auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', more: { access_type: 'offline', prompt: 'consent' }, site: 'https://console.cloud.google.com/apis/credentials' },
  microsoft: { name: 'Microsoft', auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', site: 'https://entra.microsoft.com' },
  linkedin: { name: 'LinkedIn', auth: 'https://www.linkedin.com/oauth/v2/authorization', token: 'https://www.linkedin.com/oauth/v2/accessToken', site: 'https://www.linkedin.com/developers/apps' },
  facebook: { name: 'Meta', auth: 'https://www.facebook.com/v23.0/dialog/oauth', token: 'https://graph.facebook.com/v23.0/oauth/access_token', site: 'https://developers.facebook.com/apps', long: (t, k) => 'https://graph.facebook.com/v23.0/oauth/access_token?' + new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: k.id, client_secret: k.secret, fb_exchange_token: t }) },
  threads: { name: 'Threads', auth: 'https://threads.net/oauth/authorize', token: 'https://graph.threads.net/oauth/access_token', site: 'https://developers.facebook.com/apps', commas: true, long: (t, k) => 'https://graph.threads.net/access_token?' + new URLSearchParams({ grant_type: 'th_exchange_token', client_secret: k.secret, access_token: t }) },
  tiktok: { name: 'TikTok', auth: 'https://www.tiktok.com/v2/auth/authorize/', token: 'https://open.tiktokapis.com/v2/oauth/token/', site: 'https://developers.tiktok.com/apps', idName: 'client_key', commas: true },
  x: { name: 'X', auth: 'https://x.com/i/oauth2/authorize', token: 'https://api.x.com/2/oauth2/token', site: 'https://developer.x.com', basic: true, proof: true },
  pinterest: { name: 'Pinterest', auth: 'https://www.pinterest.com/oauth/', token: 'https://api.pinterest.com/v5/oauth/token', site: 'https://developers.pinterest.com/apps', basic: true, commas: true },
  tiktokbiz: { name: 'TikTok for Business', auth: 'https://www.tiktok.com/v2/auth/authorize', token: 'https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/', site: 'https://business-api.tiktok.com/portal', idName: 'client_key', commas: true, head: 'Access-Token',
    ask: (k, f) => f.refresh_token ? { url: 'https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/refresh_token/', json: { client_id: k.id, client_secret: k.secret, grant_type: 'refresh_token', refresh_token: f.refresh_token } } : { url: 'https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/', json: { client_id: k.id, client_secret: k.secret, grant_type: 'authorization_code', auth_code: f.code, redirect_uri: f.redirect_uri } } },
  tiktokads: { name: 'TikTok for Business', same: 'tiktokbiz', auth: 'https://business-api.tiktok.com/portal/auth', token: 'https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/', site: 'https://business-api.tiktok.com/portal', idName: 'app_id', head: 'Access-Token', ask: (k, f) => ({ url: 'https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/', json: { app_id: k.id, secret: k.secret, auth_code: f.code } }) },
  slack: { name: 'Slack', auth: 'https://slack.com/oauth/v2/authorize', token: 'https://slack.com/api/oauth.v2.access', site: 'https://api.slack.com/apps' },
  quickbooks: { name: 'QuickBooks', auth: 'https://appcenter.intuit.com/connect/oauth2', token: 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', site: 'https://developer.intuit.com', basic: true, extra: [['env', 'Which keys are these?', 'select', 'Development keys only work with a test company.', [['production', 'Production keys'], ['sandbox', 'Development keys']]], ['verifier', 'Verifier token', 'secret', 'On the page Webhooks. Without it, changes arrive every 15 minutes.']], hook: k => '/hooks/books/quickbooks/' + k },
  xero: { name: 'Xero', auth: 'https://login.xero.com/identity/connect/authorize', token: 'https://identity.xero.com/connect/token', site: 'https://developer.xero.com/app/manage', basic: true, extra: [['hook', 'Webhooks key', 'secret', 'On the page Webhooks. Without it, changes arrive every 15 minutes.']], hook: k => '/hooks/books/xero/' + k },
  shopify: { name: 'Shopify', auth: '', token: '', site: 'https://dev.shopify.com/dashboard', hook: k => '/hooks/books/shopify/' + k }, // Every shop has its own sign-in address: server/books/shopify.ts
};
export type Service = {
  name: string; about: string; icon?: string;
  /** Sign-in at a provider: which one, and what we may do there. */
  oauth?: { provider: string; scope: string };
  /** Or keys that are typed in: [name, label, secret?, help?]. */
  keys?: [string, string, boolean?, string?][];
  /** Every person of the team connects their own, such as a calendar. */
  own?: boolean;
  /** For the agency itself too, or only there. */
  level?: 'account' | 'agency' | 'both';
  /** Asks the service whether this login works, and says whose it is. Throw when it does not. */
  check?: (use: Use) => Promise<{ label?: string; config?: object } | void>;
  /** Needs an approval from the other company before anybody except its owner can use it: said openly on the screen. */
  approval?: string;
  /** Not in the list of services: it has a screen of its own. */
  hidden?: boolean;
  /** Keeps the login itself instead of a row in connections. */
  /** What to keep from the address people came back with, and from what was entered with the keys. */
  conf?: (back: URLSearchParams, extra: any) => object;
  /** Gets the login itself, where the sign-in differs from shop to shop. */
  login?: (at: At, back: URLSearchParams, state: any) => Promise<any>;
  done?: (at: At, login: { access: string; refresh?: string; until: number }, by: string, state: any) => Promise<{ label?: string }>;
};
export const SERVICES: Record<string, Service> = {};
export const service = (kind: string, s: Service) => { if (SERVICES[kind]) throw new Error('Two services are called ' + kind); SERVICES[kind] = s };

export type Row = { id: string; agency_id: string; account_id: string | null; kind: string; label: string; config: any; secret_enc: string; state: any; user_id: string | null; error: string | null; checked_at: Date | null; created_at: Date };
/** What a module works with. call adds the login and gets a new token when the old one is over. */
export type Use = { row: Row | null; secret: any; config: any; call: (url: string, o?: Parameters<typeof out>[1]) => Promise<Out> };
export const secretOf = (r: Pick<Row, 'id' | 'secret_enc'>) => JSON.parse(open(r.secret_enc, 'connection:' + r.id));
const scope = (at: At): Scope => at.account ? { scope: 'account', agency: at.agency, account: at.account } : { scope: 'agency', agency: at.agency };
export const back = () => urlFor(baseHost) + '/oauth/back';

/** The address where people sign in. */
export const signIn = (provider: string, client: string, scope: string, state: string, more: Record<string, string> = {}) => { const p = PROVIDERS[provider]!; return `${p.auth}?` + new URLSearchParams({ [p.idName || 'client_id']: client, redirect_uri: back(), response_type: 'code', ...(scope ? { scope: p.commas ? scope.replaceAll(' ', ',') : scope } : {}), ...more, ...p.more, state, ...(p.proof ? { code_challenge_method: 'S256', code_challenge: createHash('sha256').update(proofOf(state)).digest('base64url') } : {}) }) };
/** The keys of the program at a provider: the agency's own, else those of the platform, else those of the server. */
export async function appKeys(q: Q, provider: string): Promise<{ id: string; secret: string; extra: any } | null> {
  const k = await q.one('select * from app_keys where provider = $1 order by agency_id is null limit 1', [PROVIDERS[provider]?.same || provider]); if (k) return { id: k.client_id, secret: open(k.secret_enc, 'app:' + k.id), extra: k.extra };
  return provider === 'google' && config.google.id ? { ...config.google, extra: {} } : null;
}
const life = (t: any) => ({ ...(t.open_id && t.refresh_token_expires_in ? { open: String(t.open_id) } : {}), ...(Array.isArray(t.advertiser_ids) ? { ids: t.advertiser_ids.map(String) } : {}), access: t.access_token || t.authed_user?.access_token, ...(t.refresh_token ? { refresh: t.refresh_token } : {}), until: Date.now() + (Number(t.expires_in) || 3600 * 24 * 50) * 1000 - 60_000 });
/** Asks the token address of a provider the way this provider wants it. */
export async function askToken(p: Provider, k: { id: string; secret: string }, form: Record<string, string>): Promise<Out> {
  if (p.ask) { const a = p.ask(k, form), r = await out(a.url, { json: a.json }); return r.ok && r.json?.code === 0 ? { ...r, json: r.json.data } : { ...r, ok: false } }
  return await out(p.token, { form: { ...form, ...(p.basic ? {} : { [p.idName || 'client_id']: k.id, client_secret: k.secret }) }, headers: { accept: 'application/json', ...(p.basic ? { authorization: 'Basic ' + Buffer.from(`${k.id}:${k.secret}`).toString('base64') } : {}) } });
}
/** PKCE: made from the state, so nothing has to be stored in between. */
export const proofOf = (state: string) => createHmac('sha256', config.masterKey).update('proof:' + state).digest('base64url');
/** Who somebody is at a provider, for a login with OpenID Connect. client: our own ID there, to compare. */
export async function idToken(q: Q, provider: string, code: string): Promise<any> { const k = await appKeys(q, provider), p = PROVIDERS[provider]!; if (!k) throw new OutError('The keys for this provider are missing'); const t = good(await askToken(p, k, { grant_type: 'authorization_code', code, redirect_uri: back() }), 'The sign-in was not accepted'), x = String(t?.id_token || '').split('.')[1]; if (!x) throw new OutError('The sign-in was not accepted'); return { ...JSON.parse(Buffer.from(x, 'base64url').toString('utf8')), client: k.id } }
export async function exchange(q: Q, provider: string, code: string, state = '') { const k = await appKeys(q, provider), p = PROVIDERS[provider]!; if (!k) throw new OutError('The keys for this provider are missing'); const t = good(await askToken(p, k, { grant_type: 'authorization_code', code, redirect_uri: back(), ...(p.proof ? { code_verifier: proofOf(state) } : {}) }), 'The sign-in was not accepted'); if (p.long && t?.access_token) { const l = await out(p.long(t.access_token, k)); if (l.ok && l.json?.access_token) { delete t.expires_in; Object.assign(t, l.json) } } if (!t?.access_token && !t?.authed_user) throw new OutError('The sign-in was not accepted'); return life(t) }

export function use(at: At, row: Row | null, secret: any, conf: any = row?.config || {}): Use {
  const s = row && SERVICES[row.kind], prov = s?.oauth?.provider;
  const fresh = async () => {
    if (!prov || !row?.id || secret.until > Date.now() || !secret.refresh) return;
    const t = await tx(scope(at), async q => {
      const r = await q.one<Row>('select * from connections where id = $1 for update', [row.id]); if (!r) throw new OutError('This connection is gone'); const now = secretOf(r); if (now.until > Date.now()) return now;
      const k = await appKeys(q, prov); if (!k) throw new OutError('The keys for this provider are missing'); const a = await askToken(PROVIDERS[prov]!, k, { grant_type: 'refresh_token', refresh_token: now.refresh });
      if (!a.ok || !a.json?.access_token) return null; const n = { ...now, ...life(a.json) }; await q.all('update connections set secret_enc = $2 where id = $1', [r.id, seal(JSON.stringify(n), 'connection:' + r.id)]); return n;
    }); if (!t) throw new OutError('The sign-in is not valid any more. Connect it again.', 401); Object.assign(secret, t);
  };
  return { row, secret, config: conf, call: async (url, o = {}) => { await fresh(); return await out(url, { ...o, headers: { ...(prov ? PROVIDERS[prov]!.head ? { [PROVIDERS[prov]!.head!]: secret.access } : { authorization: 'Bearer ' + secret.access } : {}), ...o.headers } }) } };
}
/** The connection of this kind, ready to use, or null when there is none. */
export async function connection(at: At, kind: string, o: { user?: string | null; id?: string } = {}): Promise<Use | null> {
  const r = await tx(scope(at), q => q.one<Row>(`select * from connections where kind = $1 and ($2::uuid is null or user_id = $2) and ($3::uuid is null or id = $3) order by created_at limit 1`, [kind, o.user || null, o.id || null])); if (r && at.account && await tx(scope(at), q => barred(q, at.account!, providerOf(kind)))) return null; return r ? use(at, r, secretOf(r)) : null;
}
/** Remembers whether the last work with it went well, so that people see it. */
export const told = (at: At, id: string, error: string | null, state?: object) => tx(scope(at), q => q.all('update connections set error = $2, checked_at = now(), state = state || $3::jsonb where id = $1', [id, error, JSON.stringify(state || {})]));
/** Checks a login and keeps it. Connecting the same one again replaces it. */
export async function keep(at: At, kind: string, secret: any, conf: any, user: string | null) {
  if (at.account) { const no = await tx(scope(at), q => barred(q, at.account!, providerOf(kind))); if (no) throw new OutError(no) }
  const s = SERVICES[kind]!, tmp = { id: '', kind, config: conf } as Row, u = use(at, tmp, secret, conf), c = await s.check?.(u) || {}, label = String((c as any).label || '').slice(0, 120), full = { ...conf, ...((c as any).config || {}) };
  return await tx(scope(at), async q => { const r = (await q.one(`insert into connections (agency_id, account_id, kind, label, config, secret_enc, user_id, checked_at) values ($1, $2, $3, $4, $5, '', $6, now()) on conflict (agency_id, account_id, kind, user_id, label) do update set config = excluded.config, error = null, checked_at = now() returning id`, [at.agency, at.account || null, kind, label, full, user]))!; await q.all('update connections set secret_enc = $2 where id = $1', [r.id, seal(JSON.stringify(secret), 'connection:' + r.id)]); return { id: r.id as string, label } });
}
