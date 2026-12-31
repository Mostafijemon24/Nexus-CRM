// An AI agent calls somebody over WhatsApp. The same rules as for calls of the team: the person has to have allowed it, and the limits of Meta count.
import { stopped } from '../agencies/guard.ts';
import { ready } from '../ai/client.ts';
import { tx } from '../db.ts';
import { alone, doCall, endCall, goLive, hangUp, said } from '../meta/calls.ts';
import { mayCall, wayFor, whoTo } from '../meta-call/routes.ts';
import { touch, type At } from '../talk.ts';
import { barred } from '../law/hipaa.ts';
import { callCheck, Later, lawOf, purpose } from '../law/tele.ts';
import { lacks } from './speech.ts';
import { bridge, bridgeUp, OFF } from './way.ts';

/** other: an ordinary phone call can be tried instead. null: it rings. */
export async function dialWa(at: At, job: any): Promise<{ why: string; other: boolean } | null> {
  const scope = { scope: 'account', ...at } as const, no = (why: string, other = true) => ({ why, other }); if (job.data.message) return no('The call was interrupted', false);
  const x = await tx(scope, async q => {
    const held = await stopped(q, at.account) || await barred(q, at.account, 'meta'); if (held) return { why: held, stop: true }; if ((await q.one(`select rp_over($1, 'calls') as x`, [at.account]))!.x) return { why: 'The limit for call minutes of this month is reached', stop: true }; const a = await q.one(`select id, coalesce(live, draft) as live from ai_agents where id = $1 and kind = 'voice' and deleted_at is null`, [job.data.agent]), k = await q.one('select id, name, phone, no_calls, deleted_at from contacts where id = $1', [job.data.contact]);
    if (!a) return { why: 'This agent is gone', stop: true }; if (!k || k.deleted_at) return { why: 'This contact was deleted', stop: true }; if (k.no_calls) return { why: 'This person does not want calls', stop: true }; if (!await ready(q)) return { why: 'No AI key is connected yet', stop: true }; const g = await wayFor(q, k.id, a.live.wa?.[0]); if ('why' in g) return { why: g.why, stop: false };
    const flow = job.run_id && (await q.one('select workflow_id from workflow_runs where id = $1', [job.run_id]))?.workflow_id, v = flow && await purpose(q, flow, job.run_id) === 'Service' ? {} : await callCheck(q, at, await lawOf(q, at.account), { contact: k.id, phone: g.w.phone || k.phone || '', kind: 'AI call' });
    if (v.stop) return { why: v.stop, stop: true }; if (v.wait) return { why: v.why!, later: v.wait, stop: true }; return { a, k, ...g };
  }); if ('later' in x && x.later) throw new Later(x.later, x.why!); if (!('a' in x)) return no(x.why!, !x.stop);
  if (!await bridgeUp(true)) return no(OFF); const miss = await lacks(at, x.a!.live); if (miss.length) return no(miss.join('. ')); let may; try { may = await mayCall(scope, x.w!) } catch (e: any) { return no(e.message) } if (!may.call) return no(may.why || 'This person has not allowed calls on WhatsApp yet');
  let br: any; try { br = await bridge('offer', { at }) } catch (e: any) { return no(e.message) } const w = x.w!, drop = () => bridge('drop', { room: br.room }).catch(() => {});
  const r = await tx(scope, async q => {
    const m = (await q.one(`insert into messages (agency_id, account_id, contact_id, channel, is_out, status, ours, theirs, auto, run_id, extra) values ($1, $2, $3, 'Call', true, 'Ringing', $4, $5, 'AI agent', $6, $7) returning id`, [at.agency, at.account, x.k!.id, x.n.phone, w.phone, job.run_id || null, { via: 'WhatsApp', ours: w.ours, user: w.theirs }]))!.id as string, l = (await q.one(`insert into wa_calls (agency_id, account_id, message_id, contact_id, ours, is_out, state, beat_at, bridged) values ($1, $2, $3, $4, $5, true, 'ringing', now(), true) returning id`, [at.agency, at.account, m, x.k!.id, w.ours]))!.id as string;
    await q.all('update ai_jobs set data = data || $2 where id = $1', [job.id, { message: m }]); await touch(q, at, x.k!.id, { channel: 'Call', text: 'Outgoing call', out: true }); return { m, l };
  });
  let ext = ''; try { const a = await doCall(at, w.ours, { ...whoTo(w), action: 'connect', session: { sdp_type: 'offer', sdp: br.sdp }, biz_opaque_callback_data: r.l }); ext = String(a?.calls?.[0]?.id || ''); if (!ext) throw new Error('WhatsApp did not answer in time') }
  catch (e: any) { await drop(); await tx(scope, async q => { await endCall(q, at, await q.one('select * from wa_calls where id = $1 for update', [r.l]), { why: said(e), status: 'Failed' }); if (e.code === 138006 && w.id) await q.all('update net_people set call_until = null where id = $1', [w.id]) }); return no(said(e)) }
  // News about this call may have come first. What it said is taken over.
  const over = await tx(scope, async q => { await alone(q, at, ext); const early = await q.one('delete from wa_calls where ext_id = $1 and id <> $2 returning *', [ext, r.l]), y = (await q.one('update wa_calls set ext_id = $2, answer = coalesce(answer, $3), shown = shown or $4 where id = $1 returning *', [r.l, ext, early?.answer || null, !!early?.shown]))!; if (early?.state === 'live') await goLive(q, y, early.live_at); if (early?.state === 'ended') await endCall(q, at, { ...y, live_at: early.live_at }, { why: early.why }); return y.state === 'ended' || early?.state === 'ended' });
  if (over) { await hangUp(at, { ours: w.ours, ext_id: ext }); await drop(); return null } try { await bridge('bind', { room: br.room, call: r.l, agent: x.a!.id, why: job.data.why || '' }) } catch (e: any) { await hangUp(at, { ours: w.ours, ext_id: ext }); await tx(scope, async q => endCall(q, at, await q.one('select * from wa_calls where id = $1 for update', [r.l]), { why: e.message, status: 'Failed' })); return no(e.message, false) } return null;
}
