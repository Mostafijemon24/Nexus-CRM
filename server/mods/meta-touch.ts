// WhatsApp, Messenger and Instagram in reviews, surveys, payments, the API and the website chat.
import touch, { touchClean, touchRound } from '../meta/touch.ts';
import { register } from '../registry.ts';
register({
  parts: { 'WhatsApp notices': ['mt_uses'] }, links: { mt_uses: { template_id: { to: 'wa_templates' } } },
  skip: ['mt_notices'], // what became of each notice in the last days; the messages themselves are in the backup
  rounds: { mt_notices: touchRound }, hourly: { mt_notices: touchClean },
}, touch);
