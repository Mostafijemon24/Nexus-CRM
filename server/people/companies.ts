// Companies: the list, one company with its people, deals and notes, bringing them in and out.
import type { FastifyInstance } from 'fastify';
import { csvCell } from '../csv.ts';
import { at, crud, type Acc } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, email, fail, id, isId, maybe, own, text } from '../http.ts';
import { personOf, PEOPLE } from '../routes/deals.ts';

/** A person who only sees their own contacts sees the companies they look after and those of their contacts. */
const OWN = '(case when x.owner_id = $1::uuid or exists (select 1 from contacts k where k.company_id = x.id and k.owner_id = $1::uuid and k.deleted_at is null) then $1::uuid end)';
export const FIELDS: [string, string][] = [['name', 'Company'], ['industry', 'Industry'], ['city', 'City'], ['address', 'Address'], ['website', 'Website'], ['phone', 'Phone'], ['email', 'Email']];
export const web = (v: unknown) => { const s = maybe(v, 'website', 300); if (!s) return null; try { const x = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); if (/^https?:$/.test(x.protocol) && x.hostname.includes('.')) return x.href.replace(/\/$/, '') } catch {} return fail(400, 'Enter a full web address', 'website') };
/** Finds the company with this name or makes it. */
export async function companyFor(q: Q, a: { agency: string; account: string }, name: string, more: Record<string, unknown> = {}) {
  await q.all('select pg_advisory_xact_lock(hashtext($1))', [`company:${a.account}:${name.toLowerCase()}`]); const old = await q.one('select id from companies where lower(name) = lower($1) order by created_at limit 1', [name]); if (old) return { id: old.id as string, made: false }; const k = Object.keys(more);
  return { id: (await q.one(`insert into companies (agency_id, account_id, name${k.map(x => ', ' + x).join('')}) values ($1, $2, $3${k.map((_x, i) => `, $${i + 4}`).join('')}) returning id`, [a.agency, a.account, name, ...k.map(x => more[x])]))!.id as string, made: true };
}
export default async function (app: FastifyInstance) {
  const B = '/api/accounts/:acc/companies', mine = (c: Acc) => c.onlyMine ? c.me.id : null;
  const VALUE = (m: string) => `(select coalesce(sum(d.value), 0)::float8 from deals d join contacts k on k.id = d.contact_id where k.company_id = x.id and k.deleted_at is null and d.status = 'Open' ${m})`;
  app.get(B + '/export', async (r, p) => {
    const c = await account(r, 'admin'), rows = await tx(c.scope, async q => { const l = await q.all(`select x.*, u.name as owner, (select count(*)::int from contacts k where k.company_id = x.id and k.deleted_at is null) as people from companies x left join users u on u.id = x.owner_id order by lower(x.name) limit 100000`); await audit(q, r, c.me, 'Exported companies', String(l.length), { agency: c.agency.id, account: c.account.id }); return l });
    return p.type('text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="companies.csv"').send('\uFEFF' + [[...FIELDS.map(f => f[1]), 'Owner', 'Contacts'], ...rows.map(x => [...FIELDS.map(f => x[f[0]]), x.owner, x.people])].map(l => l.map(csvCell).join(',')).join('\r\n'));
  });
  /** What the form of a contact offers while somebody types. */
  app.get(B + '/names', async r => { const c = await account(r), s = String((r.query as any).q || '').trim().toLowerCase().slice(0, 80); return await tx(c.scope, q => q.all(`select x.id, x.name from companies x where lower(x.name) like $2 and ($1::uuid is null or ${OWN} = $1) order by lower(x.name) limit 20`, [mine(c), `%${s.replace(/[\\%_]/g, '\\$&')}%`])) });
  const sorts: Record<string, string> = { name: 'lower(x.name)', people: 'people desc, lower(x.name)', value: 'value desc, lower(x.name)', new: 'x.created_at desc' };
  app.get(B, async r => {
    const c = await account(r), z = r.query as any, v: unknown[] = [mine(c)], w = [`($1::uuid is null or ${OWN} = $1)`], add = (s: string, x: unknown) => { v.push(x); w.push(s.replaceAll('?', '$' + v.length)) }, off = Math.max(0, Math.floor(Number(z.offset)) || 0);
    for (const s of String(z.q || '').toLowerCase().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 5)) add(`lower(concat_ws(' ', x.name, x.industry, x.city, x.website, x.email)) like ?`, `%${s.replace(/[\\%_]/g, '\\$&')}%`);
    if (z.industry) add('x.industry = ?', String(z.industry)); if (isId(z.owner)) add('x.owner_id = ?', z.owner);
    return await tx(c.scope, async q => ({
      rows: await q.all(`select x.*, u.name as owner, (select count(*)::int from contacts k where k.company_id = x.id and k.deleted_at is null and ($1::uuid is null or k.owner_id = $1)) as people, ${VALUE('and ($1::uuid is null or d.owner_id = $1)')} as value from companies x left join users u on u.id = x.owner_id where ${w.join(' and ')} order by ${own(sorts, z.sort) || sorts.name}, x.id limit 50 offset ${off}`, v),
      total: (await q.one(`select count(*)::int n from companies x where ${w.join(' and ')}`, v))!.n,
      ...(off ? {} : { people: await q.all(PEOPLE), industries: (await q.all('select distinct industry i from companies where industry is not null order by 1 limit 200')).map(x => x.i), loose: (await q.one(`select count(distinct lower(btrim(company)))::int n from contacts where company_id is null and company is not null and deleted_at is null and ($1::uuid is null or owner_id = $1)`, [mine(c)]))!.n }),
    }));
  });
  /** Makes companies out of the names that already stand in contacts. */
  app.post(B + '/collect', async r => {
    const c = await account(r); if (c.onlyMine) fail(403, 'You do not have access to this'); return await tx(c.scope, async q => {
      await q.all('select pg_advisory_xact_lock(hashtext($1))', ['collect:' + c.account.id]);
      const n = (await q.all(`insert into companies (agency_id, account_id, name) select $1, $2, name from (select distinct on (lower(btrim(company))) btrim(company) as name from contacts where company_id is null and btrim(company) <> '' and deleted_at is null order by lower(btrim(company)), created_at) x where not exists (select 1 from companies y where lower(y.name) = lower(x.name)) limit 20000 returning id`, [c.agency.id, c.account.id])).length;
      await audit(q, r, c.me, 'Made companies from contacts', String(n), { agency: c.agency.id, account: c.account.id }); return { n };
    });
  });
  crud(app, {
    path: 'companies/item', table: 'companies', what: 'a company', own: OWN, select: 'x.*, u.name as owner', join: 'left join users u on u.id = x.owner_id',
    read: async (b, q, c, old) => {
      if (c.onlyMine && old && old.owner_id !== c.me.id) fail(403, 'Only the person who looks after this company can change it');
      const name = text(b.name, 'a name', 160, 1, 'name'); await q.all('select pg_advisory_xact_lock(hashtext($1))', [`company:${c.account.id}:${name.toLowerCase()}`]); if (await q.one('select 1 from companies where lower(name) = lower($1) and ($2::uuid is null or id <> $2)', [name, old?.id || null])) fail(409, 'There is already a company with this name', 'name');
      return { name, industry: maybe(b.industry, 'industry', 80), city: maybe(b.city, 'city', 120), address: maybe(b.address, 'address', 300), website: web(b.website), phone: maybe(b.phone, 'phone', 40), email: b.email ? email(b.email) : null, owner_id: await personOf(q, c, b.owner_id, 'owner_id'), updated_at: new Date() };
    },
    gone: async (_q, c, x) => { if (c.onlyMine && x.owner_id !== c.me.id) fail(403, 'Only the person who looks after this company can change it') },
    show: async (x, q, c) => ({ ...x, team: await q.all(PEOPLE), contacts: await q.all(`select id, name, email, phone, score from contacts k where company_id = $2 and deleted_at is null and ($1::uuid is null or owner_id = $1) order by lower(name) limit 200`, [mine(c), x.id]),
      deals: await q.all(`select d.id, d.name, d.value::float8 as value, d.status, s.name as stage, k.name as contact from deals d join stages s on s.id = d.stage_id join contacts k on k.id = d.contact_id where k.company_id = $2 and k.deleted_at is null and ($1::uuid is null or d.owner_id = $1) order by d.status = 'Open' desc, d.created_at desc limit 100`, [mine(c), x.id]),
      notes: await q.all('select n.id, n.body, n.created_at, n.user_id, u.name as who from company_notes n left join users u on u.id = n.user_id where n.company_id = $1 order by n.created_at desc limit 200', [x.id]), records: await q.all('select r.id, r.name, o.one, o.icon, o.id as object from record_links l join records r on r.id = l.record_id join objects o on o.id = r.object_id where l.company_id = $1 and o.is_on order by o.name, r.name limit 100', [x.id]) }),
  });
  app.post(B + '/delete', async r => {
    const c = await account(r), ids = (Array.isArray((r.body as any)?.ids) ? (r.body as any).ids : []).filter(isId).slice(0, 1000); if (!ids.length) fail(400, 'Choose at least one company');
    return await tx(c.scope, async q => { const n = (await q.all('delete from companies where id = any($1) and ($2::uuid is null or owner_id = $2) returning id', [ids, mine(c)])).length; await audit(q, r, c.me, 'Deleted companies', String(n), { agency: c.agency.id, account: c.account.id }); return { n } });
  });
  const see = async (q: Q, c: Acc, i: string) => await q.one(`select x.id, x.name from companies x where x.id = $2 and ($1::uuid is null or ${OWN} = $1)`, [mine(c), i]) || fail(404, 'Not found');
  app.post(B + '/item/:id/notes', async r => { const c = await account(r), b = text((r.body as any)?.body, 'a note', 5000, 1, 'body'); return await tx(c.scope, async q => { const x = await see(q, c, id((r.params as any).id)); return await q.one('insert into company_notes (agency_id, account_id, company_id, user_id, body) values ($1, $2, $3, $4, $5) returning id', [at(c).agency, at(c).account, x.id, c.me.id, b]) }) });
  app.delete(B + '/item/:id/notes/:note', async r => { const c = await account(r); await tx(c.scope, q => q.all('delete from company_notes where id = $1 and company_id = $2 and (user_id = $3 or $4)', [id((r.params as any).note), id((r.params as any).id), c.me.id, c.admin])); return {} });
  /** Puts a contact into this company, or takes it out. */
  app.post(B + '/item/:id/people', async r => {
    const c = await account(r), b = r.body as any; await tx(c.scope, async q => { const x = await see(q, c, id((r.params as any).id)); if (!(await q.one(`update contacts set company = $2, company_id = $3, updated_at = now() where id = $1 and deleted_at is null and ($4::uuid is null or owner_id = $4) returning id`, [isId(b?.contact) ? b.contact : null, b.out ? null : x.name, b.out ? null : x.id, mine(c)]))) fail(400, 'Choose a contact from the list', 'contact') }); return {};
  });
}
