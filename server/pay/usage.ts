// The ledger next to the bill. Every text and call gets the price that Twilio really charged, and each finished day is compared with Twilio's own total.
import { tx, type Q } from '../db.ts';
import { api, type Login } from '../twilio.ts';
import { secret, type Channel } from '../talk.ts';
import { SYS } from './desk.ts';

type Group = { agency: string; login: Login; payer: 'own' | 'agency'; accounts: string[]; numbers: Map<string, string>; since: string };
const dayOf = (d: Date) => d.toISOString().slice(0, 10), back = (n: number) => dayOf(new Date(Date.now() - n * 86400_000)), micro = (n: number) => Math.round(n * 1e6) / 1e6;
/** Several sub-accounts can share one login at Twilio. It is asked once, and each number says whose message it was. */
async function groups(only?: string) {
  const l = await tx(SYS, q => q.all<Channel>(`select c.* from channels c join accounts a on a.id = c.account_id where c.company = 'twilio' and c.kind in ('twilio', 'phone-twilio') and ($1::uuid is null or c.agency_id = $1) order by c.created_at`, [only || null])), out = new Map<string, Group>();
  for (const c of l) {
    const k = `${c.agency_id}:${c.config.sid}`; let g = out.get(k); if (!g) { let token = ''; try { token = secret(c).token } catch { continue } out.set(k, g = { agency: c.agency_id, login: { sid: c.config.sid, token }, payer: 'own', accounts: [], numbers: new Map(), since: dayOf(c.created_at) }) }
    if (c.config.payer === 'agency') g.payer = 'agency'; g.accounts.push(c.account_id); if (dayOf(c.created_at) < g.since) g.since = dayOf(c.created_at);
    for (const n of await tx({ scope: 'account', agency: c.agency_id, account: c.account_id }, q => q.all('select phone from numbers where channel_id = $1', [c.id]))) g.numbers.set(n.phone, c.account_id);
  } return [...out.values()];
}
async function* pages(l: Login, path: string, key: string) {
  for (let p: string | null = path, i = 0; p && i < 500; i++) { const r: any = await api(l, 'GET', p); yield (r[key] || []) as any[]; const n = r.next_page_uri as string | null; p = n ? n.slice(n.indexOf(l.sid) + l.sid.length) : null }
}
const END = { sms: new Set(['delivered', 'sent', 'received', 'undelivered', 'failed', 'read', 'canceled']), call: new Set(['completed', 'busy', 'failed', 'no-answer', 'canceled']) };
/** Books what has a price. Returns how many still wait for one. */
async function day(g: Group, d: string) {
  let open = 0; const whose = new Map<string, string | null>();
  const book = (rows: object[]) => tx(SYS, async q => { for (const r of rows as any[]) await q.all('select book_use($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, null)', [g.agency, r.ac, r.kind, r.way, r.qty, r.unit, r.cost, r.cur, g.payer, 'Twilio', g.login.sid, r.sid, null, r.at]) });
  const only = g.accounts.length === 1 ? g.accounts[0]! : null, find = (...l: string[]) => { for (const x of l) { const a = g.numbers.get(x); if (a) return a; const u = /^client:a([0-9a-f]{32})/i.exec(x || ''); if (u) { const id = u[1]!.toLowerCase().replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'); if (g.accounts.includes(id)) return id } } return only };
  for await (const l of pages(g.login, `/Messages.json?DateSent=${d}&PageSize=1000`, 'messages')) {
    const rows = []; for (const m of l) { const fin = END.sms.has(m.status), p = m.price === null || m.price === undefined || m.price === '' ? null : Math.abs(Number(m.price)); if (p === null) { if (!fin || !['failed', 'undelivered', 'canceled'].includes(m.status)) open++; continue }
      const out = String(m.direction).startsWith('outbound'); rows.push({ ac: out ? find(m.from) : find(m.to), kind: 'sms', way: out ? 'out' : 'in', qty: Number(m.num_segments) || 1, unit: 'parts', cost: p, cur: m.price_unit || 'USD', sid: m.sid, at: new Date(m.date_sent || m.date_created || d) }) } if (rows.length) await book(rows);
  }
  const calls: any[] = []; for await (const l of pages(g.login, `/Calls.json?StartTime=${d}&PageSize=1000`, 'calls')) calls.push(...l);
  for (const c of calls) whose.set(c.sid, find(c.from, c.to)); const rows = [];
  for (const c of calls) { const p = c.price === null || c.price === undefined || c.price === '' ? null : Math.abs(Number(c.price)); if (p === null) { if (!END.call.has(c.status) || (c.status === 'completed' && Number(c.duration) > 0)) open++; continue } rows.push({ ac: whose.get(c.sid) || (c.parent_call_sid && whose.get(c.parent_call_sid)) || null, kind: 'call', way: c.direction === 'inbound' ? 'in' : 'out', qty: Math.round((Number(c.duration) || 0) / 60 * 1000) / 1000, unit: 'minutes', cost: p, cur: c.price_unit || 'USD', sid: c.sid, at: new Date(c.start_time || d) }) }
  if (rows.length) await book(rows); return open;
}
const REST = 'fees';
/** Compares one finished day with the bill. What the bill has on top (numbers, recordings, fees of phone companies) becomes its own line, so both end with the same total. */
async function check(g: Group, d: string, open: number) {
  const all: any[] = []; for await (const l of pages(g.login, `/Usage/Records.json?StartDate=${d}&EndDate=${d}&IncludeSubaccounts=false&PageSize=1000`, 'usage_records')) all.push(...l);
  const t = all.find(r => r.category === 'totalprice'); if (!t) return; const bill = micro(Number(t.price) || 0), cur = String(t.price_unit || 'usd').toUpperCase(), only = g.accounts.length === 1 ? g.accounts[0]! : null;
  await tx(SYS, async q => {
    await q.all('select pg_advisory_xact_lock(hashtext($1))', [`usage:${g.login.sid}:${d}`]); const s = (await q.one(`select coalesce(sum(cost) filter (where kind <> 'other'), 0)::float8 as items, coalesce(sum(cost) filter (where kind = 'other'), 0)::float8 as other, count(*) filter (where kind = 'other')::int as n from usage where agency_id = $1 and source = 'Twilio' and login = $2 and (at at time zone 'UTC')::date = $3::date`, [g.agency, g.login.sid, d]))!;
    let other = s.other as number; const gap = micro(bill - s.items - s.other);
    // Only when every message and call has its price: before that the gap is not a fee but something still missing.
    if (!open && gap > 0) { await q.all('select book_use($1, $2, $3, null, 1, $4, $5, $6, $7, $8, $9, $10, null, $11, $12)', [g.agency, only, 'other', REST, gap, cur, g.payer, 'Twilio', g.login.sid, `${REST}:${d}:${s.n}`, new Date(d + 'T12:00:00Z'), 'Numbers, recordings and fees']); other = micro(other + gap) }
    const parts = Object.fromEntries(all.filter(r => r.category !== 'totalprice' && Number(r.price)).map(r => [r.category, { price: micro(Number(r.price)), count: Number(r.count) || 0, about: String(r.description || r.category).slice(0, 100) }]));
    await q.all(`insert into usage_days (agency_id, account_id, source, login, day, currency, bill, items, other, parts, checks, checked_at) values ($1, $2, 'Twilio', $3, $4, $5, $6, $7, $8, $9, 1, now()) on conflict (agency_id, source, login, day) do update set bill = excluded.bill, items = excluded.items, other = excluded.other, parts = excluded.parts, checks = usage_days.checks + 1, checked_at = now(), account_id = excluded.account_id`, [g.agency, only, g.login.sid, d, cur, bill, s.items, other, { ...parts, ...(open ? { waiting: open } : {}) }]);
  });
}
/** A day is looked at again until it is quiet: prices can come hours later, and small corrections days later. */
const LOOK = [0, 1, 2, 3, 5, 10, 30];
export async function readBills(force = false, only?: string) {
  for (const g of await groups(only)) { try {
    const seen = new Map((await tx(SYS, q => q.all('select day::text as day, checks, checked_at, bill, items, other from usage_days where agency_id = $1 and login = $2 and day > current_date - 40', [g.agency, g.login.sid]))).map(x => [x.day, x]));
    for (const n of LOOK) { const d = back(n), had = seen.get(d); if (d < g.since) continue; if (!force && had && n >= 5 && Date.now() - +had.checked_at < 86400_000) continue; const open = await day(g, d); if (n > 0) await check(g, d, open) }
  } catch (e) { console.error('usage:', (e as Error).message) } }
}
/** How the ledger and the bill of each day fit together. */
export const DAYS = `select day::text as day, source, right(login, 4) as login, account_id, currency, bill::float8 as bill, items::float8 as items, other::float8 as other, (bill - items - other)::float8 as gap, coalesce((parts->>'waiting')::int, 0) as waiting, parts - 'waiting' as parts, checked_at from usage_days`;
export const summary = (q: Q, from: string, to: string, by = 'account_id') => q.all(`select ${by === 'account_id' ? 'account_id, max(account_name) as name,' : ''} kind, payer, currency, sum(qty)::float8 as qty, count(*)::int as n, sum(cost)::float8 as cost, sum(price)::float8 as price from usage where at >= $1::date and at < $2::date + 1 group by ${by === 'account_id' ? 'account_id,' : ''} kind, payer, currency order by sum(cost) desc`, [from, to]);
