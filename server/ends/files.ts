// One file for an ad: something sent for a post, a picture or a file of the media library, or a film that was made here. They stand in three tables, and the form only knows the number.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Q } from '../db.ts';
import { fail, isId } from '../http.ts';
import { DIR } from '../sites/media.ts';

export type AdFile = { name: string; type: string; data: Buffer };
/** The file with this number, or null when it is of another kind. most: what the network takes, in bytes. */
export async function adFile(q: Q, i: unknown, kind: RegExp, most = 200e6): Promise<AdFile | null> {
  if (!isId(i)) return null;
  const f = await q.one(`select name, type, size::float8 as size, data, null::uuid as disk from social_media where id = $1 union all select name, type, size::float8, data, null from assets where id = $1 union all select name, type, size::float8, data, disk from media_files where id = $1 limit 1`, [i]);
  if (!f || !kind.test(f.type)) return null; if (f.size > most) return fail(413, `This file is too large. The network takes up to ${Math.round(most / 1048576)} MB.`);
  return { name: f.name, type: f.type, data: f.data || await readFile(join(DIR, f.disk)).catch(() => fail(404, 'This file is not on the server any more')) };
}
