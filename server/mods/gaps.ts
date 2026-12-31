// What CRMs usually have beside the big parts: waiting in line, results of calls, blocked callers.
import { register } from '../registry.ts';
import { tx } from '../db.ts';
import { callMore } from '../gaps/calls.ts';
import { workCards, workRound, workRoutes } from '../gaps/work.ts';

register({
  parts: { Settings: ['gp_settings', 'gp_blocked'], 'Equipment, purchases and contracts': ['gp_assets', 'gp_suppliers', 'gp_orders', 'gp_contracts'] },
  links: { gp_assets: { contact_id: { to: 'contacts', need: true } }, gp_orders: { supplier_id: { to: 'gp_suppliers' } }, gp_contracts: { contact_id: { to: 'contacts' }, document_id: { to: 'documents' } } },
  inside: ['lines'],
  cards: workCards,
  starts: ['asset_due', 'contract_ends'],
  fits: { asset_due: (n, d) => !n.why || n.why === d.why, contract_ends: (n, d) => !n.how || (n.how === 'renews') === !!d.renews },
  about: { asset_due: 'asset', contract_ends: 'contract' },
  // A line of callers means nothing the next day; its numbers are kept for the day only.
  skip: ['gp_waiting'],
  paths: [[/^(calls-live|call-extras|blocked-numbers)(\W|$)/, 'phone'], [/^equipment(\W|$)/, 'care'], [/^(purchases|suppliers|contracts)(\W|$)/, 'money']],
  notices: { call_back: 'Somebody wants to be called back', asset_due: 'Equipment is due for service', contract_ends: 'A contract ends soon' },
  hourly: { 'gaps-work': workRound, 'line-over': () => tx({ scope: 'system' }, async q => { await q.all(`delete from gp_waiting where since < now() - interval '35 days'`) }) },
}, async app => { for (const f of [callMore, workRoutes]) await f(app) });
