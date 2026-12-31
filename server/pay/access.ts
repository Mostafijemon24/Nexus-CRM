// What a plan allows, and what an unpaid bill means.
import { Fail } from '../http.ts';
import { PATHS as MORE } from '../registry.ts';

const fail = (status: number, message: string): never => { throw new Fail(status, message) };
/** The parts of the program that a plan can leave out. Contacts are always there. */
export const FEATURES = ['inbox', 'calendar', 'deals', 'flows', 'sites', 'phone', 'money', 'ai', 'members', 'marketing', 'reputation', 'care'] as const;
const PATHS: [RegExp, typeof FEATURES[number]][] = [[/^(conversations|messages|snippets)/, 'inbox'], [/^(calendars|appointments|blocks)/, 'calendar'], [/^(deals|pipelines)/, 'deals'], [/^(flows|campaigns|keywords|mail-rules|target)/, 'flows'], [/^(forms|sites|domains)/, 'sites'], [/^calls/, 'phone'], [/^money(?!\/(billing|wallet))/, 'money'], [/^ai/, 'ai']];
export type Access = { id: string; plan: string | null; name: string | null; status: string; late_at: string | null; until: string | null; free: boolean; features: string[] | null; off: string[]; limits: { people?: number | null; contacts?: number | null; accounts?: number | null; wp?: number | null } } | null;
export const missing = (a: Access) => FEATURES.filter(f => a?.off.includes(f) || (a?.features && !a.features.includes(f)));
const days = (s: string | null) => s ? (Date.now() - Date.parse(s)) / 86400_000 : 0;
/** What an unpaid bill means right now. Nothing is ever deleted. */
export const standing = (a: Access): 'ok' | 'late' | 'read' | 'off' => !a || a.free ? 'ok' : a.status === 'Paused' || a.status === 'Cancelled' ? 'off' : a.status === 'Late' ? days(a.late_at) >= 14 ? 'off' : days(a.late_at) >= 7 ? 'read' : 'late' : 'ok';
/** Stops a request that the plan does not allow. Reading stays possible, so nobody loses sight of their own data. */
export function guard(method: string, path: string, mine: Access, above: Access, top: boolean) {
  const rest = path.replace(/^\/api\/accounts\/[^/]+\/?/, ''), get = method === 'GET' || method === 'HEAD'; if (/^money\/(billing|wallet)/.test(rest)) return;
  if (standing(above) === 'off') fail(402, 'This agency is paused because a payment is missing'); if (standing(above) === 'read' && !get) fail(402, 'You can look at everything, but not change it, until the open bill is paid');
  if (standing(mine) === 'off' && !top) fail(402, 'This account is paused because a payment is missing. Your data is safe.');
  if (!get) { const f = [...MORE, ...PATHS].find(([r]) => r.test(rest))?.[1]; if (f && (missing(mine) as string[]).includes(f)) fail(403, 'This is not part of your plan') }
}
