// Platform owner: agencies. Agency: sub-accounts, brand, domain. Sub-account: profile, custom fields. Everyone: audit log.
import { names } from '../gaps/look.ts';
import type { FastifyInstance } from 'fastify';
import { resolveCname, resolveTxt } from 'node:dns/promises';
import { baseHost, urlFor } from '../config.ts';
import { tx } from '../db.ts';
import { account, agency, audit, email, fail, id, isId, maybe, oneOf, platform, text, zone, agencyHost } from '../http.ts';
import { makeAgency, sendLink, slug } from './auth.ts';
import { canMail, mail } from '../mail.ts';
import { backupNow, load } from '../backup/engine.ts';
import { assign, room } from '../pay/plans.ts';
import { NOT, rights, tops } from '../profile/base.ts';
import { readLogin } from '../profile/agency.ts';

const COLOR = /^#[0-9a-f]{6}$/i;
/** Logos are kept as small PNG, JPG or WEBP pictures. The first bytes must match, so nothing else gets in (SVG can carry scripts). */
export const logo = (v: unknown, field = 'logo') => {
  if (!v) return null; const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(v)); if (!m) return fail(400, 'Choose a PNG, JPG or WEBP picture', field);
  const b = Buffer.from(m[2]!, 'base64'); if (b.length > 200_000) fail(400, 'Use a logo smaller than 200 KB', field);
  const ok = m[1] === 'png' ? b.readUInt32BE(0) === 0x89504e47 : m[1] === 'jpeg' ? b.readUInt16BE(0) === 0xffd8 : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP';
  return ok ? String(v) : fail(400, 'Choose a PNG, JPG or WEBP picture', field);
};
/** An address that people can open. Nothing else gets into a link. */
const web = (v: unknown, field: string) => { const s = String(v ?? '').trim(); if (!s) return null; try { const u = new URL(s); if (/^https?:$/.test(u.protocol) && s.length <= 500) return u.href } catch {} return fail(400, 'Enter a full web address', field) };
/** Everything an agency shows under its own name. What was not sent stays as it is. */
function brandOf(b: any, old: any) {
  const has = (k: string) => b[k] !== undefined, L = b.login || {}, colour = (v: unknown, f: string) => !v ? null : COLOR.test(String(v)) ? String(v).toLowerCase() : fail(400, 'Choose a colour', f), n = { ...old };
  if (has('sender')) n.sender = maybe(b.sender, 'sender', 80); if (has('support')) n.support = b.support ? email(b.support, 'support') : null; if (has('terms')) n.terms = web(b.terms, 'terms'); if (has('privacy')) n.privacy = web(b.privacy, 'privacy'); if (has('hide')) n.hide = !!b.hide; if (has('join')) n.join = maybe(b.join, 'join', 500);
  if (has('login')) n.login = readLogin({ ...old?.login, ...L }); if (has('css')) n.css = maybe(b.css, 'css', 20000);
  if (has('menu')) n.menu = [...new Set((Array.isArray(b.menu) ? b.menu : []).map(String).filter((x: string) => /^[a-z-]{2,30}$/.test(x)))].slice(0, 60);
  if (has('links')) n.links = (Array.isArray(b.links) ? b.links : []).slice(0, 10).map((x: any) => ({ name: text(x?.name, 'a name', 40, 1, 'links'), url: web(x.url, 'links') || fail(400, 'Enter a full web address', 'links') }));
  for (const k of ['dark', 'icon']) if (has(k)) n[k] = logo(b[k], k); if (has('names')) n.names = names(b.names); if (has('foot')) n.foot = maybe(b.foot, 'foot', 200); if (has('plain')) n.plain = !!b.plain; return n;
}
const keyset = (r: any) => { const n = Number(r.query?.before); return Number.isSafeInteger(n) && n > 0 ? n : null };

export default async function (app: FastifyInstance) {
  // Platform owner
  app.get('/api/platform/agencies', async r => { const c = await platform(r); return (await tx(c.scope, q => q.all(`select a.id, a.name, a.slug, a.custom_domain, a.domain_ok, a.status, a.created_at, (select count(*)::int from accounts where agency_id = a.id) as accounts, (select count(distinct user_id)::int from memberships where agency_id = a.id) as people, (select u.email from memberships m join users u on u.id = m.user_id where m.agency_id = a.id and m.role = 'owner' order by m.created_at limit 1) as owner, plan_of(a.id, null) as plan from agencies a order by a.created_at desc`))).map(a => ({ ...a, url: urlFor(agencyHost(a)) })) });
  app.post('/api/platform/agencies', async r => {
    const c = await platform(r), b = r.body as any, to = email(b?.email), name = text(b.name, 'agency name', 80, 1, 'name'), address = slug(b.slug);
    const o = await tx(c.scope, async q => { const a = await makeAgency(q, r, null, name, address, c.me); return { a, link: await sendLink(q, { kind: 'invite', email: to, host: agencyHost(a), hours: 168, by: c.me.id, agency: a.id, role: 'owner' }) } });
    const sent = canMail() && await mail(to, `Your agency ${name} is ready`, `Open this link to set your password and start. It works for 7 days.\n\n${o.link}`);
    return { id: o.a.id, link: o.link, sent };
  });
  app.post('/api/platform/agencies/:id/status', async r => { const c = await platform(r), s = oneOf((r.body as any)?.status, ['Active', 'Suspended'] as const, 'a status'); await tx(c.scope, async q => { const a = await q.one('update agencies set status = $2 where id = $1 returning id, name', [id((r.params as any).id), s]); if (!a) return fail(404, 'Not found'); await audit(q, r, c.me, s === 'Active' ? 'Turned the agency on' : 'Suspended the agency', a.name, { agency: a.id }) }); return {} });
  app.delete('/api/platform/agencies/:id', async r => {
    const c = await platform(r); await tx(c.scope, async q => { const a = await q.one('select id, name from agencies where id = $1', [id((r.params as any).id)]); if (!a) return fail(404, 'Not found'); if ((r.body as any)?.name !== a.name) fail(400, 'Type the exact name to delete it', 'name'); await q.all('delete from agencies where id = $1', [a.id]); await audit(q, r, c.me, 'Deleted the agency', a.name) }); return {};
  });
  app.get('/api/platform/audit', async r => { const c = await platform(r); return await tx(c.scope, q => q.all(`select l.id, l.at, l.who, l.action, l.item, host(l.ip) as ip, a.name as place from audit_log l left join agencies a on a.id = l.agency_id where ($1::bigint is null or l.id < $1) and l.account_id is null order by l.id desc limit 50`, [keyset(r)])) });
  app.get('/api/platform/settings', async r => { const c = await platform(r); return Object.fromEntries((await tx(c.scope, q => q.all('select key, value from settings'))).map(x => [x.key, x.value])) });
  app.put('/api/platform/settings', async r => { const c = await platform(r), b = r.body as any; await tx(c.scope, async q => { for (const [k, v] of [['name', text(b?.name, 'name', 60)], ['signup', !!b.signup], ...(b.access ? [['access', { need: !!b.access.need, trial: Math.min(365, Math.max(0, Math.floor(Number(b.access.trial)) || 0)) }]] as const : [])] as const) await q.all('insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value', [k, JSON.stringify(v)]); await audit(q, r, c.me, 'Changed the platform settings') }); return {} });

  // Agency
  app.get('/api/agency', async r => { const c = await agency(r); const a = await tx(c.scope, q => q.one('select id, name, slug, custom_domain, domain_ok, domain_token, brand from agencies where id = $1', [c.agency.id])); return { ...a, base: baseHost, address: `${a.slug}.${baseHost}` } });
  app.put('/api/agency', async r => {
    const c = await agency(r), b = r.body as any, name = text(b?.name, 'name', 80), color = String(b.color || '#2f5bff'); if (!COLOR.test(color)) fail(400, 'Choose a colour', 'color');
    const brand = { ...brandOf(b, c.agency.brand), color: color.toLowerCase(), logo: b.logo === undefined ? c.agency.brand.logo || null : logo(b.logo) };
    await tx(c.scope, async q => { const may = await tops(q), was = c.agency.brand as any; for (const [k, l] of [['brand', ['color', 'logo', 'dark', 'icon']], ['login', ['login']], ['css', ['css']]] as const) if (!may[k]) for (const f of l) (brand as any)[f] = was[f] ?? null; await q.all('update agencies set name = $2, brand = $3 where id = $1', [c.agency.id, name, brand]); await audit(q, r, c.me, 'Changed the brand', name, { agency: c.agency.id }) }); return {};
  });
  app.put('/api/agency/slug', async r => {
    const c = await agency(r), s = slug((r.body as any)?.slug); if (c.role !== 'owner') fail(403, 'Only an owner can do this');
    await tx({ scope: 'auth' }, async q => { if (await q.one('select 1 from agencies where slug = $1 and id <> $2', [s, c.agency.id])) fail(409, 'This address is taken. Try another.', 'slug'); await q.all('update agencies set slug = $2 where id = $1', [c.agency.id, s]); await audit(q, r, c.me, 'Changed the address', s, { agency: c.agency.id }) });
    return { url: urlFor(`${s}.${baseHost}`) };
  });
  app.put('/api/agency/domain', async r => {
    const c = await agency(r), d = String((r.body as any)?.domain || '').toLowerCase().trim(); if (c.role !== 'owner') fail(403, 'Only an owner can do this');
    if (d && (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(d) || d === baseHost || d.endsWith('.' + baseHost))) fail(400, 'Enter a domain such as app.yourcompany.com', 'domain');
    await tx({ scope: 'auth' }, async q => {
      // A name that somebody typed but never proved must not block its real owner.
      const o = d && await q.one('select id, domain_ok from agencies where custom_domain = $1 and id <> $2', [d, c.agency.id]); if (o?.domain_ok) fail(409, 'This domain is already in use', 'domain'); if (o) await q.all('update agencies set custom_domain = null where id = $1', [o.id]);
      await q.all('update agencies set domain_ok = domain_ok and custom_domain is not distinct from $2, custom_domain = $2 where id = $1', [c.agency.id, d || null]); await audit(q, r, c.me, 'Changed the domain', d || 'none', { agency: c.agency.id });
    }); return {};
  });
  app.post('/api/agency/domain/check', async r => {
    const c = await agency(r), a = await tx(c.scope, q => q.one('select custom_domain, domain_token from agencies where id = $1', [c.agency.id])); if (!a.custom_domain) return fail(400, 'Enter a domain first', 'domain');
    const txt = (await resolveTxt('_nexus.' + a.custom_domain).catch(() => [])).some(x => x.join('') === a.domain_token), cname = (await resolveCname(a.custom_domain).catch(() => [])).some(x => x.replace(/\.$/, '') === `${c.agency.slug}.${baseHost}`);
    if (txt) await tx(c.scope, async q => { await q.all('update agencies set domain_ok = true where id = $1 and custom_domain = $2', [c.agency.id, a.custom_domain]); await audit(q, r, c.me, 'Connected a domain', a.custom_domain, { agency: c.agency.id }) });
    return { txt, cname };
  });
  app.get('/api/agency/accounts', async r => { const c = await agency(r); return await tx(c.scope, q => q.all(`select a.id, a.name, a.status, a.tags, a.timezone, a.created_at, a.profile->>'email' as email, (select count(*)::int from memberships where account_id = a.id) as people, plan_of(a.agency_id, a.id) as plan, (select (w.balance + w.credit)::float8 from wallets w where w.account_id = a.id) as wallet from accounts a order by a.created_at desc`)) });
  app.post('/api/agency/accounts', async r => { const c = await agency(r), b = r.body as any, a = await tx(c.scope, async q => { await room(q, c.agency.id, null, 'accounts'); const a = await q.one('insert into accounts (agency_id, name, timezone, profile) values ($1, $2, $3, $4) returning id', [c.agency.id, text(b?.name, 'business name', 80, 1, 'name'), zone(b.timezone || 'UTC'), { email: maybe(b.email, 'email', 254), phone: maybe(b.phone, 'phone', 40) }]); await audit(q, r, c.me, 'Created a sub-account', b.name, { agency: c.agency.id, account: a!.id }); return a! as { id: string } });
    if (isId(b.plan)) await assign({ agency: c.agency.id, account: a.id }, { plan: b.plan, free: !!b.free });
    if (isId(b.snapshot)) { const s = await tx(c.scope, q => q.one('update snapshots set used = used + 1 where id = $1 returning name, data', [b.snapshot])); if (s) await load(c.agency.id, a.id, s.name, s.data, c.me.name) } return a;
  });
  app.post('/api/agency/accounts/:id/status', async r => { const c = await agency(r), s = oneOf((r.body as any)?.status, ['Active', 'Suspended'] as const, 'a status'); await tx(c.scope, async q => { const a = await q.one('update accounts set status = $2 where id = $1 returning id, name', [id((r.params as any).id), s]); if (!a) return fail(404, 'Not found'); await audit(q, r, c.me, s === 'Active' ? 'Turned the account on' : 'Suspended the account', a.name, { agency: c.agency.id, account: a.id }) }); return {} });
  app.delete('/api/agency/accounts/:id', async r => {
    const c = await agency(r); if (c.role !== 'owner') fail(403, 'Only an owner can do this');
    const a = await tx(c.scope, q => q.one('select id, name from accounts where id = $1', [id((r.params as any).id)])); if (!a) return fail(404, 'Not found'); if ((r.body as any)?.name !== a.name) fail(400, 'Type the exact name to delete it', 'name');
    // A last copy is made first. It stays for 30 days, so the account can be brought back from the Backups screen.
    await backupNow({ level: 'account', agency: c.agency.id, account: a.id });
    await tx(c.scope, async q => { await q.all('delete from accounts where id = $1', [a.id]); await audit(q, r, c.me, 'Deleted a sub-account', a.name, { agency: c.agency.id }) }); return {};
  });
  app.get('/api/agency/audit', async r => { const c = await agency(r); return await tx(c.scope, q => q.all('select l.id, l.at, l.who, l.action, l.item, host(l.ip) as ip, a.name as place from audit_log l left join accounts a on a.id = l.account_id where ($1::bigint is null or l.id < $1) order by l.id desc limit 50', [keyset(r)])) });

  // Sub-account
  const P = ['legal', 'email', 'phone', 'website', 'address', 'city', 'country', 'currency', 'lang'] as const;
  app.get('/api/accounts/:acc/profile', async r => { const c = await account(r); return { name: c.account.name, timezone: c.account.timezone, ...c.account.profile, can: c.admin } });
  app.put('/api/accounts/:acc/profile', async r => { const c = await account(r, 'admin'), b = r.body as any; await tx(c.scope, async q => { if (!c.top && !(await rights(q, c.agency.id, c.account.id)).info) fail(403, NOT); await q.all('update accounts set name = $2, timezone = $3, profile = profile || $4 where id = $1', [c.account.id, text(b?.name, 'business name', 80, 1, 'name'), zone(b.timezone), Object.fromEntries(P.map(k => [k, maybe(b[k], k, 300)]))]); await audit(q, r, c.me, 'Changed the business profile', b.name, { agency: c.agency.id, account: c.account.id }) }); return {} });
  app.get('/api/accounts/:acc/audit', async r => { const c = await account(r, 'admin'); return await tx(c.scope, q => q.all('select id, at, who, action, item, host(ip) as ip from audit_log where ($1::bigint is null or id < $1) order by id desc limit 50', [keyset(r)])) });

  app.get('/api/accounts/:acc/fields', async r => { const c = await account(r); return await tx(c.scope, q => q.all('select id, key, label, type, options, sensitive, seen_role, seen_by, calc from custom_fields order by position, created_at')) });
  app.post('/api/accounts/:acc/fields', async r => {
    const c = await account(r, 'admin'), b = r.body as any, label = text(b?.label, 'field name', 60, 1, 'label'), type = oneOf(b.type, ['text', 'number', 'date', 'select', 'toggle'] as const, 'a type'), options = type === 'select' ? [...new Set((Array.isArray(b.options) ? b.options : []).map((x: unknown) => String(x).trim().slice(0, 80)).filter(Boolean))].slice(0, 100) : [];
    if (type === 'select' && options.length < 2) fail(400, 'Write at least two choices', 'options');
    return await tx(c.scope, async q => {
      await q.all('select 1 from accounts where id = $1 for update', [c.account.id]); const have = await q.all('select key from custom_fields'); if (have.length >= 100) fail(400, 'You can have up to 100 fields');
      const root = (label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '') || 'field').slice(0, 34); let key = root; for (let n = 2; have.some(x => x.key === key); n++) key = root + '_' + n;
      const f = await q.one('insert into custom_fields (agency_id, account_id, key, label, type, options, position) values ($1, $2, $3, $4, $5, $6, $7) returning id, key', [c.agency.id, c.account.id, key, label, type, options, have.length]); await audit(q, r, c.me, 'Added a custom field', label, { agency: c.agency.id, account: c.account.id }); return f;
    });
  });
  app.delete('/api/accounts/:acc/fields/:id', async r => { const c = await account(r, 'admin'); await tx(c.scope, async q => { const f = await q.one('delete from custom_fields where id = $1 returning key, label', [id((r.params as any).id)]); if (!f) return fail(404, 'Not found'); await q.all('update contacts set custom = custom - $1::text where custom ? $1::text', [f.key]); await audit(q, r, c.me, 'Deleted a custom field', f.label, { agency: c.agency.id, account: c.account.id }) }); return {} });
}
