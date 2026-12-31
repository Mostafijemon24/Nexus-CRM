// What a password has to be. The rules follow NIST SP 800-63B: length first, no known or guessable ones, no forced mix of signs.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { checkPassword } from '../crypto.ts';
import type { Q } from '../db.ts';
import { fail } from '../http.ts';
import { out } from '../out.ts';
import { rulesOf } from './rules.ts';

const [WHOLE, BASE] = readFileSync(new URL('./common.txt', import.meta.url), 'utf8').split('\n# words\n').map(l => new Set(l.split('\n').filter(x => x && !x.startsWith('# ')))) as [Set<string>, Set<string>];
const LEET: Record<string, string> = { '@': 'a', '4': 'a', '0': 'o', '3': 'e', '1': 'i', '!': 'i', '$': 's', '5': 's', '7': 't' }, KEEP = 5;
const letters = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');
/** Length and the lists. Needs nothing from the database. */
export function plain(v: unknown, field = 'password') {
  const s = typeof v === 'string' ? v : ''; if (s.length < 10) fail(400, 'Use at least 10 characters for the password', field); if (s.length > 200) fail(400, 'This text is too long', field);
  const low = s.toLowerCase(), core = low.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ''), leet = low.replace(/[\d!?.*#_\s-]+$/, '').replace(/[@4031!$57]/g, c => LEET[c]!), half = low.slice(0, Math.ceil(low.length / 2));
  const row = [...low].filter((c, i) => i && Math.abs(c.codePointAt(0)! - low.codePointAt(i - 1)!) <= 1).length >= low.length - 3;
  if (WHOLE.has(low) || BASE.has(core) || BASE.has(leet) || new Set(low).size < 5 || row || (half.length > 4 && BASE.has(half) && low === half + half)) fail(400, 'This password is easy to guess. Use several words, or let your browser make one.', field); return s;
}
/** Only the first 5 characters of the SHA-1 leave the server (Pwned Passwords range search). No answer in time counts as "not known". */
export async function leaked(s: string): Promise<boolean> {
  const h = createHash('sha1').update(s).digest('hex').toUpperCase(); try { const r = await out('https://api.pwnedpasswords.com/range/' + h.slice(0, 5), { headers: { 'add-padding': 'true', 'user-agent': 'crm-password-check' }, ms: 2500 }); return r.ok && r.text.split(/\r?\n/).some(l => { const [k, n] = l.trim().split(':'); return k?.toUpperCase() === h.slice(5) && Number(n) > 0 }) } catch { return false }
}
/** Everything at once, for a password that somebody wants from now on. who.id: their login, when there is one already. */
export async function newPassword(q: Q, v: unknown, who: { name?: string; email?: string; id?: string }, field = 'password') {
  const s = plain(v, field), low = letters(s), own = [...String(who.name || '').split(/\s+/), String(who.email || '').split('@')[0]!, ...String(who.email || '').split('@')[0]!.split(/[._+-]/)].map(letters).filter(x => x.length > 3);
  if (own.some(x => low.includes(x))) fail(400, 'Do not use your name or email address in the password', field);
  if (who.id) for (const o of await q.all(`select password_hash as hash from user_secrets where user_id = $1 union all (select hash from lg_old where user_id = $1 order by id desc limit ${KEEP - 1})`, [who.id])) if (await checkPassword(s, o.hash)) fail(400, 'You used this password before. Choose a new one.', field);
  if ((await rulesOf(q)).leaks && await leaked(s)) fail(400, 'This password is in a list of stolen passwords from other websites. Choose another one.', field); return s;
}
/** Puts the password away that is about to be replaced. */
export async function keepOld(q: Q, user: string) { await q.all('insert into lg_old (user_id, hash) select user_id, password_hash from user_secrets where user_id = $1', [user]); await q.all('delete from lg_old where user_id = $1 and id not in (select id from lg_old where user_id = $1 order by id desc limit $2)', [user, KEEP - 1]) }
