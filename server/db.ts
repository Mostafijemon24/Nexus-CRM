import pg from 'pg';
import { config } from './config.ts';
import { connect, lanes } from './shield/pool.ts';

pg.types.setTypeParser(20, Number); // bigint
export const pool = new pg.Pool({ connectionString: config.appUrl, max: 20, options: '-c jit=off' }); // jit: PostgreSQL would compile each question first, which costs 0.4 seconds for work of 6 milliseconds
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
