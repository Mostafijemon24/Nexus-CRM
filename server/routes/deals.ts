// Pipelines with their stages, deals on the board and in a list, forecast.
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, id, isId, maybe, oneOf, text, own } from '../http.ts';
import { csvCell } from '../csv.ts';
import { t } from '../words.ts';
import { dealValue, fx, reach } from '../more1/rates.ts';
import { gate } from '../selling/gate.ts';
import { dealCheck } from '../people/clean.ts';

type Acc = Awaited<ReturnType<typeof account>>;
const P = '/api/accounts/:acc/pipelines', B = '/api/accounts/:acc/deals';
export const PEOPLE = 'select distinct u.id, u.name from users u join memberships m on m.user_id = u.id order by u.name';
/** The first parameter is the person who may only see their own, or null. */
const MINE = '($1::uuid is null or d.owner_id = $1)', mine = (c: Acc) => c.onlyMine ? c.me.id : null;
const SHOW = `d.id, d.name, d.value::float8 as value, d.own_value::float8 as own_value, d.own_currency, d.own_rate::float8 as own_rate, d.own_day::text as own_day, d.status, d.lost_reason, d.source, d.owner_id, d.pipeline_id, d.stage_id, d.contact_id, to_char(d.close_on, 'YYYY-MM-DD') as close_on, d.stage_at, d.closed_at, d.created_at, u.name as owner, k.name as contact`;
const FROM = 'from deals d left join users u on u.id = d.owner_id left join contacts k on k.id = d.contact_id';
export const date = (v: unknown, name: string) => { const s = maybe(v, name, 10); if (!s) return null; const d = new Date(s + 'T00:00:00Z'); return /^[12]\d{3}-\d\d-\d\d$/.test(s) && !isNaN(+d) && d.toISOString().slice(0, 10) === s ? s : fail(400, 'Enter a full date', name) };
/** A contact that this person may see, or null. */
export const contactOf = async (q: Q, c: Acc, v: unknown) => { if (!v) return null; const k = isId(v) && await q.one<{ id: string; name: string; email: string | null }>('select id, name, email from contacts where id = $1 and deleted_at is null and ($2::uuid is null or owner_id = $2)', [v, mine(c)]); return k || fail(400, 'Choose a contact from the list', 'contact_id') };
export const personOf = async (q: Q, c: Acc, v: unknown, name: string) => { if (c.onlyMine) return c.me.id; if (!v) return null; if (!isId(v) || !(await q.one('select 1 from memberships where user_id = $1', [v]))) fail(400, 'Choose somebody from the team', name); return v as string };

export const pipelines = (q: Q) => q.all(`select p.id, p.name, p.reasons, coalesce((select json_agg(json_build_object('id', s.id, 'name', s.name, 'chance', s.chance) order by s.position) from stages s where s.pipeline_id = p.id), '[]') as stages from pipelines p order by p.position, p.created_at`);
/** A new account starts with one simple pipeline, in the language of the person who opens it first. */
async function ready(q: Q, c: Acc) {
  let l = await pipelines(q); if (l.length) return l;
  await q.all('select pg_advisory_xact_lock(hashtext($1))', ['pipe' + c.account.id]); l = await pipelines(q); if (l.length) return l;
  const w = (s: string) => t(c.me.lang, s), p = await q.one('insert into pipelines (agency_id, account_id, name, reasons) values ($1, $2, $3, $4) returning id', [c.agency.id, c.account.id, w('Sales'), ['Price', 'Chose somebody else', 'No answer', 'Not a fit'].map(w)]);
  for (const [i, [n, k]] of ([['New lead', 10], ['Contacted', 25], ['Meeting booked', 50], ['Offer sent', 75]] as const).entries()) await q.all('insert into stages (agency_id, account_id, pipeline_id, name, position, chance) values ($1, $2, $3, $4, $5, $6)', [c.agency.id, c.account.id, p.id, w(n), i, k]);
  return await pipelines(q);
}

export default async function (app: FastifyInstance) {
  app.get(P, async r => { const c = await account(r); return await tx(c.scope, async q => { const l = await ready(q, c), n = await q.all(`select pipeline_id, count(*) filter (where status = 'Open')::int as open, count(*)::int as total, coalesce(sum(value) filter (where status = 'Open'), 0)::float8 as value, count(*) filter (where status = 'Won')::int as won, count(*) filter (where status = 'Lost')::int as lost from deals d where ${MINE} group by 1`, [mine(c)]); return l.map(p => ({ open: 0, total: 0, value: 0, won: 0, lost: 0, ...n.find(x => x.pipeline_id === p.id), ...p })) }) });
  const save = async (q: Q, c: Acc, b: any, pid: string | null) => {
    const name = text(b?.name, 'name', 80), reasons = [...new Set((Array.isArray(b.reasons) ? b.reasons : []).map((x: unknown) => String(x).trim().slice(0, 80)).filter(Boolean))].slice(0, 30);
    const list = (Array.isArray(b.stages) ? b.stages : []).map((s: any) => ({ id: isId(s?.id) ? s.id : null, name: text(s?.name, 'a name for each stage', 60), chance: Math.min(100, Math.max(0, Math.round(Number(s.chance)) || 0)) })) as { id: string | null; name: string; chance: number }[];
    if (!list.length) fail(400, 'A pipeline needs at least one stage'); if (list.length > 20) fail(400, 'A pipeline can have up to 20 stages');
    const p = pid ? await q.one('update pipelines set name = $2, reasons = $3 where id = $1 returning id', [pid, name, reasons]) : await q.one('insert into pipelines (agency_id, account_id, name, reasons, position) values ($1, $2, $3, $4, (select coalesce(max(position), 0) + 1 from pipelines)) returning id', [c.agency.id, c.account.id, name, reasons]);
    if (!p) return fail(404, 'Not found');
    const old = await q.all('select id from stages where pipeline_id = $1 order by position for update', [p.id]), keep: string[] = [];
    for (const [i, s] of list.entries()) {
      if (s.id && old.some(o => o.id === s.id) && !keep.includes(s.id)) { await q.all('update stages set name = $2, chance = $3, position = $4 where id = $1', [s.id, s.name, s.chance, i]); keep.push(s.id) }
      else keep.push((await q.one('insert into stages (agency_id, account_id, pipeline_id, name, chance, position) values ($1, $2, $3, $4, $5, $6) returning id', [c.agency.id, c.account.id, p.id, s.name, s.chance, i]))!.id);
    }
    // Deals of a removed stage go to the nearest stage before it that stays, or to the first one.
    for (const [i, o] of old.entries()) if (!keep.includes(o.id)) { const to = old.slice(0, i).reverse().find(x => keep.includes(x.id))?.id || keep[0]; await q.all('update deals set stage_id = $2, stage_at = now() where stage_id = $1', [o.id, to]); await q.all('delete from stages where id = $1', [o.id]) }
    return p.id as string;
  };
  app.post(P, async r => { const c = await account(r, 'admin'); return await tx(c.scope, async q => { const i = await save(q, c, r.body, null); await audit(q, r, c.me, 'Added a pipeline', (r.body as any).name, { agency: c.agency.id, account: c.account.id }); return { id: i } }) });
  app.put(P + '/:id', async r => { const c = await account(r, 'admin'); await tx(c.scope, async q => { await save(q, c, r.body, id((r.params as any).id)); await audit(q, r, c.me, 'Changed a pipeline', (r.body as any).name, { agency: c.agency.id, account: c.account.id }) }); return {} });
  app.delete(P + '/:id', async r => {
    const c = await account(r, 'admin'), i = id((r.params as any).id); await tx(c.scope, async q => {
      if (await q.one('select 1 from deals where pipeline_id = $1 limit 1', [i])) fail(409, 'This pipeline still has deals. Delete them or move them first.'); if ((await q.one('select count(*)::int n from pipelines')).n < 2) fail(409, 'Keep at least one pipeline');
      const p = await q.one('delete from pipelines where id = $1 returning name', [i]); if (!p) return fail(404, 'Not found'); await audit(q, r, c.me, 'Deleted a pipeline', p.name, { agency: c.agency.id, account: c.account.id });
    }); return {};
  });

  const filter = (r: any, c: Acc, pid: string | null) => {
    const v: unknown[] = [mine(c)], w = [MINE], add = (sql: string, x: unknown) => { v.push(x); w.push(sql.replaceAll('?', '$' + v.length)) };
    if (pid) add('d.pipeline_id = ?', pid); for (const x of String(r.query.q || '').toLowerCase().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 5)) add(`(lower(d.name) like ? or k.search like ?)`, `%${x.replace(/[\\%_]/g, '\\$&')}%`);
    if (isId(r.query.owner)) add('d.owner_id = ?', r.query.owner); return { v, w: () => w.join(' and '), add };
  };
  const pick = (l: any[], r: any) => l.find(p => p.id === r.query.pipeline) || l[0];
  app.get(B, async r => {
    const c = await account(r), z = r.query as any; return await tx(c.scope, async q => {
      const l = await ready(q, c), all = z.pipeline === 'all', p = pick(l, r), f = filter(r, c, all ? null : p.id), base = { pipelines: l, pipeline: all ? null : p.id, people: await q.all(PEOPLE), fxc: await fx(q, c.agency.id, c.account.profile?.currency || 'USD', z.cur) };
      if (z.view !== 'list') {
        f.add('d.status = ?', 'Open'); const sums = await q.all(`select d.stage_id as id, count(*)::int as n, sum(d.value)::float8 as value ${FROM} where ${f.w()} group by 1`, f.v);
        // The first 100 of each stage. The list shows the rest.
        const rows = await q.all(`select * from (select ${SHOW}, row_number() over (partition by d.stage_id order by d.position, d.created_at desc) as row, (select count(*)::int from tasks t where t.deal_id = d.id and t.done_at is null) as tasks ${FROM} where ${f.w()}) x where row <= 100 order by row`, f.v); return { ...base, sums, rows };
      }
      if (['Open', 'Won', 'Lost'].includes(z.status)) f.add('d.status = ?', z.status); const page = Math.min(Math.max(parseInt(z.page) || 1, 1), 2000), sort = own({ value: 'd.value desc', name: 'lower(d.name)', close: 'd.close_on nulls last' }, z.sort) || 'd.created_at desc';
      return { ...base, ...await q.one(`select count(*)::int as total, coalesce(sum(d.value), 0)::float8 as value ${FROM} where ${f.w()}`, f.v), page, rows: await q.all(`select ${SHOW}, s.name as stage, p.name as pipeline ${FROM} join stages s on s.id = d.stage_id join pipelines p on p.id = d.pipeline_id where ${f.w()} order by ${sort}, d.id limit 50 offset ${(page - 1) * 50}`, f.v) };
    });
  });
  app.get(B + '/export', async (r, reply) => {
    const c = await account(r, 'admin'), rows = await tx(c.scope, async q => { const x = await q.all(`select d.name, k.name as contact, k.email, k.phone, d.value::float8 as value, coalesce(d.own_value, d.value)::float8 as agreed, coalesce(d.own_currency, $1) as agreed_in, d.own_rate::float8 as rate, d.own_day::text as rate_day, p.name as pipeline, s.name as stage, d.status, d.lost_reason, d.source, u.name as owner, to_char(d.close_on, 'YYYY-MM-DD') as close_on, to_char(d.created_at, 'YYYY-MM-DD') as created, to_char(d.closed_at, 'YYYY-MM-DD') as closed, d.note ${FROM} join stages s on s.id = d.stage_id join pipelines p on p.id = d.pipeline_id order by d.created_at limit 200000`, [c.account.profile?.currency || 'USD']); await audit(q, r, c.me, 'Exported deals', String(x.length), { agency: c.agency.id, account: c.account.id }); return x });
    return reply.type('text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="deals.csv"').send('\uFEFF' + [['Deal', 'Contact', 'Email', 'Phone', `Value (${c.account.profile?.currency || 'USD'})`, 'Agreed value', 'Agreed in', 'Exchange rate', 'Day of the rate', 'Pipeline', 'Stage', 'Status', 'Lost because', 'Source', 'Owner', 'Expected', 'Added', 'Closed', 'Note'], ...rows.map(x => Object.values(x))].map(x => x.map(csvCell).join(',')).join('\r\n'));
  });
  app.get('/api/accounts/:acc/forecast', async r => {
    const c = await account(r), m = mine(c), z = c.account.timezone; return await tx(c.scope, async q => {
      const l = await ready(q, c), p = pick(l, r), v = [m, p.id], w = `where ${MINE} and d.pipeline_id = $2`, soft = 'd.value * s.chance / 100', S = 'from deals d join stages s on s.id = d.stage_id left join users u on u.id = d.owner_id';
      return { pipelines: l, pipeline: p.id, fxc: await fx(q, c.agency.id, c.account.profile?.currency || 'USD', (r.query as any).cur),
        ...await q.one(`select count(*) filter (where status = 'Open')::int as open, coalesce(sum(value) filter (where status = 'Open'), 0)::float8 as total, coalesce(sum(${soft}) filter (where status = 'Open'), 0)::float8 as likely, count(*) filter (where status = 'Won' and closed_at > now() - interval '90 days')::int as won, count(*) filter (where status = 'Lost' and closed_at > now() - interval '90 days')::int as lost, coalesce(sum(value) filter (where status = 'Won' and (closed_at at time zone $3) >= date_trunc('month', now() at time zone $3)), 0)::float8 as month ${S} ${w}`, [...v, z]),
        months: await q.all(`select to_char(d.close_on, 'YYYY-MM') as month, count(*)::int as n, sum(d.value)::float8 as value, sum(${soft})::float8 as likely ${S} ${w} and status = 'Open' group by 1 order by 1 nulls last limit 14`, v),
        stages: await q.all(`select s.id, s.name, s.chance, count(d.id)::int as n, coalesce(sum(d.value), 0)::float8 as value from stages s left join deals d on d.stage_id = s.id and d.status = 'Open' and ${MINE} where s.pipeline_id = $2 group by s.id order by s.position`, v),
        owners: await q.all(`select u.name, count(*) filter (where status = 'Open')::int as open, coalesce(sum(${soft}) filter (where status = 'Open'), 0)::float8 as likely, coalesce(sum(value) filter (where status = 'Won' and closed_at > now() - interval '90 days'), 0)::float8 as won ${S} ${w} group by 1 order by 4 desc, 3 desc limit 20`, v),
        reasons: await q.all(`select coalesce(lost_reason, '') as reason, count(*)::int as n ${S} ${w} and status = 'Lost' and closed_at > now() - interval '90 days' group by 1 order by 2 desc limit 10`, v) };
    });
  });

  const one = async (q: Q, c: Acc, i: string) => await q.one(`select ${SHOW}, d.note, d.position ${FROM} where ${MINE} and d.id = $2`, [mine(c), i]) || fail(404, 'Not found');
  const read = async (q: Q, c: Acc, b: any, old?: any) => {
    const n = Number(String(b?.value ?? '').replace(/[\s,]/g, '') || 0); if (!isFinite(n) || n < 0 || n >= 1e12) fail(400, 'Enter an amount', 'value');
    const s = await q.one('select id, pipeline_id from stages where id = $1', [isId(b?.stage_id) ? b.stage_id : null]) || fail(400, 'Choose a stage', 'stage_id'), k = await contactOf(q, c, b.contact_id);
    const w = await dealValue(q, c.agency.id, c.account.profile?.currency || 'USD', Math.round(n * 100) / 100, b.currency, old); return { name: text(b.name, 'a name for this deal', 160, 1, 'name'), value: w.value, own: w.own, stage: s.id as string, pipeline: s.pipeline_id as string, contact: k?.id || null, source: maybe(b.source, 'source', 80), note: maybe(b.note, 'note', 5000), close: date(b.close_on, 'close_on'), owner: await personOf(q, c, b.owner_id, 'owner_id') };
  };
  const TOP = '(select coalesce(min(position), 0) - 1 from deals where stage_id = $1)';
  app.get(B + '/:id', async r => { const c = await account(r); return await tx(c.scope, async q => { const d = await one(q, c, id((r.params as any).id)); return { ...d, pipelines: await pipelines(q), people: await q.all(PEOPLE), tasks: await q.all(`select id, title, to_char(due_on, 'YYYY-MM-DD') as due_on, done_at from tasks where deal_id = $1 and ($2::uuid is null or assignee_id = $2 or created_by = $2) order by done_at nulls first, due_on nulls last limit 50`, [d.id, mine(c)]), currencies: [c.account.profile?.currency || 'USD', ...await reach(q, c.agency.id, c.account.profile?.currency || 'USD')] } }) });
  app.post(B, async r => { const c = await account(r); return await tx(c.scope, async q => { const d = await read(q, c, r.body), pos = (await q.one(`select ${TOP} p`, [d.stage])).p; const x = await q.one('insert into deals (agency_id, account_id, pipeline_id, stage_id, contact_id, name, value, source, note, owner_id, close_on, position, own_value, own_currency, own_rate, own_day) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) returning id', [c.agency.id, c.account.id, d.pipeline, d.stage, d.contact, d.name, d.value, d.source, d.note, d.owner, d.close, pos, ...d.own]); await dealCheck(q, x!.id, { stage: d.stage }); return x }) });
  app.put(B + '/:id', async r => {
    const c = await account(r), i = id((r.params as any).id), b = r.body as any; await tx(c.scope, async q => {
      const o = await one(q, c, i); if (c.onlyMine && b?.contact_id === o.contact_id) b.contact_id = null; const d = await read(q, c, b, o), same = d.stage === o.stage_id; // they may keep a contact they cannot open
      if (o.status === 'Won' && d.value > o.value) await gate(q, { agency: c.agency.id, account: c.account.id }, { kind: 'Deal', ref: i, size: d.value, about: d.name, contact: d.contact, user: c.me.id, opts: { do: 'save' } });
      await q.all('update deals set name = $2, value = $3, stage_id = $4, pipeline_id = $5, contact_id = $6, source = $7, note = $8, owner_id = $9, close_on = $10, position = $11, stage_at = case when $12 then stage_at else now() end, own_value = $13, own_currency = $14, own_rate = $15, own_day = $16, updated_at = now() where id = $1', [i, d.name, d.value, d.stage, d.pipeline, d.contact || (c.onlyMine ? o.contact_id : null), d.source, d.note, d.owner, d.close, same ? o.position : (await q.one(`select ${TOP} p`, [d.stage])).p, same, ...d.own]); if (!same) await dealCheck(q, i, { stage: d.stage });
    }); return {};
  });
  /** Dropped on the board: into this stage, in front of that deal, or at the end. */
  app.post(B + '/:id/move', async r => {
    const c = await account(r), i = id((r.params as any).id), b = r.body as any; await tx(c.scope, async q => {
      const d = await one(q, c, i), s = await q.one('select id from stages where id = $1 and pipeline_id = $2 for update', [isId(b?.stage_id) ? b.stage_id : null, d.pipeline_id]) || fail(400, 'Choose a stage', 'stage_id');
      const l = (await q.all(`select id, position from deals where stage_id = $1 and status = 'Open' and id <> $2 order by position, created_at desc`, [s.id, i])), k = isId(b.before) ? l.findIndex(x => x.id === b.before) : -1, at = k < 0 ? l.length : k, a = l[at - 1]?.position, z = l[at]?.position;
      let pos = a == null ? (z ?? 1) - 1 : z == null ? a + 1 : (a + z) / 2;
      if (a != null && z != null && !(pos > a && pos < z)) { await q.all('update deals d set position = x.n from (select * from unnest($1::uuid[]) with ordinality as x(id, n)) x where d.id = x.id', [l.map(x => x.id)]); pos = at + 0.5 }
      await q.all('update deals set stage_at = case when stage_id = $2 then stage_at else now() end, stage_id = $2, position = $3, updated_at = now() where id = $1', [i, s.id, pos]); if (s.id !== d.stage_id) await dealCheck(q, i, { stage: s.id });
    }); return {};
  });
  app.post(B + '/:id/status', async r => {
    const c = await account(r), i = id((r.params as any).id), b = r.body as any, s = oneOf(b?.status, ['Open', 'Won', 'Lost'] as const, 'a status'); await tx(c.scope, async q => {
      const d = await one(q, c, i); if (s !== d.status) await dealCheck(q, i, { status: s }); if (s === 'Won' && d.status !== 'Won') await gate(q, { agency: c.agency.id, account: c.account.id }, { kind: 'Deal', ref: i, size: d.value, about: d.name, contact: d.contact_id, user: c.me.id }); await q.all(`update deals set status = $2, lost_reason = $3, closed_at = case when $2 = 'Open' then null when status = $2 then closed_at else now() end, updated_at = now() where id = $1`, [i, s, s === 'Lost' ? maybe(b.reason, 'reason', 80) : null]);
      if (s !== d.status) await audit(q, r, c.me, s === 'Won' ? 'Won a deal' : s === 'Lost' ? 'Lost a deal' : 'Reopened a deal', d.name, { agency: c.agency.id, account: c.account.id });
    }); return {};
  });
  app.delete(B + '/:id', async r => { const c = await account(r, 'admin'); await tx(c.scope, async q => { const d = await q.one('delete from deals where id = $1 returning name', [id((r.params as any).id)]); if (!d) return fail(404, 'Not found'); await audit(q, r, c.me, 'Deleted a deal', d.name, { agency: c.agency.id, account: c.account.id }) }); return {} });
}
