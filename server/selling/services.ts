// Bookable services: what they take, who does them, what comes with them, and the public page /meet/<address>. The bookings are normal bookings of one calendar.
import { first as initial } from '../profile/base.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { need } from '../rooms/core.ts';
import { videoFor } from '../rooms/livekit.ts';
import { randomBytes } from 'node:crypto';
import { book, bookingToken, calendar, dayIn, setStatus, slots, tell, tellTeam, type Calendar } from '../calendar.ts';
import { at, crud, j, type Acc } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { esc } from '../draw.ts';
import { homeOf, type At } from '../fill.ts';
import { account, agencyHost, audit, email, Fail, fail, id, isId, limit, maybe, site, text } from '../http.ts';
import { urlFor } from '../config.ts';
import { AGREE, agreed } from '../meta/touch.ts';
import { notify } from '../notify.ts';
import { desks, waysFor } from '../pay/desk.ts';
import { makeOrder, payOrder, quote, show } from '../pay/money.ts';
import { draw } from '../draw.ts';
import { contactOf, date, PEOPLE } from '../routes/deals.ts';
import { channel } from '../talk.ts';
import { langOf, t } from '../words.ts';
import { day as dayText, frameOf, hidden, input, open, page, sums, wordsIn } from './page.ts';
import { local, roomClash, TAKEN } from './rooms.ts';
import { sure } from '../ends/day.ts';

type Addon = { id: string; name: string; minutes: number; price: number };
type Service = { id: string; name: string; category: string | null; about: string | null; minutes: number; price: number; currency: string; people: string[]; room_id: string | null; addons: Addon[]; package: boolean; items: string[]; pay_first: boolean };
const HERE = `(select coalesce(array_agg(distinct m.user_id), '{}') from memberships m where m.user_id = any(x.people))`, COLS = `x.id, x.name, x.category, x.about, x.minutes, x.price, x.currency, ${HERE} as people, x.room_id, x.addons, x.package, x.items, x.pay_first, x.is_on, x.video`;
const whole = (v: unknown, C: string, f: string) => { if (v === '' || v == null) return 0; const n = draw.mread(v, C); return n == null ? fail(400, 'Enter a price', f) : n };
const mins = (v: unknown, f: string, lo = 5) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= 1440 ? n : fail(400, 'Enter how long it takes, in minutes', f) };
const home = (q: Q) => q.one<{ id: string }>('select id from calendars where services and deleted_at is null and account_id = app_account()').then(x => x ? calendar(q, x.id) : undefined);
/** The services need opening hours, reminders and an address. They get a calendar of their own with the first service. */
async function calendarFor(q: Q, a: At, people: string[]) {
  await q.all('select pg_advisory_xact_lock(hashtext($1))', ['services' + a.account]); const c = await home(q); if (c) return void await q.all('update calendars set people = array(select distinct unnest(people || $2::uuid[])) where id = $1', [c.id, people]);
  const h = await homeOf(q, a), WEEK = Object.fromEntries([1, 2, 3, 4, 5].map(d => [d, [['09:00', '17:00']]])); await q.all(`insert into calendars (agency_id, account_id, name, slug, kind, people, minutes, step, hours, remind, lang, services) values ($1, $2, 'Services', $3, 'any', $4, 60, 15, $5, '{24}', $6, true)`, [a.agency, a.account, 'services-' + randomBytes(3).toString('hex'), people, j(WEEK), h.lang]);
}
/** What was chosen, one after another, with one person who can do all of it. */
type Cart = { list: Service[]; adds: { s: Service; a: Addon }[]; minutes: number; total: number; people: string[]; room: string | null; currency: string; pay: boolean };
async function cartOf(q: Q, ids: string[], adds: string[], all = false): Promise<Cart> {
  const want = [...new Set(ids.filter(isId))].slice(0, 10), l = await q.all<Service>(`select ${COLS} from services x where x.id = any($1::uuid[]) and x.deleted_at is null ${all ? '' : 'and x.is_on'}`, [want]); if (!want.length || l.length !== want.length) fail(400, 'Choose at least one service', 's');
  const list = want.map(i => l.find(x => x.id === i)!), more = list.flatMap(s => s.addons.filter(a => adds.includes(s.id + '.' + a.id)).map(a => ({ s, a }))), people = list[0]!.people.filter(p => list.every(s => s.people.includes(p))), rooms = [...new Set(list.map(s => s.room_id).filter(Boolean))];
  if (!people.length) fail(409, list.length > 1 ? 'Nobody does all of these. Book them one after another.' : 'Nobody does this service right now', 's'); if (rooms.length > 1) fail(409, 'These services need different rooms. Book them one after another.', 's'); if (new Set(list.map(s => s.currency)).size > 1) fail(409, 'These services have different currencies. Book them one after another.', 's');
  const minutes = list.reduce((n, s) => n + s.minutes, 0) + more.reduce((n, x) => n + x.a.minutes, 0); if (minutes > 1440) fail(409, 'This is too much for one booking', 's');
  return { list, adds: more, minutes, total: list.reduce((n, s) => n + s.price, 0) + more.reduce((n, x) => n + x.a.price, 0), people, room: rooms[0] || null, currency: list[0]!.currency, pay: list.some(s => s.pay_first) };
}
async function free(q: Q, c: Calendar, z: string, k: Cart, from: string, to: string, who: string | null, rules: boolean) {
  const l = await slots(q, { ...c, kind: 'any', minutes: k.minutes, people: k.people }, z, from, to, { rules, who }); if (!k.room || !l.length) return l;
  const taken = await q.all<{ a: Date; b: Date }>('select starts_at as a, ends_at as b from room_bookings where room_id = $1 and ends_at > $2 and starts_at < $3', [k.room, l[0], new Date(+l.at(-1)! + k.minutes * 60000)]); return l.filter(t => !taken.some(x => +x.a < +t + k.minutes * 60000 && +x.b > +t));
}
const itemsOf = (k: Cart) => [...k.list.map(s => ({ id: s.id, name: s.name, minutes: s.minutes, price: s.price })), ...k.adds.map(x => ({ id: x.a.id, name: x.a.name, minutes: x.a.minutes, price: x.a.price, of: x.s.id }))];
async function make(q: Q, a: At, c: Calendar, k: Cart, o: { start: Date; contact: { id: string; name: string }; who: string | null; source: string; note?: string | null; guest?: string | null; lang?: string; by?: string | null; tell: boolean; hold?: boolean }) {
  if (o.hold) await q.all(`select set_config('app.quiet', 'on', true)`); // a booking that is not paid yet is no news
  const b = await book(q, a, { ...c, kind: 'any', minutes: k.minutes, people: k.people }, { start: o.start, contact: o.contact, who: o.who, source: o.source, note: [k.list.map(s => s.name).concat(k.adds.map(x => '+ ' + x.a.name)).join(', '), o.note].filter(Boolean).join('\n'), guestNote: o.guest, lang: o.lang, by: o.by, tell: o.tell && !o.hold, team: !o.by && !o.hold });
  if (k.room) await q.all('insert into room_bookings (agency_id, account_id, room_id, title, starts_at, ends_at, user_id, appointment_id) values ($1, $2, $3, $4, $5, $6, $7, $8)', [a.agency, a.account, k.room, o.contact.name, o.start, new Date(+o.start + k.minutes * 60000), b.people[0], b.id]).catch(e => roomClash(e) ? fail(409, TAKEN, 'start') : Promise.reject(e));
  await q.all(`insert into service_bookings (agency_id, account_id, appointment_id, contact_id, items, people, room_id, total, currency, hold_until) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, case when $10 then now() + interval '40 minutes' end)`, [a.agency, a.account, b.id, o.contact.id, j(itemsOf(k)), k.people, k.room, k.total, k.currency, !!o.hold]); return b;
}
const many = (v: unknown) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(x => String(x).trim()).filter(Boolean).slice(0, 60);
/** An old address of the plain booking page leads to the page with the services. */
export async function servicesAt(r: FastifyRequest) { const g = (r.params as any).slug; if (!g || !/^[a-z0-9-]{1,80}$/i.test(g)) return null; const s = await site(r); if (s.kind !== 'agency') return null; return await tx({ scope: 'agency', agency: s.agency.id }, q => q.one('select 1 from calendars where slug = $1 and agency_id = $2 and services and deleted_at is null', [g.toLowerCase(), s.agency.id])) ? '/meet/' + g : null }

export async function services(app: FastifyInstance) {
  const B = '/api/accounts/:acc/services', linkOf = (c: Acc, x: Calendar | undefined) => x ? { id: x.id, on: x.is_on, url: `${urlFor(agencyHost(c.agency))}/meet/${x.slug}` } : null;
  crud(app, { path: 'services', table: 'services', what: 'a service', own: 'all', need: 'admin', soft: true, where: 'x.deleted_at is null', order: 'x.category nulls last, lower(x.name)', search: ['x.name', 'x.category'], filter: { category: 'x.category = ?' }, max: 1000, select: COLS + ', r.name as room', join: 'left join rooms r on r.id = x.room_id',
    read: async (b, q, c) => {
      const C = (await homeOf(q, at(c))).profile.currency || 'USD', people = (await q.all('select distinct user_id from memberships where user_id = any($1::uuid[])', [(Array.isArray(b.people) ? b.people : []).filter(isId)])).map(x => x.user_id as string); if (!people.length) fail(400, 'Choose at least one person', 'people');
      const items = b.package ? (await q.all('select id, minutes from services where id = any($1::uuid[]) and deleted_at is null and not package', [(Array.isArray(b.items) ? b.items : []).filter(isId)])) : []; if (b.package && items.length < 2) fail(400, 'A package needs at least two services', 'items');
      const addons = (Array.isArray(b.addons) ? b.addons : []).slice(0, 20).map((x: any, i: number) => ({ id: /^(?!undefined|null)[a-z0-9]{4,12}$/.test(x.id) ? x.id : randomBytes(4).toString('hex'), name: text(x.name, 'a name for the add-on', 120, 1, 'addon' + i), minutes: x.minutes === '' || x.minutes == null ? 0 : mins(x.minutes, 'addon' + i, 0), price: whole(x.price, C, 'addon' + i) }));
      const room = b.room_id ? isId(b.room_id) && (await q.one('select id from rooms where id = $1 and deleted_at is null', [b.room_id]))?.id || fail(400, 'Choose a room', 'room_id') : null, price = whole(b.price, C, 'price'); if (b.pay_first && !price) fail(400, 'Enter a price first', 'price');
      await calendarFor(q, at(c), people); return { name: text(b.name, 'name', 120), category: maybe(b.category, 'category', 60), about: maybe(b.about, 'about', 1000), minutes: b.package && (b.minutes === '' || b.minutes == null) ? Math.min(1440, items.reduce((n, x) => n + x.minutes, 0)) : mins(b.minutes, 'minutes'), price, currency: C, people, room_id: room, addons: j(addons), package: !!b.package, items: j(items.map(x => x.id)), pay_first: !!b.pay_first, is_on: b.is_on !== false, video: !!b.video && !!need(await videoFor(at(c))) };
    },
    extra: async (q, c) => ({ team: await q.all(PEOPLE), rooms: await q.all('select id, name from rooms where deleted_at is null order by name'), calendar: linkOf(c, await home(q)), pay: !!(await desks(q)).length, currency: (await homeOf(q, at(c))).profile.currency || 'USD', categories: (await q.all('select distinct category as c from services where deleted_at is null and category is not null order by 1')).map(x => x.c), single: await q.all('select id, name, minutes from services where deleted_at is null and not package order by name') }) });
  /* The team books for a customer */
  app.get(B + '/times', async r => { const c = await account(r), z = r.query as any, d = date(z.day, 'day') || fail(400, 'Choose a day', 'day'); return await tx(c.scope, async q => { const cal = await home(q) || fail(409, 'Add a service first'), k = await cartOf(q, many(z.s), many(z.a), true), l = await free(q, cal, c.account.timezone, k, d, d, c.onlyMine ? c.me.id : isId(z.who) ? z.who : null, false); return { minutes: k.minutes, total: k.total, currency: k.currency, people: k.people, times: l.map(x => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: c.account.timezone }).format(x)) } }) });
  app.post(B + '/book', async r => {
    const c = await account(r), b = r.body as any; return await tx(c.scope, async q => {
      const cal = await home(q) || fail(409, 'Add a service first'), k = await cartOf(q, many(b?.s), many(b.a), true), contact = await contactOf(q, c, b.contact_id) || fail(400, 'Choose a contact from the list', 'contact_id'), start = await local(q, b.day, b.time, c.account.timezone); if (+start < Date.now()) fail(400, 'This time is already over', 'time'); await sure(q, c, b, { starts: start, who: c.onlyMine ? [c.me.id] : isId(b.user_id) ? [b.user_id] : k.people, any: !c.onlyMine && !isId(b.user_id) });
      const x = await make(q, at(c), cal, k, { start, contact, who: c.onlyMine ? c.me.id : isId(b.user_id) ? b.user_id : null, source: 'By hand', note: maybe(b.note, 'note', 2000), by: c.me.id, tell: !!b.tell }); await audit(q, r, c.me, 'Booked a service', contact.name, at(c)); return { id: x.id };
    });
  });

  /* The public page: choose, see the free times, say who you are. Every step is a normal page, so it works everywhere. */
  const P = '/meet/:slug', enter = (r: FastifyRequest) => open(r, 'calendars', 'services and is_on and deleted_at is null');
  const chosen = (z: any) => ({ s: many(z.s), a: many(z.a), who: isId(z.who) ? z.who as string : '' });
  app.get(P, (r, p) => page(p, async () => {
    const o = await enter(r), z = r.query as any, at0 = chosen(z); return await tx(o.scope, async q => {
      const L = await frameOf(q, o.at), c = (await calendar(q, o.id))!, w = wordsIn(L.lang), T = L.h.timezone, base = `/meet/${c.slug}`, money = (n: number, C: string) => n ? show(n, C, L.lang) : w('Free'), mm = (n: number) => `${n} ${w('min')}`; let k: Cart | null = null, bad = '';
      if (at0.s.length) try { k = await cartOf(q, at0.s, at0.a) } catch (e) { if (!(e instanceof Fail)) throw e; bad = e.message }
      if (!k) {
        const l = await q.all<Service & { is_on: boolean }>(`select ${COLS} from services x where x.deleted_at is null and x.is_on order by x.category nulls last, x.package, lower(x.name)`), names = new Map(l.map(x => [x.id, x.name])), cats = [...new Set(l.map(x => x.category || ''))]; if (!l.length) return L.draw(w('Book an appointment'), `<h1>${esc(w('Book an appointment'))}</h1><p class="t">${esc(w('Nothing can be booked here right now.'))}</p>`);
        return L.draw(w('Book an appointment'), `<h1>${esc(w('Book an appointment'))}</h1>${c.about ? `<p class="t">${esc(c.about)}</p>` : ''}<form method="get" action="${base}" class="pay sl">${bad ? `<p class="bad" role="alert">${esc(w(bad))}</p>` : ''}${cats.map(g => `<fieldset><legend>${esc(g || w('Services'))}</legend>${l.filter(x => (x.category || '') === g).map(s => `<div class="sv"><label><input type="checkbox" name="s" value="${s.id}"${at0.s.includes(s.id) ? ' checked' : ''}><span><b>${esc(s.name)}</b><small>${esc([mm(s.minutes), s.about].filter(Boolean).join(' · '))}</small>${s.package ? `<small>${esc(s.items.map(i => names.get(i)).filter(Boolean).join(', '))}</small>` : ''}</span><strong>${esc(money(s.price, s.currency))}</strong></label>${s.addons.map(a => `<label class="ad"><input type="checkbox" name="a" value="${s.id}.${a.id}"${at0.a.includes(s.id + '.' + a.id) ? ' checked' : ''}><span>${esc(a.name)}${a.minutes ? `<small>+ ${esc(mm(a.minutes))}</small>` : ''}</span><strong>+ ${esc(money(a.price, s.currency))}</strong></label>`).join('')}</div>`).join('')}</fieldset>`).join('')}<button class="go">${esc(w('See free times'))}</button></form>`);
      }
      const who = k.people.includes(at0.who) ? at0.who : '', team = await q.all('select u.id, u.name, p.photo from users u left join pf_people p on p.user_id = u.id where u.id = any($1::uuid[]) order by u.name', [k.people]), keep = (more: object) => `${base}?${new URLSearchParams({ s: at0.s.join(','), a: at0.a.join(','), who, ...more } as any)}`, what = `<ul class="pick">${itemsOf(k).map(i => `<li><span>${esc(i.name)}</span><span>${esc(i.minutes ? mm(i.minutes) : '')}</span><b>${esc(money(i.price, k!.currency))}</b></li>`).join('')}</ul>`;
      const start = z.t ? new Date(String(z.t)) : null;
      if (start && !isNaN(+start)) {
        const Q0 = await quote(q, { items: itemsOf(k).map(i => ({ name: i.name, qty: 1, price: i.price, taxed: true })), currency: k.currency }), ways = waysFor(await desks(q), k.currency), pays = k.pay && k.total > 0 && ways.length > 0;
        return L.draw(w('Your details'), `<h1>${esc(w('Your details'))}</h1><p class="t"><b>${esc(new Intl.DateTimeFormat(L.locale, { dateStyle: 'full', timeStyle: 'short', timeZone: T }).format(start))}</b></p>${what}${k.total ? sums(L, k.currency, Q0) : ''}<form data-api="/api/public/meet/${c.slug}" class="pay" novalidate>${hidden({ s: at0.s.join(','), a: at0.a.join(','), who, start: start.toISOString() })}${input(w('Name'), 'name', { need: true, auto: 'name' })}${input(w('Email'), 'email', { type: 'email', need: true, auto: 'email' })}${input(w('Phone'), 'phone', { type: 'tel', auto: 'tel', need: c.phone_needed })}${(c as any).wa_ask && await channel(q, 'whatsapp') ? `<label style="display:flex;gap:10px;align-items:start;margin:0 0 16px"><input type="checkbox" name="wa_ok" value="1" style="width:22px;height:22px;min-height:0;flex:none;margin:2px 0 0;accent-color:#2f5bff"><span>${esc(w(AGREE))}</span></label>` : ''}${input(w('Anything we should know?'), 'note', { area: true })}<input type="text" name="website" class="hp" tabindex="-1" autocomplete="off" aria-hidden="true">${pays ? L.ways(ways) : ''}<p class="bad" role="alert" hidden></p><button class="go">${esc(w(pays ? 'Pay and book' : 'Book now'))}</button></form><p><a href="${esc(keep({ day: dayIn(start, T) }))}">${esc(w('Choose another time'))}</a></p>`);
      }
      const today = dayIn(new Date(), T), first = date(z.day, 'day') && z.day > today ? z.day as string : today, add = (d: string, n: number) => new Date(+new Date(d) + n * 86400_000).toISOString().slice(0, 10); let from = first, l = await free(q, c, T, k, from, add(from, 6), who || null, true); if (!l.length && !z.day) { const far = await free(q, c, T, k, from, add(from, 60), who || null, true); if (far[0]) { from = dayIn(far[0], T); l = far.filter(x => dayIn(x, T) <= add(from, 6)) } }
      const days = new Map<string, Date[]>(); for (const x of l) { const d = dayIn(x, T); days.set(d, [...days.get(d) || [], x]) }
      return L.draw(w('Choose a time'), `<h1>${esc(w('Choose a time'))}</h1>${what}<form method="get" action="${base}" class="pay who">${hidden({ s: at0.s.join(','), a: at0.a.join(','), day: from })}${team.length < 13 && team.some(u => u.photo) ? `<fieldset class="ppl"><legend>${esc(w('With'))}</legend>${[{ id: '', name: w('Anybody'), photo: '' }, ...team].map(u => `<label><input type="radio" name="who" value="${u.id}"${u.id === who ? ' checked' : ''}>${u.photo ? `<img src="/pf/${u.photo}" alt="" width="40" height="40">` : u.id ? `<i aria-hidden="true">${esc(initial(u.name))}</i>` : ''}<span>${esc(u.name)}</span></label>`).join('')}</fieldset>` : `<label class="f"><span>${esc(w('With'))}</span><select name="who"><option value="">${esc(w('Anybody'))}</option>${team.map(u => `<option value="${u.id}"${u.id === who ? ' selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>`}<button class="go soft">${esc(w('Show'))}</button></form><nav class="wk">${from > today ? `<a href="${esc(keep({ day: add(from, -7) < today ? today : add(from, -7) }))}">${esc(w('Earlier days'))}</a>` : '<span></span>'}<a href="${esc(keep({ day: add(from, 7) }))}">${esc(w('Later days'))}</a></nav>${days.size ? [...days].map(([d, t]) => `<section class="dy"><h2>${esc(dayText(d, L.locale))}</h2><div>${t.map(x => `<a class="tm" href="${esc(keep({ t: x.toISOString() }))}">${esc(new Intl.DateTimeFormat(L.locale, { hour: '2-digit', minute: '2-digit', timeZone: T }).format(x))}</a>`).join('')}</div></section>`).join('') : `<p class="t">${esc(w('There are no free times in these days. Look at later days.'))}</p>`}<p class="t">${esc(w('Time zone'))}: ${esc(T)}</p><p><a href="${base}">${esc(w('Choose other services'))}</a></p>`);
    });
  }));
  app.post('/api/public/meet/:slug', async r => {
    const o = await enter(r), b = r.body as any, z = chosen(b || {}); await limit('book:' + r.ip, 12, 60); if (b?.website) return fail(400, 'This request was blocked');
    const x = await tx(o.scope, async q => {
      const L = await frameOf(q, o.at), c = (await calendar(q, o.id))!, k = await cartOf(q, z.s, z.a), name = text(b?.name, 'your name', 120, 1, 'name'), mail = email(b.email), phone = maybe(b.phone, 'phone', 40), d = new Date(String(b.start)), T = L.h.timezone; if (c.phone_needed && (phone || '').replace(/\D/g, '').length < 6) fail(400, 'Enter your phone number', 'phone'); if (isNaN(+d)) fail(400, 'Choose a time', 'start');
      const who = k.people.includes(z.who) ? z.who : null, day = dayIn(d, T); if (!(await free(q, c, T, k, day, day, who, true)).some(t => +t === +d)) fail(409, 'This time was just taken. Choose another one.', 'start');
      let p = await q.one('select id, name, phone from contacts where lower(email) = $1 and deleted_at is null order by created_at limit 1', [mail]); const met = !!p, typed = p ? [name !== p.name && name, phone && phone !== p.phone && phone].filter(Boolean).join(', ') : ''; p ||= await q.one('insert into contacts (agency_id, account_id, name, email, phone, source) values ($1, $2, $3, $4, $5, $6) returning id, name', [o.at.agency, o.at.account, name, mail, phone, 'Booking page']);
      if ((b.wa_ok === true || b.wa_ok === '1') && phone && (c as any).wa_ask) await agreed(q, o.at, p!.id, phone, t(L.lang, AGREE), b.page || `/book/${c.slug}`, r.ip);
      const hold = k.pay && k.total > 0 && waysFor(await desks(q), k.currency).length > 0, a = await make(q, o.at, c, k, { start: d, contact: p as any, who, source: 'Booking page', guest: [typed, maybe(b.note, 'note', 2000)].filter(Boolean).join('\n') || null, lang: langOf(b.lang, L.lang), tell: true, hold }), link = `${L.h.base}/booking/${bookingToken(o.at, a.id, met ? name : null)}`; if (!hold) return { url: link };
      const m = await makeOrder(q, o.at, { items: itemsOf(k).map(i => ({ name: i.name, qty: 1, price: i.price, taxed: true })), currency: k.currency, contact: p!.id, source: 'Booking page' }); await q.all('update service_bookings set order_id = $2 where appointment_id = $1', [a.id, m.order.id]); return { L, m, mail, c };
    });
    if ('url' in x) return { url: x.url }; return { url: await payOrder(o.at, x.L!.h, x.m!.order, x.m!.s, { provider: b.provider, email: x.mail, lang: x.L!.lang, cancel: `${x.L!.h.base}/meet/${x.c!.slug}` }) };
  });
}
/** Bookings that wait for their payment: paid, or free again after a while. */
export async function paidOrFree() {
  const l = await tx({ scope: 'system' }, q => q.all(`select b.id, b.agency_id, b.account_id from service_bookings b left join orders o on o.id = b.order_id where b.hold_until is not null and (o.status = 'Paid' or b.hold_until <= now()) limit 100`));
  for (const x of l) await tx({ scope: 'account', agency: x.agency_id, account: x.account_id }, async q => {
    const a = { agency: x.agency_id, account: x.account_id }, b = await q.one('select b.*, o.status as paid from service_bookings b left join orders o on o.id = b.order_id where b.id = $1 and b.hold_until is not null for update of b', [x.id]); if (!b) return; const p = await q.one('select * from appointments where id = $1 for update', [b.appointment_id]); if (!p) return;
    if (b.paid !== 'Paid') { await setStatus(q, a, p as any, 'Cancelled', false); return void await q.all(`update service_bookings set hold_until = 'infinity' where id = $1`, [b.id]) } // whoever pays later is still noticed
    await q.all('update service_bookings set hold_until = null where id = $1', [b.id]); const c = await calendar(q, p.calendar_id);
    if (p.status === 'Cancelled') { await q.all('savepoint again'); try { await setStatus(q, a, p as any, 'Confirmed', false) } catch (e) { await q.all('rollback to savepoint again'); return void await notify(q, a, { kind: 'booking', title: 'Somebody paid for a time that is gone', text: p.title, go: 'appointments', contact: p.contact_id }) } }
    if (c) await tell(q, a, p.id, 'booked', c); await tellTeam(q, a, p.id); await q.all(`select emit($1, $2, 'booked', $3, $4)`, [a.agency, a.account, p.contact_id, { appointment: p.id, calendar: p.calendar_id, status: 'Confirmed' }]);
  }).catch(e => console.error('paid booking:', e.message));
}
