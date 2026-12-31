// Two-way sync with the calendar of a team member at Google or Microsoft. What stands there blocks free times here; bookings are written there; a change on either side reaches the other.
// It asks for news every few minutes with the marker of the last time, so nothing on the internet has to be able to reach this server.
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { move, setStatus, tellTeam } from '../calendar.ts';
import { connection, service, told, type Use } from '../connections.ts';
import { tx, type Q } from '../db.ts';
import { homeOf, type At } from '../fill.ts';
import { account, Fail, fail, id, limit } from '../http.ts';
import { notify } from '../notify.ts';
import { good, OutError } from '../out.ts';
import { caldav, choose } from '../bits/caldav.ts';

const G = 'https://www.googleapis.com/calendar/v3/calendars/primary/events', M = 'https://graph.microsoft.com/v1.0', KINDS = ['google-calendar', 'outlook-calendar', 'icloud-calendar', 'caldav-calendar'], AHEAD = 370, DAY = 86400_000, MARK = 'String {6f1c7d52-3a0e-4c53-9f4e-2b7d5a90c1e4} Name booking';
const MS = { prefer: 'outlook.timezone="UTC", IdType="ImmutableId", odata.maxpagesize=100' };
service('google-calendar', { name: 'Google Calendar', icon: 'calendar', own: true, about: 'Times in your Google calendar are not offered to customers. Your bookings appear there, and changes go both ways.', oauth: { provider: 'google', scope: 'https://www.googleapis.com/auth/calendar.events' }, approval: 'Google has to verify your app before people outside your own organization can connect without a warning.', check: async use => { const r = good(await use.call(G + '?maxResults=1')); return { label: r.summary || '', config: { zone: r.timeZone || '' } } } });
service('outlook-calendar', { name: 'Microsoft Outlook', icon: 'calendar', own: true, about: 'Times in your Outlook calendar are not offered to customers. Your bookings appear there, and changes go both ways.', oauth: { provider: 'microsoft', scope: 'offline_access User.Read Calendars.ReadWrite' }, check: async use => { const r = good(await use.call(M + '/me')); return { label: r.mail || r.userPrincipalName || '' } } });

/** One entry of the other calendar, the same for both. gone: it was deleted. day: a whole day, without a time zone. */
type Event = { id: string; gone?: boolean; title?: string; free?: boolean; day?: boolean; from?: string; to?: string; head?: boolean; /** Everything that belongs to this entry is told anew. */ wipe?: boolean; /** The booking with this key has this number now. */ was?: string };
type Mine = { id: string; title: string; about: string; place: string; starts: Date; ends: Date };
/* What the two sides are called. pull returns everything new and the marker for the next time. */
type Side = { pull: (u: Use, c: { mark: string | null; q: (id: string) => Promise<boolean | null> }) => Promise<{ list: Event[]; mark: string; full: boolean }>; put: (u: Use, id: string | null, key: string, e: Mine) => Promise<string>; drop: (u: Use, id: string) => Promise<void>; look: (u: Use, id: string) => Promise<Event> };
const span = () => ({ a: new Date(Date.now() - DAY).toISOString(), b: new Date(Date.now() + AHEAD * DAY).toISOString() });
const google: Side = (() => {
  const read = (e: any): Event => e.status === 'cancelled' ? { id: e.id, gone: true } : { id: e.id, title: e.summary, day: !!e.start?.date, from: e.start?.date || e.start?.dateTime, to: e.end?.date || e.end?.dateTime, free: e.transparency === 'transparent' || ['workingLocation', 'birthday'].includes(e.eventType) || !!e.attendees?.some((x: any) => x.self && x.responseStatus === 'declined') };
  const body = (e: Mine) => ({ summary: e.title, description: e.about, location: e.place, start: { dateTime: e.starts.toISOString() }, end: { dateTime: e.ends.toISOString() }, status: 'confirmed', transparency: 'opaque' });
  return {
    pull: async (u, { mark }) => {
      for (let token = mark; ; token = null) { const list: Event[] = [], w = span(); let page = '', next = '', old = false;
        for (let n = 0; n < 200; n++) { const r = await u.call(`${G}?${new URLSearchParams({ singleEvents: 'true', maxResults: '250', ...(token ? { syncToken: token } : { timeMin: w.a, timeMax: w.b }), ...(page ? { pageToken: page } : {}) })}`); if (r.status === 410 && token) { old = true; break } good(r); list.push(...(r.json.items || []).map(read)); page = r.json.nextPageToken || ''; next = r.json.nextSyncToken || ''; if (!page) break }
        if (old) continue; if (!next) throw new OutError('The calendar is too large to read'); return { list, mark: next, full: !token }; }
    },
    // The number is ours, so that writing twice never makes two entries.
    put: async (u, id, key, e) => { const n = id || key; if (!id) { const r = await u.call(G + '?sendUpdates=none', { json: { id: key, ...body(e) } }); if (r.ok) return key; if (r.status !== 409) good(r) } const r = await u.call(`${G}/${encodeURIComponent(n)}?sendUpdates=none`, { method: 'PATCH', json: body(e) }); if (id && [404, 410].includes(r.status)) return await google.put(u, null, key, e); good(r); return n },
    drop: async (u, id) => { const r = await u.call(`${G}/${encodeURIComponent(id)}?sendUpdates=none`, { method: 'DELETE' }); if (![404, 410].includes(r.status)) good(r) },
    look: async (u, id) => { const r = await u.call(`${G}/${encodeURIComponent(id)}`); return [404, 410].includes(r.status) ? { id, gone: true } : read(good(r)) },
  };
})();
const microsoft: Side = (() => {
  const time = (x: any) => x?.dateTime ? String(x.dateTime).replace(/(\.\d{3})\d*$/, '$1') + (/[Zz]$/.test(x.dateTime) ? '' : 'Z') : undefined;
  const read = (e: any): Event => e['@removed'] || e.isCancelled ? { id: e.id, gone: true } : { id: e.id, title: e.subject, day: !!e.isAllDay, from: e.isAllDay ? String(e.start?.dateTime).slice(0, 10) : time(e.start), to: e.isAllDay ? String(e.end?.dateTime).slice(0, 10) : time(e.end), free: ['free', 'workingElsewhere'].includes(e.showAs) || e.responseStatus?.response === 'declined', head: e.type === 'seriesMaster' };
  const body = (e: Mine) => ({ subject: e.title, body: { contentType: 'text', content: e.about }, location: { displayName: e.place }, start: { dateTime: e.starts.toISOString().slice(0, 19), timeZone: 'UTC' }, end: { dateTime: e.ends.toISOString().slice(0, 19), timeZone: 'UTC' }, showAs: 'busy' });
  const utc = (e: any) => !e.start || ['UTC', 'tzone://Microsoft/Utc'].includes(e.start.timeZone);
  return {
    pull: async (u, { mark, q }) => {
      for (let link = mark; ; link = null) { const list: Event[] = [], heads = new Map<string, boolean | null>(), w = span(); let url = link || `${M}/me/calendarView/delta?startDateTime=${w.a}&endDateTime=${w.b}`, next = '', old = false;
        for (let n = 0; n < 400; n++) {
          if (!url.startsWith(M + '/')) throw new OutError('The other side sent a wrong address'); const r = await u.call(url, { headers: MS }); if (link && [400, 410].includes(r.status)) { old = true; break } good(r); const l = (r.json.value || []) as any[];
          for (const e of l) if (e.type === 'seriesMaster') { const x = read(e); heads.set(e.id, !!x.free) }
          for (let e of l) {
            if (!e['@removed'] && (!utc(e) || (!e.start && !e.type))) e = (await u.call(`${M}/me/events/${encodeURIComponent(e.id)}`, { headers: MS })).json?.id ? (await u.call(`${M}/me/events/${encodeURIComponent(e.id)}`, { headers: MS })).json : { id: e.id, '@removed': {} }; const x = read(e);
            // One time of a series often comes without its details: they stand at the head of the series.
            if (!x.gone && !e.showAs && e.seriesMasterId) { let f = heads.get(e.seriesMasterId) ?? await q(e.seriesMasterId); if (f === null) { const h = await u.call(`${M}/me/events/${encodeURIComponent(e.seriesMasterId)}`, { headers: MS }); f = h.ok ? !!read(h.json).free : false } heads.set(e.seriesMasterId, f); x.free = f }
            list.push(x);
          }
          if (r.json['@odata.nextLink']) url = r.json['@odata.nextLink']; else { next = r.json['@odata.deltaLink'] || ''; break }
        }
        if (old) continue; if (!next) throw new OutError('The calendar is too large to read'); return { list, mark: next, full: !link }; }
    },
    put: async (u, id, key, e) => {
      if (id) { const r = await u.call(`${M}/me/events/${encodeURIComponent(id)}`, { method: 'PATCH', headers: MS, json: body(e) }); if (r.status !== 404) { good(r); return id } }
      const r = await u.call(`${M}/me/events`, { headers: MS, json: { ...body(e), ...(id ? {} : { transactionId: key }), singleValueExtendedProperties: [{ id: MARK, value: key }] } }); if (r.ok) return r.json.id as string; if (r.status !== 409) good(r);
      // It was written before, but the answer got lost.
      const f = good(await u.call(`${M}/me/events?$filter=${encodeURIComponent(`singleValueExtendedProperties/any(p: p/id eq '${MARK}' and p/value eq '${key}')`)}`, { headers: MS })); if (!f.value?.[0]) good(r); return f.value[0].id;
    },
    drop: async (u, id) => { const r = await u.call(`${M}/me/events/${encodeURIComponent(id)}`, { method: 'DELETE', headers: MS }); if (r.status !== 404) good(r) },
    look: async (u, id) => { const r = await u.call(`${M}/me/events/${encodeURIComponent(id)}`, { headers: MS }); return r.status === 404 ? { id, gone: true } : read(good(r)) },
  };
})();
const SIDE: Record<string, Side> = { 'google-calendar': google, 'outlook-calendar': microsoft, 'icloud-calendar': caldav, 'caldav-calendar': caldav };

/** Somebody changed one of our bookings in the other calendar. */
async function changed(q: Q, a: At, c: { id: string; user_id: string }, e: Event, zone: string) {
  const l = await q.one('select * from outside_links where connection_id = $1 and ext_id = $2 for update', [c.id, e.id]); if (!l) return false; const p = await q.one('select * from appointments where id = $1 for update', [l.appointment_id]); if (!p || p.status === 'Cancelled') return true;
  if (e.gone) {
    if (+p.starts_at < Date.now()) { await q.all(`update outside_links set ext_id = null where id = $1`, [l.id]); return true } // tidying up old entries cancels nothing
    await q.all('delete from outside_links where id = $1', [l.id]); if (!p.calendar_id) { await q.all('delete from appointments where id = $1', [p.id]); return true }
    await setStatus(q, a, p as any, 'Cancelled'); await tellTeam(q, a, p.id, 'cancelled'); return true;
  }
  const t = (await q.one<{ f: Date; t: Date }>(`select case when $3 then $1::text::timestamp at time zone $4 else $1::text::timestamptz end as f, case when $3 then $2::text::timestamp at time zone $4 else $2::text::timestamptz end as t`, [e.from, e.to, !!e.day, zone]))!, sec = (d: Date | null) => d ? Math.floor(+d / 1000) : 0;
  if (sec(t.f) === sec(l.starts_at) && sec(t.t) === sec(l.ends_at)) return true; // our own change coming back
  await q.all('savepoint change'); try {
    if (sec(t.f) !== sec(p.starts_at) || sec(t.t) !== sec(p.ends_at)) { if (+t.f < Date.now() || +t.t <= +t.f) fail(409, 'This time is already over'); await move(q, a, { ...p, ends_at: new Date(+p.starts_at + (+t.t - +t.f)) } as any, t.f, null, sec(t.f) !== sec(p.starts_at)) }
    await q.all('update outside_links set starts_at = $2, ends_at = $3 where id = $1', [l.id, t.f, t.t]);
  } catch (x) {
    if (!(x instanceof Fail)) throw x; await q.all('rollback to savepoint change'); await q.all('update outside_links set sent = null, starts_at = $2, ends_at = $3 where id = $1', [l.id, t.f, t.t]); // ours is written there again
    await notify(q, a, { kind: 'calendar', title: 'A change in your own calendar was not possible', text: `${p.title}. ${x.message}`, go: 'calendar', contact: p.contact_id, to: [c.user_id] });
  } return true;
}
type Con = { id: string; agency_id: string; account_id: string; kind: string; user_id: string; state: any; error: string | null; pull: boolean };
async function pull(u: Use, a: At, c: Con, side: Side) {
  const S = { scope: 'account', ...a } as const, old = c.state.full_at && Date.now() - c.state.full_at > 7 * DAY, start = new Date(), zone = await tx(S, async q => (await homeOf(q, a)).timezone); if (SIDE[c.kind] === caldav) u.config.zone ||= zone; const r = await side.pull(u, { mark: old ? null : c.state.mark || null, q: i => tx(S, async q => { const x = await q.one('select busy is not null as free from outside_events where connection_id = $1 and ext_id = $2', [c.id, i]); return x ? x.free : null }) });
  const days = u.config.zone && await tx(S, q => q.one('select 1 from pg_timezone_names where name = $1', [u.config.zone])) ? u.config.zone as string : zone;
  for (let i = 0; i < r.list.length; i += 100) await tx(S, async q => { for (const e of r.list.slice(i, i + 100)) {
    if (e.was) { await q.all(`update outside_links set ext_id = $2 where connection_id = $1 and ext_id is not null and ext_id <> $2 and left(encode(sha256(convert_to($1::text || appointment_id::text, 'UTF8')), 'hex'), 40) = $3`, [c.id, e.id, e.was]); continue }
    if (e.wipe) { await q.all(`delete from outside_events where connection_id = $1 and (ext_id = $2 or starts_with(ext_id, $2 || '#'))`, [c.id, e.id]); continue }
    if (await changed(q, a, c, e, days)) continue;
    if (e.gone || (e.free && !e.head) || !e.from || !e.to) { await q.all('delete from outside_events where connection_id = $1 and ext_id = $2', [c.id, e.id]); continue }
    // The head of a series only says whether its times are free: an empty time means free.
    await q.all(`insert into outside_events (agency_id, account_id, connection_id, user_id, ext_id, title, all_day, busy, seen_at) select $1, $2, $3, $4, $5, $6, $7, case when $11 then case when $12 then 'empty'::tstzrange end when $7 then tstzrange($8::text::timestamp at time zone $10, greatest($9::text::timestamp, $8::text::timestamp) at time zone $10) else tstzrange($8::text::timestamptz, greatest($9::text::timestamptz, $8::text::timestamptz)) end, now()
      on conflict (connection_id, ext_id) do update set title = excluded.title, all_day = excluded.all_day, busy = excluded.busy, seen_at = excluded.seen_at`, [a.agency, a.account, c.id, c.user_id, e.id, (e.title || '').slice(0, 300), !!e.day, e.from, e.to, days, !!e.head, !!e.free]);
  } });
  if (r.full) { // what was not in the whole list is gone. Before a booking is cancelled because of that, we ask once more.
    const lost = await tx(S, async q => { await q.all('delete from outside_events where connection_id = $1 and seen_at < $2', [c.id, start]); return await q.all(`select ext_id from outside_links where connection_id = $1 and ext_id is not null and sent is not null and starts_at > now() + interval '10 minutes' and starts_at < now() + interval '360 days' and ext_id <> all($2::text[]) limit 100`, [c.id, r.list.filter(e => !e.was && !e.wipe).map(e => e.id)]) });
    for (const l of lost) { const e = await side.look(u, l.ext_id); await tx(S, q => changed(q, a, c, e, days)) }
  } else await tx(S, q => q.all('delete from outside_events where connection_id = $1 and upper(busy) < now() - interval \'2 days\'', [c.id]));
  return { mark: r.mark, ...(r.full ? { full_at: Date.now() } : {}) };
}
/** What stands in the other calendar about a booking. When it differs from what was written last, it is written again. */
const TEXT = `concat_ws('|', a.title, a.starts_at, a.ends_at, k.name, c.place, a.note, a.guest_note, m.phone, m.email)`, OPEN = `p.active and a.status <> 'Cancelled' and a.ends_at > now() and a.starts_at < now() + interval '${AHEAD} days' and not exists (select 1 from service_bookings b where b.appointment_id = a.id and b.hold_until is not null)`;
const FROM = `appointment_people p join appointments a on a.id = p.appointment_id left join calendars c on c.id = a.calendar_id left join contacts m on m.id = a.contact_id left join lateral (select c.name) k on true`;
const DUE = `select 1 from ${FROM} left join outside_links l on l.connection_id = x.id and l.appointment_id = a.id where p.user_id = x.user_id and a.account_id = x.account_id and ${OPEN} and (l.id is null or l.sent is distinct from md5(${TEXT}) and l.next_at <= now())`;
const LOST = `select 1 from outside_links l where l.connection_id = x.id and l.next_at <= now() and not exists (select 1 from appointment_people p join appointments a on a.id = p.appointment_id where a.id = l.appointment_id and p.user_id = x.user_id and p.active and a.status <> 'Cancelled')`;
async function push(u: Use, a: At, c: Con, side: Side) {
  const S = { scope: 'account', ...a } as const, later = (i: string) => tx(S, q => q.all(`update outside_links set tries = tries + 1, next_at = now() + least(power(2, tries), 120) * interval '1 minute' where id = $1`, [i]));
  for (const l of await tx(S, q => q.all(`select l.id, l.ext_id, l.ends_at from outside_links l join connections x on x.id = l.connection_id where x.id = $1 and l.next_at <= now() and not exists (select 1 from appointment_people p join appointments a on a.id = p.appointment_id where a.id = l.appointment_id and p.user_id = x.user_id and p.active and a.status <> 'Cancelled') limit 50`, [c.id]))) {
    if (l.ext_id && (!l.ends_at || +l.ends_at > Date.now())) try { await side.drop(u, l.ext_id) } catch (e) { await later(l.id); throw e } await tx(S, q => q.all('delete from outside_links where id = $1', [l.id]));
  }
  const base = await tx(S, async q => (await homeOf(q, a)).base);
  const list = await tx(S, q => q.all(`select a.id, a.title, a.starts_at, a.ends_at, a.contact_id, c.name as calendar, c.place, a.note, a.guest_note, m.phone, m.email, l.id as link, l.ext_id, md5(${TEXT}) as hash from ${FROM} left join outside_links l on l.connection_id = $1 and l.appointment_id = a.id where p.user_id = $2 and ${OPEN} and (l.id is null or l.sent is distinct from md5(${TEXT}) and l.next_at <= now()) order by a.starts_at limit 50`, [c.id, c.user_id]));
  for (const b of list) {
    const link = b.link || (await tx(S, q => q.one('insert into outside_links (agency_id, account_id, connection_id, appointment_id) values ($1, $2, $3, $4) on conflict (connection_id, appointment_id) do update set tries = outside_links.tries returning id', [a.agency, a.account, c.id, b.id])))!.id;
    try {
      const ext = await side.put(u, b.ext_id, createHash('sha256').update(c.id + b.id).digest('hex').slice(0, 40), { id: b.id, title: b.calendar ? `${b.title}, ${b.calendar}` : b.title, place: b.place || '', about: [b.phone, b.email, b.guest_note, b.note, b.contact_id && `${base}/contact/${b.contact_id}`].filter(Boolean).join('\n'), starts: b.starts_at, ends: b.ends_at });
      await tx(S, async q => { await q.all('update outside_links set ext_id = $2, sent = $3, starts_at = $4, ends_at = $5, tries = 0, next_at = now() where id = $1', [link, ext, b.hash, b.starts_at, b.ends_at]); await q.all('delete from outside_events where connection_id = $1 and ext_id = $2', [c.id, ext]) });
    } catch (e) { await later(link); throw e }
  } return list.length;
}
/** Every calendar that has to be asked for news, or that a booking has to be written to. only: one person asks for it now. */
export async function syncCalendars(only?: { account: string; user: string }) {
  const l = await tx({ scope: 'system' }, q => q.all<Con>(`with d as (select x.id, $1::uuid is not null or coalesce((x.state->>'sync_at')::bigint, 0) < (extract(epoch from now()) - case when x.error is null then 170 else 900 end) * 1000 as pull from connections x join accounts ac on ac.id = x.account_id and ac.status = 'Active' where x.kind = any($3::text[]) and ($1::uuid is null or x.account_id = $1 and x.user_id = $2) and may(x.account_id, 'calendar')
      and exists (select 1 from memberships m where m.user_id = x.user_id and m.agency_id = x.agency_id and (m.account_id = x.account_id or m.account_id is null)) and coalesce((x.state->>'busy')::bigint, 0) < extract(epoch from now()) * 1000)
    update connections x set state = x.state || jsonb_build_object('busy', (extract(epoch from now()) * 1000)::bigint + 600000) from d where x.id = d.id and (d.pull or x.error is null and (exists (${DUE}) or exists (${LOST}))) returning x.id, x.agency_id, x.account_id, x.kind, x.user_id, x.state, x.error, d.pull`, [only?.account || null, only?.user || null, KINDS]));
  const one = async (c: Con) => {
    const a: At = { agency: c.agency_id, account: c.account_id }; let state: any = { busy: 0 }, error: string | null = null, status = 0;
    try { const u = await connection(a, c.kind, { id: c.id }); if (!u) return; const side = SIDE[c.kind]!; if (c.pull) state = { ...state, ...await pull(u, a, c, side), sync_at: Date.now(), ok_at: Date.now() }; await push(u, a, c, side) }
    catch (e: any) { if (!(e instanceof OutError)) console.error('calendar sync:', e); error = e instanceof OutError ? e.message : 'Something went wrong. We try again.'; status = e.status || 0; state.sync_at = Date.now() }
    await told(a, c.id, error, state); if (error && !c.error && [401, 403].includes(status)) await tx({ scope: 'account', ...a }, q => notify(q, a, { kind: 'calendar', title: 'Your calendar is not connected any more', text: error!, go: 'my-calendars', to: [c.user_id] }));
  };
  for (let i = 0; i < l.length; i += 5) await Promise.all(l.slice(i, i + 5).map(one)); return l.length;
}
const NAME: Record<string, string> = { 'google-calendar': 'Google Calendar', 'outlook-calendar': 'Microsoft Outlook', 'icloud-calendar': 'Apple iCloud', 'caldav-calendar': 'CalDAV' };
export async function sync(app: FastifyInstance) {
  const B = '/api/accounts/:acc/calendar-sync';
  app.get(B, async r => { const c = await account(r); return { rows: (await tx(c.scope, q => q.all(`select x.id, x.kind, x.label, x.error, x.config->'cals' as cals, x.config->'write' as write, x.config->'read' as read, (x.state->>'ok_at')::bigint::float8 as ok, coalesce((x.state->>'busy')::bigint, 0) > extract(epoch from now()) * 1000 as busy, (select count(*)::int from outside_events e where e.connection_id = x.id and e.busy is not null and not isempty(e.busy) and upper(e.busy) > now()) as events, (select count(*)::int from outside_links l where l.connection_id = x.id and l.ends_at > now()) as bookings from connections x where x.kind = any($1::text[]) and x.user_id = $2 order by x.created_at`, [KINDS, c.me.id]))).map(x => ({ ...x, name: NAME[x.kind] })) } });
  app.post(B, async r => { const c = await account(r); await limit('sync:' + c.me.id, 10, 10); if (!await tx(c.scope, q => q.one('select 1 from connections where kind = any($1::text[]) and user_id = $2', [KINDS, c.me.id]))) fail(409, 'Connect a calendar first'); await syncCalendars({ account: c.account.id, user: c.me.id }); return {} });
  app.put(B + '/:id/calendars', async r => { const c = await account(r); await limit('sync:' + c.me.id, 10, 10); await tx(c.scope, async q => {
    const x = await q.one(`select id, config from connections where id = $1 and user_id = $2 and kind = any($3::text[]) and config ? 'cals' for update`, [id((r.params as any).id), c.me.id, KINDS]); if (!x) return fail(404, 'Not found'); let n; try { n = choose(x.config, r.body) } catch (e) { return fail(400, (e as Error).message) }
    await q.all(`update connections set config = $2, state = state - 'mark' - 'sync_at' where id = $1`, [x.id, n]); if (n.write !== x.config.write) await q.all('update outside_links set sent = null, next_at = now() where connection_id = $1 and starts_with(ext_id, $2)', [x.id, x.config.write]);
  }); return {} });
  /** What others planned outside, for the calendar of the team. Titles are only for the person themselves. */
  app.get('/api/accounts/:acc/outside-events', async r => { const c = await account(r), z = r.query as any, d = (v: unknown) => /^\d{4}-\d\d-\d\d$/.test(String(v)) && !isNaN(+new Date(String(v))) ? String(v) : fail(400, 'Choose a day'); return await tx(c.scope, q => q.all(`select e.id, e.user_id, u.name as who, case when e.user_id = $1 then e.title end as title, e.all_day, to_char(lower(e.busy) at time zone $4, 'YYYY-MM-DD HH24:MI') as at, to_char(upper(e.busy) at time zone $4, 'YYYY-MM-DD HH24:MI') as until from outside_events e join users u on u.id = e.user_id where not isempty(e.busy) and e.busy && tstzrange($2::date::timestamp at time zone $4, ($3::date + 1)::timestamp at time zone $4) and (not $5 or e.user_id = $1) order by e.busy limit 1000`, [c.me.id, d(z.from), d(z.to), c.account.timezone, c.onlyMine])) });
}
