// Parts of pages and emails that are kept to be used again. One that is used on many pages at once (is_global) changes everywhere when it is saved.
import type { FastifyInstance } from 'fastify';
import { at } from '../crud.ts';
import { tx } from '../db.ts';
import { audit, fail, id, limit, oneOf, text } from '../http.ts';
import { maker, oddId } from '../routes/designs.ts';

/** Only the shape is looked at here. What is in it is checked each time it is drawn, like everything else in a design. */
const partOf = (v: any, sort: string) => { if (!v || typeof v !== 'object' || Array.isArray(v) || (sort === 'section' ? !Array.isArray(v.cols) : typeof v.t !== 'string') || oddId(v)) return fail(400, 'This request is not complete'); if (JSON.stringify(v).length > 1e6) return fail(400, 'This is too large to save. Put fewer pictures in it.'); const { g, gx, ...rest } = v; if (JSON.stringify(rest).includes('"g":"')) fail(400, 'A part that is used on many pages cannot stand inside another one'); return rest };
/** Writes the shared part into a design, no longer shared. */
const settle = (x: any, i: string, now: any): any => Array.isArray(x) ? x.map(y => settle(y, i, now)) : x && typeof x === 'object' ? x.g === i ? { ...(x.gx ? x : now), id: x.id, g: undefined, gx: undefined } : Object.fromEntries(Object.entries(x).map(([k, v]) => [k, settle(v, i, now)])) : x;
/** Where a part is used, by name. */
const USED = `select d.id, d.name from designs d where d.deleted_at is null and (d.draft::text like $1 or d.live::text like $1) order by lower(d.name) limit 100`;

export default async function parts(app: FastifyInstance) {
  const P = '/api/accounts/:acc/web/parts', like = (i: string) => `%"g": "${i}"%`;
  app.get(P, async r => { const c = await maker(r), k = (r.query as any).kind === 'email' ? 'email' : 'page'; return await tx(c.scope, q => q.all(`select p.id, p.name, p.sort, p.is_global, p.draft, p.rev, p.updated_at, case when p.is_global then (select count(*)::int from designs d where d.deleted_at is null and (d.draft::text like '%"g": "' || p.id || '"%' or d.live::text like '%"g": "' || p.id || '"%')) else 0 end as pages from page_parts p where p.kind = $1 order by p.is_global desc, lower(p.name) limit 300`, [k])) });
  app.post(P, { bodyLimit: 1.5e6 }, async r => {
    const c = await maker(r), b = r.body as any, name = text(b?.name, 'a name', 80, 1, 'name'), sort = oneOf(b.sort, ['section', 'block'] as const, 'a kind'), kind = b.kind === 'email' ? 'email' : 'page', p = partOf(b.part, sort), all = !!b.is_global; await limit('pagepart:' + c.account.id, 120, 10);
    return await tx(c.scope, async q => { if ((await q.one('select count(*)::int n from page_parts'))!.n >= 300) fail(409, 'There is no room for more of these'); const x = await q.one('insert into page_parts (agency_id, account_id, name, kind, sort, is_global, draft, live) values ($1, $2, $3, $4, $5, $6, $7, $7) returning id, rev', [c.agency.id, c.account.id, name, kind, sort, all, p]); await audit(q, r, c.me, all ? 'Added a part for many pages' : 'Saved a part', name, at(c)); return x });
  });
  /** A new name, or a new version. Pages that are online show it at once. */
  app.put(P + '/:id', { bodyLimit: 1.5e6 }, async r => {
    const c = await maker(r), b = r.body as any, i = id((r.params as any).id); return await tx(c.scope, async q => {
      const x = await q.one('select * from page_parts where id = $1 for update', [i]); if (!x) return fail(404, 'Not found'); const name = b?.name === undefined ? x.name : text(b.name, 'a name', 80, 1, 'name'), p = b?.part === undefined ? null : partOf(b.part, x.sort);
      if (p && Number(b.rev) !== x.rev) fail(409, 'Somebody else changed this in the meantime. Open it again to see the newest version.', 'rev'); const y = await q.one('update page_parts set name = $2, draft = coalesce($3, draft), live = coalesce($3, live), rev = rev + case when $3::jsonb is null then 0 else 1 end, updated_at = now() where id = $1 returning rev', [i, name, p]);
      if (p) await audit(q, r, c.me, 'Changed a part', name, at(c)); return { rev: y!.rev, pages: x.is_global ? await q.all(USED, [like(i)]) : [] };
    });
  });
  app.get(P + '/:id/pages', async r => { const c = await maker(r), i = id((r.params as any).id); return await tx(c.scope, q => q.all(USED, [like(i)])) });
  /** Every page gets the newest version as a part of its own, so nothing on a page changes. */
  app.delete(P + '/:id', async r => { const c = await maker(r), i = id((r.params as any).id); await tx(c.scope, async q => { const x = await q.one('delete from page_parts where id = $1 returning name, is_global, live', [i]); if (!x) return fail(404, 'Not found');
    if (x.is_global) for (const d of await q.all(`select id, draft, live from designs where draft::text like $1 or live::text like $1 for update`, [like(i)])) await q.all('update designs set draft = $2, live = $3, rev = rev + 1 where id = $1', [d.id, settle(d.draft, i, x.live), d.live && settle(d.live, i, x.live)]);
    await audit(q, r, c.me, 'Deleted a part', x.name, at(c)) }); return {} });
}
