import pg from 'pg';
import { config } from './config.ts';
import { healthKeys } from './crypto.ts';
import { connect, lanes } from './shield/pool.ts';

pg.types.setTypeParser(20, Number); // bigint
export const pool = new pg.Pool({ connectionString: config.appUrl, max: 20, options: `-c jit=off -c app.hk=${healthKeys[0]} -c app.hk_old=${healthKeys.slice(1).join(',')}` }); // jit: PostgreSQL would compile each question first, which costs 0.4 seconds for work of 6 milliseconds
pool.on('error', e => console.error('database connection lost:', e.message));

export type Scope =
  | { scope: 'auth' | 'platform' | 'system' }
  | { scope: 'agency'; agency: string }
  | { scope: 'account'; agency: string; account: string; /** who does it, so that nobody gets news about their own work */ user?: string };
export type Q = { all: <T = any>(sql: string, v?: unknown[]) => Promise<T[]>; one: <T = any>(sql: string, v?: unknown[]) => Promise<T | undefined>; raw: pg.PoolClient };

/** The only way to reach the database. Every transaction says whose data it is about, and PostgreSQL enforces it. */
export async function tx<T>(s: Scope, fn: (q: Q) => Promise<T>, snapshot = false): Promise<T> {
  const { c, done } = await connect(pool), l = lanes.getStore(); let broken: Error | undefined;
  try {
    await c.query(snapshot ? 'begin isolation level repeatable read' : 'begin');
    await c.query(`select set_config('app.scope', $1, true), set_config('app.agency', $2, true), set_config('app.account', $3, true), set_config('app.user', $4, true)${l ? `, set_config('statement_timeout', '${l.known ? 120 : 10}s', true)` : ''}`, [s.scope, 'agency' in s ? s.agency : '', 'account' in s ? s.account : '', 'user' in s && s.user || '']);
    const all = async (sql: string, v?: unknown[]) => (await c.query(sql, v)).rows as any[];
    const r = await fn({ all, one: async (sql, v) => (await all(sql, v))[0], raw: c });
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(x => { broken = x });
    throw e;
  } finally { done(broken) }
}

/** The rules between customers hold for a login with few rights only. With a login that owns the tables, or that may pass by the rules, the program must not start. */
export async function guard() {
  const r = (await pool.query(`select rolsuper or rolbypassrls or exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f') and pg_has_role(current_user, c.relowner, 'member')) as wide from pg_roles where rolname = current_user`)).rows[0];
  if (r?.wide !== false) throw new Error('DATABASE_URL has to use the login nexus_app. The one that is there could read the data of all customers past the rules of the database.');
}
