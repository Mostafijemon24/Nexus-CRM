// Fills names, dates and links into texts, and turns a design into an email.
import { knownLink } from './formb/gate.ts';
import { bookLink } from './rooms/core.ts';
import { baseHost, urlFor } from './config.ts';
import { sha, sign, unsign } from './crypto.ts';
import type { Q } from './db.ts';
import { draw, esc } from './draw.ts';
import { moreParts, nowOf, withParts } from './pageb/live.ts';
import { agencyHost, linky } from './http.ts';
import { bookingToken } from './calendar.ts';
import { moment, t } from './words.ts';
import { who } from './people/who.ts';

export type At = { agency: string; account: string };
export type Values = Record<string, string>;
const RTL = new Set(['ar', 'ur']), LOCALE: Record<string, string> = { en: 'en-GB', bn: 'bn-BD-u-nu-latn', ar: 'ar-u-nu-latn', ur: 'ur-u-nu-latn', hi: 'hi-u-nu-latn' };
export const locale = (l: string) => Object.hasOwn(LOCALE, l) ? LOCALE[l]! : /^[a-z]{2,3}(-[\w-]+)?$/i.test(l) ? l : 'en-GB', rtl = (l: string) => RTL.has(l);
export type Home = { base: string; name: string; timezone: string; profile: any; lang: string; calendars: { id: string; slug: string; name: string }[]; forms: Record<string, string>; links: { id: string; slug: string }[]; /** custom values and tracked links of the account */ own?: Values; tracked?: { code: string; key: string }[]; /** Where a chat on WhatsApp, Messenger or Instagram opens. */ chats?: { wa: string; fb: string; ig: string }; /** Logo, colours and fonts: the default brand board. */ look?: { c: string; hf: string; ff: string; logo: string; dark?: string; mark?: string } | null };
/** What texts of one account have in common. Load it once when many are written. */
export async function homeOf(q: Q, at: At): Promise<Home> {
  const a = (await q.one(`select a.name, a.timezone, a.profile, g.slug, g.custom_domain, g.domain_ok, (select phone from wa_numbers n where n.account_id = a.id order by is_main desc, created_at limit 1) as wa, (select config->'pages' from channels h where h.account_id = a.id and h.kind = 'meta' limit 1) as pages from accounts a join agencies g on g.id = a.agency_id where a.id = $1`, [at.account]))!, calendars = await q.all('select id, slug, name, lang from calendars where deleted_at is null and is_on order by created_at');
  const pages = ((a.pages || []) as any[]).filter(p => p.on), igp = pages.find(p => p.ig && p.ig_name);
  return { base: urlFor(agencyHost(a as any)), chats: { wa: String(a.wa || ''), fb: pages[0] ? `https://m.me/${encodeURIComponent(pages[0].id)}` : '', ig: igp ? `https://ig.me/m/${encodeURIComponent(igp.ig_name)}` : '' }, name: a.name, timezone: a.timezone, profile: a.profile || {}, lang: a.profile?.lang || calendars[0]?.lang || 'en', calendars, forms: Object.fromEntries((await q.all('select id, slug from forms where is_on and deleted_at is null')).map(f => [f.id, f.slug])), links: await q.all('select id, slug from pay_links where is_on and deleted_at is null order by created_at'), own: Object.fromEntries((await q.all('select key, value from custom_values')).map(x => ['custom_values.' + x.key, x.value])), tracked: await q.all('select code, key from trigger_links') as Home['tracked'], look: (await q.one('select data from brands where is_default order by created_at limit 1'))?.data || null };
}
const flat = (o: any, pre: string, out: Values, deep = 0) => { if (deep > 4 || !o || typeof o !== 'object') return; for (const [k, v] of Object.entries(o).slice(0, 100)) { const n = pre + String(k).replace(/[^\w]/g, '_'); if (v && typeof v === 'object') flat(v, n + '.', out, deep + 1); else out[n] = String(v ?? '').slice(0, 2000) } };
export const answerText = (a: any) => Array.isArray(a) ? a.join(', ') : a && typeof a === 'object' ? Object.entries(a).map(([k, v]) => `${k}: ${v}`).join(', ') : a === true ? 'Yes' : String(a ?? '');
/** Everything that {{...}} can stand for, for one person. data says what it is about: a booking, a deal, a form, what another program sent. */
export async function values(q: Q, at: At, contact: string, data: any = {}, home?: Home): Promise<Values> {
  const h = home || await homeOf(q, at), k = (await q.one('select c.*, u.name as owner, u.email as owner_email from contacts c left join users u on u.id = c.owner_id where c.id = $1', [contact]))!, first = String(k.name).trim().split(/\s+/), v: Values = {};
  const b = data.appointment ? await q.one('select a.*, c.name as calendar, c.place from appointments a left join calendars c on c.id = a.calendar_id where a.id = $1', [data.appointment]) : await q.one(`select a.*, c.name as calendar, c.place from appointments a join calendars c on c.id = a.calendar_id where a.contact_id = $1 and a.status = 'Confirmed' and a.starts_at > now() order by a.starts_at limit 1`, [contact]);
  const d = data.deal ? await q.one('select d.name, d.value::float8 as value, s.name as stage from deals d join stages s on s.id = d.stage_id where d.id = $1', [data.deal]) : await q.one(`select d.name, d.value::float8 as value, s.name as stage from deals d join stages s on s.id = d.stage_id where d.contact_id = $1 order by d.status = 'Open' desc, d.created_at desc limit 1`, [contact]);
  const video = b ? await bookLink(q, at, b.id, h.base) : null, lang = b?.lang || h.lang, zone = b?.guest_zone || h.timezone, f = (at: Date, o: object) => new Intl.DateTimeFormat(locale(lang), { timeZone: zone, ...o }).format(at);
  Object.assign(v, { first_name: /@|^\+?\d/.test(k.name) || linky(k.name) ? '' : first[0] || '', last_name: first.length > 1 ? first.at(-1)! : '', name: /@|^\+?\d/.test(k.name) || linky(k.name) ? '' : k.name, email: k.email || '', phone: k.phone || '', company: k.company || '', source: k.source || '', tags: k.tags.join(', '), owner: k.owner || '', owner_email: k.owner_email || '',
    business: h.name, business_phone: h.profile.phone || '', business_email: h.profile.email || '', business_address: h.profile.address || '', today: f(new Date(), { dateStyle: 'long' }), booking_link: h.calendars[0] ? `${h.base}/book/${h.calendars[0].slug}` : '',
    appointment: b?.calendar || '', appointment_date: b ? f(b.starts_at, { weekday: 'long', day: 'numeric', month: 'long' }) : '', appointment_time: b ? f(b.starts_at, { hour: '2-digit', minute: '2-digit' }) : '', appointment_when: b ? moment(b.starts_at, zone, lang) : '', appointment_place: b?.place || video || '', video_link: video || '', reschedule_link: b ? `${h.base}/booking/${bookingToken(at, b.id)}` : '', deal: d?.name || '', deal_value: d ? String(d.value) : '', deal_stage: d?.stage || '' });
  const o = data.order ? await q.one('select o.code, o.number, o.total, o.currency, o.status, l.slug from orders o left join pay_links l on l.id = o.link_id where o.id = $1', [data.order]) : null, i = data.invoice ? await q.one('select number, code, total, paid, currency, due_on::text as due_on from invoices where id = $1', [data.invoice]) : await q.one(`select number, code, total, paid, currency, due_on::text as due_on from invoices where contact_id = $1 and status in ('Sent', 'Partial') order by created_at desc limit 1`, [contact]), g = data.document ? await q.one('select code from signers where document_id = $1 order by contact_id = $2 desc nulls last, n limit 1', [data.document, contact]) : null, m = (n: number, c: string) => draw.mfmt(n, c, locale(lang));
  Object.assign(v, { invoice_number: i?.number || '', invoice_link: i ? `${h.base}/i/${i.code}` : '', invoice_total: i ? m(i.total, i.currency) : '', invoice_open: i ? m(Math.max(0, i.total - i.paid), i.currency) : '', invoice_due: i?.due_on ? new Intl.DateTimeFormat(locale(lang), { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(i.due_on)) : '', order_number: o?.number || '', order_total: o ? m(o.total, o.currency) : '', order_link: o ? o.status !== 'Paid' && o.slug ? `${h.base}/pay/${o.slug}` : `${h.base}/order/${o.code}` : '', document_link: g ? `${h.base}/d/${g.code}` : '', customer_page: `${h.base}/my/${at.account}` });
  Object.assign(v, h.own, { lead_score: String(k.score) }); for (const l of h.tracked || []) v['link:' + l.code] = `${h.base}/l/${l.code}/${who(l.key, contact)}`;
  for (const l of h.links) v['pay_link:' + l.slug] = `${h.base}/pay/${l.slug}`; for (const c of h.calendars) v['booking_link:' + c.slug] = `${h.base}/book/${c.slug}`; { const l = Object.values(h.forms), k = l.length ? knownLink(at, contact) : ''; for (const x of l) v['form_link:' + x] = `${h.base}/f/${x}?k=${k}` } flat(k.custom, 'custom.', v); if (data.hook) flat(data.hook, 'hook.', v);
  if (data.entry) { const e = await q.one('select answers, score, total from form_entries where id = $1', [data.entry]); if (e) { for (const a of e.answers) v['answer.' + a.id] = answerText(a.a); v.answers = e.answers.map((a: any) => `${a.q}: ${answerText(a.a)}`).join('\n'); v.score = String(e.score ?? ''); v.total = String(e.total ?? '') } }
  { const n = await q.one(`select (select phone from wa_numbers order by is_main desc, created_at limit 1) as wa, (select username from net_people where contact_id = $1 and channel = 'Instagram' and username is not null order by in_at desc nulls last limit 1) as ig`, [contact]); v.whatsapp_link = n?.wa ? `https://wa.me/${String(n.wa).replace(/\D/g, '')}` : ''; v.instagram_name = n?.ig ? '@' + n.ig : '' } if (data.answer) v.answer = String(data.answer);
  if (data.text) v.message = String(data.text); if (data.ai) v.ai = String(data.ai); return v;
}
const TOKEN = /\{\{\s*([\w.]+(?::[\w-]+)?)\s*(?:\|([^{}]*))?\}\}/g;
const at = (v: Values, k: string) => Object.hasOwn(v, k) ? v[k] || '' : '';
export const merge = (s: string, v: Values) => String(s || '').replace(TOKEN, (_m, k, or) => at(v, k) || (or || '').trim());
/** Parts of an email with a condition stand between two marks. The answers were worked out for this person when the message was made (mailOf, when). Without an answer the part stays out. */
const PART = /<!--(px_[a-z0-9]+):([\w-]*)-->((?:(?!<!--px_)[\s\S])*?)<!--\/\1-->/g;
const shown = (s: string, v: Values) => { for (let n = 0; n < 12 && s.includes('<!--px_'); n++) s = s.replace(PART, (_m, k, _c, x) => v[k] === '1' ? x : ''); return s };
/** The same inside a finished page: values are escaped, and an address must be a real one. */
export const mergeHtml = (s: string, v: Values) => shown(s, v).replace(/href="\{\{\s*([\w.]+(?::[\w-]+)?)\s*(?:\|[^{}"]*)?\}\}"/g, (_m, k) => `href="${/^(https?:|mailto:|tel:)/i.test(at(v, k)) ? esc(at(v, k)).replace(/\{/g, '%7B') : '#'}"`).replace(TOKEN, (_m, k, or) => esc(at(v, k) || (or || '').trim()));
/** Custom values and tracked links inside a page or form that everybody sees. Other names in braces stay as they are. */
export function fillOwn<T>(x: T, h: Home): T {
  if (typeof x === 'string') return (x.includes('{{') ? x.replace(TOKEN, (m, k) => k.startsWith('link:') ? h.tracked?.some(l => 'link:' + l.code === k) ? `${h.base}/l/${k.slice(5)}` : m : h.own && k in h.own ? x.includes('<') ? esc(h.own[k]) : h.own[k]! : m) : x) as T;
  return Array.isArray(x) ? x.map(y => fillOwn(y, h)) as T : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, fillOwn(y, h)])) as T : x;
}
/** The names used in a text, so that only those are kept with the message. */
const used = (...s: string[]) => new Set(s.flatMap(x => [...x.matchAll(TOKEN)].map(m => m[1]!)));

const WORDS = ['Unsubscribe', 'Watch the video', 'Play the video', 'Choose', 'Send', 'Open the map', '5 of 5 stars', 'days', 'hours', 'min', 'sec'];
const phone = (s: unknown) => String(s || '').replace(/[^\d+]/g, '');
/** What only a published design knows: full addresses, the language, and where its buttons lead. */
export const liveOf = (h: Home, lang: string, mail: boolean) => ({ base: h.base, lang: locale(lang), rtl: rtl(lang), w: Object.fromEntries(WORDS.map(w => [w, t(lang, w)])),
  go: (d: string, b: any) => { const c = h.calendars.find(x => x.id === b.cal) || h.calendars[0], n = phone(b.tel || h.profile.phone), wa = phone(b.tel || h.chats?.wa || h.profile.phone), say = String(b.say || '').trim(), q = say ? '?text=' + encodeURIComponent(say) : ''; return d === 'book' ? (c ? mail ? `{{booking_link:${c.slug}}}` : `${h.base}/book/${c.slug}` : '') : d === 'form' ? (h.forms[b.form] ? `${h.base}/f/${h.forms[b.form]}` : '') : d === 'pay' ? (l => l ? `${h.base}/pay/${l.slug}` : '')(h.links.find(x => x.id === b.pay)) : d === 'call' ? n && `tel:${n}` : d === 'wa' ? wa && `https://wa.me/${wa.replace(/\D/g, '')}${q}` : d === 'fb' ? h.chats?.fb && h.chats.fb + q : d === 'ig' ? h.chats?.ig : d === 'next' ? '#next' : '' },
  cal: (b: any) => { const c = h.calendars.find(x => x.id === b.cal) || h.calendars[0]; return c ? `${h.base}/book/${c.slug}` : '' } });
/** Keeps the finished design once and returns its number together with the plain words. The names are filled in when it is sent. */
export async function mailOf(q: Q, at: At, design: any, subject: string, h: Home) {
  design = await withParts(q, design); const every = draw.pxFlat(design.steps?.[0]?.s), more = await moreParts(q, at, h, every, design.meta?.lang || h.lang, '', true);
  const lang = design.meta?.lang || h.lang, html = draw.mailHTML({ ...design, meta: { ...design.meta, subject } }, { live: { ...liveOf(h, lang, true), ...more } }), key = sha(html);
  const when = (v: Values): Values => { const now = nowOf(h, undefined, { id: '', tags: String(v.tags || '').split(', ').filter(Boolean), v }, lang), o: Values = {}; for (const [, k, c] of html.matchAll(/<!--(px_[a-z0-9]+):([\w-]+)-->/g)) o[k!] = draw.pxShow(JSON.parse(Buffer.from(c!, 'base64url').toString()), now) === true ? '1' : ''; return o };
  const id = (await q.one('insert into mail_bodies (agency_id, account_id, sha, html) values ($1, $2, $3, $4) on conflict (account_id, sha) do update set sha = excluded.sha returning id', [at.agency, at.account, key, html]))!.id as string;
  return { id, html, text: draw.mailText({ ...design, steps: design.steps }), when,
    vars: (v: Values) => { const u = used(html); return { ...Object.fromEntries(Object.entries(v).filter(([k]) => u.has(k))), ...when(v) } } };
}

/* Links in emails that say who opened, clicked or wants no more. They are signed, so nobody can make them up. */
const YEARS = 3 * 366 * 86400_000, where = (m: any) => ({ g: m.agency_id, c: m.account_id, m: m.id });
export const outLink = (base: string, m: any) => `${base}/u/${sign({ k: 'out', ...where(m) }, YEARS)}`;
export const prefsLink = (base: string, m: any) => `${base}/prefs/${sign({ k: 'wish', g: m.agency_id, c: m.account_id, p: m.contact_id }, YEARS)}`;
export const readLink = (s: unknown, kind: string): { g: string; c: string; m: string; u?: string } | null => { try { const x = unsign(String(s)); return x?.k === kind ? x : null } catch { return null } };
export function track(html: string, base: string, m: any) {
  const out = html.replace(/<a href="(https?:\/\/[^"]+)"/g, (all, u: string) => { const url = u.replace(/&amp;/g, '&').replace(/&#39;/g, "'"); return url.startsWith(base + '/u/') || url.startsWith(base + '/prefs/') || url.length > 1500 ? all : `<a href="${base}/c?t=${sign({ k: 'click', ...where(m), u: url }, YEARS)}"` });
  return out.replace(/<\/body>/i, `<img src="${base}/o/${sign({ k: 'open', ...where(m) }, YEARS)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px"></body>`);
}
export const sysBase = () => urlFor(baseHost);
