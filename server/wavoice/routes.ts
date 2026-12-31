// What browsers ask about calls that run through our own sound service: answering, holding, passing on, several people, recording.
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from '../db.ts';
import { account, fail, id, isId, limit, oneOf } from '../http.ts';
import { setsOf } from '../meta-call/routes.ts';
import { until } from '../meta-call/wait.ts';
import { provider, voices } from '../talk/providers.ts';
import { sha } from '../crypto.ts';
import { AURA, GEMINI_VOICES, hears, OPENAI_VOICES, speaks } from './speech.ts';
import { bridge, bridgeUp, hasBridge } from './way.ts';

const K = '/api/accounts/:acc/wa-live', at = (c: any) => ({ agency: c.agency.id as string, account: c.account.id as string }), sdp = (v: unknown) => typeof v === 'string' && /^v=0\r?\n/.test(v) && v.length < 30_000 ? v : fail(400, 'This request is not complete'), tabOf = (v: unknown) => typeof v === 'string' && /^[\w-]{8,60}$/.test(v) ? v : fail(400, 'This request is not complete');
export default async function (app: FastifyInstance) {
  /** The leg of whoever asks, and the call it belongs to. Nobody else gets anything. */
  const mine = async (q: Q, me: string, i: unknown) => await q.one('select l.*, w.state as call_state, w.record, w.rec, w.ours, w.message_id from wv_legs l join wa_calls w on w.id = l.call_id where l.id = $1 and l.user_id = $2', [id(i), me]) || fail(404, 'This call is over');
  app.post(K + '/:id/take', async r => {
    const c = await account(r), i = id((r.params as any).id), b = r.body as any, x = await tx(c.scope, q => q.one('select ours, record from wa_calls where id = $1 and $2 = any(ring) and not is_out', [i, c.me.id])) || fail(404, 'Not found'), a = await bridge('take', { at: at(c), call: i, user: c.me.id, tab: tabOf(b?.tab), sdp: sdp(b.sdp) });
    return { ...a, call: i, record: x.record && await tx(c.scope, async q => setsOf((await q.one('select call_set from wa_numbers where ext_id = $1', [x.ours]))?.call_set).notice) };
  });
  /** A colleague or the AI agent has asked me to come in. */
  app.post(K + '/:id/join', async r => {
    const c = await account(r), b = r.body as any, l = await tx(c.scope, q => mine(q, c.me.id, (r.params as any).id)); if (l.state !== 'ringing') fail(409, 'Somebody else took this call, or it is over');
    const a = await bridge('join', { call: l.call_id, leg: l.id, user: c.me.id, tab: tabOf(b?.tab), sdp: sdp(b.sdp) }); return { ...a, call: l.call_id, record: l.record && await tx(c.scope, async q => setsOf((await q.one('select call_set from wa_numbers where ext_id = $1', [l.ours]))?.call_set).notice) };
  });
  app.post(K + '/:id/decline', async r => { const c = await account(r), l = await tx(c.scope, q => mine(q, c.me.id, (r.params as any).id)); if (l.state === 'ringing') await bridge('no', { call: l.call_id, leg: l.id, user: c.me.id }); return {} });

  /** What becomes of the call, also a sign of life of this browser. */
  app.get(K + '/:id/wait', async r => {
    const c = await account(r), i = id((r.params as any).id), z = r.query as any, tab = tabOf(z.tab), stamp = String(z.stamp || ''); let left = false; r.raw.on('close', () => { left = true });
    return await until(c.account.id, stamp ? 9000 : 0, () => tx(c.scope, async q => {
      const l = await q.one(`update wv_legs l set beat_at = now() from wa_calls w where l.id = $1 and l.user_id = $2 and l.tab = $3 and w.id = l.call_id returning l.state as me, w.id as call, w.state, w.shown, w.held, w.rec, w.why`, [i, c.me.id, tab]) || fail(404, 'This call is over');
      const x = { ...l, call: undefined, people: await q.all(`select l.id, l.user_id as user, u.name, l.state, l.how, l.by_id as by from wv_legs l join users u on u.id = l.user_id where l.call_id = $1 and l.id <> $2 and l.state in ('on', 'ringing') order by l.at`, [l.call, i]), no: (await q.one(`select u.name from wv_legs l join users u on u.id = l.user_id where l.call_id = $1 and l.by_id = $2 and l.state = 'no' and not exists (select 1 from wv_legs o where o.call_id = $1 and o.state = 'ringing') order by l.at desc limit 1`, [l.call, c.me.id]))?.name || '' }; return { ...x, stamp: sha(JSON.stringify(x)).toString('hex').slice(0, 20) };
    }), x => x.stamp !== stamp, () => left);
  });
  const act = (what: string, f: (b: any, c: any, l: any) => object | Promise<object>) => app.post(`${K}/:id/${what}`, async r => { const c = await account(r), l = await tx(c.scope, q => mine(q, c.me.id, (r.params as any).id)); if (l.call_state === 'ended' || l.state !== 'on') { if (what === 'leave') return {}; fail(409, 'This call is over') } await limit('wa-live:' + c.me.id, 200, 5); await bridge(what, { call: l.call_id, leg: l.id, user: c.me.id, ...await f(r.body || {}, c, l) }); return {} });
  act('hold', b => ({ on: !!b.on })); act('key', b => ({ key: String(b.key || '') })); act('finish', b => ({ how: oneOf(b.how, ['connect', 'all', 'back'] as const, 'how') })); act('leave', b => ({ all: !!b.all }));
  /** now: the call is handed over. ask: they talk first. join: all together. */
  act('invite', async (b, c) => { const l = (Array.isArray(b.to) ? b.to : [b.to]).filter(isId).slice(0, 4), users = (await tx(c.scope, (q: Q) => q.all('select distinct user_id from memberships where user_id = any($1::uuid[]) and user_id <> $2', [l, c.me.id]))).map((x: any) => x.user_id); if (!users.length) fail(400, 'Choose a person', 'to'); return { users, how: oneOf(b.how, ['now', 'ask', 'join'] as const, 'how') } });
  act('record', (b, _c, l) => { const what = oneOf(b.what, ['start', 'pause', 'resume', 'stop'] as const, 'what'); if (what === 'start' && !l.record) fail(403, 'Recording is turned off for this number'); return { what } });
  /** Who can take a call now: the team, and whether a page of theirs was open a moment ago. */
  app.get(K + '/people', async r => { const c = await account(r); return await tx(c.scope, q => q.all(`select distinct u.id, u.name, exists (select 1 from wv_legs l join wa_calls w on w.id = l.call_id where l.user_id = u.id and l.state = 'on' and w.state = 'live') as busy from users u join memberships m on m.user_id = u.id where u.id <> $1 and (m.account_id is not null or m.role <> 'staff') order by u.name`, [c.me.id])) });

  /** For the screen of a phone agent: which ways to speak there are, and which voices. */
  app.get(K + '/voices', async r => {
    const c = await account(r), a = at(c), lang = String((r.query as any).lang || 'en-US').slice(0, 12), two = lang.split('-')[0]!, [up, ear, mouth, openai, gemini, eleven, aura, numbers] = await Promise.all([bridgeUp(), hears(a), speaks(a, lang).catch(() => null), provider(a, ['openai']), provider(a, ['gemini']), provider(a, ['elevenlabs']), provider(a, ['deepgram']), tx(c.scope, q => q.all('select ext_id as id, phone, name, calls from wa_numbers order by is_main desc, created_at'))]);
    return { bridge: { has: hasBridge(), up }, ear: ear?.kind || '', mouth: mouth?.p.kind || '', openai: openai ? OPENAI_VOICES : null, gemini: gemini ? GEMINI_VOICES : null, numbers, own: [...(eleven ? (await voices(eleven).catch(() => [])).map(v => ({ id: 'elevenlabs:' + v.id, name: `ElevenLabs: ${v.name}` })) : []), ...(aura ? (AURA[two] || []).map(v => ({ id: 'deepgram:' + v, name: `Deepgram: ${v[0]!.toUpperCase()}${v.slice(1)}` })) : []), ...(gemini ? GEMINI_VOICES.map(v => ({ id: 'gemini:' + v, name: `Google: ${v}` })) : [])].filter(v => /^[a-z]+:[\w-]{2,60}$/.test(v.id)) };
  });
}
