// Meetings on our own video server: their links, who comes in, who was there and how long, and what happens when they are over.
import { dropRooms, groupRound, roomsOf } from './groups.ts';
import { randomBytes } from 'node:crypto';
import { setStatus } from '../calendar.ts';
import { j } from '../crud.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { homeOf, type At } from '../fill.ts';
import { fail } from '../http.ts';
import { notify } from '../notify.ts';
import { lessonOver } from './lesson.ts';
import { gone, R, say, videoOf, type Video } from './livekit.ts';

export const S = (at: At): Scope => ({ scope: 'account', ...at }), SYS = { scope: 'system' } as const;
const ABC = 'abcdefghijkmnpqrstuvwxyz23456789';
/** 14 letters that are easy to read aloud: about 69 bits. */
export const codeFor = () => [...randomBytes(14)].map(b => ABC[b & 31]).join('');
export const CODE = /^[a-z0-9]{12,16}$/, KEY = /^[0-9a-f]{32}$/;
export type Setup = { waiting: 'Everyone' | 'Unknown' | 'Nobody'; chat: boolean; share: boolean; marks: boolean; record: boolean; keep_days: number; words: boolean; welcome: string | null };
export const FIRST: Setup = { waiting: 'Everyone', chat: true, share: true, marks: false, record: false, keep_days: 30, words: false, welcome: null };
export const setupOf = async (q: Q): Promise<Setup> => ({ ...FIRST, ...await q.one('select waiting, chat, share, marks, record, keep_days, words, welcome from vr_settings') });
export const linkOf = (base: string, m: { code: string }, key?: string | null) => `${base}/video/${m.code}${key ? '/' + key : ''}`;

export type New = { title: string; kind?: string; keep?: boolean; user?: string | null; contact?: string | null; starts?: Date | null; ends?: Date | null; waiting?: string | null; files?: object[]; note?: string | null; chat_id?: string | null; room_id?: string | null; appointment?: string | null; calendar?: string | null; session?: string | null };
export async function make(q: Q, at: At, o: New) {
  const s = await setupOf(q); return await q.one(`insert into vr_meetings (agency_id, account_id, code, title, kind, keep, user_id, contact_id, starts_at, ends_at, waiting, chat, share, files, note, chat_id, room_id, appointment_id, calendar_id, session_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) on conflict do nothing returning *`,
    [at.agency, at.account, codeFor(), o.title.slice(0, 200), o.kind || 'Meeting', !!o.keep, o.user || null, o.contact || null, o.starts || null, o.ends || null, o.waiting || null, s.chat, s.share, j(o.files || []), o.note || null, o.chat_id || null, o.room_id || null, o.appointment || null, o.calendar || null, o.session || null]);
}
/** A link of one person's own: the page knows who comes. */
export async function invite(q: Q, at: At, m: { id: string; run: number }, k: { id: string; name: string }, role = 'Guest', more: { appointment?: string; guest?: string; lang?: string | null } = {}) {
  const old = more.guest ? await q.one('select id, key from vr_people where guest_id = $1', [more.guest]) : more.appointment ? await q.one('select id, key from vr_people where appointment_id = $1', [more.appointment]) : await q.one(`select id, key from vr_people where meeting_id = $1 and run = $2 and contact_id = $3 and state = 'Invited'`, [m.id, m.run, k.id]); if (old) return old as { id: string; key: string };
  return (await q.one('insert into vr_people (agency_id, account_id, meeting_id, run, name, role, contact_id, appointment_id, guest_id, lang) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id, key', [at.agency, at.account, m.id, m.run, k.name.slice(0, 120), role, k.id || null, more.appointment || null, more.guest || null, more.lang || null]))! as { id: string; key: string };
}

/* ---- Bookings ---- */
const VIDEO = `(c.video or exists (select 1 from service_bookings b, jsonb_array_elements(b.items) i join services s on s.id::text = i->>'id' where b.appointment_id = a.id and s.video))`;
/** Bookings whose room is missing, or whose time or state is not the one of the room any more. */
const WRONG = `a.calendar_id is not null and a.contact_id is not null and ((p.id is null and ${VIDEO} and a.status <> 'Cancelled') or (p.id is not null and (m.starts_at <> date_trunc('milliseconds', a.starts_at) or m.ends_at <> date_trunc('milliseconds', a.ends_at) or (m.appointment_id is not null and m.off <> (a.status = 'Cancelled')))))`;
const FROM = 'from appointments a join calendars c on c.id = a.calendar_id left join vr_people p on p.appointment_id = a.id left join vr_meetings m on m.id = p.meeting_id';
/** Gives every booking with a video meeting its own room and keeps the time of the room right. id: only this booking. */
export async function bookRooms(q: Q, at: At, id: string | null = null) {
  const l = await q.all(`select a.id, a.starts_at, a.ends_at, a.status, a.contact_id, a.calendar_id, a.lang, c.name as calendar, c.kind, p.id as person, m.id as meeting, m.appointment_id as own, k.name, (select user_id from appointment_people z where z.appointment_id = a.id order by user_id limit 1) as host ${FROM} join contacts k on k.id = a.contact_id where a.account_id = $1 and ($2::uuid is null or a.id = $2) and a.ends_at > now() - interval '2 hours' and ${WRONG} order by a.starts_at limit 500`, [at.account, id]);
  for (const a of l) {
    if (a.own) { await q.all('update vr_meetings set starts_at = $2, ends_at = $3, off = $4, closed_at = null, ended_at = case when starts_at <> $2 then null else ended_at end where id = $1', [a.meeting, a.starts_at, a.ends_at, a.status === 'Cancelled']); if (a.status === 'Cancelled') await close(q, at, a.meeting); continue }
    await q.all('select pg_advisory_xact_lock(hashtext($1))', ['vr:' + (a.kind === 'group' ? a.calendar_id + +a.starts_at : a.id)]); const title = `${a.calendar}${a.kind === 'group' ? '' : ', ' + a.name}`;
    const m = (a.kind === 'group' ? await q.one('select * from vr_meetings where calendar_id = $1 and starts_at = $2 and appointment_id is null', [a.calendar_id, a.starts_at]) : await q.one('select * from vr_meetings where appointment_id = $1', [a.id])) || await make(q, at, { title, kind: 'Booking', user: a.host, contact: a.kind === 'group' ? null : a.contact_id, starts: a.starts_at, ends: a.ends_at, appointment: a.kind === 'group' ? null : a.id, calendar: a.calendar_id }); if (!m) continue;
    if (a.person) await q.all(`update vr_people set meeting_id = $2, run = $3 where id = $1`, [a.person, m.id, m.run]); else await invite(q, at, m, { id: a.contact_id, name: a.name }, 'Guest', { appointment: a.id, lang: a.lang });
  }
}
/** The link of the customer for one booking, or null when this booking has no video meeting. */
export async function bookLink(q: Q, at: At, id: string, base?: string): Promise<string | null> {
  await bookRooms(q, at, id); const p = await q.one(`select p.key, m.code from vr_people p join vr_meetings m on m.id = p.meeting_id join appointments a on a.id = p.appointment_id where p.appointment_id = $1 and a.status <> 'Cancelled'`, [id]); return p ? linkOf(base ?? (await homeOf(q, at)).base, p as any, p.key) : null;
}
/** The room for the team, without the secret of the customer. */
export const bookCode = async (q: Q, at: At, id: string) => { await bookRooms(q, at, id); return (await q.one('select m.id, m.code from vr_people p join vr_meetings m on m.id = p.meeting_id where p.appointment_id = $1', [id])) as { id: string; code: string } | undefined };

/* ---- Webinars ---- */
export async function sessionRoom(q: Q, at: At, session: string) {
  const s = await q.one('select s.*, w.name, w.questions from sh_sessions s join sh_webinars w on w.id = s.webinar_id and w.video and w.deleted_at is null where s.id = $1', [session]); if (!s) return null; let m = await q.one('select * from vr_meetings where session_id = $1', [session]);
  if (!m) { await make(q, at, { title: s.name, kind: 'Webinar', session, starts: s.starts_at, ends: s.ends_at, waiting: 'Unknown' }); m = await q.one('select * from vr_meetings where session_id = $1', [session]) } else if (+m.starts_at !== +s.starts_at || +m.ends_at !== +s.ends_at || m.off !== s.off || m.title !== s.name) await q.all('update vr_meetings set starts_at = $2, ends_at = $3, off = $4, title = $5 where id = $1', [m.id, s.starts_at, s.ends_at, s.off, s.name]); return m!;
}
/** The seat of somebody who registered: they only watch until they are asked onto the stage. */
export async function guestLink(q: Q, at: At, g: { id: string; session_id: string; contact_id: string | null; name: string; lang?: string | null }) { const m = await sessionRoom(q, at, g.session_id); if (!m) return null; const p = await invite(q, at, m as any, { id: g.contact_id || '', name: g.name }, 'Viewer', { guest: g.id, lang: g.lang }); return `/video/${m.code}/${p.key}` }

/* ---- Being there ---- */
/** Somebody is really in the room now. */
export async function came(q: Q, at: At, i: string) {
  const p = await q.one(`update vr_people set state = 'In', in_since = coalesce(in_since, now()), seen_at = now(), left_at = null where id = $1 and state in ('Allowed', 'In', 'Left') returning *, joined_at is null as fresh`, [i]); if (!p) return null;
  await q.all('update vr_meetings set opened_at = coalesce(opened_at, now()), quiet_at = null where id = $1', [p.meeting_id]); if (!p.fresh) return p; await q.all('update vr_people set joined_at = now() where id = $1', [i]);
  if (p.contact_id && p.role !== 'Host') { const m = (await q.one('select id, title, kind, code from vr_meetings where id = $1', [p.meeting_id]))!; await emit(q, at, 'vr_joined', p.contact_id, m, {}); }
  if (p.guest_id) await q.all('update sh_guests set joined_at = coalesce(joined_at, now()), seen_at = now() where id = $1', [p.guest_id]); return p;
}
const ADD = `seconds = seconds + case when in_since is null then 0 else greatest(0, extract(epoch from least(now(), greatest(in_since, $2::timestamptz)) - in_since))::int end, in_since = null, left_at = least(now(), greatest(joined_at, $2::timestamptz)), hand_at = null`;
/** Somebody left. until: when they were seen last. */
export const left = (q: Q, i: string, until = new Date(), state = 'Left') => q.one(`update vr_people set ${ADD}, state = $3 where id = $1 and state in ('In', 'Allowed', 'Waiting') returning *`, [i, until, state]);
export const emit = (q: Q, at: At, kind: string, contact: string | null, m: any, d: object) => contact ? q.all('select emit($1, $2, $3, $4, $5)', [at.agency, at.account, kind, contact, j({ meeting: m.id, kind: m.kind, ...d, hook: { video_title: m.title, ...(d as any).hook } })]) : [];

/** The end of one use of a room: times are added up, automations hear about it, and a room that stays is ready for the next time. */
export async function close(q: Q, at: At, i: string) {
  const m = await q.one('select * from vr_meetings where id = $1 for update', [i]); if (!m || !m.opened_at) return; await q.all(`update vr_people set ${ADD}, state = 'Left' where meeting_id = $1 and run = $3 and state in ('In', 'Allowed', 'Waiting')`, [i, new Date(), m.run]);
  for (const p of await q.all(`select contact_id, sum(seconds)::int as s from vr_people where meeting_id = $1 and run = $2 and contact_id is not null and joined_at is not null and role <> 'Host' group by 1`, [i, m.run])) await emit(q, at, 'vr_ended', p.contact_id, m, { minutes: Math.round(p.s / 60), hook: { video_minutes: String(Math.max(1, Math.round(p.s / 60))) } });
  await lessonOver(q, at, m); await q.all('update vr_meetings set split_at = null, split_until = null where id = $1', [i]); await q.all('delete from m2_groups where meeting_id = $1', [i]); await q.all(m.keep ? 'update vr_meetings set run = run + 1, opened_at = null, live_at = null, quiet_at = null, locked = false, offer = null, server = null where id = $1' : 'update vr_meetings set ended_at = now(), quiet_at = null, locked = false where id = $1', [i]); if (m.keep) await q.all('delete from vr_polls where meeting_id = $1', [i]);
}
/** Ends a meeting for everybody: first here, then in the video server. */
export async function endAll(at: At, m: { id: string; server: string | null }) { const l = await tx(S(at), async q => { const l = await q.all('select id from m2_groups where meeting_id = $1', [m.id]); await close(q, at, m.id); return l.map(x => x.id as string) }); await dropRooms(at, m, l); const v = m.server ? await videoOf(at, m.server) : null; if (v) await R(v, 'DeleteRoom', { room: m.id }).catch(e => { if (!gone(e)) console.error('video room:', (e as Error).message) }) }
/** Rooms that are already there are left as they are. */
export async function openRoom(v: Video, m: { id: string }, most: number) { await R(v, 'CreateRoom', { name: m.id, empty_timeout: 300, departure_timeout: 60, max_participants: most }) }
/** room: only there. Without it everybody hears it, also in the groups. */
export const nudge = async (at: At, m: { id: string; server: string | null; split_at?: Date | null }, data: object, to?: string[], room?: string) => { const v = m.server ? await videoOf(at, m.server) : null; if (v && (!to || to.length)) for (const x of room ? [room] : m.split_at ? await tx(S(at), q => roomsOf(q, m)) : [m.id]) await say(v, x, data, to) };
export const hostsOf = async (q: Q, m: { id: string; run: number }) => (await q.all(`select id from vr_people where meeting_id = $1 and run = $2 and role = 'Host' and state = 'In'`, [m.id, m.run])).map(x => x.id as string);
/** Minutes that all people of an account spent in rooms on the server of the platform this month. */
export const spent = async (q: Q) => (await q.one(`select coalesce(sum(p.seconds + case when p.in_since is null then 0 else extract(epoch from now() - p.in_since)::int end), 0)::float8 / 60 as n from vr_people p join vr_meetings m on m.id = p.meeting_id where p.joined_at >= date_trunc('month', now()) and coalesce(m.server, 'platform') = 'platform'`))!.n as number;

/** Which of our people a member of the team is told about somebody who waits. */
export const knock = async (q: Q, at: At, m: any, p: any) => { if ((p.told as string[]).includes('wait')) return; await q.all(`update vr_people set told = told || '["wait"]' where id = $1`, [p.id]); if (!(await hostsOf(q, m)).length) await notify(q, at, { kind: 'vr_waiting', title: 'Somebody waits in a video meeting', text: `${m.title}: ${p.name}`.slice(0, 300), go: 'video-meetings/' + m.id, contact: p.contact_id, to: [m.user_id, ...(m.appointment_id ? (await q.all('select user_id from appointment_people where appointment_id = $1', [m.appointment_id])).map(x => x.user_id) : [])] }) };

/* ---- The background program ---- */
const each = async (l: any[], name: string, f: (x: any, at: At) => Promise<unknown>) => { for (const x of l) try { await f(x, { agency: x.agency_id, account: x.account_id }) } catch (e) { console.error(name + ':', (e as Error).message) } };
export async function round() {
  await groupRound();
  await each(await tx(SYS, q => q.all(`select distinct a.agency_id, a.account_id ${FROM} where a.ends_at > now() - interval '2 hours' and ${WRONG} limit 200`)), 'video rooms', (_x, at) => tx(S(at), q => bookRooms(q, at)));
  // Browsers tell every few seconds that they are there. Whoever is silent has left, also when the video server could not say so.
  await each(await tx(SYS, q => q.all(`select id, agency_id, account_id, seen_at from vr_people where state in ('In', 'Waiting') and seen_at < now() - interval '75 seconds' limit 500`)), 'video people', (x, at) => tx(S(at), q => left(q, x.id, x.seen_at)));
  await tx(SYS, q => q.all(`update vr_meetings m set quiet_at = case when exists (select 1 from vr_people p where p.meeting_id = m.id and p.run = m.run and p.state = 'In') then null else coalesce(m.quiet_at, now()) end where m.opened_at is not null and m.ended_at is null`));
  await each(await tx(SYS, q => q.all(`select id, agency_id, account_id, server from vr_meetings where opened_at is not null and ended_at is null and quiet_at < now() - case when ends_at > now() then interval '20 minutes' else interval '4 minutes' end limit 100`)), 'video ends', (x, at) => endAll(at, x));
  // Some minutes after the planned end: who came, and who did not.
  await each(await tx(SYS, q => q.all(`select id, agency_id, account_id from vr_meetings m where closed_at is null and not off and kind in ('Booking', 'Meeting') and ends_at < now() - interval '10 minutes' and ends_at > now() - interval '3 days' and not exists (select 1 from vr_people p where p.meeting_id = m.id and p.run = m.run and p.state = 'In') limit 200`)), 'video no-show', (x, at) => tx(S(at), q => settle(q, at, x.id)));
}
async function settle(q: Q, at: At, i: string) {
  const m = await q.one('update vr_meetings set closed_at = now() where id = $1 and closed_at is null returning *', [i]); if (!m) return; const s = await setupOf(q);
  for (const p of await q.all(`select contact_id, min(appointment_id::text)::uuid as appointment, bool_or(joined_at is not null) as was from vr_people where meeting_id = $1 and contact_id is not null and role = 'Guest' group by 1`, [i])) {
    const a = p.appointment && await q.one('select id, calendar_id, status, starts_at, ends_at from appointments where id = $1', [p.appointment]); if (a && a.status === 'Cancelled') continue;
    if (!p.was) { await emit(q, at, 'vr_missed', p.contact_id, m, {}); await notify(q, at, { kind: 'vr_missed', title: 'Somebody did not come to a video meeting', text: m.title, go: 'video-meetings/' + m.id, contact: p.contact_id, to: [m.user_id] }) }
    if (s.marks && a?.status === 'Confirmed') await setStatus(q, at, a as any, p.was ? 'Showed' : 'No-show', false);
  }
}
export const need = (v: Video | null) => v || fail(409, 'Video meetings are not set up yet. An admin can connect a video server in Settings, Integrations.');
