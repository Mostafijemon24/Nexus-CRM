// Tells people of the team what happened: in the program, and by email when they asked for it.
import type { Q } from './db.ts';
import { NOTICES, type Place } from './registry.ts';

export type Notice = { kind: string; title: string; text?: string; go?: string; contact?: string | null; /** Who. Empty: whoever looks after the contact, else the admins of the account. */ to?: (string | null | undefined)[]; /** Not the person who did it. */ but?: string | null };
/** Works inside the transaction of what happened. kind must be in the notices of a module. Titles are plain texts in English; names of people go into text. */
export async function notify(q: Q, at: Place, n: Notice): Promise<number> {
  if (!NOTICES[n.kind]) throw new Error('This kind of news is not known: ' + n.kind); let to = (n.to || []).filter(Boolean) as string[];
  if (!to.length && n.contact) to = (await q.all('select owner_id from contacts where id = $1 and owner_id is not null', [n.contact])).map(x => x.owner_id);
  if (!to.length) to = (await q.all(`select user_id from memberships where role = 'admin' and account_id = $1`, [at.account])).map(x => x.user_id);
  // A business without an admin of its own is looked after by the agency.
  if (!to.length) to = (await q.all(`select user_id from memberships where role in ('owner', 'admin') and account_id is null and agency_id = $1`, [at.agency])).map(x => x.user_id);
  // Whoever follows the contact hears it too, as long as they may still see it.
  if (n.contact) to = [...to, ...(await q.all(`select f.user_id from gp_follow f join contacts k on k.id = f.contact_id where f.contact_id = $1 and (k.owner_id = f.user_id or exists (select 1 from memberships m where m.user_id = f.user_id and (m.account_id is null or m.account_id = $2 and (m.role = 'admin' or not m.only_assigned))))`, [n.contact, at.account])).map(x => x.user_id)];
  return (await q.all(`insert into notices (agency_id, account_id, user_id, kind, title, body, go, contact_id) select $1, $2, m.id, $4, $5, $6, $7, $8 from (select distinct u.id from users u join memberships m on m.user_id = u.id where u.id = any($3::uuid[])) m where m.id is distinct from $9::uuid and not exists (select 1 from notice_prefs p where p.account_id = $2 and p.user_id = m.id and p.kind = $4 and not p.app and not p.mail and not p.push) returning id`, [at.agency, at.account, to, n.kind, n.title.slice(0, 200), String(n.text || '').slice(0, 1000), n.go || null, n.contact || null, n.but || null])).length;
}
