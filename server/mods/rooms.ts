// Own video rooms: meetings in the browser, who was there, recordings, and the video server behind them.
import { register } from '../registry.ts';
import type { Q } from '../db.ts';
import { esc } from '../draw.ts';
import { homeOf } from '../fill.ts';
import { linkOf, round } from '../rooms/core.ts';
import guest from '../rooms/guest.ts';
import { lessonRound } from '../rooms/lesson.ts';
import { recordRound, tidyRecordings } from '../rooms/record.ts';
import team from '../rooms/team.ts';
import { moment } from '../words.ts';

const need = (to: string) => ({ to, need: true }) as const, contact = { contact_id: { to: 'contacts' } } as const, meeting = { meeting_id: need('vr_meetings') };
const kind = (n: any, d: any) => !n.kind || n.kind === d.kind;
register({
  parts: { 'Video meetings': ['vr_settings', 'vr_meetings', 'm2_groups', 'vr_people', 'vr_chat', 'vr_polls', 'vr_votes', 'vr_recordings'] }, // the video files are sent to the backup places by backup/vault.ts
  unique: { vr_meetings: { code: 'code' }, vr_people: { key: 'code' } }, ids: ['vr_recording'],
  links: { vr_meetings: { ...contact, appointment_id: { to: 'appointments' }, calendar_id: { to: 'calendars' }, session_id: { to: 'sh_sessions' }, chat_id: { to: 'chat_rooms' }, room_id: { to: 'rooms' }, lesson_id: { to: 'lessons' } }, m2_groups: meeting, vr_people: { ...meeting, ...contact, group_id: { to: 'm2_groups' }, guest_id: { to: 'sh_guests' }, appointment_id: { to: 'appointments' } }, vr_chat: { ...meeting, person_id: { to: 'vr_people' }, group_id: { to: 'm2_groups' } }, vr_polls: meeting, vr_votes: { person_id: need('vr_people'), poll_id: { to: 'vr_polls' }, question_id: { to: 'sh_questions' } }, vr_recordings: meeting },
  starts: ['vr_joined', 'vr_ended', 'vr_missed'], about: { vr_joined: 'meeting', vr_ended: 'meeting', vr_missed: 'meeting' }, fits: { vr_joined: kind, vr_missed: kind, vr_ended: (n, d) => kind(n, d) && (Number(d.minutes) || 0) >= (Number(n.minutes) || 0) },
  rounds: { 'video meetings': round, 'video recordings': recordRound, 'live lessons': lessonRound }, hourly: { 'old video recordings': tidyRecordings },
  paths: [[/^live-/, 'calendar']], open: ['video', 'vendor'],
  notices: { vr_waiting: 'Somebody waits in a video meeting', vr_missed: 'Somebody did not come to a video meeting', vr_record: 'The recording of a meeting is ready' },
  cards: { vr_meetings: async (q: Q, at, c) => { const h = await homeOf(q, at); const l = await q.all(`select m.id, m.title, m.starts_at, min(p.joined_at) as joined_at, sum(p.seconds)::int as seconds, bool_or(p.state = 'In') as inside, max(coalesce(p.joined_at, m.starts_at, p.created_at)) as at, m.ends_at < now() - interval '10 minutes' as past from vr_people p join vr_meetings m on m.id = p.meeting_id where p.contact_id = $1 and not m.off group by m.id order by at desc limit 5`, [c]); return l.length ? { title: 'Video meetings', icon: 'video', go: 'video-meetings', rows: l.map(x => ({ text: x.title, note: x.joined_at && !x.inside ? `${Math.max(1, Math.round(x.seconds / 60))} min` : x.starts_at ? moment(x.starts_at, h.timezone, h.lang) : '', state: x.inside ? 'In the meeting' : x.joined_at ? 'Attended' : x.past ? 'Missed' : 'Invited', go: 'video-meetings/' + x.id })) } : null } },
  portal: [{ id: 'video', title: 'Your video meetings', icon: 'video', show: async (q: Q, at, c, o) => { const l = await q.all(`select m.code, m.title, m.starts_at, p.key from vr_people p join vr_meetings m on m.id = p.meeting_id and p.run = m.run where p.contact_id = $1 and m.kind in ('Booking', 'Meeting') and not m.off and m.ended_at is null and (m.ends_at > now() or (m.starts_at is null and m.created_at > now() - interval '1 day')) order by m.starts_at nulls first limit 10`, [c]), h = await homeOf(q, at); return l.length ? `<ul>${l.map(x => `<li><a href="${esc(linkOf(o.base, x as any, x.key))}">${esc(x.title)}</a>${x.starts_at ? ` · ${esc(moment(x.starts_at, h.timezone, o.lang))}` : ''}</li>`).join('')}</ul>` : null } }],
}, async app => { await app.register(guest); await app.register(team) });
