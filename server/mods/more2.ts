// Support access, groups in video meetings, tours on websites, the browser extension, and services with a key of one's own.
import { register } from '../registry.ts';
import support, { visitRound } from '../more2/support.ts';
import outside, { callerCard, domainRound, mailCard, mailRound, watchRound } from '../more2/outside.ts';
import listen from '../more2/listen.ts';
import ext from '../more2/ext.ts';
import tours, { tourRound } from '../more2/tours.ts';

register({
  parts: { 'Pages and forms': ['m2_tours'], 'Marketing': ['m2_watch', 'm2_finds'], 'Letters, callers and domains': ['m2_set', 'm2_mail', 'm2_facts', 'm2_callers', 'm2_domains'] },
  links: { m2_tours: { site_id: { to: 'sites', need: true } }, m2_finds: { watch_id: { to: 'm2_watch', need: true } }, m2_mail: { contact_id: { to: 'contacts', need: true } }, m2_facts: { company_id: { to: 'companies', need: true } } },
  // What was sent and paid stays as it is. A restore never sends it again.
  keep: ['m2_mail', 'm2_domains'], cards: { m2_mail: mailCard, m2_caller: callerCard }, named: ['m2_tours'], inside: ['doc'],
  notices: { support_visit: 'Your agency opened a login of your team', m2_domain: 'Domains that you bought', m2_brand: 'News about names that you watch' },
  // Visits belong to logins, and the log of them must not be changed by a restore. A permission is given for a time.
  skip: ['m2_visits', 'm2_steps', 'm2_support', /* Counters and places that live for minutes */ 'm2_tour_counts', 'm2_picks', /* Codes for ten minutes */ 'm2_ext_codes'],
  rounds: { 'more2-visits': visitRound, 'more2-mail': mailRound, 'more2-domains': domainRound, 'more2-watch': watchRound }, hourly: { 'more2-tours': tourRound },
}, async app => { for (const f of [support, tours, ext, outside, listen]) await f(app) });
