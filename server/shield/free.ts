// For the day when nobody gets in: takes blocked addresses off the list and ends "Under attack". On the server: docker compose exec app node server/shield/free.ts [address]
import { pool, tx } from '../db.ts';
import { netOf, tidyIp } from './net.ts';

const ip = process.argv[2] ? tidyIp(process.argv[2]) : ''; if (process.argv[2] && !ip) { console.error('This is not an IP address.'); process.exit(1) }
const n = await tx({ scope: 'system' }, async q => { const l = await q.all(`delete from blocked where kind = 'IP address' and ($1 = '' or value in ($1, $2)) returning value`, [ip, ip && netOf(ip)]); if (!ip) await q.all('update shield_state set until = now()'); await q.all(`delete from shield_waits where $1 = '' or key like '%:' || $2`, [ip, ip && netOf(ip)]); return l });
console.log(n.length ? `Taken off the list: ${n.map(x => x.value).join(', ')}` : 'No address was on the list.'); console.log('The website takes this over within a few seconds.'); await pool.end();
