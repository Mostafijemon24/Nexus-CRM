// Protection against bots, guessing and floods. The front door itself is hooked in at the top of server/app.ts.
import { register } from '../registry.ts';
import { shieldRoutes, tidy } from '../shield/routes.ts';

register({
  // Held back advertising of the last 30 days. It holds what strangers sent and nobody accepted, so it does not belong into a backup.
  skip: ['shield_spam'], hourly: { shield: tidy },
}, async app => { await app.register(shieldRoutes) });
