// What an account has set up for the parts in this folder. One row, one key for each part.
import type { Q } from '../db.ts';
import type { Acc } from '../crud.ts';

export const settings = async <T extends object>(q: Q, key: string, first: T): Promise<T> => ({ ...first, ...(await q.one('select data->$1::text as v from gp_settings', [key]))?.v });
export const keep = (q: Q, c: Acc, key: string, v: object) => q.all('insert into gp_settings (account_id, agency_id, data) values ($1, $2, jsonb_build_object($3::text, $4::jsonb)) on conflict (account_id) do update set data = gp_settings.data || excluded.data, updated_at = now()', [c.account.id, c.agency.id, key, JSON.stringify(v)]);
export const flat = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
