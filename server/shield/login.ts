// Wrong passwords. Each one makes the next try wait longer, but only for whoever guesses: a stranger cannot shut out the person who owns the login.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { config } from '../config.ts';
import { sign, unsign } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { Fail, limit } from '../http.ts';
import { canMail, mail } from '../mail.ts';
import { BITS, must } from './check.ts';
import { active } from './core.ts';
import { netOf } from './net.ts';

const AUTH = { scope: 'auth' } as const, fp = (s: string) => createHash('sha256').update(s).digest('base64url').slice(0, 24);
/** Seconds after so many wrong tries in a row: three are free, then 15, 30, 60 and so on, at most 15 minutes. */
export const waitAfter = (n: number) => n < 3 ? 0 : Math.min(900, 15 * 2 ** (n - 3));
const NAME = 'nx-dev', YEAR = 180 * 86400;
/** A browser in which this login worked before. It has a line of its own, so that guesses from elsewhere never slow it down. */
const device = (r: FastifyRequest): { i: string; l: string[] } | null => { const v = (r.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(NAME + '='))?.slice(NAME.length + 1); if (!v) return null; try { const d = unsign(v); return d && typeof d.i === 'string' && Array.isArray(d.l) ? d : null } catch { return null } };
export type Try = { r: FastifyRequest; who: string; keys: string[]; own: boolean; email: string };
const tooMany = (sec: number) => Object.assign(new Fail(429, `Too many tries. Wait ${sec < 90 ? `${sec} seconds` : `${Math.ceil(sec / 60)} minutes`} and try again.`), { after: sec });
/** Counts within a time that starts with the first wrong one. */
const window_ = (q: Q, k: string, span: string) => q.all(`insert into shield_waits (key, fails) values ($1, 1) on conflict (key) do update set fails = case when shield_waits.at < now() - $2::interval then 1 else shield_waits.fails + 1 end, at = case when shield_waits.at < now() - $2::interval then now() else shield_waits.at end`, [k, span]);
/** Before the password is looked at. The try counts as wrong until good() says otherwise, so a hundred at the same moment cannot slip through. what: which kind of login, for example a customer portal. */
export async function attempt(r: FastifyRequest, email: string, what = 'crm'): Promise<Try> {
  const who = fp(`${what}|${email}`), d = device(r), own = !!d?.l.includes(who), line = `a:${who}:${own ? 'd' + d!.i : netOf(r.ip)}`, ip = `i:${what}:${netOf(r.ip)}`, all = `g:${who}`, keys = [line, ip, all];
  const n = await tx(AUTH, async q => {
    await q.all('select pg_advisory_xact_lock(hashtext($1))', ['wait:' + line]); const x = await q.one(`select ceil(extract(epoch from until - now()))::int as left from shield_waits where key = $1 and until > now()`, [line]); if (x) throw tooMany(Math.max(1, x.left));
    // One address: 40 wrong ones in 15 minutes. People who get it right do not count, so a whole office can log in at nine.
    const i = await q.one(`select fails, ceil(extract(epoch from at + interval '15 minutes' - now()))::int as left from shield_waits where key = $1 and at > now() - interval '15 minutes'`, [ip]); if (i && i.fails >= 40) throw tooMany(Math.max(1, i.left));
    const g = own ? 0 : (await q.one(`select fails from shield_waits where key = $1 and at > now() - interval '1 hour'`, [all]))?.fails || 0; return g as number;
  });
  // Many places guess at the same login. A new device then has to compute more and more for each try; only after very many it has to wait or use the link by email.
  if (!own) { if (n >= 120) throw Object.assign(new Fail(429, 'Many people are trying to guess the password of this login. Use a device on which you were logged in before, or choose a new password with the link by email.'), { after: 3600 }); if (!active()) await limit('login-all:' + who, 60, 60); else if (n >= 20) await must(r, BITS.odd + Math.min(4, Math.floor(n / 20))) }
  await tx(AUTH, async q => {
    await q.all('select pg_advisory_xact_lock(hashtext($1))', ['wait:' + line]); const x = await q.one(`select ceil(extract(epoch from until - now()))::int as left from shield_waits where key = $1 and until > now()`, [line]); if (x) throw tooMany(Math.max(1, x.left));
    const f = (await q.one(`insert into shield_waits (key, fails) values ($1, 1) on conflict (key) do update set fails = case when shield_waits.at < now() - interval '6 hours' then 1 else shield_waits.fails + 1 end, at = now() returning fails`, [line]))!.fails, w = waitAfter(f); if (w) await q.all(`update shield_waits set until = now() + $2 * interval '1 second' where key = $1`, [line, w]);
    if (!own) await window_(q, all, '1 hour');
  });
  return { r, who, keys, own, email };
}
/** The password was right: this line starts from nothing again, and this browser is remembered for the login. */
export async function good(t: Try, p: FastifyReply) {
  await tx(AUTH, async q => { await q.all('delete from shield_waits where key = $1', [t.keys[0]]); await q.all('update shield_waits set fails = greatest(0, fails - 1) where key = any($1::text[])', [t.own ? [] : [t.keys[2]]]) });
  const d = device(t.r) || { i: randomUUID().slice(0, 13), l: [] }; p.header('set-cookie', `${NAME}=${sign({ i: d.i, l: [t.who, ...d.l.filter(x => x !== t.who)].slice(0, 8) }, YEAR * 1000)}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${YEAR}${config.https ? '; Secure' : ''}`);
}
/** The password was wrong. The person hears about it once a day, when somebody else tries hard. */
export async function bad(t: Try, exists = false) {
  await tx(AUTH, q => window_(q, t.keys[1]!, '15 minutes'));
  if (!exists || t.own || !(canMail() || config.test)) return; const tell = await tx(AUTH, q => q.one(`update shield_waits set told_at = now() where key = $1 and fails >= 40 and at > now() - interval '1 hour' and (told_at is null or told_at < now() - interval '1 day') returning 1 as ok`, [t.keys[2]]));
  if (tell) void mail(t.email, 'Somebody is trying to guess your password', 'In the last hour there were many wrong passwords for your login. You can go on working on the devices you already use.\n\nIf you have not done so yet, turn on two-step login under My profile. Then a guessed password alone is worth nothing.');
}
