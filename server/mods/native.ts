// Cards held to a phone or a reader, phones that ring while the app is closed, and the programs for computers.
import { register } from '../registry.ts';
import { desktopRoutes, tidyDesk } from '../native/desktop.ts';
import { terminalRoutes } from '../native/terminal.ts';

register({
  parts: { Payments: ['nt_terminal'] },
  // Readers, phones and keys belong to a login at Stripe or Twilio and to a device. After a restore they are connected again.
  skip: ['nt_readers', 'nt_rings', 'nt_push'],
  hourly: { desktop: tidyDesk },
}, async app => { await terminalRoutes(app); await desktopRoutes(app) });
