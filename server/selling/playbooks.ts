// Playbooks: short lists of what to say and do. They show at a deal of the right stage, and during a call.
import type { FastifyInstance } from 'fastify';
import { at, crud, j } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, fail, id, isId, maybe, text } from '../http.ts';
import { pipelines } from '../routes/deals.ts';

const lines = (v: unknown) => { const seen = new Set<string>(); return (Array.isArray(v) ? v : []).slice(0, 100).map((x: any, i: number) => { let k = /^(?!undefined|null)[a-z0-9]{4,12}$/.test(x?.id) && !seen.has(x.id) ? x.id : Math.random().toString(36).slice(2, 10).padEnd(6, '0'); seen.add(k); return { id: k as string, text: text(x?.text, 'a text for this line', 1000, 1, 'line' + i) } }) };
export async function playbooks(app: FastifyInstance) {
  const B = '/api/accounts/:acc/playbooks', MY = `(select coalesce(array_agg(t.line), '{}') from playbook_ticks t where t.playbook_id = x.id and`;
  crud(app, { path: 'playbooks', table: 'playbooks', what: 'a playbook', own: 'all', max: 200, order: 'x.position, x.created_at', select: 'x.id, x.name, x.about, x.pipeline_id, x.stage_id, x.lines, s.name as stage, p.name as pipeline', join: 'left join stages s on s.id = x.stage_id left join pipelines p on p.id = x.pipeline_id',
    read: async (b, q, c, old) => { if (c.onlyMine) fail(403, 'You do not have access to this'); const st = isId(b.stage_id) ? await q.one('select id, pipeline_id from stages where id = $1', [b.stage_id]) || fail(400, 'Choose a stage', 'stage_id') : null, p = st ? st.pipeline_id : isId(b.pipeline_id) ? (await q.one('select id from pipelines where id = $1', [b.pipeline_id]))?.id || fail(400, 'Choose a pipeline', 'pipeline_id') : null; return { name: text(b.name, 'name', 120), about: maybe(b.about, 'about', 1000), pipeline_id: p, stage_id: st?.id || null, lines: j(lines(b.lines)), ...(old ? {} : { position: (await q.one('select coalesce(max(position), 0) + 1 as p from playbooks'))!.p }) } },
    saved: async (q, _c, i, row, old) => { if (old) await q.all('delete from playbook_ticks where playbook_id = $1 and line <> all($2::text[])', [i, JSON.parse(row.lines).map((x: any) => x.id)]) },
    gone: async (_q, c) => { if (c.onlyMine) fail(403, 'You do not have access to this') }, extra: async q => ({ pipelines: await pipelines(q) }),
    show: async (x, q, c) => ({ ...x, ticks: (await q.one('select coalesce(array_agg(line), $3) as l from playbook_ticks where playbook_id = $1 and user_id = $2 and deal_id is null', [x.id, c.me.id, []]))!.l }) });
  const deal = async (q: Q, c: any, i: unknown) => isId(i) && await q.one('select id, pipeline_id, stage_id from deals where id = $1 and ($2::uuid is null or owner_id = $2)', [i, c.onlyMine ? c.me.id : null]) || fail(404, 'Not found');
  /** What belongs to a deal now: the playbooks of its stage first, then those of the whole pipeline and those for every deal. */
  app.get('/api/accounts/:acc/deal-playbooks/:id', async r => { const c = await account(r); return await tx(c.scope, async q => { const d = await deal(q, c, (r.params as any).id); return await q.all(`select x.id, x.name, x.about, x.lines, x.stage_id = $2 as here, ${MY} t.deal_id = $1) as ticks from playbooks x where (x.stage_id = $2 or x.stage_id is null and (x.pipeline_id = $3 or x.pipeline_id is null)) and jsonb_array_length(x.lines) > 0 order by x.stage_id is null, x.pipeline_id is null, x.position limit 20`, [d.id, d.stage_id, d.pipeline_id]) }) });
  app.post(B + '/:id/tick', async r => {
    const c = await account(r), b = r.body as any, i = id((r.params as any).id); await tx(c.scope, async q => {
      const x = await q.one('select lines from playbooks where id = $1', [i]) || fail(404, 'Not found'), d = b?.deal ? (await deal(q, c, b.deal)).id : null, l = String(b?.line || ''); if (!x.lines.some((y: any) => y.id === l)) fail(404, 'Not found');
      if (b.on) await q.all('insert into playbook_ticks (agency_id, account_id, playbook_id, deal_id, line, user_id) values ($1, $2, $3, $4, $5, $6) on conflict do nothing', [at(c).agency, at(c).account, i, d, l, c.me.id]); else await q.all('delete from playbook_ticks where playbook_id = $1 and line = $2 and case when $3::uuid is null then deal_id is null and user_id = $4 else deal_id = $3 end', [i, l, d, c.me.id]);
    }); return {};
  });
  app.post(B + '/:id/clear', async r => { const c = await account(r), b = r.body as any; await tx(c.scope, async q => { const d = b?.deal ? (await deal(q, c, b.deal)).id : null; await q.all('delete from playbook_ticks where playbook_id = $1 and case when $2::uuid is null then deal_id is null and user_id = $3 else deal_id = $2 end', [id((r.params as any).id), d, c.me.id]) }); return {} });
}
