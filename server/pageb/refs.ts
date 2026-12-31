// Things of an account that a design can point to: calendars, forms, payment links and so on. Used when a design comes from somewhere else, such as a file or the AI.
import type { Q } from '../db.ts';
import { PEOPLE } from '../routes/deals.ts';

const FROM: Record<string, string> = {
  cal: 'select id, name from calendars', form: 'select id, name from forms where deleted_at is null', pay: 'select id, name from pay_links where is_on and deleted_at is null', people: PEOPLE, timer: 'select id, name from timers', store: 'select id, name from sh_stores where deleted_at is null', blog: 'select id, name from sh_blogs where deleted_at is null', product: 'select id, name from products where deleted_at is null',
  stage: `select s.id, p.name || ': ' || s.name as name from stages s join pipelines p on p.id = s.pipeline_id`, part_of: 'select id, name from page_parts where is_global',
};
export const KINDS = Object.keys(FROM);
export type Refs = { id: (kind: string, v: string) => string; name: (kind: string, id: string) => string; list: (kind: string) => { id: string; name: string }[] };
/** Finds things by their number or their name. Only what this account has can be found. */
export async function refsOf(q: Q, only = KINDS): Promise<Refs> {
  const all = new Map<string, { id: string; name: string }[]>(); for (const k of only) all.set(k, (await q.all(FROM[k]! + ' limit 3000')).map(x => ({ id: x.id, name: String(x.name) })));
  const list = (k: string) => all.get(k) || [], low = (s: string) => s.trim().toLowerCase();
  return { list, id: (k, v) => (list(k).find(x => x.id === v) || list(k).find(x => low(x.name) === low(v)))?.id || '', name: (k, i) => list(k).find(x => x.id === i)?.name || '' };
}
/** The pictures and files named in a text that really belong to this account. */
export async function picsOf(q: Q, s: string): Promise<Set<string>> {
  const a = [...new Set([...s.matchAll(/\/a\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/g)].map(m => m[1]!))].slice(0, 2000), m = [...new Set([...s.matchAll(/\/media\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/g)].map(m => m[1]!))].slice(0, 500);
  return new Set([...(a.length ? await q.all('select id from assets where id = any($1::uuid[])', [a]) : []).map(x => '/a/' + x.id), ...(m.length ? await q.all('select id from media_files where id = any($1::uuid[])', [m]) : []).map(x => '/media/' + x.id)]);
}
