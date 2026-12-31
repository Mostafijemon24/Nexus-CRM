// The profile of a business: what it says about itself, once, for pages, papers, mails and the AI; its public page; and how the program looks inside the sub-account.
import { names as menuNames } from '../gaps/look.ts';
import type { FastifyInstance } from 'fastify';
import { at, type Acc } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { esc } from '../draw.ts';
import { homeOf, type Home } from '../fill.ts';
import { account, audit, fail, limit, maybe, oneOf } from '../http.ts';
import { langIn } from '../agencies/base.ts';
import { active, html, missing, placeOf } from '../routes/public.ts';
import { PEOPLE } from '../routes/deals.ts';
import { t } from '../words.ts';
import { asset, colour, coming, dayText, face, first, line, linkRow, list, names, NETS, NOT, readHolidays, readLinks, readWeek, rights, sheet, slugIn, slugOf, team, tel, text, web, weekLines, yes, DAYS } from './base.ts';

export const FONTS = ['Hanken Grotesk', 'Modern', 'Friendly', 'Classic', 'Clear'];
const SHOW = ['about', 'services', 'hours', 'places', 'team', 'photos', 'numbers', 'links', 'booking'] as const;
/** The order of the parts of a public page, with those that were left out. */
export const parts = <T extends string>(v: any, l: readonly T[]) => { const o = (Array.isArray(v?.order) ? v.order : []).filter((x: any) => l.includes(x)) as T[]; return { order: [...new Set([...o, ...l])], hide: [...new Set((Array.isArray(v?.hide) ? v.hide : []).filter((x: any) => l.includes(x)))] as T[] } };
/** What away, working hours and closed days do. All of it is on until it is turned off. */
const ACTS = ['days', 'closed', 'away', 'ring', 'hours'] as const;
const place = (x: any) => ({ name: line(x.name, 'places', 80), address: text(x.address, 'the address', 200, 1, 'places'), city: line(x.city, 'places', 80), country: line(x.country, 'places', 80), phone: line(x.phone, 'places', 40), email: line(x.email, 'places', 254), map: web(x.map, 'places') });

/** One part of the profile, read from a browser. What belongs to other parts stays as it is. */
export function readPart(part: string, b: any, old: any) {
  if (part === 'about') return { ...old, short: line(b.short, 'short', 160), about: line(b.about, 'about', 3000), industry: line(b.industry, 'industry', 80), map: web(b.map, 'map'), numbers: list(b.numbers, 10).filter(x => x.name || x.value).map(x => ({ name: text(x.name, 'what the number is', 60, 1, 'numbers'), value: text(x.value, 'the number', 80, 1, 'numbers') })), links: readLinks(b.links) };
  if (part === 'hours') return { ...old, week: readWeek(b.week), holidays: readHolidays(b.holidays), places: list(b.places, 30).map(place), ...(b.acts && typeof b.acts === 'object' ? { acts: yes(b.acts, ACTS) } : {}) };
  if (part === 'offer') return { ...old, services: list(b.services, 60).filter(x => x.name || x.text).map(x => ({ name: text(x.name, 'the name of the service', 120, 1, 'services'), text: line(x.text, 'services', 600), price: line(x.price, 'services', 60), pic: asset(x.pic) })), team: names(b.team), photos: (Array.isArray(b.photos) ? b.photos : []).map(asset).filter(Boolean).slice(0, 24), cover: asset(b.cover) };
  return old;
}
const readInside = (b: any) => ({ logo: !!b.logo, accent: colour(b.accent, 'accent'), welcome: line(b.welcome, 'welcome', 600), hide: ids(b.hide), names: menuNames(b.names), plain: !!b.plain, cards: { order: ids(b.cards?.order), hide: ids(b.cards?.hide) } }), ids = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(String).filter(x => /^[a-z][a-z0-9-]{1,40}$/.test(x)))].slice(0, 60);

/** Everything that the AI may say about the business from its profile. */
export function facts(h: Pick<Home, 'profile' | 'timezone'>, lang = 'en'): string {
  const p = h.profile || {}, w = weekLines(p.week, lang), off = coming(p.holidays, h.timezone); return [p.short && `In short: ${p.short}`, p.about && `About the business: ${p.about}`, p.services?.length && `Services:\n${p.services.map((s: any) => `- ${s.name}${s.price ? ` (${s.price})` : ''}${s.text ? `: ${s.text}` : ''}`).join('\n')}`, w.length && `Opening hours: ${w.map(x => x.join(' ')).join('; ')}`, off.length && `Closed on these days: ${off.map(x => `${x.from}${x.to !== x.from ? ` to ${x.to}` : ''}${x.name ? ` (${x.name})` : ''}`).join('; ')}`,
    p.places?.length && `Other locations:\n${p.places.map((x: any) => `- ${[x.name, x.address, x.city, x.country, x.phone].filter(Boolean).join(', ')}`).join('\n')}`, p.numbers?.length && `Registrations: ${p.numbers.map((x: any) => `${x.name} ${x.value}`).join('; ')}`].filter(Boolean).join('\n');
}
/** The default brand board: the one place for logo, colours and fonts of a business. */
const board = (q: Q) => q.one<{ id: string; data: any }>('select id, data from brands where is_default order by created_at limit 1');
const readBrand = (b: any, old: any) => ({ ...(old || { ink: '#161a2b', paper: '#ffffff', bg: '#f1f3f9', more: [], r: 10, mark: '', voice: { tone: '', say: '', avoid: '' } }), c: colour(b.c, 'c') || '#2f5bff', hf: FONTS.includes(b.hf) ? b.hf : FONTS[0], ff: FONTS.includes(b.ff) ? b.ff : FONTS[0], logo: asset(b.logo), dark: asset(b.dark), mark: asset(b.mark) });

type Page = { slug: string; is_on: boolean; show: any };
const addr = (x: any) => ({ '@type': 'PostalAddress', streetAddress: x.address || undefined, addressLocality: x.city || undefined, addressCountry: x.country || undefined });
const spec = (w: any) => DAYS.flatMap(d => (w?.[d] || []).map((x: string[]) => ({ '@type': 'OpeningHoursSpecification', dayOfWeek: `https://schema.org/${d[0]}${d.slice(1).toLowerCase()}`, opens: x[0], closes: x[1] === '24:00' ? '23:59' : x[1] })));
export function bizPage(o: { h: Home; color: string; page: Page; people: any[]; url: string; lang: string; base: string; preview?: boolean }) {
  const { h, lang } = o, p = h.profile, b = h.look || {} as any, w = (x: string) => t(lang, x), s = parts(o.page.show, SHOW), on = (k: string) => !s.hide.includes(k as any), site = p.website ? /^https?:/i.test(p.website) ? p.website : 'https://' + p.website : '', week = weekLines(p.week, lang), off = coming(p.holidays, h.timezone), book = h.calendars[0] ? `/book/${h.calendars[0].slug}` : '', name = esc(h.name);
  const where = [p.address, p.city, p.country].filter(Boolean).join(', '), box = (title: string, x: string) => x ? `<section><h2>${esc(w(title))}</h2>${x}</section>` : '';
  const B: Record<string, () => string> = {
    about: () => p.about ? box('About us', `<p class="pre" style="margin:0">${esc(p.about)}</p>`) : '', services: () => p.services?.length ? box('Services', `<ul class="g">${p.services.map((x: any) => `<li>${x.pic ? `<img class="w" src="${x.pic}" alt="" loading="lazy">` : ''}<h3>${esc(x.name)}</h3>${x.price ? `<p class="mut sm" style="margin:2px 0 6px">${esc(x.price)}</p>` : ''}${x.text ? `<p class="sm pre" style="margin:4px 0 0">${esc(x.text)}</p>` : ''}</li>`).join('')}</ul>`) : '',
    hours: () => week.length || off.length ? box('Opening hours', `${week.length ? `<dl>${week.map(x => `<dt>${esc(x[0])}</dt><dd>${esc(x[1])}</dd>`).join('')}</dl>` : ''}${off.length ? `<h3 style="margin:20px 0 8px">${esc(w('Closed on'))}</h3><dl>${off.map(x => `<dt>${esc(dayText(x.from, lang))}${x.to !== x.from ? ` – ${esc(dayText(x.to, lang))}` : ''}</dt><dd>${esc(x.name)}</dd>`).join('')}</dl>` : ''}`) : '',
    places: () => p.places?.length ? box('Our other locations', `<ul class="g">${p.places.map((x: any) => `<li><h3>${esc(x.name || x.city || x.address)}</h3><p class="sm" style="margin:4px 0">${esc([x.address, x.city, x.country].filter(Boolean).join(', '))}</p><div class="ln sm">${x.phone ? `<a href="${esc(tel(x.phone))}"><bdi dir="ltr">${esc(x.phone)}</bdi></a>` : ''}${x.email ? `<a href="mailto:${esc(x.email)}">${esc(x.email)}</a>` : ''}${x.map ? `<a href="${esc(x.map)}" rel="noopener">${esc(w('Open the map'))}</a>` : ''}</div></li>`).join('')}</ul>`) : '',
    team: () => o.people.length ? box('Our team', `<ul class="g">${o.people.map(x => `<li class="who">${face('', x)}<div><h3>${x.card ? `<a href="/card/${esc(x.card)}">${esc(x.name)}</a>` : esc(x.name)}</h3>${x.title ? `<div class="mut sm">${esc(x.title)}</div>` : ''}</div></li>`).join('')}</ul>`) : '', photos: () => p.photos?.length ? box('Photos', `<ul class="g">${p.photos.map((x: string) => `<li><img class="w" style="margin:0" src="${x}" alt="" loading="lazy"></li>`).join('')}</ul>`) : '',
    numbers: () => p.numbers?.length ? box('Licences and registrations', `<dl>${p.numbers.map((x: any) => `<dt>${esc(x.name)}</dt><dd>${esc(x.value)}</dd>`).join('')}</dl>`) : '', links: () => p.links?.length ? box('Find us here', linkRow(p.links, lang)) : '', booking: () => '',
  };
  const contact = [p.phone && `<dt>${esc(w('Phone'))}</dt><dd><a href="${esc(tel(p.phone))}"><bdi dir="ltr">${esc(p.phone)}</bdi></a></dd>`, p.email && `<dt>${esc(w('Email'))}</dt><dd><a href="mailto:${esc(p.email)}">${esc(p.email)}</a></dd>`, where && `<dt>${esc(w('Address'))}</dt><dd>${esc(where)}${p.map ? ` <a href="${esc(p.map)}" rel="noopener">${esc(w('Open the map'))}</a>` : ''}</dd>`, site && `<dt>${esc(w('Website'))}</dt><dd><a href="${esc(site)}">${esc(site.replace(/^https?:\/\/|\/$/g, ''))}</a></dd>`].filter(Boolean).join('');
  const ld: any = { '@context': 'https://schema.org', '@type': 'LocalBusiness', name: h.name, url: site || o.url, ...(p.legal ? { legalName: p.legal } : {}), ...(p.short || p.about ? { description: String(p.short || p.about).slice(0, 500) } : {}), ...(p.phone ? { telephone: p.phone } : {}), ...(p.email ? { email: p.email } : {}), ...(where ? { address: addr(p) } : {}), ...(p.map ? { hasMap: p.map } : {}), ...(b.logo ? { logo: o.base + b.logo } : {}), ...(p.cover || p.photos?.length ? { image: [p.cover, ...(p.photos || [])].filter(Boolean).slice(0, 6).map((x: string) => o.base + x) } : {}), ...(on('links') && p.links?.length ? { sameAs: p.links.map((x: any) => x.url) } : {}),
    ...(on('hours') && week.length ? { openingHoursSpecification: spec(p.week) } : {}), ...(on('hours') && off.length ? { specialOpeningHoursSpecification: off.map(x => ({ '@type': 'OpeningHoursSpecification', validFrom: x.from, validThrough: x.to, opens: '00:00', closes: '00:00' })) } : {}), ...(on('services') && p.services?.length ? { makesOffer: p.services.map((x: any) => ({ '@type': 'Offer', itemOffered: { '@type': 'Service', name: x.name, ...(x.text ? { description: x.text } : {}) } })) } : {}), ...(on('places') && p.places?.length ? { department: p.places.map((x: any) => ({ '@type': 'LocalBusiness', name: x.name || h.name, address: addr(x), ...(x.phone ? { telephone: x.phone } : {}), ...(x.map ? { hasMap: x.map } : {}) })) } : {}) };
  return sheet({ lang, title: `${h.name}${p.city ? ` · ${p.city}` : ''}`, about: p.short || String(p.about || '').slice(0, 160) || undefined, image: p.cover ? o.base + p.cover : b.logo ? o.base + b.logo : undefined, index: !o.preview, color: o.color, ff: b.ff, hf: b.hf, url: o.url, ld: o.preview ? undefined : ld,
    body: `<div class="cover ${p.cover ? '' : 'none'}"${p.cover ? ` style="background-image:url(${p.cover})"` : ''}></div><main class="pw"><div class="top"><div class="logo">${b.logo ? `<img src="${b.logo}" alt="">` : esc(first(h.name))}</div><div><h1>${name}</h1>${p.industry ? `<div class="mut">${esc(p.industry)}</div>` : ''}${p.short ? `<p class="lead">${esc(p.short)}</p>` : ''}</div></div><div class="acts">${on('booking') && book ? `<a class="b p" href="${esc(book)}">${esc(w('Book a time'))}</a>` : ''}${p.phone ? `<a class="b" href="${esc(tel(p.phone))}">${esc(w('Call'))}</a>` : ''}${p.email ? `<a class="b" href="mailto:${esc(p.email)}">${esc(w('Write an email'))}</a>` : ''}</div>${s.order.filter(on).map(k => B[k]!()).join('')}${contact ? box('Contact', `<dl>${contact}</dl>`) : ''}</main>` });
}

export default async function (app: FastifyInstance) {
  const U = '/api/accounts/:acc/profile', color = (h: Home, g: any) => h.look?.c || (/^#[0-9a-f]{6}$/i.test(g?.color || '') ? g.color : '#2f5bff'), may = async (q: Q, c: Acc, k: string) => { if (!c.top && !(await rights(q, c.agency.id, c.account.id))[k]) fail(403, NOT) };
  const pageOf = async (q: Q) => (await q.one<Page>('select slug, is_on, show from pf_pages limit 1')) || { slug: '', is_on: false, show: {} };
  app.get(U + '/more', async r => {
    const c = await account(r); return await tx(c.scope, async q => { const h = await homeOf(q, at(c)), b = await board(q), pg = await pageOf(q); return { profile: c.account.profile, name: c.account.name, timezone: c.account.timezone, brand: b ? readBrand(b.data, b.data) : null, page: { ...pg, show: parts(pg.show, SHOW) }, base: h.base, slug: slugOf(c.account.name), people: await q.all(PEOPLE), rights: c.top ? null : await rights(q, c.agency.id, c.account.id), can: c.admin, top: c.top, nets: NETS, calendars: h.calendars.length } });
  });
  app.put(U + '/more', async r => {
    const c = await account(r, 'admin'), b = r.body as any, part = oneOf(b?.part, ['about', 'hours', 'offer', 'brand', 'page', 'inside'] as const, 'a part'), who = at(c), note = (q: Q, s: string, x = '') => audit(q, r, c.me, s, x, who);
    return await tx(c.scope, async q => {
      await may(q, c, { about: 'info', hours: 'info', offer: 'info', brand: 'brand', page: 'public', inside: 'look' }[part]); const old = (await q.one('select profile from accounts where id = $1 for update', [c.account.id]))!.profile || {}, put = (p: any) => q.all('update accounts set profile = $2 where id = $1', [c.account.id, p]);
      if (part === 'brand') {
        await q.all('select pg_advisory_xact_lock(hashtext($1))', ['brands:' + c.account.id]); const x = await board(q), d = readBrand(b, x?.data); if (x) await q.all('update brands set data = $2, updated_at = now() where id = $1', [x.id, d]); else await q.all('insert into brands (agency_id, account_id, name, data, is_default) values ($1, $2, $3, $4, true)', [who.agency, who.account, c.account.name, d]); await note(q, 'Changed the logo and colours'); return {};
      }
      if (part === 'page') {
        const slug = slugIn(b.slug), on = !!b.on; if (await q.one(`select 1 from pf_slug($1, $2, $3) as x where x`, [who.agency, slug, who.account])) fail(409, 'This address is taken. Try another.', 'slug');
        await q.all('insert into pf_pages (agency_id, account_id, slug, is_on, show) values ($1, $2, $3, $4, $5) on conflict (account_id) do update set slug = excluded.slug, is_on = excluded.is_on, show = excluded.show, updated_at = now()', [who.agency, who.account, slug, on, parts(b.show, SHOW)]); await note(q, on ? 'Put the public profile online' : 'Took the public profile offline', slug); return {};
      }
      if (part === 'inside') { const n = readInside(b); if (!c.top && !(await rights(q, who.agency, who.account)).menu) Object.assign(n, { hide: old.inside?.hide || [], names: old.inside?.names || {}, cards: old.inside?.cards || { order: [], hide: [] } }); await put({ ...old, inside: n }); await note(q, 'Changed the look of the program'); return {} }
      await put(readPart(part, b, old)); await note(q, 'Changed the business profile', { about: 'Description', hours: 'Opening hours and locations', offer: 'Services, team and photos' }[part]); return {};
    });
  });
  app.post(U + '/preview', { bodyLimit: 3e5 }, async r => {
    const c = await account(r, 'admin'), b = r.body as any, part = String(b?.part || ''), lang = langIn(r); return await tx(c.scope, async q => {
      const h = await homeOf(q, at(c)); h.profile = readPart(part, b, h.profile); if (part === 'info') Object.assign(h.profile, Object.fromEntries(['legal', 'email', 'phone', 'website', 'address', 'city', 'country'].map(k => [k, maybe(b[k], k, 300)]))), h.name = String(b.name || h.name).slice(0, 80); if (part === 'brand') h.look = { ...readBrand(b, null) }; const pg = await pageOf(q); if (part === 'page') pg.show = parts(b.show, SHOW);
      return { html: bizPage({ h, color: color(h, c.agency.brand), page: pg, people: await team(q, h.profile.team, c.agency.id, c.account.id), url: `${h.base}/biz/${pg.slug || slugOf(h.name)}`, base: '', lang, preview: true }) };
    });
  });
  app.get('/biz/:slug', async (r, p) => {
    const lang = langIn(r); await limit('biz:' + r.ip, 600, 10); try {
      const s = await placeOf(r), slug = String((r.params as any).slug).toLowerCase(); if (!/^[a-z0-9-]{2,80}$/.test(slug)) return missing(p, lang); const x = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one('select account_id, slug, is_on, show from pf_pages where slug = $1 and is_on and ($2::uuid is null or account_id = $2)', [slug, s.kind === 'pages' ? s.account : null])); if (!x) return missing(p, lang);
      const a = { agency: s.agency.id, account: x.account_id as string }; await active(a); return html(p, await tx({ scope: 'account', ...a }, async q => { const h = await homeOf(q, a), l = (r.query as any).lang ? lang : h.lang; return bizPage({ h, color: color(h, s.agency.brand), page: x as any, people: await team(q, h.profile.team, a.agency, a.account), url: `${h.base}/biz/${slug}`, base: h.base, lang: l }) }));
    } catch (e: any) { if (e?.status === 404) return missing(p, lang); throw e }
  });
}
