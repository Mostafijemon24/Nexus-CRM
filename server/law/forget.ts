// Everything that is known about one person: as a copy, and taking it away again.
import type { Q } from '../db.ts';
import { LINKS } from '../registry.ts';

export type Kept = { what: string; n: number; why: string };
/** What stays, because a law asks for it or somebody else has a right to it. */
const LEDGER: Record<string, [string, string]> = { invoices: ['Invoices', 'Tax law asks to keep them'], payments: ['Payments', 'Tax law asks to keep them'], subscriptions: ['Subscriptions', 'They belong to payments'], orders: ['Orders', 'Tax law asks to keep them'], sh_orders: ['Shop orders', 'Tax law asks to keep them'], gift_cards: ['Gift cards', 'Money was paid for them'], documents: ['Signed documents', 'A contract has to be shown later'], signers: ['Signatures', 'A contract has to be shown later'], partners: ['Partner agreement', 'Money was paid out'], loyalty_moves: ['Book of loyalty points, without the name', 'It cannot be changed, so that the points stay right'], commissions: ['Commissions', 'Money was paid out'], rp_consents: ['Consent log, without the name', 'It shows that the rules were kept'], rp_requests: ['Privacy requests, without the name', 'They show that the rules were kept'], lw_emergencies: ['Emergency access, without the name', 'The log of access has to be kept'] };
/** Rows that are only about this person go as a whole. In the others the personal parts are taken out. */
const GONE = new Set(['merges', 'visitors', 'bulk_items', 'link_clicks', 'approvals', 'route_log', 'sh_carts', 'sh_waiting', 'leads', 'prospects', 'video_reviews', 'work_runs', 'ai_gaps', 'tasks']);
const OWN = ['name', 'title', 'subject', 'email', 'phone', 'address', 'note', 'body', 'text', 'answers', 'message', 'person', 'place', 'city', 'website', 'about', 'details', 'signed_by', 'report', 'fields', 'from_id', 'question', 'guest_note', 'ship'];
/** Takes a person out of the account for good. Says what stays and why. */
export async function forget(q: Q, contact: string): Promise<Kept[] | null> {
  await q.all(`select set_config('app.quiet', 'on', true)`); const k = await q.one('select id, email from contacts where id = $1 for update', [contact]); if (!k) return null; const kept: Kept[] = [];
  const refs = (await q.all(`select c.conrelid::regclass::text as tb, a.attname as col from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1] where c.confrelid = 'contacts'::regclass and c.contype = 'f' and c.confdeltype = 'n' order by 1`)) as { tb: string; col: string }[];
  const cols = await q.all(`select table_name as t, column_name as c, data_type as k, is_nullable = 'YES' as free from information_schema.columns where table_schema = 'public' and table_name = any($1)`, [refs.map(x => x.tb)]);
  for (const { tb, col } of refs) {
    if (LEDGER[tb]) { const n = (await q.one(`select count(*)::int as n from "${tb}" where "${col}" = $1`, [contact]))!.n; if (n) kept.push({ what: LEDGER[tb]![0], n, why: LEDGER[tb]![1] }); continue } const mine = cols.filter(x => x.t === tb), mail = k.email && col === 'contact_id' && mine.some(x => x.c === 'email'), w = `("${col}" = $1${mail ? ' or (contact_id is null and lower(email) = lower($2))' : ''})`, v = mail ? [contact, k.email] : [contact];
    if (GONE.has(tb)) { await q.all(`delete from "${tb}" where ${w}`, v); continue } if (tb === 'loyalty_cards') continue;
    const set = mine.filter(x => OWN.includes(x.c) && (x.k === 'text' || x.k === 'jsonb')).map(x => `"${x.c}" = ${x.k === 'jsonb' ? x.free ? 'null' : `case when jsonb_typeof("${x.c}") = 'array' then '[]'::jsonb else '{}'::jsonb end` : ['name', 'title', 'subject'].includes(x.c) ? `'Deleted person'` : x.free ? 'null' : `''`}`); if (set.length) await q.all(`update "${tb}" set ${set.join(', ')} where ${w}`, v);
  }
  await q.all(`update rp_consents set person = '', ip = null where contact_id = $1`, [contact]); await q.all(`update rp_requests set person = 'Deleted person', note = null, details = null, email = null, phone = null, kept = coalesce(kept, '{}') || jsonb_build_object('id', $1::text) where contact_id = $1`, [contact]); await q.all(`update lw_emergencies set reason = 'Deleted with the person' where contact_id = $1`, [contact]);
  await q.all('delete from contacts where id = $1', [contact]); return kept;
}

/** Tables with rows about a person. Logins and marks inside the program are left out. */
const about = () => Object.entries(LINKS).flatMap(([tb, l]) => Object.entries(l).filter(([, x]) => x.to === 'contacts').map(([col]) => [tb, col] as const));
const HIDE = /^(agency_id|account_id|search|token|token_hash|secret_enc|code|provider_id|customer|hash|data|vars|html|doc)$/;
/** For rows with protected fields: only those that the person who asks may see. */
/** Protected fields as they are read: opened with the key of this connection. */
export const OPENED = '(select id, agency_id, account_id, contact_id, key, lw_show(value) as value, updated_at from lw_private) x';
export const SEEN = `lw_may(account_id, nullif(current_setting('app.user', true), '')::uuid, key)`;
/** whole: for the person themselves, also with the protected fields. */
export async function copyOf(q: Q, contact: string, whole = false) {
  const strip = (l: any[]) => l.map(x => Object.fromEntries(Object.entries(x).filter(([k, v]) => !HIDE.test(k) && v !== null && !Buffer.isBuffer(v)))), out: Record<string, any[]> = { contacts: strip(await q.all('select * from contacts where id = $1', [contact])) };
  for (const [tb, col] of about()) { if (!(await q.one('select to_regclass($1) as x', [tb]))?.x) continue; const l = await q.all(`select * from ${tb === 'lw_private' ? OPENED : `"${tb}"`} where "${col}" = $1${tb === 'lw_private' && !whole ? ' and ' + SEEN : ''} limit 5000`, [contact]); if (l.length) out[tb] = [...out[tb] || [], ...strip(l)] } return out;
}
