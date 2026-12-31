// Calls over WhatsApp through our own sound service: AI agents, passing on, holding, several people.
import { register } from '../registry.ts';
import routes from '../wavoice/routes.ts';

// Who was in a call only matters while it runs; the call itself is a message, with its recording and what was said.
register({ skip: ['wv_legs'] }, async app => { await app.register(routes) });
