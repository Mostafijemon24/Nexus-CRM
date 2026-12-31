// Calendars, bookings made by the team, and the public booking page.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { urlFor } from '../config.ts';
import { sha, token } from '../crypto.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { account, agencyHost, audit, email, fail, id, isId, limit, maybe, oneOf, site, text, zone } from '../http.ts';
import { canMail } from '../mail.ts';
import { AGREE, agreed } from '../meta/touch.ts';
import { known } from '../people/visitors.ts';
import { channel } from '../talk.ts';
import { langOf, t } from '../words.ts';
import { saw, tongue } from '../report/settings.ts';
import { block, book, bookingToken, calendar, dayIn, details, ics, move, readToken, setStatus, slots, tellTeam, type Calendar } from '../calendar.ts';
import { came } from '../registry.ts';
import { waitLink } from '../gaps/desk.ts';
import { bookCode, bookLink, need } from '../rooms/core.ts';
import { videoFor } from '../rooms/livekit.ts';
import { contactOf, date, PEOPLE } from './deals.ts';
import { sure } from '../ends/day.ts';

type Acc = Awaited<ReturnType<typeof account>>;
const K = '/api/accounts/:acc/calendars', B = '/api/accounts/:acc/appointments', TIME = /^([01]\d|2[0-3]):[0-5]\d$/, STATUS = ['Confirmed', 'Showed', 'No-show', 'Cancelled'] as const;
const mine = (c: Acc) => c.onlyMine ? c.me.id : null, at = (c: Acc) => ({ agency: c.agency.id, account: c.account.id });
const MINE = '($1::uuid is null or exists (select 1 from appointment_people p where p.appointment_id = a.id and p.user_id = $1))';
const SHOW = `a.id, a.title, a.calendar_id, a.contact_id, a.starts_at, a.ends_at, a.status, a.source, to_char(a.starts_at at time zone $2, 'YYYY-MM-DD HH24:MI') as at, (extract(epoch from a.ends_at - a.starts_at) / 60)::int as minutes, c.name as calendar, c.color, k.name as contact, k.phone, k.email, array(select u.name from appointment_people p join users u on u.id = p.user_id where p.appointment_id = a.id order by u.name) as people, array(select p.user_id from appointment_people p where p.appointment_id = a.id) as people_ids`;
const FROM = 'from appointments a left join calendars c on c.id = a.calendar_id left join contacts k on k.id = a.contact_id';
export const bookingsOf = (q: Q, who: string | null, z: string, contact: string) => q.all(`select ${SHOW} ${FROM} where ${MINE} and a.contact_id = $3 order by a.starts_at desc limit 50`, [who, z, contact]);
export const today = (q: Q, who: string | null, z: string) => q.all(`select ${SHOW} ${FROM} where ${MINE} and a.status <> 'Cancelled' and a.calendar_id is not null and (a.starts_at at time zone $2)::date = (now() at time zone $2)::date order by a.starts_at limit 50`, [who, z]);
/** A day and a time as they are on the clock of the account. */
const local = async (q: Q, day: unknown, time: unknown, z: string, f = ['day', 'time']) => { const d = date(day, f[0]!) || fail(400, 'Choose a day', f[0]); if (!TIME.test(String(time))) fail(400, 'Enter a full time', f[1]); return (await q.one<{ t: Date }>('select ($1::timestamp at time zone $2) as t', [`${d} ${time}`, z]))!.t };
const int = (v: unknown, lo: number, hi: number, d: number) => { const n = Math.round(Number(v)); return v === '' || v == null || !isFinite(n) ? d : Math.min(hi, Math.max(lo, n)) };
const pageOf = (c: Pick<Acc, 'agency'>, slug: string) => `${urlFor(agencyHost(c.agency))}/book/${slug}`;

export default async function (app: FastifyInstance) {
  app.get(K, async r => { const c = await account(r); return await tx(c.scope, async q => ({ people: await q.all(PEOPLE), mail: canMail(), calendars: (await q.all(`select c.*, array(select to_char(d, 'YYYY-MM-DD') from unnest(c.closed) d order by d) as closed, array(select distinct m.user_id from memberships m where m.user_id = any(c.people)) as people, (select count(*)::int from appointments a where a.calendar_id = c.id and a.starts_at > now() and a.status = 'Confirmed') as ahead from calendars c where deleted_at is null order by created_at`)).map(x => ({ ...x, url: pageOf(c, x.slug) })) })) });
  const read = async (q: Q, b: any) => {
    const kind = oneOf(b?.kind || 'any', ['any', 'all', 'group'] as const, 'how it works'), ids = (Array.isArray(b.people) ? b.people : []).filter(isId), people = (await q.all('select distinct user_id from memberships where user_id = any($1::uuid[])', [ids])).map(x => x.user_id); if (!people.length) fail(400, 'Choose at least one person', 'people');
    const hours: Record<string, [string, string][]> = {}; for (let d = 1; d <= 7; d++) { const l = (Array.isArray(b.hours?.[d]) ? b.hours[d] : []).slice(0, 6).map((x: any) => { if (!TIME.test(String(x?.[0])) || !TIME.test(String(x?.[1]))) fail(400, 'Enter a full time in the opening hours', 'hours'); const e = x[1] === '00:00' ? '24:00' : x[1]; if (e <= x[0]) fail(400, 'Opening hours must end after they start', 'hours'); return [x[0], e] as [string, string] }).sort((a: any, z: any) => a[0] < z[0] ? -1 : 1); for (let i = 1; i < l.length; i++) if (l[i][0] < l[i - 1][1]) fail(400, 'Opening hours of one day overlap', 'hours'); if (l.length) hours[d] = l }
    const closed = [...new Set((Array.isArray(b.closed) ? b.closed : []).map((x: unknown) => date(x, 'closed')).filter(Boolean))].slice(0, 400), minutes = int(b.minutes, 5, 1440, 30), remind = [...new Set((Array.isArray(b.remind) ? b.remind : []).map((x: unknown) => int(x, 1, 720, 0)).filter((x: number) => x > 0))].slice(0, 5);
    return [text(b.name, 'name', 80), maybe(b.about, 'about', 1000), maybe(b.place, 'place', 300), maybe(b.thanks, 'thanks', 1000), int(b.color, 1, 6, 1), kind, people, kind === 'group' ? int(b.seats, 1, 1000, 10) : 1, minutes, int(b.step, 5, 1440, minutes), int(b.before_min, 0, 240, 0), int(b.after_min, 0, 240, 0), int(b.notice_min, 0, 43200, 60), int(b.ahead_days, 1, 366, 60), JSON.stringify(hours), closed, b.is_on !== false, !!b.phone_needed, b.mails !== false, remind, langOf(b.lang), !!b.wa_ask, !!b.video];
  };
  const COLS = ['name', 'about', 'place', 'thanks', 'color', 'kind', 'people', 'seats', 'minutes', 'step', 'before_min', 'after_min', 'notice_min', 'ahead_days', 'hours', 'closed', 'is_on', 'phone_needed', 'mails', 'remind', 'lang', 'wa_ask', 'video'];
  app.post(K, async r => {
    const c = await account(r, 'admin'), b = r.body as any, base = String(b?.name || '').normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-+|-+$|_/g, '').toLowerCase().slice(0, 40) || 'meeting'; if (b?.video) need(await videoFor(at(c)));
    return await tx(c.scope, async q => { const v = await read(q, b), i = (await q.one(`insert into calendars (agency_id, account_id, slug, ${COLS.join(', ')}) values ($1, $2, $3, ${COLS.map((_, n) => '$' + (n + 4)).join(', ')}) returning id`, [c.agency.id, c.account.id, `${base}-${token().replace(/[^a-z0-9]/gi, '').slice(0, 5).toLowerCase()}`, ...v]))!.id; await audit(q, r, c.me, 'Added a calendar', b.name, at(c)); return { id: i } });
  });
  app.put(K + '/:id', async r => { const c = await account(r, 'admin'), i = id((r.params as any).id); if ((r.body as any)?.video) need(await videoFor(at(c))); await tx(c.scope, async q => { const v = await read(q, r.body); if (!(await q.one(`update calendars set ${COLS.map((k, n) => `${k} = $${n + 2}`).join(', ')} where id = $1 and deleted_at is null returning id`, [i, ...v]))) fail(404, 'Not found'); await audit(q, r, c.me, 'Changed a calendar', (r.body as any).name, at(c)) }); return {} });
  app.put(K + '/:id/address', async r => {
    const c = await account(r, 'admin'), i = id((r.params as any).id), s = String((r.body as any)?.slug || '').trim().toLowerCase(); if (!/^[a-z0-9]([a-z0-9-]{1,58}[a-z0-9])$/.test(s)) fail(400, 'Use 3 to 60 letters, numbers or hyphens for the address', 'slug');
    await tx(c.scope, async q => { if (!(await q.one('update calendars set slug = $2 where id = $1 and deleted_at is null returning id', [i, s]).catch(e => e.code === '23505' ? fail(409, 'This address is already in use', 'slug') : Promise.reject(e)))) fail(404, 'Not found') }); return { url: pageOf(c, s) };
  });
  app.delete(K + '/:id', async r => {
    const c = await account(r, 'admin'), i = id((r.params as any).id); await tx(c.scope, async q => {
      const n = (await q.one(`select count(*)::int n from appointments where calendar_id = $1 and starts_at > now() and status = 'Confirmed'`, [i])).n; if (n) fail(409, 'People still have bookings here. Cancel or move them first, or turn the calendar off.');
      const x = await q.one('update calendars set deleted_at = now(), is_on = false where id = $1 and deleted_at is null returning name', [i]); if (!x) return fail(404, 'Not found'); await audit(q, r, c.me, 'Deleted a calendar', x.name, at(c));
    }); return {};
  });
  /** Free times of one day. The team is not bound to the notice time. */
  app.get(K + '/:id/times', async r => { const c = await account(r), z = r.query as any; return await tx(c.scope, async q => { const k = await calendar(q, id((r.params as any).id)), d = date(z.day, 'day'); if (!k || !d) return fail(404, 'Not found'); const l = await slots(q, k, c.account.timezone, d, d, { except: isId(z.except) ? z.except : null, who: mine(c) || (isId(z.who) ? z.who : null) }); return l.map(x => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: c.account.timezone }).format(x)) }) });

  app.get(B, async r => {
    const c = await account(r), z = r.query as any, v: unknown[] = [mine(c), c.account.timezone], w = [MINE], add = (s: string, x: unknown) => { v.push(x); w.push(s.replaceAll('?', '$' + v.length)) };
    return await tx(c.scope, async q => {
      const base = { now: (await q.one(`select to_char(now() at time zone $1, 'YYYY-MM-DD HH24:MI') as t`, [c.account.timezone]))!.t, people: await q.all(PEOPLE), calendars: await q.all('select id, name, color, minutes, kind, people, is_on from calendars where deleted_at is null order by created_at') };
      if (z.view !== 'list') {
        const a = date(z.from, 'from'), b = date(z.to, 'to'); if (!a || !b || +new Date(b) - +new Date(a) > 45 * 86400_000 || b < a) return fail(400, 'Choose a day');
        add('a.ends_at > (?::timestamp at time zone $2)', a); add(`a.starts_at < ((?::date + 1)::timestamp at time zone $2)`, b); w.push(`a.status <> 'Cancelled'`); return { ...base, rows: await q.all(`select ${SHOW} ${FROM} where ${w.join(' and ')} order by a.starts_at limit 3000`, v) };
      }
      w.push('a.calendar_id is not null'); if (isId(z.calendar)) add('a.calendar_id = ?', z.calendar); if (isId(z.who)) add('exists (select 1 from appointment_people p where p.appointment_id = a.id and p.user_id = ?)', z.who);
      w.push(z.when === 'past' ? `a.ends_at <= now() and a.status <> 'Cancelled'` : z.when === 'cancelled' ? `a.status = 'Cancelled'` : `a.ends_at > now() and a.status <> 'Cancelled'`);
      for (const x of String(z.q || '').toLowerCase().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 5)) add('(lower(a.title) like ? or k.search like ?)', `%${x.replace(/[\\%_]/g, '\\$&')}%`);
      const page = Math.min(Math.max(parseInt(z.page) || 1, 1), 2000); return { ...base, page, total: (await q.one(`select count(*)::int as n, max($2::text) ${FROM} where ${w.join(' and ')}`, v)).n, rows: await q.all(`select ${SHOW} ${FROM} where ${w.join(' and ')} order by a.starts_at ${z.when === 'past' || z.when === 'cancelled' ? 'desc' : ''}, a.id limit 50 offset ${(page - 1) * 50}`, v) };
    });
  });
  const one = async (q: Q, c: Acc, i: string) => await q.one(`select ${SHOW}, a.note, a.guest_note, a.created_at, a.lang ${FROM} where ${MINE} and a.id = $3`, [mine(c), c.account.timezone, i]) || fail(404, 'Not found');
  app.get(B + '/:id', async r => { const c = await account(r); return await tx(c.scope, async q => { const a = await one(q, c, id((r.params as any).id)); const room = a.calendar_id && a.contact_id ? await bookCode(q, at(c), a.id) : null; return { ...a, video: room && { id: room.id, room: '/video/' + room.code, link: await bookLink(q, at(c), a.id) }, team: await q.all(PEOPLE), allowed: a.calendar_id ? (await calendar(q, a.calendar_id))?.people || [] : null, kind: a.calendar_id ? (await q.one('select kind from calendars where id = $1', [a.calendar_id])).kind : null, link: a.calendar_id && a.status !== 'Cancelled' && +a.starts_at > Date.now() ? `${urlFor(agencyHost(c.agency))}/booking/${bookingToken(at(c), a.id)}` : null } }) });
  app.post(B, async r => {
    const c = await account(r), b = r.body as any; return await tx(c.scope, async q => {
      const k = await calendar(q, isId(b?.calendar_id) ? b.calendar_id : '00000000-0000-0000-0000-000000000000') || fail(400, 'Choose a calendar', 'calendar_id'), contact = await contactOf(q, c, b.contact_id) || fail(400, 'Choose a contact from the list', 'contact_id'), who = c.onlyMine ? c.me.id : isId(b.user_id) ? b.user_id : null;
      if (c.onlyMine && !k.people.includes(c.me.id)) fail(403, 'You are not in this calendar'); const start = await local(q, b.day, b.time, c.account.timezone); await sure(q, c, b, { starts: start, who: who ? [who] : k.people, any: !who && k.kind === 'any' });
      return { id: (await book(q, at(c), k, { start, contact, who, source: 'By hand', note: maybe(b.note, 'note', 5000), by: c.me.id, tell: !!b.tell })).id };
    });
  });
  app.post('/api/accounts/:acc/blocks', async r => {
    const c = await account(r), b = r.body as any; return await tx(c.scope, async q => {
      const who = c.onlyMine ? c.me.id : isId(b?.user_id) && await q.one('select 1 from memberships where user_id = $1', [b.user_id]) ? b.user_id : fail(400, 'Choose somebody from the team', 'user_id'), z = c.account.timezone, all = !!b.all, starts = await local(q, b.day, all ? '00:00' : b.time, z), last = b.last || b.day;
      const ends = all ? (await q.one(`select (($1::date + 1)::timestamp at time zone $2) as t`, [date(last, 'last'), z]))!.t as Date : await local(q, last, b.until, z, ['last', 'until']); if (+ends <= +starts) fail(400, 'The end must be after the start', all ? 'last' : 'until'); if (+ends - +starts > 400 * 86400_000) fail(400, 'Choose at most one year', 'last');
      return { id: (await block(q, at(c), { who, starts, ends, title: maybe(b.title, 'title', 120) || 'Busy', by: c.me.id })).id };
    });
  });
  app.put(B + '/:id', async r => { const c = await account(r), b = r.body as any; await tx(c.scope, async q => { const a = await one(q, c, id((r.params as any).id)); if (b?.note !== undefined) await q.all('update appointments set note = $2 where id = $1', [a.id, maybe(b.note, 'note', 5000)]); if (b?.title !== undefined && !a.calendar_id) await q.all('update appointments set title = $2 where id = $1', [a.id, text(b.title, 'title', 120)]); if (b?.status && a.calendar_id) await setStatus(q, at(c), a as any, oneOf(b.status, STATUS, 'a status'), !!b.tell) }); return {} });
  app.post(B + '/:id/move', async r => { const c = await account(r), b = r.body as any; await tx(c.scope, async q => { const a = await one(q, c, id((r.params as any).id)), who = isId(b?.user_id) && !c.onlyMine ? b.user_id : c.onlyMine ? c.me.id : null, start = await local(q, b.day, b.time, c.account.timezone); if (a.calendar_id) await sure(q, c, b, { starts: start, who: who ? [who] : (await q.all('select user_id from appointment_people where appointment_id = $1', [a.id])).map(x => x.user_id) }); await move(q, at(c), a as any, start, who, !!b.tell) }); return {} });
  app.delete(B + '/:id', async r => { const c = await account(r); await tx(c.scope, async q => { const a = await one(q, c, id((r.params as any).id)); if (a.calendar_id && !c.admin) fail(403, 'Only an admin of this account can do this'); await q.all('delete from appointments where id = $1', [a.id]); if (a.calendar_id) await audit(q, r, c.me, 'Deleted a booking', a.title, at(c)) }); return {} });

  /* Read this calendar in Google, Outlook or on a phone */
  const F = '/api/accounts/:acc/feed';
  app.get(F, async r => { const c = await account(r); return { on: !!(await tx(c.scope, q => q.one('select 1 from calendar_feeds where user_id = $1', [c.me.id]))) } });
  app.post(F, async r => { const c = await account(r), t = token(); await tx(c.scope, async q => { await q.all('delete from calendar_feeds where user_id = $1', [c.me.id]); await q.all('insert into calendar_feeds (agency_id, account_id, user_id, token_hash) values ($1, $2, $3, $4)', [c.agency.id, c.account.id, c.me.id, sha(t)]) }); return { url: `${urlFor(agencyHost(c.agency))}/api/public/feed/${t}.ics` } });
  app.delete(F, async r => { const c = await account(r); await tx(c.scope, q => q.all('delete from calendar_feeds where user_id = $1', [c.me.id])); return {} });
  app.get('/api/public/feed/:file', async (r, p) => {
    const s = await site(r), t = String((r.params as any).file).replace(/\.ics$/, ''), f = s.kind === 'agency' && s.agency.status === 'Active' ? await tx({ scope: 'auth' }, q => q.one(`select f.user_id, f.account_id, a.name from calendar_feeds f join accounts a on a.id = f.account_id and a.status = 'Active' where f.token_hash = $1 and f.agency_id = $2 and exists (select 1 from memberships m where m.user_id = f.user_id and m.agency_id = f.agency_id and (m.account_id = f.account_id or (m.account_id is null and m.role <> 'staff')))`, [sha(t), (s as any).agency.id])) : null; if (!f) return fail(404, 'Not found');
    const l = await tx({ scope: 'account', agency: (s as any).agency.id, account: f.account_id }, q => q.all(`select a.id, a.title, a.starts_at, a.ends_at, a.note, c.name as calendar, c.place, k.phone, (select m.code from vr_people v join vr_meetings m on m.id = v.meeting_id where v.appointment_id = a.id) as video from appointments a join appointment_people p on p.appointment_id = a.id and p.user_id = $1 left join calendars c on c.id = a.calendar_id left join contacts k on k.id = a.contact_id where a.status <> 'Cancelled' and a.ends_at > now() - interval '60 days' order by a.starts_at limit 2000`, [f.user_id]));
    return p.type('text/calendar; charset=utf-8').send(ics(f.name, l.map(a => ({ id: a.id, title: a.calendar ? `${a.title}, ${a.calendar}` : a.title, starts: a.starts_at, ends: a.ends_at, place: a.video ? `${urlFor(agencyHost((s as any).agency))}/video/${a.video}` : a.place, about: [a.phone, a.note].filter(Boolean).join('\n') || null }))));
  });

  /* Public booking page: no login. It can only see one calendar that is turned on, and one booking with its own link. */
  const open = async (r: FastifyRequest, find: string | { account: string }) => {
    const s = await site(r); if (s.kind !== 'agency' || s.agency.status !== 'Active') return fail(404, 'Not found');
    const acc = typeof find === 'string' ? (await tx({ scope: 'agency', agency: s.agency.id }, q => q.one('select c.account_id as id from calendars c where c.agency_id = $2 and c.slug = $1 and c.is_on and not c.services and c.deleted_at is null', [find.toLowerCase(), s.agency.id])))?.id : find.account;
    const a = acc && await tx({ scope: 'auth' }, q => q.one(`select id, name, timezone, profile from accounts where id = $1 and agency_id = $2 and status = 'Active'`, [acc, s.agency.id])); if (!a) return fail(404, 'Not found');
    return { agency: s.agency, account: a, at: { agency: s.agency.id, account: a.id as string }, scope: { scope: 'account', agency: s.agency.id, account: a.id } as Scope };
  };
  const bySlug = (q: Q, s: string) => q.one('select id from calendars where slug = $1 and account_id = app_account()', [s.toLowerCase()]).then(x => x ? calendar(q, x.id) : undefined).then(x => x || fail(404, 'This booking page is closed, or the address is wrong'));
  const S = '/api/public/book/:slug';
  app.get(S, async r => { const s = String((r.params as any).slug), o = await open(r, s); return await tx(o.scope, async q => { const c = await bySlug(q, s); return { wait: await waitLink(q, o.at, c.id), name: c.name, about: c.about, place: c.place || (c.video ? t(await tongue(q, r, c.lang), 'Video meeting') : null), minutes: c.minutes, lang: await tongue(q, r, c.lang), phone_needed: c.phone_needed, wa_ask: !!(c as any).wa_ask && !!await channel(q, 'whatsapp'), group: c.kind === 'group', business: o.account.name, phone: o.account.profile?.phone || null, timezone: o.account.timezone, people: (await q.all('select name from users where id = any($1::uuid[]) order by name', [c.people])).map(x => x.name), faces: await q.all(`select u.name, p.photo, coalesce(p.data->>'title', '') as title from users u left join pf_people p on p.user_id = u.id where u.id = any($1::uuid[]) order by u.name`, [c.people]), last: dayIn(new Date(Date.now() + c.ahead_days * 86400_000), o.account.timezone) } }) });
  /** Days are asked in the zone of the account, one more on each side, because the visitor may live elsewhere. */
  const range = (z: any) => { const f = date(z.from, 'from'), t = date(z.to, 'to'); if (!f || !t || t < f || +new Date(t) - +new Date(f) > 45 * 86400_000) return fail(400, 'Choose a day'); const by = (d: string, n: number) => new Date(+new Date(d) + n * 86400_000).toISOString().slice(0, 10); return [by(f, -1), by(t, 1)] as const };
  app.get(S + '/times', async r => { const s = String((r.params as any).slug), o = await open(r, s), [f, t] = range(r.query); return await tx(o.scope, async q => await slots(q, await bySlug(q, s), o.account.timezone, f, t, { rules: true })) });
  const free = async (q: Q, c: Calendar, z: string, v: unknown, except: string | null = null) => { const d = new Date(String(v)); if (isNaN(+d)) return fail(400, 'Choose a time', 'start'); const day = dayIn(d, z); return (await slots(q, c, z, day, day, { rules: true, except })).some(x => +x === +d) ? d : fail(409, 'This time was just taken. Choose another one.', 'start') };
  app.post(S, async r => {
    const s = String((r.params as any).slug), o = await open(r, s), b = r.body as any; await limit('book:' + r.ip, 12, 60); if (b?.website) return fail(400, 'This request was blocked'); // a field that people never see
    return await tx(o.scope, async q => {
      const c = await bySlug(q, s), name = text(b?.name, 'your name', 120, 1, 'name'), mail = email(b.email), phone = maybe(b.phone, 'phone', 40); if (c.phone_needed && (phone || '').replace(/\D/g, '').length < 6) fail(400, 'Enter your phone number', 'phone');
      const start = await free(q, c, o.account.timezone, b.start); let k = await q.one('select id, name, phone from contacts where lower(email) = $1 and deleted_at is null order by created_at limit 1', [mail]); const met = !!k;
      if (k && await q.one(`select 1 from appointments where contact_id = $1 and calendar_id = $2 and starts_at = $3 and status <> 'Cancelled'`, [k.id, c.id, start])) fail(409, 'You already have a booking at this time', 'start');
      // A visitor cannot change a contact that exists: what they typed is kept with the booking.
      const typed = k ? [name !== k.name && name, phone && phone !== k.phone && phone].filter(Boolean).join(', ') : ''; k ||= await q.one('insert into contacts (agency_id, account_id, name, email, phone, source) values ($1, $2, $3, $4, $5, $6) returning id, name', [o.at.agency, o.at.account, name, mail, phone, 'Booking page']);
      await known(q, b.visitor, k!.id); const a = await book(q, o.at, c, { start, contact: k, source: 'Booking page', guestNote: [typed, maybe(b.note, 'note', 2000)].filter(Boolean).join('\n') || null, lang: langOf(b.lang, c.lang), zone: b.zone ? zone(b.zone) : null, team: true }); await saw(q, o.at, k!.id, 'booking', b.page, b.ref); await came(q, o.at, r, { contact: k!.id }); if (b.wa_ok === true && phone && (c as any).wa_ask) await agreed(q, o.at, k!.id, phone, t(langOf(b.lang, c.lang), AGREE), b.page, r.ip); return { token: bookingToken(o.at, a.id, met ? name : null) };
    });
  });
  const G = '/api/public/booking/:token';
  const mineOnly = async (r: FastifyRequest) => { const t = readToken(String((r.params as any).token)); if (!t) return fail(404, 'This link does not work any more'); const o = await open(r, { account: t.c }); if (t.g !== o.at.agency) return fail(404, 'This link does not work any more'); return { ...o, id: t.a, typed: t.n } };
  const load = async (q: Q, i: string) => await details(q, i) || fail(404, 'This link does not work any more');
  app.get(G, async r => { const o = await mineOnly(r); return await tx(o.scope, async q => { const b = await load(q, o.id); return { starts_at: b.starts_at, ends_at: b.ends_at, status: b.status, calendar: b.calendar, place: b.place, video: b.status === 'Cancelled' ? null : b.video, thanks: b.thanks, people: b.people, name: o.typed || b.contact, business: b.business, phone: b.profile?.phone || null, timezone: b.timezone, zone: b.guest_zone, lang: b.lang, slug: b.open ? b.slug : null, mails: b.mails && canMail(), can: b.status === 'Confirmed' && +b.starts_at > Date.now() } }) });
  app.get(G + '/ics', async (r, p) => { const o = await mineOnly(r), b = await tx(o.scope, q => load(q, o.id)); return p.type('text/calendar; charset=utf-8').header('content-disposition', 'attachment; filename="booking.ics"').send(ics(b.business, [{ id: b.id, title: `${b.calendar}, ${b.business}`, starts: b.starts_at, ends: b.ends_at, place: b.video || b.place, cancelled: b.status === 'Cancelled' }])) });
  const change = async (r: FastifyRequest, f: (q: Q, o: Awaited<ReturnType<typeof mineOnly>>, a: any) => Promise<void>) => { const o = await mineOnly(r); await limit('booking:' + o.id, 20, 60); await tx(o.scope, async q => { const a = await q.one('select * from appointments where id = $1 for update', [o.id]); if (!a) return fail(404, 'This link does not work any more'); if (a.status !== 'Confirmed' || +a.starts_at < Date.now()) fail(409, 'This booking can no longer be changed'); await f(q, o, a) }); return {} };
  app.get(G + '/times', async r => { const o = await mineOnly(r), [f, t] = range(r.query); return await tx(o.scope, async q => { const b = await load(q, o.id), c = await calendar(q, b.calendar_id); return c ? await slots(q, { ...c, step: c.step, minutes: Math.round((+b.ends_at - +b.starts_at) / 60000) }, o.account.timezone, f, t, { rules: true, except: o.id }) : [] }) });
  app.post(G + '/cancel', r => change(r, async (q, o, a) => { await setStatus(q, o.at, a, 'Cancelled'); await tellTeam(q, o.at, a.id, 'cancelled') }));
  app.post(G + '/move', r => change(r, async (q, o, a) => { const c = await calendar(q, a.calendar_id) || fail(409, 'This booking can no longer be changed'); await move(q, o.at, a, await free(q, { ...c, minutes: Math.round((+a.ends_at - +a.starts_at) / 60000) }, o.account.timezone, (r.body as any)?.start, a.id)); await tellTeam(q, o.at, a.id, 'moved') }));
}
