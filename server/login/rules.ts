// The rules for logging in: of the whole platform (settings, key security) and of one agency (agency_opts, key security).
import { BlockList, isIP, isIPv6 } from 'node:net';
import type { Q } from '../db.ts';
import { fail, type Agency } from '../http.ts';
import { baseHost } from '../config.ts';

/** two: at the address of the platform. two_all: at every agency. leaks: ask whether a password was stolen elsewhere. hours: the longest time of one login. */
export type Rules = { two: boolean; two_all: boolean; leaks: boolean; hours: number | null };
export const rulesOf = async (q: Q): Promise<Rules> => { const v = (await q.one(`select value from settings where key = 'security'`))?.value || {}; return { two: v.two === true, two_all: v.two_all === true, leaks: v.leaks !== false, hours: Number(v.hours) || null } };
export const hoursIn = (v: unknown) => { if (v === '' || v == null) return null; const n = Math.floor(Number(v)); return n >= 1 && n <= 720 ? n : fail(400, 'Enter 1 to 720 hours', 'hours') };
/** The longest time of one login at this address: the shorter of the two rules. */
export async function hoursFor(q: Q, agency: string | null) { const l = [(await rulesOf(q)).hours, agency ? Number((await q.one(`select value->>'hours' as h from agency_opts where agency_id = $1 and key = 'security'`, [agency]))?.h) || null : null].filter((x): x is number => !!x); return l.length ? Math.min(...l) : null }
/** All addresses at which people of an agency are logged in. */
export const hostsOf = async (q: Q, a: Pick<Agency, 'id' | 'slug' | 'custom_domain'>) => [`${a.slug}.${baseHost}`, ...(a.custom_domain ? [a.custom_domain] : []), ...(await q.all('select slug from old_hosts where agency_id = $1', [a.id])).map(x => `${x.slug}.${baseHost}`)];

/* Keys of other programs: until when, and from where. */
export const listIn = (v: unknown, field = 'ips') => { const l = [...new Set((Array.isArray(v) ? v.map(String) : String(v || '').split(/[\s,]+/)).map(x => x.trim()).filter(Boolean))]; if (l.length > 50) fail(400, 'Enter at most 50 addresses', field); for (const x of l) { const [a, n, more] = x.split('/'); if (!isIP(a!) || more !== undefined || (n !== undefined && !(/^\d{1,3}$/.test(n) && +n > 0 && +n <= (isIPv6(a!) ? 128 : 32)))) fail(400, 'One of these is not an IP address or range', field) } return l };
export const endIn = (v: unknown, field = 'expires') => { if (v === '' || v == null) return null; const d = /^\d{4}-\d\d-\d\d$/.test(String(v)) ? new Date(v + 'T23:59:59Z') : new Date(NaN); if (isNaN(+d)) return fail(400, 'Enter a date', field); if (+d < Date.now()) fail(400, 'Choose a day that is still to come', field); return d };
/** Why a key may not be used now, or null. */
export function refused(k: { expires_at?: Date | string | null; ips?: string[] | null }, ip: string): { status: 401 | 403; why: string } | null {
  if (k.expires_at && +new Date(k.expires_at) <= Date.now()) return { status: 401, why: 'This key has expired' }; if (!k.ips?.length) return null;
  const at = ip.replace(/^::ffff:(?=\d+\.)/i, ''), kind = (x: string) => isIPv6(x) ? 'ipv6' : 'ipv4', b = new BlockList(); for (const x of k.ips) { const [a, n] = x.split('/'); if (n) b.addSubnet(a!, +n, kind(a!)); else b.addAddress(a!, kind(a!)) }
  return isIP(at) && b.check(at, kind(at)) ? null : { status: 403, why: 'This key may not be used from this address' };
}
