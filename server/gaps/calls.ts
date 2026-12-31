// The rest of the calling system: results of ordinary calls, messages that are left with one press, blocked callers, and the screen that shows what is going on right now.
import type { FastifyInstance } from 'fastify';
import { crud, at as atOf } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { merge, values } from '../fill.ts';
import { account, audit, fail, id, maybe, text } from '../http.ts';
import { lacks } from '../carriers/base.ts';
import { alone, log, said } from '../line/calls.ts';
import { instruct } from '../line/phone.ts';
import { play, soundOf, sounds } from '../line/settings.ts';
import { loginOf } from '../routes/channels.ts';
import { MINE, mineOf } from '../routes/inbox.ts';
import { OUTCOMES } from '../talk/dialer.ts';
import { VOICE } from '../talk/menus.ts';
import { channel } from '../talk.ts';
import { e164, el, say } from '../twilio.ts';
import { flat, keep, settings } from './base.ts';
import { busyPeople } from './queue.ts';

type Drop = { id: string; name: string; text: string; lang: string; sound: string | null };
export const FIRST = { outcomes: [] as string[], drops: [] as Drop[], ask: true, hidden: false };
export const callConf = (q: Q) => settings(q, 'calls', FIRST);
export const outcomes = async (q: Q) => [...OUTCOMES, ...(await callConf(q)).outcomes];
/** Whether calls and texts from this number are refused. Null: the caller hides the number. */
export async function barred(q: Q, phone: string | null): Promise<boolean> {
  if (!phone) return (await callConf(q)).hidden; return !!await q.one('update gp_blocked set hits = hits + 1, last_at = now() where phone = $1 returning 1 as x', [phone]);
}
export async function callMore(app: FastifyInstance) {
  const A = '/api/accounts/:acc', K = A + '/calls/:id';
  app.get(A + '/call-extras', async r => { const c = await account(r); return await tx(c.scope, async q => { const s = await callConf(q); return { outcomes: await outcomes(q), own: s.outcomes, ask: s.ask, hidden: s.hidden, drops: s.drops.map(d => c.admin ? d : { id: d.id, name: d.name }), ...(c.admin ? { sounds: await sounds(q), voices: VOICE } : {}) } }) });
  app.put(A + '/call-extras', async r => {
    const c = await account(r, 'admin'), b = r.body as any; await tx(c.scope, async q => {
      const own = [...new Set((Array.isArray(b?.outcomes) ? b.outcomes : []).slice(0, 40).map((x: unknown) => flat(x, 60)).filter(Boolean))].filter(x => !OUTCOMES.includes(x as string)), drops: Drop[] = [];
      for (const d of (Array.isArray(b?.drops) ? b.drops : []).slice(0, 12)) { const sound = d?.sound ? await soundOf(q, d.sound) : null, words = maybe(d?.text, 'the message', 1000) || ''; if (!sound && !words) fail(400, 'Write the message or choose a sound', 'drops'); drops.push({ id: typeof d?.id === 'string' && /^[a-z0-9]{4,12}$/.test(d.id) ? d.id : Math.random().toString(36).slice(2, 10), name: text(flat(d?.name, 60), 'a name for the message', 60), text: words, lang: VOICE[d?.lang] ? d.lang : 'en-US', sound }) }
      await keep(q, c, 'calls', { outcomes: own, drops, ask: b?.ask !== false, hidden: !!b?.hidden }); await audit(q, r, c.me, 'Changed the settings for calls', '', atOf(c));
    }); return {};
  });
  /** How a call went. Automations that start with the result of a call hear about it. */
  app.put(K + '/outcome', async r => {
    const c = await account(r), o = flat((r.body as any)?.outcome, 60); return await tx(c.scope, async q => {
      const m = await q.one(`select m.id, m.contact_id, m.note, m.extra->>'outcome' as was from messages m join contacts c on c.id = m.contact_id where (${MINE} or m.user_id = $1) and m.id = $2 and m.channel = 'Call' and c.deleted_at is null for update of m`, [mineOf(c), id((r.params as any).id)]) || fail(404, 'Not found'); if (o && !(await outcomes(q)).includes(o)) fail(400, 'Choose a result from the list', 'outcome'); if ((m.was || '') === o) return {};
      await q.all(`update messages set extra = case when $2 = '' then coalesce(extra, '{}') - 'outcome' else coalesce(extra, '{}') || jsonb_build_object('outcome', $2::text) end where id = $1`, [m.id, o]); if (!o) return {};
      if (o === 'Do not call again') await q.all('update contacts set no_calls = true where id = $1', [m.contact_id]); await q.all('select emit($1, $2, $3, $4, $5)', [c.agency.id, c.account.id, 'call_outcome', m.contact_id, JSON.stringify({ outcome: o, text: m.note || '' })]); return {};
    });
  });
  /** An answering machine has picked up: the message is played there, and the person of the team can go on with the next call. */
  app.post(K + '/drop', async r => {
    const pick = String((r.body as any)?.drop || ''); return await alone(r, o => said(async () => {
      if (!o.m.is_out) fail(409, 'A message can only be left when you have called'); if (o.m.user_id !== o.c.me.id) fail(403, 'Only the person who is on this call can do this'); if (o.x.help && o.x.help.state !== 'gone') fail(409, 'Go back to the customer first');
      const words = await tx(o.c.scope, async q => { const d = (await callConf(q)).drops.find(x => x.id === pick) || fail(404, 'Not found'); return d.sound ? play(o.at, d.sound) : say(merge(d.text, await values(q, o.at, o.m.contact_id)), d.lang) });
      await instruct(loginOf(o.t), o.x.cust!, words, el('Hangup')); await tx(o.c.scope, async q => { await q.all(`update messages set extra = coalesce(extra, '{}') || '{"outcome":"Left voicemail"}' where id = $1`, [o.m.id]); await log(q, o.at, o.m.id, 'drop', o.c.me.id); await q.all('select emit($1, $2, $3, $4, $5)', [o.at.agency, o.at.account, 'call_outcome', o.m.contact_id, JSON.stringify({ outcome: 'Left voicemail', text: '' })]) }); return {};
    }));
  });
  crud(app, { path: 'blocked-numbers', table: 'gp_blocked', what: 'a blocked number', need: 'admin', search: ['x.phone', 'x.note'], order: 'x.created_at desc', max: 5000, select: 'x.*, u.name as who', join: 'left join users u on u.id = x.user_id',
    read: async (b, q, c, old) => { const p = e164(b.phone, (await channel(q, 'twilio'))?.config.dial); if (!p) return fail(400, 'Enter a full phone number with its country code', 'phone'); if (await q.one('select 1 from numbers where phone = $1', [p])) fail(400, 'This is one of your own numbers', 'phone'); if (await q.one('select 1 from gp_blocked where phone = $1 and id is distinct from $2', [p, old?.id || null])) fail(409, 'This number is blocked already', 'phone'); return { phone: p, note: maybe(b.note, 'the note', 300), ...(old ? {} : { user_id: c.me.id }) } } });
  /** Who is on the phone, who waits, and who is free. */
  app.get(A + '/calls-live', async r => {
    const c = await account(r, 'admin'); return await tx(c.scope, async q => {
      const on = await q.all(`select m.id, m.contact_id, k.name, m.theirs, m.ours, m.is_out, m.status, m.at, m.user_id, u.name as who, l.part_at, l.held_at, l.rec, l.watch, l.cust is not null and l.person is not null and not l.passing as ready, m.company, m.extra->>'via' as via, m.auto from messages m join contacts k on k.id = m.contact_id left join users u on u.id = m.user_id left join line_calls l on l.message_id = m.id where m.channel = 'Call' and (m.status = 'In progress' and m.at > now() - interval '5 hours' or m.status = 'Ringing' and m.at > now() - interval '65 minutes' and (not m.is_out or m.at > now() - interval '3 minutes')) order by m.at limit 200`);
      const line = await q.all(`select w.message_id as id, w.since, w.state, w.menu_id, n.name as menu, k.name, k.id as contact_id, m.theirs from gp_waiting w join messages m on m.id = w.message_id join contacts k on k.id = m.contact_id join call_menus n on n.id = w.menu_id where w.ended_at is null and m.status = 'Ringing' order by w.since limit 100`), busy = await busyPeople(q);
      const people = await q.all(`select u.id, u.name, pf_gone($1, u.id) is not null as away, (select count(*)::int from messages m where m.user_id = u.id and m.channel = 'Call' and m.at >= date_trunc('day', now() at time zone a.timezone) at time zone a.timezone) as calls, (select coalesce(sum(m.seconds), 0)::int from messages m where m.user_id = u.id and m.channel = 'Call' and m.at >= date_trunc('day', now() at time zone a.timezone) at time zone a.timezone) as talk from users u, accounts a where a.id = $1 and exists (select 1 from memberships m where m.user_id = u.id and m.account_id = $1) order by lower(u.name) limit 300`, [c.account.id]);
      const today = await q.one(`select count(*)::int as all, count(*) filter (where w.state = 'taken')::int as taken, count(*) filter (where w.state = 'left')::int as lost, count(*) filter (where w.state = 'callback')::int as back, count(*) filter (where w.state = 'late')::int as late, coalesce(avg(extract(epoch from w.ended_at - w.since)) filter (where w.state = 'taken'), 0)::int as wait, coalesce(max(extract(epoch from w.ended_at - w.since)), 0)::int as longest from gp_waiting w join accounts a on a.id = w.account_id where w.since >= date_trunc('day', now() at time zone a.timezone) at time zone a.timezone`);
      const inLine = new Set(line.map(x => x.id)); return { on: on.filter(x => !inLine.has(x.id)).map(({ watch, ...x }) => ({ ...x, watch: watch ? { name: watch.name, how: watch.how, mine: watch.user === c.me.id } : null })), line, people: people.map(p => ({ ...p, busy: busy.has(p.id) })), today, me: c.me.id, no: (await q.all(`select company from channels where kind = 'twilio' or kind like 'phone-%'`)).map(x => lacks(x as any).watch).filter(Boolean) };
    });
  });
}
