// Phone calls over Twilio: pause of the recording, hold, asking a colleague, answering machines, number pools, numbers of sources, bringing a number.
import { register } from '../registry.ts';
import { tx } from '../db.ts';
import { brokeCalls } from '../line/broke.ts';
import { callRoutes } from '../line/calls.ts';
import { poolRoutes } from '../line/pools.ts';
import { portRoutes, watchPorts } from '../line/ports.ts';
import { settingRoutes } from '../line/settings.ts';
import { sourceRoutes } from '../line/sources.ts';

register({
  parts: { Settings: ['line_settings', 'line_pools', 'line_sources', 'line_ports'], Conversations: ['line_log'] },
  // The state of a call that is running means nothing an hour later, and the counts are only for the limits of a day.
  skip: ['line_calls', 'line_use'],
  links: { line_settings: { hold_sound: { to: 'media_files' } }, line_log: { message_id: { to: 'messages', need: true } }, call_lists: { voicemail_sound: { to: 'media_files' } } },
  paths: [[/^line\//, 'phone']], notices: { line_port: 'A phone number on its way to Twilio' },
  rounds: { 'calls without money': () => brokeCalls() },
  hourly: { 'number-moves': watchPorts, 'line-tidy': () => tx({ scope: 'system' }, async q => { await q.all(`delete from line_calls where created_at < now() - interval '2 days'`); await q.all(`delete from line_use where day < current_date - 60`) }) },
}, async app => { for (const f of [callRoutes, settingRoutes, poolRoutes, sourceRoutes, portRoutes]) await f(app) });
