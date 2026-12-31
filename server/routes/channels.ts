// Settings of an account: its own Twilio login, its phone numbers and its mailbox. Secrets go in and never come out again.
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { far } from '../agencies/guard.ts';
import { baseHost, urlFor } from '../config.ts';
import { seal } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, email, fail, id, isId, limit, maybe, text } from '../http.ts';
import { tryMail, type MailLogin } from '../mailbox.ts';
import { channel, loginOf, secret, twilioOf, type Channel } from '../talk.ts';
import { COMPANIES, phone } from '../carriers/base.ts';
import { api, e164, hookUrl, TwilioError, type Login } from '../twilio.ts';
import { PEOPLE } from './deals.ts';

type Acc = Awaited<ReturnType<typeof account>>;
const K = '/api/accounts/:acc/channels', at = (c: Acc) => ({ agency: c.agency.id, account: c.account.id });
/** Languages in which Twilio can read a text aloud. */
const VOICES = ['en-US', 'en-GB', 'en-AU', 'en-IN', 'es-ES', 'es-MX', 'es-US', 'fr-FR', 'fr-CA', 'de-DE', 'pt-BR', 'pt-PT', 'hi-IN', 'id-ID', 'cmn-CN', 'arb'];
const said = async <T>(f: () => Promise<T>) => { try { return await f() } catch (e) { if (e instanceof TwilioError || (e as any).known) return fail(400, (e as Error).message); throw e } };
export { loginOf };
const quiet = (f: () => Promise<unknown>) => f().catch(e => console.error('Twilio clean-up:', (e as Error).message));
const URLS = ['sms_url', 'sms_method', 'voice_url', 'voice_method', 'status_callback', 'status_callback_method', 'voice_application_sid', 'sms_application_sid'], KEYS: Record<string, string> = { sms_url: 'SmsUrl', sms_method: 'SmsMethod', voice_url: 'VoiceUrl', voice_method: 'VoiceMethod', status_callback: 'StatusCallback', status_callback_method: 'StatusCallbackMethod', voice_application_sid: 'VoiceApplicationSid', sms_application_sid: 'SmsApplicationSid' };
const giveBack = (l: Login, n: any) => api(l, 'POST', `/IncomingPhoneNumbers/${n.sid}.json`, Object.fromEntries(URLS.map(k => [KEYS[k]!, String(n.before[k] || (k.endsWith('method') ? 'POST' : ''))])));
const NUMBERS = 'select id, sid, phone, label, sms, voice, mms, is_main, ring, ring_seconds, forward, record, notice, greeting, missed_text, lang, (select c.company from channels c where c.id = numbers.channel_id) as company from numbers order by is_main desc, created_at';

/** After a phone company was disconnected, the oldest of the others is the one in use. */
export const nextPhone = async (q: Q) => { if (!await channel(q, 'twilio')) await q.all(`update channels set kind = 'twilio' where id = (select id from channels where kind like 'phone-%' order by created_at limit 1)`); if (!await q.one('select 1 from numbers where is_main')) await q.all('update numbers set is_main = true where id = (select id from numbers order by created_at limit 1)') };

export default async function (app: FastifyInstance) {
  app.get(K, async r => {
    const c = await account(r, 'admin'); return await tx(c.scope, async q => {
      const t = await twilioOf(q), m = await channel(q, 'email');
      return { address: urlFor(baseHost!), open: urlFor(baseHost!).startsWith('https'), voices: VOICES, people: await q.all(PEOPLE), numbers: await q.all(NUMBERS), snippets: (await q.one('select count(*)::int n from snippets')).n,
        twilio: t && { sid: t.config.sid, name: t.config.name, dial: t.config.dial, calls: !!t.config.app, error: t.error }, email: m && { ...m.config, error: m.error, checked_at: m.checked_at } };
    });
  });

  /* Twilio */
  const calling = async (l: Login, hook: string, name: string) => {
    const a = await api(l, 'POST', '/Applications.json', { FriendlyName: name, VoiceUrl: hookUrl(hook, 'out'), VoiceMethod: 'POST', StatusCallback: hookUrl(hook, 'ended'), StatusCallbackMethod: 'POST' });
    try { const k = await api(l, 'POST', '/Keys.json', { FriendlyName: name }); return { app: a.sid as string, key: k.sid as string, secret: k.secret as string } } catch (e) { await quiet(() => api(l, 'DELETE', `/Applications/${a.sid}.json`)); throw e }
  };
  app.put(K + '/twilio', async r => {
    const c = await account(r, 'admin'), b = r.body as any, sid = text(b?.sid, 'the Account SID', 40, 1, 'sid'), dial = String(b.dial || '').replace(/\D/g, ''); if (!/^AC[0-9a-f]{32}$/i.test(sid)) fail(400, 'An Account SID has 34 characters and starts with AC', 'sid'); if (!/^[1-9]\d{0,3}$/.test(dial)) fail(400, 'Enter the country code of your numbers, for example 1 or 880', 'dial');
    await limit('twilio:' + c.account.id, 20, 15); const old = await tx(c.scope, twilioOf), other = old ? null : await tx(c.scope, q => channel(q, 'twilio')), typed = maybe(b.token, 'token', 100);
    if (old && old.config.sid !== sid) fail(409, 'Disconnect the present Twilio account first. Its numbers belong to it.', 'sid'); if (!old && !typed) fail(400, 'Enter the Auth Token', 'token');
    const l: Login = { sid, token: typed || secret(old!).token }, a = await said(() => api(l, 'GET')); if (a.status !== 'active') fail(400, 'Twilio has suspended or closed this account', 'sid');
    const i = old?.id || randomUUID(), hook = old?.hook || randomBytes(24).toString('hex'), v = old?.config.app ? { app: old.config.app, key: old.config.key, secret: secret(old).secret } : await said(() => calling(l, hook, `Nexus ${c.account.name}`.slice(0, 60)));
    try {
      await tx(c.scope, async q => {
        await q.all(`insert into channels (id, agency_id, account_id, kind, config, secret_enc, hook) values ($1, $2, $3, $7, $4, $5, $6) on conflict (id) do update set config = excluded.config, secret_enc = excluded.secret_enc, error = null`, [i, c.agency.id, c.account.id, { sid, name: a.friendly_name, dial, app: v.app, key: v.key, payer: old?.config.payer }, seal(JSON.stringify({ token: l.token, secret: v.secret }), 'channel:' + i), hook, other ? 'phone-twilio' : 'twilio']);
        await audit(q, r, c.me, old ? 'Changed the Twilio login' : 'Connected Twilio', a.friendly_name, at(c));
      });
    } catch (e) { if (!old) { await quiet(() => api(l, 'DELETE', `/Applications/${v.app}.json`)); await quiet(() => api(l, 'DELETE', `/Keys/${v.key}.json`)) } throw e }
    return {};
  });
  app.delete(K + '/twilio', async r => {
    const c = await account(r, 'admin'), x = await tx(c.scope, async q => { const t = await twilioOf(q); if (!t) return fail(404, 'Not found'); const n = await q.all('select sid, before from numbers where channel_id = $1', [t.id]); await q.all('delete from channels where id = $1', [t.id]); await nextPhone(q); await audit(q, r, c.me, 'Disconnected Twilio', t.config.name, at(c)); return { t, n } }), l = loginOf(x.t);
    await Promise.all([...x.n.map(n => quiet(() => giveBack(l, n))), quiet(() => api(l, 'DELETE', `/Applications/${x.t.config.app}.json`)), quiet(() => api(l, 'DELETE', `/Keys/${x.t.config.key}.json`))]); return {};
  });
  const twilio = async (q: Q) => await twilioOf(q) || fail(409, 'Connect Twilio first'), anyPhone = async (q: Q, n: string) => await q.one<Channel>('select c.* from channels c join numbers n on n.channel_id = c.id where n.id = $1', [n]) || fail(404, 'Not found');
  app.get(K + '/numbers', async r => {
    const c = await account(r, 'admin'), { t, have } = await tx(c.scope, async q => ({ t: await twilio(q), have: (await q.all('select sid from numbers')).map(x => x.sid) }));
    const l = await said(() => api(loginOf(t), 'GET', '/IncomingPhoneNumbers.json?PageSize=1000')); return (l.incoming_phone_numbers || []).filter((n: any) => !have.includes(n.sid)).map((n: any) => ({ sid: n.sid, phone: n.phone_number, name: n.friendly_name, sms: !!n.capabilities?.sms, voice: !!n.capabilities?.voice, used: [n.sms_url, n.voice_url].some(x => x && !/demo\.twilio\.com/.test(x)), trunk: !!n.trunk_sid }));
  });
  app.post(K + '/numbers', async r => {
    const c = await account(r, 'admin'), sid = String((r.body as any)?.sid || ''); if (!/^PN[0-9a-f]{32}$/i.test(sid)) fail(400, 'Choose a number', 'sid'); const t = await tx(c.scope, twilio), l = loginOf(t);
    const n = await said(() => api(l, 'GET', `/IncomingPhoneNumbers/${sid}.json`)); if (n.trunk_sid) fail(409, 'This number belongs to a SIP trunk at Twilio. Take it out of the trunk first.', 'sid');
    const before = Object.fromEntries(URLS.map(k => [k, n[k] || ''])); let i = '';
    // Our own row first: a call that comes in the second after must be known here.
    await tx(c.scope, async q => { const first = !(await q.one('select 1 from numbers where is_main')); i = (await q.one('insert into numbers (agency_id, account_id, channel_id, sid, phone, label, sms, voice, mms, is_main, before) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id', [c.agency.id, c.account.id, t.id, sid, n.phone_number, String(n.friendly_name || n.phone_number).slice(0, 60), !!n.capabilities?.sms, !!n.capabilities?.voice, !!n.capabilities?.mms, first, before]))!.id; await audit(q, r, c.me, 'Added a phone number', n.phone_number, at(c)) });
    try { await said(() => api(l, 'POST', `/IncomingPhoneNumbers/${sid}.json`, { SmsUrl: hookUrl(t.hook, 'sms'), SmsMethod: 'POST', VoiceUrl: hookUrl(t.hook, 'voice'), VoiceMethod: 'POST', StatusCallback: hookUrl(t.hook, 'ended'), StatusCallbackMethod: 'POST', VoiceApplicationSid: '', SmsApplicationSid: '' })) } catch (e) { await tx(c.scope, q => q.all('delete from numbers where id = $1', [i])); throw e }
    return { id: i };
  });
  app.put(K + '/numbers/:id', async r => {
    const c = await account(r, 'admin'), i = id((r.params as any).id), b = r.body as any, label = text(b?.label, 'a name', 60, 1, 'label'), s = Math.min(60, Math.max(5, Math.round(Number(b.ring_seconds)) || 25)), lang = VOICES.includes(b.lang) ? b.lang : 'en-US', record = !!b.record, notice = maybe(b.notice, 'notice', 500);
    if (record && !notice) fail(400, 'Write what callers hear before a call is recorded. In many countries that is the law.', 'notice');
    await tx(c.scope, async q => {
      const t = await anyPhone(q, i), raw = maybe(b.forward, 'forward', 40), forward = raw ? e164(raw, t.config.dial) || fail(400, 'Enter a full phone number with its country code', 'forward') : null, ring = (await q.all('select distinct user_id from memberships where user_id = any($1::uuid[])', [(Array.isArray(b.ring) ? b.ring : []).filter(isId)])).map(x => x.user_id);
      if (forward && await q.one('select 1 from numbers where phone = $1', [forward])) fail(400, 'This number is one of your own here. The call would come back to it.', 'forward');
      const away = forward && await far(q, c.agency.id, forward, 'calls'); if (away) fail(400, away, 'forward');
      if (b.is_main) await q.all('update numbers set is_main = false where id <> $1', [i]);
      if (!(await q.one('update numbers set label = $2, ring = $3, ring_seconds = $4, forward = $5, record = $6, notice = $7, greeting = $8, missed_text = $9, lang = $10, is_main = is_main or $11 where id = $1 returning id', [i, label, ring, s, forward, record, notice, maybe(b.greeting, 'greeting', 500), maybe(b.missed_text, 'missed_text', 600), lang, !!b.is_main]))) fail(404, 'Not found'); await audit(q, r, c.me, 'Changed a phone number', label, at(c));
    }); return {};
  });
  app.delete(K + '/numbers/:id', async r => {
    const c = await account(r, 'admin'), x = await tx(c.scope, async q => { const i = id((r.params as any).id), t = await anyPhone(q, i), n = await q.one('delete from numbers where id = $1 returning *', [i]); if (!n) return fail(404, 'Not found'); if (n.is_main) await q.all('update numbers set is_main = true where id = (select id from numbers order by created_at limit 1)'); await audit(q, r, c.me, 'Removed a phone number', n.phone, at(c)); return { t, n } }); const co = COMPANIES[x.t.company]; await quiet(async () => co ? await co.give(phone(x.t), x.n.sid, x.n.before) : await giveBack(loginOf(x.t), x.n)); return {};
  });

  /* Mailbox */
  const host = (v: unknown, name: string) => { const s = text(v, 'the server name', 200, 1, name).toLowerCase(); return /^[a-z0-9.:-]+$/.test(s) ? s : fail(400, 'Enter only the server name, for example smtp.example.com', name) };
  app.put(K + '/email', async r => {
    const c = await account(r, 'admin'), b = r.body as any, old = await tx(c.scope, q => channel(q, 'email')), address = email(b?.address, 'address'), typed = typeof b.password === 'string' && b.password ? b.password.slice(0, 500) : '', smtp_port = Number(b.smtp_port), imap = maybe(b.imap_host, 'imap_host'), imap_port = Number(b.imap_port) || 993; await limit('mailbox:' + c.account.id, 20, 15);
    if (![465, 587, 25, 2525].includes(smtp_port) && !process.env.TEST_TWILIO) fail(400, 'Use the port 465 or 587', 'smtp_port'); if (![993, 143].includes(imap_port) && !process.env.TEST_TWILIO) fail(400, 'Use the port 993', 'imap_port');
    const conf = { address, name: text(b.name, 'the name people see', 100, 1, 'name'), user: maybe(b.user, 'user', 254) || address, smtp_host: host(b.smtp_host, 'smtp_host'), smtp_port, ...(imap ? { imap_host: host(imap, 'imap_host'), imap_port } : {}), make_contacts: b.make_contacts !== false, signature: maybe(b.signature, 'signature', 2000) || '' };
    // The saved password is only ever used for the server it was typed for.
    const same = old && old.config.smtp_host === conf.smtp_host && old.config.imap_host === conf.imap_host && old.config.user === conf.user; if (!typed && !same) fail(400, 'Enter the password', 'password');
    const password = typed || secret(old!).password; await said(() => tryMail({ ...conf, password } as MailLogin)); const i = old?.id || randomUUID();
    await tx(c.scope, async q => { await q.all(`insert into channels (id, agency_id, account_id, kind, config, secret_enc, hook) values ($1, $2, $3, 'email', $4, $5, $6) on conflict (id) do update set config = excluded.config, secret_enc = excluded.secret_enc, error = null, next_check = now(), state = case when $7 then channels.state else '{}' end`, [i, c.agency.id, c.account.id, { ...conf, payer: same ? old!.config.payer : undefined }, seal(JSON.stringify({ password }), 'channel:' + i), old?.hook || randomBytes(24).toString('hex'), !!same]); await audit(q, r, c.me, old ? 'Changed the mailbox' : 'Connected a mailbox', address, at(c)) }); return {};
  });
  app.delete(K + '/email', async r => { const c = await account(r, 'admin'); await tx(c.scope, async q => { const m = await q.one(`delete from channels where kind = 'email' returning config`); if (!m) return fail(404, 'Not found'); await audit(q, r, c.me, 'Disconnected the mailbox', m.config.address, at(c)) }); return {} });
}
