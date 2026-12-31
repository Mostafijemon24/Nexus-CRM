// WhatsApp in the settings: connection, numbers, templates, forms, quality.
import { register } from '../registry.ts';
import metaApp from '../meta-wa/app.ts';
import connect from '../meta-wa/connect.ts';
import desk, { blockedCard } from '../meta-wa/desk.ts';
import { poll } from '../meta-wa/numbers.ts';

register({
  notices: { wa_quality: 'The quality of WhatsApp falls or a number is restricted', wa_account: 'News from Meta about the WhatsApp account' },
  // What Meta changed on the numbers. It cannot be true again after a restore, and Meta tells the present state itself.
  skip: ['wa_marks'],
  hourly: { whatsapp: poll },
  cards: { wa_blocked: blockedCard },
}, async app => { await app.register(metaApp); await app.register(connect); await app.register(desk) });
