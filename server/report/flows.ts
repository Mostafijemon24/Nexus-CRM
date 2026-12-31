// Looking at automations from above: what ran in the whole account, trying again, and how they lead to each other.
import type { FastifyInstance } from 'fastify';
import { tx } from '../db.ts';
import { account, audit, fail, id } from '../http.ts';
import { at } from '../crud.ts';
import { asFlow, every, refresh, tagsOf, type Doc, type Node } from '../flows.ts';

export type Edge = { from: string; to: string; why: string; val?: string; step: string; stop?: true };
export type Issue = { k: 'loop' | 'off' | 'gone' | 'never' | 'alone'; ids: string[]; val?: string };
const low = (s: unknown) => String(s ?? '').trim().toLowerCase();
/** Which automation starts, moves or stops which. Only what is written in the steps counts. */
export function links(l: { id: string; name: string; on: boolean; doc: Doc }[], tags: Set<string>, names: Record<string, string> = {}) {
  const edges: Edge[] = [], issues: Issue[] = [], by = new Map(l.map(w => [w.id, w])), adds = new Set<string>(); let handed = new Set<string>();
  const hit = (from: string, n: Node, t: string, fits: (x: Node) => boolean, why: string, val?: string) => { for (const w of l) for (const x of w.doc.trig) if (x.t === t && fits(x)) { edges.push({ from, to: w.id, why, step: n.id, ...(val ? { val } : {}) }); break } };
  for (const w of l) for (const n of every(w.doc)) switch (n.t) {
    case 'tag_add': for (const g of tagsOf(n.tags)) { adds.add(low(g)); hit(w.id, n, 'tag_added', x => !x.tag || low(x.tag) === low(g), 'adds the tag', g) } break;
    case 'tag_remove': for (const g of tagsOf(n.tags)) hit(w.id, n, 'tag_removed', x => !x.tag || low(x.tag) === low(g), 'takes away the tag', g); break;
    case 'flow_add': case 'flow_remove': if (!n.flow) break; if (!by.has(n.flow)) { issues.push({ k: 'gone', ids: [w.id] }); break } edges.push({ from: w.id, to: n.flow, why: n.t === 'flow_add' ? 'starts it' : 'takes people out', step: n.id, ...(n.t === 'flow_remove' ? { stop: true as const } : {}) }); if (n.t === 'flow_add') { handed.add(n.flow); if (w.on && !by.get(n.flow)!.on) issues.push({ k: 'off', ids: [w.id, n.flow] }) } break;
    case 'deal': hit(w.id, n, 'deal_stage', x => (!x.stage || x.stage === n.stage) && !n.always, 'moves a deal to', names[n.stage]); hit(w.id, n, 'deal_new', x => !x.pipeline || x.pipeline === names['p:' + n.stage], 'adds a deal'); if (n.status) hit(w.id, n, 'deal_status', x => !x.status || x.status === n.status, 'sets the deal to', n.status); break;
    case 'field': hit(w.id, n, 'contact_changed', x => !x.field || x.field === n.field, 'changes a field'); break; case 'owner': hit(w.id, n, 'contact_changed', x => !x.field || x.field === 'owner', 'changes who looks after the contact'); break;
    case 'visit': hit(w.id, n, 'visit', x => !x.status || x.status === n.status, 'sets the visit to', n.status); break; case 'optout': if (n.do !== 'allow') hit(w.id, n, 'opted_out', x => !x.channel || x.channel === n.channel, 'stops messages'); break;
    case 'task': hit(w.id, n, 'task_new', x => !x.words, 'makes a task'); break; case 'note': hit(w.id, n, 'note', x => !x.words, 'writes a note'); break; case 'invoice': if (n.by !== 'Draft') hit(w.id, n, n.kind === 'Estimate' ? 'estimate' : 'invoice', x => !x.status || x.status === 'Sent', 'sends an invoice'); break; case 'document': hit(w.id, n, 'document', x => !x.status || x.status === 'Sent', 'sends a document'); break;
  }
  for (const w of l) if (w.on) { if (!w.doc.trig.length && !handed.has(w.id)) issues.push({ k: 'alone', ids: [w.id] }); for (const x of w.doc.trig) if (x.t === 'tag_added' && x.tag && !tags.has(low(x.tag)) && !adds.has(low(x.tag))) issues.push({ k: 'never', ids: [w.id], val: x.tag }) }
  // Circles: automations that lead back to themselves.
  const go = new Map<string, Set<string>>(); for (const e of edges) if (!e.stop) (go.get(e.from) || go.set(e.from, new Set()).get(e.from)!).add(e.to);
  let n = 0; const num = new Map<string, number>(), least = new Map<string, number>(), stack: string[] = [], on = new Set<string>();
  const walk = (v: string) => { num.set(v, n); least.set(v, n++); stack.push(v); on.add(v); for (const w of go.get(v) || []) if (!num.has(w)) { walk(w); least.set(v, Math.min(least.get(v)!, least.get(w)!)) } else if (on.has(w)) least.set(v, Math.min(least.get(v)!, num.get(w)!)); if (least.get(v) === num.get(v)) { const c: string[] = []; for (;;) { const w = stack.pop()!; on.delete(w); c.push(w); if (w === v) break } if (c.length > 1 || go.get(v)?.has(v)) issues.unshift({ k: 'loop', ids: c.reverse() }) } };
  for (const w of l) if (!num.has(w.id)) walk(w.id); return { edges, issues };
}
export default async function (app: FastifyInstance) {
  const B = '/api/accounts/:acc/report', maker = async (r: any) => { const c = await account(r); if (c.onlyMine) fail(403, 'You do not have access to this'); return c };
  app.get(B + '/runs', async r => {
    const c = await maker(r), z = r.query as any, off = Math.max(0, Math.min(100_000, Math.floor(Number(z.offset)) || 0)), v = [['Active', 'Done', 'Stopped', 'Failed', 'Problem'].includes(z.status) ? z.status : '', z.flow ? id(z.flow) : null, String(z.q || '').trim().slice(0, 80).replace(/[\\%_]/g, '\\$&'), [1, 7, 30, 90].includes(Number(z.days)) ? Number(z.days) : 30];
    const w = `from workflow_runs r join workflows w on w.id = r.workflow_id join contacts k on k.id = r.contact_id where r.started_at > now() - $4::int * interval '1 day' and ($1 = '' or r.status = $1 or ($1 = 'Problem' and exists (select 1 from run_logs x where x.run_id = r.id and x.status = 'Failed'))) and ($2::uuid is null or r.workflow_id = $2) and ($3 = '' or k.name ilike '%' || $3 || '%' or k.email ilike '%' || $3 || '%' or k.phone ilike '%' || $3 || '%')`;
    return await tx(c.scope, async q => ({ total: (await q.one(`select count(*)::int n ${w}`, v))!.n, rows: await q.all(`select r.*, l.kind, l.text, l.log, l.at, l.steps, l.bad from (select r.id, r.workflow_id, w.name as flow, w.deleted_at is not null as gone, r.contact_id, k.name, r.status, r.reason, r.wake_at, r.wait, r.test, r.started_at, r.ended_at ${w} order by r.started_at desc, r.id limit 50 offset ${off}) r left join lateral (select (array_agg(x.kind order by x.n desc))[1] as kind, (array_agg(x.text order by x.n desc))[1] as text, (array_agg(x.status order by x.n desc))[1] as log, max(x.at) as at, count(*)::int as steps, (array_agg(x.step order by x.n desc) filter (where x.status = 'Failed'))[1] as bad from run_logs x where x.run_id = r.id) l on true order by r.started_at desc, r.id`, v), flows: await q.all('select id, name from workflows where deleted_at is null order by lower(name)'), sum: await q.one(`select count(*)::int as total, count(*) filter (where status = 'Active')::int as active, count(*) filter (where status = 'Done')::int as done, count(*) filter (where status = 'Failed')::int as failed from workflow_runs where started_at > now() - $1::int * interval '1 day' and not test`, [v[3]]) }));
  });
  /** Goes on at the step that did not work. What comes after it runs again too. */
  app.post(B + '/runs/:id/again', async r => {
    const c = await maker(r); return await tx(c.scope, async q => {
      const x = await q.one('select * from workflow_runs where id = $1 for update', [id((r.params as any).id)]); if (!x) return fail(404, 'Not found'); if (x.status === 'Active') fail(409, 'This is still running'); const w = await q.one('select id, name, kind, deleted_at from workflows where id = $1', [x.workflow_id]); if (!w || w.deleted_at) fail(409, 'This automation was deleted'); const l = await q.one(`select step from run_logs where run_id = $1 and status = 'Failed' order by n desc limit 1`, [x.id]); if (!l) return fail(409, 'No step of this went wrong');
      const d = x.doc || (await q.one('select data from versions where ref = $1 and version = $2', [w!.id, x.version]))?.data; if (!d || !every(asFlow(x.doc ? 'flow' : w!.kind, d)).some(n => n.id === l.step)) fail(409, 'This step is no longer there'); if (await q.one(`select 1 from workflow_runs where workflow_id = $1 and contact_id = $2 and about = $3 and status = 'Active' and not test`, [w!.id, x.contact_id, x.about])) fail(409, 'This person is in this automation again already');
      await q.all(`update workflow_runs set status = 'Active', step = $2, n = greatest(n, (select max(l.n) from run_logs l where l.run_id = $1)), wait = null, wake_at = now(), tries = 0, reason = null, ended_at = null where id = $1`, [x.id, l.step]); await refresh(q, w!.id); await audit(q, r, c.me, 'Tried an automation again', w!.name, at(c)); return {};
    });
  });
  app.get(B + '/map', async r => { const c = await maker(r); return await tx(c.scope, async q => {
    const l = (await q.all(`select w.id, w.name, w.kind, w.is_on as on, coalesce(v.data, w.draft) as data, (select count(*)::int from workflow_runs r where r.workflow_id = w.id and r.status = 'Active' and not r.test) as here from workflows w left join versions v on v.ref = w.id and v.version = w.version where w.deleted_at is null order by w.created_at limit 300`)).map(w => ({ ...w, data: undefined, doc: asFlow(w.kind, w.data || {}) })) as any[], names: Record<string, string> = {}; for (const s of await q.all('select id, name, pipeline_id from stages')) { names[s.id] = s.name; names['p:' + s.id] = s.pipeline_id }
    const tags = new Set((await q.all('select distinct lower(t) as t from contacts, unnest(tags) t where deleted_at is null')).map(x => x.t as string)), m = links(l, tags, names); return { rows: l.map(w => ({ id: w.id, name: w.name, kind: w.kind, on: w.on, here: w.here, starts: w.doc.trig.map((t: Node) => t.t), n: every(w.doc).length })), ...m };
  }) });
}
