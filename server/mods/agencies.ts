// Agency and platform level: winning clients, templates, training, partners, reports, phone and email of the agency, contracts, health of the server, limits.
import { register } from '../registry.ts';
import agencyRoutes from '../agencies/agency.ts';
import win from '../agencies/win.ts';
import reports, { digest, monthly } from '../agencies/reports.ts';
import partners, { settle } from '../agencies/partners.ts';
import comms from '../agencies/comms.ts';
import law, { retention } from '../agencies/law.ts';
import platform, { checkHosts, reserved } from '../agencies/platform.ts';
import { watch } from '../agencies/guard.ts';
import { beat, check, flush, lookUp, tidyHealth, watchWorker } from '../agencies/health.ts';

let last = 0;
register({
  // They belong to the agency and not to the data of a client: which apps it may use, the list of new clients, partners, reports and pauses.
  skip: ['agency_apps', 'ag_prospects', 'partner_refs', 'client_reports', 'client_report_runs', 'a2p_checks', 'send_stops'],
  notices: { paused: 'Messages and calls are paused' },
  rounds: { health: async () => { await beat('worker'); if (Date.now() - last < 55_000) return; last = Date.now(); await check('worker') } },
  hourly: { 'client reports': () => monthly(), 'weekly health': () => digest(), partners: () => settle(), 'sending watch': watch, retention, addresses: checkHosts, updates: () => lookUp(), 'health tidy': tidyHealth },
}, async app => {
  for (const f of [agencyRoutes, win, reports, partners, comms, law, platform]) await f(app);
  // The web program writes down how fast it answers, and looks after the background program.
  let t: NodeJS.Timeout | null = null; const round = () => { for (const f of [flush, watchWorker, reserved]) f().catch(e => console.error('health:', (e as Error).message)) };
  app.addHook('onListen', async () => { await reserved().catch(() => {}); void flush().catch(() => {}); t = setInterval(round, 60_000); t.unref() }); app.addHook('onClose', async () => { if (t) clearInterval(t) });
});
