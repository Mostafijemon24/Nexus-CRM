// The profiles inside a backup of an agency: what it says about itself, its pictures, and the profiles of its people.
import type { Q } from '../db.ts';
import { saveOpt } from '../agencies/base.ts';

export async function* profileRows(q: Q) {
  const line = (t: string, r: unknown) => JSON.stringify({ t, r }) + '\n';
  for (const r of await q.all(`select key, value from agency_opts where key in ('profile', 'rights')`)) yield line('pf-option', r);
  for (const { id } of await q.all('select id from pf_pics order by id')) yield line('pf-picture', await q.one(`select x.id, x.type, x.size, encode(x.data, 'base64') as data, u.email from pf_pics x left join users u on u.id = x.user_id where x.id = $1`, [id]));
  for (const r of await q.all('select u.email, p.data, p.look, p.photo, p.cover, p.card_slug, p.card_on from pf_people p join users u on u.id = p.user_id')) yield line('pf-person', r);
}
/** People get their profile back only when they still work here and have none now. Nobody's own changes are written over. */
export async function profileBack(q: Q, agency: string, x: { t: string; r: any }) {
  const r = x.r, as = (s: string) => q.all(`select set_config('app.scope', $1, true)`, [s]), who = async () => (await q.one('select u.id from users u where u.email = $1 and exists (select 1 from memberships m where m.user_id = u.id and m.agency_id = $2) and not exists (select 1 from pf_people p where p.user_id = u.id)', [r.email, agency]))?.id as string | undefined;
  if (x.t === 'pf-option' && ['profile', 'rights'].includes(r.key)) await saveOpt(q, agency, r.key, r.value);
  if (x.t === 'pf-picture') { const u = r.email ? await who() : null; if (r.email && !u) return; await as('auth'); await q.all(`insert into pf_pics (id, user_id, agency_id, type, size, data) values ($1, $2, $3, $4, $5, decode($6, 'base64')) on conflict do nothing`, [r.id, u, u ? null : agency, r.type, r.size, r.data]); await as('agency') }
  if (x.t === 'pf-person') { const u = await who(); if (!u) return; await as('auth'); const pic = async (i: string | null) => i && await q.one('select 1 from pf_pics where id = $1 and user_id = $2', [i, u]) ? i : null, free = r.card_slug && !(await q.one('select 1 from pf_people where card_slug = $1', [r.card_slug])); await q.all('insert into pf_people (user_id, data, look, photo, cover, card_slug, card_on) values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing', [u, r.data, r.look, await pic(r.photo), await pic(r.cover), free ? r.card_slug : null, !!free && r.card_on]); await as('agency') }
}
