// Hosted websites as a visitor sees them: the CRM opens each one over the internet. The hosting server looks from inside and does not notice a wrong DNS entry, an old certificate or a closed port.
import { call } from '../campaigns.ts';
import { config } from '../config.ts';
import type { Q } from '../db.ts';
import { notify } from '../notify.ts';

export type Seen = { ok: boolean; why: string } | null;
const WHY: [RegExp, string][] = [[/ENOTFOUND|EAI_AGAIN|NXDOMAIN|cannot be found|not found/i, 'The address cannot be found. Look at the DNS entry of the domain.'], [/CERT|certificate|altname|self.signed|SSL|TLS/i, 'The certificate of the website is not valid'], [/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/i, 'The server refuses the connection'], [/took too long|ETIMEDOUT/i, 'It took too long to answer']];
/** One visit. An answer below 500 counts, also a login page or a page that is not there: the website speaks. null: not looked. */
export const outside = { visit: async (url: string): Promise<Seen> => {
  if (config.test) return null;
  try { const r = await call(url, { method: 'GET', ms: 20_000, max: 200 }); return r.status >= 500 ? { ok: false, why: `The website answers with the error ${r.status}` } : { ok: true, why: '' } } catch (e: any) { const m = `${e.code || ''} ${e.message || ''}`; return { ok: false, why: WHY.find(([x]) => x.test(m))?.[1] || 'The website cannot be reached' } }
} };
/** Writes down what was seen. News only after two misses, and only when it worked from outside before: a new domain needs hours, and a CRM on the same machine may never get through to itself. */
export async function noteSeen(q: Q, s: { id: string; agency_id: string; account_id: string; name: string; host: string; parent_id: string | null }, x: Seen, o: { inside: boolean; kind: string; go: string }) {
  if (!x) return; const at = { agency: s.agency_id, account: s.account_id };
  const w = await q.one(`update wh_sites set out_at = now(), out_ok_at = case when $2 then now() else out_ok_at end, out_fails = case when $2 then 0 else out_fails + 1 end, out_error = $3 where id = $1 returning out_fails, out_ok_at, out_down_at`, [s.id, x.ok, x.why || null]); if (!w) return;
  await q.all('update wh_days set out_checks = out_checks + 1, out_fails = out_fails + $2 where site_id = $1 and day = current_date', [s.id, x.ok ? 0 : 1]);
  // When the website is down altogether, the look from inside has said so already.
  if (!x.ok && o.inside && w.out_fails >= 2 && w.out_ok_at && !w.out_down_at) { await q.all('update wh_sites set out_down_at = now() where id = $1', [s.id]); if (!s.parent_id) await notify(q, at, { kind: o.kind, title: 'Visitors cannot reach a website', text: `${s.name} (${s.host}): ${x.why}`, go: o.go }) }
  else if (x.ok && w.out_down_at) { await q.all('update wh_sites set out_down_at = null where id = $1', [s.id]); if (!s.parent_id) await notify(q, at, { kind: o.kind, title: 'Visitors can reach a website again', text: `${s.name} (${s.host})`, go: o.go }) }
}
