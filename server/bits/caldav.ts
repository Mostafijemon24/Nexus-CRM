// Calendars of iCloud and of every other server that speaks CalDAV (RFC 4791, with RFC 5397 to find them and RFC 6578 to ask only for what is new).
// The address of a server is typed in, so everything goes through call(), which refuses addresses inside our own network. The password only travels over https.
import { within } from '../within.ts';
import { call } from '../campaigns.ts';
import { config } from '../config.ts';
import { service, type Use } from '../connections.ts';
import { esc } from '../draw.ts';
import { OutError } from '../out.ts';
import { line, readIcs, timesOf } from './ics.ts';

/* ---- XML with namespaces, as small as WebDAV needs it. No DTD, no entities from outside. ---- */
export type X = { n: string; kids: X[]; text: string; a: Record<string, string> };
const plain = (s: string) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi, (m, h, d, w) => { if (w) return ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as any)[w.toLowerCase()]; const c = parseInt(h || d, h ? 16 : 10); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m });
export const readXml = (s: string): X => within(() => tree(s));
function tree(s: string): X {
  const root: X = { n: '', kids: [], text: '', a: {} }, open: { x: X; ns: Record<string, string>; tag: string }[] = [{ x: root, ns: { xml: 'xml' }, tag: '' }], re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g; let m;
  while ((m = re.exec(s))) {
    const top = open.at(-1)!; if (m[1] !== undefined) top.x.text += m[1]; else if (m[6] !== undefined) top.x.text += plain(m[6]); else if (m[2]) { if (open.length > 1 && top.tag === m[2]) open.pop(); else throw new OutError('The calendar server sent an answer that is not readable') }
    else if (m[3]) { const ns = { ...top.ns }, a: Record<string, string> = {}; for (const y of m[4]!.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) { const v = plain(y[2] ?? y[3] ?? ''); if (y[1] === 'xmlns') ns[''] = v; else if (y[1]!.startsWith('xmlns:')) ns[y[1]!.slice(6)] = v; else a[y[1]!] = v } const [p, l] = m[3].includes(':') ? m[3].split(':') as [string, string] : ['', m[3]], x: X = { n: `${ns[p] || ''} ${l}`, kids: [], text: '', a }; top.x.kids.push(x); if (!m[5]) { if (open.length > 60) throw new OutError('The calendar server sent an answer that is not readable'); open.push({ x, ns, tag: m[3] }) } }
  } return root;
}
const D = 'DAV: ', C = 'urn:ietf:params:xml:ns:caldav ', S = 'http://calendarserver.org/ns/ ', XML = '<?xml version="1.0" encoding="utf-8"?>\n', NS = 'xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:S="http://calendarserver.org/ns/"';
const kid = (x: X | undefined, n: string) => x?.kids.find(k => k.n === n), all = (x: X | undefined, n: string) => x?.kids.filter(k => k.n === n) || [];

/* ---- Talking to the server ---- */
const MAX = 30e6;
type Got = { status: number; text: string; url: string; etag: string };
/** Only this company's own computers get the password of an Apple account. */
const APPLE = /(^|\.)icloud\.com$/;
const send = async (u: Use, method: string, url: string, body?: string, headers: Record<string, string> = {}): Promise<Got> => {
  for (let n = 0; n < 6; n++) {
    const x = new URL(url); if (x.protocol !== 'https:' && !config.test) throw new OutError('The address has to begin with https'); if (u.row?.kind === 'icloud-calendar' && !config.test && !APPLE.test(x.hostname)) throw new OutError('The other side sent a wrong address');
    let r; try { r = await call(url, { method, headers: { authorization: 'Basic ' + Buffer.from(`${u.config.user}:${u.secret.password}`).toString('base64'), ...(body === undefined ? {} : { 'content-type': 'application/xml; charset=utf-8' }), ...headers }, body, ms: 30_000, max: MAX }) } catch (e) { throw new OutError(`The calendar server does not answer: ${(e as Error).message}`) }
    if ([301, 302, 307, 308].includes(r.status) && r.location) { url = new URL(r.location, url).href; continue }
    if (r.status === 401) throw new OutError(u.row?.kind === 'icloud-calendar' ? 'Apple did not accept the sign-in. Use your Apple Account email address and an app-specific password, not your normal password.' : 'The calendar server did not accept the user name or password.', 401);
    if (r.text.length >= MAX) throw new OutError('The calendar is too large to read'); return { status: r.status, text: r.text, url, etag: String(r.headers.etag || '') };
  } throw new OutError('The calendar server sends us in a circle');
};
const well = (r: Got) => { if (r.status < 200 || r.status > 299) throw new OutError(`The calendar server answered with an error (${r.status})`, r.status); return r };
/** One way to write an address: servers write the same one with different signs. */
export const same = (href: string, base: string) => { const x = new URL(href.trim(), base); return x.origin + x.pathname.split('/').map(p => { try { return encodeURIComponent(decodeURIComponent(p)) } catch { return p } }).join('/') };
type Res = { url: string; status: number; props: X };
const multi = (r: Got): { list: Res[]; token: string } => {
  const m = kid(readXml(well(r).text), D + 'multistatus'); if (!m) throw new OutError('This address does not answer like a calendar server');
  return { token: kid(m, D + 'sync-token')?.text.trim() || '', list: all(m, D + 'response').flatMap(x => { const code = (y?: X) => +(/\s(\d{3})(\s|$)/.exec(kid(y, D + 'status')?.text || '')?.[1] || 0), ok = all(x, D + 'propstat').filter(p => { const c = code(p); return !c || c < 300 }); return all(x, D + 'href').map(h => ({ url: same(h.text, r.url), status: code(x) || 200, props: { n: '', a: {}, text: '', kids: ok.flatMap(p => kid(p, D + 'prop')?.kids || []) } })) }) };
};
const find = async (u: Use, url: string, depth: '0' | '1', props: string) => multi(await send(u, 'PROPFIND', url, `${XML}<D:propfind ${NS}><D:prop>${props}</D:prop></D:propfind>`, { depth }));
const hrefIn = (r: Res | undefined, n: string, base: string) => { const h = kid(kid(r?.props, n), D + 'href')?.text; return h ? new URL(h.trim(), base).href : null };

export type Cal = { url: string; name: string; write: boolean; sync: boolean; follow: boolean };
/** Finds the calendars of a person: who am I, where are my calendars, which ones are there. */
export async function calendarsOf(u: Use, start: string): Promise<{ home: string; list: Cal[] }> {
  const ask = '<D:current-user-principal/><C:calendar-home-set/><D:resourcetype/>', first = new URL(start), tries = [...new Set([first.href, new URL('/.well-known/caldav', first).href])]; let home: string | null = null, last: unknown = null;
  for (const t of tries) { try {
    const r = await send(u, 'PROPFIND', t, `${XML}<D:propfind ${NS}><D:prop>${ask}</D:prop></D:propfind>`, { depth: '0' }), a = multi(r).list[0]; home = hrefIn(a, C + 'calendar-home-set', r.url); if (home) break;
    const who = hrefIn(a, D + 'current-user-principal', r.url); if (!who) continue; const p = await send(u, 'PROPFIND', who, `${XML}<D:propfind ${NS}><D:prop><C:calendar-home-set/></D:prop></D:propfind>`, { depth: '0' }); home = hrefIn(multi(p).list[0], C + 'calendar-home-set', p.url); if (home) break;
  } catch (e) { last = e; if ((e as OutError).status === 401) throw e } }
  if (!home) throw last instanceof OutError ? last : new OutError('No calendars were found at this address');
  const r = await find(u, home, '1', '<D:displayname/><D:resourcetype/><C:supported-calendar-component-set/><D:current-user-privilege-set/><D:supported-report-set/>');
  const list = r.list.flatMap((x): Cal[] => { const t = kid(x.props, D + 'resourcetype'); if (!t || !kid(t, C + 'calendar')) return []; const comp = all(kid(x.props, C + 'supported-calendar-component-set'), C + 'comp'); if (comp.length && !comp.some(c => c.a.name?.toUpperCase() === 'VEVENT')) return [];
    const pr = kid(x.props, D + 'current-user-privilege-set'), follow = !!kid(t, S + 'subscribed'), may = new Set(all(pr, D + 'privilege').flatMap(p => p.kids.map(k => k.n))); return [{ url: x.url.replace(/\/?$/, '/'), name: kid(x.props, D + 'displayname')?.text.trim() || 'Calendar', follow, write: !follow && (!pr || ['all', 'write', 'write-content', 'bind'].some(k => may.has(D + k))), sync: all(kid(x.props, D + 'supported-report-set'), D + 'supported-report').some(s => kid(kid(s, D + 'report'), D + 'sync-collection')) }] });
  if (!list.length) throw new OutError('No calendars were found at this address'); return { home, list };
}

/* ---- The two directions. It has the same form as Google and Microsoft in server/selling/sync.ts ---- */
const DAY = 86400_000, window = () => ({ a: Date.now() - DAY, b: Date.now() + 370 * DAY }), stamp = (d: number | Date) => new Date(d).toISOString().replace(/[-:]|\.\d{3}/g, '');
type Event = { id: string; gone?: boolean; title?: string; free?: boolean; day?: boolean; from?: string; to?: string; head?: boolean; wipe?: boolean; was?: string };
type Mine = { id: string; title: string; about: string; place: string; starts: Date; ends: Date };
const eventsOf = (u: Use, url: string, text: string): Event[] => { const w = window(); try { return timesOf(text, u.config.zone || 'UTC', w.a, w.b, u.config.user).map(({ id, ...e }) => ({ ...e, id: url + (id ? '#' + id : '') })) } catch { return [] } }; // one entry that nobody can read must not stop the others
const uidOf = (text: string) => { try { return line(readIcs(text).parts.find(p => p.kind === 'VEVENT')!, 'UID')?.v.trim() || '' } catch { return '' } };
const OURS = /\/([0-9a-f]{40})\.ics$/;
const fold = (l: string) => { const o: string[] = []; let s = '', n = 0; for (const c of l) { const b = Buffer.byteLength(c); if (n + b > 74) { o.push(s); s = ' '; n = 1 } s += c; n += b } return [...o, s].join('\r\n') }, clean = (s: string) => s.replace(/\\/g, '\\\\').replace(/([;,])/g, '\\$1').replace(/\r?\n/g, '\\n').replace(/[\x00-\x08\x0b-\x1f]/g, '');
/** Our booking as a file. What the person added to it in their calendar, such as an alarm, stays. */
function fileOf(key: string, e: Mine, old = '') {
  const flat = old.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, ''), ev = /BEGIN:VEVENT\n([\s\S]*?)\nEND:VEVENT/i.exec(flat)?.[1] || '', alarms = ev.match(/BEGIN:VALARM\n[\s\S]*?\nEND:VALARM/gi) || [], seq = +(/^SEQUENCE:(\d+)/im.exec(ev)?.[1] || -1) + 1;
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Nexus CRM//Bookings//EN', 'BEGIN:VEVENT', 'UID:' + (/^UID:(.+)$/im.exec(ev)?.[1]?.trim() || key), 'DTSTAMP:' + stamp(Date.now()), 'SEQUENCE:' + seq, 'DTSTART:' + stamp(e.starts), 'DTEND:' + stamp(e.ends), 'SUMMARY:' + clean(e.title), ...(e.place ? ['LOCATION:' + clean(e.place)] : []), ...(e.about ? ['DESCRIPTION:' + clean(e.about)] : []), 'STATUS:CONFIRMED', 'TRANSP:OPAQUE', ...alarms.flatMap(a => a.split('\n')), 'END:VEVENT', 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';
}
const read = async (u: Use, url: string) => { const r = await send(u, 'GET', url, undefined, { accept: 'text/calendar' }); return [404, 410].includes(r.status) ? null : well(r) };
const chosen = (u: Use) => { const l = (u.config.cals || []) as Cal[], on = (u.config.read || []) as string[]; return l.filter(c => on.includes(c.url) || c.url === u.config.write) };
/** The files of some addresses, fifty at a time. What is not there any more is missing in the answer. */
async function files(u: Use, cal: string, urls: string[]) {
  const got = new Map<string, string>(); for (let i = 0; i < urls.length; i += 50) { const r = multi(await send(u, 'REPORT', cal, `${XML}<C:calendar-multiget ${NS}><D:prop><D:getetag/><C:calendar-data/></D:prop>${urls.slice(i, i + 50).map(h => `<D:href>${esc(new URL(h).pathname)}</D:href>`).join('')}</C:calendar-multiget>`, { depth: '1' })); for (const x of r.list) { const d = kid(x.props, C + 'calendar-data')?.text; if (x.status < 300 && d) got.set(x.url, d) } } return got;
}
export const caldav = {
  pull: async (u: Use, { mark }: { mark: string | null }): Promise<{ list: Event[]; mark: string; full: boolean }> => {
    const cals = chosen(u); if (!cals.length) throw new OutError('Choose which calendars count'); let old: Record<string, string> = {}; try { old = JSON.parse(mark || '{}') } catch {}
    const news: Record<string, string> = {}, list: Event[] = [], gone: string[] = [], came: { url: string; uid: string }[] = [];
    // Another choice of calendars, or a marker that is not valid any more: everything is read again.
    let full = !mark || cals.map(c => c.url).sort().join() !== Object.keys(old).sort().join();
    const step = async (c: Cal): Promise<boolean> => {
      let token = old[c.url] || ''; if (!token.startsWith('t:')) { const now = await tag(u, c); if (now && now === token) { news[c.url] = token; return true } return false }
      const changed = new Set<string>(); token = token.slice(2);
      for (let n = 0; n < 100; n++) { const r = await send(u, 'REPORT', c.url, `${XML}<D:sync-collection ${NS}><D:sync-token>${esc(token)}</D:sync-token><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></D:sync-collection>`); if (r.status >= 400) { if (r.status === 503 || r.status === 429) well(r); return false } const m = multi(r); let more = false; for (const x of m.list) { if (x.url.replace(/\/?$/, '/') === c.url) { more ||= x.status === 507; continue } if (!x.url.endsWith('/')) changed.add(x.url) } if (!m.token) return false; const stuck = more && m.token === token; token = m.token; if (!more) break; if (stuck) return false }
      // Some servers call an entry deleted that was only written anew, so everything is asked for, also what is said to be gone.
      const got = await files(u, c.url, [...changed]); for (const url of changed) { const d = got.get(url); if (!d) { gone.push(url); continue } const l = eventsOf(u, url, d); came.push({ url, uid: uidOf(d) }); list.push({ id: url, wipe: true }, ...l); if (OURS.test(url) && !l.some(e => e.id === url) && !l.length) { const w = await caldav.look(u, url); list.push(w) } }
      news[c.url] = 't:' + token; return true;
    };
    if (!full) for (const c of cals) if (!await step(c)) { full = true; break }
    if (full) {
      list.length = gone.length = came.length = 0; const w = window();
      for (const c of cals) {
        news[c.url] = await tag(u, c); // first the marker, then the entries, so that nothing in between is lost
        const r = multi(await send(u, 'REPORT', c.url, `${XML}<C:calendar-query ${NS}><D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range start="${stamp(w.a)}" end="${stamp(w.b)}"/></C:comp-filter></C:comp-filter></C:filter></C:calendar-query>`, { depth: '1' }));
        const empty: string[] = []; for (const x of r.list) { if (x.url.endsWith('/') || x.status >= 300) continue; const d = kid(x.props, C + 'calendar-data')?.text; if (d) { list.push(...eventsOf(u, x.url, d)); came.push({ url: x.url, uid: uidOf(d) }) } else empty.push(x.url) } for (const [url, d] of empty.length ? await files(u, c.url, empty) : []) { list.push(...eventsOf(u, url, d)); came.push({ url, uid: uidOf(d) }) }
      }
    }
    // A booking that was put into another calendar is still the same booking.
    const moved = new Map(came.flatMap(x => /^[0-9a-f]{40}$/.test(x.uid) && !x.url.endsWith(`/${x.uid}.ics`) || OURS.test(x.url) ? [[/^[0-9a-f]{40}$/.test(x.uid) ? x.uid : OURS.exec(x.url)![1]!, x.url] as const] : []));
    const first: Event[] = [...moved].map(([key, url]) => ({ id: url, was: key })); for (const url of gone) { const k = OURS.exec(url)?.[1]; if (k && moved.get(k) && moved.get(k) !== url) list.unshift({ id: url, wipe: true }); else list.push({ id: url, wipe: true }, { id: url, gone: true }) }
    return { list: [...first, ...list], mark: JSON.stringify(news), full };
  },
  put: async (u: Use, id: string | null, key: string, e: Mine): Promise<string> => {
    // The person chose another calendar for bookings: it is written there, and then taken away here.
    if (id && id.startsWith(u.config.prev || '\n') && !id.startsWith(u.config.write)) { const n = await caldav.put(u, null, key, e); await caldav.drop(u, id); return n }
    const url = id || same(`${key}.ics`, u.config.write); let old = id ? await read(u, url) : null;
    for (let n = 0; n < 3; n++) {
      const r = await send(u, 'PUT', url, fileOf(key, e, old?.text), { 'content-type': 'text/calendar; charset=utf-8', ...(old ? old.etag ? { 'if-match': old.etag } : {} : { 'if-none-match': '*' }) }); if (r.status < 300) return url;
      // It is there already (the answer got lost the last time), or somebody changed it in this moment.
      if (r.status !== 412 && r.status !== 409) well(r); const now = await read(u, url); if (!now && !old) well(r); old = now;
    } throw new OutError('The calendar server does not take the booking');
  },
  drop: async (u: Use, id: string) => { const r = await send(u, 'DELETE', id); if (![404, 410].includes(r.status)) well(r) },
  look: async (u: Use, id: string): Promise<Event> => { const r = await read(u, id); if (!r) return { id, gone: true }; const l = timesOf(r.text, u.config.zone || 'UTC', 0, Date.now() + 4000 * DAY, u.config.user), e = l.find(x => !x.id) || l[0]; return e ? { ...e, id } : { id, gone: true } },
};
/** The marker of a calendar as it is now. Servers without one are read from the start each time. */
async function tag(u: Use, c: Cal) { const r = (await find(u, c.url, '0', '<D:sync-token/><S:getctag/>')).list[0], t = kid(r?.props, D + 'sync-token')?.text.trim(), g = kid(r?.props, S + 'getctag')?.text.trim(); return c.sync && t ? 't:' + t : g ? 'c:' + g : '' }

const zoneOk = (z: unknown) => { try { return typeof z === 'string' && !!z && !!new Intl.DateTimeFormat('en', { timeZone: z }) } catch { return false } };
/** Checks the sign-in and looks which calendars are there. What was chosen before stays when it still exists. */
const check = (start: (u: Use) => string) => async (u: Use) => {
  const { home, list } = await calendarsOf(u, start(u)), has = (x: string) => list.some(c => c.url === x), can = list.filter(c => c.write), write = u.config.write && can.some(c => c.url === u.config.write) ? u.config.write : can[0]?.url; if (!write) throw new OutError('None of these calendars lets us write into it');
  const known = ((u.config.cals || []) as Cal[]).map(c => c.url); return { label: u.row?.kind === 'icloud-calendar' ? String(u.config.user) : `${u.config.user}, ${new URL(home).hostname}`, config: { home, cals: list, write, read: known.length ? (u.config.read || []).filter(has) : list.filter(c => !c.follow).map(c => c.url), ...(zoneOk(u.config.zone) ? {} : { zone: '' }) } };
};
/** iCloud has one address for everybody. It is not in a document of Apple that we could read; it is the one that calendar programs use (python-caldav, compatibility_hints.py). */
export const ICLOUD = () => config.test && process.env.TEST_ICLOUD || 'https://caldav.icloud.com/';
service('icloud-calendar', { name: 'Apple iCloud', icon: 'calendar', own: true, about: 'Times in your iCloud calendars are not offered to customers. Your bookings appear on your iPhone, iPad and Mac, and changes go both ways.', keys: [['user', 'Apple Account email address'], ['password', 'App-specific password', true, 'Make one at account.apple.com under Sign-In and Security, App-Specific Passwords. Two-factor authentication has to be on. Your normal password does not work here.']], check: check(ICLOUD) });
service('caldav-calendar', { name: 'Another calendar server (CalDAV)', icon: 'calendar', own: true, about: 'For Nextcloud, Fastmail and every other calendar that speaks CalDAV. Times there are not offered to customers, your bookings appear there, and changes go both ways.', keys: [['url', 'Address of the server', false, 'For example https://cloud.example.com/remote.php/dav for Nextcloud, or the address your provider names for CalDAV.'], ['user', 'User name'], ['password', 'Password', true, 'If your provider offers passwords for single programs, make one for this.']], check: check(u => { const s = String(u.config.url || '').trim(); try { const x = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); if (x.username) throw 0; return x.href } catch { throw new OutError('Enter a full web address') } }) });
/** What the person chose: where bookings are written, and which calendars block times. */
export const choose = (conf: any, b: any) => { const l = (conf.cals || []) as Cal[], write = String(b?.write || conf.write), read = Array.isArray(b?.read) ? [...new Set(b.read.map(String))].filter(x => l.some(c => c.url === x)) : conf.read; if (!l.some(c => c.url === write && c.write)) throw new OutError('Choose a calendar that we may write into'); return { ...conf, write, read, ...(write === conf.write ? {} : { prev: conf.write }) } };
