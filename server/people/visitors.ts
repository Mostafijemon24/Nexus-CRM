// Who looks at the pages and websites of a business. The browser keeps a number of its own for one website; nothing is guessed from the device or the internet address.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { at } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, id, isId, limit, oneOf } from '../http.ts';
import type { Card, Place } from '../registry.ts';
import { setSettings, settingsOf } from './settings.ts';

/** The browser said that it does not want to be followed. */
export const shy = (r: FastifyRequest) => r.headers.dnt === '1' || r.headers['sec-gpc'] === '1';
export const mode = async (q: Q) => (await settingsOf(q)).track;
const words = (v: unknown, max: number) => String(v ?? '').replace(/[\0-\x1f]/g, ' ').trim().slice(0, max);
/** Only the page itself: what stands behind the question mark can be private. */
const page = (v: unknown) => { try { const u = new URL(String(v)); return /^https?:$/.test(u.protocol) ? { url: (u.origin + u.pathname).slice(0, 500), host: u.host } : null } catch { return null } };
/** One page that somebody looks at. It is told again every few seconds with the time spent. */
export async function seen(q: Q, a: Place, b: any) {
  const u = page(b?.url); if (!isId(b?.v) || !isId(b.p) || !u) return; if (await mode(q) === 'off') return; const s = Math.min(14400, Math.max(0, Math.round(Number(b.s)) || 0)), from = words(b.from, 120);
  const v = (await q.one(`insert into visitors (agency_id, account_id, code, came, place) values ($1, $2, $3, $4, $5) on conflict (account_id, code) do update set seen_at = now(), place = excluded.place returning id, contact_id, pages`, [a.agency, a.account, b.v, from || null, u.host]))!; if (v.pages >= 2000) return;
  const had = await q.one('update visits set seconds = greatest(seconds, $3) where id = $1 and visitor_id = $2 returning id', [b.p, v.id, s]); if (had) return;
  await q.all('insert into visits (id, agency_id, account_id, visitor_id, url, title, seconds) values ($1, $2, $3, $4, $5, $6, $7)', [b.p, a.agency, a.account, v.id, u.url, words(b.title, 200) || null, s]); await q.all('update visitors set pages = pages + 1 where id = $1', [v.id]);
  if (v.contact_id) await q.all(`select score_for($1, $2, 'page', $3, $4), emit($1, $2, 'page', $3, $4)`, [a.agency, a.account, v.contact_id, { url: u.url, title: words(b.title, 200) }]);
}
/** Somebody filled in a form or booked: from now on we know who this visitor is. */
export const known = async (q: Q, code: unknown, contact: string | null) => { if (contact && isId(code)) await q.all('update visitors set contact_id = $2 where code = $1 and contact_id is distinct from $2', [code, contact]) };
/** Takes away what is older than the account wants to keep. */
export async function forget() {
  for (const x of await tx({ scope: 'system' }, q => q.all('select distinct agency_id, account_id from visitors'))) await tx({ scope: 'account', agency: x.agency_id, account: x.account_id }, async q => { const d = (await settingsOf(q)).keep_days; await q.all(`delete from visitors where seen_at < now() - $1 * interval '1 day'`, [d]); await q.all(`delete from visits where created_at < now() - $1 * interval '1 day'`, [d]) });
}
export async function card(q: Q, _a: Place, contact: string): Promise<Card | null> { const l = await q.all('select s.url, s.title, s.created_at from visits s join visitors v on v.id = s.visitor_id where v.contact_id = $1 order by s.created_at desc limit 5', [contact]); return l.length ? { title: 'Pages they looked at', icon: 'mouse-pointer-click', go: 'visitors', rows: l.map(x => ({ text: x.title || x.url.replace(/^https?:\/\//, ''), note: x.created_at.toISOString() })) } : null }
export default async function (app: FastifyInstance) {
  const B = '/api/accounts/:acc/visitors', MINE = '($1::uuid is null or k.owner_id = $1)', ON = `v.seen_at > now() - interval '50 seconds'`;
  app.get(B, async r => {
    const c = await account(r), z = r.query as any, off = Math.max(0, Math.floor(Number(z.offset)) || 0), v: unknown[] = [c.onlyMine ? c.me.id : null], w = [MINE];
    for (const s of String(z.q || '').toLowerCase().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 5)) { v.push(`%${s.replace(/[\\%_]/g, '\\$&')}%`); w.push(`lower(concat_ws(' ', k.name, v.came, v.place)) like $${v.length}`) } if (z.status === 'Online') w.push(ON); if (z.status === 'Known') w.push('k.id is not null');
    return await tx(c.scope, async q => { const s = await settingsOf(q), F = 'from visitors v left join contacts k on k.id = v.contact_id and k.deleted_at is null'; return {
      rows: await q.all(`select v.id, v.came, v.place, v.pages, v.created_at, v.seen_at, k.id as contact_id, k.name, ${ON} as online, t.title, t.url, t.seconds ${F} left join lateral (select title, url, seconds from visits s where s.visitor_id = v.id order by seconds desc, created_at desc limit 1) t on true where ${w.join(' and ')} order by v.seen_at desc, v.id limit 50 offset ${off}`, v),
      total: (await q.one(`select count(*)::int n ${F} where ${w.join(' and ')}`, v))!.n, online: (await q.one(`select count(*)::int n ${F} where ${MINE} and ${ON}`, [v[0]]))!.n, track: s.track, keep_days: s.keep_days, sites: (await q.one(`select (select count(*) from sites)::int + (select count(*) from designs where kind = 'page' and is_on and live is not null and deleted_at is null)::int as n`))!.n };
    });
  });
  const one = async (q: Q, c: any, i: string) => await q.one(`select v.*, k.name from visitors v left join contacts k on k.id = v.contact_id where ${MINE} and v.id = $2`, [c.onlyMine ? c.me.id : null, i]) || fail(404, 'Not found');
  app.get(B + '/:id', async r => { const c = await account(r); return await tx(c.scope, async q => { const x = await one(q, c, id((r.params as any).id)); return { ...x, code: undefined, visits: await q.all('select url, title, seconds, created_at from visits where visitor_id = $1 order by created_at desc limit 200', [x.id]) } }) });
  app.post(B + '/:id/contact', async r => { const c = await account(r); if (c.onlyMine) fail(403, 'You do not have access to this'); await tx(c.scope, async q => { const x = await one(q, c, id((r.params as any).id)), k = (r.body as any)?.contact; if (!isId(k) || !await q.one('select 1 from contacts where id = $1 and deleted_at is null', [k])) fail(400, 'Choose a contact from the list', 'contact'); await q.all('update visitors set contact_id = $2 where id = $1', [x.id, k]) }); return {} });
  app.delete(B + '/:id', async r => { const c = await account(r); if (c.onlyMine) fail(403, 'You do not have access to this'); await tx(c.scope, async q => { const x = await one(q, c, id((r.params as any).id)); await q.all('delete from visitors where id = $1', [x.id]) }); return {} });
  app.put(B + '/settings', async r => { const c = await account(r, 'admin'), b = r.body as any, track = oneOf(b?.track, ['off', 'ask', 'on'] as const, 'how visitors are counted'), keep_days = Number(oneOf(String(b.keep_days), ['30', '90', '180', '365', '730'], 'how long it is kept')); await tx(c.scope, async q => { await setSettings(q, at(c), { track, keep_days }); await audit(q, r, c.me, 'Changed the tracking of website visitors', track, { agency: c.agency.id, account: c.account.id }) }); return {} });
}
export const guard = (r: FastifyRequest) => limit('visit:' + r.ip, 600, 10);
