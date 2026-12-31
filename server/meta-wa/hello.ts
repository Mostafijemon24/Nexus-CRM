// The first words to somebody who writes on WhatsApp for the first time.
import { merge, values } from '../fill.ts';
import type { Q } from '../db.ts';
import { queueNet } from '../meta/out.ts';
import type { At } from '../talk.ts';

/** Sends the welcome once to each person, when no key word and no agent has answered. Outside the opening hours the away message comes instead. */
export async function hello(q: Q, at: At, o: { contact: string; ours: string }): Promise<boolean> {
  const n = await q.one(`select n.hello->>'welcome' as text, n.away is not null and n.hours is not null and pf_until(a.id, now(), 0, n.hours, a.timezone) > now() as closed from wa_numbers n join accounts a on a.id = n.account_id where n.ext_id = $1`, [o.ours]); if (!n?.text || n.closed) return false;
  // The message that has just come is stored already, so a second one means that they are no longer new.
  if ((await q.one(`select coalesce(bool_or(is_out), false) or count(*) filter (where body <> 'Opened the chat') > 1 as known from messages where contact_id = $1 and channel = 'WhatsApp'`, [o.contact]))!.known) return false;
  const r = await queueNet(q, at, { contact: o.contact, net: 'WhatsApp', ours: o.ours, body: merge(n.text, await values(q, at, o.contact, {})), auto: 'Welcome message' }); return 'id' in r;
}
