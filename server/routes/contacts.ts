import type { FastifyInstance } from 'fastify';
import { bookingsOf, today } from './calendar.ts';
import { counts, tasksOf } from './tasks.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, email, fail, id, isId, maybe, own, text } from '../http.ts';
import { room } from '../pay/plans.ts';
import { fx } from '../more1/rates.ts';
import { csvCell, parseCsv } from '../csv.ts';
import { check, checkAll, rulesOf, tidy } from '../people/clean.ts';
import { once } from '../mobile/once.ts';
import { SHOP_IS } from '../books/who.ts';

export type Field = { key: string; label: string; type: string; options: string[] };
const fields = (q: Q) => q.all<Field>('select key, label, type, options, sensitive, calc from custom_fields order by position, created_at');
const tags = (v: unknown) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,;]/)).map(x => String(x).trim().slice(0, 40)).filter(Boolean))].slice(0, 50);
const day = (s: string) => /^\d{4}-\d\d-\d\d$/.test(s) && !isNaN(Date.parse(s));
/** Turns what was typed into the type of the field. Returns undefined when it does not fit. */
export const cast = (f: Field, v: unknown) => { const s = String(v ?? '').trim(); if (f.type === 'toggle') return v === true || /^(true|yes|1|on)$/i.test(s); if (!s) return null; if (f.type === 'number') { const n = Number(s.replace(/,/g, '')); return Number.isFinite(n) ? n : undefined } if (f.type === 'date') return day(s) ? s : undefined; if (f.type === 'select') return f.options.find(o => o.toLowerCase() === s.toLowerCase()); return s.slice(0, 2000) };
const custom = (fs: Field[], b: any) => { const o: any = {}; for (const f of fs) if (b && f.key in b) { const v = cast(f, b[f.key]); if (v === undefined) fail(400, 'This does not fit the field', f.key); if (v !== null) o[f.key] = v } return o };
const SORT: Record<string, string> = { score: 'c.score desc, c.id', new: 'c.created_at desc, c.id', name: 'lower(c.name), c.id', updated: 'c.updated_at desc, c.id' };
const MINE = '($1::uuid is null or c.owner_id = $1)';
/** Who can be reached how. */
const wrote = (n: string) => `exists (select 1 from net_people n where n.contact_id = c.id and n.channel = '${n}')`, REACH: Record<string, string> = { wa: `not c.no_wa and (c.phone is not null or ${wrote('WhatsApp')})`, wrote_wa: wrote('WhatsApp'), no_wa: 'c.no_wa', fb: `not c.no_dm and ${wrote('Facebook')}`, ig: `not c.no_dm and ${wrote('Instagram')}`, tk: `not c.no_dm and ${wrote('TikTok')}` };
/** The contacts that a search and its filters mean. Bulk actions use the same, so that both always mean the same people. */
export const pick = (z: any, mine: string | null) => {
  const v: unknown[] = [mine], w = [MINE, z.deleted ? 'c.deleted_at is not null' : 'c.deleted_at is null'], add = (sql: string, x: unknown) => { v.push(x); w.push(sql.replace('?', '$' + v.length)) };
  for (const t of String(z.q || '').toLowerCase().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 5)) add('c.search like ?', `%${t.replace(/[\\%_]/g, '\\$&')}%`);
  if (z.tag) add('c.tags @> array[?]', String(z.tag)); if (z.owner === 'none') w.push('c.owner_id is null'); else if (z.owner && isId(z.owner)) add('c.owner_id = ?', z.owner); if (isId(z.company)) add('c.company_id = ?', z.company);
  if (REACH[z.reach]) w.push(REACH[z.reach]!); if (SHOP_IS[z.shop]) w.push(SHOP_IS[z.shop]!);
  if (z.score !== undefined && z.score !== '' && Number.isFinite(Number(z.score))) add('c.score >= ?', Math.max(-2e9, Math.min(2e9, Math.round(Number(z.score))))); return { v, w: w.join(' and ') };
};

export default async function (app: FastifyInstance) {
  const B = '/api/accounts/:acc/contacts';
  const owner = async (q: Q, v: unknown) => { if (!v) return null; if (!isId(v) || !(await q.one('select 1 from memberships where user_id = $1', [v]))) fail(400, 'Choose somebody from the team', 'owner_id'); return v as string };
  const read = async (q: Q, b: any) => { const rules = await rulesOf(q); return { ...tidy({ name: text(b?.name, 'name', 160), phone: maybe(b.phone, 'phone', 40), company: maybe(b.company, 'company', 160), source: maybe(b.source, 'source', 80) }, rules), email: b.email ? email(b.email) : null, tags: tags(b.tags), custom: custom(await fields(q), b.custom), no: [!!b.no_sms, !!b.no_email, !!b.no_calls, !!b.no_wa, !!b.no_dm], rules } };
  const filter = (r: any, mine: string | null) => pick(r.query, mine);

  app.get('/api/accounts/:acc/dashboard', async r => {
    const c = await account(r), mine = c.onlyMine ? c.me.id : null, totp = await tx({ scope: 'auth' }, q => q.one('select totp_on from user_secrets where user_id = $1', [c.me.id]));
    return await tx(c.scope, async q => ({
      today: await today(q, mine, c.account.timezone), tasks: await counts(q, mine, c.account.timezone, c.me.id), deals: await q.one(`select count(*)::int as n, coalesce(sum(value), 0)::float8 as value from deals where status = 'Open' and ($1::uuid is null or owner_id = $1)`, [mine]), fxc: await fx(q, c.agency.id, c.account.profile?.currency || 'USD', (r.query as any).cur), calendars: (await q.one('select count(*)::int n from calendars where deleted_at is null')).n,
      ...await q.one(`select count(*)::int total, (count(*) filter (where created_at > now() - interval '7 days'))::int week, (count(*) filter (where owner_id is null))::int free, (count(*) filter (where owner_id = $2))::int mine from contacts c where deleted_at is null and ${MINE}`, [mine, c.me.id]),
      days: await q.all(`select to_char(d, 'YYYY-MM-DD') d, coalesce(n, 0)::int n from generate_series((now() at time zone $2)::date - 29, (now() at time zone $2)::date, interval '1 day') d left join (select (created_at at time zone $2)::date t, count(*) n from contacts c where deleted_at is null and ${MINE} and created_at > now() - interval '32 days' group by 1) x on x.t = d::date order by 1`, [mine, c.account.timezone]),
      newest: await q.all(`select id, name, created_at from contacts c where deleted_at is null and ${MINE} order by created_at desc limit 6`, [mine]), totp: !!totp?.totp_on,
      unread: (await q.one(`select count(*)::int n from conversations v join contacts c on c.id = v.contact_id where v.unread > 0 and not v.closed and c.deleted_at is null and ${MINE}`, [mine])).n,
      ...(c.admin ? { channels: (await q.all('select kind from channels')).map(x => x.kind), team: (await q.one('select count(*)::int n from memberships')).n, profile: !!(c.account.profile.phone || c.account.profile.email), places: (await q.one(`select count(*)::int n from backup_places where level = 'account'`)).n, backup: (await q.one(`select max(created_at) t from backups where status = 'Completed' and level = 'account'`)).t } : {}),
    }));
  });
  app.get(B, async r => {
    const c = await account(r), p = r.query as any, f = filter(r, c.onlyMine ? c.me.id : null), page = Math.min(Math.max(parseInt(p.page) || 1, 1), 2000);
    return await tx(c.scope, async q => ({
      total: (await q.one(`select count(*)::int n from contacts c where ${f.w}`, f.v)).n, page,
      rows: await q.all(`select c.id, c.name, c.email, c.phone, c.company, c.source, c.tags, c.score, c.created_at, c.deleted_at, u.name as owner from contacts c left join users u on u.id = c.owner_id where ${f.w} order by ${own(SORT, p.sort) || SORT.new} limit 50 offset ${(page - 1) * 50}`, f.v),
      tags: (await q.all('select distinct unnest(tags) t from contacts where deleted_at is null order by 1 limit 200')).map(x => x.t),
      shops: !!await q.one('select 1 from bk_shops limit 1'), people: await q.all('select distinct u.id, u.name from users u join memberships m on m.user_id = u.id order by u.name'),
    }));
  });
  app.get(B + '/export', async (r, reply) => {
    const c = await account(r, 'admin'), f = filter(r, null);
    const csv = await tx(c.scope, async q => { const fs = await fields(q), rows = await q.all(`select c.*, u.name as owner from contacts c left join users u on u.id = c.owner_id where ${f.w} order by c.created_at limit 200000`, f.v); await audit(q, r, c.me, 'Exported contacts', String(rows.length), { agency: c.agency.id, account: c.account.id }); return [['Name', 'Email', 'Phone', 'Company', 'Source', 'Tags', 'Owner', 'Wants no email', 'Wants no text messages', 'Wants no WhatsApp messages', 'Wants no Messenger or Instagram messages', ...fs.map(x => x.label)], ...rows.map(x => [x.name, x.email, x.phone, x.company, x.source, x.tags, x.owner, ...[x.no_email, x.no_sms, x.no_wa, x.no_dm].map(n => n ? 'Yes' : ''), ...fs.map(y => x.custom[y.key])])].map(x => x.map(csvCell).join(',')).join('\r\n') });
    return reply.type('text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="contacts.csv"').send('\uFEFF' + csv);
  });
  app.get(B + '/:id', async r => {
    const c = await account(r), mine = c.onlyMine ? c.me.id : null; return await tx(c.scope, async q => {
      const x = await q.one(`select c.id, c.name, c.email, c.phone, c.company, c.company_id, c.score, c.source, c.tags, c.custom, c.owner_id, c.created_at, c.updated_at, c.deleted_at, c.no_sms, c.no_email, c.no_calls, c.no_wa, c.no_dm, u.name as owner from contacts c left join users u on u.id = c.owner_id where ${MINE} and c.id = $2`, [mine, id((r.params as any).id)]); if (!x) return fail(404, 'Not found');
      return { ...x, fields: await fields(q), people: await q.all('select distinct u.id, u.name from users u join memberships m on m.user_id = u.id order by u.name'), notes: await q.all('select n.id, n.body, n.created_at, u.name as who from notes n left join users u on u.id = n.user_id where n.contact_id = $1 order by n.created_at desc limit 200', [x.id]),
        deals: await q.all(`select d.id, d.name, d.value::float8 as value, d.status, s.name as stage from deals d join stages s on s.id = d.stage_id where d.contact_id = $2 and ($1::uuid is null or d.owner_id = $1) order by d.status = 'Open' desc, d.created_at desc limit 100`, [mine, x.id]), tasks: await tasksOf(q, mine, c.account.timezone, 'contact_id', x.id), bookings: await bookingsOf(q, mine, c.account.timezone, x.id) };
    });
  });
  app.post(B, async r => {
    const c = await account(r), b = r.body as any; return await tx(c.scope, async q => {
      const x = await read(q, b), o = c.onlyMine ? c.me.id : await owner(q, b.owner_id); await check(q, x.rules, { ...x, owner_id: o });
      if (!b.force) { const d = await q.one(`select c.id, c.name from contacts c where ${MINE} and deleted_at is null and ((email is not null and lower(email) = $2) or (length($3) > 6 and regexp_replace(phone, '\\D', '', 'g') = $3)) limit 1`, [c.onlyMine ? c.me.id : null, x.email, (x.phone || '').replace(/\D/g, '')]); if (d) return { duplicate: d } }
      await room(q, c.agency.id, c.account.id, 'contacts');
      return await q.one('insert into contacts (agency_id, account_id, name, email, phone, company, source, tags, custom, owner_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id', [c.agency.id, c.account.id, x.name, x.email, x.phone, x.company, x.source, x.tags, x.custom, o]);
    });
  });
  app.put(B + '/:id', async r => {
    const c = await account(r), b = r.body as any; await tx(c.scope, async q => {
      const x = await read(q, b), o = await owner(q, b.owner_id), own = c.onlyMine ? c.me.id : o; await check(q, x.rules, { ...x, owner_id: own }, id((r.params as any).id));
      if (!(await q.one(`update contacts c set name = $3, email = $4, phone = $5, company = $6, source = $7, tags = $8, custom = $9, owner_id = case when $1::uuid is null then $10 else owner_id end, no_sms = $11, no_email = $12, no_calls = $13, no_wa = $14, no_dm = $15, updated_at = now() where ${MINE} and c.id = $2 returning id`, [c.onlyMine ? c.me.id : null, id((r.params as any).id), x.name, x.email, x.phone, x.company, x.source, x.tags, x.custom, o, ...x.no]))) fail(404, 'Not found');
    }); return {};
  });
  // Deleting moves contacts to Restore. Only an admin can remove them for good.
  app.post(B + '/bulk', async r => {
    const c = await account(r), b = r.body as any, ids = (Array.isArray(b?.ids) ? b.ids : []).filter(isId).slice(0, 1000), mine = c.onlyMine ? c.me.id : null; if (!ids.length) fail(400, 'Choose at least one contact');
    const n = await tx(c.scope, async q => {
      const run = async (sql: string, x: unknown[] = []) => (await q.all(`${sql} where ${MINE} and c.id = any($2) returning c.id`, [mine, ids, ...x])).length, log = (a: string, k: number) => audit(q, r, c.me, a, String(k), { agency: c.agency.id, account: c.account.id });
      if (b.do === 'delete') { const k = await run('update contacts c set deleted_at = now()'); await log('Deleted contacts', k); return k }
      if (b.do === 'restore') { const k = await run('update contacts c set deleted_at = null'); await log('Restored contacts', k); return k }
      if (b.do === 'tag') return await run('update contacts c set tags = array(select distinct unnest(tags || $3::text[])), updated_at = now()', [tags(b.tags)]);
      if (b.do === 'untag') return await run('update contacts c set tags = array(select x from unnest(tags) x where x <> all($3::text[])), updated_at = now()', [tags(b.tags)]);
      if (b.do === 'purge') { if (!c.admin) fail(403, 'Only an admin of this account can do this'); const k = (await q.all('delete from contacts where id = any($1) and deleted_at is not null returning id', [ids])).length; await log('Deleted contacts for good', k); return k }
      return fail(400, 'Unknown action');
    }); return { n };
  });
  app.post(B + '/:id/notes', async r => {
    const c = await account(r), body = text((r.body as any)?.body, 'a note', 5000, 1, 'body'); return await tx(c.scope, async q => { const x = await q.one(`select c.id from contacts c where ${MINE} and c.id = $2`, [c.onlyMine ? c.me.id : null, id((r.params as any).id)]); if (!x) return fail(404, 'Not found'); return await once(q, { agency: c.agency.id, account: c.account.id }, c.me.id, (r.body as any)?.once, () => q.one('insert into notes (agency_id, account_id, contact_id, user_id, body) values ($1, $2, $3, $4, $5) returning id', [c.agency.id, c.account.id, x.id, c.me.id, body])) });
  });
  app.delete(B + '/:id/notes/:note', async r => { const c = await account(r); await tx(c.scope, q => q.all(`delete from notes n using contacts c where c.id = n.contact_id and ${MINE} and n.contact_id = $2 and n.id = $3 and (n.user_id = $4 or $5)`, [c.onlyMine ? c.me.id : null, id((r.params as any).id), id((r.params as any).note), c.me.id, c.admin])); return {} });

  /** CSV import. First call without `map` to see the columns, then with it. */
  app.post(B + '/import', { bodyLimit: 15 * 1024 * 1024 }, async r => {
    const c = await account(r, 'admin'), b = r.body as any, rows = parseCsv(String(b?.csv || '')), headRow = rows.shift() || []; if (!rows.length) fail(400, 'This file has no rows', 'csv'); if (rows.length > 50000) fail(400, 'Import up to 50,000 rows at a time', 'csv');
    return await tx(c.scope, async q => {
      const fs = await fields(q), R = await rulesOf(q), known = ['name', 'first', 'last', 'email', 'phone', 'company', 'source', 'tags', ...fs.map(f => 'c.' + f.key)];
      if (!b.map) { const alias: [RegExp, string][] = [[/^(full.?)?name$|^contact$/i, 'name'], [/first/i, 'first'], [/last|surname/i, 'last'], [/e-?mail/i, 'email'], [/phone|mobile|tel/i, 'phone'], [/company|business|organi/i, 'company'], [/source/i, 'source'], [/tag/i, 'tags']]; return { columns: headRow, sample: rows.slice(0, 3), total: rows.length, guess: headRow.map(h => fs.find(f => f.label.toLowerCase() === h.trim().toLowerCase()) ? 'c.' + fs.find(f => f.label.toLowerCase() === h.trim().toLowerCase())!.key : alias.find(([x]) => x.test(h.trim()))?.[1] || ''), fields: fs } }
      const map: string[] = headRow.map((_, i) => known.includes(b.map[i]) ? b.map[i] : ''), extra = tags(b.tags), good: any[] = [], bad: { row: number; why: string }[] = [], seen = new Set<string>(); let twice = 0;
      rows.forEach((row, i) => {
        const g = (k: string) => { const j = map.indexOf(k); return j < 0 ? '' : (row[j] || '').trim() }, mail = g('email').toLowerCase(), phone = g('phone').slice(0, 40), digits = phone.replace(/\D/g, ''), name = (g('name') || [g('first'), g('last')].filter(Boolean).join(' ') || mail || phone).slice(0, 160);
        if (!name) return void bad.push({ row: i + 2, why: 'No name, email or phone' }); if (mail && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(mail)) return void bad.push({ row: i + 2, why: 'This email address is not complete' });
        const keys = [mail && 'e' + mail, digits.length > 6 && 'p' + digits].filter(Boolean) as string[]; if (keys.some(k => seen.has(k))) return void twice++; keys.forEach(k => seen.add(k));
        const cu: any = {}; for (const f of fs) { const v = map.includes('c.' + f.key) ? cast(f, g('c.' + f.key)) : null; if (v !== null && v !== undefined) cu[f.key] = v }
        const t = tidy({ name, phone: phone || null, company: g('company').slice(0, 160) || null, source: g('source').slice(0, 80) || 'Import' }, R); good.push({ row: i + 2, name: t.name, email: mail || null, phone: t.phone, digits: digits.length > 6 ? digits : null, company: t.company, source: t.source, tags: [...new Set([...tags(g('tags')), ...extra])], custom: cu });
      });
      const wrong = await checkAll(q, R, good, { formats: !!b.update }); if (wrong.size) { for (const [i, w] of wrong) bad.push({ row: good[i].row, why: w.why }); for (const i of [...wrong.keys()].sort((x, y) => y - x)) good.splice(i, 1) }
      // A list that is brought in is not news: nobody wants 5,000 welcome messages by accident. It can be asked for.
      if (!b.news) await q.all(`select set_config('app.quiet', 'on', true)`);
      const from = `from jsonb_to_recordset($1::jsonb) as n(name text, email text, phone text, digits text, company text, source text, tags text[], custom jsonb)`, hit = `exists (select 1 from contacts c where c.account_id = app_account() and lower(c.email) = n.email) or exists (select 1 from contacts c where c.account_id = app_account() and regexp_replace(c.phone, '\\D', '', 'g') = n.digits)`;
      let added = 0, updated = 0;
      for (let i = 0; i < good.length; i += 2000) {
        const part = JSON.stringify(good.slice(i, i + 2000));
        if (b.update) updated += (await q.all(`with n as (select * ${from}), m as (select distinct on (c.id) c.id, n.* from n join contacts c on c.account_id = app_account() and (lower(c.email) = n.email or regexp_replace(c.phone, '\\D', '', 'g') = n.digits)) update contacts c set email = coalesce(c.email, m.email), phone = coalesce(c.phone, m.phone), company = coalesce(m.company, c.company), tags = array(select distinct unnest(c.tags || m.tags)), custom = c.custom || m.custom, updated_at = now() from m where c.id = m.id returning c.id`, [part])).length;
        added += (await q.all(`insert into contacts (agency_id, account_id, name, email, phone, company, source, tags, custom) select app_agency(), app_account(), n.name, n.email, n.phone, n.company, n.source, n.tags, n.custom ${from} where not (${hit}) returning id`, [part])).length;
      }
      if (added) await room(q, c.agency.id, c.account.id, 'contacts', 0); // when it is too many, nothing of the list stays
      const skipped = good.length + twice - added - updated; await q.all(`insert into bulk_jobs (agency_id, account_id, name, kind, data, status, total, done, failed, skipped, created_by, finished_at) values ($1, $2, 'Contacts', 'import-csv', '{"from":"CSV"}', 'Completed', $3, $4, $5, $6, $7, now())`, [c.agency.id, c.account.id, rows.length, added + updated, bad.length, skipped, c.me.id]);
      await audit(q, r, c.me, 'Imported contacts', String(added), { agency: c.agency.id, account: c.account.id });
      return { added, updated, skipped, bad: bad.slice(0, 100), badTotal: bad.length };
    });
  });
}
