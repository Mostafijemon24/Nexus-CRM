// The WhatsApp business account: numbers, templates, forms, quality.
import type { Q } from '../db.ts';
import { ACCOUNT } from '../meta-wa/news.ts';
import type { At } from '../talk.ts';
import type { News } from './in.ts';
import { priced } from './touch.ts';
type Told = { (q: Q, at: At, n: News): Promise<void>; filled: (q: Q, at: At, o: { contact: string; message: string; answers: any }) => Promise<void>; priced: (q: Q, at: At, m: any, p: { category?: string; billable?: boolean; type?: string }) => Promise<void> };
/** Who works off which field of the news about the account. Each area adds its own line. */
const FIELDS: Record<string, (q: Q, at: At, n: News, v: any) => Promise<unknown>> = {
  ...ACCOUNT,
};
export const accountNews: Told = Object.assign(async (q: Q, at: At, n: News) => { const f = String(n.body?.field || ''); if (Object.hasOwn(FIELDS, f)) await FIELDS[f]!(q, at, n, n.body.value || {}) }, {
  // meta-tpl: somebody sent a form inside WhatsApp
  filled: async () => {},
  // meta-touch: what a delivered message costs
  priced: (q: Q, _at: At, m: any, p: any) => priced(q, m, p),
});
