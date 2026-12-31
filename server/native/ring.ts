// The phone rings while the app is closed. Every phone gets its own line at Twilio, so a phone that was logged out can be left out at once.
import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from '../db.ts';
import { account, agency, audit, fail, id, limit, maybe, oneOf } from '../http.ts';
import { seal, sha } from '../crypto.ts';
import { opt } from '../agencies/guard.ts';
import { about, keysOf } from '../mobile/native.ts';
import { wants, type At } from '../mobile/push.ts';
import { OutError, out, why } from '../out.ts';
import { loginOf } from '../routes/channels.ts';
import { ways } from '../routes/inbox.ts';
import { secret, twilioOf, type Channel } from '../talk.ts';
import { identity, voicePass, whoIs } from '../twilio.ts';

const AUTH = { scope: 'auth' } as const, SYS = { scope: 'system' } as const, CREDS = 'https://chat.twilio.com/v2/Credentials';
/** Twilio calls ten places at once and no more. */
const MOST = 10;
export type Kind = 'fcm' | 'apns';

/** What Twilio needs to wake up the app: the file from Firebase, or the certificate from Apple. */
async function wakeKey(ag: string, kind: Kind): Promise<Record<string, string> | string> {
  const k = await keysOf(ag, kind === 'fcm' ? 'fcm' : 'voip'); if (!k) return kind === 'fcm' ? 'The Firebase key for the app is missing' : 'The certificate for calls on the iPhone is missing';
  if (kind === 'fcm') return k.file ? { Type: 'fcm', Secret: k.file } : 'Save the Firebase file once more, because calls need all of it'; return { Type: 'apn', Certificate: k.cert, PrivateKey: k.key };
}
const busy = new Map<string, Promise<string>>();
/** The number of the key at Twilio. It is made once, and again after the key or the Twilio account has changed. */
async function credential(at: At, t: Channel, kind: Kind): Promise<string> {
  const key = await wakeKey(at.agency, kind); if (typeof key === 'string') throw new OutError(key); const l = loginOf(t), mark = sha('wake:' + l.sid + JSON.stringify(key)).toString('hex'), scope = { scope: 'account', ...at } as const, k = at.account + kind;
  const have = await tx(scope, q => q.one('select sid, mark from nt_push where kind = $1', [kind])); if (have?.mark === mark) return have.sid; const run = busy.get(k); if (run) return run;
  const p = (async () => {
    const auth = { authorization: 'Basic ' + Buffer.from(`${l.sid}:${l.token}`).toString('base64') }, r = await out(CREDS, { headers: auth, form: { ...key, FriendlyName: kind === 'fcm' ? 'Phone app, Android' : 'Phone app, iPhone' } as Record<string, string>, ms: 15_000 }); if (!r.ok || !/^CR[0-9a-f]{32}$/i.test(r.json?.sid)) throw new OutError(why(r, 'Twilio did not accept the key for the app'), r.status);
    await tx(scope, q => q.all(`insert into nt_push (agency_id, account_id, kind, sid, mark) values ($1, $2, $3, $4, $5) on conflict (account_id, kind) do update set sid = excluded.sid, mark = excluded.mark, created_at = now()`, [at.agency, at.account, kind, r.json.sid, mark])); if (have) await out(`${CREDS}/${have.sid}`, { method: 'DELETE', headers: auth, ms: 15_000 }).catch(() => {}); return r.json.sid as string;
  })(); busy.set(k, p); try { return await p } finally { busy.delete(k) }
}

/** The lines of these people that ring now: the login is good, and they want to hear of calls at this hour. */
async function lines(at: At, users: string[]): Promise<Map<string, string[]>> {
  const l = await tx(AUTH, q => q.all(`select r.user_id, r.code from nt_rings r join sessions s on s.id = r.session_id where r.account_id = $1 and r.user_id = any($2::uuid[]) and r.ok_at is not null and s.step = 'ok' and s.expires_at > now() and exists (select 1 from memberships m where m.user_id = r.user_id and m.agency_id = r.agency_id) order by r.ok_at desc`, [at.account, users])), m = new Map<string, string[]>(); if (!l.length) return m;
  const yes = new Set(await tx({ scope: 'account', ...at }, q => wants(q, at, [...new Set(l.map(x => x.user_id as string))]))); for (const x of l) if (yes.has(x.user_id)) m.set(x.user_id, [...m.get(x.user_id) || [], x.code]); return m;
}
const ONE = /<Client\b[^>]*>(?:(?!<\/Client>).)*?<Identity>([^<]+)<\/Identity>(?:(?!<\/Client>).)*<\/Client>/gs;
/** Twilio is told to ring the browser of somebody. This adds the phones of the same person, with everything that belongs to the call. */
export async function withPhones(at: At, xml: string | undefined | null): Promise<any> {
  if (!xml || !xml.includes('<Client')) return xml; const all = [...xml.matchAll(ONE)], who = all.map(m => ({ all: m[0], name: m[1]!, w: whoIs(m[1]!) })).filter(x => x.w?.account === at.account); if (!who.length) return xml;
  try {
    const l = await lines(at, [...new Set(who.map(x => x.w!.user))]); if (!l.size) return xml; let left = MOST - (xml.match(/<(?:Client|Number|Sip)\b/g) || []).length; const more = new Map<string, string>();
    // Everybody gets one phone before anybody gets a second one.
    for (let i = 0; left > 0 && i < 10; i++) for (const x of who) { const c = l.get(x.w!.user)?.[i]; if (c && left-- > 0) more.set(x.name, (more.get(x.name) || '') + x.all.replace(`<Identity>${x.name}</Identity>`, `<Identity>${x.name}_${c}</Identity>`)) }
    return xml.replace(ONE, (a, name) => { const m = more.get(name) || ''; more.delete(name); return a + m });
  } catch (e) { console.error('phones:', (e as Error).message); return xml }
}

/** The certificate "VoIP Services" from Apple, in the form in which Twilio wants it. */
export function readVoip(b: any): { cert: string; key: string; app: string; until: string } {
  let c: X509Certificate, key: ReturnType<typeof createPrivateKey>; try { c = new X509Certificate(String(b?.cert || '')) } catch { return fail(400, 'This is not a certificate. It begins with BEGIN CERTIFICATE.', 'cert') } try { key = createPrivateKey(String(b?.key || '')) } catch { return fail(400, 'This is not a private key without a password', 'key') }
  if (key.asymmetricKeyType !== 'rsa' || !c.checkPrivateKey(key)) return fail(400, 'This key does not belong to the certificate', 'key'); const cn = /(?:^|\n)CN=([^\n]+)/.exec(c.subject)?.[1] || '', app = /^VoIP Services: ([A-Za-z0-9.-]+)$/.exec(cn)?.[1]; if (!app) return fail(400, 'This is another kind of certificate. Choose VoIP Services Certificate at Apple.', 'cert'); if (Date.parse(c.validTo) < Date.now()) return fail(400, 'This certificate has run out', 'cert');
  return { cert: c.toString().trim() + '\n', key: key.export({ type: 'pkcs1', format: 'pem' }) as string, app, until: new Date(c.validTo).toISOString() };
}

export async function ringRoutes(app: FastifyInstance) {
  const K = '/api/accounts/:acc/calls/ring';
  /** The app asks at every start. It gets a pass for one line, tells Twilio about itself, and says here whether that worked. */
  app.post(K, async r => {
    const c = await account(r), b = r.body as any, kind = oneOf(b?.kind, ['fcm', 'apns'] as const, 'a phone'), name = maybe(b?.name, 'name', 80) || 'Phone', at = { agency: c.agency.id, account: c.account.id }; await limit('ring:' + c.me.id, 120, 60);
    // Android can also ring for calls that do not come from Twilio, for example WhatsApp.
    if (kind === 'fcm') await tx(AUTH, q => q.all(`update mb_devices set can_ring = true where session_id = $1 and kind = 'fcm' and not can_ring`, [c.me.session]));
    const { t, w } = await tx(c.scope, async q => ({ t: await twilioOf(q), w: await ways(q) })); if (!t?.config.app || !w.numbers.some((n: any) => n.voice && (!n.company || n.company === 'twilio'))) return { ready: false, why: 'Calls are not set up in this account' };
    let push: string; try { push = await credential(at, t, kind) } catch (e) { return e instanceof OutError ? { ready: false, why: e.message } : Promise.reject(e) }
    const x = await tx(c.scope, q => q.one(`insert into nt_rings (agency_id, account_id, user_id, session_id, kind, code, name) values ($1, $2, $3, $4, $5, $6, $7) on conflict (session_id, account_id) do update set kind = excluded.kind, name = excluded.name returning id, code`, [at.agency, at.account, c.me.id, c.me.session, kind, randomBytes(8).toString('hex'), name])), who = `${identity(c.account.id, c.me.id)}_${x!.code}`;
    return { ready: true, id: x!.id, identity: who, token: voicePass({ sid: t.config.sid, key: t.config.key, secret: secret(t).secret, identity: who, push }) };
  });
  app.post(K + '/:id', async r => {
    const c = await account(r), e = maybe((r.body as any)?.error, 'error', 300); if (!await tx(c.scope, q => q.one('update nt_rings set ok_at = case when $3::text is null then now() end, error = $3 where id = $1 and session_id = $2 returning id', [id((r.params as any).id), c.me.session, e || null]))) return fail(404, 'Not found'); return {};
  });
  app.delete(K, async r => { const c = await account(r); await tx(c.scope, q => q.all('delete from nt_rings where session_id = $1', [c.me.session])); return {} });

  const V = '/api/agency/mobile/voip';
  app.put(V, { bodyLimit: 40_000 }, async r => {
    const c = await agency(r), v = readVoip(r.body); await tx(c.scope, async q => { const o = await opt(q, c.agency.id, 'mobile'); if (o.id && o.id !== v.app) fail(400, `This certificate is for the app ID ${v.app}, but yours is ${o.id}`, 'cert'); await q.all(`insert into mb_keys (agency_id, kind, doc, secret_enc) values ($1, 'voip', $2, $3) on conflict (agency_id, kind) do update set doc = excluded.doc, secret_enc = excluded.secret_enc, error = null, checked_at = null`, [c.agency.id, { app: v.app, until: v.until }, seal(JSON.stringify({ cert: v.cert, key: v.key }), about(c.agency.id, 'voip'))]); await audit(q, r, c.me, 'Saved the certificate for calls on the iPhone', v.app, { agency: c.agency.id }) }); return {};
  });
  app.delete(V, async r => { const c = await agency(r); await tx(c.scope, async q => { if (await q.one(`delete from mb_keys where kind = 'voip' returning kind`)) await audit(q, r, c.me, 'Removed the certificate for calls on the iPhone', '', { agency: c.agency.id }) }); return {} });
}
/** Lines of phones whose login has ended. */
export const tidyRings = () => tx(SYS, q => q.all(`delete from nt_rings r where not exists (select 1 from sessions s where s.id = r.session_id and s.expires_at > now()) or (ok_at is null and created_at < now() - interval '1 day')`));
