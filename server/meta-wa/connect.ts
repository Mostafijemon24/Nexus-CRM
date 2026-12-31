// Connecting WhatsApp: through the sign-up window of Meta with the app of the agency, or with an app of one's own. And disconnecting.
import { askOld } from '../bits/history.ts';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { baseHost, urlFor } from '../config.ts';
import { open, seal, sha, sign, unsign } from '../crypto.ts';
import { tx } from '../db.ts';
import { account, audit, fail, hostOf, isId, limit, text } from '../http.ts';
import { appToken, graph, MetaError, verifyWord } from '../meta/graph.ts';
import { channel, secret, type At, type Channel } from '../talk.ts';
import { BASE, said, signKeys, subs, subscribe, WA_FIELDS } from './app.ts';
import { appOf, infoOf, mark, numbersOf, passOf, pinSeal, setState, type Num, type Seen } from './numbers.ts';

type Acc = Awaited<ReturnType<typeof account>>;
export const W = '/api/accounts/:acc/whatsapp', at = (c: Acc): At => ({ agency: c.agency.id, account: c.account.id });
const quiet = (f: () => Promise<unknown>) => f().catch(e => console.error('WhatsApp clean-up:', e.message)), esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`), ownHook = (c: Pick<Channel, 'hook'>) => `${BASE()}/hooks/meta/own/${c.hook}`;
type Link = { way: 'signup' | 'own'; waba: string; token: string; app: string | null; app_id: string; app_secret: string; user: string | null; until: number | null; phone?: string; biz?: boolean };
export type Problem = { id: string; phone: string; text: string; pin?: boolean };

/** Registers a number for sending through Meta, with a PIN that only this program knows. */
export async function register(a: At, token: string, n: { id: string; ext_id: string; phone: string }, pin = String(randomInt(0, 1_000_000)).padStart(6, '0')): Promise<Problem | null> {
  try { await graph(token, `${n.ext_id}/register`, { json: { messaging_product: 'whatsapp', pin }, ms: 60_000 }) } catch (e: any) { if (!e.known) throw e; return { id: n.id, phone: n.phone, text: e.code === 133005 ? 'This number already has a PIN at Meta. Enter it to register the number.' : e.message, pin: e.code === 133005 } }
  await tx({ scope: 'account', ...a }, q => q.all(`update wa_numbers set pin_enc = $2, state = 'CONNECTED' where id = $1`, [n.id, pinSeal(n.id, pin)])); return null;
}
const addNumbers = (l: Seen[], c: { id: string }, a: At, main: string | null) => ({ sql: `insert into wa_numbers (agency_id, account_id, channel_id, ext_id, phone, name, name_state, quality, tier, state, biz_app, is_main, checked_at, low_at) select $1, $2, $3, x->>'ext_id', x->>'phone', x->>'name', x->>'name_state', x->>'quality', x->>'tier', x->>'state', (x->>'biz_app')::boolean, x->>'ext_id' is not distinct from $5::text, now(), case when x->>'quality' = 'RED' or x->>'state' in ('FLAGGED', 'RESTRICTED') then now() end from jsonb_array_elements($4::jsonb) x on conflict (account_id, ext_id) do nothing`, v: [a.agency, a.account, c.id, JSON.stringify(l), main] });
export const insertNumbers = addNumbers;

/** Everything that both ways have in common. What went wrong with single numbers comes back; everything else throws. */
async function link(c: Acc, r: any, o: Link): Promise<{ problems: Problem[]; again: boolean }> {
  const a = at(c), [info, nums] = await said(() => Promise.all([infoOf(o.token, o.waba), numbersOf(o.token, o.waba)]), 'waba');
  // Meta calls the address while we set it up, so the connection is stored first and taken back when that fails.
  const x = await tx(c.scope, async q => {
    await q.all('select pg_advisory_xact_lock(hashtext($1))', ['waba:' + o.waba]); await q.all('select pg_advisory_xact_lock(hashtext($1))', ['wa:' + a.account]);
    if ((await q.one('select wa_taken($1, $2) as x', [o.waba, a.account]))!.x) fail(409, 'This WhatsApp account is already connected to another sub-account. Disconnect it there first.', 'waba');
    const old = await q.one<Channel>(`select * from channels where kind = 'whatsapp' for update`); if (old && old.config.waba !== o.waba) fail(409, 'Another WhatsApp account is connected here. Disconnect it first.', 'waba');
    const i = old?.id || randomUUID(), hook = old?.hook || randomBytes(24).toString('hex'), dial = nums.find(n => n.dial)?.dial || (await channel(q, 'twilio'))?.config.dial;
    const conf = { ...old?.config, waba: o.waba, name: info.name, app_id: o.app_id, way: o.way, dial: dial || old?.config.dial, fb_user: o.way === 'signup' ? o.user || undefined : undefined }, sec = { token: o.token, ...(o.app ? {} : { app_secret: o.app_secret }) };
    await q.all(`insert into channels (id, agency_id, account_id, kind, config, secret_enc, hook, app, checked_at) values ($1, $2, $3, 'whatsapp', $4, $5, $6, $7, now()) on conflict (id) do update set config = excluded.config, secret_enc = excluded.secret_enc, app = excluded.app, error = null, checked_at = now()`, [i, a.agency, a.account, conf, seal(JSON.stringify(sec), 'channel:' + i), hook, o.app]);
    // The first time all numbers come along. Later only the one that was just added; the others were taken out by somebody.
    const had = (await q.all('select ext_id, is_main from wa_numbers')), fresh = nums.filter(n => !had.length || n.ext_id === o.phone), main = had.some(n => n.is_main) ? null : (nums.find(n => n.ext_id === o.phone) || nums[0])?.ext_id || null; const s = addNumbers(fresh, { id: i }, a, main); await q.all(s.sql, s.v);
    const rows = await q.all<Num>('select * from wa_numbers'); return { old, i, hook, rows };
  });
  const app = { id: o.app_id, secret: o.app_secret }, url = `${BASE()}/hooks/meta/own/${x.hook}`, word = verifyWord(x.hook, o.app_secret); let news = 'set';
  try {
    if (o.way === 'own') news = await appNews(app, url, word).catch(e => { if (!e.known) throw e; return 'other' });
    await graph(o.token, `${o.waba}/subscribed_apps`, { json: { override_callback_uri: url, verify_token: word }, ms: 40_000 });
  } catch (e: any) {
    await tx(c.scope, q => x.old ? q.all('update channels set config = $2, secret_enc = $3, app = $4, error = $5 where id = $1', [x.i, x.old.config, x.old.secret_enc, x.old.app, x.old.error]) : q.all('delete from channels where id = $1', [x.i])); if (!e.known) throw e; return fail(400, `Meta could not reach this program or refused its address: ${e.message}`);
  }
  await tx(c.scope, async q => { await setState(q, x.i, { review: info.review, verified: info.verified, until: o.until, warned: null, dead: false, ban: null, news, more: nums.filter(n => !x.rows.some(z => z.ext_id === n.ext_id)).map(z => ({ id: z.ext_id, phone: z.phone, name: z.name, state: z.state })) }); await mark(q, a, { kind: 'account', now: x.old ? 'AGAIN' : 'CONNECTED' }); await audit(q, r, c.me, x.old ? 'Connected WhatsApp again' : 'Connected WhatsApp', info.name, a) });
  const problems: Problem[] = []; if (o.way === 'signup') for (const n of x.rows) { const s = nums.find(z => z.ext_id === n.ext_id); if (!s || s.on || s.biz_app || (o.biz && n.ext_id === o.phone) || (o.phone && n.ext_id !== o.phone)) continue; const p = await register(a, o.token, n); if (p) problems.push(p) }
  if (o.biz && o.phone) { await tx(c.scope, q => q.all('update wa_numbers set biz_app = true where ext_id = $1', [o.phone])); await askOld(a, o.token, o.phone).catch(e => console.error('old chats:', e.message)) } return { problems, again: !!x.old };
}
/** The address of an app that somebody uses for other programs too is left alone. Messages still come here, because the business account gets an address of its own. */
async function appNews(app: { id: string; secret: string }, url: string, word: string): Promise<'set' | 'other'> {
  const s = (await subs(app)).find(z => z.object === 'whatsapp_business_account' && z.active !== false), to = s?.callback_url || '';
  if (to && to !== url) { const mine = to.startsWith(BASE() + '/hooks/meta/own/') && to.split('/').pop()!, used = mine && await tx({ scope: 'system' }, q => q.one('select 1 from channels where hook = $1', [mine])); if (!mine || used) return 'other' }
  await subscribe(app, 'whatsapp_business_account', url, word, WA_FIELDS, 'messages,account_update,phone_number_quality_update,phone_number_name_update,message_template_status_update'); return 'set';
}

const CSP = "default-src 'none'; script-src 'self' https://connect.facebook.net; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https://*.facebook.com https://*.fbcdn.net; connect-src https://*.facebook.com https://connect.facebook.net; frame-src https://*.facebook.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
type State = { k: string; s: string; h: string; a: string; g: string; n: string };
const readState = (v: unknown): State | null => { const s = unsign(String(v || '')); return s?.k === 'wa-signup' ? s : null };
const OLD = 'This sign-up has expired. Start again.';

export default async function (app: FastifyInstance) {
  /* 1. The sign-up window of Meta. It only works on one address, so it opens on the main domain and hands its result to the page that opened it. */
  app.post(W + '/signup', async r => {
    const c = await account(r, 'admin'), k = await tx(c.scope, signKeys); if (!k?.extra.wa_config) return fail(409, 'Your agency has not set up the Meta sign-up yet'); await limit('wa:' + c.account.id, 40, 15);
    const s = sign({ k: 'wa-signup', s: c.me.session, h: hostOf(r), a: c.account.id, g: c.agency.id, n: randomBytes(9).toString('base64url') }, 20 * 60_000); return { state: s, url: `${BASE()}/meta/signup?s=${encodeURIComponent(s)}`, from: BASE() };
  });
  app.get('/meta/signup', async (r, p) => {
    const s = readState((r.query as any)?.s); if (hostOf(r) !== baseHost) return fail(404, 'Not found'); p.header('content-security-policy', CSP).header('referrer-policy', 'origin').header('cache-control', 'no-store').type('text/html; charset=utf-8');
    const k = s && isId(s.a) ? await tx({ scope: 'account', agency: s.g, account: s.a }, signKeys) : null, page = (b: string, d = '') => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Connect WhatsApp</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/css/fonts.css"><link rel="stylesheet" href="/css/app.css"></head><body class="wcpop"${d}><main class="card col">${b}</main>${d ? '<script src="/js/meta-signup.js"></script>' : ''}</body></html>`;
    if (!s || !k?.extra.wa_config) return p.status(400).send(page(`<h1>Connect WhatsApp</h1><p>${OLD}</p>`));
    return p.send(page('<h1>Connect WhatsApp</h1><p>Meta opens its own window now. Log in there, choose or make your business, and confirm your phone number.</p><p id="msg" class="muted" role="status">One moment.</p><div><button type="button" class="btn pri" id="go" disabled>Continue with Meta</button></div>', ` data-app="${esc(k.client_id)}" data-config="${esc(k.extra.wa_config)}" data-state="${esc(String((r.query as any).s))}" data-to="${esc(urlFor(s.h))}"`));
  });
  app.post(W + '/signup/finish', async r => {
    const c = await account(r, 'admin'), b = r.body as any, s = readState(b?.state); if (!s || s.s !== c.me.session || s.h !== hostOf(r) || s.a !== c.account.id || s.g !== c.agency.id) return fail(400, OLD); await limit('wa:' + c.account.id, 40, 15);
    const k = await tx(c.scope, signKeys); if (!k) return fail(409, 'Your agency has not set up the Meta sign-up yet'); const app = { id: k.client_id, secret: k.secret }, num = (v: unknown) => /^\d{5,30}$/.test(String(v || '')) ? String(v) : ''; let token = '';
    // Second step: Meta named several accounts and somebody has chosen one. The token waited in the browser, sealed for this account.
    if (b.pick) { try { const t = JSON.parse(open(String(b.pick), 'wa-pick:' + c.account.id)); if (t.until < Date.now()) throw 0; token = t.token } catch { return fail(400, OLD) } }
    else { const code = text(b.code, 'the code', 4000, 5, 'code'); await limit('connect:' + sha(String(b.state)).toString('hex'), 1, 25); const t = await said(() => graph(appToken(app.id, app.secret), `oauth/access_token?${new URLSearchParams({ client_id: app.id, client_secret: app.secret, code })}`)); token = String(t?.access_token || ''); if (!token) return fail(400, 'Meta did not accept the sign-up. Start again.') }
    const pass = await said(() => passOf(app, token)); if (!pass.valid || pass.app !== app.id) return fail(400, 'Meta did not accept the sign-up. Start again.'); let waba = num(b.waba);
    // The window names the account, but only what the token really opens counts.
    if (waba && pass.wabas.length && !pass.wabas.includes(waba)) return fail(400, 'This WhatsApp account does not belong to the sign-up. Start again.');
    if (!waba) { if (!pass.wabas.length) return fail(400, 'No WhatsApp account was chosen at Meta. Start again and finish all steps.'); if (pass.wabas.length > 1) { const l = await Promise.all(pass.wabas.slice(0, 20).map(async i => ({ id: i, name: await infoOf(token, i).then(x => x.name, () => 'WhatsApp') }))); return { choose: l, pick: seal(JSON.stringify({ token, until: Date.now() + 10 * 60_000 }), 'wa-pick:' + c.account.id) } } waba = pass.wabas[0]! }
    return await link(c, r, { way: 'signup', waba, token, app: k.id, app_id: app.id, app_secret: app.secret, user: pass.user, until: pass.until, phone: num(b.phone) || undefined, biz: !!b.biz });
  });

  /* 2. An app of one's own. Each value is tried at Meta, so that the message says which one is wrong. */
  app.put(W, async r => {
    const c = await account(r, 'admin'), b = r.body as any, digits = (v: unknown, name: string, f: string) => { const s = String(v ?? '').replace(/\s/g, ''); return /^\d{5,30}$/.test(s) ? s : fail(400, `Enter ${name}. It has only digits.`, f) };
    const waba = digits(b?.waba, 'the ID of the WhatsApp account', 'waba'), app_id = digits(b?.app_id, 'the app ID', 'app_id'), app_secret = text(b?.app_secret, 'the app secret', 200, 5, 'app_secret'), token = text(b?.token, 'the token', 4000, 5, 'token'); await limit('wa:' + c.account.id, 40, 15);
    let pass; try { pass = await passOf({ id: app_id, secret: app_secret }, token) } catch (e: any) { if (!e.known) throw e; return fail(400, e instanceof MetaError && !e.again ? 'The app ID and the app secret do not belong together. Copy both again.' : e.message, 'app_secret') }
    if (!pass.valid) return fail(400, 'This token is not valid or has ended. Make a new one.', 'token'); if (pass.app !== app_id) return fail(400, 'This token was made for another app. Choose this app when you make the token.', 'token');
    const miss = ['whatsapp_business_management', 'whatsapp_business_messaging'].filter(s => !pass.scopes.includes(s)); if (miss.length) return fail(400, `This token has no permission for ${miss.join(' and ')}. Tick it when you make the token.`, 'token');
    try { await graph(token, `${waba}?fields=id,name`) } catch (e: any) { if (!e.known) throw e; return fail(400, e.again ? e.message : 'No WhatsApp account with this ID can be opened with this token. Check the ID, and give the system user access to the account.', 'waba') }
    return await link(c, r, { way: 'own', waba, token, app: null, app_id, app_secret, user: pass.user, until: pass.until });
  });

  app.delete(W, async r => {
    const c = await account(r, 'admin'), x = await tx(c.scope, async q => { const t = await q.one<Channel>(`select * from channels where kind = 'whatsapp' for update`); if (!t) return fail(404, 'Not found'); const app = await appOf(q, t); await q.all('delete from channels where id = $1', [t.id]); await q.all(`update net_people set blocked_at = null where channel = 'WhatsApp' and blocked_at is not null`); await audit(q, r, c.me, 'Disconnected WhatsApp', t.config.name, at(c)); return { t, app } }), token = secret(x.t).token, i = x.t.config.waba;
    // Another program may use the same app, so only our own address is taken out then.
    await quiet(() => x.t.config.way === 'own' && x.t.state?.news === 'other' ? graph(token, `${i}/subscribed_apps`, { method: 'POST' }) : graph(token, `${i}/subscribed_apps`, { method: 'DELETE' }));
    if (x.t.config.way === 'own' && x.t.state?.news === 'set' && x.app) await quiet(async () => { if ((await subs(x.app!)).some(s => s.object === 'whatsapp_business_account' && s.callback_url === ownHook(x.t))) await graph(appToken(x.app!.id, x.app!.secret), `${x.app!.id}/subscriptions?object=whatsapp_business_account`, { method: 'DELETE' }) }); return {};
  });
}
