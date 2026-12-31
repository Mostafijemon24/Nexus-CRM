// What stops a WhatsApp message before it goes out: a person who was blocked, and a number whose quality is low. Imports nothing that sends, so the queue can use it.
import type { Q } from '../db.ts';

export const LOW = 'The quality of this WhatsApp number is low, so campaigns and automations are held back. People can still answer.', DAYS = 3;
/** Answers of people, key words and AI always go out. A campaign waits and is tried again every hour, for three days after the quality fell. An automation is refused at once, because its text is about this moment. */
export async function waGate(q: Q, m: { contact_id: string; ours?: string | null; bulk?: boolean; campaign_id?: string | null; flow_id?: string | null }): Promise<{ stop?: string; wait?: Date } | null> {
  if (await q.one(`select 1 from net_people where contact_id = $1 and channel = 'WhatsApp' and ours = $2 and blocked_at is not null`, [m.contact_id, m.ours || ''])) return { stop: 'This person is blocked on WhatsApp' };
  if (!m.bulk && !m.campaign_id && !m.flow_id) return null;
  const n = await q.one(`select coalesce(low_at, now()) > now() - $2 * interval '1 day' as fresh from wa_numbers where ext_id = $1 and careful and (quality = 'RED' or state in ('FLAGGED', 'RESTRICTED'))`, [m.ours || '', DAYS]); if (!n) return null;
  return (m.campaign_id || m.bulk) && n.fresh ? { wait: new Date(Date.now() + 3600_000) } : { stop: LOW };
}
