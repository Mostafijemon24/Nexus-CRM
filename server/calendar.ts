// Free times, bookings and the emails about them. Used by the staff screens, the public booking page and the worker.
import { homeSkin } from './gaps/skin.ts';
import { barred, hipaaOf } from './law/hipaa.ts';
import { bookLink } from './rooms/core.ts';
import { randomUUID } from 'node:crypto';
import { config, urlFor } from './config.ts';
import { sign, unsign } from './crypto.ts';
import { tx, type Q } from './db.ts';
import { agencyHost, fail } from './http.ts';
import { canMail, mail } from './mail.ts';
import { ahead } from './meta/touch.ts';
import { moment, t } from './words.ts';

export type Calendar = { id: string; name: string; slug: string; about: string | null; place: string | null; video?: boolean; thanks: string | null; color: number; kind: 'any' | 'all' | 'group'; people: string[]; seats: number; minutes: number; step: number; before_min: number; after_min: number; notice_min: number; ahead_days: number; hours: Record<string, [string, string][]>; closed: string[]; is_on: boolean; phone_needed: boolean; mails: boolean; remind: number[]; lang: string; services?: boolean; deleted_at: Date | null };
/** People who are still in the team. Somebody who left keeps old bookings but gets no new ones. */
const TEAM = `(select array(select distinct m.user_id from memberships m where m.user_id = any(c.people)))`;
export const calendar = (q: Q, id: string) => q.one<Calendar>(`select c.*, ${TEAM} as people, array(select to_char(d, 'YYYY-MM-DD') from unnest(c.closed) d order by d) as closed from calendars c where c.id = $1 and c.deleted_at is null`, [id]);

const BUSY = (who: string) => `exists (select 1 from b x where x.user_id = ${who} and x.busy && tstzrange(s.at - $6 * interval '1 minute', s.at + ($4::int + $7::int) * interval '1 minute')`;
/** Every free start between two days, both counted in the time zone of the account. rules: also respect the notice, how far ahead, and whether the calendar is on. */
export async function slots(q: Q, c: Calendar, zone: string, from: string, to: string, o: { rules?: boolean; except?: string | null; who?: string | null } = {}): Promise<Date[]> {
  const people = o.who ? c.people.filter(p => p === o.who) : c.people; if (!people.length || (o.rules && !c.is_on)) return [];
  const free = c.kind === 'any' ? `exists (select 1 from unnest($8::uuid[]) p where not ${BUSY('p')}))` : c.kind === 'all' ? `not exists (select 1 from unnest($8::uuid[]) p where ${BUSY('p')}))`
    : `(select count(*) from appointments a where a.calendar_id = $10 and a.starts_at = s.at and a.status <> 'Cancelled' and a.id is distinct from $9::uuid) < $11::int and not exists (select 1 from unnest($8::uuid[]) p where ${BUSY('p')} and (x.appointment_id is null or x.appointment_id not in (select a.id from appointments a where a.calendar_id = $10 and a.starts_at = s.at))))`;
  const rows = await q.all<{ at: Date }>(`with b as materialized ( -- first only what these people have in these days, then compare
      select user_id, appointment_id, busy from appointment_people where user_id = any($8::uuid[]) and active and appointment_id is distinct from $9::uuid and busy && tstzrange(($1::date - 2)::timestamptz, ($2::date + 3)::timestamptz)
      union all select user_id, null, busy from outside_events where user_id = any($8::uuid[]) and busy && tstzrange(($1::date - 2)::timestamptz, ($2::date + 3)::timestamptz) -- and their calendar at Google or Microsoft
      union all select p, null, tstzrange(now(), pf_gone(k.account_id, p)) from unnest($8::uuid[]) p, calendars k where k.id = $10 and pf_gone(k.account_id, p) is not null and pf_acts(k.account_id, 'away')), -- and who is away by their profile
    days as materialized ( -- each day is checked once, not once for every time of the day
      select d from generate_series($1::date::timestamp, $2::date::timestamp, interval '1 day') d where not (d::date = any($13::date[])) and not pf_shut((select account_id from calendars where id = $10), d::date, 'days')),
    s as (
      select distinct (d + (h->>0)::time + n * $5 * interval '1 minute') at time zone $3 as at
      from days, jsonb_array_elements($12::jsonb -> extract(isodow from d)::int::text) h,
        generate_series(0, floor((extract(epoch from (h->>1)::time - (h->>0)::time) / 60 - $4::int) / $5::int)::int) n)
    select s.at from s where s.at > now() + $14 * interval '1 minute' and s.at < now() + $15 * interval '1 day' and ($10::uuid is not null) and ($11::int > 0) and ${free} order by 1 limit 3000`,
  [from, to, zone, c.minutes, c.step, c.before_min, c.after_min, people, o.except || null, c.id, c.seats, JSON.stringify(c.hours), c.closed, o.rules ? c.notice_min : 0, o.rules ? c.ahead_days : 5000]);
  return rows.map(r => r.at);
}
export const dayIn = (at: Date, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
const TAKEN = 'This person already has a booking at this time', NOBODY = 'Nobody is free at this time';
export const clash = (e: any) => e?.code === '23P01';

/** Decides who takes a booking and reserves their time. The database refuses it when two requests arrive together. */
async function reserve(q: Q, a: { id: string; agency: string; account: string; starts: Date; ends: Date }, c: Calendar, who: string | null, prefer: string[] = []) {
  await q.all('select pg_advisory_xact_lock(hashtext($1))', ['cal' + c.id]);
  if (!c.people.length) fail(409, 'Nobody from the team is in this calendar'); if (who && !c.people.includes(who)) fail(400, 'This person is not in this calendar', 'user_id');
  let people = c.people, session: string = randomUUID();
  if (c.kind === 'group') {
    const same = await q.all('select a.id, (select session from appointment_people p where p.appointment_id = a.id and p.active limit 1) as session from appointments a where a.calendar_id = $1 and a.starts_at = $2 and a.status <> $3 and a.id <> $4', [c.id, a.starts, 'Cancelled', a.id]);
    if (same.length >= c.seats) fail(409, 'All seats at this time are taken'); session = same.find(x => x.session)?.session || session;
  } else if (c.kind === 'any') {
    if (who) people = [who];
    else {
      // The person who has had the fewest bookings here in the last 30 days goes first.
      const free = await q.all<{ p: string }>(`select p from unnest($1::uuid[]) p where not exists (select 1 from appointment_people x where x.user_id = p and x.active and x.appointment_id <> $2 and x.busy && tstzrange($3::timestamptz - $5 * interval '1 minute', $4::timestamptz + $6 * interval '1 minute')) and not exists (select 1 from outside_events o where o.user_id = p and o.busy && tstzrange($3::timestamptz - $5 * interval '1 minute', $4::timestamptz + $6 * interval '1 minute')) order by p = any($8::uuid[]) desc, pf_acts($9, 'away') and $3 < coalesce(pf_gone($9, p), '-infinity'), (select count(*) from appointment_people y join appointments b on b.id = y.appointment_id where y.user_id = p and y.active and b.calendar_id = $7 and b.created_at > now() - interval '30 days'), random() limit 1`, [people, a.id, a.starts, a.ends, c.before_min, c.after_min, c.id, prefer, a.account]);
      if (!free[0]) return fail(409, NOBODY); people = [free[0].p];
    }
  }
  await seat(q, a, people, session, c.before_min, c.after_min); return people;
}
async function seat(q: Q, a: { id: string; agency: string; account: string; starts: Date; ends: Date }, people: string[], session: string, before = 0, after = 0) {
  await q.all('delete from appointment_people where appointment_id = $1', [a.id]);
  await q.all(`insert into appointment_people (agency_id, account_id, appointment_id, user_id, busy, session) select $1, $2, $3, p, tstzrange($5::timestamptz - $7 * interval '1 minute', $6::timestamptz + $8 * interval '1 minute'), $9 from unnest($4::uuid[]) p`, [a.agency, a.account, a.id, people, a.starts, a.ends, before, after, session]).catch(e => clash(e) ? fail(409, TAKEN) : Promise.reject(e));
}
type At = { agency: string; account: string };
export async function book(q: Q, at: At, c: Calendar, o: { start: Date; contact: { id: string; name: string }; who?: string | null; source: string; note?: string | null; guestNote?: string | null; lang?: string; zone?: string | null; by?: string | null; tell?: boolean; team?: boolean }) {
  const ends = new Date(+o.start + c.minutes * 60000);
  const a = (await q.one<{ id: string }>(`insert into appointments (agency_id, account_id, calendar_id, contact_id, title, starts_at, ends_at, source, note, guest_note, lang, guest_zone, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`, [at.agency, at.account, c.id, o.contact.id, o.contact.name, o.start, ends, o.source, o.note || null, o.guestNote || null, o.lang || c.lang, o.zone || null, o.by || null]))!;
  const people = await reserve(q, { id: a.id, ...at, starts: o.start, ends }, c, o.who || null);
  // Whoever takes the booking looks after a contact that nobody has yet.
  if (c.kind !== 'group') await q.all('update contacts set owner_id = $2 where id = $1 and owner_id is null', [o.contact.id, people[0]]);
  if (o.tell !== false) await tell(q, at, a.id, 'booked', c); if (o.team) await tellTeam(q, at, a.id);
  return { id: a.id, people };
}
export async function block(q: Q, at: At, o: { who: string; starts: Date; ends: Date; title: string; by: string }) {
  const a = (await q.one<{ id: string }>('insert into appointments (agency_id, account_id, title, starts_at, ends_at, created_by) values ($1, $2, $3, $4, $5, $6) returning id', [at.agency, at.account, o.title, o.starts, o.ends, o.by]))!;
  await seat(q, { id: a.id, ...at, starts: o.starts, ends: o.ends }, [o.who], randomUUID()); return a;
}
export async function move(q: Q, at: At, a: { id: string; calendar_id: string | null; starts_at: Date; ends_at: Date }, start: Date, who?: string | null, tellThem = true) {
  const ends = new Date(+start + (+a.ends_at - +a.starts_at)), now = (await q.all('select user_id from appointment_people where appointment_id = $1', [a.id])).map(x => x.user_id as string), row = { id: a.id, ...at, starts: start, ends };
  await q.all(`update appointments set starts_at = $2, ends_at = $3, status = case when calendar_id is null then status else 'Confirmed' end where id = $1`, [a.id, start, ends]);
  const c = a.calendar_id ? await calendar(q, a.calendar_id) : null, able = c?.services ? (await q.one('select people from service_bookings where appointment_id = $1', [a.id]))?.people as string[] : null; if (c && able?.length) c.people = c.people.filter(p => able.includes(p)); // only people who do this service
  if (c) await reserve(q, row, c, who || null, now); else await seat(q, row, who ? [who] : now, randomUUID());
  if (c && (tellThem || +start !== +a.starts_at)) await tell(q, at, a.id, tellThem ? 'moved' : null, c);
}
export async function setStatus(q: Q, at: At, a: { id: string; calendar_id: string | null; status: string; starts_at: Date; ends_at: Date }, status: string, tellThem = true) {
  if (status === a.status) return; await q.all('update appointments set status = $2 where id = $1', [a.id, status]);
  const c = a.calendar_id ? await calendar(q, a.calendar_id) : null;
  if (status === 'Cancelled') { await q.all('update appointment_people set active = false where appointment_id = $1', [a.id]); await q.all(`delete from booking_mails where appointment_id = $1 and to_user is null`, [a.id]); if (tellThem && c) await queue(q, at, a.id, 'cancelled') }
  else if (a.status === 'Cancelled') {
    await q.all('update appointment_people set active = true where appointment_id = $1', [a.id]).catch(e => clash(e) ? fail(409, TAKEN) : Promise.reject(e));
    if (c?.kind === 'group' && (await q.one(`select count(*)::int n from appointments where calendar_id = $1 and starts_at = $2 and status <> 'Cancelled'`, [c.id, a.starts_at])).n > c.seats) fail(409, 'All seats at this time are taken');
    if (c) await tell(q, at, a.id, tellThem ? 'booked' : null, c);
  }
}

const queue = (q: Q, at: At, id: string, kind: string, when: Date | null = null, user: string | null = null) => q.all('insert into booking_mails (agency_id, account_id, appointment_id, kind, send_at, to_user) values ($1, $2, $3, $4, coalesce($5, now()), $6)', [at.agency, at.account, id, kind, when, user]);
/** Replaces what was planned: one message now, and the reminders that are still ahead. */
export async function tell(q: Q, at: At, id: string, kind: 'booked' | 'moved' | null, c: Calendar) {
  await q.all(`delete from booking_mails where appointment_id = $1 and to_user is null`, [id]); if (!c.mails) return; const a = (await q.one('select starts_at from appointments where id = $1', [id]))!; if (+a.starts_at < Date.now()) return;
  if (kind) await queue(q, at, id, kind); for (const h of c.remind) { const w = new Date(+a.starts_at - h * 3600_000); if (+w > Date.now()) await queue(q, at, id, 'reminder', w) }
}
export async function tellTeam(q: Q, at: At, id: string, what: 'booked' | 'moved' | 'cancelled' = 'booked') { for (const p of await q.all('select user_id from appointment_people where appointment_id = $1', [id])) await queue(q, at, id, 'team ' + what, null, p.user_id) }
/** After a restore: reminders for bookings that are still ahead. */
export const planReminders = (q: Q) => q.all(`insert into booking_mails (agency_id, account_id, appointment_id, kind, send_at) select a.agency_id, a.account_id, a.id, 'reminder', a.starts_at - h * interval '1 hour' from appointments a join calendars c on c.id = a.calendar_id and c.mails, unnest(c.remind) h where a.status = 'Confirmed' and a.starts_at - h * interval '1 hour' > now() and not exists (select 1 from booking_mails m where m.appointment_id = a.id)`);

/* The link in the email. It opens only this one booking. */
/** name: what a stranger typed who booked with the address of somebody we know. Their page shows only that, never the name we have. */
export const bookingToken = (at: At, id: string, name?: string | null) => sign({ k: 'booking', g: at.agency, c: at.account, a: id, ...(name ? { n: name } : {}) }, 400 * 86400_000);
export const readToken = (s: string): { g: string; c: string; a: string; n?: string } | null => { try { const x = unsign(s); return x?.k === 'booking' ? x : null } catch { return null } };

/* iCalendar */
const esc = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/\r\n?|\n/g, '\\n'), stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d+/g, '');
const fold = (s: string) => { const o: string[] = []; let l = ''; for (const c of s) { if (Buffer.byteLength(l + c) > 73) { o.push(l); l = ' ' } l += c } return [...o, l].join('\r\n') };
export type IcsEvent = { id: string; title: string; starts: Date; ends: Date; place?: string | null; about?: string | null; url?: string; cancelled?: boolean };
export const ics = (name: string, list: IcsEvent[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CRM//Calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:' + esc(name), ...list.flatMap(e => ['BEGIN:VEVENT', 'UID:' + e.id + '@' + config.baseDomain.split(':')[0], 'DTSTAMP:' + stamp(new Date()), 'DTSTART:' + stamp(e.starts), 'DTEND:' + stamp(e.ends), 'SUMMARY:' + esc(e.title), ...(e.place ? ['LOCATION:' + esc(e.place)] : []), ...(e.about ? ['DESCRIPTION:' + esc(e.about)] : []), ...(e.url ? ['URL:' + e.url] : []), 'STATUS:' + (e.cancelled ? 'CANCELLED' : 'CONFIRMED'), 'END:VEVENT']), 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';

/** Everything a customer may see about one booking. */
const booking = (q: Q, id: string) => q.one(`select a.id, a.agency_id, a.account_id, a.starts_at, a.ends_at, a.status, a.lang, a.guest_zone, a.guest_note, a.calendar_id, a.contact_id, c.name as calendar, c.place, c.thanks, c.slug, c.kind, c.mails, c.is_on and c.deleted_at is null as open, k.name as contact, k.email, k.phone, ac.name as business, ac.timezone, ac.profile, g.slug as ag_slug, g.custom_domain, g.domain_ok, array(select u.name from appointment_people p join users u on u.id = p.user_id where p.appointment_id = a.id order by u.name) as people from appointments a join calendars c on c.id = a.calendar_id join accounts ac on ac.id = a.account_id join agencies g on g.id = a.agency_id left join contacts k on k.id = a.contact_id where a.id = $1`, [id]);
/** video: the customer's own link to the video room of this booking, when it has one. */
export async function details(q: Q, id: string) { const b = await booking(q, id); if (b) { b.video = await bookLink(q, { agency: b.agency_id, account: b.account_id }, b.id); if (b.video) b.place = b.place || t(b.lang, 'Video meeting') } return b }
const HEAD = { booked: 'Your booking is confirmed', moved: 'Your booking has a new time', cancelled: 'Your booking is cancelled', reminder: 'A reminder about your booking' } as const, TEAM_HEAD = { 'team booked': 'New booking', 'team moved': 'A customer moved a booking', 'team cancelled': 'A customer cancelled a booking' } as const;

/** Called by the worker every few seconds. */
export async function sendDue() {
  const SYS = { scope: 'system' } as const, post = canMail() || config.test;
  const jobs = await tx(SYS, q => q.all(`update booking_mails set tries = tries + 1, send_at = now() + interval '10 minutes' where id in (select id from booking_mails where send_at <= now() order by send_at limit 20 for update skip locked) returning *`));
  for (const j of jobs) {
    const at = { agency: j.agency_id, account: j.account_id }, m = await tx({ scope: 'account', ...at }, async q => ({ no: j.kind === 'reminder' && await q.one('select 1 from rp_wishes w join appointments a on a.contact_id = w.contact_id where a.id = $1 and not w.reminders', [j.appointment_id]), h: await hipaaOf(q, at.account), bar: await barred(q, at.account, 'sysmail'), b: await details(q, j.appointment_id), user: j.to_user && await q.one('select email, lang from users where id = $1', [j.to_user]) }));
    // With health data nobody can read from the email what the visit is about.
    if (m.b && m.h?.cover) { m.b.calendar = t(m.b.lang, 'Your appointment'); m.b.guest_note = null; m.b.thanks = null; m.b.people = []; if (j.to_user) { m.b.contact = ''; m.b.phone = null; m.b.email = null } }
    const b = m.b, team = !!j.to_user, off = !b || !!m.bar || !!m.no || (team ? !m.user : !b.mails) || (b.status === 'Cancelled') !== /cancelled/.test(j.kind) || (j.kind === 'reminder' && +b.starts_at < Date.now());
    let sent = off;
    if (!off) {
      const lang = team ? m.user.lang : b.lang, zone = team ? b.timezone : b.guest_zone || b.timezone, url = `${urlFor(agencyHost({ slug: b.ag_slug, custom_domain: b.custom_domain, domain_ok: b.domain_ok }))}/booking/${bookingToken(at, b.id)}`, line = (k: string, v: string | null) => v ? `${t(lang, k)}: ${v}` : null;
      const head = team ? t(lang, TEAM_HEAD[j.kind as keyof typeof TEAM_HEAD]) : t(lang, HEAD[j.kind as keyof typeof HEAD]);
      const text = [head, '', ...[line('What', b.calendar), line('When', moment(b.starts_at, zone, lang)), line('Where', b.place), line('Join here', team && b.video ? b.video.replace(/\/[0-9a-f]{32}$/, '') : b.video), line('With', team ? null : b.people.join(', ') || null), ...(team ? [line('Name', b.contact), line('Phone', b.phone), line('Email', b.email), line('Message', b.guest_note)] : [])].filter(x => x !== null), ...(team || j.kind === 'cancelled' ? [] : ['', ...(j.kind === 'booked' && b.thanks ? [b.thanks, ''] : []), t(lang, 'Change the time or cancel here:'), url]), '', b.business].join('\n');
      const subject = `${head}: ${team ? b.contact : b.calendar}, ${moment(b.starts_at, zone, lang)}`.replace(/[\r\n]+/g, ' '), use = ({ booked: 'booking', moved: 'moved', cancelled: 'cancelled', reminder: 'reminder' } as const)[j.kind as 'booked'];
      const z = team || !b.contact_id ? null : await tx({ scope: 'account', ...at }, q => ahead(q, at, b.contact_id, 'Email', { use, once: 'booking:' + j.id, vars: { what: b.calendar, when: moment(b.starts_at, zone, lang), link: url }, subject, text, auto: 'Booking' }));
      sent = (!!z && 'done' in z) || !(team ? m.user.email : b.email) || !post || await mail(team ? m.user.email : b.email, subject, text, { from: b.business, skin: await tx({ scope: 'account', ...at }, q => homeSkin(q, at)), replyTo: (team ? b.email : b.profile?.email) || undefined, ...(team || j.kind === 'cancelled' || j.kind === 'reminder' ? {} : { ics: { name: 'booking.ics', text: ics(b.business, [{ id: b.id, title: `${b.calendar}, ${b.business}`, starts: b.starts_at, ends: b.ends_at, place: b.video || b.place, about: url, url }]) } }) });
    }
    if (sent || j.tries >= 5) await tx(SYS, q => q.all('delete from booking_mails where id = $1', [j.id]));
  }
}
