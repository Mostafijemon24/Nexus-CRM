// Opens a backup file with only its recovery key. Needs nothing but Node.js: no server, no database.
//   node scripts/open-backup.ts copy.nxb --key XXXX-XXXX-...          shows what is inside, one record per line
//   node scripts/open-backup.ts copy.nxb --key XXXX-... --out file    writes it to a file (for the whole system: a pg_restore file)
import { createReadStream, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { gunzipTo, unlock } from '../server/backup/file.ts';

const a = process.argv.slice(2), opt = (n: string) => { const i = a.indexOf('--' + n); return i < 0 ? '' : a[i + 1] || '' }, file = a[0] || '', out = opt('out');
let bits = ''; for (const c of (opt('key') || process.env.RECOVERY_KEY || '').toUpperCase().replace(/[^A-Z2-7]/g, '')) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
const key = Buffer.from((bits.match(/.{8}/g) || []).map(x => parseInt(x, 2))); if (!file || key.length !== 32) { console.error('Use: node scripts/open-backup.ts copy.nxb --key YOUR-RECOVERY-KEY [--out file]'); process.exit(2) }
const dir = mkdtempSync(join(tmpdir(), 'nexus-open-')), plain = join(dir, 'p.gz');
try { const h = await unlock(file, key, plain); console.error(`${h.name} (${h.level}), ${h.at}`); if (out) await gunzipTo(plain, out); else if (h.type === 'pg_dump') console.error('This is a whole-system copy. Add --out nexus.dump, then use pg_restore.'); else await pipeline(createReadStream(plain), createGunzip(), process.stdout) }
catch (e) { console.error((e as Error).message); process.exitCode = 1 } finally { rmSync(dir, { recursive: true, force: true }) }
