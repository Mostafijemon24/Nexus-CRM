// What CRMs usually have beside the big parts: waiting in line, results of calls, blocked callers.
import { register } from '../registry.ts';
import { tx } from '../db.ts';
import { callMore } from '../gaps/calls.ts';

register({
  parts: { Settings: ['gp_settings', 'gp_blocked'] },
  // A line of callers means nothing the next day; its numbers are kept for the day only.
  skip: ['gp_waiting'],
  paths: [[/^(calls-live|call-extras|blocked-numbers)(\W|$)/, 'phone']],
  notices: { call_back: 'Somebody wants to be called back' },
  hourly: { 'line-over': () => tx({ scope: 'system' }, async q => { await q.all(`delete from gp_waiting where since < now() - interval '35 days'`) }) },
}, async app => { for (const f of [callMore]) await f(app) });
