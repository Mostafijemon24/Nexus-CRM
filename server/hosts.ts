// Web addresses that customers bring along. An address belongs to whoever has the key of this program in its DNS, for agencies, pages and hosted websites alike.
import { resolve4, resolveCname, resolveTxt } from 'node:dns/promises';
import { fail } from './http.ts';
import type { Q } from './db.ts';

export const names = { txt: resolveTxt as (h: string) => Promise<string[][]>, cname: resolveCname as (h: string) => Promise<string[]>, a: resolve4 as (h: string) => Promise<string[]> };
/** The keys that are in the DNS of an address now. */
export const keysAt = async (host: string) => (await names.txt('_nexus.' + host).catch(() => [])).map(x => x.join(''));
export const leadsTo = async (host: string, target: string) => (await names.cname(host).catch(() => [])).some(x => x.replace(/\.$/, '').toLowerCase() === target);
const HOLD = `select 'agencies' as t, id, domain_token as key from agencies where custom_domain = $1 and domain_ok union all select 'page_domains', id, token from page_domains where host = $1 and ok union all select 'wh_hosts', id, token from wh_hosts where host = $1 and ok`;
/** Refuses an address that somebody else holds. seen: the keys in its DNS. When only the key of the new one is there, the address has a new owner and the old place lets go of it. Needs scope 'system'. */
export async function claim(q: Q, host: string, me: string, seen: string[] = []) {
  await q.all('select pg_advisory_xact_lock(hashtext($1))', ['host:' + host]);
  for (const x of await q.all(HOLD, [host])) {
    if (x.id === me) continue; if (!seen.length || seen.includes(x.key) || x.t === 'wh_hosts') fail(409, 'This domain is already in use', 'host');
    await q.all(x.t === 'agencies' ? 'update agencies set domain_ok = false where id = $1' : 'update page_domains set ok = false where id = $1', [x.id]);
  }
}
