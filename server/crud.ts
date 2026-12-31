// Lists that people add to, change and delete. A screen that is only that needs no routes of its own.
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from './db.ts';
import { account, audit, fail, id, isId } from './http.ts';

export type Acc = Awaited<ReturnType<typeof account>>;
export const at = (c: Acc) => ({ agency: c.agency.id, account: c.account.id });
/** For lists and objects in a jsonb column. */
export const j = (v: unknown) => JSON.stringify(v ?? null);
export type Crud = {
  /** /api/accounts/:acc/<path> */ path: string; table: string;
  /** For the audit log: "Added a company". */ what: string;
  /** Reads and checks what was sent. The keys are columns. old: the row that is changed, or null for a new one. */
  read: (b: any, q: Q, c: Acc, old: any | null) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Columns of the list. The table is called x. */ select?: string; /** More tables: "left join users u on u.id = x.owner_id". */ join?: string;
  /** Always true for what is shown, for example "x.deleted_at is null". */ where?: string; order?: string;
  /** Columns that the search box looks into. */ search?: string[];
  /** Name in the address → condition with ? for the value. */ filter?: Record<string, string>;
  /** Who may change it. Reading is open to the team. */ need?: 'any' | 'admin'; /** Who may read it. */ see?: 'any' | 'admin';
  /** People who only see their own contacts: the column with their number, or 'all' when the list holds nothing about customers: they read it and may add to it, but what everybody uses is changed by others. Without it they are refused. */ own?: string;
  /** Deleting only marks it with deleted_at. */ soft?: boolean;
  /** Before deleting. Throw with fail() when it cannot go. */ gone?: (q: Q, c: Acc, row: any) => Promise<unknown>;
  /** After saving, in the same transaction. */ saved?: (q: Q, c: Acc, id: string, row: any, old: any | null, b: any) => Promise<unknown>;
  /** Changes a row before it is shown. */ show?: (row: any, q: Q, c: Acc) => any; /** More for the answer of the list: numbers for the top, choices for the form. */ extra?: (q: Q, c: Acc) => Promise<object>;
  /** The most that one account can have. */ max?: number;
};
export function crud(app: FastifyInstance, o: Crud) {
  const B = `/api/accounts/:acc/${o.path}`, log = (q: Q, r: any, c: Acc, did: string, name: unknown) => audit(q, r, c.me, `${did} ${o.what}`, String(name ?? ''), { agency: c.agency.id, account: c.account.id });
  const enter = async (r: any, need: 'any' | 'admin' = 'any') => { const c = await account(r, need); if (c.onlyMine && !o.own) fail(403, 'You do not have access to this'); return c };
  const shared = (c: Acc) => { if (c.onlyMine && o.own === 'all') fail(403, 'You do not have access to this') };
  const base = (c: Acc) => { const v: unknown[] = [], w = [o.where || 'true']; if (c.onlyMine && o.own !== 'all') { v.push(c.me.id); w.push(`${o.own} = $1`) } return { v, w, add: (sql: string, x: unknown) => { v.push(x); w.push(sql.replaceAll('?', '$' + v.length)) } } };
  const SQL = `select ${o.select || 'x.*'} from ${o.table} x ${o.join || ''}`, show = async (l: any[], q: Q, c: Acc) => { if (!o.show) return l; const z = []; for (const x of l) z.push(await o.show(x, q, c)); return z };
  const row = async (q: Q, c: Acc, i: string, lock = false) => { const f = base(c); f.add('x.id = ?', i); return await q.one(lock ? `select x.* from ${o.table} x ${o.join || ''} where ${f.w.join(' and ')} for update of x` : `${SQL} where ${f.w.join(' and ')}`, f.v) || fail(404, 'Not found') };
  const save = async (r: any, i: string | null) => { const c = await enter(r, o.need), b = r.body || {}; if (i) shared(c); return await tx(c.scope, async q => {
    const old = i ? await row(q, c, i, true) : null, d = await o.read(b, q, c, old); if (!i && c.onlyMine && o.own && o.own !== 'all' && o.own.startsWith('x.')) d[o.own.slice(2)] = c.me.id;
    if (!i && (await q.one(`select count(*)::int n from ${o.table}`))!.n >= (o.max || 20000)) fail(409, 'There is no room for more of these');
    const k = Object.keys(d), n = i ? (k.length && await q.all(`update ${o.table} set ${k.map((x, z) => `"${x}" = $${z + 2}`).join(', ')} where id = $1`, [i, ...k.map(x => d[x])]), i) : (await q.one(`insert into ${o.table} (agency_id, account_id${k.map(x => `, "${x}"`).join('')}) values ($1, $2${k.map((_x, z) => `, $${z + 3}`).join('')}) returning id`, [c.agency.id, c.account.id, ...k.map(x => d[x])]))!.id as string;
    await o.saved?.(q, c, n, d, old, b); await log(q, r, c, i ? 'Changed' : 'Added', d.name ?? d.title ?? old?.name ?? old?.title); return { id: n };
  }) };
  app.get(B, async r => { const c = await enter(r, o.see), q0 = r.query as any, off = Math.max(0, Math.floor(Number(q0.offset)) || 0); return await tx(c.scope, async q => {
    const f = base(c); if (o.search) for (const s of String(q0.q || '').toLowerCase().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 5)) f.add(`(${o.search.map(x => `lower(${x}::text) like ?`).join(' or ')})`, `%${s.replace(/[\\%_]/g, '\\$&')}%`);
    for (const [k, sql] of Object.entries(o.filter || {})) { const x = q0[k]; if (x === undefined || x === '') continue; if (/_id\b[^?]*\?|::uuid/.test(sql) && !isId(x)) continue; f.add(sql, x) }
    const w = f.w.join(' and '), total = (await q.one(`select count(*)::int n from ${o.table} x ${o.join || ''} where ${w}`, f.v))!.n, rows = await q.all(`${SQL} where ${w} order by ${o.order || 'x.created_at desc'} limit 50 offset ${off}`, f.v);
    return { rows: await show(rows, q, c), total, ...(off ? {} : await o.extra?.(q, c)) };
  }) });
  app.get(B + '/:id', async r => { const c = await enter(r, o.see); return await tx(c.scope, async q => (await show([await row(q, c, id((r.params as any).id))], q, c))[0]) });
  app.post(B, r => save(r, null)); app.put(B + '/:id', r => save(r, id((r.params as any).id)));
  app.delete(B + '/:id', async r => { const c = await enter(r, o.need); shared(c); await tx(c.scope, async q => { const x = await row(q, c, id((r.params as any).id), true); await o.gone?.(q, c, x); await q.all(o.soft ? `update ${o.table} set deleted_at = now() where id = $1` : `delete from ${o.table} where id = $1`, [x.id]); await log(q, r, c, 'Deleted', x.name ?? x.title) }); return {} });
}
