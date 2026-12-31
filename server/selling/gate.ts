// What needs a yes of a manager first. The places where such things happen call gate(), so this file knows nothing about them.
import { tx, type Q } from '../db.ts';
import { draw } from '../draw.ts';
import { homeOf, type At } from '../fill.ts';
import { fail } from '../http.ts';
import { notify } from '../notify.ts';

export type Kind = 'Discount' | 'Refund' | 'Campaign' | 'Deal';
export type Ask = { kind: Kind; /** The invoice, payment, campaign or deal. */ ref: string; /** Hundredths of a percent, money in the smallest unit, people, or the value of a deal. */ size: number; about: string; amount?: number | null; currency?: string | null; contact?: string | null; /** Who does it. Nobody: an automation. */ user?: string | null; /** How it goes on after a yes. */ opts?: object };
export const rulesOf = async (q: Q) => (await q.one('select discount, refund, campaign, deal::float8 as deal, people from approval_rules')) || { discount: null, refund: null, campaign: null, deal: null, people: [] as string[] };
/** The people who decide: those who were chosen and are still in the team, else every admin of the account. */
export const deciders = async (q: Q, people: string[]) => { const l = (await q.all('select distinct user_id from memberships where user_id = any($1::uuid[])', [people])).map(x => x.user_id as string); return l.length ? l : null };
export async function mayDecide(q: Q, at: At, user: string | null | undefined, people: string[]) {
  if (!user) return false; const l = await deciders(q, people); if (l) return l.includes(user);
  return !!await q.one(`select 1 from memberships where user_id = $1 and (account_id = $2 and role = 'admin' or account_id is null and role <> 'staff')`, [user, at.account]);
}
const pct = (n: number) => `${Math.round(n) / 100}%`;
/** Goes on when it is within the limits, when the person may decide it, or when somebody already said yes. Otherwise it writes the question down and stops with an error. */
export async function gate(q: Q, at: At, o: Ask) {
  const r = await rulesOf(q), top = r[o.kind.toLowerCase() as 'discount'] as number | null; if (top == null) return; const home = await homeOf(q, at), C = home.profile.currency || 'USD', money = o.kind === 'Refund';
  if ((money ? draw.mout(o.size, o.currency || C) <= draw.mout(top, C) : o.size <= top) || await mayDecide(q, at, o.user, r.people)) return;
  const yes = await q.one(`update approvals set used_at = now() where id = (select id from approvals where kind = $1 and ref = $2 and status = 'Approved' and used_at is null and size >= $3 order by created_at desc limit 1) returning id`, [o.kind, o.ref, o.size]); if (yes) return;
  // This work is given up now, but the question must stay. So it is written down on its own.
  await tx({ scope: 'account', ...at }, async q => {
    await q.all(`update approvals set status = 'Taken back', decided_at = now() where kind = $1 and ref = $2 and status = 'Waiting' and size <> $3`, [o.kind, o.ref, o.size]);
    const a = await q.one(`insert into approvals (agency_id, account_id, kind, ref, size, about, amount, currency, contact_id, user_id, opts) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict (account_id, kind, ref) where status = 'Waiting' do nothing returning id`, [at.agency, at.account, o.kind, o.ref, o.size, o.about.slice(0, 300), o.amount ?? null, o.currency || null, o.contact || null, o.user || null, JSON.stringify(o.opts || {})]);
    if (a) await notify(q, at, { kind: 'approval', title: 'Something waits for your yes', text: o.about, go: 'approvals', to: await deciders(q, r.people) || [], but: o.user });
  });
  const limit = { Discount: `Discounts above ${pct(top)}`, Refund: `Refunds above ${money ? draw.mfmt(top, C) : ''}`, Campaign: `Campaigns to more than ${top} people`, Deal: `Deals above ${draw.mfmt(Math.round(top / draw.mout(1, C)), C)}` }[o.kind];
  fail(409, `${limit} need a yes first. We asked for it, and you will hear when it is decided.`);
}
