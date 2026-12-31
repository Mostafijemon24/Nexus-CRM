// Winning new clients: a list of businesses, a check of their website, and a report that they can open and print.
import type { FastifyInstance } from 'fastify';
import { service, connection } from '../connections.ts';
import { tx } from '../db.ts';
import { esc } from '../draw.ts';
import { agency, audit, email, fail, id, limit, maybe, oneOf, site, text, zone } from '../http.ts';
import { good } from '../out.ts';
import { room } from '../pay/plans.ts';
import { html, missing } from '../routes/public.ts';
import { langOf, t } from '../words.ts';
import { CHECKS, lookAt, type Audit } from './audit.ts';
import { fileOf } from './reports.ts';
import { agencyMail, homeUrl, langIn, page, sheet, SYS } from './base.ts';

const PLACES = 'https://places.googleapis.com/v1/places:searchText', find = async (key: string, q: string, n = 20) => good(await (await import('../out.ts')).out(PLACES, { json: { textQuery: q, pageSize: n }, headers: { 'x-goog-api-key': key, 'x-goog-fieldmask': 'places.id,places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.websiteUri,places.rating,places.userRatingCount' } }), 'Google did not accept this key');
service('google-places', { name: 'Google Places', about: 'Finds businesses by trade and city, with their phone number and website.', icon: 'map-pin', level: 'agency', keys: [['key', 'API key', true, 'In the Google Cloud console: turn on Places API (New), then make an API key.']], check: async u => { await find(u.secret.key, 'bakery in Berlin', 1); return { label: 'Google Places' } }, approval: 'Google charges your own account for each search. Its terms limit how long you may keep what it returns, so save only businesses you really want to contact.' });

const STATES = ['New', 'Sent', 'Replied', 'Won', 'Lost'] as const, COLS = `id, name, city, website, email, phone, industry, note, status, contacted_at, score, audited_at, code, seen_at, seen, account_id, source, created_at`;
const web = (v: unknown) => { const s = maybe(v, 'website', 300); if (!s) return null; let u: URL; try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s) } catch { return fail(400, 'Enter a web address such as business.com', 'website') } if (!u.hostname.includes('.') || u.username) fail(400, 'Enter a web address such as business.com', 'website'); return u.host + (u.pathname === '/' ? '' : u.pathname) };
const read = (b: any) => [text(b?.name, 'the business', 120, 1, 'name'), maybe(b.city, 'city', 80), web(b.website), b.email ? email(b.email) : null, maybe(b.phone, 'phone', 40), maybe(b.industry, 'industry', 60), maybe(b.note, 'note', 4000)];
/** The report as people see it. */
export const auditBody = (a: Audit, name: string, lang: string) => { const w = (s: string) => esc(t(lang, s)), bad = a.checks.filter(c => !c.ok).sort((x, y) => CHECKS[y.key]![1] - CHECKS[x.key]![1]), ok = a.checks.filter(c => c.ok), row = (c: Audit['checks'][number]) => { const k = CHECKS[c.key]!; return `<li class="${c.ok ? '' : 'no'}"><b>${w(k[c.ok ? 2 : 3])}</b>${c.note ? ` <span class="mut">${esc(c.note)}</span>` : ''}${c.ok ? '' : `<small>${w(k[4])}</small>`}</li>` }; return `<h1>${w('Website check')}</h1><p class="mut">${esc(name)} · ${esc(a.url)} · ${esc(new Intl.DateTimeFormat(lang, { dateStyle: 'long' }).format(new Date(a.at)))}</p><div class="ring"><b>${a.score}</b><span>${w('of 100 points')}</span></div>${a.areas.map(x => `<div style="display:flex;justify-content:space-between"><span>${w(x.name)}</span><b>${x.score}</b></div><div class="barr"><i style="width:${x.score}%"></i></div>`).join('')}${bad.length ? `<h2>${w('What to improve first')}</h2><ul class="ck">${bad.map(row).join('')}</ul>` : ''}${ok.length ? `<h2>${w('What works well')}</h2><ul class="ck">${ok.map(row).join('')}</ul>` : ''}<footer>${w('This check looked at the start page only. It says nothing about the place in search results.')}</footer>` };

export default async function (app: FastifyInstance) {
  const P = '/api/agency/prospects';
  app.get(P, async r => {
    const c = await agency(r), x = r.query as any, like = String(x.q || '').trim() ? `%${String(x.q).trim().slice(0, 80).replace(/[\\%_]/g, '\\$&')}%` : null, v = [like, STATES.includes(x.status) ? x.status : null], w = 'where ($1::text is null or name ilike $1 or city ilike $1 or website ilike $1 or email ilike $1) and ($2::text is null or status = $2)';
    return await tx(c.scope, async q => ({ rows: await q.all(`select ${COLS} from ag_prospects ${w} order by created_at desc, id limit 50 offset $3`, [...v, page(r)]), total: (await q.one(`select count(*) as n from ag_prospects ${w}`, v))!.n, base: homeUrl(c.agency) + '/website-check/', find: !!await q.one(`select 1 from connections where kind = 'google-places'`) }));
  });
  app.post(P, async r => { const c = await agency(r), v = read(r.body), b = r.body as any; return await tx(c.scope, async q => { if ((await q.one('select count(*) as n from ag_prospects'))!.n >= 20000) fail(409, 'This list is full. Delete old businesses first.'); return await q.one(`insert into ag_prospects (agency_id, name, city, website, email, phone, industry, note, place, source) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (agency_id, place) do update set name = excluded.name returning id`, [c.agency.id, ...v, maybe(b.place, 'place', 200), b.place ? 'Google Places' : 'By hand']) }) });
  app.put(P + '/:id', async r => { const c = await agency(r), b = r.body as any; const x = await tx(c.scope, q => q.one(`update ag_prospects set name = $2, city = $3, audit = case when website is distinct from $4 then null else audit end, score = case when website is distinct from $4 then null else score end, website = $4, email = $5, phone = $6, industry = $7, note = $8, contacted_at = case when $9 <> 'New' then coalesce(contacted_at, now()) else contacted_at end, status = $9 where id = $1 returning id`, [id((r.params as any).id), ...read(b), oneOf(b.status || 'New', STATES, 'a status')])); return x || fail(404, 'Not found') });
  app.delete(P + '/:id', async r => { const c = await agency(r); return await tx(c.scope, q => q.one('delete from ag_prospects where id = $1 returning id', [id((r.params as any).id)])) || fail(404, 'Not found') });
  app.post(P + '/find', async r => {
    const c = await agency(r), b = r.body as any, s = `${text(b?.what, 'what you are looking for', 80, 2, 'what')} in ${text(b.city, 'a city', 80, 2, 'city')}`; await limit('places:' + c.agency.id, 60, 60); const u = await connection({ agency: c.agency.id }, 'google-places'); if (!u) return fail(409, 'Connect Google Places first');
    let l: any[]; try { l = (await find(u.secret.key, s)).places || [] } catch (e) { return fail(400, (e as Error).message) } const have = new Set((await tx(c.scope, q => q.all('select place from ag_prospects where place = any($1)', [l.map(p => p.id)]))).map(x => x.place));
    return { rows: l.map(p => ({ place: p.id, name: p.displayName?.text || '', address: p.formattedAddress || '', phone: p.nationalPhoneNumber || '', website: p.websiteUri || '', rating: p.rating ?? null, reviews: p.userRatingCount || 0, have: have.has(p.id) })) };
  });
  const one = async (c: { scope: any }, i: string) => await tx(c.scope, q => q.one(`select ${COLS}, audit from ag_prospects where id = $1`, [id(i)])) || fail(404, 'Not found');
  app.get(P + '/:id', async r => { const c = await agency(r), x = await one(c, (r.params as any).id); return { ...x, base: homeUrl(c.agency) + '/website-check/', words: CHECKS } });
  app.post(P + '/:id/audit', async r => {
    const c = await agency(r), x = await one(c, (r.params as any).id); if (!x.website) fail(400, 'Enter the website of this business first', 'website'); await limit('audit:' + c.agency.id, 60, 60);
    let a: Audit; try { a = await lookAt(x.website) } catch (e) { return fail(400, `The website could not be checked: ${(e as Error).message}`.slice(0, 250)) } await tx(c.scope, q => q.all('update ag_prospects set audit = $2, score = $3, audited_at = now() where id = $1', [x.id, a, a.score])); return { score: a.score };
  });
  app.post(P + '/:id/send', async r => {
    const c = await agency(r), b = r.body as any, x = await one(c, (r.params as any).id), to = email(b?.email), subject = text(b.subject, 'a subject', 150, 1, 'subject'), body = text(b.text, 'a text', 5000, 1, 'text'); if (!x.audit) fail(409, 'Check the website first'); await limit('prospect-mail:' + c.agency.id, 50, 1440); await limit('prospect:' + x.id, 1, 5);
    const l = langOf(langIn(r)), files = await fileOf(() => tx(SYS, q => sheet(q, c.agency, { lang: l, title: t(l, 'Website check'), body: auditBody(x.audit, x.name, l) }))), e = await agencyMail(c.agency, { to, subject, files, text: `${body}\n\n${homeUrl(c.agency)}/website-check/${x.code}`, replyTo: c.me.email }); if (e) return fail(502, e);
    await tx(c.scope, async q => { await q.all(`update ag_prospects set email = $2, status = case when status = 'New' then 'Sent' else status end, contacted_at = now() where id = $1`, [x.id, to]); await audit(q, r, c.me, 'Sent a website check', x.name, { agency: c.agency.id }) }); return {};
  });
  app.post(P + '/:id/win', async r => {
    const c = await agency(r), z = zone((r.body as any)?.timezone || 'UTC'); return await tx(c.scope, async q => { const x = await q.one('select name, email, phone, city, website, account_id from ag_prospects where id = $1 for update', [id((r.params as any).id)]); if (!x) return fail(404, 'Not found'); if (x.account_id && await q.one('select 1 from accounts where id = $1', [x.account_id])) fail(409, 'This business has a sub-account already'); await room(q, c.agency.id, null, 'accounts'); const a = (await q.one('insert into accounts (agency_id, name, timezone, profile) values ($1, $2, $3, $4) returning id', [c.agency.id, x.name.slice(0, 80), z, { email: x.email, phone: x.phone, city: x.city, website: x.website }]))!; await q.all(`update ag_prospects set status = 'Won', account_id = $2 where id = $1`, [id((r.params as any).id), a.id]); await audit(q, r, c.me, 'Created a sub-account', x.name, { agency: c.agency.id, account: a.id }); return a });
  });

  app.get('/website-check/:code', async (r, p) => {
    const s = await site(r), l = langOf(langIn(r)), code = String((r.params as any).code); if (s.kind !== 'agency' || s.agency.status !== 'Active' || !/^[0-9a-f]{36}$/.test(code)) return missing(p, l); await limit('report:' + r.ip, 120, 10);
    const h = await tx(SYS, async q => { const x = await q.one('select id, name, audit from ag_prospects where code = $1 and agency_id = $2 and audit is not null', [code, s.agency.id]); if (!x) return null; await q.all(`update ag_prospects set seen = seen + 1, seen_at = now() where id = $1 and (seen_at is null or seen_at < now() - interval '1 minute')`, [x.id]); return await sheet(q, s.agency, { lang: l, title: t(l, 'Website check'), body: auditBody(x.audit, x.name, l) }) }); return h ? html(p, h) : missing(p, l);
  });
}
