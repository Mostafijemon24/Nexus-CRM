// Messages to people from this area. They are advertising in the eyes of the law, so whoever does not want messages gets none, and every email has a link to stop them.
import type { Q } from '../db.ts';
import { channel, queue } from '../talk.ts';
import { e164 } from '../twilio.ts';
import { ahead, because, type By, type Opt } from '../meta/touch.ts';
import type { At } from './base.ts';
import { pick } from '../line/pools.ts';

/** Returns what is in the way, or null when it is on its way. */
export async function send(q: Q, at: At, contact: string, way: By, o: Opt): Promise<string | null> {
  const z = await ahead(q, at, contact, way, o); if ('done' in z) return z.why ?? null; const by = z.by, extra = because(way, z.why);
  const k = await q.one('select email, phone, no_sms, no_email from contacts where id = $1 and deleted_at is null', [contact]); if (!k) return 'This contact was deleted'; if (by === 'SMS' ? k.no_sms : k.no_email) return 'This person does not want messages';
  const c = await channel(q, by === 'SMS' ? 'twilio' : 'email'); if (!c) return by === 'SMS' ? 'Text messages are not connected' : 'Email is not connected';
  if (by === 'Email') { if (!k.email) return 'This contact has no email address'; await queue(q, at, { contact, channel: 'Email', subject: o.subject, body: o.text, ours: c.config.address, theirs: k.email.toLowerCase(), user: o.user, auto: 'Automation', bulk: true, extra }); return null }
  const to = e164(k.phone, c.config.dial), n = await pick(q, at, { kind: 'sms', use: 'automations', to, contact }); if (!n) return 'Text messages are not connected'; if (!to) return 'This contact has no phone number'; await queue(q, at, { contact, channel: 'SMS', body: (o.sms || o.text).slice(0, 1600), ours: n.phone, theirs: to, when: n.when, user: o.user, auto: 'Automation', bulk: true, extra }); return null;
}
