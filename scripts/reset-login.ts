// Gives a login back to the person that the address belongs to, on a server that cannot send emails. Run it on the server, after you know who is asking:
//   node scripts/reset-login.ts person@company.com --host agency.yourcrm.com
// It ends every login of this address, removes its password, two-step login and passkeys, and shows a link for a new password. The link works once, for one hour.
import { sha, token } from '../server/crypto.ts';
import { config, urlFor } from '../server/config.ts';
import { pool, tx } from '../server/db.ts';
import { strip } from '../server/login/core.ts';

const a = process.argv.slice(2), i = a.indexOf('--host'), host = (i < 0 ? config.baseDomain : a[i + 1] || '').toLowerCase(), mail = (a[0] || '').toLowerCase().trim();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) || !host) { console.error('Use: node scripts/reset-login.ts person@company.com --host agency.yourcrm.com'); process.exit(2) }
try {
  const t = token(); await tx({ scope: 'auth' }, async q => {
    const u = await q.one('select id, name from users where email = $1', [mail]); if (!u) throw new Error('Nobody has a login with this address');
    await strip(q, u.id, host); await q.all('update users set proven_at = null where id = $1', [u.id]); await q.all(`delete from links where kind = 'reset' and email = $1`, [mail]);
    // Marked like a link from an email: whoever runs this has made sure who the person is.
    await q.all(`insert into links (token_hash, kind, email, expires_at, mailed) values ($1, 'reset', $2, now() + interval '1 hour', true)`, [sha(t), mail]);
    await q.all(`insert into audit_log (user_id, who, action, item) values ($1, 'Server', 'Reset a login on the server', $2)`, [u.id, mail]);
  }); console.log(`${urlFor(host)}/#reset/${t}`);
} catch (e) { console.error((e as Error).message); process.exitCode = 1 } finally { await pool.end() }
