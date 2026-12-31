// The WhatsApp business account: numbers, templates, forms, quality.
import type { Q } from '../db.ts';
import { ACCOUNT } from '../meta-wa/news.ts';
import type { At } from '../talk.ts';
import { filled } from './forms.ts';
import type { News } from './in.ts';
import { templateNews } from './templates.ts';
import { priced } from './touch.ts';
type Told = { (q: Q, at: At, n: News): Promise<void>; filled: (q: Q, at: At, o: { contact: string; message: string; answers: any }) => Promise<void>; priced: (q: Q, at: At, m: any, p: { category?: string; billable?: boolean; type?: string }) => Promise<void> };
type Work = (q: Q, at: At, n: News, v: any) => Promise<unknown>;
const template: Work = (q, at, n, v) => templateNews(q, at, n.body.field, v);
/** Who works off which field of the news about the account. */
const FIELDS: Record<string, Work> = { ...ACCOUNT, message_template_status_update: template, message_template_quality_update: template, template_category_update: template, flows: template };
export const accountNews: Told = Object.assign(async (q: Q, at: At, n: News) => { const f = String(n.body?.field || ''); if (Object.hasOwn(FIELDS, f)) await FIELDS[f]!(q, at, n, n.body.value || {}) }, { filled, priced: (q: Q, _at: At, m: any, p: any) => priced(q, m, p) });
