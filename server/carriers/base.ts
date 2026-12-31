// Phone companies next to Twilio. The rest of the program speaks to every company in the words of Twilio's REST API and of TwiML.
// Each company in this folder answers those requests in its own way: api() for what we ask, read() for what it tells us, write() for the instructions of a call.
import { config } from '../config.ts';
import { tx, type Q } from '../db.ts';
import { outside } from '../mailbox.ts';
import { out, OutError, type Out } from '../out.ts';
import { secret, type At, type Channel, type NewFile } from '../talk.ts';
import { el, plain, TwilioError, type Login } from '../twilio.ts';

/** What a company can do. true, or the sentence that says why not. */
export const ABLE = { sms: 'Text messages', mms: 'Pictures in text messages', calls: 'Calls in the browser', forward: 'Forwarding to another phone', menus: 'Phone menus', voicemail: 'Voicemail', record: 'Recording of calls', start: 'Starting a recording in the middle of a call', pause: 'Pausing a recording', hold: 'Hold, asking a colleague first, three people in a call', transfer: 'Passing a call on', watch: 'Listening in on a call and helping the person who talks', together: 'Ringing for everybody at once', lines: 'Dialing three people at once', machine: 'Noticing answering machines', notice: 'A notice before a recorded call', agents: 'AI phone agents', costs: 'Costs of each message and call', a2p: 'State of the registration in the USA', app: 'Ringing in the phone app while it is closed', port: 'Bringing a number from here' } as const;
export type Able = keyof typeof ABLE;
export type Can = Record<Able, true | string>;
export type Num = { sid: string; phone: string; name: string; sms: boolean; voice: boolean; mms: boolean; used: boolean; no?: string };
export type Offer = { phone: string; place: string; sms: boolean; voice: boolean; mms: boolean; price: string | null; id: string };
/** What came in, in the words of Twilio. done: nothing more has to happen. */
export type News = { b?: Record<string, string>; z?: Record<string, string>; what?: string; files?: NewFile[]; lost?: number; done?: string };
export type Ask = { me: Phone; what: string; z: Record<string, string>; b: any; raw: string; method: string; path: string; headers: Record<string, string>; again?: (what: string, b: Record<string, string>, z: Record<string, string>) => Promise<string> };
/** An account at a company, with everything that is needed to use it. */
export type Phone = { co: Company; at: At; channel: string; hook: string; name: string; account: string; x: any; s: any };
export type Company = {
  key: 'telnyx' | 'plivo' | 'vonage'; name: string; can: Can; /** Languages in which it reads a text aloud, and in which it understands speech. */ speaks: string[]; hears: string[];
  keys: [string, string, boolean, string][]; links: { start: string; keys: string; numbers: string; a2p: string };
  /** What has to be known or done at the company. */ tips?: string[];
  /** Checks the keys and says whose account it is. */ check: (s: any, x: any) => Promise<{ account: string; name: string; balance: string | null; x?: any }>;
  /** Makes at the company what calls and texts need, and takes it away again. */ setup: (p: Phone) => Promise<{ x: any; s?: any }>; undo: (p: Phone) => Promise<unknown>;
  numbers: (p: Phone) => Promise<Num[]>; take: (p: Phone, n: Num) => Promise<any>; give: (p: Phone, sid: string, before: any) => Promise<unknown>;
  search: (p: Phone, o: { country: string; area: string; like: string; sms: boolean; voice: boolean }) => Promise<Offer[]>; buy: (p: Phone, o: { phone: string; country: string; id: string }) => Promise<{ sid: string; wait?: boolean }>; release: (p: Phone, sid: string) => Promise<unknown>;
  api: (p: Phone, method: string, path: string, form: Record<string, any>) => Promise<any>; media: (p: Phone, url: string, max: number) => Promise<Buffer>; recording: (p: Phone, sid: string, range?: string) => Promise<Response>;
  /** Whether a request really comes from the company. */ signed: (a: Ask) => boolean; read: (a: Ask) => Promise<News>; write: (a: Ask, xml: string, b: Record<string, string>) => Promise<{ type: string; body: string }>;
  /** What the phone in the browser needs. */ pass: (p: Phone, user: { id: string; name: string }) => Promise<any>;
  a2p?: (p: Phone) => Promise<{ brands: { name: string; status: string; why: string | null }[]; campaigns: { name: string; status: string }[] }>;
  /** What one call has cost. null: not known yet. */ cost?: (p: Phone, call: string) => Promise<{ cost: number; currency: string; seconds: number } | null>;
};
export const COMPANIES: Partial<Record<string, Company>> = {};
export const NAMES: Record<string, string> = { twilio: 'Twilio', telnyx: 'Telnyx', plivo: 'Plivo', vonage: 'Vonage' };
export const nameOf = (c: { company?: string } | null | undefined) => NAMES[c?.company || 'twilio'] || 'The phone company';
/** What this connection cannot do, with the reason. */
export const lacks = (c: { company?: string } | null | undefined): Record<string, string> => Object.fromEntries(Object.entries(COMPANIES[c?.company || '']?.can || {}).filter(([, v]) => v !== true)) as Record<string, string>;

export function phone(c: Channel): Phone { const co = COMPANIES[c.company]; if (!co) throw new TwilioError('This phone company is not known here', 500); return { co, at: { agency: c.agency_id, account: c.account_id }, channel: c.id, hook: c.hook, name: c.config.name, account: c.config.sid, x: c.config, s: secret(c) } }
/** The same login in the form that the rest of the program uses. */
export function otherLogin(c: Channel): Login {
  const p = phone(c), known = async <T>(f: () => Promise<T>) => { try { return await f() } catch (e) { if (e instanceof TwilioError && (e.status === 401 || e.status === 403)) await broken(p, e.message); throw e } };
  return { sid: p.account, token: '', co: { api: (method, path, form) => known(() => p.co.api(p, method, path, form || {})), media: (url, max) => p.co.media(p, url, max), recording: (sid, range) => p.co.recording(p, sid, range) } };
}
/** The company does not accept the login any more: it stands on the settings page, and the team hears of it. */
export const broken = (p: Phone, error: string | null) => tx({ scope: 'system' }, q => q.all('update channels set error = $2, checked_at = now() where id = $1 and (error is distinct from $2 or $2 is null)', [p.channel, error && error.slice(0, 300)])).catch(() => {});

/* ---- Asking a company ---- */
export const cannot = (why: true | string) => new TwilioError(why === true ? 'This does not work with this phone company' : why, 501);
/** no: what the company says about a request that it refuses, and its number for it. */
export async function ask(name: string, url: string, o: Parameters<typeof out>[1], no: (r: Out) => { text?: string; code?: number | string }): Promise<any> {
  let r: Out; try { r = await out(url, { ms: 20_000, ...o }) } catch (e) { if (e instanceof OutError) throw new TwilioError(`${name} did not answer`, 0, 0, o?.method !== 'GET' && o?.method !== undefined); throw e }
  if (r.ok) return r.json ?? (r.text ? { text: r.text } : {}); const n = no(r), known = r.status === 401 ? `${name} does not accept this login. Check the keys.` : '';
  throw new TwilioError(known || (n.text ? `${name}: ${String(n.text).slice(0, 220)}` : `${name} answered with an error (${r.status})`), r.status, Number(n.code) || 0);
}
/** A file at an address that the company gave us. */
export async function fetchFile(url: string, headers: Record<string, string> = {}, max = 10e6): Promise<Buffer> { const u = new URL(url); if (u.protocol !== 'https:' || u.username) throw new Error('Unknown address'); if (!config.test) await outside(u.hostname, false); const r = await out(url, { headers, ms: 15_000 }); if (!r.ok) throw new Error('Not there'); if (r.data.length > max) throw new Error('Too large'); return r.data }
/** A recording, or the part of it that the browser asked for. */
export async function sound(url: string, headers: Record<string, string>, range?: string): Promise<Response> { const u = new URL(url); if (u.protocol !== 'https:') return new Response(null, { status: 404 }); if (!config.test) await outside(u.hostname, false); const r = await out(url, { headers: { ...headers, ...(range ? { range } : {}) }, ms: 60_000 }), h: Record<string, string> = { 'content-length': String(r.data.length) }; for (const k of ['content-range', 'accept-ranges']) if (r.headers.get(k)) h[k] = r.headers.get(k)!; return new Response(new Uint8Array(r.data), { status: r.status, headers: h }) }
export const e = encodeURIComponent, bare = (p: string) => p.replace(/\D/g, ''), plus = (p: unknown) => { const s = String(p ?? ''); return /^\d{7,15}$/.test(s) ? '+' + s : s };

/* ---- What has to be remembered about a running call ---- */
const S = (p: Phone) => ({ scope: 'account', ...p.at }) as const;
export const recall = async (p: Phone, k: string): Promise<any> => (await tx(S(p), q => q.one('select v from ca_notes where channel_id = $1 and k = $2', [p.channel, k])))?.v ?? null;
export const note = (p: Phone, k: string, v: unknown) => tx(S(p), q => q.all('insert into ca_notes (agency_id, account_id, channel_id, k, v) values ($1, $2, $3, $4, $5) on conflict (channel_id, k) do update set v = excluded.v, at = now()', [p.at.agency, p.at.account, p.channel, k, JSON.stringify(v)]));
/** Reads a note and takes it away, so that nothing happens twice. */
export const take = async (p: Phone, k: string): Promise<any> => (await tx(S(p), q => q.one('delete from ca_notes where channel_id = $1 and k = $2 returning v', [p.channel, k])))?.v ?? null;

/* ---- People and their browsers ---- */
export const personAt = (p: Phone, user: string) => tx(S(p), q => q.one<{ name: string; ref: string }>('select name, ref from ca_people where channel_id = $1 and user_id = $2', [p.channel, user]));
export const userAt = async (p: Phone, name: string) => (await tx(S(p), q => q.one('select user_id from ca_people where channel_id = $1 and name = $2', [p.channel, name])))?.user_id as string | undefined;
/** Gives somebody a name at the company, once. */
export async function person(p: Phone, user: string, make: () => Promise<{ name: string; ref: string }>, undo: (ref: string) => Promise<unknown>) {
  const had = await personAt(p, user); if (had) return had; const n = await make(), mine = await tx(S(p), q => q.one<{ name: string; ref: string }>('insert into ca_people (agency_id, account_id, channel_id, user_id, name, ref) values ($1, $2, $3, $4, $5, $6) on conflict (channel_id, user_id) do nothing returning name, ref', [p.at.agency, p.at.account, p.channel, user, n.name, n.ref]));
  if (mine) return mine; await undo(n.ref).catch(() => {}); return (await personAt(p, user))!;
}
/** The browser of this person is about to ring. It asks us who is calling, because companies do not pass everything on. */
export const willRing = (p: Phone, user: string, from: string, data: Record<string, string>) => tx(S(p), q => q.all('insert into ca_calls (agency_id, account_id, channel_id, user_id, is_out, phone, data) values ($1, $2, $3, $4, false, $5, $6)', [p.at.agency, p.at.account, p.channel, user, from, data]));
/** The call that a browser has started: the one with this number, otherwise the newest one of this person, or to this phone. It is used once. */
export const started = (p: Phone, o: { id?: string | null; user?: string | null; to?: string }) => tx(S(p), q => q.one<{ id: string; user_id: string; data: Record<string, string>; phone: string }>(`update ca_calls set used = true where id = (select id from ca_calls where channel_id = $1 and is_out and not used and at > now() - interval '3 minutes' and case when $2::text is not null then id::text = $2 else ($3::uuid is null or user_id = $3) and (regexp_replace(phone, '\\D', '', 'g') = $4) end order by at desc limit 1 for update skip locked) returning id, user_id, data, phone`, [p.channel, o.id || null, o.user || null, bare(o.to || '')]));

/* ---- TwiML: our own, so it is always well-formed ---- */
export type Tag = { tag: string; a: Record<string, string>; kids: Tag[]; text: string };
const undo = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&(amp|lt|gt|quot|apos);/g, (_, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as any)[n]);
/** The steps of a TwiML text. */
export function steps(xml: string): Tag[] {
  const root: Tag = { tag: '', a: {}, kids: [], text: '' }, way = [root];
  for (const m of xml.matchAll(/<\?[^>]*\?>|<(\/)?([A-Za-z][\w-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/)?>|([^<]+)/g)) {
    const top = way.at(-1)!; if (m[5] !== undefined) { top.text += undo(m[5]); continue } if (!m[2]) continue; if (m[1]) { way.pop(); continue }
    const t: Tag = { tag: m[2], a: Object.fromEntries([...(m[3] || '').matchAll(/([\w:-]+)="([^"]*)"/g)].map(x => [x[1]!, undo(x[2]!)])), kids: [], text: '' }; top.kids.push(t); if (!m[4]) way.push(t);
  } return root.kids[0]?.kids || [];
}
export const tag = (t: string, a: Record<string, string | number | boolean | undefined> = {}, inside: string | null = null) => el(t, a, inside ?? ''), text = plain;
/** Which of our addresses this is: the last word, and what stands behind it. */
export const ours = (url: string) => { const u = new URL(url), l = u.pathname.split('/'); return { what: l.at(-1)!, z: Object.fromEntries(u.searchParams) as Record<string, string> } };
export const more = (url: string, z: Record<string, string>) => { const u = new URL(url); for (const [k, v] of Object.entries(z)) u.searchParams.set(k, v); return u.href };
/** Who shall ring, from the Client part of a Dial. */
export const clientOf = (t: Tag) => { const d: Record<string, string> = Object.fromEntries(t.kids.filter(k => k.tag === 'Parameter').map(k => [k.a.name!, k.a.value!])); return { who: t.kids.find(k => k.tag === 'Identity')?.text || '', data: d } };
export const near = (list: string[], lang: string | undefined, or: string) => !lang ? or : list.includes(lang) ? lang : list.find(x => x.split('-')[0] === lang.split('-')[0]) || or;
export const secs = (v: unknown) => Math.max(0, Math.round(Number(v)) || 0);
export type Rows = Awaited<ReturnType<Q['all']>>;
