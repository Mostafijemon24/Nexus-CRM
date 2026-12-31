// Copies of the big files that lie on the disk of this server and not in the database: videos, sound, papers of courses, recordings of meetings.
// A file never changes after it was saved, so each one is locked and sent once to every connected place of its account and agency. A copy of the
// account then only needs its name. What is missing on the disk after a restore, or on a new server, is fetched again from there.
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join, resolve } from 'node:path';
import { config } from '../config.ts';
import { tx, type Q } from '../db.ts';
import { barred } from '../law/hipaa.ts';
import { keyOf, openPlace, placesFor, type Who } from './engine.ts';
import { gunzipTo, unlock, writeFile } from './file.ts';

/** Which columns name a file, and in which folder of the data directory it lies. */
const NAMES: { t: string; c: string; dir: string; size?: string; /** The ending of the file. Those lie in the folder of the video server. */ end?: string }[] = [{ t: 'media_files', c: 'disk', dir: 'media' }, { t: 'course_files', c: 'place', dir: 'courses' }, { t: 'vr_recordings', c: 'file', dir: 'video', end: '.mp4' }, { t: 'vr_recordings', c: 'sound', dir: 'video-sound', size: 'sound_size', end: '.mp3' }];
const ALL = NAMES.map(x => `select agency_id, account_id, '${x.dir}' as dir, left(${x.c}::text, 36)::uuid as file, max(${x.size || 'size'})::bigint as size from ${x.t} where ${x.c} is not null${x.size ? ` and ${x.size} > 0` : ''} group by 1, 2, 4`).join(' union all ');
const sys = <T>(f: (q: Q) => Promise<T>) => tx({ scope: 'system' }, f), pathOf = (x: { dir: string; file: string }) => { const end = NAMES.find(n => n.dir === x.dir)?.end; return end ? join(resolve(config.video.dir), x.file + end) : join(resolve(config.dataDir), x.dir, x.file) }, why = (e: unknown) => ((e as any)?.cause?.code ? 'The other side did not answer' : (e as Error).message || 'Unknown problem').slice(0, 300);
type Copy = { id: string; agency_id: string; account_id: string; dir: string; file: string; size: number; key_enc: string; stored: { place: string; ref: string }[] };
const whoOf = (x: Copy): Who => ({ level: 'account', agency: x.agency_id, account: x.account_id });

/** Sends what is not in a place yet. A place that does not answer is left for the next hour. */
export async function sendFiles(only?: string) {
  const list = await sys(async q => {
    await q.all(`insert into file_copies (agency_id, account_id, dir, file, size, key_enc) select x.agency_id, x.account_id, x.dir, x.file, x.size, s.key_enc from (${ALL}) x join backup_settings s on s.level = 'account' and s.account_id = x.account_id and s.is_on where $1::uuid is null or x.account_id = $1 on conflict (account_id, dir, file) do update set seen_at = now()`, [only || null]);
    return await q.all<Copy>(`select f.* from file_copies f where seen_at > now() - interval '1 hour' and ($1::uuid is null or account_id = $1) and exists (select 1 from backup_places p where ((p.level = 'account' and p.account_id = f.account_id) or (p.level = 'agency' and p.agency_id = f.agency_id)) and not f.stored @> jsonb_build_array(jsonb_build_object('place', p.id))) order by f.created_at`, [only || null]);
  });
  const down = new Set<string>(), places = new Map<string, any[]>(); let n = 0;
  for (const x of list) {
    if (!places.has(x.account_id)) places.set(x.account_id, await sys(async q => await barred(q, x.account_id, 'storage') ? [] : placesFor(q, whoOf(x)))); const to = places.get(x.account_id)!.filter(p => !down.has(p.id) && !x.stored.some(s => s.place === p.id)); if (!to.length) continue;
    const from = pathOf(x); if (!existsSync(from)) continue; const tmp = from + '.lock';
    try {
      const f = await writeFile(tmp, keyOf(x.key_enc, whoOf(x)), { level: 'account', name: x.file, at: new Date().toISOString(), type: 'file' }, createReadStream(from));
      for (const p of to) try { const ref = await openPlace(p).put(`nexus-backups/files/${x.account_id}/${x.file}${x.dir === 'video-sound' ? '-sound' : ''}.nxb`, tmp, f.size); n++; await sys(q => q.all(`update file_copies set stored = stored || jsonb_build_array(jsonb_build_object('place', $2::text, 'ref', $3::text)), error = null where id = $1`, [x.id, p.id, ref])) }
      catch (e) { down.add(p.id); await sys(async q => { await q.all('update file_copies set error = $2 where id = $1', [x.id, why(e)]); await q.all('update backup_places set error = $2 where id = $1', [p.id, why(e)]) }) }
    } catch (e) { await sys(q => q.all('update file_copies set error = $2 where id = $1', [x.id, why(e)])) } finally { await rm(tmp, { force: true }) }
  }
  return n;
}
/** Brings back what a row names and the disk does not have. */
export async function fetchFiles(only?: string) {
  let back = 0, lost = 0; const l = await sys(q => q.all<{ dir: string; file: string }>(`select distinct dir, file from (${ALL}) x where $1::uuid is null or account_id = $1`, [only || null]));
  for (const x of l) {
    const to = pathOf(x); if (existsSync(to)) continue; let ok = false;
    for (const c of await sys(q => q.all<Copy>(`select * from file_copies where dir = $1 and file = $2 and stored <> '[]' order by account_id = $3 desc nulls last`, [x.dir, x.file, only || null]))) { for (const s of c.stored) {
      const p = await sys(q => q.one('select * from backup_places where id = $1', [s.place])); if (!p) continue; const a = to + '.got', b = to + '.open', w = to + '.back';
      try { await mkdir(join(to, '..'), { recursive: true, mode: 0o700 }); await openPlace(p).get(s.ref, a); await unlock(a, keyOf(c.key_enc, whoOf(c)), b); await gunzipTo(b, w); if ((await stat(w)).size !== Number(c.size)) throw new Error('This copy is not complete'); await rename(w, to); ok = true; break } catch (e) { console.error('file not brought back:', why(e)) } finally { for (const f of [a, b, w]) await rm(f, { force: true }) }
    } if (ok) break }
    ok ? back++ : lost++;
  }
  return { back, lost };
}
/** Copies of files that were deleted stay as long as the oldest copy of the account may, and one month more. */
export async function pruneFiles() {
  for (const x of await sys(q => q.all<Copy>(`select f.* from file_copies f left join backup_settings s on s.level = 'account' and s.account_id = f.account_id where coalesce(s.is_on, true) and seen_at < now() - make_interval(months => coalesce(s.keep_monthly, 1) + 1) and not exists (select 1 from (${ALL}) y where y.account_id = f.account_id and y.dir = f.dir and y.file = f.file) limit 500`))) try {
    for (const s of x.stored) { const p = await sys(q => q.one('select * from backup_places where id = $1', [s.place])); if (p) await openPlace(p).del(s.ref) } await sys(q => q.all('delete from file_copies where id = $1', [x.id]));
  } catch (e) { console.error('old file not cleared:', why(e)) }
}
export async function filesRound() { await sendFiles(); await fetchFiles(); await pruneFiles() }
/** For the screen: how many big files there are, and how many of them are also somewhere else. */
export const filesState = async (q: Q) => (await q.one(`select count(*)::int as n, coalesce(sum(x.size), 0)::float8 as size, (count(*) filter (where c.stored <> '[]'))::int as safe, max(c.error) as error from (${ALL}) x left join file_copies c on c.account_id = x.account_id and c.dir = x.dir and c.file = x.file`))!;
