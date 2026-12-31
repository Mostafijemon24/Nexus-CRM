// What stays closed while support works in the login of somebody else, and how such a visit ends. Used by session() in server/http.ts, so nothing that asks who is logged in can forget it.
import type { FastifyRequest } from 'fastify';
import { tx } from '../db.ts';
import { audit } from '../http.ts';

export type Visit = { visit: string; id: string; name: string; until: string; agency: string };
/** The dangerous addresses of server/login/proof.ts, which this file cannot import itself. */
export const MORE: ((method: string, url: string) => boolean)[] = [];

const IN = '/api/accounts/:acc';
/** Closed for reading too: the login itself, keys, copies of data, private talk and notes, and passes that would work longer than the visit. */
const NEVER = [
  /^\/api\/me(\/|$)(?!profile$)/, /^\/api\/mobile\//, /^\/api\/platform(\/|$)/, /^\/desktop\//, /^\/api\/desktop\//, /^\/meta\/signup/, /^\/sso\//, /^\/api\/public\/video\//,
  /\.csv$|\.zip$|\/(export|csv|download|backup|backups|feed|keys?|secrets?|scim|sso|passkeys?|password|token|totp|copy\/file)(\/|$)/, /\/bulk\/:id\/file$|\/report\/person\/:id\/copy$|\/web\/import/,
  /\/team-chat(\/|$)/, /\/law\/(private|sso|emergency|proof|lists|requests)(\/|$)/, /^\/api\/agency\/(compliance|law)\//,
  /\/calls\/(pass|other|ring)(\/|$)/, /\/wa-(calls|live)(\/|$)/, /\/live-(link|recordings)(\/|$)/, /\/money\/terminal(\/|$)/, /\/wphost\/:id\/(login|files?|text|backups)(\/|$)/, /\/phone-wallet\/link\//,
];
/** Closed for every change: who may get in, where data and money go, what other programs may do, links that work longer than the visit, which news the person gets, and what costs money. */
const LOOK = [
  /^\/api\/agency(\/|$)/, /\/team(\/|$)/, /\/law(\/|$)/, /\/(connections|channels|providers|whatsapp|mcp|ai\/key|ai\/companies|sites|domains|wphost|calendar-sync|moving|books|net|gbp|tiktok-inbox|data-rules|forward|mail-rules)(\/|$)/,
  /\/report\/(hooks|keys|slack|apps|labs|limits)(\/|$)/, /\/money\/(providers|settings|billing|wallet|plans|subscriptions|gifts|terminal|transactions)(\/|$)/, /\/(refund|payout|deposit|partners-pay|partner-program|commissions|billing|wallet|pay)(\/|$)/, /\/partners\/:id\/link$/, /\/ads(-|\/|$)/,
  /\/calls$/, /\/live-meetings(\/|$)/, /\/video-link$/, /\/mobile(\/|$)/, /\/line\/ports(\/|$)/, /\/channels\/phones\//, /\/web\/(export|wordpress)(\/|$)/, /\/bulk\/:id\/do$/, /\/contacts\/import$/, /\/support$/, /^\/api\/me\//, /\/calls\//, /\/(approvals|purchases|suppliers|partners)(\/|$)/, /\/(approve|decide|sign|forget)$/, /\/report\/(own|notify)(\/|$)/, /\/report\/audits\/:id\/share$/, /\/portal\/look$/, /\/events\/:id\/cancel$/, /\/(letters|phone-wallet|sheets|company-facts|caller-check|buy-domain|brand-watch)(\/|$)/,
];
/** Actions that stand in the address itself, or in what was sent. */
const DOES = /^(refund|payout|login|password|invite|reset|paid|pay|charge|stop|cancel|keep|link|code)$/;
export function closedAt(method: string, url: string, params: any = {}, body: any = {}): boolean {
  const read = method === 'GET' || method === 'HEAD' || method === 'OPTIONS'; if (NEVER.some(x => x.test(url))) return true; if (!read && LOOK.some(x => x.test(url))) return true;
  if (!read && [params?.do, params?.what].some(x => x !== undefined && DOES.test(String(x)))) return true; if (!read && url === IN + '/bulk' && body?.kind === 'export') return true; if (!read && url === IN + '/food-orders/:id/state' && body?.state === 'Cancelled') return true; /* money goes back */ return MORE.some(f => f(method === 'HEAD' ? 'GET' : method, url));
}
export const closed = (r: FastifyRequest) => closedAt(r.method, r.routeOptions?.url || '', r.params, r.body);

export async function endVisit(visit: string, why: 'Ended' | 'Time was over' | 'Right was taken away' | 'Logged out') {
  await tx({ scope: 'auth' }, async q => {
    const v = await q.one('update m2_visits set ended_at = least(now(), until), why = $2 where id = $1 and ended_at is null returning *', [visit, why]); if (!v) return;
    await audit(q, null, { id: v.by_id, name: v.by_name }, 'Ended support access', `${v.user_name} (${v.user_email})`, { agency: v.agency_id, account: v.accounts.length === 1 ? v.accounts[0] : undefined });
  });
}
