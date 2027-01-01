// The profile of a person: photo, details, working hours and state, the signature under emails, the public card, and the own look of the program.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { baseHost, urlFor } from '../config.ts';
import { tx, type Q } from '../db.ts';
import { esc } from '../draw.ts';
import { agencyHost, account, agency, audit, fail, isId, limit, me, oneOf, site, zone, email as mailAddress } from '../http.ts';
import { langIn } from '../agencies/base.ts';
import { html, missing, placeOf } from '../routes/public.ts';
import { qr, vcard } from '../sites/qr.ts';
import { t } from '../words.ts';
import { first, keep, line, linkRow, readLinks, readWeek, sheet, slugIn, slugOf, tel, text, web, weekLines } from './base.ts';

export type Person = { id: string; name: string; email: string; data: any; photo: string | null; cover: string | null; card_slug: string | null; card_on: boolean };
/** Only colours on which white text, and which on white, can be read by everybody. */
export const ACCENTS = ['#2f5bff', '#1f4fd1', '#0b63ce', '#6d3fd4', '#a3288f', '#b3261e', '#a34700', '#3a4256'];
const READ = `select u.id, u.name, u.email, u.is_platform, coalesce(p.data, '{}') as data, coalesce(p.look, '{}') as look, p.photo, p.cover, p.card_slug, coalesce(p.card_on, false) as card_on from users u left join pf_people p on p.user_id = u.id`;
export const personOf = (q: Q, id: string) => q.one<Person>(`${READ} where u.id = $1`, [id]);
/** Busy and away end by themselves at the time that was given. */
export const stateOf = (d: any) => { const s = d?.state; return !s?.kind || s.kind === 'available' || (s.until && +new Date(s.until) < Date.now()) ? { kind: 'available' } : { kind: s.kind as string, until: s.until || null, text: s.text || '' } };

function readState(s: any) {
  const kind = oneOf(s.kind || 'available', ['available', 'busy', 'away'] as const, 'a state'); let until = null; if (kind !== 'available' && s.until) { const d = new Date(s.until); if (isNaN(+d) || +d < Date.now() - 60_000) fail(400, 'Choose a time that is still to come', 'until'); until = d.toISOString() }
  return { kind, until, text: kind === 'available' ? '' : line(s.text, 'statetext', 200) };
}
function readData(b: any, old: any) {
  return { ...old, title: line(b.title, 'title', 80), phone: line(b.phone, 'phone', 40), bio: line(b.bio, 'bio', 600), pronouns: line(b.pronouns, 'pronouns', 40), langs: (Array.isArray(b.langs) ? b.langs : []).map((x: unknown) => String(x).trim().slice(0, 40)).filter(Boolean).slice(0, 12), timezone: b.timezone ? zone(b.timezone) : '', week: readWeek(b.week), state: readState(b.state || {}), links: readLinks(b.links), booking: b.booking?.url ? { url: web(b.booking.url, 'bookurl') } : isId(b.booking?.cal) ? { cal: b.booking.cal } : null };
}
const readSign = (b: any) => ({ on: !!b.on, made: !!b.made, look: ['plain', 'photo', 'line'].includes(b.look) ? b.look as string : 'photo', bye: line(b.bye, 'bye', 120), more: line(b.more, 'more', 600), show: Object.fromEntries(['title', 'phone', 'email', 'business', 'website', 'links', 'booking'].map(k => [k, b.show?.[k] !== false])) as Record<string, boolean>, color: ACCENTS.includes(b.color) ? b.color as string : '' });
const readCard = (b: any) => ({ show: Object.fromEntries(['phone', 'email', 'bio', 'hours', 'links', 'booking', 'state'].map(k => [k, b.show?.[k] !== false])), account: isId(b.account) ? b.account : null, mail: b.mail ? mailAddress(b.mail, 'mail') : '', index: !!b.index, color: ACCENTS.includes(b.color) ? b.color : '' });
const PLACE = /^[a-z][a-z0-9-]{1,40}$/, ids = (v: unknown, max = 80) => [...new Set((Array.isArray(v) ? v : []).map(String).filter(x => PLACE.test(x)))].slice(0, max);
/** What was not sent stays as it is, so that the menu can save its pins alone. */
function readLook(b: any, old: any) {
  const n = { ...old }, pick = (k: string, l: readonly string[]) => { if (b[k] !== undefined) n[k] = l.includes(b[k]) ? b[k] : '' };
  pick('theme', ['light', 'dark']); pick('accent', ACCENTS); pick('size', ['large', 'larger']); pick('room', ['compact', 'roomy']); pick('date', ['dmy', 'mdy', 'ymd']); pick('time', ['12', '24']); pick('cal', ['own']); pick('num', ['en-US', 'de-DE', 'fr-FR', 'en-IN']); if (b.pins !== undefined) n.pins = ids(b.pins); if (b.hello !== undefined) n.hello = ['sub', 'agency', 'platform'].filter(x => Array.isArray(b.hello) && b.hello.includes(x));
  for (const k of ['start', 'menu'] as const) if (b[k] && typeof b[k] === 'object') { n[k] = { ...old?.[k] }; for (const lv of ['sub', 'agency', 'platform']) if (b[k][lv] !== undefined) n[k][lv] = k === 'start' ? (PLACE.test(b[k][lv] || '') ? b[k][lv] : '') : { order: ids(b[k][lv]?.order), hide: ids(b[k][lv]?.hide) } } return n;
}
const LK: Record<string, string> = { away: 'Away', busy: 'Busy' };

/** The booking page that a person chose: a calendar of their team, or a page somewhere else. */
export const bookingOf = async (q: Q, base: string, d: any, who?: string, agency?: string | null) => d?.booking?.url ? d.booking.url as string : isId(d?.booking?.cal) ? (x => x ? `${base}/book/${x.slug}` : '')(await q.one('select slug from calendars where id = $1 and is_on and deleted_at is null and ($2::uuid is null or $2 = any(people) and agency_id = $3)', [d.booking.cal, who || null, agency ?? null])) : '';

/* The signature. Tables and inline styles, because mail programs know nothing else. */
export function sign(p: Person, o: { base: string; business: string; website: string; booking: string; lang: string; color: string }): { text: string; html: string } | null {
  const s = p.data.sign, d = p.data; if (!s?.on) return null; const show = (k: string) => s.show?.[k] !== false, c = s.color || o.color, w = (x: string) => t(o.lang, x), pic = s.look === 'photo' && p.photo ? `${o.base}/pf/${p.photo}` : '', site = o.website.replace(/^https?:\/\/(www\.)?|\/$/g, ''), a = (h: string, x: string) => `<a href="${esc(h)}" style="color:${c};text-decoration:none">${esc(x)}</a>`;
  const rows = [show('title') && (d.title || (show('business') && o.business)) && `<span style="color:#585e74">${esc([d.title, show('business') && o.business].filter(Boolean).join(', '))}</span>`, [show('phone') && d.phone && a(tel(d.phone), d.phone), show('email') && a('mailto:' + p.email, p.email)].filter(Boolean).join(' &nbsp; '), [show('website') && site && a(/^https?:/.test(o.website) ? o.website : 'https://' + o.website, site), show('booking') && o.booking && a(o.booking, w('Book a time'))].filter(Boolean).join(' &nbsp; '), show('links') && (d.links || []).map((x: any) => a(x.url, x.net === 'other' || x.net === 'website' ? new URL(x.url).hostname.replace(/^www\./, '') : x.net === 'x' ? 'X' : x.net[0].toUpperCase() + x.net.slice(1))).join(' &nbsp; ')].filter(Boolean);
  const name = `<b style="font-size:16px">${esc(p.name)}</b>${d.pronouns ? ` <span style="color:#585e74;font-size:13px">(${esc(d.pronouns)})</span>` : ''}`, body = `<div style="font-size:14px;line-height:1.55">${[name, ...rows].join('<br>')}</div>`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#161a2b;margin-top:22px">${s.bye ? `<div style="margin-bottom:14px">${esc(s.bye)}</div>` : ''}<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${pic ? `<td style="padding:0 16px 0 0;vertical-align:top"><img src="${esc(pic)}" width="72" height="72" alt="${esc(p.name)}" style="display:block;width:72px;height:72px;border-radius:36px"></td>` : ''}<td style="vertical-align:top;${s.look === 'plain' ? '' : `border-left:3px solid ${c};padding:0 0 0 16px`}">${body}</td></tr></table>${s.more ? `<div style="margin-top:14px;font-size:12px;color:#585e74">${esc(s.more).replace(/\r?\n/g, '<br>')}</div>` : ''}</div>`;
  const text = [s.bye, '', p.name + (d.pronouns ? ` (${d.pronouns})` : ''), [show('title') && d.title, show('business') && o.business].filter(Boolean).join(', '), [show('phone') && d.phone, show('email') && p.email].filter(Boolean).join('  '), show('website') && site, show('booking') && o.booking && `${w('Book a time')}: ${o.booking}`, ...(show('links') ? (d.links || []).map((x: any) => x.url) : []), s.more && '\n' + s.more].filter((x, i) => x || (i === 1 && s.bye)).join('\n'); return { text, html };
}
/** For an email that a person of the team writes by hand. made: the program wrote it and the person pressed Send, like an invoice; that is a choice of its own. q stands inside the account. */
export async function signOf(q: Q, user: string | null, h: { base: string; name: string; lang: string; profile: any; look?: { c: string } | null }, made = false) { if (!user) return null; const p = await personOf(q, user); if (!p?.data.sign?.on || (made && !p.data.sign.made)) return null; return sign(p, { base: h.base, business: h.name, website: h.profile.website || '', booking: await bookingOf(q, h.base, p.data), lang: h.lang, color: h.look?.c || '#2f5bff' }) }

/* The public card */
type Card = { p: Person; base: string; url: string; lang: string; org: { name: string; website: string; phone: string; address: string; logo?: string; color: string }; booking: string };
const orgOf = async (q: Q, a: any, acc: string | null) => { if (acc) { const x = await q.one('select name, profile from accounts where id = $1', [acc]); if (x) return { name: x.name, website: x.profile?.website || '', phone: x.profile?.phone || '', address: [x.profile?.address, x.profile?.city].filter(Boolean).join(', '), color: '' } } const c = a ? (await q.one(`select value from agency_opts where agency_id = $1 and key = 'company'`, [a.id]))?.value || {} : {}; return { name: a?.name || '', website: '', phone: c.phone || '', address: c.address || '', color: a?.brand?.color || '' } };
export function cardPage(c: Card, preview = false) {
  const { p, lang } = c, d = p.data, s = d.card || {}, w = (x: string) => t(lang, x), show = (k: string) => s.show?.[k] !== false, mail = s.mail || p.email, st = stateOf(d) as any, color = s.color || c.org.color || '#2f5bff', week = show('hours') ? weekLines(d.week, lang) : [];
  const until = st.until ? new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: d.timezone || 'UTC' }).format(new Date(st.until)) : '';
  return sheet({ lang, title: `${p.name}${c.org.name ? ` · ${c.org.name}` : ''}`, about: [d.title, c.org.name].filter(Boolean).join(', '), image: p.photo ? `${c.base}/pf/${p.photo}` : undefined, index: !preview && !!s.index, color, url: c.url, card: true,
    ld: preview ? undefined : { '@context': 'https://schema.org', '@type': 'Person', name: p.name, url: c.url, ...(d.title ? { jobTitle: d.title } : {}), ...(c.org.name ? { worksFor: { '@type': 'Organization', name: c.org.name } } : {}), ...(p.photo ? { image: `${c.base}/pf/${p.photo}` } : {}), ...(show('links') && d.links?.length ? { sameAs: d.links.map((x: any) => x.url) } : {}) },
    body: `<div class="cover ${p.cover ? '' : 'none'}"${p.cover ? ` style="background-image:url(/pf/${p.cover})"` : ''}></div><main class="pw card"><div class="top"><div class="logo round">${p.photo ? `<img src="/pf/${p.photo}" alt="${esc(p.name)}">` : esc(first(p.name))}</div><div><h1>${esc(p.name)}</h1>${d.pronouns ? `<span class="mut sm">${esc(d.pronouns)}</span>` : ''}<p class="lead">${esc([d.title, c.org.name].filter(Boolean).join(', '))}</p>${show('state') && st.kind !== 'available' ? `<p class="mut sm" style="margin:6px 0 0">${esc(w(LK[st.kind]!))}${until ? ` · ${esc(w('until'))} ${esc(until)}` : ''}${st.text ? `<br>${esc(st.text)}` : ''}</p>` : ''}</div></div>
<div class="acts"><a class="b p" href="${esc(c.url)}/contact.vcf">${esc(w('Save the contact'))}</a>${show('booking') && c.booking ? `<a class="b" href="${esc(c.booking)}">${esc(w('Book a time'))}</a>` : ''}${show('phone') && d.phone ? `<a class="b" href="${esc(tel(d.phone))}">${esc(w('Call'))}</a>` : ''}${show('email') ? `<a class="b" href="mailto:${esc(mail)}">${esc(w('Write an email'))}</a>` : ''}</div>
${show('bio') && d.bio ? `<section><p class="pre" style="margin:0">${esc(d.bio)}</p></section>` : ''}<section><h2>${esc(w('Contact'))}</h2><dl>${[[w('Phone'), show('phone') && d.phone && `<a href="${esc(tel(d.phone))}"><bdi dir="ltr">${esc(d.phone)}</bdi></a>`], [w('Email'), show('email') && `<a href="mailto:${esc(mail)}">${esc(mail)}</a>`], [w('Website'), c.org.website && `<a href="${esc(/^https?:/.test(c.org.website) ? c.org.website : 'https://' + c.org.website)}">${esc(c.org.website.replace(/^https?:\/\/|\/$/g, ''))}</a>`], [w('Address'), c.org.address && esc(c.org.address)], [w('Languages'), d.langs?.length && esc(d.langs.join(', '))], ...week.map(x => [x[0], esc(x[1])]), ...(week.length && d.timezone ? [[w('Time zone'), esc(d.timezone.replaceAll('_', ' '))]] : [])].filter(x => x[1]).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>${show('links') && d.links?.length ? `<div style="margin-top:20px">${linkRow(d.links, lang)}</div>` : ''}</section><section class="qr"><h2>${esc(w('Scan to open this card'))}</h2>${qr.qrSVG(c.url, { px: 168 })}</section></main>` });
}
/** The people of a business as the program shows them: photo, job and whether they are there. */
const FACES = `select u.id, u.name, p.photo, coalesce(p.data->>'title', '') as title, p.data->'state' as state from users u left join pf_people p on p.user_id = u.id where exists (select 1 from memberships m where m.user_id = u.id) order by u.name limit 2000`;
const faces = async (q: Q) => (await q.all(FACES)).map(x => ({ id: x.id, name: x.name, photo: x.photo, title: x.title, state: stateOf({ state: x.state }) }));

export default async function (app: FastifyInstance) {
  const auth = { scope: 'auth' } as const, sys = { scope: 'system' } as const, row = (q: Q, id: string) => q.all('insert into pf_people (user_id) values ($1) on conflict do nothing', [id]);
  const where = async (r: FastifyRequest) => { const s = await site(r); return s.kind === 'platform' ? { base: urlFor(baseHost), agency: null as any } : { base: urlFor(agencyHost(s.agency)), agency: s.agency } };
  const accounts = (q: Q, m: { id: string }, ag: any) => ag ? q.all(`select a.id, a.name from accounts a where a.agency_id = $2 and (exists (select 1 from memberships m where m.user_id = $1 and m.account_id = a.id) or exists (select 1 from memberships m where m.user_id = $1 and m.agency_id = $2 and m.account_id is null and m.role <> 'staff')) order by lower(a.name) limit 500`, [m.id, ag.id]) : Promise.resolve([] as any[]);
  const cals = (q: Q, m: { id: string }, ag: any) => ag ? q.all(`select c.id, c.name, a.name as account from calendars c join accounts a on a.id = c.account_id where c.agency_id = $2 and $1 = any(c.people) and c.is_on and c.deleted_at is null order by lower(a.name), lower(c.name) limit 100`, [m.id, ag.id]) : Promise.resolve([] as any[]);
  app.get('/api/me/profile', async r => { const m = await me(r), { base, agency } = await where(r); return await tx(sys, async q => { const p = (await personOf(q, m.id))!; return { ...p, base, accents: ACCENTS, accounts: await accounts(q, m, agency), calendars: await cals(q, m, agency), org: agency?.name || '' } }) });
  /** One part of the profile at a time: about, sign, card or look. */
  app.put('/api/me/profile', async r => {
    const m = await me(r), b = r.body as any, part = oneOf(b?.part, ['about', 'state', 'sign', 'card', 'look'] as const, 'a part'); 
    return await tx(auth, async q => {
      await row(q, m.id); const p = (await q.one<any>(`select * from pf_people where user_id = $1 for update`, [m.id]))!, save = (data: any) => q.all('update pf_people set data = $2, updated_at = now() where user_id = $1', [m.id, data]);
      if (part === 'about') { const name = text(b.name, 'your name', 200, 1, 'name'), d = readData(b, p.data); if (d.booking?.cal) await cal(q, m.id, d.booking.cal); await q.all('update users set name = $2 where id = $1', [m.id, name]); await save(d) }
      else if (part === 'state') await save({ ...p.data, state: readState(b) });
      else if (part === 'sign') await save({ ...p.data, sign: readSign(b) });
      else if (part === 'look') { const look = readLook(b, p.look); await q.all('update pf_people set look = $2 where user_id = $1', [m.id, look]); return { look } }
      else {
        const on = !!b.on, card = readCard(b); let slug = b.slug ? slugIn(b.slug, 3) : p.card_slug; if (on && !slug) { slug = slugOf(m.name).padEnd(3, '-x'); if (await q.one('select 1 from pf_people where card_slug = $1 and user_id <> $2', [slug, m.id])) slug = `${slug}-${m.id.slice(0, 5)}` }
        if (slug && await q.one('select 1 from pf_people where card_slug = $1 and user_id <> $2', [slug, m.id])) fail(409, 'This address is taken. Try another.', 'slug'); if (card.account && !(await accounts(q, m, (await where(r)).agency)).some(x => x.id === card.account)) fail(400, 'Choose a business from the list', 'account');
        await save({ ...p.data, card }); await q.all('update pf_people set card_slug = $2, card_on = $3 where user_id = $1', [m.id, slug || null, on]); if (on !== p.card_on) await audit(q, r, m, on ? 'Put the business card online' : 'Took the business card offline', slug || ''); return { slug };
      } return {};
    });
  });
  const cal = async (q: Q, user: string, id: string) => { await q.all(`select set_config('app.scope', 'system', true)`); const x = await q.one('select 1 from calendars where id = $1 and $2 = any(people) and deleted_at is null', [id, user]); await q.all(`select set_config('app.scope', 'auth', true)`); return x || fail(400, 'Choose a calendar from the list', 'booking') };
  app.post('/api/me/picture', { bodyLimit: 3e6 }, async r => {
    const m = await me(r), b = r.body as any, what = oneOf(b?.what, ['photo', 'cover'] as const, 'a picture'); await limit('pfpic:' + m.id, 60, 60);
    return await tx(auth, async q => { await row(q, m.id); const id = b.data ? await keep(q, { user: m.id }, b.data) : null; await q.all(`update pf_people set ${what} = $2, updated_at = now() where user_id = $1`, [m.id, id]); await q.all('delete from pf_pics x using pf_people p where p.user_id = $1 and x.user_id = $1 and x.id is distinct from p.photo and x.id is distinct from p.cover', [m.id]); return { id } });
  });
  /** Shows what was typed, before it is saved. */
  app.post('/api/me/profile/preview', async r => {
    const m = await me(r), b = r.body as any, w = await where(r), lang = langIn(r); return await tx(sys, async q => {
      const p = (await personOf(q, m.id))!, d = b?.about ? { ...readData(b.about, p.data) } : { ...p.data }; if (b?.about?.name) p.name = String(b.about.name).slice(0, 200); p.data = d; const acc = b?.card ? (isId(b.card.account) ? b.card.account : null) : d.card?.account || null, mine = await accounts(q, m, w.agency), use = mine.some(x => x.id === acc) ? acc : null;
      if (b?.sign) { d.sign = { ...readSign(b.sign), on: true }; const one = use || mine[0]?.id || null, org = await orgOf(q, w.agency, one), s = sign(p, { base: '', business: org.name, website: org.website, booking: await bookingOf(q, w.base, d, m.id, w.agency?.id), lang, color: '#2f5bff' })!; return { html: `<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_blank"></head><body style="margin:0;padding:20px;background:#fff;font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#161a2b"><p style="margin:0">${esc(t(lang, 'Hello'))},</p><p>${esc(t(lang, 'this is how your emails end.'))}</p>${s.html}</body></html>`, text: s.text } }
      if (b?.card) d.card = readCard(b.card); return { html: cardPage({ p, base: '', url: `${w.base}/card/${p.card_slug || slugOf(p.name)}`, lang, org: await orgOf(q, w.agency, use), booking: await bookingOf(q, w.base, d, m.id, w.agency?.id) }, true) };
    });
  });
  app.get('/api/accounts/:acc/faces', async r => { const c = await account(r); return await tx(c.scope, faces) });
  app.get('/api/agency/faces', async r => { const c = await agency(r, true); return await tx(c.scope, faces) });

  /* Everybody */
  app.get('/pf/:id', async (r, p) => { const i = (r.params as any).id, a = isId(i) ? await tx(sys, q => q.one('select type, data from pf_pics where id = $1', [i])) : null; if (!a) return fail(404, 'Not found'); return p.type(a.type).header('cache-control', 'public, max-age=31536000, immutable').header('x-content-type-options', 'nosniff').header('cross-origin-resource-policy', 'cross-origin').header('content-security-policy', "default-src 'none'; sandbox").send(a.data) });
  /** A card is shown only at the address of an agency (or the platform) where this person works. */
  const cardOf = async (r: FastifyRequest): Promise<Card | null> => {
    const s = await site(r), slug = String((r.params as any).slug || '').toLowerCase(), ag = s.kind === 'platform' ? null : (await placeOf(r), s.agency), only = s.kind === 'pages' ? s.account : null; if (!/^[a-z0-9-]{3,60}$/.test(slug)) return null; const { base } = await where(r), lang = langIn(r);
    return await tx(sys, async q => {
      const p = await q.one<Person & { is_platform: boolean }>(`${READ} where p.card_slug = $1 and p.card_on`, [slug]); if (!p) return null; const ms = ag ? await q.all(`select m.account_id, m.role from memberships m left join accounts a on a.id = m.account_id where m.user_id = $1 and m.agency_id = $2 and (m.account_id is null or a.status = 'Active')`, [p.id, ag.id]) : []; if (ag ? !ms.length : !p.is_platform) return null;
      const all = ms.some(x => !x.account_id && x.role !== 'staff'), acc = p.data.card?.account, use = acc && (ms.some(x => x.account_id === acc) || (all && await q.one(`select 1 from accounts where id = $1 and agency_id = $2 and status = 'Active'`, [acc, ag!.id]))) ? acc : null; if (only && use !== only && !ms.some(x => x.account_id === only)) return null;
      const org = await orgOf(q, ag, use); if (!ag) org.name = (await q.one(`select value from settings where key = 'name'`))?.value || ''; return { p, base, url: `${base}/card/${slug}`, lang, org, booking: await bookingOf(q, base, p.data, p.id, ag?.id) };
    });
  };
  app.get('/card/:slug', async (r, p) => { const c = await cardOf(r).catch(() => null); return c ? html(p, cardPage(c)) : missing(p, langIn(r)) });
  app.get('/card/:slug/contact.vcf', async (r, p) => { const c = await cardOf(r).catch(() => null); if (!c) return missing(p, langIn(r)); const d = c.p.data, s = d.card || {}, show = (k: string) => s.show?.[k] !== false; return p.type('text/vcard; charset=utf-8').header('content-disposition', `attachment; filename="${c.p.card_slug}.vcf"`).header('cache-control', 'no-cache').send(vcard({ name: c.p.name, org: c.org.name, job: d.title, phone: show('phone') ? d.phone : '', email: show('email') ? s.mail || c.p.email : '', url: c.url, address: c.org.address })) });
}
