// SAML 2.0: asks the identity provider, and reads its signed answer. The signature work is done by @node-saml/node-saml, this file only says how strict it has to be.
import { X509Certificate } from 'node:crypto';
import { createRequire } from 'node:module';
import { SAML, ValidateInResponseTo } from '@node-saml/node-saml';
import { fail } from '../http.ts';

const near = createRequire(createRequire(import.meta.url).resolve('@node-saml/node-saml')), { DOMParser } = near('@xmldom/xmldom') as { DOMParser: any };
export type SamlConf = { entry: string; issuer: string; cert: string };
const MAIL = ['email', 'mail', 'emailaddress', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress', 'urn:oid:0.9.2342.19200300.100.1.3'], FIRST = ['firstname', 'givenname', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname', 'urn:oid:2.5.4.42'], LAST = ['lastname', 'surname', 'sn', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname', 'urn:oid:2.5.4.4'], NAME = ['displayname', 'name', 'http://schemas.microsoft.com/identity/claims/displayname', 'urn:oid:2.16.840.1.113730.3.1.241'];
/** Reads the XML without anything that XML can load or repeat. */
export function xml(s: string) { if (s.length > 512 * 1024 || /<!(DOCTYPE|ENTITY)/i.test(s)) throw new Error('This file cannot be read'); let bad = ''; const d = new DOMParser({ locator: {}, errorHandler: { warning: () => {}, error: (m: string) => { bad = m }, fatalError: (m: string) => { bad = m } } }).parseFromString(s, 'text/xml'); if (bad || !d?.documentElement) throw new Error('This file cannot be read'); return d }
const all = (d: any, name: string) => Array.from(d.getElementsByTagNameNS('*', name)) as any[];
/** The certificate as text in lines, checked. */
export function certOf(v: unknown): string {
  const b = String(v || '').replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, ''); if (!/^[A-Za-z0-9+/]{300,12000}={0,2}$/.test(b)) return fail(400, 'This is not a certificate', 'cert'); const pem = `-----BEGIN CERTIFICATE-----\n${b.replace(/(.{64})(?=.)/g, '$1\n')}\n-----END CERTIFICATE-----\n`; let c; try { c = new X509Certificate(pem) } catch { return fail(400, 'This is not a certificate', 'cert') }
  if (+new Date(c.validTo) < Date.now()) fail(400, 'This certificate is not valid any more', 'cert'); const k = c.publicKey; if (k.asymmetricKeyType !== 'rsa' && k.asymmetricKeyType !== 'ec') fail(400, 'This kind of certificate cannot be used', 'cert'); if (k.asymmetricKeyType === 'rsa' && (k.asymmetricKeyDetails?.modulusLength || 0) < 2048) fail(400, 'The key of this certificate is too short', 'cert'); return pem;
}
export const certEnd = (pem: string) => { try { return new Date(new X509Certificate(pem).validTo).toISOString().slice(0, 10) } catch { return null } };
/** The three values from the metadata file of the provider. */
export function fromMetadata(s: string): SamlConf {
  let d; try { d = xml(s) } catch { return fail(400, 'This file cannot be read', 'metadata') } const root = d.documentElement, idp = all(d, 'IDPSSODescriptor')[0], sso = idp && all(idp, 'SingleSignOnService').find(x => /HTTP-Redirect$/.test(x.getAttribute('Binding'))), key = idp && all(idp, 'KeyDescriptor').find(x => x.getAttribute('use') !== 'encryption'), cert = key && all(key, 'X509Certificate')[0];
  if (root.localName !== 'EntityDescriptor' || !sso || !cert) return fail(400, 'This is not the metadata file of a login provider', 'metadata'); return { entry: sso.getAttribute('Location'), issuer: root.getAttribute('entityID'), cert: certOf(cert.textContent) };
}
type Cache = { saveAsync: (k: string, v: string) => Promise<any>; getAsync: (k: string) => Promise<string | null>; removeAsync: (k: string | null) => Promise<string | null>; consumeAsync: (k: string) => Promise<string | null> };
export const saml = (c: SamlConf, me: string, acs: string, cache: Cache, id?: string) => new SAML({ entryPoint: c.entry, idpIssuer: c.issuer, idpCert: c.cert, issuer: me, audience: me, callbackUrl: acs, wantAuthnResponseSigned: false, wantAssertionsSigned: false, validateInResponseTo: ValidateInResponseTo.always, rejectReplayedAssertions: false, acceptedClockSkewMs: 60_000, requestIdExpirationPeriodMs: 10 * 60_000, signatureAlgorithm: 'sha256', disableRequestedAuthnContext: true, identifierFormat: null, cacheProvider: cache, ...(id ? { generateUniqueId: () => id } : {}) });
const OLD = /(#|\/)(rsa-|dsa-|hmac-)?(sha1|md5)$|#dsa|#hmac/i;
/** What the provider said, taken only from what it signed. */
export async function readSaml(c: SamlConf, me: string, acs: string, cache: Cache, answer: string) {
  if (certEnd(c.cert)! < new Date().toISOString().slice(0, 10)) throw new Error('The certificate of the login provider is not valid any more'); const d = xml(Buffer.from(answer, 'base64').toString('utf8'));
  for (const x of [...all(d, 'SignatureMethod'), ...all(d, 'DigestMethod')]) if (OLD.test(x.getAttribute('Algorithm') || '')) throw new Error('The answer is signed in an old and unsafe way. Choose SHA-256 at the login provider.');
  if (d.documentElement.localName !== 'Response') throw new Error('This is not the answer of a login'); const { profile: p } = await saml(c, me, acs, cache).validatePostResponseAsync({ SAMLResponse: answer }); if (!p?.nameID) throw new Error('The answer has no name'); if (p.issuer !== c.issuer) throw new Error('The answer is from another provider');
  const a = Object.fromEntries(Object.entries((p as any).attributes || {}).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v])), get = (l: string[]) => { for (const k of l) if (typeof a[k] === 'string' && a[k]) return a[k] as string; return '' };
  return { sub: p.nameID, email: get(MAIL) || (/^[^\s@]+@[^\s@]+$/.test(p.nameID) ? p.nameID : ''), name: get(NAME) || [get(FIRST), get(LAST)].filter(Boolean).join(' ') };
}
