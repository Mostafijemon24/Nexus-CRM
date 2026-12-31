// A phone that lost its connection does not know whether its message arrived, so it sends it again with the same key. The work is done only the first time.
import type { Q } from '../db.ts';
type At = { agency: string; account: string };
/** Runs f once for each key. Two requests at the same moment: the second one waits for the first and gets its answer. When f fails, nothing is kept and the next try runs it. */
export async function once<T>(q: Q, at: At, user: string, key: unknown, f: () => Promise<T>): Promise<T> {
  if (typeof key !== 'string' || !/^[\w-]{16,64}$/.test(key)) return await f();
  if (!await q.one('insert into mb_once (agency_id, account_id, user_id, key) values ($1, $2, $3, $4) on conflict do nothing returning key', [at.agency, at.account, user, key])) return (await q.one('select answer from mb_once where user_id = $1 and key = $2', [user, key]))?.answer ?? {} as T;
  const a = await f(); await q.all('update mb_once set answer = $3 where user_id = $1 and key = $2', [user, key, JSON.stringify(a ?? {})]); return a;
}
