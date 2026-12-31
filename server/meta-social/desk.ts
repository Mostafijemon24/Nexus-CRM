// The Facebook login of an account: which pages and Instagram accounts are used and for what, what Meta has allowed, how long the login lasts, and the greeting in the chat.
import type { FastifyInstance } from 'fastify';
import { appKeys, back, keep, service, signIn } from '../connections.ts';
import { randomBytes } from 'node:crypto';
import { seal, sign } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, hostOf, limit, oneOf } from '../http.ts';
import { notify } from '../notify.ts';
import { channel, clean, secret, type At, type Channel } from '../talk.ts';
import { appToken, every, graph, MetaError, verifyWord } from '../meta/graph.ts';

export type Page = { id: string; name: string; ig: string | null; ig_name: string | null; on: boolean; /** each part is on unless it says false */ messages?: boolean; comments?: boolean; leads?: boolean; tasks?: string[]; /** not in the login any more */ lost?: boolean; error?: string | null; hello?: Record<string, Hello> };
type Hello = { greeting?: string; ice?: { q: string }[]; menu?: { title: string; url?: string }[] };
export const SYS = { scope: 'system' } as const, inside = (at: At) => ({ scope: 'account', ...at }) as const, here = (c: any): At => ({ agency: c.agency.id, account: c.account.id });
export const uses = (p: Page, k: 'messages' | 'comments' | 'leads') => p.on && p[k] !== false;
export const pagesOf = (c: Channel | undefined) => (c?.config.pages || []) as Page[];

/* ---- What we ask for, and what stops working without it ---- */
export const NEEDS: { perm: string; for: ('messages' | 'comments' | 'leads' | 'all')[]; ig?: true; off: string }[] = [
  { perm: 'pages_show_list', for: ['all'], off: 'The list of your pages cannot be read.' },
  { perm: 'pages_manage_metadata', for: ['all'], off: 'Meta does not send us news about your pages. Messages, comments and leads do not come in by themselves.' },
  { perm: 'pages_messaging', for: ['messages'], off: 'Messages on Messenger cannot be read or answered.' },
  { perm: 'instagram_basic', for: ['messages', 'comments'], ig: true, off: 'Instagram accounts cannot be used.' },
  { perm: 'instagram_manage_messages', for: ['messages'], ig: true, off: 'Messages on Instagram cannot be read or answered.' },
  { perm: 'pages_read_engagement', for: ['comments', 'leads'], off: 'Posts and comments on Facebook cannot be read.' },
  { perm: 'pages_read_user_content', for: ['comments'], off: 'Comments that other people write on Facebook cannot be read.' },
  { perm: 'pages_manage_engagement', for: ['comments'], off: 'Comments on Facebook cannot be answered, liked, hidden or deleted.' },
  { perm: 'instagram_manage_comments', for: ['comments'], ig: true, off: 'Comments on Instagram cannot be read or answered.' },
  { perm: 'leads_retrieval', for: ['leads'], off: 'Leads from forms in ads cannot be fetched.' },
  { perm: 'pages_manage_ads', for: ['leads'], off: 'The lead forms of your pages cannot be listed.' },
  { perm: 'ads_management', for: ['leads'], off: 'Meta may not send new leads by itself. They are still fetched every 15 minutes when the other permissions are there.' },
  { perm: 'ads_read', for: ['leads'], off: 'The names of the ad and the campaign are missing on new leads.' },
];
const SCOPES = [...NEEDS.map(x => x.perm), 'business_management'], POSTS = ['pages_manage_posts', 'read_insights', 'instagram_content_publish', 'instagram_manage_insights'];
const TASKS: Record<string, [string, string]> = { messages: ['MESSAGING', 'answer messages'], comments: ['MODERATE', 'manage comments'], leads: ['ADVERTISE', 'see leads'] };
const APPROVAL = 'Until Meta has reviewed your program (app review and business verification), only people with a role in it can connect their pages.';
const FIELDS: Record<'messages' | 'comments' | 'leads', string[]> = { messages: ['messages', 'message_echoes', 'message_edits', 'message_reactions', 'message_deliveries', 'message_reads', 'messaging_postbacks', 'messaging_referrals', 'messaging_optins'], comments: ['feed'], leads: ['leadgen'] };
const ALL = Object.values(FIELDS).flat();

type State = { perms?: string[]; declined?: string[]; only?: Record<string, string[]>; end?: number; posts?: boolean; news?: string; told?: string; [k: string]: any };
/** What is missing for the parts that are turned on. */
export function missing(c: Channel) {
  const st = c.state as State, l = pagesOf(c).filter(p => p.on), out: { perm: string; off: string; page?: string }[] = []; if (!st.perms) return out;
  const wanted = (n: (typeof NEEDS)[number], p: Page) => (!n.ig || p.ig) && (n.for[0] === 'all' || n.for.some(k => k !== 'all' && uses(p, k)));
  for (const n of NEEDS) { if (!st.perms.includes(n.perm)) { if (!l.length ? !n.ig : l.some(p => wanted(n, p))) out.push({ perm: n.perm, off: n.off }); continue }
    // Meta can give a permission for some pages only.
    const ids = st.only?.[n.perm]; if (ids?.length) for (const p of l) if (wanted(n, p) && !ids.includes(p.id) && !(p.ig && ids.includes(p.ig))) out.push({ perm: n.perm, off: n.off, page: p.name }) }
  for (const p of l) if (p.tasks?.length) for (const k of ['messages', 'comments', 'leads'] as const) if (uses(p, k) && !p.tasks.includes(TASKS[k]![0])) out.push({ perm: TASKS[k]![0], page: p.name, off: `The person who logged in has no right to ${TASKS[k]![1]} on this page.` });
  return out;
}
const appRow = (q: Q) => q.one<{ id: string; client_id: string }>(`select id, client_id from app_keys where provider = 'facebook' order by agency_id is null limit 1`);

/** Asks Meta what a login may do and how long it lasts. */
async function look(at: At, token: string): Promise<{ ok: boolean; error: string | null; state: State; user: string | null }> {
  const k = await tx(inside(at), q => appKeys(q, 'facebook')); if (!k) throw new MetaError('The keys of the Meta app are missing');
  const d = (await graph(appToken(k.id, k.secret), `debug_token?input_token=${encodeURIComponent(token)}`))?.data || {}, list = await graph(token, 'me/permissions').then(r => r?.data as { permission: string; status: string }[], () => []);
  const got = [...new Set<string>([...(d.scopes || []), ...(list || []).filter(x => x.status === 'granted').map(x => x.permission)])], declined = (list || []).filter(x => x.status !== 'granted').map(x => x.permission), ends = [d.expires_at, d.data_access_expires_at].map(Number).filter(x => x > 0);
  return { ok: d.is_valid !== false, error: d.is_valid === false ? 'The Facebook login is not valid any more. Connect it again.' : null, user: d.user_id ? String(d.user_id) : null, state: { perms: got.filter(p => !declined.includes(p)), declined, only: Object.fromEntries((d.granular_scopes || []).filter((x: any) => x.target_ids?.length).map((x: any) => [x.scope, x.target_ids.map(String)])), end: ends.length ? Math.min(...ends) * 1000 : 0 } };
}

/** The login is kept as the one meta channel of the account. Pages that were in use stay in use. */
async function login(at: At, l: { access: string; until: number }, by: string, st: any) {
  const me = await graph(l.access, 'me?fields=id,name'), list = await every(l.access, 'me/accounts?fields=id,name,access_token,tasks,instagram_business_account{id,username}&limit=100', 500); if (!list.length) throw new MetaError('This login has no Facebook page. Log in again and choose at least one page, or use the login of somebody who manages the page.');
  const s = await look(at, l.access), app = await tx(inside(at), appRow); if (!app) throw new MetaError('The keys of the Meta app are missing');
  const c = await tx(inside(at), async q => {
    await q.all('select pg_advisory_xact_lock(hashtext($1))', ['meta:' + at.account]); const old = await channel(q, 'meta'), was = pagesOf(old), found: Page[] = list.map((p: any) => { const o = was.find(x => x.id === String(p.id)); return { ...o, id: String(p.id), name: clean(p.name, 160), ig: p.instagram_business_account?.id ? String(p.instagram_business_account.id) : null, ig_name: p.instagram_business_account?.username || null, tasks: p.tasks || [], on: !!o?.on, lost: false, error: null } });
    for (const p of was) if (p.on && !found.some(x => x.id === p.id)) found.push({ ...p, on: false, lost: true, error: null });
    const config = { ...old?.config, pages: found, app_id: app.client_id, name: clean(me.name, 160), fb_user: String(me.id || s.user || ''), by }, state = { ...Object.fromEntries(Object.entries(old?.state || {}).filter(([k]) => k.includes(':'))), ...s.state, posts: !!st?.posts };
    const row = (await q.one<{ id: string }>(`insert into channels (agency_id, account_id, kind, config, secret_enc, hook, app, state, checked_at) values ($1, $2, 'meta', $3, '', $4, $5, $6, now()) on conflict (account_id, kind) do update set config = excluded.config, app = excluded.app, state = excluded.state, error = null, checked_at = now() returning id`, [at.agency, at.account, config, randomBytes(24).toString('hex'), app.id, state]))!;
    await q.all('update channels set secret_enc = $2 where id = $1', [row.id, seal(JSON.stringify({ token: l.access, until: l.until, pages: Object.fromEntries(list.map((p: any) => [String(p.id), p.access_token])) }), 'channel:' + row.id)]); return (await channel(q, 'meta'))!;
  });
  await listen(at, c); for (const p of pagesOf(c).filter(p => p.on)) await hook(at, p.id); if (st?.posts) await share(at).catch(() => {}); return { label: me.name as string };
}
service('meta_social', { name: 'Facebook and Instagram', about: '', hidden: true, oauth: { provider: 'facebook', scope: SCOPES.join(',') }, done: (at, l, by, st) => login(at as At, l, by, st) });

/** Meta has to know where to send the news of the app. Another address that stands there already is left alone. */
async function listen(at: At, c: Channel) {
  let news = ''; try {
    const k = (await tx(inside(at), q => appKeys(q, 'facebook')))!, t = appToken(k.id, k.secret), url = `${back().replace(/\/oauth\/back$/, '')}/hooks/meta/app/${c.app}`, l = (await graph(t, `${k.id}/subscriptions`))?.data || [], p = l.find((x: any) => x.object === 'page');
    if (!p) { await graph(t, `${k.id}/subscriptions`, { form: { object: 'page', callback_url: url, fields: ALL.join(','), include_values: 'true', verify_token: verifyWord(c.app!, k.secret) } }); news = 'ok' } else news = p.callback_url === url && p.active !== false ? 'ok' : 'other';
  } catch { news = 'unknown' }
  await tx(inside(at), q => q.all(`update channels set state = state || $2 where id = $1`, [c.id, { news }]));
}
/** Tells Meta which news of a page we want, as the switches of this page say. */
async function hook(at: At, id: string): Promise<string | null> {
  const c = await tx(inside(at), q => channel(q, 'meta')), p = pagesOf(c).find(x => x.id === id), token = c && secret(c).pages?.[id]; if (!c || !p) return null; let error: string | null = null;
  const want = (['messages', 'comments', 'leads'] as const).filter(k => uses(p, k)); try { if (!token) throw new MetaError('This page is not in the login'); if (p.on && want.length) await graph(token, `${id}/subscribed_apps`, { form: { subscribed_fields: want.flatMap(k => FIELDS[k]).join(',') } }); else await graph(token, `${id}/subscribed_apps`, { method: 'DELETE' }) } catch (e) { if (p.on) error = (e as Error).message }
  await patch(at, id, { error }); return error;
}
/** Changes one page inside the config, without touching what somebody else changes at the same time. */
export const patch = (at: At, id: string, o: Partial<Page>) => tx(inside(at), async q => { const c = await q.one<Channel>(`select * from channels where kind = 'meta' for update`); if (c) await q.all('update channels set config = $2 where id = $1', [c.id, { ...c.config, pages: pagesOf(c).map(p => p.id === id ? { ...p, ...o } : p) }]) });

/** Looks after the login: is it still good, what may it do, when does it end. Tells the team in time. */
export async function health(at: At): Promise<string | null> {
  const c = await tx(inside(at), q => channel(q, 'meta')); if (!c) return null; let error: string | null = null, state: State = {};
  if (!c.app) return c.error; try { const s = await look(at, secret(c).token); error = s.error; state = s.state } catch (e: any) { if (!e.gone) return c.error; error = 'The Facebook login is not valid any more. Connect it again.' }
  const end = Number(state.end ?? c.state.end) || 0; if (!error && end && end < Date.now()) error = 'The time of this Facebook login is over. Connect it again.';
  const days = end ? Math.ceil((end - Date.now()) / 86400_000) : 99, step = error ? 'over' : days <= 1 ? '1' : days <= 7 ? '7' : '', mark = step && `${step}:${step === 'over' ? '' : end}`;
  await tx(inside(at), async q => {
    const now = await q.one<Channel>('select * from channels where id = $1 for update', [c.id]); if (!now) return; const told = String(now.state.told || '');
    if (mark && told !== mark && !(step === '7' && told === `1:${end}`)) await notify(q, at, { kind: 'net_login', title: step === 'over' ? 'The Facebook login stopped working' : step === '1' ? 'The Facebook login ends within a day' : 'The Facebook login ends within a week', text: step === 'over' ? 'Messages, comments and leads of your pages may not come in. Connect it again in the settings.' : 'Connect it again in the settings, so that messages, comments and leads keep coming in.', go: 'set-social' });
    await q.all('update channels set state = state || $2, error = $3, checked_at = now() where id = $1', [c.id, { ...state, told: mark || (error ? told : '') }, error]);
  });
  // Meta forgets a page when somebody removes the program there. It is put back as long as the login is good.
  if (!error) for (const p of pagesOf(c).filter(p => p.on)) { const t = secret(c).pages?.[p.id], l = t && await graph(t, `${p.id}/subscribed_apps`).catch(() => null); if (l && !(l.data || []).some((a: any) => String(a.id) === String(c.config.app_id))) await hook(at, p.id) }
  return error;
}
export async function healthAll() { for (const x of await tx(SYS, q => q.all(`select agency_id, account_id from channels where kind = 'meta' and app is not null and coalesce(checked_at, '2000-01-01') < now() - interval '20 hours' order by checked_at nulls first limit 200`))) await health({ agency: x.agency_id, account: x.account_id }).catch(e => console.error('facebook login:', e.message)) }

/** The same login for posts and reviews, which keep a connection of their own. */
async function share(at: At) {
  const c = await tx(inside(at), q => channel(q, 'meta')); if (!c) return fail(409, 'Connect Facebook first'); const no = POSTS.filter(p => !c.state.perms?.includes(p)); if (no.length) return fail(409, 'This login may not publish posts. Connect again and choose posts and reviews too.');
  const s = secret(c); return await keep(at, 'gr_facebook', { access: s.token, until: c.state.end || Date.now() + 3650 * 86400_000 }, {}, null);
}

/* ---- The greeting in the chat ---- */
const line = (v: unknown, max: number) => clean(v, max * 2).replace(/\s+/g, ' ').trim().slice(0, max);
async function greet(at: At, page: Page, token: string, net: 'Facebook' | 'Instagram', b: any): Promise<Hello> {
  const h: Hello = { ...(net === 'Facebook' ? { greeting: clean(b?.greeting, 400).trim() } : {}), ice: (Array.isArray(b?.ice) ? b.ice : []).map((x: any) => ({ q: line(x?.q, 80) })).filter((x: any) => x.q), menu: (Array.isArray(b?.menu) ? b.menu : []).map((x: any) => ({ title: line(x?.title, 30), url: String(x?.url || '').trim().slice(0, 1000) })).filter((x: any) => x.title) };
  if ((h.greeting || '').length > 160) fail(400, 'The welcome text may have up to 160 characters', 'greeting'); if (h.ice!.length > 4) fail(400, 'Up to four questions are possible'); if (h.menu!.length > 5) fail(400, 'Up to five entries are possible in the menu'); for (const m of h.menu!) if (m.url && !/^https:\/\/[^\s]+\.[^\s]+$/.test(m.url)) fail(400, 'A web address in the menu starts with https://');
  const key = (kind: string, s: string) => `${kind}:${s}`.slice(0, 900), ig = net === 'Instagram', url = 'me/messenger_profile' + (ig ? '?platform=instagram' : ''), set: any = ig ? {} : { get_started: { payload: 'start' } }, gone: string[] = [];
  if (!ig) h.greeting ? set.greeting = [{ locale: 'default', text: h.greeting }] : gone.push('greeting');
  h.ice!.length ? set.ice_breakers = [{ call_to_actions: h.ice!.map(x => ({ question: x.q, payload: key('ask', x.q) })), locale: 'default' }] : gone.push('ice_breakers');
  h.menu!.length ? set.persistent_menu = [{ locale: 'default', ...(ig ? {} : { composer_input_disabled: false }), call_to_actions: h.menu!.map(x => x.url ? { type: 'web_url', title: x.title, url: x.url } : { type: 'postback', title: x.title, payload: key('menu', x.title) }) }] : gone.push('persistent_menu');
  // Instagram takes one part at a time.
  for (const part of ig ? Object.entries(set).map(([k, v]) => ({ platform: 'instagram', [k]: v })) : [set]) await graph(token, url, { json: part });
  if (gone.length) await graph(token, url, { method: 'DELETE', json: { fields: gone } }).catch(e => { if (e.gone) throw e }); await patch(at, page.id, { hello: { ...page.hello, [net]: h } }); return h;
}
/** What stands at Meta already, for the first time that somebody opens it. */
async function readHello(token: string, net: 'Facebook' | 'Instagram'): Promise<Hello> {
  const d = (await graph(token, `me/messenger_profile?fields=${net === 'Facebook' ? 'greeting,ice_breakers,persistent_menu' : 'ice_breakers,persistent_menu&platform=instagram'}`))?.data || [], all = Object.assign({}, ...d), def = (l: any) => (Array.isArray(l) ? l.find((x: any) => x.locale === 'default') || l[0] : null);
  return { greeting: def(all.greeting)?.text || '', ice: (def(all.ice_breakers)?.call_to_actions || all.ice_breakers || []).filter((x: any) => x.question).map((x: any) => ({ q: x.question })), menu: (def(all.persistent_menu)?.call_to_actions || []).map((x: any) => ({ title: x.title, url: x.url || '' })) };
}

export default async function (app: FastifyInstance, first: (at: At, page: string) => Promise<unknown>) {
  const B = '/api/accounts/:acc/net', pick = async (c: any, i: string) => { const ch = await tx(c.scope as any, q => channel(q, 'meta')), p = pagesOf(ch).find(x => x.id === i), token = ch && p?.on && secret(ch).pages?.[i]; return p && token ? { ch: ch!, p, token: token as string } : fail(404, 'This page is not connected') };
  const show = async (c: any) => await tx(c.scope as any, async (q: Q) => {
    const ch = await channel(q, 'meta'), k = await appRow(q), gr = await q.one(`select label, error from connections where kind = 'gr_facebook' order by created_at limit 1`), full = await appKeys(q, 'facebook');
    return { ready: !!k, approval: APPROVAL, business: !!full?.extra?.login_config, zone: c.account.timezone, posts: gr ? { label: gr.label, error: gr.error } : null, on: ch ? { name: ch.config.name || '', pages: pagesOf(ch).map(({ hello, ...p }) => ({ ...p, messages: p.messages !== false, comments: p.comments !== false, leads: p.leads !== false, hello: Object.keys(hello || {}) })), missing: missing(ch), may_post: POSTS.every(p => ch.state.perms?.includes(p)), end: ch.state.end || null, news: ch.state.news || null, error: ch.error, checked_at: ch.checked_at, own: !ch.app } : null };
  });
  app.get(B, async r => { const c = await account(r, 'admin'); return await show(c) });
  app.post(B + '/connect', async r => {
    const c = await account(r, 'admin'), posts = !!(r.body as any)?.posts; await limit('connect:' + c.me.id, 30, 10); const k = await tx(c.scope, q => appKeys(q, 'facebook')); if (!k) return fail(400, 'Your agency has to enter the keys of its Meta app first');
    const conf = String(k.extra?.login_config || '').trim(), state = sign({ k: 'connect', s: c.me.session, h: hostOf(r), at: here(c), kind: 'meta_social', go: 'set-social', posts }, 15 * 60_000);
    // With Facebook Login for Business the permissions stand in the configuration at Meta. auth_type asks again for what was refused the last time.
    return { url: conf ? signIn('facebook', k.id, '', state, { config_id: conf }) : signIn('facebook', k.id, [...SCOPES, ...(posts ? POSTS : [])].join(','), state, { auth_type: 'rerequest' }) };
  });
  app.put(B + '/pages', async r => {
    const c = await account(r, 'admin'), at = here(c), want = Array.isArray((r.body as any)?.pages) ? (r.body as any).pages.slice(0, 500) as any[] : fail(400, 'Choose the pages'), was = pagesOf(await tx(c.scope, q => channel(q, 'meta')));
    const now = await tx(SYS, async q => {
      const ch = await q.one<Channel>(`select * from channels where kind = 'meta' and account_id = $1 and agency_id = $2 for update`, [at.account, at.agency]); if (!ch) return fail(409, 'Connect Facebook first');
      const next = pagesOf(ch).map(p => { const w = want.find(x => String(x?.id) === p.id); if (!w) return p; const on = !!w.on && !p.lost && !!secret(ch).pages?.[p.id]; return { ...p, on, messages: w.messages !== false, comments: w.comments !== false, leads: w.leads !== false } }), on = next.filter(p => p.on);
      for (const p of [...on].sort((a, b) => a.id < b.id ? -1 : 1)) await q.all('select pg_advisory_xact_lock(hashtext($1))', ['page:' + p.id]);
      const taken = await q.one(`select p->>'name' as name from channels x, jsonb_array_elements(x.config->'pages') p where x.kind = 'meta' and x.account_id <> $1 and (p->>'on')::boolean and (p->>'id' = any($2) or p->>'ig' = any($3)) limit 1`, [at.account, on.map(p => p.id), on.map(p => p.ig).filter(Boolean)]); if (taken) return fail(409, `${taken.name} is already used by another account. It has to be turned off there first.`);
      await q.all('update channels set config = $2 where id = $1', [ch.id, { ...ch.config, pages: next }]); return next;
    });
    const same = (a: Page | undefined, b: Page) => !!a && a.on === b.on && (['messages', 'comments', 'leads'] as const).every(k => uses(a, k) === uses(b, k)); for (const p of now) { const o = was.find(x => x.id === p.id); if ((p.on || o?.on) && (!same(o, p) || p.error)) await hook(at, p.id); if (p.on && !same(o, p)) void first(at, p.id).catch(e => console.error('facebook page:', e.message)) }
    await tx(c.scope, q => audit(q, r, c.me, 'Chose Facebook pages', now.filter(p => p.on).map(p => p.name).join(', '), at)); return await show(c);
  });
  app.post(B + '/check', async r => { const c = await account(r, 'admin'), at = here(c); await limit('netcheck:' + at.account, 12, 10); const ch = await tx(c.scope, q => channel(q, 'meta')); if (!ch) return fail(409, 'Connect Facebook first'); await health(at); if (ch.app) await listen(at, ch); for (const p of pagesOf(ch).filter(p => p.on && p.error)) await hook(at, p.id); return await show(c) });
  app.post(B + '/share', async r => { const c = await account(r, 'admin'); await limit('connect:' + c.me.id, 30, 10); await share(here(c)).catch(e => fail(e.status === 409 ? 409 : 400, e.message)); await tx(c.scope, q => audit(q, r, c.me, 'Connected a service', 'Facebook and Instagram', here(c))); return await show(c) });
  app.delete(B, async r => {
    const c = await account(r, 'admin'), at = here(c), ch = await tx(c.scope, q => channel(q, 'meta')); if (!ch) return {}; for (const p of pagesOf(ch).filter(p => p.on)) { const t = secret(ch).pages?.[p.id]; if (t) await graph(t, `${p.id}/subscribed_apps`, { method: 'DELETE' }).catch(() => {}) }
    await tx(c.scope, async q => { await q.all('delete from channels where id = $1', [ch.id]); await audit(q, r, c.me, 'Disconnected Facebook and Instagram', ch.config.name || '', at) }); return {};
  });
  app.get(B + '/hello/:page/:net', async r => { const c = await account(r, 'admin'), net = oneOf((r.params as any).net, ['Facebook', 'Instagram'] as const, 'a network'), { p, token } = await pick(c, String((r.params as any).page)); if (net === 'Instagram' && !p.ig) return fail(404, 'Not found'); if (p.hello?.[net]) return p.hello[net]; await limit('hello:' + p.id, 8, 10); return await readHello(token, net).catch(() => ({ greeting: '', ice: [], menu: [] })) });
  app.put(B + '/hello/:page/:net', async r => { const c = await account(r, 'admin'), net = oneOf((r.params as any).net, ['Facebook', 'Instagram'] as const, 'a network'), { p, token } = await pick(c, String((r.params as any).page)); if (net === 'Instagram' && !p.ig) return fail(404, 'Not found'); await limit('hello:' + p.id, 4, 10); let h: Hello; try { h = await greet(here(c), p, token, net, r.body) } catch (e: any) { return e.known ? fail(409, e.message) : (() => { throw e })() } await tx(c.scope, q => audit(q, r, c.me, 'Changed the greeting', `${p.name}, ${net}`, here(c))); return h });
}

