// Calls over WhatsApp in the browser.
import { tx } from '../db.ts';
import { callRound } from '../meta/calls.ts';
import routes, { followHours } from '../meta-call/routes.ts';
import { stopWaiting } from '../meta-call/wait.ts';
import { register } from '../registry.ts';

register({
  parts: { Conversations: ['wa_sounds'] }, links: { wa_sounds: { message_id: { to: 'messages', need: true } } },
  // Calls mean nothing any more once they are over (the call itself is a message), and pieces of a recording are put together within minutes.
  skip: ['wa_calls', 'wa_sound_parts'],
  notices: { wa_missed: 'Missed calls on WhatsApp' },
  rounds: { calls_wa: callRound },
  hourly: { calls_wa: async () => { await followHours(); await tx({ scope: 'system' }, q => q.all(`delete from wa_calls where at < now() - interval '2 days'`)) } },
}, async app => { app.addHook('preClose', stopWaiting); await app.register(routes) });
