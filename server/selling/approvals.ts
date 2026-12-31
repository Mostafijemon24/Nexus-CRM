// Approvals: the limits, the list of what waits, and going on after a yes.
import type { FastifyInstance } from 'fastify';
import { audience } from '../flows.ts';
import { fill } from '../campaigns.ts';
import { at } from '../crud.ts';
import { tx } from '../db.ts';
import { draw } from '../draw.ts';
import { homeOf, type At } from '../fill.ts';
import { account, audit, Fail, fail, id, isId, maybe } from '../http.ts';
import { notify } from '../notify.ts';
import { refund, sendInvoice } from '../pay/money.ts';
import { PEOPLE } from '../routes/deals.ts';
import { mayDecide, rulesOf } from './gate.ts';

/** Does what was asked for. The gate finds the yes and lets it through. Returns what the person still has to do alone. */
async function go(a: At, x: any): Promise<string | null> {
  const s = { scope: 'account', ...a } as const, o = x.opts || {};
  if (o.do === 'save') return 'You can save it now.';
  if (x.kind === 'Discount') { await tx(s, async q => { const i = await q.one('select status from invoices where id = $1', [x.ref]); if (!i) fail(409, 'It is gone'); if (i!.status === 'Draft') await sendInvoice(q, a, x.ref, { by: o.by || 'Link', subject: o.subject, text: o.text, user: x.user_id, auto: x.user_id ? null : 'Automation' }) }); return null }
  if (x.kind === 'Refund') { await refund(a, x.ref, { amount: o.amount, reason: o.reason, user: x.user_id }); return null }
  await tx(s, async q => {
    if (x.kind === 'Deal') { if (!await q.one(`update deals set status = 'Won', lost_reason = null, closed_at = case when status = 'Won' then closed_at else now() end, updated_at = now() where id = $1 returning id`, [x.ref])) fail(409, 'It is gone') }
    else {
      const c = await q.one('select * from campaigns where id = $1 for update', [x.ref]); if (!c) return fail(409, 'It is gone'); if (c.status !== 'Draft') return;
      const when = o.when && +new Date(o.when) > Date.now() ? new Date(o.when) : null, n = when ? (await audience(q, c.audience, c.channel)).length : await fill(q, a, c);
      if (n > x.size * 1.1 + 5) fail(409, 'The campaign now reaches many more people than when it was asked'); if (!n) fail(409, 'Nobody gets this campaign any more');
      await q.all(`update campaigns set status = $2, send_at = coalesce($3, now()), next_at = coalesce($3, now()), started_at = case when $3::timestamptz is null then now() end where id = $1`, [c.id, when ? 'Scheduled' : 'Sending', when]);
    }
    await q.all('update approvals set used_at = now() where id = $1', [x.id]);
  }); return null;
}
const GO: Record<string, string> = { Discount: 'invoice', Deal: 'opps', Campaign: 'campaigns', Refund: 'transactions' };
export async function approvals(app: FastifyInstance) {
  const B = '/api/accounts/:acc/approvals';
  app.get(B, async r => {
    const c = await account(r), z = r.query as any, off = Math.max(0, Math.floor(Number(z.offset)) || 0); return await tx(c.scope, async q => {
      const s = await rulesOf(q), can = await mayDecide(q, at(c), c.me.id, s.people), v = [can ? null : c.me.id, z.show === 'done'], W = `($1::uuid is null or a.user_id = $1) and (a.status <> 'Waiting') = $2`;
      return { can, waiting: (await q.one(`select count(*)::int n from approvals a where ($1::uuid is null or a.user_id = $1) and a.status = 'Waiting'`, [v[0]]))!.n, total: (await q.one(`select count(*)::int n from approvals a where ${W}`, v))!.n,
        rows: await q.all(`select a.id, a.kind, a.ref, a.size::float8 as size, a.about, a.amount, a.currency, a.status, a.note, a.error, a.contact_id, k.name as contact, u.name as who, a.user_id = $3 as mine, d.name as decided, a.created_at, a.decided_at, i.number from approvals a left join contacts k on k.id = a.contact_id left join users u on u.id = a.user_id left join users d on d.id = a.decided_by left join invoices i on i.id = a.ref where ${W} order by coalesce(a.decided_at, a.created_at) desc limit 50 offset ${off}`, [...v, c.me.id]),
        rules: s, currency: (await homeOf(q, at(c))).profile.currency || 'USD', people: await q.all(PEOPLE) };
    });
  });
  app.put(B + '/rules', async r => {
    const c = await account(r, 'admin'), b = r.body as any; await tx(c.scope, async q => {
      const C = (await homeOf(q, at(c))).profile.currency || 'USD', num = (v: unknown, f: string, max: number) => { if (v == null || String(v).trim() === '') return null; const n = Number(String(v).replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.')); return n >= 0 && n <= max ? n : fail(400, 'Enter a number, or leave it empty', f) };
      const d = num(b?.discount, 'discount', 100), f = num(b?.refund, 'refund', 1e9), n = num(b?.campaign, 'campaign', 1e7), v = num(b?.deal, 'deal', 1e11), l = (await q.all('select distinct user_id from memberships where user_id = any($1::uuid[])', [(Array.isArray(b?.people) ? b.people : []).filter(isId)])).map(x => x.user_id);
      await q.all(`insert into approval_rules (agency_id, account_id, discount, refund, campaign, deal, people) values ($1, $2, $3, $4, $5, $6, $7) on conflict (account_id) do update set discount = excluded.discount, refund = excluded.refund, campaign = excluded.campaign, deal = excluded.deal, people = excluded.people`, [c.agency.id, c.account.id, d == null ? null : Math.round(d * 100), f == null ? null : Math.round(f / draw.mout(1, C)), n == null ? null : Math.floor(n), v, l]);
      await audit(q, r, c.me, 'Changed the approval rules', '', at(c));
    }); return {};
  });
  app.post(B + '/:id/decide', async r => {
    const c = await account(r), b = r.body as any, a = at(c), i = id((r.params as any).id), yes = b?.yes === true, note = maybe(b?.note, 'note', 500);
    const x = await tx(c.scope, async q => {
      const s = await rulesOf(q); if (!await mayDecide(q, a, c.me.id, s.people)) fail(403, 'You cannot decide this');
      const x = await q.one(`update approvals set status = $2, note = $3, decided_by = $4, decided_at = now() where id = $1 and status = 'Waiting' returning *`, [i, yes ? 'Approved' : 'Declined', note, c.me.id]); if (!x) return fail(409, 'Somebody has already decided this');
      await audit(q, r, c.me, yes ? 'Said yes' : 'Said no', `${x.kind}: ${x.about}`, { agency: a.agency, account: a.account }); x.size = Number(x.size); return x;
    });
    let more: string | null = null, error: string | null = null; if (yes) try { more = await go(a, x) } catch (e) { if (!(e instanceof Fail)) throw e; error = e.message }
    await tx(c.scope, async q => { if (error) await q.all('update approvals set error = $2 where id = $1', [i, error]); if (x.user_id) await notify(q, a, { kind: 'approval', title: !yes ? 'Your request was declined' : error ? 'You got a yes, but it did not work' : more ? 'You got a yes. You can save it now.' : 'You got a yes, and it is done', text: [x.about, error || note].filter(Boolean).join('. '), go: x.kind === 'Discount' ? 'invoice/' + x.ref : GO[x.kind], to: [x.user_id], but: c.me.id }) });
    return { error };
  });
  app.post(B + '/:id/back', async r => { const c = await account(r); await tx(c.scope, async q => { if (!await q.one(`update approvals set status = 'Taken back', decided_at = now() where id = $1 and status = 'Waiting' and user_id = $2 returning id`, [id((r.params as any).id), c.me.id])) fail(409, 'This is no longer waiting') }); return {} });
}
