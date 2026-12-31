// Comments under posts, and forms inside ads, of the Facebook page and the Instagram account.
import type { Q } from '../db.ts';
import type { At } from '../talk.ts';
import type { News } from './in.ts';
/** ask: what has to be fetched at Meta before the database is touched. */
type Do = { (q: Q, at: At, n: News, more: any): Promise<void>; ask?: (scope: any, n: News) => Promise<any> };
export const commented: Do = async () => {};
export const leadCame: Do = async () => {};
