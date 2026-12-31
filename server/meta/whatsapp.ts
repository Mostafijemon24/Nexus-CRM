// The WhatsApp business account: numbers, templates, forms, quality.
import type { Q } from '../db.ts';
import type { At } from '../talk.ts';
import type { News } from './in.ts';
import { priced } from './touch.ts';
type Told = { (q: Q, at: At, n: News): Promise<void>; filled: (q: Q, at: At, o: { contact: string; message: string; answers: any }) => Promise<void>; priced: (q: Q, at: At, m: any, p: { category?: string; billable?: boolean; type?: string }) => Promise<void> };
export const accountNews: Told = Object.assign(async () => {}, { filled: async () => {}, priced: (q: Q, _at: At, m: any, p: any) => priced(q, m, p) });
