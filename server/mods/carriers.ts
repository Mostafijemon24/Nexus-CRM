import { register } from '../registry.ts';
import '../carriers/telnyx.ts';
import '../carriers/plivo.ts';
import '../carriers/vonage.ts';
import hooks, { callCosts, tidy } from '../carriers/hooks.ts';
import { agencyServices, carrierRoutes } from '../carriers/routes.ts';

agencyServices();
// Names of people at a phone company belong to its login, and logins are never in a backup. The other two only hold what happens during a call.
register({ skip: ['ca_people', 'ca_calls', 'ca_notes'], rounds: { 'prices of calls': () => callCosts() }, hourly: { 'phone companies': tidy } }, async app => { await app.register(hooks); await carrierRoutes(app) });
