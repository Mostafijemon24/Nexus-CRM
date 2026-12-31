// Brings news to phones: takes what waits, looks at the choices of the person and at the quiet hours, and sends it to every device.
import { hipaaOf } from '../law/hipaa.ts';
import { tx, type Q } from '../db.ts';
import { sha } from '../crypto.ts';
import { agencyHost, type Agency } from '../http.ts';
import { urlFor } from '../config.ts';
import { moment, t } from '../words.ts';
import { opt } from '../agencies/guard.ts';
import { quietNow } from '../report/news.ts';
import { sendWeb, type Sent } from './webpush.ts';
import { keysOf, sendApns, sendFcm, type Note } from './native.ts';

export type At = { agency: string; account: string };
const SYS = { scope: 'system' } as const, AUTH = { scope: 'auth' } as const, clock = (z: string) => new Intl.DateTimeFormat('en-GB', { timeZone: z, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
export const KINDS = { message: 'Answers to your messages', visit: 'Your visits', invoice: 'New invoices', course: 'Your courses' } as const;

type Device = { id: string; agency_id: string | null; account_id?: string; kind: 'web' | 'fcm' | 'apns'; address: string; p256dh: string; auth: string; topic: string | null; hide: boolean; lang: string; base?: string; can_ring?: boolean; session_id?: string };
export type News = { /** what stands above it when the person hides the content */ name: string; title: string; body: string; /** for the app of the team: the screen. For customers: the page. */ go: string; acc?: string; tag?: string | null; ttl?: number; urgent?: boolean; badge?: number; /** who calls */ who?: { name: string; phone?: string | null } };
/** The app ID of the client app of one sub-account. It comes from the one of the agency, so nobody has to think of it. */
export const clientAppId = (id: string, account: string) => `${id}.c${account.replace(/-/g, '').slice(0, 10)}`;

/** Sends to one device. keys are looked up once for each round. */
async function toDevice(d: Device, n: News, keys: (kind: 'fcm' | 'apns') => Promise<any>): Promise<Sent> {
  const w = (s: string) => t(d.lang, s), title = d.hide ? n.name : w(n.title), body = d.hide ? w('You have something new. Open the app to read it.') : n.body.slice(0, 300) || (d.base === undefined ? '' : w('You have something new. Open the app to read it.')), ttl = n.ttl ?? 86_400, urgent = !!n.urgent;
  const url = d.base !== undefined ? `${d.base}/${n.go}` : `/?acc=${n.acc || ''}#${n.go}`;
  if (d.kind === 'web') return await sendWeb(d, { t: title, b: body, u: url, g: n.tag || undefined, n: n.badge, x: urgent || undefined, l: d.lang }, { ttl, urgent });
  const k = await keys(d.kind); if (!k) return { ok: false, why: 'The keys for the app from the store are missing' }; const m: Note = { title, body, go: url, tag: n.tag, ttl, urgent, badge: n.badge, ...(n.who && d.can_ring ? { ring: d.hide ? { name: n.name, number: '' } : { name: n.who.name, number: n.who.phone || '' } } : {}) };
  return d.kind === 'fcm' ? await sendFcm(k, d.address, m) : await sendApns(k, d.topic || '', d.address, m);
}
const keyBox = (agency: string) => { const m = new Map<string, Promise<any>>(); return (k: 'fcm' | 'apns') => { let p = m.get(k); if (!p) m.set(k, p = keysOf(agency, k)); return p } };
/** Writes down what became of it. A device that is gone is deleted. */
async function note(table: 'mb_devices' | 'mb_members', d: Device, r: Sent) {
  await tx(table === 'mb_devices' ? AUTH : SYS, q => r.gone ? q.all(`delete from ${table} where id = $1`, [d.id]) : q.all(`update ${table} set error = $2, sent_at = case when $2::text is null then now() else sent_at end where id = $1`, [d.id, r.ok ? null : r.why || 'This did not work']));
}
async function spread(table: 'mb_devices' | 'mb_members', l: Device[], agency: string, n: News): Promise<{ ok: number; again: boolean }> {
  const keys = keyBox(agency), r = await Promise.all(l.map(async d => { let x: Sent; try { x = await toDevice(d, n, keys) } catch (e) { console.error('push:', (e as Error).message); x = { ok: false, why: 'This did not work' } } await note(table, d, x); return x })); return { ok: r.filter(x => x.ok).length, again: r.length > 0 && r.every(x => !x.ok && x.again) };
}

/** The devices of one person at one agency whose login is still good. */
export const devicesOf = (q: Q, user: string, agency: string) => q.all<Device>(`select d.*, u.lang from mb_devices d join sessions s on s.id = d.session_id join users u on u.id = d.user_id where d.user_id = $1 and d.agency_id = $2 and d.is_on and s.step = 'ok' and s.expires_at > now() and exists (select 1 from memberships m where m.user_id = d.user_id and m.agency_id = d.agency_id)`, [user, agency]);
const nameOf = async (q: Q, agency: string) => (await opt(q, agency, 'desktop')).name || (await q.one('select name from agencies where id = $1', [agency]))?.name || 'CRM';
const unread = (q: Q, user: string) => q.one(`select count(*)::int as n from notices n where user_id = $1 and read_at is null and not exists (select 1 from notice_prefs p where p.user_id = n.user_id and p.kind = n.kind and not p.app)`, [user]).then(x => x!.n as number);

async function team(a: At, user: string, rows: any[]): Promise<{ done: number[]; later?: number[] }> {
  const ids = rows.map(r => r.id as number), x = await tx({ scope: 'account', ...a }, async q => {
    const zone = (await q.one('select timezone from accounts where id = $1', [a.account]))?.timezone || 'UTC', my = (await q.one('select doc from rp_mine where user_id = $1', [user]))?.doc || {}, open = await q.all('select id from notices where id = any($1::uuid[]) and read_at is null', [rows.map(r => r.notice_id).filter(Boolean)]);
    return { quiet: quietNow({ quiet: !!my.quiet, from: my.from || '20:00', to: my.to || '08:00' }, clock(zone)), open: new Set(open.map(o => o.id)), n: await unread(q, user) } });
  const want = rows.filter(r => !r.notice_id || x.open.has(r.notice_id)); if (!want.length) return { done: ids }; if (x.quiet) return { done: ids.filter(i => !want.some(w => w.id === i)), later: want.map(w => w.id) };
  const { l, name } = await tx(AUTH, async q => ({ l: await devicesOf(q, user, a.agency), name: await nameOf(q, a.agency) })); if (!l.length) return { done: ids };
  // After quiet hours a phone should not ring twenty times.
  if (want.length > 4) { const r = await spread('mb_devices', l, a.agency, { name, title: 'You have news', body: want.slice(0, 3).map(w => w.body).filter(Boolean).join('\n'), go: 'dashboard', acc: a.account, tag: 'many', badge: x.n }); return r.again ? { done: [] } : { done: ids } }
  const done: number[] = ids.filter(i => !want.some(w => w.id === i)); for (const w of want) { const r = await spread('mb_devices', l, a.agency, { name, title: w.title, body: w.body, go: w.go || 'dashboard', acc: a.account, tag: w.tag, badge: x.n }); if (!r.again) done.push(w.id) } return { done };
}
async function customer(a: At, contact: string, rows: any[]): Promise<{ done: number[] }> {
  const x = await tx({ scope: 'account', ...a }, async q => ({ l: await q.all<Device & { kinds: string[] }>(`select d.* from mb_members d join member_sessions s on s.token_hash = d.session join members m on m.id = d.member_id join contacts k on k.id = d.contact_id where d.contact_id = $1 and s.expires_at > now() and m.status <> 'Blocked' and k.deleted_at is null`, [contact]), k: await q.one('select name, timezone, profile from accounts where id = $1', [a.account]), app: (await q.one(`select data->'app'->>'name' as n from member_settings limit 1`))?.n }));
  const done: number[] = []; for (const w of rows) { let again = false; for (const d of x.l.filter(d => d.kinds.includes(w.kind))) { const body = w.kind === 'visit' ? moment(new Date(w.body), x.k!.timezone, d.lang) : w.body; again = (await spread('mb_members', [d], a.agency, { name: x.app || x.k!.name, title: w.title, body, go: w.go || '', tag: w.tag })).again || again } if (!again) done.push(w.id) } return { done };
}

/** One round of the background program. A row that could not be sent comes again some times, and is forgotten after a day. */
export async function push() {
  await tx(SYS, q => q.all(`delete from mb_pushes where created_at < now() - interval '1 day' or tries > 6`));
  for (let i = 0; i < 40; i++) {
    const rows = await tx(SYS, async q => { const f = await q.one(`select agency_id, account_id, user_id, contact_id from mb_pushes where due_at <= now() order by due_at limit 1`); if (!f) return []; return await q.all(`update mb_pushes set due_at = now() + interval '2 minutes' * (tries + 1), tries = tries + 1 where id in (select id from mb_pushes where account_id = $1 and user_id is not distinct from $2 and contact_id is not distinct from $3 and due_at <= now() order by id limit 50 for update skip locked) returning *`, [f.account_id, f.user_id, f.contact_id]) }); if (!rows.length) break;
    rows.sort((x, y) => x.id - y.id); const f = rows[0], a = { agency: f.agency_id, account: f.account_id }; try {
      const r: { done: number[]; later?: number[] } = f.user_id ? await team(a, f.user_id, rows) : await customer(a, f.contact_id, rows);
      // What changed in the meantime has a new time and is sent again.
      await tx(SYS, async q => { if (r.done.length) await q.all('delete from mb_pushes p using unnest($1::bigint[], $2::text[]) x(id, body) where p.id = x.id and p.body = x.body', [r.done, r.done.map(i => rows.find(x => x.id === i).body)]); if (r.later?.length) await q.all(`update mb_pushes set due_at = now() + interval '10 minutes', tries = 0 where id = any($1::bigint[])`, [r.later]) });
    } catch (e) { console.error('push:', (e as Error).message) }
  }
}
/** Who of them wants to hear of a call at this hour. */
export const wants = async (q: Q, a: At, users: string[]) => { const zone = (await q.one('select timezone from accounts where id = $1', [a.account]))!.timezone, l: string[] = []; for (const u of users) { const p = await q.one(`select push from notice_prefs where user_id = $1 and kind = 'call.ringing'`, [u]), my = (await q.one('select doc from rp_mine where user_id = $1', [u]))?.doc || {}; if (p?.push !== false && !quietNow({ quiet: !!my.quiet, from: my.from || '20:00', to: my.to || '08:00' }, clock(zone))) l.push(u) } return l };
/** Somebody is calling right now. This does not wait for the background program, and it also comes in quiet hours only when the person wants it. */
export async function ringing(a: At, users: string[], who: { name: string; phone?: string | null; call: string; /** a call that Twilio does not bring to the phone app itself */ other?: boolean }) {
  if (!users.length) return 0; let n = 0; const has = await tx(AUTH, q => q.all('select distinct user_id from mb_devices where user_id = any($1::uuid[]) and agency_id = $2 and is_on', [users, a.agency])); if (!has.length) return 0;
  const ok = await tx({ scope: 'account', ...a }, q => wants(q, a, has.map(h => h.user_id)));
  if (await tx({ scope: 'account', ...a }, q => hipaaOf(q, a.account))) who = { ...who, name: '', phone: null };
  await Promise.all(ok.map(async u => { const { l, name, own } = await tx(AUTH, async q => ({ l: await devicesOf(q, u, a.agency), name: await nameOf(q, a.agency), own: who.other ? [] : (await q.all('select session_id from nt_rings where user_id = $1 and account_id = $2 and ok_at is not null', [u, a.account])).map(x => x.session_id) }));
    // A phone with its own line at Twilio rings by itself.
    n += (await spread('mb_devices', l.filter(d => !own.includes(d.session_id) || d.kind === 'web'), a.agency, { who, name, title: 'Incoming call', body: [who.name, who.phone].filter((x, i, y) => x && y.indexOf(x) === i).join(', '), go: 'calls', acc: a.account, tag: 'call:' + who.call, ttl: 30, urgent: true })).ok })); return n;
}
/** The same without waiting: the caller must hear it ring at once. */
export const ringPhones = (...a: Parameters<typeof ringing>) => void ringing(...a).catch(e => console.error('push:', e.message));
/** A test, straight to one device. */
export async function tryDevice(d: Device, agency: string): Promise<Sent> { const name = await tx(AUTH, q => nameOf(q, agency)), r = await toDevice(d, { name, title: 'This is a test', body: t(d.lang, 'Notifications work on this device.'), go: 'me', tag: 'test', ttl: 600, urgent: true }, keyBox(agency)); await note('mb_devices', d, r); return r }
export async function tryMember(d: Device, agency: string, name: string): Promise<Sent> { const r = await toDevice(d, { name, title: 'This is a test', body: t(d.lang, 'Notifications work on this device.'), go: 'profile', tag: 'test', ttl: 600, urgent: true }, keyBox(agency)); await note('mb_members', d, r); return r }
export const tidy = () => tx(SYS, q => q.all(`delete from mb_once where created_at < now() - interval '14 days'`));
export const hashOf = (address: string) => sha('push:' + address), homeOfAgency = (a: Agency) => urlFor(agencyHost(a));
