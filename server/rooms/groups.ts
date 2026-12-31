// Groups inside a video meeting. A LiveKit server of one's own cannot move people between rooms (MoveParticipant answers "not implemented", github.com/livekit/livekit pkg/service/roommanager.go), so each browser gets a new pass and goes over by itself.
import { randomInt } from 'node:crypto';
import { tx, type Q, type Scope } from '../db.ts';
import type { At } from '../fill.ts';
import { fail, isId, maybe, text } from '../http.ts';
import { gone, R, say, videoOf, type Video } from './livekit.ts';

/** The room of the video server in which somebody belongs right now. */
export const roomOf = (m: { id: string; split_at?: Date | null }, p: { group_id?: string | null }): string => m.split_at && p.group_id || m.id;
export const ROOM = `case when m.split_at is not null then coalesce(p.group_id, m.id) else m.id end`;
const S = (at: At): Scope => ({ scope: 'account', ...at });
export const groupsOf = (q: Q, m: any) => q.all('select id, n, name from m2_groups where meeting_id = $1 and run = $2 order by n', [m.id, m.run]);
/** The main room and, while the meeting is split, every group. */
export const roomsOf = async (q: Q, m: any): Promise<string[]> => [m.id, ...(m.split_at ? (await groupsOf(q, m)).map(g => g.id as string) : [])];
/** What this person sees of the groups. */
export async function groupState(q: Q, m: any, p: any) {
  if (p.role !== 'Host' && !m.split_at) return {}; const l = await groupsOf(q, m); if (!l.length) return {}; const own = m.split_at ? l.find(g => g.id === p.group_id) : null;
  return { groups: { on: !!m.split_at, until: m.split_until, now: new Date(), mine: own ? { id: own.id, name: own.name } : null, ...(p.role === 'Host' ? { all: l } : {}) } };
}
/** Shares people out by chance, so that the sizes differ by one at most. */
async function share(q: Q, m: any) {
  const g = await groupsOf(q, m), l = await q.all(`select id from vr_people where meeting_id = $1 and run = $2 and state = 'In' and role <> 'Host'`, [m.id, m.run]); if (!g.length) return;
  for (let i = l.length - 1; i > 0; i--) { const k = randomInt(i + 1); [l[i], l[k]] = [l[k]!, l[i]!] } for (const [i, p] of l.entries()) await q.all('update vr_people set group_id = $2 where id = $1', [p.id, g[i % g.length]!.id]);
}
export const DO = ['groups', 'group-share', 'group-add', 'group-name', 'group-drop', 'group-move', 'group-go', 'group-more', 'group-back', 'group-say', 'group-off'] as const;
const minutesOf = (v: unknown) => { const n = Math.round(Number(v) || 0); if (n < 0 || n > 240) fail(400, 'Choose up to 240 minutes', 'minutes'); return n };
/** What the host does with groups. */
export async function groupDo(q: Q, at: At, m: any, me: any, act: string, b: any, titles: { group: string }) {
  if (m.kind === 'Webinar') fail(404, 'Not found'); await q.all('select 1 from vr_meetings where id = $1 for update', [m.id]);
  const l = await groupsOf(q, m), one = () => l.find(g => g.id === b.id) || fail(409, 'This group is not there any more'), add = (n: number) => q.all('insert into m2_groups (agency_id, account_id, meeting_id, run, n, name) values ($1, $2, $3, $4, $5, $6)', [at.agency, at.account, m.id, m.run, n, `${titles.group} ${n}`]);
  if (act === 'groups') { const n = Math.round(Number(b.n)); if (!(n >= 2 && n <= 20)) fail(400, 'Choose 2 to 20 groups', 'n'); if (m.split_at) fail(409, 'Call everybody back first'); await q.all('delete from m2_groups where meeting_id = $1', [m.id]); for (let i = 1; i <= n; i++) await add(i); if (b.even === true || b.even === 'on') await share(q, m) }
  if (act === 'group-share') await share(q, m); if (act === 'group-add') { if (l.length >= 20) fail(409, 'There is no room for more of these'); await add(Math.max(0, ...l.map(g => g.n)) + 1) }
  if (act === 'group-name') await q.all('update m2_groups set name = $2 where id = $1', [one().id, text(b.name, 'a name', 60, 1, 'name')]); if (act === 'group-drop') { if (l.length < 2 && m.split_at) fail(409, 'Call everybody back first'); await q.all('delete from m2_groups where id = $1', [one().id]) }
  if (act === 'group-move') { const id = b.id === 'me' ? me.id : b.id, p = isId(id) ? await q.one(`select id from vr_people where id = $1 and meeting_id = $2 and run = $3 and state in ('In', 'Allowed')`, [id, m.id, m.run]) : null; if (!p) fail(409, 'This person is not here any more'); if (b.group && !l.some(g => g.id === b.group)) fail(409, 'This group is not there any more'); await q.all('update vr_people set group_id = $2 where id = $1', [p!.id, b.group || null]) }
  if (act === 'group-go') { if (!l.length) fail(409, 'Make the groups first'); const n = minutesOf(b.minutes); m.split_at = new Date(); await q.all(`update vr_meetings set split_at = coalesce(split_at, now()), split_until = case when $2 > 0 then now() + $2 * interval '1 minute' end where id = $1`, [m.id, n]) }
  if (act === 'group-more') { const n = minutesOf(b.minutes); if (!m.split_at) fail(409, 'The groups have not started'); await q.all(`update vr_meetings set split_until = greatest(split_until, now()) + $2 * interval '1 minute' where id = $1 and split_until is not null`, [m.id, n]) }
  if (act === 'group-back') { if (!m.split_at) fail(409, 'The groups have not started'); const rooms = await roomsOf(q, m); if (b.now === true) await over(q, m); else await q.all(`update vr_meetings set split_until = least(split_until, now() + interval '30 seconds') where id = $1`, [m.id]); return { rooms } }
  if (act === 'group-off') { if (m.split_at) fail(409, 'Call everybody back first'); await q.all('delete from m2_groups where meeting_id = $1', [m.id]) }
  if (act === 'group-say') { if (!m.split_at) fail(409, 'The groups have not started'); const body = maybe(b.text, 'text', 2000) || fail(400, 'Enter a message', 'text'); const x = (await q.one('insert into vr_chat (agency_id, account_id, meeting_id, run, person_id, name, body, to_all) values ($1, $2, $3, $4, $5, $6, $7, true) returning id, created_at as at', [at.agency, at.account, m.id, m.run, me.id, me.name, body]))!; return { id: x.id, who: me.id, name: me.name, body, at: x.at, all: true } }
}
/** Everybody belongs in the main room again. The groups stay for the next time. */
async function over(q: Q, m: any) { const x = await q.one('update vr_meetings set split_at = null, split_until = null where id = $1 and split_at is not null returning id', [m.id]); m.split_at = m.split_until = null; if (x) await q.all(`update vr_people set group_id = null where meeting_id = $1 and role = 'Host'`, [m.id]); return !!x }
/** Ends the groups when their time is over. */
export const timeUp = async (q: Q, m: any) => !!m.split_at && !!m.split_until && +new Date(m.split_until) <= Date.now() && await over(q, m);
/** The rooms of the groups go away after the meeting. */
export async function dropRooms(at: At, m: { id: string; server: string | null }, l: string[]) { const v = m.server ? await videoOf(at, m.server) : null; if (v) for (const room of l) await R(v, 'DeleteRoom', { room }).catch(e => { if (!gone(e)) console.error('video group:', (e as Error).message) }) }
/** Puts somebody out of the rooms of a meeting, but not out of `but`. A changed browser could stay in the room it came from and listen on. first: the room where they should be, which is asked first. */
export async function putOut(at: At, v: Video, meeting: string, who: string, first: string | null, but?: string) {
  const l = [meeting, ...(await tx(S(at), q => q.all('select id from m2_groups where meeting_id = $1', [meeting]))).map(g => g.id as string)].filter(x => x !== first && x !== but);
  for (const room of [...l, ...(first ? [first] : [])]) await R(v, 'RemoveParticipant', { room, identity: who }).catch(e => { if (!gone(e)) console.error('video host:', (e as Error).message) });
}
const wrong = new Map<string, number>(); let swept = 0;
/** While a meeting is split: who is still in a room where they do not belong is put out after a minute. Honest browsers go over within seconds. */
export async function sweep(wait = 60_000, every = 20_000) {
  if (Date.now() - swept < every) return; swept = Date.now(); const seen = new Set<string>();
  for (const m of await tx({ scope: 'system' }, q => q.all('select * from vr_meetings where split_at is not null and ended_at is null order by split_at limit 100'))) try {
    const at = { agency: m.agency_id, account: m.account_id }, v = m.server ? await videoOf(at, m.server) : null; if (!v) continue; const [rooms, l] = await tx(S(at), async q => [await roomsOf(q, m), await q.all('select id, group_id, state from vr_people where meeting_id = $1 and run = $2', [m.id, m.run])] as const);
    for (const room of rooms) for (const x of (await R(v, 'ListParticipants', { room }).catch(() => ({}))).participants || []) {
      const p = l.find(y => y.id === x.identity); if (!p || roomOf(m, p) === room && p.state !== 'Removed') continue; const k = room + p.id; seen.add(k); if (!wrong.has(k)) wrong.set(k, Date.now()); if (Date.now() - wrong.get(k)! >= wait) await R(v, 'RemoveParticipant', { room, identity: p.id }).catch(() => {});
    }
  } catch (e) { console.error('video groups:', (e as Error).message) }
  for (const k of wrong.keys()) if (!seen.has(k)) wrong.delete(k);
}
export async function groupRound() {
  for (const m of await tx({ scope: 'system' }, q => q.all('select * from vr_meetings where split_at is not null and split_until < now() limit 100'))) { const at = { agency: m.agency_id, account: m.account_id }; await tx(S(at), async q => { const v = await videoOf(at, m.server), l = await roomsOf(q, m); await over(q, m); if (v) for (const r of l) await say(v, r, { k: 'sync', now: true }) }).catch(e => console.error('video groups:', (e as Error).message)) }
  await sweep();
}
