// More ways into the customer portal: with Google (OpenID Connect), and with a code by text message or WhatsApp.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config, urlFor } from '../config.ts';
import { appKeys, back, idToken, PROVIDERS } from '../connections.ts';
import { same, seal, sha, sign, token } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { esc } from '../draw.ts';
import { homeOf, type At } from '../fill.ts';
import { Fail, fail, hostOf, id, isId, limit } from '../http.ts';
import { codeAsk, confirmPhone, confOf, enterAs, member, scopeOf, spot, wanted, type Conf, type Spot, type Want } from '../members/core.ts';
import { tell } from '../pay/money.ts';
import { channel, SURE } from '../talk.ts';
import { e164, spellings } from '../twilio.ts';
import { t } from '../words.ts';
import { HIDDEN } from './hide.ts';

const A = '/api/public/portal';
/* ---- Google ---- */
/** Whether the button shows: the account wants it, and somebody has entered the keys of a program at Google. */
export const googleOn = async (q: Q, c: Conf) => c.portal.google && !!await appKeys(q, 'google');
const G = '<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
export const googleButton = (w: (s: string) => string, account: string, want?: Want) => `<p class="btg" data-google><a class="mpb" rel="nofollow" href="${A}/${account}/google${want ? `?want=${encodeURIComponent(JSON.stringify(want))}` : ''}">${G}<span>${esc(w('Continue with Google'))}</span></a></p>`;
/** What stands over the login after somebody came back without one. */
export const NOTES: Record<string, string> = { no: 'The login with Google did not work. Try again, or use a code.', old: 'This took too long or began in another browser. Please try again.', unknown: 'We do not know this email address here. Log in with another one, or ask us for access.', blocked: 'This login is not possible any more. Please contact us.', code: 'Please confirm once that this email address is yours. A message with a code is on its way.' };
const COOKIE = config.https ? '__Host-nexus-google' : 'nexus-google', cookie = (r: FastifyRequest) => { const v = (r.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1) || ''; return /^[\w-]{20,100}$/.test(v) ? v : '' };
const nonceOf = (browser: string) => sha('google:' + browser).toString('hex');
type Go = { k: 'portal'; at: { agency: string; account: string }; h: string; b: string; n: string; w: Want };

/** Google sends everybody back to the one address on the main domain. From here it goes on to the address of the client, with a key that only works once and only in the browser that began. */
export async function googleBack(p: FastifyReply, st: Go, b: any) {
  const home = (x: string) => p.redirect(`${urlFor(st.h)}${st.b}?google=${x}`); if (!isId(st.at?.account) || !isId(st.at?.agency)) return fail(400, 'This sign-in has expired. Start again.'); if (b.error || !b.code) return home('no');
  const s = scopeOf(st.at); let c: any; try { c = await tx(s, q => idToken(q, 'google', String(b.code).slice(0, 2000))) } catch { return home('no') }
  // The token came straight from Google over an encrypted line, so its signature needs no second look (OpenID Connect Core, 3.1.3.7). What it says does.
  if (!c || !['https://accounts.google.com', 'accounts.google.com'].includes(c.iss) || c.aud !== c.client || !(Number(c.exp) * 1000 > Date.now() - 60_000) || c.nonce !== st.n || typeof c.sub !== 'string' || !c.sub || typeof c.email !== 'string') return home('no'); if (c.email_verified !== true && c.email_verified !== 'true') return home('no');
  // Google itself runs this mailbox only for gmail.com and for its business customers. Any other address was checked once, long ago perhaps.
  const mail = c.email.trim().toLowerCase(), sure = mail.endsWith('@gmail.com') || (typeof c.hd === 'string' && !!c.hd), key = token();
  await tx(s, q => q.all('insert into portal_google (agency_id, account_id, key_hash, browser_hash, host, email, name, sub, sure, want) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [st.at.agency, st.at.account, sha(key), Buffer.from(st.n, 'hex'), st.h, mail.slice(0, 200), String(c.name || '').replace(/\0/g, '').slice(0, 160), c.sub.slice(0, 255), sure, JSON.stringify(st.w || {})]));
  return p.header('referrer-policy', 'no-referrer').redirect(`${urlFor(st.h)}${A}/${st.at.account}/google/done?key=${key}`);
}

/* ---- A code by text message or WhatsApp ---- */
export const looksLikePhone = (s: string) => !s.includes('@') && /^[+(\d][\d\s().\/-]{5,}$/.test(s) && s.replace(/\D/g, '').length >= 6;
const dialOf = async (q: Q) => String((await channel(q, 'twilio'))?.config.dial || (await channel(q, 'whatsapp'))?.config.dial || '');
/** The code goes to a number only when it surely belongs to this person: they have shown it before, or the number is all that is known about them. Otherwise somebody could leave their own number in a form under the email of another person, and get in. */
export async function phoneLogin(s: Spot, raw: string, want?: Want) {
  return await tx(s.scope, async q => {
    const h = await homeOf(q, s.at), dial = await dialOf(q), full = e164(raw, dial) || raw, d = full.replace(/\D/g, ''); await limit(`portal:${s.at.account}:${d}`, 5, 60); await limit('portal-sms:' + s.at.account, 100, 60); // every text costs money, whoever asks for it
    const k = await q.one(`select k.id, k.phone, m.status from contacts k left join members m on m.contact_id = k.id where k.deleted_at is null and regexp_replace(k.phone, '\\D', '', 'g') = any($1) and (k.email is null or m.phone_ok = regexp_replace(k.phone, '\\D', '', 'g')) order by m.id is not null desc, k.updated_at desc limit 1`, [spellings(full, dial)]), may = !!k && k.status !== 'Blocked';
    const x = await codeAsk(q, s, { contact: k?.id || null, mail: '', want, known: may, phone: k?.phone?.replace(/\D/g, '') || null }); if (may) await sendCode(q, s.at, k!.id, x.id, x.code, h.name, h.lang);
    return { ticket: x.id, msg: t(h.lang, 'If we know this number, a message with a code is on its way.') };
  });
}
/** The code itself is never readable in the conversation. It is put in at the moment of sending. Returns why it could not go out. */
async function sendCode(q: Q, at: At, contact: string, x: string, code: string, name: string, lang: string) {
  const w = (y: string) => t(lang, y); return await tell(q, at, contact, 'SMS', { use: 'login', key: 'login:' + x, subject: w('Login code'), text: `${HIDDEN} ${w('is your code for')} ${name}. ${w('It works once and for 20 minutes. Do not give it to anybody.')}`, vars: { code: HIDDEN }, hide: seal(code, 'code:' + contact), auto: 'Customer portal' });
}

export async function loginRoutes(app: FastifyInstance) {
  app.get(A + '/:key/google', async (r, p) => {
    const s = await spot(r, id((r.params as any).key)); await limit('portal:' + r.ip, 20, 60); const k = await tx(s.scope, async q => await googleOn(q, await confOf(q)) ? appKeys(q, 'google') : null); if (!k) return fail(404, 'Not found');
    let w: Want = {}; try { const x = JSON.parse(String((r.query as any).want || '{}').slice(0, 500)); if (isId(x.course)) w.course = x.course; if (isId(x.group)) w.group = x.group; if (/^[A-Za-z0-9]{6,40}$/.test(String(x.ref || ''))) w.ref = String(x.ref) } catch { w = {} }
    const mine = cookie(r) || token(), n = nonceOf(mine), state = sign({ k: 'portal', at: { agency: s.at.agency, account: s.at.account! }, h: hostOf(r), b: s.base, n, w } satisfies Go, 15 * 60_000);
    p.header('set-cookie', `${COOKIE}=${mine}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1200${config.https ? '; Secure' : ''}`).header('cache-control', 'no-store');
    return p.redirect(`${PROVIDERS.google!.auth}?` + new URLSearchParams({ client_id: k.id, redirect_uri: back(), response_type: 'code', scope: 'openid email profile', nonce: n, state, prompt: 'select_account' }));
  });
  app.get(A + '/:key/google/done', async (r, p) => {
    const s = await spot(r, id((r.params as any).key)), home = (x: string) => p.redirect(`${s.base}?google=${x}`); p.header('referrer-policy', 'no-referrer').header('cache-control', 'no-store'); await limit('portal-code:' + r.ip, 40, 15); const mine = cookie(r), key = String((r.query as any).key || '').slice(0, 100);
    const x = await tx(s.scope, q => q.one('select * from portal_google where key_hash = $1 and host = $2 and expires_at > now()', [sha(key), hostOf(r)])); if (!x || !mine || !same(x.browser_hash, Buffer.from(nonceOf(mine), 'hex'))) return home('old');
    try {
      const z = await tx(s.scope, async q => {
        if (!await q.one('delete from portal_google where id = $1 returning id', [x.id])) return { go: 'old' }; const c = await confOf(q); if (!await googleOn(q, c)) return { go: 'no' };
        const o = await wanted(q, x.want), l = await q.all(`select k.id, m.status, m.google_sub, m.google_email from contacts k left join members m on m.contact_id = k.id where lower(k.email) = $1 and k.deleted_at is null and k.${SURE.slice(1, -1)} order by m.id is not null desc, (select count(*) from payments where contact_id = k.id) desc, k.updated_at desc limit 1`, [x.email]), k = l[0];
        if (k?.status === 'Blocked') return { go: 'blocked' }; if (!k && !c.portal.signup && !o.open) return { go: 'unknown' };
        if (x.sure || (k?.google_sub === x.sub && k?.google_email === x.email)) return { url: await enterAs(r, p, s, q, { contact: k?.id || null, email: x.email, name: x.name, want: o.want, google: x.sub }) };
        const y = await codeAsk(q, s, { contact: k?.id || null, mail: x.email, name: x.name, want: o.want, known: true, google: x.sub }); await y.send(r); return { go: 'code&ticket=' + y.id };
      });
      return 'url' in z ? p.redirect(s.site.kind === 'pages' ? z.url!.replace(/^\/portal\/[^/]+/, '/portal') : z.url!) : home(z.go!);
    } catch (e) { if (e instanceof Fail) return home(e.status === 403 ? 'blocked' : 'no'); throw e }
  });
  /* Under Profile: this number is mine, so it may be used to log in. */
  app.post(A + '/phone', async r => {
    const m = await member(r); await limit('portal-phone:' + m.contact, 5, 60); const s = await spot(r, m.at.account!);
    return await tx(m.scope, async q => { if (!(await confOf(q)).portal.phone) return fail(404, 'Not found'); const k = (await q.one('select phone from contacts where id = $1', [m.contact]))!, h = await homeOf(q, m.at), d = String(k.phone || '').replace(/\D/g, ''); if (d.length < 6) return fail(400, 'Save your phone number first'); const x = await codeAsk(q, s, { contact: m.contact, mail: '', known: true, phone: d }), no = await sendCode(q, m.at, m.contact, x.id, x.code, h.name, h.lang); if (no) return fail(409, 'We cannot send messages to this number at the moment'); return { url: `${s.base}/profile?phone=${x.id}` } });
  });
  app.post(A + '/phone/code', async r => { const m = await member(r), b = r.body as any; await limit('portal-code:' + r.ip, 40, 15); await confirmPhone(m, b); return { url: `${(await spot(r, m.at.account!)).base}/profile` } });
}
/** Under Profile: the box to confirm a number. */
export async function phoneBox(q: Q, contact: string, w: (s: string) => string, ticket: string, look: boolean, form: (api: string, inner: string, button: string) => string) {
  const k = await q.one(`select k.phone, m.phone_ok = regexp_replace(k.phone, '\\D', '', 'g') as ok from contacts k left join members m on m.contact_id = k.id where k.id = $1`, [contact]); const box = (s: string) => `<section class="mpc"><h2>${esc(w('Log in with your phone'))}</h2>${s}</section>`;
  if (!k?.phone) return box(`<p class="sub">${esc(w('Save your phone number first. Then you can use it to log in.'))}</p>`); if (k.ok) return box(`<p><bdi>${esc(k.phone)}</bdi></p><p class="sub">${esc(w('This number is confirmed. You can log in with it.'))}</p>`);
  if (!look && isId(ticket) && await q.one('select 1 from member_codes where id = $1 and contact_id = $2 and used_at is null and expires_at > now()', [ticket, contact])) return box(form(A + '/phone/code', `<p role="status">${esc(w('A message with a code is on its way.'))}</p><input type="hidden" name="ticket" value="${ticket}"><label class="f"><span>${esc(w('Code'))}</span><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></label>`, 'Confirm'));
  return box(form(A + '/phone', `<p><bdi>${esc(k.phone)}</bdi></p><p class="sub">${esc(w('We send a code to this number. After that you can log in with it.'))}</p>`, 'Send me a code'));
}
export const loginClean = () => tx({ scope: 'system' }, q => q.all('delete from portal_google where expires_at < now()'));
