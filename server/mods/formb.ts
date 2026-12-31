// Forms: rules, answers, unfinished answers, files in and out.
import { tx, type Scope } from '../db.ts';
import { answerRoutes } from '../formb/answers.ts';
import { entryPage } from '../formb/after.ts';
import { partRoutes } from '../formb/parts.ts';
import { ioRoutes } from '../formb/io.ts';
import { register } from '../registry.ts';

const SYS: Scope = { scope: 'system' };
register({
  // Unfinished answers live for 30 days at most and belong to people who have not sent anything yet, and visits are only counters: neither is worth a backup.
  skip: ['form_parts', 'form_visits'],
  pdfs: { entry: entryPage },
  hourly: { forms: () => tx(SYS, async q => { await q.all('delete from form_parts where expires_at < now()'); await q.all(`delete from form_visits where at < now() - interval '100 days'`) }) },
}, async app => { for (const f of [answerRoutes, partRoutes, ioRoutes]) await app.register(f) });
