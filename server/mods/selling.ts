// Selling: sequences, goals, lead routing, approvals, playbooks, commissions. Calendar: services, rentals, meeting rooms, sync with Google and Microsoft.
import { register } from '../registry.ts';
import { approvals } from '../selling/approvals.ts';
import { commissions } from '../selling/commissions.ts';
import { goals, reached } from '../selling/goals.ts';
import { playbooks } from '../selling/playbooks.ts';
import { rentalCard, rentalPortal, rentals, rentalsPaid } from '../selling/rentals.ts';
import { rooms } from '../selling/rooms.ts';
import { passOn, routing } from '../selling/routing.ts';
import { sequenceCard, sequenceRound, sequences, sequenceStep } from '../selling/sequences.ts';
import { paidOrFree, services } from '../selling/services.ts';
import { sync, syncCalendars } from '../selling/sync.ts';

register({
  parts: {
    Selling: ['approval_rules', 'approvals', 'route_settings', 'route_rules', 'route_people', 'route_log', 'sequences', 'sequence_people', 'sequence_log', 'goals', 'playbooks', 'playbook_ticks', 'commission_rules', 'commission_statements', 'commission_lines'],
    'Services and rentals': ['rooms', 'services', 'room_bookings', 'service_bookings', 'rentals', 'rental_bookings'],
  },
  unique: { rentals: { slug: 'slug' }, rental_bookings: { code: 'code' } },
  links: {
    approvals: { contact_id: { to: 'contacts' } }, route_log: { contact_id: { to: 'contacts' } },
    sequence_people: { sequence_id: { to: 'sequences', need: true }, contact_id: { to: 'contacts', need: true } }, sequence_log: { sequence_id: { to: 'sequences', need: true }, person_id: { to: 'sequence_people', need: true }, message_id: { to: 'messages' } },
    playbooks: { pipeline_id: { to: 'pipelines' }, stage_id: { to: 'stages' } }, playbook_ticks: { playbook_id: { to: 'playbooks', need: true }, deal_id: { to: 'deals', need: true } },
    commission_rules: { pipeline_id: { to: 'pipelines', need: true }, product_id: { to: 'products', need: true } }, commission_lines: { statement_id: { to: 'commission_statements', need: true }, deal_id: { to: 'deals' }, payment_id: { to: 'payments' } },
    services: { room_id: { to: 'rooms' } }, room_bookings: { room_id: { to: 'rooms', need: true }, appointment_id: { to: 'appointments', need: true } },
    service_bookings: { appointment_id: { to: 'appointments', need: true }, contact_id: { to: 'contacts' }, room_id: { to: 'rooms' }, order_id: { to: 'orders' } }, rental_bookings: { rental_id: { to: 'rentals', need: true }, contact_id: { to: 'contacts' }, order_id: { to: 'orders' } },
  },
  named: ['sequences', 'services', 'rooms', 'playbooks'],
  // They come back by themselves from the calendar outside, once a person has connected it again.
  skip: ['outside_events', 'outside_links'],
  starts: ['rental_booked'], fits: { rental_booked: (n, d) => !n.rental || n.rental === d.rental }, about: { rental_booked: 'booking' },
  steps: { sequence: sequenceStep }, wrong: { sequence: n => n.sequence ? null : 'Choose a sequence' },
  rounds: { sequences: sequenceRound, routing: passOn, services: paidOrFree, rentals: rentalsPaid, sync: () => syncCalendars() }, hourly: { goals: reached },
  paths: [[/^(approvals|lead-routing|sequences|goals|goals-board|playbooks|deal-playbooks|commissions)(\/|\.|$)/, 'deals'], [/^(services|rentals|rental-bookings|rental-days|rooms|room-bookings|calendar-sync|outside-events)(\/|$)/, 'calendar']],
  open: ['meet', 'rent'], frames: /^\/(meet|rent)\//,
  notices: { approval: 'Approvals', lead: 'New contacts for you', goal: 'Goals that are reached', commission: 'Your commission', booking: 'Paid bookings with a problem', rental: 'Rentals', calendar: 'Your own calendar' },
  cards: { sequences: sequenceCard, rentals: rentalCard }, portal: [{ id: 'rentals', title: 'Rentals', icon: 'package-check', show: rentalPortal }],
}, async app => { for (const f of [approvals, routing, sequences, goals, playbooks, commissions, services, rentals, rooms, sync]) await f(app) });
