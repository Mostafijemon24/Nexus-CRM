// Comments under posts, and forms inside ads, of the Facebook page and the Instagram account.
import type { Q } from '../db.ts';
import { askComment, takeComment } from '../meta-social/comments.ts';
import { askLead, takeLead } from '../meta-social/leads.ts';
import type { At } from '../talk.ts';
import type { News } from './in.ts';
export { answerComment, privateAnswer } from '../meta-social/comments.ts';
/** ask: what has to be fetched at Meta before the database is touched. */
type Do = { (q: Q, at: At, n: News, more: any): Promise<void>; ask?: (scope: any, n: News) => Promise<any> };
export const commented: Do = (q, at, n, post) => takeComment(q, at, n, post);
commented.ask = askComment;
export const leadCame: Do = (q, at, n, lead) => takeLead(q, at, n, lead);
leadCame.ask = askLead;
