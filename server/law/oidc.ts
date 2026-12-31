// OpenID Connect: finds the addresses of the provider, changes the code into a token and checks the token.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { call } from '../campaigns.ts';

export type OidcConf = { issuer: string; client: string; kind: 'google' | 'microsoft' | 'okta' | 'other' };
const j = (t: string) => { try { return JSON.parse(t) } catch { throw new Error('The login provider gave an answer that cannot be read') } };
/** Everything goes over https. Only the tests may use plain http. */
const safe = (u: unknown) => { const x = new URL(String(u)); if (x.protocol !== 'https:' && process.env.NODE_ENV !== 'test' && !process.env.TEST_OUT) throw new Error('The login provider has to use https'); return x.href };
export type Found = { authorization_endpoint: string; token_endpoint: string; jwks_uri: string; issuer: string; basic: boolean };
export async function discover(issuer: string): Promise<Found> {
  const r = await call(safe(issuer.replace(/\/$/, '') + '/.well-known/openid-configuration'), { method: 'GET', headers: { accept: 'application/json' }, max: 100_000 }); if (r.status !== 200) throw new Error('The login provider was not found at this address'); const d = j(r.text);
  if (d.issuer !== issuer) throw new Error('The provider calls itself by another name. Copy the issuer exactly.'); const m = d.token_endpoint_auth_methods_supported; return { issuer, authorization_endpoint: safe(d.authorization_endpoint), token_endpoint: safe(d.token_endpoint), jwks_uri: safe(d.jwks_uri), basic: Array.isArray(m) && !m.includes('client_secret_post') };
}
export const pkce = (v: string) => createHash('sha256').update(v).digest('base64url');
export function askUrl(f: Found, c: OidcConf, o: { back: string; state: string; nonce: string; proof: string; hint?: string }) {
  const u = new URL(f.authorization_endpoint); for (const [k, v] of Object.entries({ response_type: 'code', response_mode: 'query', client_id: c.client, redirect_uri: o.back, scope: 'openid email profile', state: o.state, nonce: o.nonce, code_challenge: pkce(o.proof), code_challenge_method: 'S256', ...(o.hint ? { login_hint: o.hint } : {}) })) u.searchParams.set(k, v); return u.href;
}
export async function exchange(f: Found, c: OidcConf, secret: string, o: { code: string; back: string; proof: string }): Promise<string> {
  const e = encodeURIComponent, body = new URLSearchParams({ grant_type: 'authorization_code', code: o.code, redirect_uri: o.back, code_verifier: o.proof, ...(f.basic ? {} : { client_id: c.client, client_secret: secret }) }).toString();
  const r = await call(f.token_endpoint, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', ...(f.basic ? { authorization: 'Basic ' + Buffer.from(`${e(c.client)}:${e(secret)}`).toString('base64') } : {}) }, body, max: 100_000 }); const d = j(r.text); if (r.status !== 200 || typeof d.id_token !== 'string') throw new Error(d.error === 'invalid_client' ? 'The login provider does not know this client ID or secret' : 'The login provider did not accept the login'); return d.id_token;
}
const ALGS: Record<string, { kty: string; hash: string; pss?: boolean; ec?: string }> = { RS256: { kty: 'RSA', hash: 'sha256' }, RS384: { kty: 'RSA', hash: 'sha384' }, RS512: { kty: 'RSA', hash: 'sha512' }, PS256: { kty: 'RSA', hash: 'sha256', pss: true }, ES256: { kty: 'EC', hash: 'sha256', ec: 'P-256' }, ES384: { kty: 'EC', hash: 'sha384', ec: 'P-384' } };
/** Checks signature, issuer, receiver, time and nonce. The way of signing comes from our own list, never "none" and never a shared secret. */
export async function readToken(f: Found, c: OidcConf, t: string, nonce: string) {
  const [h, b, s, more] = t.split('.'); if (!h || !b || !s || more !== undefined) throw new Error('The token cannot be read'); const head = j(Buffer.from(h, 'base64url').toString()), a = Object.hasOwn(ALGS, head.alg) ? ALGS[head.alg]! : null; if (!a || head.crit) throw new Error('The token is signed in a way that is not allowed');
  const r = await call(f.jwks_uri, { method: 'GET', headers: { accept: 'application/json' }, max: 300_000 }), keys = (j(r.text).keys || []) as any[], fit = keys.filter(k => k.kty === a.kty && (!k.use || k.use === 'sig') && (!k.alg || k.alg === head.alg) && (!a.ec || k.crv === a.ec) && (head.kid ? k.kid === head.kid : true)); if (!fit.length || (!head.kid && fit.length > 1)) throw new Error('The key of the token was not found');
  const ok = fit.some(k => { try { const key = createPublicKey({ key: k, format: 'jwk' }); if (a.kty === 'RSA' && (key.asymmetricKeyDetails?.modulusLength || 0) < 2048) return false; return verify(a.hash, Buffer.from(`${h}.${b}`), a.ec ? { key, dsaEncoding: 'ieee-p1363' } : a.pss ? { key, padding: 6, saltLength: 32 } : key, Buffer.from(s, 'base64url')) } catch { return false } }); if (!ok) throw new Error('The signature of the token is wrong');
  const p = j(Buffer.from(b, 'base64url').toString()), now = Date.now() / 1000; if (p.iss !== c.issuer) throw new Error('The token is from another provider'); const aud = Array.isArray(p.aud) ? p.aud : [p.aud]; if (!aud.includes(c.client) || (aud.length > 1 && p.azp !== c.client) || (p.azp !== undefined && p.azp !== c.client)) throw new Error('The token is for another program');
  if (typeof p.exp !== 'number' || p.exp < now - 60 || (typeof p.iat === 'number' && p.iat > now + 300) || (typeof p.nbf === 'number' && p.nbf > now + 60)) throw new Error('The token is not valid at this time. Check the clock of the server.'); if (!nonce || p.nonce !== nonce) throw new Error('The token belongs to another login'); if (typeof p.sub !== 'string' || !p.sub) throw new Error('The token has no name'); return p;
}
/** The address of the person, when the provider vouches for it. domains: those that this company has shown to be its own. */
export function whoIs(c: OidcConf, p: any, domains: string[]) {
  let mail = String(p.email || (c.kind === 'microsoft' ? p.preferred_username : '') || '').toLowerCase().trim(); if (!/^[^\s@]+@[^\s@]+$/.test(mail)) mail = '';
  // Everybody in the world can have a Google login. Only "hd" says that it belongs to a company.
  if (/^https:\/\/accounts\.google\.com$/.test(c.issuer) && (p.email_verified !== true || !domains.includes(String(p.hd || '').toLowerCase()))) mail = ''; if (p.email_verified === false || p.email_verified === 'false') mail = ''; return { sub: String(p.sub), email: mail, name: String(p.name || [p.given_name, p.family_name].filter(Boolean).join(' ') || '').slice(0, 120) };
}
