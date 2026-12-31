// What everybody on the internet may open: pages, forms, pictures, the links in emails, and the address where other programs start an automation. No login.
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { readFileSync } from 'node:fs';
import { sign, unsign, checkPassword } from '../crypto.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { draw } from '../draw.ts';
import { book, calendar, dayIn, slots } from '../calendar.ts';
import { agencyHost, Fail, fail, isId, limit, site, type Site } from '../http.ts';
import { config, urlFor } from '../config.ts';
import { answerText, homeOf, prefsLink, readLink, type At } from '../fill.ts';
import { formSeen } from '../report/rules.ts';
import { deliver, start, tagsOf } from '../flows.ts';
import { drawForm, drawPage, notice, PAGE_CSP, type Around } from '../pages.ts';
import { converted } from '../sites/visits.ts';
import { makeOrder, payOrder } from '../pay/money.ts';
import { clean, personFor, type NewFile } from '../talk.ts';
import { langOf, t } from '../words.ts';
import { BEFORE, came, OPENS } from '../registry.ts';
import { checkAll, rulesOf, tidy } from '../people/clean.ts';
import { guard, known, mode, seen, shy } from '../people/visitors.ts';
import { bubble } from '../meta/touch.ts';
import { blocksOf, knownCookie } from '../pageb/live.ts';
import { qr } from '../sites/qr.ts';
import { swaps } from '../line/sources.ts';
import { PdfError, pdfReply, wantsPdf } from '../bits/pdf.ts';

const EMBED = readFileSync(new URL('../../web/js/embed.js', import.meta.url), 'utf8'), GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
/** The question before somebody is counted as a visitor. Also in server/pages.ts. */
const ASK = ['May we remember which pages you look at here? It helps us to answer you better.', 'Yes, that is fine', 'No, thank you'];
const SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/;
/** Where a page or form lives: the agency of this address, or the account of a client's own address. */
export const placeOf = async (r: FastifyRequest) => { const s = await site(r); if (s.kind === 'platform' || s.agency.status !== 'Active') return fail(404, 'Not found'); return s };
export const active = async (at: At) => await tx({ scope: 'auth' }, q => q.one(`select 1 from accounts where id = $1 and agency_id = $2 and status = 'Active'`, [at.account, at.agency])) || fail(404, 'Not found');
async function find(r: FastifyRequest, table: 'designs' | 'forms', by: { slug?: string; id?: string }) {
  const s = await placeOf(r); if (by.slug && !SLUG.test(by.slug)) return fail(404, 'Not found'); if (by.id !== undefined && !isId(by.id)) return fail(404, 'Not found');
  const x = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one(`select id, account_id from ${table} where ${by.slug ? 'slug' : 'id'} = $1 and is_on and deleted_at is null and live is not null and ($2::uuid is null or account_id = $2)`, [by.slug || by.id, s.kind === 'pages' ? s.account : null])); if (!x) return fail(404, 'Not found');
  const at = { agency: s.agency.id, account: x.account_id as string }; await active(at); return { id: x.id as string, at, scope: { scope: 'account', ...at } as Scope, site: s };
}
const count = (q: Q, at: At, ref: string, step: number, what: 'seen' | 'started' | 'sent') => q.all(`insert into hits (agency_id, account_id, ref, step, day, ${what}) select $1, $2, $3, $4, (now() at time zone timezone)::date, 1 from accounts where id = $2 on conflict (ref, step, day) do update set ${what} = hits.${what} + 1`, [at.agency, at.account, ref, step]);
export const html = (p: FastifyReply, s: string, status = 200, frames = ''): FastifyReply => wantsPdf(p, s) ? pdfReply(p, s).catch(e => e instanceof PdfError ? html(p, notice(/<html lang="([a-z]{2})/.exec(s)?.[1] || 'en', 'The PDF file could not be made', 'Try again in a moment. You can also open the page and print it.'), 503) : Promise.reject(e)) as unknown as FastifyReply : p.status(status).type('text/html; charset=utf-8').header('content-security-policy', PAGE_CSP.replace("frame-src 'self'", `frame-src 'self' ${frames}`)).header('cache-control', 'no-cache').header('referrer-policy', 'strict-origin-when-cross-origin').removeHeader('x-frame-options').send(s);
const cookies = (r: FastifyRequest) => Object.fromEntries((r.headers.cookie || '').split(/;\s*/).map(c => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)]));
const put = (p: FastifyReply, k: string, v: string, days: number) => p.header('set-cookie', `${k}=${v}; Path=/; HttpOnly; Max-Age=${days * 86400}; ${config.https ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax'}`);
export const missing = (p: FastifyReply, lang = 'en') => html(p, notice(lang, 'This page is not here', 'The address may be wrong, or the page was turned off.'), 404);

/** Shows a page. The second version of a split test goes to a share of the visitors, and each of them keeps seeing the same one. */
export async function page(r: FastifyRequest, p: FastifyReply, by: { slug?: string; id?: string }, stepNo: number, own: boolean, within?: { to: (step: number) => string; extra: Around }) {
  let x; try { x = await find(r, 'designs', by) } catch (e) { if (e instanceof Fail) return missing(p); throw e }
  const c = cookies(r), out = await tx(x.scope, async q => {
    const COLS = 'id, slug, live, password, split_id, split_share, kind'; let d = await q.one(`select ${COLS} from designs where id = $1`, [x.id]); if (!d || d.kind !== 'page') return null; const base = d.slug as string, home = own && x.site.kind === 'pages' && x.site.home === d.id;
    if (d.password && unsign(c['nx-p-' + d.id] || '')?.d !== d.id) { const lang = d.live.meta?.lang || (await homeOf(q, x.at)).lang; return { lock: notice(lang, 'This page has a password', '', `<form method="post" action="/unlock/${d.id}"><input type="hidden" name="to" value="${within ? within.to(0) : own ? (home ? '/' : '/' + base) : '/p/' + base}"><input type="password" name="password" required autofocus aria-label="${t(lang, 'Password')}" placeholder="${t(lang, 'Password')}"><button>${t(lang, 'Open')}</button></form>`) } }
    if (d.split_id) { const k = 'nx-v-' + d.id, had = c[k]; const b = had ? had === 'b' : Math.random() * 100 < d.split_share, other = b ? await q.one(`select ${COLS} from designs where id = $1 and is_on and deleted_at is null and live is not null`, [d.split_id]) : null; if (!had) put(p, k, b ? 'b' : 'a', 60); if (other) d = other }
    return { page: await drawPage(q, x.at, d as any, stepNo, within ? within.to : n => (own ? (home ? n ? `/${base}` : '/' : '/' + base) : '/p/' + base) + (n ? '/' + (n + 1) : ''), within?.extra, r) };
  });
  if (out?.lock) return html(p, out.lock); return out?.page ? html(p, out.page, p.statusCode, urlFor(agencyHost(x.site.agency))) : missing(p);
}
/** A client's own address: "/" is the home page, "/something" another page. Called before all other addresses. */
export async function clientSite(r: FastifyRequest, p: FastifyReply, s: Extract<Site, { kind: 'pages' }>) {
  const path = decodeURIComponent(r.url.split('?')[0]!); for (const f of BEFORE) if (await f(r, p, { agency: s.agency.id, account: s.account }, path)) return p; if (r.method !== 'GET' && r.method !== 'HEAD') return missing(p);
  if (path === '/robots.txt') return p.type('text/plain').send('User-agent: *\nAllow: /\n'); if (path === '/') return s.home ? page(r, p, { id: s.home }, 0, true) : missing(p);
  const m = /^\/([a-z0-9][a-z0-9-]*)(?:\/(\d{1,2}))?\/?$/i.exec(path); return m ? page(r, p, { slug: m[1]!.toLowerCase() }, (Number(m[2]) || 1) - 1, true) : missing(p);
}
export const OPEN = /^\/(p|f|a|c|o|u|s|i|d|pay|order|done|my|code|unlock|js|css|fonts|api\/public|healthz)(\/|$)/;
export const isOpen = (path: string) => OPEN.test(path) || OPENS.has(path.split('/')[1]!);

const FILE = /^(image\/(png|jpe?g|gif|webp|heic)|application\/(pdf|msword|zip|vnd\.[\w.+-]+|octet-stream)|text\/(plain|csv)|audio\/[\w.+-]+|video\/[\w.+-]+)$/;
/** Takes in a form: checks it, finds or makes the contact, keeps the answers and does what was set up for afterwards. */
async function take(r: FastifyRequest, p: FastifyReply, x: { at: At; scope: Scope }, load: (q: Q) => Promise<{ doc: any; form?: string; design?: string; name: string; step: number }>) {
  const b = r.body as any; await limit('form:' + r.ip, 30, 10); if (b?.website) return { msg: '' }; // a field that people never see
  const V = b?.answers && typeof b.answers === 'object' ? { ...b.answers } : {}, files: (NewFile & { q: string })[] = (Array.isArray(b?.files) ? b.files : []).slice(0, 10).map((f: any) => ({ q: String(f?.q), name: clean(f?.name, 150).replace(/[/\\\r\n"]/g, '_') || 'file', type: FILE.test(String(f?.type).toLowerCase()) ? String(f.type).toLowerCase() : 'application/octet-stream', data: Buffer.from(String(f?.data || ''), 'base64') })); if (files.some(f => f.data.length > 10e6) || files.reduce((n, f) => n + f.data.length, 0) > 25e6) fail(413, 'This file is too large'); let pay: (() => Promise<string>) | null = null, tongue = 'en', kept = false;
  const out: any = await tx(x.scope, async q => {
    const { doc, form, design, name, step } = await load(q), all = (doc.pages || []).flatMap((p: any) => p.f || []) as any[], h = await homeOf(q, x.at), lang = langOf(doc.lang || h.lang); for (const f of all) if (f.t === 'file' || f.t === 'sign') { const l = files.filter(y => y.q === f.id); if (l.length) V[f.id] = l.map(y => y.name).join(', '); else delete V[f.id] }
    const c = draw.checkForm(doc, V), end = c.stop ? null : draw.fend(doc, c.score), bad = (fields: Record<string, string>) => p.status(422).send({ error: 'Some answers need another look.', fields }); if (Object.keys(c.errors).length) return bad(c.errors); const said = (id: string) => c.answers.find(a => a.id === id)?.a;
    if (!c.answers.length) return p.status(422).send({ error: 'Some answers need another look.', fields: all[0] ? { [all[0].id]: 'Please answer this question.' } : {} });
    // Which question is about whom: what was chosen in the builder, else what the kind of question says.
    const got: Record<string, any> = {}; for (const f of all) { const v = said(f.id), to = f.map || (['email', 'phone', 'name'].includes(f.t) ? f.t : ''); if (to && to !== 'none' && v !== undefined && got[to] === undefined) got[to] = typeof v === 'boolean' ? v : answerText(v) }
    const mail = got.email && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(got.email) ? String(got.email).toLowerCase() : ''; let phone = got.phone ? String(got.phone).slice(0, 40) : '', full = clean(got.name || [got.first, got.last].filter(Boolean).join(' '), 160).trim(); let contact: string | null = null;
    // What the data rules of the account say about the form of an email address, a phone number or a number.
    const R = await rulesOf(q), wrong = R.rules.length ? (await checkAll(q, R, [{ ...got, custom: Object.fromEntries(Object.entries(got).filter(([k]) => k.startsWith('custom.')).map(([k, v]) => [k.slice(7), v])) }], { formats: true })).get(0) : undefined, at = wrong && all.find(f => (f.map || f.t) === wrong.field); if (at) return bad({ [at.id]: wrong!.why + '.' });
    const neat = tidy({ name: full, phone, company: clean(got.company, 160) }, R); full = neat.name; phone = neat.phone; got.company = neat.company;
    if (mail || phone) contact = await personFor(q, x.at, { email: mail || undefined, phone: phone || undefined, name: full, source: name.slice(0, 80) }); else if (full) contact = (await q.one('insert into contacts (agency_id, account_id, name, source) values ($1, $2, $3, $4) returning id', [x.at.agency, x.at.account, full, name.slice(0, 80)]))!.id;
    const after = doc.after || {}, defs = await q.all('select key, type, options, sensitive from custom_fields'), custom: any = {};
    for (const [k, v] of Object.entries(got)) { const f = k.startsWith('custom.') && defs.find(d => 'custom.' + d.key === k); if (!f || v === '') continue; const s = String(v); if (f.type === 'toggle') custom[f.key] = v === true || /^(true|yes|1|on)$/i.test(s); else if (f.type === 'number') { if (Number.isFinite(Number(s))) custom[f.key] = Number(s) } else if (f.type === 'select') { const o = f.options.find((o: string) => o.toLowerCase() === s.toLowerCase()); if (o) custom[f.key] = o } else if (f.type !== 'date' || /^\d{4}-\d\d-\d\d$/.test(s)) custom[f.key] = s.slice(0, 2000) }
    // A visitor can add to a contact that exists, but cannot replace what is there.
    if (contact) await q.all(`update contacts set phone = coalesce(phone, nullif($2, '')), email = coalesce(email, nullif($3, '')), company = coalesce(company, nullif($4, '')), name = case when $5 <> '' and (name = email or name = phone) then $5 else name end, custom = $6::jsonb || custom, tags = array(select distinct unnest(tags || $7::text[])), owner_id = coalesce(owner_id, (select user_id from memberships where user_id::text = $8 limit 1)), updated_at = now() where id = $1`, [contact, phone, mail, clean(got.company, 160), full, custom, c.stop ? [] : [...new Set([...tagsOf(after.tags), ...tagsOf(end?.tags)])], String(after.owner || '')]);
    await known(q, b.visitor, contact);
    const slot = all.find(f => f.t === 'booking' && said(f.id)); let when = '';
    if (slot) { const cal = isId(slot.cal) ? await calendar(q, slot.cal) : null, d = new Date(String(said(slot.id))); if (!contact) return bad({ [slot.id]: 'Please add an email address or a phone number to the form.' }); const free = cal && !isNaN(+d) && (await slots(q, cal, h.timezone, dayIn(d, h.timezone), dayIn(d, h.timezone), { rules: true })).some(y => +y === +d); if (!cal || !free) return bad({ [slot.id]: 'This time was just taken. Choose another one.' }); try { await q.all('savepoint seat'); await book(q, x.at, cal, { start: d, contact: { id: contact, name: full || mail || phone }, source: name.slice(0, 80), lang, team: true }) } catch (e) { if (e instanceof Fail && e.status === 409) { await q.all('rollback to savepoint seat'); return bad({ [slot.id]: 'This time was just taken. Choose another one.' }) } throw e } when = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: h.timezone }).format(d) }
    const answers = c.answers.map(a => ({ id: a.id, q: clean(a.q, 300), a: slot && a.id === slot.id ? when : contact && defs.some(d => d.sensitive && all.find(f => f.id === a.id)?.map === 'custom.' + d.key) ? 'Kept as a protected field' : a.a })), e = (await q.one('insert into form_entries (agency_id, account_id, form_id, design_id, contact_id, answers, score, total, lang, page, outcome) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id', [x.at.agency, x.at.account, form || null, design || null, contact, JSON.stringify(answers), c.score, c.total, lang, clean(b.page, 500) || null, c.stop ? 'Not suitable' : end ? clean(end.title, 120) || null : null]))!;
    await formSeen(q, x.at, { contact, doc, answers: c.answers, mail, phone: phone || null, page: b.page, ref: b.ref, ip: r.ip, h, lang });
    if (contact) await came(q, x.at, r, { contact, page: clean(b.page, 500) });
    for (const f of files) if (said(f.q) !== undefined) await q.all('insert into entry_files (agency_id, account_id, entry_id, question, name, type, size, data) values ($1, $2, $3, $4, $5, $6, $7, $8)', [x.at.agency, x.at.account, e.id, f.q, f.name, f.type, f.data.length, f.data]);
    if (contact && isId(after.stage) && !c.stop) { const s = await q.one('select id, pipeline_id from stages where id = $1', [after.stage]); if (s && !await q.one(`select 1 from deals where contact_id = $1 and pipeline_id = $2 and status = 'Open'`, [contact, s.pipeline_id])) await q.all(`insert into deals (agency_id, account_id, pipeline_id, stage_id, contact_id, name, value, source, owner_id, position) select $1, $2, $3, $4, c.id, $6, $7, $8, c.owner_id, (select coalesce(min(position), 0) - 1 from deals where stage_id = $4) from contacts c where c.id = $5`, [x.at.agency, x.at.account, s.pipeline_id, s.id, contact, (full || mail || phone).slice(0, 160), c.total || 0, name.slice(0, 80)]) }
    const tell = (Array.isArray(after.tell) ? after.tell : []).filter(isId).slice(0, 20); if (tell.length) for (const u of await q.all('select distinct u.email, u.lang from users u join memberships m on m.user_id = u.id where u.id = any($1::uuid[])', [tell])) await deliver(q, x.at, 'mail', `entry:${e.id}:${u.email}`, { to: u.email, from: h.name, reply: mail || undefined, subject: `${t(u.lang, 'New answers')}: ${name}`, text: answers.map(a => `${a.q}\n${answerText(a.a)}`).join('\n\n') + `\n\n${h.base}/${contact ? '#contact/' + contact : ''}` });
    // The answers are kept first. Then the payment page opens for the price in the form.
    const cents = after.pay && !c.stop && c.total! > 0 ? draw.mread(c.total, h.profile.currency || 'USD') : 0; if (cents) { tongue = lang; const m = await makeOrder(q, x.at, { items: [{ name, qty: 1, price: cents, taxed: false }], currency: h.profile.currency || 'USD', contact, entry: e.id, source: name }), back = String(b.page || ''); pay = () => payOrder(x.at, h, m.order, m.s, { email: mail || null, lang, cancel: /^https?:\/\//.test(back) ? back.slice(0, 500) : h.base }) }
    await count(q, x.at, form || design!, step, 'sent'); kept = true; const thanks = t(lang, 'Thank you. We have your answers.'); if (c.stop) return { msg: c.stop.msg || thanks }; if (end) { const go = draw.safeUrl(end.url); return { msg: end.text || after.msg || thanks, end: { title: end.title, ...(after.points ? { score: c.score, most: draw.fmost(doc), cats: draw.fcats(doc, V) } : {}), ...(/^(https?:|\/)/.test(go) ? { url: go, btn: end.btn || t(lang, 'Continue') } : {}) } } } const url = draw.safeUrl(after.url); return { msg: after.msg || thanks, ...(url && /^(https?:|\/)/.test(url) ? { next: url } : {}) };
  });
  if (kept) await converted(r, x.at); if (pay) try { return { ...out, next: await (pay as () => Promise<string>)(), out: true } } catch (e) { if (!(e instanceof Fail)) throw e; return { msg: `${out.msg}\n\n${t(tongue, e.message)}` } } return out;
}

export default async function (app: FastifyInstance) {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 256 * 1024 }, (_r, s, done) => done(null, Object.fromEntries(new URLSearchParams(String(s)))));
  app.get('/p/:slug', (r, p) => page(r, p, { slug: String((r.params as any).slug).toLowerCase() }, 0, false)); app.get('/p/:slug/:step', (r, p) => page(r, p, { slug: String((r.params as any).slug).toLowerCase() }, (Number((r.params as any).step) || 1) - 1, false));
  app.post('/unlock/:id', async (r, p) => {
    const x = await find(r, 'designs', { id: (r.params as any).id }), b = r.body as any, to = /^\/[a-z0-9/-]*$/.test(String(b?.to)) && !String(b.to).startsWith('//') ? String(b.to) : '/'; await limit(`unlock:${x.id}:${r.ip}`, 10, 15);
    const h = await tx(x.scope, q => q.one('select password from designs where id = $1', [x.id])); if (h?.password && await checkPassword(String(b?.password || ''), h.password)) put(p, 'nx-p-' + x.id, sign({ d: x.id }, 7 * 86400_000), 7); return p.redirect(to, 303);
  });
  /** Code that somebody typed into a page. It runs in a box of its own: it cannot see the page around it, and nothing of the CRM. */
  app.get('/code/:id/:step/:block', async (r, p) => {
    const z = r.params as any, x = await find(r, 'designs', { id: z.id }), b = await tx(x.scope, async q => (await blocksOf(q, (await q.one('select live from designs where id = $1', [x.id]))?.live, Number(z.step))).find((b: any) => b.id === z.block && b.t === 'Custom code')); if (!b) return fail(404, 'Not found');
    return p.type('text/html; charset=utf-8').header('content-security-policy', "sandbox allow-scripts allow-forms allow-popups; default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'").removeHeader('x-frame-options').send(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font-family:Arial,sans-serif}</style>${String(b.x || '')}`);
  });
  app.get('/f/:slug', async (r, p) => {
    let x; try { x = await find(r, 'forms', { slug: String((r.params as any).slug).toLowerCase() }) } catch (e) { if (e instanceof Fail) return missing(p); throw e }
    return html(p, await tx(x.scope, async q => drawForm(await homeOf(q, x.at), (await q.one('select id, slug, name, live from forms where id = $1', [x.id])) as any, (r.query as any).in === '1')));
  });
  app.get('/a/:id', async (r, p) => { const i = (r.params as any).id, a = isId(i) ? await tx({ scope: 'auth' }, q => q.one('select type, data from assets where id = $1', [i])) : null; if (!a) return fail(404, 'Not found'); return p.type(a.type).header('cache-control', 'public, max-age=31536000, immutable').header('cross-origin-resource-policy', 'cross-origin').header('content-security-policy', "default-src 'none'; sandbox").send(a.data) });

  /* Forms */
  const F = '/api/public/form/:slug', byForm = (r: FastifyRequest) => find(r, 'forms', { slug: String((r.params as any).slug).toLowerCase() }), question = async (q: Q, id: string, i: unknown, type: string) => ((await q.one('select live from forms where id = $1', [id]))!.live.pages || []).flatMap((p: any) => p.f || []).find((f: any) => f.id === i && f.t === type) || fail(404, 'Not found');
  app.post(F, { bodyLimit: 36 * 1024 * 1024 }, async (r, p) => { const x = await byForm(r); return take(r, p, x, async q => { const f = (await q.one('select id, name, live from forms where id = $1', [x.id]))!; return { doc: f.live, form: f.id, name: f.name, step: 0 } }) });
  app.get(F + '/times', async r => { const x = await byForm(r); await limit('times:' + r.ip, 120, 10); return await tx(x.scope, async q => { const f = await question(q, x.id, (r.query as any).q, 'booking'), c = isId(f.cal) ? await calendar(q, f.cal) : null; if (!c) return []; const z = (await homeOf(q, x.at)).timezone; return (await slots(q, c, z, dayIn(new Date(), z), dayIn(new Date(Date.now() + 28 * 86400_000), z), { rules: true })).slice(0, 600) }) });
  app.get(F + '/code', async r => { const x = await byForm(r); await limit('code:' + r.ip, 30, 10); const f = await tx(x.scope, q => question(q, x.id, (r.query as any).q, 'coupon')), c = String((r.query as any).c || '').trim().toLowerCase(), hit = [...String(f.codes || '').matchAll(/([\w-]{2,30})\s*=\s*(\d{1,3})/g)].find(m => m[1]!.toLowerCase() === c); return { off: hit ? Math.min(100, Number(hit[2])) : null } });
  app.post('/api/public/page/:id/:step/:block', { bodyLimit: 1024 * 1024 }, async (r, p) => {
    const z = r.params as any, x = await find(r, 'designs', { id: z.id }), step = Number(z.step) || 0; return take(r, p, x, async q => { const d = (await q.one('select id, name, live from designs where id = $1', [x.id]))!, b = (await blocksOf(q, d.live, step)).find((b: any) => b.id === z.block && b.t === 'Form' && !b.form); if (!b) return fail(404, 'Not found'); return { doc: { ...draw.miniForm(b), lang: d.live.meta?.lang, after: { msg: b.done, tags: b.tags, tell: b.tell, stage: b.stage } }, design: d.id, name: d.name, step } });
  });
  app.post('/api/public/hit', async r => { const b = r.body as any, what = ['seen', 'started'].includes(b?.what) ? b.what as 'seen' : null; if (!what || !isId(b.ref)) return {}; await limit('hit:' + r.ip, 300, 10); for (const tb of ['designs', 'forms'] as const) { const x = await find(r, tb, { id: b.ref }).catch(() => null); if (x) return await tx(x.scope, async q => { await count(q, x.at, x.id, Math.min(20, Math.max(0, Number(b.step) || 0)), what); const m = tb === 'designs' && what === 'seen' && !shy(r) ? await mode(q) : 'off'; return m === 'off' ? {} : { track: m, of: createHash('sha256').update(x.at.account).digest('hex').slice(0, 12) } }) } return {} });
  /** Pages that a visitor looks at, when the account wants to know and the visitor agreed. */
  app.post('/api/public/look', async r => { const b = r.body as any; if (shy(r) || !isId(b?.ref)) return {}; await guard(r); const x = await find(r, 'designs', { id: b.ref }).catch(() => null); if (x) await tx(x.scope, q => seen(q, x.at, b)).catch(() => {}); return {} });

  /* The links in emails */
  const own = async (m: { g: string; c: string }) => ({ at: { agency: m.g, account: m.c }, scope: { scope: 'account', agency: m.g, account: m.c } as Scope });
  app.get('/o/:t', async (r, p) => { const m = readLink((r.params as any).t, 'open'); if (m) await tx((await own(m)).scope, q => q.all('update messages set opened_at = coalesce(opened_at, now()), opens = opens + 1 where id = $1 and is_out', [m.m])).catch(() => {}); return p.type('image/gif').header('cache-control', 'no-store').header('cross-origin-resource-policy', 'cross-origin').send(GIF) });
  app.get('/c', async (r, p) => {
    const m = readLink((r.query as any).t, 'click'); if (!m?.u || !/^https?:\/\//.test(m.u)) return missing(p); const o = await own(m);
    await tx(o.scope, async q => { if (!await q.one('update messages set clicked_at = coalesce(clicked_at, now()), clicks = clicks + 1, opened_at = coalesce(opened_at, now()) where id = $1 and is_out returning id', [m.m])) return; await q.all('insert into clicks (agency_id, account_id, message_id, url) values ($1, $2, $3, $4) on conflict (message_id, md5(url)) do update set n = clicks.n + 1', [m.g, m.c, m.m, m.u]); const k = shy(r) ? null : (await q.one('select contact_id from messages where id = $1', [m.m]))?.contact_id; if (k) p.header('set-cookie', knownCookie(m.c, k)) }).catch(() => {}); return p.redirect(m.u, 302);
  });
  /** Opening the link changes nothing: mail programs open links to check them. The button does it, or the mail program's own "unsubscribe". */
  const leave = async (r: FastifyRequest) => { const m = readLink((r.params as any).t, 'out'); if (!m) return null; const o = await own(m); return await tx(o.scope, async q => { const h = await homeOf(q, o.at), k = await q.one('select k.id, k.no_email from messages m join contacts k on k.id = m.contact_id where m.id = $1', [m.m]); return k ? { ...o, h, k } : null }) };
  app.get('/u/:t', async (r, p) => { const x = await leave(r); if (!x) return missing(p); return html(p, x.k.no_email ? notice(x.h.lang, 'You are unsubscribed', 'You will not get these emails any more.', `<p><b>${draw.txt(x.h.name).replace(/[<&]/g, '')}</b></p>`) : notice(x.h.lang, 'Stop these emails?', 'You will not get news from us any more. Answers to your own messages still reach you.', `<p><b>${draw.txt(x.h.name).replace(/[<&]/g, '')}</b></p><form method="post"><button>${t(x.h.lang, 'Unsubscribe')}</button></form><p><a href="${prefsLink(x.h.base, { agency_id: x.at.agency, account_id: x.at.account, contact_id: x.k.id })}">${t(x.h.lang, 'Choose what you get')}</a></p>`)) });
  app.post('/u/:t', async (r, p) => { const x = await leave(r); if (!x) return missing(p); await tx(x.scope, async q => { await q.all(`select set_config('app.how', 'Link in an email', true)`); await q.all('update contacts set no_email = true, updated_at = now() where id = $1 and not no_email', [x.k.id]) }); return html(p, notice(x.h.lang, 'You are unsubscribed', 'You will not get these emails any more.')) });

  /* Websites somewhere else */
  const siteBy = (k: unknown) => /^[a-z0-9]{24}$/.test(String(k)) ? tx({ scope: 'auth' }, q => q.one(`select s.* from sites s join accounts a on a.id = s.account_id and a.status = 'Active' where s.key = $1`, [k])) : null;
  app.get('/s/:file', async (r, p) => {
    const s = await siteBy(String((r.params as any).file).replace(/\.js$/, '')); if (!s) return p.status(404).type('text/javascript').send(''); const c = s.config || {}, [o, track, nets, nums] = await tx({ scope: 'account', agency: s.agency_id, account: s.account_id }, async q => [await homeOf(q, { agency: s.agency_id, account: s.account_id }), await mode(q), await bubble(q, s.config), await swaps(q)] as const), form = c.form?.on && o.forms[c.form.id], cal = c.book?.on && (o.calendars.find(x => x.id === c.book.id) || o.calendars[0]), color = /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : '#2f5bff';
    const cfg = { base: o.base, key: s.key, color, ink: parseInt(color.slice(1, 3), 16) * .299 + parseInt(color.slice(3, 5), 16) * .587 + parseInt(color.slice(5, 7), 16) * .114 > 150 ? '#0b0e18' : '#ffffff', side: c.side, words: { close: t(o.lang, 'Close') }, form: form ? { slug: form, text: c.form.text || t(o.lang, 'Contact us') } : null, book: cal ? { slug: cal.slug, text: c.book.text || t(o.lang, 'Book a time') } : null, chat: c.chat?.on ? { text: c.chat.text || t(o.lang, 'Chat with us') } : null, nets: nets.map(x => ({ n: x.net, l: x.name, u: x.url })), netw: nets.length ? { title: c.links.title || t(o.lang, 'Chat with us'), here: t(o.lang, 'Chat here'), scan: t(o.lang, 'Scan this code with your phone, or open the chat on this computer.'), open: t(o.lang, 'Open the chat'), back: t(o.lang, 'Back') } : null, track, ...(nums.length ? { nums } : {}), ask: track === 'ask' ? { text: t(o.lang, ASK[0]!), yes: t(o.lang, ASK[1]!), no: t(o.lang, ASK[2]!) } : null };
    return p.type('text/javascript; charset=utf-8').header('cache-control', 'public, max-age=300').header('cross-origin-resource-policy', 'cross-origin').send(`(()=>{const cfg=${JSON.stringify(cfg).replace(/</g, '\\u003c')};\n${EMBED}\n})()`);
  });
  app.get('/s/:key/qr/:net', async (r, p) => {
    const s = await siteBy((r.params as any).key); if (!s) return p.status(404).send(''); const x = (await tx({ scope: 'account', agency: s.agency_id, account: s.account_id }, q => bubble(q, s.config))).find(x => x.net === (r.params as any).net); if (!x) return p.status(404).send('');
    return p.type('image/svg+xml').header('cache-control', 'public, max-age=300').header('cross-origin-resource-policy', 'cross-origin').send(qr.qrSVG(x.url, { px: 220 }));
  });
  app.post('/s/:key/hello', async (r, p) => { const s = await siteBy((r.params as any).key); if (s) { await limit('site:' + r.ip, 300, 10); const at = { agency: s.agency_id, account: s.account_id }, from = String(r.headers.origin || '').replace(/^https?:\/\/(www\.)?/, '').replace(/:\d+$/, ''); if (from === s.url.replace(/^www\./, '')) await tx({ scope: 'account', ...at }, async q => { await q.all('update sites set seen_at = now() where id = $1', [s.id]); await count(q, at, s.id, 0, 'seen') }) } return p.status(204).send() });

  app.post('/s/:key/look', async (r, p) => { const s = shy(r) ? null : await siteBy((r.params as any).key); if (s) { await guard(r); const at = { agency: s.agency_id, account: s.account_id }, from = String(r.headers.origin || '').replace(/^https?:\/\/(www\.)?/, '').replace(/:\d+$/, ''); let b: any = null; try { b = JSON.parse(String(r.body)) } catch {} if (b && from === s.url.replace(/^www\./, '')) await tx({ scope: 'account', ...at }, q => seen(q, at, b)).catch(() => {}) } return p.status(204).send() });

  /** Another program starts an automation: a shop, a form of another company, Zapier, Make. */
  app.post('/hooks/flow/:hook', { bodyLimit: 256 * 1024 }, async r => {
    const k = String((r.params as any).hook), w = /^[0-9a-f]{40}$/.test(k) ? await tx({ scope: 'auth' }, q => q.one(`select w.id, w.version, w.agency_id, w.account_id from workflows w join accounts a on a.id = w.account_id and a.status = 'Active' where w.hook = $1 and w.is_on and w.deleted_at is null`, [k])) : null; if (!w) return fail(404, 'Not found'); await limit('hook:' + w.id, 600, 5);
    const b = r.body && typeof r.body === 'object' ? r.body as any : {}, seek = (o: any, re: RegExp, deep = 0): string => { if (!o || typeof o !== 'object' || deep > 3) return ''; for (const [x, v] of Object.entries(o)) if (re.test(x) && (typeof v === 'string' || typeof v === 'number') && String(v).trim()) return String(v).trim(); for (const v of Object.values(o)) { const s = seek(v, re, deep + 1); if (s) return s } return '' };
    const at = { agency: w.agency_id, account: w.account_id }, mail = seek(b, /^(e-?mail|email_?address)$/i).toLowerCase(), phone = seek(b, /^(phone|mobile|tel|telephone|phone_?number)$/i).slice(0, 40), name = seek(b, /^(name|full_?name)$/i) || [seek(b, /^first_?name$/i), seek(b, /^last_?name$/i)].filter(Boolean).join(' '), good = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(mail); if (!good && phone.replace(/\D/g, '').length < 7) return fail(400, 'Send an email address or a phone number, so that the contact can be found');
    return await tx({ scope: 'account', ...at }, async q => { const contact = (await personFor(q, at, { email: good ? mail : undefined, phone: phone || undefined, name, source: 'Webhook' }))!; await q.all(`update contacts set phone = coalesce(phone, nullif($2, '')), email = coalesce(email, nullif($3, '')), name = case when $4 <> '' and (name = email or name = phone) then $4 else name end where id = $1`, [contact, phone, good ? mail : '', name.slice(0, 160)]); const text = JSON.stringify(b); return { ok: true, started: !!await start(q, at, w as any, contact, { data: { hook: text.length > 50000 ? {} : b } }) } });
  });
}
