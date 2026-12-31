// Selling: stores, blogs, webinars, events, restaurant orders.
import { tx, type Q } from '../db.ts';
import { homeOf } from '../fill.ts';
import { currencyOf, day, show } from '../pay/money.ts';
import { register } from '../registry.ts';
import { moment, t } from '../words.ts';
import blog, { blogUrls } from '../shop/blog.ts';
import desk from '../shop/desk.ts';
import event, { eventRound } from '../shop/event.ts';
import food, { tableRound } from '../shop/food.ts';
import host, { backRound } from '../shop/host.ts';
import kitchen from '../shop/kitchen.ts';
import { cartRound, holdRound, newsRound, reviewRound } from '../shop/news.ts';
import { esc, homeUrl, sitemap } from '../shop/page.ts';
import store, { storeUrls } from '../shop/store.ts';
import webinar, { webinarRound } from '../shop/webinar.ts';
import write, { postRound } from '../shop/write.ts';

const contact = { contact_id: { to: 'contacts' } }, need = (to: string) => ({ to, need: true as const }), is = (a: unknown, b: unknown) => !a || a === b;
register({
  parts: {
    'Online shop': ['sh_stores', 'sh_collections', 'sh_goods', 'sh_variants', 'sh_in_collection', 'sh_rates', 'sh_carts', 'sh_orders', 'sh_holds', 'sh_reviews'], Blogs: ['sh_blogs', 'sh_authors', 'sh_topics', 'sh_posts'],
    Webinars: ['sh_webinars', 'sh_sessions', 'sh_guests', 'sh_questions'], Events: ['sh_events', 'sh_seats', 'sh_tickets', 'sh_waiting', 'sh_partners'], Restaurant: ['sh_places', 'sh_tables', 'sh_sections', 'sh_dishes', 'sh_food', 'sh_bookings'],
  },
  links: {
    sh_goods: { product_id: need('products') }, sh_variants: { product_id: need('products') }, sh_in_collection: { product_id: need('products'), collection_id: need('sh_collections') }, sh_rates: { store_id: need('sh_stores') }, sh_carts: { store_id: need('sh_stores'), order_id: { to: 'orders' }, ...contact }, sh_orders: { store_id: { to: 'sh_stores' }, order_id: need('orders'), ...contact }, sh_holds: { order_id: need('orders'), product_id: need('products'), variant_id: { to: 'sh_variants' } }, sh_reviews: { product_id: need('products'), order_id: { to: 'orders' }, ...contact },
    sh_topics: { blog_id: need('sh_blogs') }, sh_posts: { blog_id: need('sh_blogs'), topic_id: { to: 'sh_topics' }, author_id: { to: 'sh_authors' } },
    sh_sessions: { webinar_id: need('sh_webinars') }, sh_guests: { webinar_id: need('sh_webinars'), session_id: { to: 'sh_sessions' }, ...contact }, sh_questions: { webinar_id: need('sh_webinars'), guest_id: need('sh_guests') },
    sh_seats: { event_id: need('sh_events') }, sh_tickets: { event_id: need('sh_events'), seat_id: need('sh_seats'), order_id: { to: 'orders' }, ...contact }, sh_waiting: { event_id: need('sh_events'), ...contact }, sh_partners: { event_id: need('sh_events'), invoice_id: { to: 'invoices' }, ...contact },
    sh_tables: { place_id: need('sh_places') }, sh_sections: { place_id: need('sh_places') }, sh_dishes: { place_id: need('sh_places'), section_id: need('sh_sections') }, sh_food: { place_id: { to: 'sh_places' }, order_id: { to: 'orders' }, table_id: { to: 'sh_tables' }, ...contact }, sh_bookings: { place_id: need('sh_places'), table_id: { to: 'sh_tables' }, ...contact },
  },
  unique: { sh_stores: { slug: 'slug' }, sh_blogs: { slug: 'slug' }, sh_webinars: { slug: 'slug' }, sh_events: { slug: 'slug' }, sh_places: { slug: 'slug' }, sh_carts: { code: 'code' }, sh_guests: { code: 'code' }, sh_tickets: { code: 'code' }, sh_tables: { code: 'code' }, sh_food: { code: 'code' }, sh_bookings: { code: 'code' } },
  named: ['sh_collections', 'sh_variants', 'sh_stores', 'sh_webinars', 'sh_events', 'sh_places'], inside: ['sh_ids', 'lines', 'look', 'picture', 'pictures', 'blocks', 'logo', 'hosts'],
  paths: [[/^(stores|shop-|blogs|blog-|webinars|webinar-)/, 'sites'], [/^(events|event-)/, 'marketing'], [/^food-/, 'care']],
  open: ['shop', 'blog', 'webinar', 'event', 'menu'],
  starts: ['sh_cart', 'sh_order', 'sh_event', 'sh_webinar', 'sh_food', 'sh_table'],
  about: { sh_cart: 'cart', sh_order: 'order', sh_event: 'event', sh_webinar: 'guest', sh_food: 'food', sh_table: 'booking' },
  fits: { sh_order: (n, d) => is(n.status, d.status), sh_event: (n, d) => is(n.event, d.event), sh_webinar: (n, d) => is(n.webinar, d.webinar) && is(n.status, d.status), sh_food: (n, d) => n.status === 'Ready' ? d.status === 'Ready' : d.status !== 'Ready', sh_table: (n, d) => is(n.status, d.status) },
  notices: { sh_order: 'New shop order', sh_problem: 'An order needs attention', sh_ticket: 'Tickets booked', sh_food: 'New food order', sh_review: 'New product review', sh_webinar: 'New registration for a webinar', sh_question: 'A question in a webinar', sh_table: 'Table bookings', sh_post: 'A planned post is online' },
  rounds: { sh_news: newsRound, sh_holds: holdRound, sh_carts: cartRound, sh_events: eventRound, sh_webinars: webinarRound, sh_tables: tableRound, sh_posts: postRound, sh_back: backRound }, hourly: { sh_reviews: reviewRound },
  cards: {
    sh_shop: async (q: Q, _at, c) => { const l = await q.all(`select s.id, s.state, o.number, o.total, o.currency, o.created_at from sh_orders s join orders o on o.id = s.order_id where s.contact_id = $1 and (s.state <> 'Waiting' or o.on_site) order by o.created_at desc limit 5`, [c]); return l.length ? { title: 'Shop orders', icon: 'shopping-bag', go: 'stores', rows: l.map(x => ({ text: x.number, note: show(x.total, x.currency), state: x.state, go: 'sh-order/' + x.id })) } : null },
    sh_events: async (q: Q, at, c) => { const l = await q.all(`select e.id, e.name, e.starts_at, count(*)::int as n, bool_or(k.checked_at is not null) as came from sh_tickets k join sh_events e on e.id = k.event_id where k.contact_id = $1 and k.state = 'Valid' group by e.id order by e.starts_at desc limit 5`, [c]); if (!l.length) return null; const h = await homeOf(q, at); return { title: 'Event tickets', icon: 'ticket', go: 'events', rows: l.map(x => ({ text: `${x.name} (${x.n})`, note: day(x.starts_at, h.lang), state: x.came ? 'Checked in' : undefined, go: 'sh-event/' + x.id })) } },
    sh_webinars: async (q: Q, _at, c) => { const l = await q.all('select w.id, w.name, g.watched, g.joined_at from sh_guests g join sh_webinars w on w.id = g.webinar_id where g.contact_id = $1 order by g.created_at desc limit 5', [c]); return l.length ? { title: 'Webinars', icon: 'video', go: 'webinars', rows: l.map(x => ({ text: x.name, state: x.joined_at ? 'Attended' : 'Registered', go: 'sh-webinar/' + x.id })) } : null },
    sh_food: async (q: Q, at, c) => { const l = await q.all(`select f.no, f.state, f.created_at, o.total, o.currency from sh_food f join orders o on o.id = f.order_id where f.contact_id = $1 and f.state <> 'Unpaid' order by f.created_at desc limit 5`, [c]), b = await q.all(`select at, people, state from sh_bookings where contact_id = $1 order by at desc limit 3`, [c]); if (!l.length && !b.length) return null; const h = await homeOf(q, at); return { title: 'Restaurant', icon: 'utensils', go: 'restaurant', rows: [...b.map(x => ({ text: moment(x.at, h.timezone, h.lang), note: String(x.people), state: x.state })), ...l.map(x => ({ text: `${x.no} · ${day(x.created_at, h.lang)}`, note: show(x.total, x.currency), state: x.state }))] } },
  },
  portal: [
    { id: 'sh-orders', title: 'Your orders in our shop', icon: 'shopping-bag', show: async (q: Q, _at, c, o) => { const l = await q.all(`select s.state, o.number, o.code, o.total, o.currency, o.created_at, t.slug from sh_orders s join orders o on o.id = s.order_id join sh_stores t on t.id = s.store_id where s.contact_id = $1 and (s.state <> 'Waiting' or o.on_site) and s.state <> 'Cancelled' order by o.created_at desc limit 20`, [c]); return l.length ? `<ul>${l.map(x => `<li><a href="${esc(`${o.base}/shop/${x.slug}/order/${x.code}`)}">${esc(x.number)}</a> · ${esc(day(x.created_at, o.lang))} · ${esc(show(x.total, x.currency, o.lang))}</li>`).join('')}</ul>` : null } },
    { id: 'sh-tickets', title: 'Your tickets', icon: 'ticket', show: async (q: Q, at, c, o) => { const l = await q.all(`select e.name, e.slug, e.starts_at, o.code, count(*)::int as n from sh_tickets k join sh_events e on e.id = k.event_id join orders o on o.id = k.order_id where k.contact_id = $1 and k.state = 'Valid' and e.ends_at > now() - interval '1 day' group by e.id, o.code order by e.starts_at limit 20`, [c]), h = await homeOf(q, at); return l.length ? `<ul>${l.map(x => `<li><a href="${esc(`${o.base}/event/${x.slug}/tickets/${x.code}`)}">${esc(x.name)}</a> · ${esc(moment(x.starts_at, h.timezone, o.lang))} · ${x.n}</li>`).join('')}</ul>` : null } },
    { id: 'sh-webinars', title: 'Your webinars', icon: 'video', show: async (q: Q, at, c, o) => { const l = await q.all(`select w.name, w.slug, g.code, s.starts_at from sh_guests g join sh_webinars w on w.id = g.webinar_id left join sh_sessions s on s.id = g.session_id where g.contact_id = $1 and (s.id is null or not s.off and s.ends_at + make_interval(days => w.replay_days) > now()) order by s.starts_at nulls first limit 20`, [c]), h = await homeOf(q, at); return l.length ? `<ul>${l.map(x => `<li><a href="${esc(`${o.base}/webinar/${x.slug}/room/${x.code}`)}">${esc(x.name)}</a>${x.starts_at ? ` · ${esc(moment(x.starts_at, h.timezone, o.lang))}` : ''}</li>`).join('')}</ul>` : null } },
    { id: 'sh-tables', title: 'Your tables', icon: 'utensils', show: async (q: Q, at, c, o) => { const l = await q.all(`select b.at, b.people, b.code, p.slug, p.name from sh_bookings b join sh_places p on p.id = b.place_id where b.contact_id = $1 and b.state in ('New', 'Confirmed') and b.at > now() - interval '2 hours' order by b.at limit 10`, [c]), h = await homeOf(q, at); return l.length ? `<ul>${l.map(x => `<li><a href="${esc(`${o.base}/menu/${x.slug}/booking/${x.code}`)}">${esc(moment(x.at, h.timezone, o.lang))}</a> · ${esc(x.name)} · ${x.people} ${esc(t(o.lang, 'people'))}</li>`).join('')}</ul>` : null } },
  ],
  /* The map of a client's own address, when their website does not answer for it itself. */
  before: async (_r, p, at, path) => { if (path !== '/sitemap.xml') return false; const l = await tx({ scope: 'account', ...at }, q => siteUrls(q, at)); if (!l.length) return false; p.type('application/xml; charset=utf-8').send(sitemap(l)); return true },
}, async app => { for (const f of [store, blog, webinar, event, food, desk, write, host, kitchen]) await app.register(async a => f(a)) });

/** All public addresses of shops, blogs, webinars, events and menus of one client, for a map of the whole website. */
export async function siteUrls(q: Q, at: { agency: string; account: string }) {
  const h = await homeOf(q, at), base = await homeUrl(q, h), c = currencyOf(h), out: { url: string; at?: Date | null }[] = []; for (const s of await q.all('select * from sh_stores where is_on and deleted_at is null')) out.push(...await storeUrls(q, s, c, base)); for (const b of await q.all('select * from sh_blogs where is_on and deleted_at is null')) out.push(...await blogUrls(q, b, base));
  for (const x of await q.all(`select 'webinar' as k, slug, updated_at from sh_webinars where is_on and deleted_at is null union all select 'event', slug, updated_at from sh_events where state in ('On sale', 'Closed') and ends_at > now() and deleted_at is null union all select 'menu', slug, updated_at from sh_places where is_on and deleted_at is null`)) out.push({ url: `${base}/${x.k}/${x.slug}`, at: x.updated_at }); return out;
}
