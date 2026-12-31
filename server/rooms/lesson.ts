// Live lessons: a lesson of a course that happens at a planned time in a room of its own. Whoever was there long enough has done the lesson, and the recording becomes the lesson afterwards.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { config } from '../config.ts';
import { tx, type Q } from '../db.ts';
import { homeOf, type At } from '../fill.ts';
import { fail } from '../http.ts';
import { LIVE, portalLink } from '../members/core.ts';
import { mark, steps } from '../members/courses.ts';
import { notify } from '../notify.ts';
import { tell } from '../pay/money.ts';
import { moment, t } from '../words.ts';
import { invite, make, S, SYS } from './core.ts';

const DOOR = 15 * 60_000;
/** What the team enters. zone: the time zone of the business. */
export async function readLive(q: Q, b: any, old: any, zone: string) {
  const n = (v: unknown, a: number, z: number, or: number) => v === '' || v == null || !Number.isFinite(Number(v)) ? or : Math.max(a, Math.min(z, Math.floor(Number(v)))), s = String(b?.starts || ''); if (s && !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s)) return fail(400, 'Enter a day and a time', 'starts');
  const starts = s ? (await q.one('select ($1::timestamp at time zone $2) as a', [s, zone]))!.a.toISOString() : ''; return { starts, length: n(b?.length, 5, 600, 60), need: n(b?.need, 1, 100, 50), remind: b?.remind === undefined ? true : !!b.remind, replay: b?.replay === undefined ? true : !!b.replay, ...(old?.rec ? { rec: old.rec } : {}) };
}
/** Makes the room of a lesson, or moves it to the time of the lesson. A lesson without a date has no room. */
export async function lessonRoom(q: Q, at: At, l: { id: string; name: string; data: any }, user: string | null = null) {
  await q.all('select pg_advisory_xact_lock(hashtext($1))', ['vr-lesson:' + l.id]); const m = await q.one('select * from vr_meetings where lesson_id = $1', [l.id]), a = l.data.starts ? new Date(l.data.starts) : null; if (!a) { if (m && !m.opened_at) await q.all('update vr_meetings set off = true where id = $1', [m.id]); return null }
  const b = new Date(+a + (l.data.length || 60) * 60_000); if (!m) { const x = (await make(q, at, { title: l.name, kind: 'Lesson', user, starts: a, ends: b, waiting: 'Unknown' }))!; return (await q.one('update vr_meetings set lesson_id = $2 where id = $1 returning *', [x.id, l.id]))! }
  if (+m.starts_at === +a) { if (+m.ends_at !== +b || m.title !== l.name || m.off) return (await q.one('update vr_meetings set ends_at = $2, title = $3, off = false where id = $1 returning *', [m.id, b, l.name.slice(0, 200)]))!; return m }
  // Another time: reminders go out again. A lesson that already took place gets a fresh round of the same room.
  return (await q.one(`update vr_meetings set starts_at = $2, ends_at = $3, title = $4, off = false, told = '[]', run = run + case when ended_at is null then 0 else 1 end, opened_at = case when ended_at is null then opened_at end, live_at = null, quiet_at = null, closed_at = null, server = case when ended_at is null then server end, ended_at = null where id = $1 returning *`, [m.id, a, b, l.name.slice(0, 200)]))!;
}
/** Before a lesson goes: its room is not open for a planned time any more. */
export const dropRooms = (q: Q, by: { lesson?: string; part?: string }) => q.all(`update vr_meetings set off = true where opened_at is null and lesson_id in (select id from lessons where ${by.lesson ? 'id' : 'part_id'} = $1)`, [by.lesson || by.part]);

export type When = { state: 'none' | 'soon' | 'open' | 'over'; starts: Date | null; ends: Date | null };
/** Where a live lesson stands now. */
export async function lessonNow(q: Q, l: { id: string; data: any }): Promise<When> {
  if (!l.data.starts) return { state: 'none', starts: null, ends: null }; const starts = new Date(l.data.starts), ends = new Date(+starts + (l.data.length || 60) * 60_000), m = await q.one('select opened_at, ended_at, off from vr_meetings where lesson_id = $1', [l.id]);
  return { starts, ends, state: m?.ended_at || (+ends < Date.now() && !(m?.opened_at && !m.off)) ? 'over' : m?.opened_at || Date.now() >= +starts - DOOR ? 'open' : 'soon' };
}
/** The way in for one learner. Coming back uses the same seat, so the minutes add up. */
export async function lessonSeat(q: Q, at: At, l: { id: string; name: string; data: any }, who: { contact: string; name: string; lang?: string }) {
  if ((await lessonNow(q, l)).state !== 'open') return fail(409, 'This lesson is not open right now'); const m = (await lessonRoom(q, at, l))!, old = await q.one('select key, state from vr_people where meeting_id = $1 and run = $2 and contact_id = $3 order by created_at limit 1', [m.id, m.run, who.contact]); if (old?.state === 'Removed') return fail(403, 'You cannot join this meeting any more');
  return `/video/${m.code}/${(old || await invite(q, at, m as any, { id: who.contact, name: who.name }, 'Guest', { lang: who.lang })).key}`;
}
/** The lesson took place: who was there long enough has done it. Short lessons count by their real length. */
export async function lessonOver(q: Q, at: At, m: any) {
  if (!m.lesson_id || !m.opened_at) return; const l = await q.one('select id, course_id, data from lessons where id = $1', [m.lesson_id]); if (!l) return; const real = (+(m.quiet_at || new Date()) - Math.max(+m.opened_at, +m.starts_at || 0)) / 1000, least = Math.max(1, Math.min((l.data.length || 60) * 60, Math.max(real, 60)) * (l.data.need || 50) / 100);
  for (const p of await q.all(`select p.contact_id, sum(p.seconds)::int as s from vr_people p join member_access a on a.contact_id = p.contact_id and a.course_id = $3 and ${LIVE} where p.meeting_id = $1 and p.run = $2 and p.joined_at is not null group by 1`, [m.id, m.run, l.course_id])) await mark(q, at, p.contact_id, l.course_id, l.id, { state: p.s >= least ? 'Done' : 'Open', data: { live: Math.round(p.s / 60) } });
}
/** The recording becomes the video of the lesson. It is a copy, so it stays when the time of the recording is over. */
export async function lessonFilm(at: At, x: { id: string; meeting_id: string; size: number; seconds: number }, from: string) {
  const l = await tx(S(at), q => q.one(`select l.id, l.name, l.file_id, l.data, m.user_id, c.id as course, (select coalesce(sum(size), 0)::float8 from course_files) as used from vr_meetings m join lessons l on l.id = m.lesson_id join courses c on c.id = l.course_id where m.id = $1`, [x.meeting_id])); if (!l || !l.data.replay || (l.file_id && (!l.data.rec || l.data.rec.seconds >= x.seconds))) return;
  if (l.used + x.size > 20e9) { await tx(S(at), q => notify(q, at, { kind: 'vr_record', title: 'There is no room for the recording of a lesson', text: l.name, go: 'course-edit/' + l.course, to: [l.user_id] })); return }
  const place = randomUUID(), dir = resolve(config.dataDir, 'courses'), to = join(dir, place); await mkdir(dir, { recursive: true, mode: 0o700 }); await copyFile(from, to, constants.COPYFILE_FICLONE);
  try { await tx(S(at), async q => {
    const f = (await q.one(`insert into course_files (agency_id, account_id, name, type, size, place) values ($1, $2, $3, 'video/mp4', $4, $5) returning id`, [at.agency, at.account, `${l.name}.mp4`.replace(/[/\\\r\n"\0]/g, '_').slice(-150), x.size, place]))!.id;
    await q.all(`update lessons set file_id = $2, data = data || jsonb_build_object('rec', jsonb_build_object('id', $3::text, 'seconds', $4::int)) where id = $1`, [l.id, f, x.id, x.seconds]); if (l.file_id) await q.all('delete from course_files f where id = $1 and not exists (select 1 from lessons where file_id = f.id)', [l.file_id]);
  }) } catch (e) { await rm(to, { force: true }); throw e }
}
/** Tells learners a day before and an hour before. Nobody is told about a lesson that is not open for them yet. */
export async function lessonRound() {
  for (const x of await tx(SYS, q => q.all(`select l.id, l.agency_id, l.account_id from lessons l join courses c on c.id = l.course_id and c.is_on and c.deleted_at is null left join vr_meetings m on m.lesson_id = l.id where l.kind = 'Live' and nullif(l.data->>'starts', '')::timestamptz > now() and nullif(l.data->>'starts', '')::timestamptz < now() + interval '24 hours' and (m.id is null or m.off or not m.told @> '[24]' or (not m.told @> '[1]' and nullif(l.data->>'starts', '')::timestamptz < now() + interval '1 hour')) limit 50`))) { const at = { agency: x.agency_id, account: x.account_id };
    await tx(S(at), async q => {
      const l = await q.one('select * from lessons where id = $1', [x.id]); if (!l?.data.starts) return; const m = (await lessonRoom(q, at, l as any))!, c = (await q.one('select * from courses where id = $1', [l.course_id]))!, h = await homeOf(q, at), near = +m.starts_at - Date.now() < 3600_000, key = near ? 1 : 24; if (m.told.includes(key)) return;
      await q.all(`update vr_meetings set told = $2::jsonb where id = $1`, [m.id, near ? '[24, 1]' : '[24]']); if (!l.data.remind) return; const url = await portalLink(q, at, h, `/courses/${c.id}/${l.id}`), w = (s: string) => t(h.lang, s);
      for (const p of await q.all(`select k.id, k.name from member_access a join contacts k on k.id = a.contact_id and k.deleted_at is null and k.email is not null where a.course_id = $1 and ${LIVE} limit 5000`, [c.id])) { const s = (await steps(q, c, p.id, h.timezone)).all.find(y => y.id === l.id); if (!s?.open) continue;
        await tell(q, at, p.id, 'Email', { key: `live:${l.id}:${+m.starts_at}:${key}:${p.id}`, subject: `${w('Live lesson')}: ${l.name}`, text: [`${w('Hello')} ${String(p.name).split(/\s+/)[0]},`, '', `${w('The live lesson starts at')} ${moment(m.starts_at, h.timezone, h.lang)}.`, '', w('Join in your browser. You need no app.'), url, '', h.name].join('\n') }) }
    }).catch(e => console.error('live lesson:', e.message)) }
}
