// The WhatsApp business account: numbers, templates, forms, quality.
import type { Q } from '../db.ts';
import type { At } from '../talk.ts';
import type { News } from './in.ts';
import { filled } from './forms.ts';
import { templateNews } from './templates.ts';
type Told = { (q: Q, at: At, n: News): Promise<void>; filled: (q: Q, at: At, o: { contact: string; message: string; answers: any }) => Promise<void>; priced: (q: Q, at: At, m: any, p: { category?: string; billable?: boolean; type?: string }) => Promise<void> };
export const accountNews: Told = Object.assign(async (q: Q, at: At, n: News) => {
  if (/^(message_template_(status|quality)_update|template_category_update|flows)$/.test(n.body.field)) return templateNews(q, at, n.body.field, n.body.value);
}, { filled, priced: async () => {} });
