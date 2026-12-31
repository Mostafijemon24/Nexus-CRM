// Old addresses that lead to new pages. They work on the web addresses that belong to an account.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { at, crud } from '../crud.ts';
import { parseCsv } from '../csv.ts';
import { tx, type Q } from '../db.ts';
import { audit, fail, hostOf } from '../http.ts';
import type { Place } from '../registry.ts';
import { maker } from '../routes/designs.ts';
import { OPEN } from '../routes/public.ts';

type Rule = { id?: string; from_path: string; to_url: string; code?: number };
/** '/Old Page/' and 'https://www.example.com/old-page?x=1' both become a clean path. */
export function cleanFrom(v: unknown) {
  let s = String(v ?? '').trim(); if (/^https?:\/\//i.test(s)) s = s.replace(/^https?:\/\/[^/]*/i, '') || '/'; s = s.split(/[?#]/)[0]!; try { s = decodeURIComponent(s) } catch {} if (s && !s.startsWith('/')) s = '/' + s; s = s.toLowerCase().replace(/\/{2,}/g, '/'); if (s.length > 1) s = s.replace(/\/$/, '');
  if (!s || s.length > 500 || /[\s"'<>\\]/.test(s.replace(/ /g, '')) || (s.includes('*') && !/^[^*]*\/\*$/.test(s))) return fail(400, 'Enter an address such as /old-page, or /blog/* for everything below it', 'from_path'); if (OPEN.test(s) || s === '/*') return fail(400, 'This address is used by the program', 'from_path'); return s;
}
export function cleanTo(v: unknown) { const s = String(v ?? '').trim(); if (/^https?:\/\/[^\s"'<>/]+\.[^\s"'<>]+$/i.test(s) || /^\/(?![/\\])[^\s"'<>\\]*$/.test(s)) if (s.length <= 1000 && (s.match(/\*/g) || []).length <= 1 && (!s.includes('*') || s.endsWith('*'))) return s; return fail(400, 'Enter a path such as /new-page or a full web address', 'to_url') }
/** Where a path leads by these rules, or null. An exact rule wins over one with a star, and a longer star over a shorter one. */
export function follow(rules: Rule[], path: string): { rule: Rule; to: string } | null {
  const p = path.length > 1 ? path.replace(/\/$/, '') : path, low = p.toLowerCase(), r = rules.find(x => x.from_path === low) || rules.filter(x => x.from_path.endsWith('*') && (low.startsWith(x.from_path.slice(0, -1)) || low === x.from_path.slice(0, -2))).sort((a, b) => b.from_path.length - a.from_path.length)[0]; if (!r) return null;
  return { rule: r, to: r.to_url.endsWith('*') ? r.to_url.slice(0, -1) + p.slice(r.from_path.endsWith('*') ? r.from_path.length - 1 : p.length) : r.to_url };
}
/** Follows the rules like a browser would. Returns the way when it comes back to where it was. */
export function loop(rules: Rule[], from: string, hosts: string[] = []): string[] | null {
  let p = from.replace(/\*$/, 'x'); const way: string[] = []; for (let i = 0; i < 25; i++) { if (way.includes(p)) return [...way, p]; way.push(p); const f = follow(rules, p); if (!f) return null; let to = f.to; const m = /^https?:\/\/([^/?#:]+)[^/?#]*([^?#]*)/i.exec(to); if (m) { if (!hosts.includes(m[1]!.toLowerCase())) return null; to = m[2] || '/' } to = to.split(/[?#]/)[0]!.toLowerCase(); p = to.length > 1 ? to.replace(/\/$/, '') : to } return way;
}
const check = async (q: Q, x: Rule) => { const l = (await q.all('select id, from_path, to_url from web_redirects where is_on and ($1::uuid is null or id <> $1) and from_path <> $2', [x.id || null, x.from_path])) as Rule[], w = loop([...l, x], x.from_path, (await q.all('select host from page_domains')).map(d => d.host)); if (w) fail(409, 'This goes round in a circle and would never open a page', 'to_url') };
const lock = (q: Q, acc: string) => q.all('select pg_advisory_xact_lock(hashtext($1))', ['redirects:' + acc]);

export async function redirects(app: FastifyInstance) {
  const R = '/api/accounts/:acc/web/redirects', taken = (e: any) => e.code === '23505' ? fail(409, 'There is a redirect from this address already', 'from_path') : Promise.reject(e);
  crud(app, { path: 'web/redirects', table: 'web_redirects', what: 'a redirect', order: 'x.from_path', search: ['x.from_path', 'x.to_url'], max: 5000,
    read: async (b, q, c, old) => { const x = { id: old?.id, from_path: cleanFrom(b.from_path), to_url: cleanTo(b.to_url), code: Number(b.code) === 302 ? 302 : 301, is_on: b.is_on !== false }; await lock(q, c.account.id); if (x.is_on) await check(q, x); if (await q.one('select 1 from web_redirects where from_path = $1 and id is distinct from $2', [x.from_path, old?.id || null])) await taken({ code: '23505' }); const { id: _i, ...d } = x; return d },
    extra: async q => ({ domains: await q.all('select host, ok from page_domains order by created_at') }) });
  /** Rows of a table: from, to and, if wanted, 301 or 302. Says what was left out and why. */
  app.post(R + '-import', { bodyLimit: 2e6 }, async r => {
    const c = await maker(r), rows = parseCsv(String((r.body as any)?.text || '')).filter(x => x.some(y => y.trim())).slice(0, 5001); if (!rows.length) return fail(400, 'Choose a file with addresses', 'text'); if (rows.length > 5000) return fail(400, 'You can add up to 5000 at once', 'text');
    return await tx(c.scope, async q => { await lock(q, c.account.id); const have = (await q.all('select id, from_path, to_url from web_redirects where is_on')) as Rule[], hosts = (await q.all('select host from page_domains')).map(d => d.host), skipped: { line: number; text: string; why: string }[] = []; let n = 0; const all = new Set((await q.all('select from_path from web_redirects')).map(x => x.from_path));
      for (const [i, x] of rows.entries()) { if (!i && /^(from|old|source)/i.test(x[0]!.trim())) continue; try { const d = { from_path: cleanFrom(x[0]), to_url: cleanTo(x[1]), code: String(x[2] || '').trim() === '302' ? 302 : 301 }; if (all.has(d.from_path)) fail(409, 'There is a redirect from this address already'); if (loop([...have, d], d.from_path, hosts)) fail(409, 'This goes round in a circle and would never open a page'); await q.all('insert into web_redirects (agency_id, account_id, from_path, to_url, code) values ($1, $2, $3, $4, $5)', [c.agency.id, c.account.id, d.from_path, d.to_url, d.code]); have.push(d); all.add(d.from_path); n++ } catch (e: any) { if (!e.status) throw e; skipped.push({ line: i + 1, text: x.slice(0, 2).join(' → ').slice(0, 160), why: e.message }) } }
      await audit(q, r, c.me, 'Imported redirects', String(n), at(c)); return { added: n, skipped: skipped.slice(0, 100), left: skipped.length } });
  });
}
/** Asked for every address of a client's own website, before its pages. */
export async function redirect(r: FastifyRequest, p: FastifyReply, a: Place, path: string) {
  if (r.method !== 'GET' && r.method !== 'HEAD') return false; const low = (path.length > 1 ? path.replace(/\/$/, '') : path).toLowerCase(), scope = { scope: 'account', ...a } as const, l = await tx(scope, q => q.all(`select id, from_path, to_url, code from web_redirects where is_on and (from_path = $1 or (right(from_path, 2) = '/*' and (starts_with($1, left(from_path, -1)) or $1 = left(from_path, -2))))`, [low])) as Rule[], f = follow(l, path); if (!f) return false;
  const q0 = r.url.split('?')[1], to = f.to + (q0 && !f.to.includes('?') ? '?' + q0 : ''); if (to === path || to === `https://${hostOf(r)}${path}`) return false; await tx(scope, q => q.all('update web_redirects set hits = hits + 1, last_at = now() where id = $1', [f.rule.id])); p.header('cache-control', 'no-cache').redirect(encodeURI(to).replace(/%25/g, '%'), f.rule.code); return true;
}
