// What an agency sells to its clients and the platform to its agencies: plans, the money in a wallet, and what happens when somebody does not pay.
import { agencySkin } from '../gaps/look.ts';
import { urlFor } from '../config.ts';
import { tx, type Q } from '../db.ts';
import { agencyHost, audit, fail, type Agency } from '../http.ts';
import { mail } from '../mail.ts';
import { langOf, t } from '../words.ts';
import { load } from '../backup/engine.ts';
import type { Access } from './access.ts';
import { AFTER, DONE, deskOf, scopeOf, secretOf, start, SYS, type Desk, type Try } from './desk.ts';
import { endOf, say, stateOf } from './money.ts';
import { fromStripe, stripe, toStripe } from './stripe.ts';

export * from './access.ts';
export const planOf = async (q: Q, agency: string, account: string | null) => (await q.one('select plan_of($1, $2) as p', [agency, account]))?.p as Access;
/** Refuses when there are as many as the plan allows. */
export async function room(q: Q, agency: string, account: string | null, what: 'people' | 'contacts' | 'accounts', plus = 1) {
  const max = (await planOf(q, agency, account))?.limits[what]; if (max == null) return;
  const n = (await q.one(what === 'people' ? `select (select count(*) from memberships where account_id = $1) + (select count(*) from links where kind = 'invite' and account_id = $1 and expires_at > now()) as n` : what === 'contacts' ? 'select count(*) as n from contacts where account_id = $1 and deleted_at is null' : 'select count(*) as n from accounts where agency_id = $1', [what === 'accounts' ? agency : account]))!.n;
  if (n + plus > max) fail(402, what === 'people' ? 'Your plan has no room for another person. Choose a larger plan.' : what === 'contacts' ? 'Your plan has no room for more contacts. Choose a larger plan.' : 'Your plan has no room for another sub-account. Choose a larger plan.');
}

/* ---- Taking a plan ---- */
type Buyer = { agency: string; account: string | null };
export const seller = (b: Buyer) => b.account ? { agency: b.agency } : {};
const one = (q: Q, b: Buyer) => q.one('select * from plan_subs where agency_id = $1 and account_id is not distinct from $2', [b.agency, b.account]);
/** Gives a plan by hand: free, or as a trial until it is paid. */
export async function assign(b: Buyer, o: { plan: string | null; free?: boolean; extra?: object; trial?: number | null; keep?: boolean }) {
  await tx(scopeOf(seller(b)), async q => {
    const p = o.plan ? await q.one('select id, trial from plans where id = $1 and deleted_at is null', [o.plan]) || fail(404, 'Not found') : null, old = await one(q, b), n = o.trial ?? p?.trial ?? 14;
    if (old) await q.all(`update plan_subs set plan_id = $2, free = $3, extra = coalesce($4, extra), status = case when $3 then 'Active' when provider_id is null and free then 'Trial' else status end, until = case when provider_id is null and free and not $3 then now() + $5 * interval '1 day' else until end, late_at = case when $3 then null else late_at end where id = $1`, [old.id, p?.id || null, !!o.free, o.extra || null, n]);
    else await q.all(`insert into plan_subs (agency_id, account_id, plan_id, free, extra, status, until) values ($1, $2, $3, $4, coalesce($5, '{}'::jsonb), case when $4 then 'Active' else 'Trial' end, case when $4 then null else now() + $6 * interval '1 day' end)`, [b.agency, b.account, p?.id || null, !!o.free, o.extra || null, n]);
  });
}
/** Opens the payment page for a plan, or changes the plan of somebody who pays already. */
export async function choose(b: Buyer, planId: string, unit: 'month' | 'year', o: { base: string; back: string; email: string; lang: string }) {
  const x = await tx(SYS, async q => ({ p: await q.one('select * from plans where id = $1 and agency_id is not distinct from $2 and deleted_at is null and is_public', [planId, b.account ? b.agency : null]) || fail(404, 'Not found'), s: await one(q, b) })), price = unit === 'year' ? x.p.year ?? fail(400, 'This plan has no price for a year') : x.p.month as number, place = seller(b);
  if (x.s?.provider_id && ['Active', 'Trial', 'Late'].includes(x.s.status)) {
    const d = await deskOf(place, 'Stripe'); if (!d) return fail(409, 'Stripe is not connected'); const key = secretOf(d).key, sub = await say(stripe(key, 'GET', '/subscriptions/' + x.s.provider_id)), i = sub.items.data[0];
    const s = await say(stripe(key, 'POST', '/subscriptions/' + x.s.provider_id, { items: [{ id: i.id, price_data: { currency: x.p.currency.toLowerCase(), product: typeof i.price.product === 'string' ? i.price.product : i.price.product.id, unit_amount: toStripe(price, x.p.currency), recurring: { interval: unit, interval_count: 1 } } }], cancel_at_period_end: false, proration_behavior: 'create_prorations' }));
    await tx(SYS, q => q.all('update plan_subs set plan_id = $2, unit = $3, until = $4, ends = false where id = $1', [x.s.id, x.p.id, unit, endOf(s)])); return { changed: true };
  }
  if (!price) { await tx(SYS, async q => x.s ? q.all(`update plan_subs set plan_id = $2, status = 'Active', until = null, late_at = null, unit = $3 where id = $1`, [x.s.id, x.p.id, unit]) : q.all('insert into plan_subs (agency_id, account_id, plan_id, unit) values ($1, $2, $3, $4)', [b.agency, b.account, x.p.id, unit])); return { changed: true } }
  // Free days that are left of a trial stay free.
  const left = x.s ? x.s.status === 'Trial' && x.s.until ? Math.max(0, Math.ceil((+x.s.until - Date.now()) / 86400_000)) : 0 : x.p.trial;
  return { url: await start(place, { what: 'plan', ref: b.account || b.agency, amount: price, currency: x.p.currency, name: x.p.name, email: o.email, lang: o.lang, base: o.base, back: o.back, customer: x.s?.customer, data: { ...b, plan: x.p.id, unit }, sub: { lines: [{ name: x.p.name, amount: price, qty: 1, every: 1, unit }], trial: left, card: true } }) };
}
const STATE: Record<string, string> = { Trial: 'Trial', Active: 'Active', Paused: 'Paused', Failed: 'Late', Cancelled: 'Cancelled' };
const nameOf = async (q: Q, b: { agency: string; account: string | null }) => (await q.one(b.account ? 'select name from accounts where id = $1' : 'select name from agencies where id = $1', [b.account || b.agency]))?.name || '';
const paidRow = async (q: Q, b: { agency: string; account: string | null }, o: { what: string; amount: number; currency: string; status: string; id: string | null; url?: string | null; live?: boolean }) => q.all(`insert into plan_payments (seller, agency_id, account_id, name, what, amount, currency, status, provider_id, url, live) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict do nothing`, [b.account ? b.agency : null, b.agency, b.account, await nameOf(q, b), o.what, o.amount, o.currency, o.status, o.id, o.url || null, o.live !== false]);
DONE.plan = async (q, x, p) => {
  const b: Buyer = { agency: x.data.agency, account: x.data.account || null }, s = p.sub, plan = await q.one('select name from plans where id = $1', [x.data.plan]), old = await one(q, b), v = [x.data.plan, x.data.unit, s ? STATE[stateOf(s)] || 'Active' : 'Active', p.customer, s?.id || null, s ? endOf(s) : null];
  if (old) await q.all(`update plan_subs set plan_id = $2, unit = $3, status = $4, customer = $5, provider_id = $6, until = $7, ends = false, late_at = null, told = '{}', free = false where id = $1`, [old.id, ...v]); else await q.all('insert into plan_subs (agency_id, account_id, plan_id, unit, status, customer, provider_id, until) values ($1, $2, $3, $4, $5, $6, $7, $8)', [b.agency, b.account, ...v]);
  if (p.amount) await paidRow(q, b, { what: plan?.name || 'Plan', amount: p.amount, currency: x.currency, status: 'Paid', id: p.id, live: p.live });
};
/** News about plans from Stripe. */
export async function planNews(d: Desk, type: string, o: any) {
  await tx(SYS, async q => {
    const mine = (id: string) => q.one(`select s.*, p.name from plan_subs s left join plans p on p.id = s.plan_id where s.provider_id = $1 and (($2::uuid is null and s.account_id is null) or (s.agency_id = $2 and s.account_id is not null)) for update of s`, [id, d.agency_id]);
    if (type === 'invoice.paid' || type === 'invoice.payment_failed') {
      const s = await mine(o.parent?.subscription_details?.subscription || ''); if (!s) return; const b = { agency: s.agency_id, account: s.account_id }, C = String(o.currency).toUpperCase(), ok = type === 'invoice.paid';
      if (ok) await q.all(`update plan_subs set status = case when status in ('Late', 'Paused') then 'Active' else status end, late_at = null, told = '{}' where id = $1`, [s.id]); else await q.all(`update plan_subs set status = case when status = 'Paused' then status else 'Late' end, late_at = coalesce(late_at, now()) where id = $1`, [s.id]);
      if (!(ok && (o.billing_reason === 'subscription_create' || !o.amount_paid))) await paidRow(q, b, { what: s.name || 'Plan', amount: fromStripe(ok ? o.amount_paid : o.amount_due, C), currency: C, status: ok ? 'Paid' : 'Failed', id: o.id, url: o.hosted_invoice_url, live: !!o.livemode });
    } else if (type.startsWith('customer.subscription.')) { const s = await mine(o.id); if (!s) return; const st = STATE[stateOf(o)]!; await q.all(`update plan_subs set status = case when status = 'Paused' and $2 = 'Late' then status else $2 end, until = $3, ends = $4, late_at = case when $2 = 'Late' then coalesce(late_at, now()) when $2 in ('Active', 'Trial') then null else late_at end where id = $1`, [s.id, st, endOf(o), !!o.cancel_at_period_end]) }
  });
}
export async function stopPlan(b: Buyer, keep = false) {
  const s = await tx(SYS, q => one(q, b)); if (!s) return; if (!s.provider_id) return void (keep || await tx(SYS, q => q.all(`update plan_subs set status = 'Cancelled' where id = $1`, [s.id]))); const d = await deskOf(seller(b), 'Stripe'); if (!d) return fail(409, 'Stripe is not connected');
  await say(stripe(secretOf(d).key, 'POST', '/subscriptions/' + s.provider_id, { cancel_at_period_end: !keep })); await tx(SYS, q => q.all('update plan_subs set ends = $2 where id = $1', [s.id, !keep]));
}
export async function planCard(b: Buyer, back: string) { const s = await tx(SYS, q => one(q, b)), d = await deskOf(seller(b), 'Stripe'); if (!s?.customer || !d) return fail(409, 'There is no card yet'); return (await say(stripe(secretOf(d).key, 'POST', '/billing_portal/sessions', { customer: s.customer, return_url: back }))).url as string }

/* ---- People who sign up by themselves ---- */
DONE.signup = async (q, x, p) => { const s = await q.one('select * from sign_ups where id = $1 for update', [x.ref]); if (!s || s.status === 'Done') return; const b = await open(q, s); await DONE.plan!(q, { ...x, data: { ...b, plan: s.plan_id, unit: s.unit } } as Try, p) };
AFTER.signup = x => ready(x.ref!);
/** Whether this address already got free days from this seller. What comes after a plus sign is the same mailbox, and Gmail does not look at dots. The lock is for many tries at the same moment. */
export async function hadTrial(q: Q, agency: string | null, mail: string) {
  const same = (c: string) => `trial_mail(${c})`; await q.all(`select pg_advisory_xact_lock(hashtext($1 || trial_mail($2)))`, [`trial:${agency}:`, mail]);
  return !!await q.one(`select 1 from sign_ups s join plans p on p.id = s.plan_id and p.trial > 0 where s.status = 'Done' and s.agency_id is not distinct from $1 and ${same(`s.data->>'email'`)} = ${same('$2::text')} limit 1`, [agency, mail]);
}
/** Makes the account, or the agency, that somebody has signed up for. */
export async function open(q: Q, s: any): Promise<Buyer> {
  const d = s.data; await q.all(`select set_config('app.scope', 'auth', true)`); let b: Buyer;
  const u = await q.one('select id, name from users where email = $1', [d.email]) || await (async () => { const n = await q.one('insert into users (email, name, lang) values ($1, $2, $3) returning id, name', [d.email, d.name, langOf(d.lang)]); await q.all('insert into user_secrets (user_id, password_hash) values ($1, $2)', [n.id, s.password_hash]); return n })();
  if (s.agency_id) { const a = (await q.one('insert into accounts (agency_id, name, timezone, profile) values ($1, $2, $3, $4) returning id', [s.agency_id, d.business, d.timezone, { email: d.email, phone: d.phone || null, lang: langOf(d.lang) }]))!; await q.all(`insert into memberships (user_id, agency_id, account_id, role, by_agency) values ($1, $2, $3, 'admin', false)`, [u.id, s.agency_id, a.id]); b = { agency: s.agency_id, account: a.id } }
  else { let slug = d.slug as string; for (let i = 2; await q.one('select 1 from agencies where slug = $1 union all select 1 from old_hosts where slug = $1', [slug]); i++) slug = `${d.slug.slice(0, 34)}-${i}`; const a = (await q.one('insert into agencies (name, slug) values ($1, $2) returning id', [d.business, slug]))!; await q.all(`insert into memberships (user_id, agency_id, role) values ($1, $2, 'owner')`, [u.id, a.id]); b = { agency: a.id, account: null } }
  await audit(q, null, u, s.agency_id ? 'Signed up for a plan' : 'Created the agency', d.business, { agency: b.agency, account: b.account || undefined }); await q.all(`select set_config('app.scope', 'system', true)`); await q.all(`update sign_ups set status = 'Done', made = $2, password_hash = null where id = $1`, [s.id, b.account || b.agency]); return b;
}
/** What comes after: the set-up of the plan is loaded, and a mail says where to log in. */
export async function ready(id: string) {
  const x = await tx(SYS, async q => { const s = await q.one('select s.*, p.snapshot_id from sign_ups s left join plans p on p.id = s.plan_id where s.id = $1', [id]); if (!s?.made) return null; const g = (await q.one<Agency>('select * from agencies where id = $1', [s.agency_id || s.made]))!; return { s, g, snap: s.agency_id && s.snapshot_id ? await q.one('update snapshots set used = used + 1 where id = $1 returning name, data', [s.snapshot_id]) : null } }); if (!x) return;
  if (x.snap?.data) await load(x.s.agency_id, x.s.made, x.snap.name, x.snap.data, 'System').catch(e => console.error('snapshot:', e.message)); const l = langOf(x.s.data.lang);
  await mail(x.s.data.email, `${t(l, 'Your account is ready')}: ${x.s.data.business}`, `${t(l, 'Hello')} ${x.s.data.name},\n\n${t(l, 'Your account is ready. Log in with your email and the password you chose:')}\n${urlFor(agencyHost(x.g))}\n\n${x.s.agency_id ? x.g.name : ''}`, x.s.agency_id ? { from: x.g.name, skin: agencySkin(x.g) } : undefined);
}

/* ---- Money in a wallet ---- */
DONE.topup = async (q, x, p) => { const id = x.data.account as string, b = { agency: x.agency_id!, account: id }; await q.all(`select wallet_move($1, 'Added', $2, $3, $4, $5)`, [id, p.amount / 100, p.method, 'pay:' + p.id, x.data.who || null]); await paidRow(q, b, { what: 'Wallet', amount: p.amount, currency: x.currency, status: 'Paid', id: p.id, live: p.live }); if (p.customer && p.card) await q.all('select wallet_card($1, $2)', [id, { customer: p.customer, pm: p.card, card: p.method }]) };
/** Fills up wallets of people who asked for that, with the card they used before. */
export async function fillUp() {
  const l = await tx(SYS, q => q.all(`select w.*, a.name from wallets w join resell r on r.agency_id = w.agency_id and r.is_on join accounts a on a.id = w.account_id and a.status = 'Active' where (w.auto->>'on')::boolean and w.auto->>'pm' is not null and w.balance + w.credit - wallet_calls(w.account_id) < (w.auto->>'below')::numeric and (w.auto_at is null or w.auto_at < now() - case when w.auto ? 'error' then interval '1 day' else interval '10 minutes' end) limit 50`));
  for (const w of l) {
    const id = w.account_id, d = await deskOf({ agency: w.agency_id }, 'Stripe'), cents = Math.round(Number(w.auto.amount) * 100); await tx(SYS, q => q.all('select wallet_mark($1, null, now(), null)', [id])); if (!d || !(cents >= 500)) continue;
    try {
      // The same name for the same state of the wallet: when the answer gets lost, asking again does not charge twice.
      const p = await stripe(secretOf(d).key, 'POST', '/payment_intents', { amount: cents, currency: 'usd', customer: w.auto.customer, payment_method: w.auto.pm, confirm: true, off_session: true, description: `Wallet: ${w.name}`, metadata: { wallet: id } }, `wallet:${id}:${w.auto.last || 0}:${w.auto.error ? new Date().toISOString().slice(0, 10) : ''}`); if (p.status !== 'succeeded') throw new Error('The bank asks for a confirmation. Add money by hand once.');
      await tx(SYS, async q => { await q.all(`select wallet_move($1, 'Added', $2, 'Automatic', $3, 'System')`, [id, cents / 100, 'pay:' + p.id]); await q.all('select wallet_card($1, $2)', [id, { last: p.id, error: null }]); await paidRow(q, { agency: w.agency_id, account: id }, { what: 'Wallet', amount: cents, currency: 'USD', status: 'Paid', id: p.id, live: !!p.livemode }) });
    } catch (e: any) { if (e.unsure) continue; await tx(SYS, q => q.all('select wallet_card($1, $2)', [id, { error: String(e.message).slice(0, 200) }])); await write({ agency: w.agency_id, account: id }, 'The wallet could not be filled up', 'The card was not accepted. Texts, calls and AI answers stop when the wallet is empty. Please add money or change the card.', 'set-billing') }
  }
}
/** Once a month everybody who pays gets the credit of their plan. Not in the free days: anybody could sign up and spend the agency's money. What is left of the month before ends. */
export async function credits() {
  const l = await tx(SYS, q => q.all(`select s.agency_id, s.account_id, p.credit, w.credit as left from plan_subs s join plans p on p.id = s.plan_id join resell r on r.agency_id = s.agency_id and r.is_on left join wallets w on w.account_id = s.account_id where s.account_id is not null and s.status = 'Active' and (w.credit_on is null or w.credit_on <= current_date) and (p.credit > 0 or coalesce(w.credit, 0) > 0) limit 500`));
  for (const x of l) await tx(SYS, async q => { const m = new Date().toISOString().slice(0, 7); if (Number(x.left) > 0) await q.all(`select wallet_move($1, 'Plan credit ended', $2, null, $3, 'System')`, [x.account_id, -Number(x.left), 'end:' + m]); if (Number(x.credit) > 0) await q.all(`select wallet_move($1, 'Plan credit', $2, null, $3, 'System')`, [x.account_id, x.credit, 'credit:' + m]); await q.all(`select wallet_mark($1, null, null, (date_trunc('month', now()) + interval '1 month')::date)`, [x.account_id]) });
}
export async function lowWallets() {
  const l = await tx(SYS, q => q.all(`select w.account_id, w.agency_id, (w.balance + w.credit)::float8 as left from wallets w join resell r on r.agency_id = w.agency_id and r.is_on where not w.low_told and w.balance + w.credit < w.low and exists (select 1 from usage u where u.account_id = w.account_id and u.price > 0 and u.at > now() - interval '30 days') limit 100`));
  for (const w of l) { await tx(SYS, q => q.all('select wallet_mark($1, true, null, null)', [w.account_id])); await write({ agency: w.agency_id, account: w.account_id }, w.left <= 0 ? 'The wallet is empty' : 'The wallet is almost empty', 'Texts, calls and AI answers are paid from the wallet. Please add money, or turn on automatic top-up.', 'set-billing') }
}

/* ---- Reminders for plans that were not paid ---- */
/** Writes to the people who decide: the admins of the account, or the owners of the agency. */
export async function write(b: Buyer, head: string, body: string, to: string) {
  const x = await tx(SYS, async q => ({ g: (await q.one<Agency>('select * from agencies where id = $1', [b.agency]))!, name: await nameOf(q, b), l: await q.all(`select distinct u.email, u.lang from users u join memberships m on m.user_id = u.id where m.agency_id = $1 and case when $2::uuid is null then m.account_id is null and m.role = 'owner' else m.account_id = $2 and m.role = 'admin' end`, [b.agency, b.account]) }));
  for (const u of x.l) await mail(u.email, `${t(u.lang, head)}: ${x.name}`, `${t(u.lang, body)}\n\n${urlFor(agencyHost(x.g))}/#${to}`, b.account ? { from: x.g.brand?.sender || x.g.name, replyTo: x.g.brand?.support || undefined, skin: agencySkin(x.g) } : undefined);
}
const STEPS: [number, string, string][] = [[0, 'Your payment did not work', 'We could not collect the payment for your plan. Please check your card. We will try again on day 3 and day 7.'], [3, '', ''], [7, 'Your payment is still open', 'We tried your card again and it did not work. Please pay or change the card, so that everything keeps running.'], [10, 'Your account will be paused soon', 'The payment for your plan is still missing. In four days the account is paused. Your data stays safe.'], [14, 'Your account is paused', 'The payment for your plan is missing. Nothing was deleted: everything runs again as soon as it is paid.']];
export async function dunning() {
  // A trial that ended without a card is treated like a bill that was not paid.
  await tx(SYS, q => q.all(`update plan_subs set status = 'Late', late_at = now(), told = '{}' where status = 'Trial' and until < now() and provider_id is null and not free`));
  for (const s of await tx(SYS, q => q.all(`select *, extract(day from now() - late_at)::int as day from plan_subs where status = 'Late' and not free and late_at is not null order by late_at limit 500`))) {
    const due = STEPS.filter(x => x[0] <= s.day).map(x => x[0]), now = due.at(-1)!; if (s.told.includes(now)) continue; const b = { agency: s.agency_id, account: s.account_id }, step = STEPS.find(x => x[0] === now)!;
    if ((now === 3 || now === 7) && s.provider_id) { const d = await deskOf(seller(b), 'Stripe'); if (d) try { const key = secretOf(d).key, i = (await stripe(key, 'GET', '/invoices', { subscription: s.provider_id, status: 'open', limit: 1 })).data?.[0]; if (i) { const r = await stripe(key, 'POST', `/invoices/${i.id}/pay`, {}, `again:${i.id}:${now}`); if (r.status === 'paid') { await planNews(d, 'invoice.paid', r); continue } } } catch {} }
    await tx(SYS, q => q.all(`update plan_subs set told = $2, status = case when $3 then 'Paused' else status end where id = $1`, [s.id, due, now >= 14])); if (step[1]) await write(b, step[1], s.provider_id || now ? step[2] : 'Your free time has ended. Choose a plan and add a card, so that everything keeps running.', b.account ? 'set-billing' : 'a-billing');
  }
}
/** Asks Stripe about plans whose date has passed without news. */
export async function askPlans() {
  for (const s of await tx(SYS, q => q.all(`select * from plan_subs where provider_id is not null and status in ('Trial', 'Active') and until < now() - interval '2 hours' limit 100`))) { const d = await deskOf(seller({ agency: s.agency_id, account: s.account_id }), 'Stripe'); if (d) try { const key = secretOf(d).key; for (const i of (await stripe(key, 'GET', '/invoices', { subscription: s.provider_id, status: 'paid', limit: 5 })).data || []) await planNews(d, 'invoice.paid', i); await planNews(d, 'customer.subscription.updated', await stripe(key, 'GET', '/subscriptions/' + s.provider_id)) } catch (e) { console.error('plan:', (e as Error).message) } }
}
export const perMonth = (l: { month: number; year: number | null; unit: string }[]) => l.reduce((n, x) => n + (x.unit === 'year' ? Math.round((x.year || 0) / 12) : x.month), 0);
