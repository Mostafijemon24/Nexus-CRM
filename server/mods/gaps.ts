// What CRMs usually have beside the big parts: waiting in line, results of calls, blocked callers.
import { register } from '../registry.ts';
import { tx } from '../db.ts';
import { callMore } from '../gaps/calls.ts';
import { deskRound, deskRoutes } from '../gaps/desk.ts';
import { meetCards, meetRoutes } from '../gaps/meet.ts';
import { moreRoutes, partRound, taskRound } from '../gaps/more.ts';
import { workCards, workRound, workRoutes } from '../gaps/work.ts';

register({
  parts: { Settings: ['gp_settings', 'gp_blocked', 'gp_views', 'gp_follow'], Installments: ['gp_parts'], 'Waiting list': ['gp_wait'], 'Equipment, purchases and contracts': ['gp_assets', 'gp_suppliers', 'gp_orders', 'gp_contracts'], 'Time polls, single links and customer pages': ['gp_polls', 'gp_votes', 'gp_once', 'gp_rooms', 'gp_looks'] },
  links: { tasks: { after_id: { to: 'tasks' } }, gp_wait: { calendar_id: { to: 'calendars', need: true }, contact_id: { to: 'contacts', need: true } }, gp_parts: { invoice_id: { to: 'invoices', need: true } }, gp_follow: { contact_id: { to: 'contacts', need: true } }, gp_assets: { contact_id: { to: 'contacts', need: true } }, gp_orders: { supplier_id: { to: 'gp_suppliers' } }, gp_contracts: { contact_id: { to: 'contacts' }, document_id: { to: 'documents' } }, gp_polls: { appointment_id: { to: 'appointments' } }, gp_votes: { poll_id: { to: 'gp_polls', need: true } }, gp_once: { calendar_id: { to: 'calendars', need: true }, contact_id: { to: 'contacts', need: true }, appointment_id: { to: 'appointments' } }, gp_rooms: { contact_id: { to: 'contacts', need: true } }, gp_looks: { room_id: { to: 'gp_rooms', need: true } } },
  inside: ['lines'],
  open: ['poll', 'once', 'with', 'check-in', 'waiting'], cards: { ...workCards, ...meetCards },
  starts: ['asset_due', 'contract_ends', 'arrived'],
  fits: { asset_due: (n, d) => !n.why || n.why === d.why, contract_ends: (n, d) => !n.how || (n.how === 'renews') === !!d.renews },
  about: { arrived: 'appointment', asset_due: 'asset', contract_ends: 'contract' },
  // A line of callers means nothing the next day; its numbers are kept for the day only. A time that became free is offered within hours.
  skip: ['gp_waiting', 'gp_free', 'gp_begin'],
  paths: [[/^(calls-live|call-extras|blocked-numbers)(\W|$)/, 'phone'], [/^(time-polls|once-links|front-desk|waiting-list)(\W|$)/, 'calendar'], [/^equipment(\W|$)/, 'care'], [/^(purchases|suppliers|contracts)(\W|$)/, 'money']],
  notices: { task_free: 'A task can begin', arrived: 'Somebody is here for a visit', call_back: 'Somebody wants to be called back', asset_due: 'Equipment is due for service', contract_ends: 'A contract ends soon', time_poll: 'Answers to your time polls', page_seen: 'Customers open their page' },
  rounds: { 'gaps-desk': deskRound, 'gaps-tasks': taskRound }, hourly: { 'gaps-work': workRound, 'gaps-parts': partRound, 'line-over': () => tx({ scope: 'system' }, async q => { await q.all(`delete from gp_waiting where since < now() - interval '35 days'`) }) },
}, async app => { for (const f of [callMore, workRoutes, meetRoutes, moreRoutes, deskRoutes]) await f(app) });
