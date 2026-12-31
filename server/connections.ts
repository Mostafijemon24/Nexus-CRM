// Logins at outside services. A module says which services it uses with service(); everything else (keys, sign-in, new tokens, errors) happens here.
import { config, baseHost, urlFor } from './config.ts';
import { open, seal } from './crypto.ts';
import { tx, type Q, type Scope } from './db.ts';
import { good, out, OutError, type Out } from './out.ts';

export type At = { agency: string; account?: string | null };
type Provider = { name: string; auth: string; token: string; more?: Record<string, string>; site: string };
/** Where people sign in. {tenant} and such are filled in from what was entered with the keys. */
export const PROVIDERS: Record<string, Provider> = {
  google: { name: 'Google', auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', more: { access_type: 'offline', prompt: 'consent' }, site: 'https://console.cloud.google.com/apis/credentials' },
  microsoft: { name: 'Microsoft', auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', site: 'https://entra.microsoft.com' },
  linkedin: { name: 'LinkedIn', auth: 'https://www.linkedin.com/oauth/v2/authorization', token: 'https://www.linkedin.com/oauth/v2/accessToken', site: 'https://www.linkedin.com/developers/apps' },
  facebook: { name: 'Meta', auth: 'https://www.facebook.com/v23.0/dialog/oauth', token: 'https://graph.facebook.com/v23.0/oauth/access_token', site: 'https://developers.facebook.com/apps' },
  slack: { name: 'Slack', auth: 'https://slack.com/oauth/v2/authorize', token: 'https://slack.com/api/oauth.v2.access', site: 'https://api.slack.com/apps' },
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
};
export const SERVICES: Record<string, Service> = {};
export const service = (kind: string, s: Service) => { if (SERVICES[kind]) throw new Error('Two services are called ' + kind); SERVICES[kind] = s };

export type Row = { id: string; agency_id: string; account_id: string | null; kind: string; label: string; config: any; secret_enc: string; state: any; user_id: string | null; error: string | null; checked_at: Date | null; created_at: Date };
/** What a module works with. call adds the login and gets a new token when the old one is over. */
export type Use = { row: Row | null; secret: any; config: any; call: (url: string, o?: Parameters<typeof out>[1]) => Promise<Out> };
export const secretOf = (r: Pick<Row, 'id' | 'secret_enc'>) => JSON.parse(open(r.secret_enc, 'connection:' + r.id));
const scope = (at: At): Scope => at.account ? { scope: 'account', agency: at.agency, account: at.account } : { scope: 'agency', agency: at.agency };
export const back = () => urlFor(baseHost) + '/oauth/back';

/** The keys of the program at a provider: the agency's own, else those of the platform, else those of the server. */
export async function appKeys(q: Q, provider: string): Promise<{ id: string; secret: string; extra: any } | null> {
  const k = await q.one('select * from app_keys where provider = $1 order by agency_id is null limit 1', [provider]); if (k) return { id: k.client_id, secret: open(k.secret_enc, 'app:' + k.id), extra: k.extra };
  return provider === 'google' && config.google.id ? { ...config.google, extra: {} } : null;
}
const life = (t: any) => ({ access: t.access_token || t.authed_user?.access_token, ...(t.refresh_token ? { refresh: t.refresh_token } : {}), until: Date.now() + (Number(t.expires_in) || 3600 * 24 * 50) * 1000 - 60_000 });
export async function exchange(q: Q, provider: string, code: string) { const k = await appKeys(q, provider), p = PROVIDERS[provider]!; if (!k) throw new OutError('The keys for this provider are missing'); const t = good(await out(p.token, { form: { grant_type: 'authorization_code', code, redirect_uri: back(), client_id: k.id, client_secret: k.secret }, headers: { accept: 'application/json' } }), 'The sign-in was not accepted'); if (!t?.access_token && !t?.authed_user) throw new OutError('The sign-in was not accepted'); return life(t) }

export function use(at: At, row: Row | null, secret: any, conf: any = row?.config || {}): Use {
  const s = row && SERVICES[row.kind], prov = s?.oauth?.provider;
  const fresh = async () => {
    if (!prov || !row?.id || secret.until > Date.now() || !secret.refresh) return;
    const t = await tx(scope(at), async q => {
      const r = await q.one<Row>('select * from connections where id = $1 for update', [row.id]); if (!r) throw new OutError('This connection is gone'); const now = secretOf(r); if (now.until > Date.now()) return now;
      const k = await appKeys(q, prov); if (!k) throw new OutError('The keys for this provider are missing'); const a = await out(PROVIDERS[prov]!.token, { form: { grant_type: 'refresh_token', refresh_token: now.refresh, client_id: k.id, client_secret: k.secret }, headers: { accept: 'application/json' } });
      if (!a.ok || !a.json?.access_token) return null; const n = { ...now, ...life(a.json) }; await q.all('update connections set secret_enc = $2 where id = $1', [r.id, seal(JSON.stringify(n), 'connection:' + r.id)]); return n;
    }); if (!t) throw new OutError('The sign-in is not valid any more. Connect it again.', 401); Object.assign(secret, t);
  };
  return { row, secret, config: conf, call: async (url, o = {}) => { await fresh(); return await out(url, { ...o, headers: { ...(prov ? { authorization: 'Bearer ' + secret.access } : {}), ...o.headers } }) } };
}
/** The connection of this kind, ready to use, or null when there is none. */
export async function connection(at: At, kind: string, o: { user?: string | null; id?: string } = {}): Promise<Use | null> {
  const r = await tx(scope(at), q => q.one<Row>(`select * from connections where kind = $1 and ($2::uuid is null or user_id = $2) and ($3::uuid is null or id = $3) order by created_at limit 1`, [kind, o.user || null, o.id || null])); return r ? use(at, r, secretOf(r)) : null;
}
/** Remembers whether the last work with it went well, so that people see it. */
export const told = (at: At, id: string, error: string | null, state?: object) => tx(scope(at), q => q.all('update connections set error = $2, checked_at = now(), state = state || $3::jsonb where id = $1', [id, error, JSON.stringify(state || {})]));
/** Checks a login and keeps it. Connecting the same one again replaces it. */
export async function keep(at: At, kind: string, secret: any, conf: any, user: string | null) {
  const s = SERVICES[kind]!, tmp = { id: '', kind, config: conf } as Row, u = use(at, tmp, secret, conf), c = await s.check?.(u) || {}, label = String((c as any).label || '').slice(0, 120), full = { ...conf, ...((c as any).config || {}) };
  return await tx(scope(at), async q => { const r = (await q.one(`insert into connections (agency_id, account_id, kind, label, config, secret_enc, user_id, checked_at) values ($1, $2, $3, $4, $5, '', $6, now()) on conflict (agency_id, account_id, kind, user_id, label) do update set config = excluded.config, error = null, checked_at = now() returning id`, [at.agency, at.account || null, kind, label, full, user]))!; await q.all('update connections set secret_enc = $2 where id = $1', [r.id, seal(JSON.stringify(secret), 'connection:' + r.id)]); return { id: r.id as string, label } });
}
