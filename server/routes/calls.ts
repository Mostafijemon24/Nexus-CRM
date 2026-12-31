// Calls in the browser, the list of all calls, their recordings and notes.
import type { FastifyInstance } from 'fastify';
import { tx } from '../db.ts';
import { account, audit, fail, id, isId, maybe } from '../http.ts';
import { stopped } from '../agencies/guard.ts';
import { channel, noCall, personFor, secret, touch } from '../talk.ts';
import { api, e164, hookUrl, identity, recording, spellings, TwilioError, voicePass } from '../twilio.ts';
import { giveSound, ownSound } from '../meta/calls.ts';
import { loginOf } from './channels.ts';
import { MINE, mineOf, MSG, oneContact, ways } from './inbox.ts';
import { PEOPLE } from './deals.ts';

const K = '/api/accounts/:acc/calls', at = (c: any) => ({ agency: c.agency.id, account: c.account.id });
export default async function (app: FastifyInstance) {
  app.get(K, async r => {
    const c = await account(r), z = r.query as any, v: unknown[] = [mineOf(c)], w = [MINE, 'c.deleted_at is null', `m.channel = 'Call'`], add = (s: string, x: unknown) => { v.push(x); w.push(s.replaceAll('?', '$' + v.length)) }, f = String(z.show || '');
    if (f === 'missed') w.push(`m.status in ('Missed', 'Voicemail')`); if (f === 'in') w.push('not m.is_out'); if (f === 'out') w.push('m.is_out'); if (f === 'voicemail') w.push(`m.status = 'Voicemail'`); if (f === 'recorded') w.push(`m.recordings <> '[]'`); if (isId(z.who)) add('m.user_id = ?', z.who); if (String(z.q || '').trim()) add('c.search like ?', `%${String(z.q).toLowerCase().trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`);
    if (z.before && isId(z.id) && !isNaN(Date.parse(z.before))) { v.push(z.before, z.id); w.push(`(date_trunc('milliseconds', m.at), m.id) < ($${v.length - 1}::timestamptz, $${v.length}::uuid)`) }
    return await tx(c.scope, async q => ({ ways: await ways(q), people: await q.all(PEOPLE), rows: await q.all(`select ${MSG}, c.name from messages m join contacts c on c.id = m.contact_id left join users u on u.id = m.user_id where ${w.join(' and ')} order by date_trunc('milliseconds', m.at) desc, m.id desc limit 50`, v), ...await q.one(`select (count(*) filter (where m.at > now() - interval '7 days'))::int as week, (count(*) filter (where m.at > now() - interval '7 days' and m.status in ('Missed', 'Voicemail')))::int as missed, coalesce(sum(m.seconds) filter (where m.at > now() - interval '7 days'), 0)::int as talk from messages m join contacts c on c.id = m.contact_id where ${MINE} and c.deleted_at is null and m.channel = 'Call'`, [mineOf(c)]) }));
  });
  /** The pass for the phone in the browser. ready is false when calls are not set up, so the screens can say so. */
  app.get(K + '/pass', async r => {
    const c = await account(r); return await tx(c.scope, async q => { const t = await channel(q, 'twilio'), w = await ways(q); if (!t?.config.app || !w.numbers.some((n: any) => n.voice)) return { ready: false, ways: w }; return { ready: true, ways: w, pass: voicePass({ sid: t.config.sid, key: t.config.key, secret: secret(t).secret, app: t.config.app, identity: identity(c.account.id, c.me.id) }) } });
  });
  /** Writes down the call before it starts. Twilio then asks our server what to do with exactly this one. */
  app.post(K, async r => {
    const c = await account(r), b = r.body as any; return await tx(c.scope, async q => {
      const w = await ways(q), can = w.numbers.filter((n: any) => n.voice), n = can.find((x: any) => x.id === b?.number_id) || can[0]; if (!n || !w.calls) return fail(409, 'Connect a phone number for calls first'); const held = await stopped(q, c.account.id); if (held) fail(403, held); const no = await noCall(q, c.account.id, (await channel(q, 'twilio'))!); if (no) fail(402, no); let k: any, to: string | null;
      if (b.contact_id) { k = await oneContact(q, c, id(b.contact_id)); to = e164(k.phone, w.dial); if (!to) return fail(400, 'This contact has no full phone number') }
      else {
        to = e164(b.number, w.dial); if (!to) return fail(400, 'Enter a full phone number with its country code', 'number'); const l = await q.all(`select c.id, ${MINE} as mine from contacts c where deleted_at is null and regexp_replace(phone, '\\D', '', 'g') = any($2)`, [mineOf(c), spellings(to, w.dial)]), hit = l.find(x => x.mine); if (l.length && !hit) fail(409, 'This number belongs to a contact of somebody else on your team', 'number');
        k = await oneContact(q, { ...c, onlyMine: false } as any, hit?.id || await personFor(q, at(c), { phone: to, dial: w.dial, source: 'Call' })); if (!hit && c.onlyMine) await q.all('update contacts set owner_id = $2 where id = $1', [k.id, c.me.id]);
      }
      if (k.deleted_at) fail(409, 'This contact was deleted'); if (k.no_calls && !b.anyway) return { ask: true, name: k.name };
      if (can.some((x: any) => x.phone === to)) fail(400, 'This is one of your own numbers', 'number');
      const i = (await q.one(`insert into messages (agency_id, account_id, contact_id, channel, is_out, status, ours, theirs, user_id, record) values ($1, $2, $3, 'Call', true, 'Ringing', $4, $5, $6, $7) returning id`, [c.agency.id, c.account.id, k.id, n.phone, to, c.me.id, !!b.record]))!.id; await touch(q, at(c), k.id, { channel: 'Call', text: 'Outgoing call', out: true }); return { id: i, contact: { id: k.id, name: k.name }, to };
    });
  });
  const own = async (r: any, c: any) => await tx(c.scope as any, async q => ({ m: await q.one(`select m.*, c.name from messages m join contacts c on c.id = m.contact_id where ($1::uuid is null or c.owner_id = $1 or m.user_id = $1) and m.id = $2 and m.channel = 'Call'`, [mineOf(c), id(r.params.id)]) || fail(404, 'Not found'), t: await channel(q, 'twilio') }));
  app.get(K + '/:id', async r => { const c = await account(r), { m } = await own(r, c); return { id: m.id, status: m.status, contact_id: m.contact_id, name: m.name, theirs: m.theirs, record: m.record, note: m.note } });
  app.put(K + '/:id', async r => { const c = await account(r), { m } = await own(r, c); await tx(c.scope, q => q.all('update messages set note = $2 where id = $1', [m.id, maybe((r.body as any)?.note, 'note', 5000)])); return {} });
  /** Gives a running call to somebody else: Twilio is told to take the customer's side of it to the other person. */
  app.post(K + '/:id/transfer', async r => {
    const c = await account(r), { m, t } = await own(r, c), who = id((r.body as any)?.user_id), leg = m.is_out ? m.leg_id : m.provider_id; if (!t || !leg || m.status !== 'In progress') return fail(409, 'This call is not running any more'); if (who === c.me.id) fail(400, 'Choose somebody else', 'user_id');
    const p = await tx(c.scope, q => q.one('select u.name from users u join memberships m on m.user_id = u.id where u.id = $1 limit 1', [who])); if (!p) return fail(400, 'Choose somebody from the team', 'user_id');
    try { await api(loginOf(t), 'POST', `/Calls/${leg}.json`, { Url: hookUrl(t.hook, 'transfer', { m: m.id, u: who }), Method: 'POST' }) } catch (e) { if (e instanceof TwilioError) return fail(409, e.message); throw e } return { name: p.name };
  });
  app.get(K + '/:id/recordings/:n', async (r, p) => {
    const c = await account(r), { m, t } = await own(r, c), x = m.recordings[Number((r.params as any).n)], here = x && await tx(c.scope, q => ownSound(q, m.id, x.sid)); if (here) return giveSound(r, p, here); if (!x || !t || /^own:/.test(x.sid)) return fail(404, 'Not found'); const range = String(r.headers.range || '');
    const a = await recording(loginOf(t), x.sid, /^bytes=\d*-\d*$/.test(range) ? range : undefined).catch(() => fail(502, 'Twilio did not answer')); if (!a.ok || !a.body) return fail(404, 'This recording is not at Twilio any more');
    p.status(a.status).type('audio/mpeg').header('cache-control', 'private, no-store'); for (const h of ['content-length', 'content-range', 'accept-ranges']) if (a.headers.get(h)) p.header(h, a.headers.get(h)!); return p.send(Buffer.from(await a.arrayBuffer()));
  });
  app.delete(K + '/:id/recordings/:n', async r => {
    const c = await account(r, 'admin'), { m, t } = await own(r, c), x = m.recordings[Number((r.params as any).n)]; if (!x) return fail(404, 'Not found'); const own_ = /^own:/.test(x.sid); if (!t && !own_) return fail(409, 'Connect Twilio first');
    if (!own_) try { await api(loginOf(t!), 'DELETE', `/Recordings/${x.sid}.json`) } catch (e) { if (!(e instanceof TwilioError && e.status === 404)) return fail(409, (e as Error).message) }
    await tx(c.scope, async q => { await q.all(`update messages set recordings = coalesce((select jsonb_agg(e) from jsonb_array_elements(recordings) e where e->>'sid' <> $2), '[]') where id = $1`, [m.id, x.sid]); await audit(q, r, c.me, 'Deleted a recording', m.name, at(c)) }); return {};
  });
}
