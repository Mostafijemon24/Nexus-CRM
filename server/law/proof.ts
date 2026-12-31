// Shows that nobody changed the access log and the list of changes afterwards. Each finished day gets a seal, made with a key that is not in the database.
import { macs, same } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { notify } from '../notify.ts';

const SYS = { scope: 'system' } as const, iso = (d: Date) => d.toISOString().slice(0, 10), next = (d: string) => iso(new Date(Date.parse(d) + 86400_000));
/** What is sealed: the account, the day, how much there was, what it was, and the seal of the day before. */
const text = (s: { account_id: string; day: string; views: number; changes: number; hash: Buffer }, before: Buffer | null) => `${s.account_id}|${s.day}|${s.views}|${s.changes}|${s.hash.toString('hex')}|${before ? before.toString('hex') : 'first'}`;
const ofDay = async (q: Q, account: string, day: string) => (await q.one<{ views: number; changes: number; hash: Buffer }>('select * from lw_day($1, $2)', [account, day]))!;

/** Every hour. A day is closed a quarter of an hour after its end (UTC): until then a repeated look can still be counted into its line. */
export async function sealDays(now = Date.now()) {
  const end = iso(new Date(now - 15 * 60_000)); // this day is still going on
  for (const a of await tx(SYS, q => q.all(`select account_id, agency_id, to_char(day, 'YYYY-MM-DD') as day from lw_unsealed() where day < $1::date`, [end]))) await tx(SYS, async q => {
    await q.all(`select pg_advisory_xact_lock(hashtext('lw-seal:' || $1))`, [a.account_id]); let last = await q.one(`select to_char(day, 'YYYY-MM-DD') as day, mac from lw_seals where account_id = $1 order by day desc limit 1`, [a.account_id]);
    for (let d = last ? next(last.day) : a.day as string, n = 0; d < end && n < 400; d = next(d), n++) { const x = { ...await ofDay(q, a.account_id, d), account_id: a.account_id, day: d }, mac = macs(text(x, last?.mac || null), 'log')[0]!; await q.all('insert into lw_seals (account_id, agency_id, day, views, changes, hash, mac) values ($1, $2, $3, $4, $5, $6, $7)', [a.account_id, a.agency_id, d, x.views, x.changes, x.hash, mac]); last = { day: d, mac } }
  }).catch(e => console.error('sealing the log:', e.message));
}
/** Before the oldest seal there may have been others whose six years are over. */
const fits = (s: any, was: any) => macs(text(s, was?.mac || null), 'log').some(m => same(m, s.mac)) || (!was && Date.parse(s.day) < Date.now() - 6 * 365 * 86400_000);
/** Goes through all seals of an account and the lines under them. bad: the first day that does not fit. */
export async function prove(q: Q, account: string): Promise<{ days: number; bad: string | null }> {
  const l = await q.all(`select account_id, to_char(day, 'YYYY-MM-DD') as day, views, changes, hash, mac from lw_seals where account_id = $1 order by day`, [account]); let was: any = null;
  for (const s of l) {
    if (was && s.day !== next(was.day)) return { days: l.length, bad: next(was.day) }; const x = await ofDay(q, account, s.day);
    if (!same(x.hash, s.hash) || x.views !== s.views || x.changes !== s.changes || !fits(s, was)) return { days: l.length, bad: s.day }; was = s;
  } return { days: l.length, bad: null };
}
export async function proveOne(account: string) {
  const r = await tx(SYS, async q => {
    const a = await q.one('select agency_id from lw_seals where account_id = $1 limit 1', [account]); if (!a) return null; const p = await prove(q, account), old = await q.one('select bad from lw_proofs where account_id = $1', [account]);
    await q.all(`insert into lw_proofs (account_id, agency_id, checked_at, days, bad) values ($1, $2, now(), $3, $4) on conflict (account_id) do update set checked_at = now(), days = excluded.days, bad = excluded.bad`, [account, a.agency_id, p.days, p.bad]); return { ...p, agency: a.agency_id as string, news: !!p.bad && !old?.bad };
  });
  if (r?.news) await tx({ scope: 'account', agency: r.agency, account }, async q => { if (await q.one('select 1 from accounts where id = $1', [account])) await notify(q, { agency: r.agency, account }, { kind: 'law', title: 'The access log was changed', text: r.bad!, go: 'set-compliance' }) });
  return r;
}
/** Once a day for each account. */
export async function proveDays() { for (const a of await tx(SYS, q => q.all(`select distinct s.account_id from lw_seals s left join lw_proofs p on p.account_id = s.account_id where p.checked_at is null or p.checked_at < now() - interval '23 hours'`))) await proveOne(a.account_id).catch(e => console.error('checking the log:', e.message)) }
/** After a change of the master key: seals that fit with the key from before get one of the new key. A seal that does not fit stays as it is, so that it is still seen. */
export async function resealLog(q: Q) {
  let n = 0; for (const { account_id } of await q.all('select distinct account_id from lw_seals')) { let was: any = null, prev: Buffer | null = null; for (const s of await q.all(`select account_id, to_char(day, 'YYYY-MM-DD') as day, views, changes, hash, mac from lw_seals where account_id = $1 order by day`, [account_id])) {
    const ok = fits(s, was), mac: Buffer = ok ? macs(text(s, prev), 'log')[0]! : s.mac; if (!same(mac, s.mac)) { await q.all('update lw_seals set mac = $3 where account_id = $1 and day = $2', [account_id, s.day, mac]); n++ } was = s; prev = mac } } return n;
}
