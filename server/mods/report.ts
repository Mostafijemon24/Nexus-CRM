// Reports, notifications, API, integrations, rules and other settings.
import { esc } from '../draw.ts';
import { prefsLink } from '../fill.ts';
import { register } from '../registry.ts';
import { t } from '../words.ts';
import api from '../report/api.ts';
import audit from '../report/audit.ts';
import data from '../report/data.ts';
import flows from '../report/flows.ts';
import hooks, { send } from '../report/hooks.ts';
import news_, { due, KINDS, limits, mails, news } from '../report/news.ts';
import own, { sendReports } from '../report/own.ts';
import rules, { clear } from '../report/rules.ts';
import start from '../report/start.ts';

register({
  parts: { Settings: ['rp_settings'], 'Contacts and notes': ['rp_touches', 'rp_consents', 'rp_wishes', 'rp_requests'], Reports: ['rp_reports', 'rp_audits'] },
  unique: { rp_reports: { code: 'code' }, rp_audits: { code: 'code' } },
  links: { rp_touches: { contact_id: { to: 'contacts', need: true } }, rp_consents: { contact_id: { to: 'contacts' } }, rp_wishes: { contact_id: { to: 'contacts', need: true } }, rp_requests: { contact_id: { to: 'contacts' } } },
  // News on its way, marks against doing things twice, choices of single logins, keys and secrets of other systems, and their logs.
  skip: ['rp_outbox', 'rp_once', 'rp_mine', 'rp_keys', 'rp_calls', 'rp_idem', 'rp_hooks', 'rp_sends'],
  notices: KINDS, open: ['prefs', 'report', 'audit'],
  rounds: { news, mails, due, limits, webhooks: send, reports: sendReports }, hourly: { rules: clear },
  cards: {
    origin: async (q, _at, id) => { const l = await q.all(`(select source, medium, campaign, class, page, at from rp_touches where contact_id = $1 order by at limit 1) union (select source, medium, campaign, class, page, at from rp_touches where contact_id = $1 order by at desc limit 1) order by at`, [id]); return l.length ? { title: 'Where this person came from', icon: 'map-pin', go: 'rep-attribution', rows: l.map((x: any) => ({ text: x.source || 'Direct visit', ...(x.source ? {} : { tr: true as const }), note: [x.campaign, x.page?.replace(/^https?:\/\//, '')].filter(Boolean).join(' · '), state: x.class === 'Direct' ? undefined : x.class })) } : null },
    consent: async (q, _at, id) => { const l = await q.all(`select distinct on (what) what, given, how, at from rp_consents where contact_id = $1 order by what, at desc`, [id]); return l.length ? { title: 'Consent', icon: 'shield-check', go: 'set-compliance', rows: l.map((x: any) => ({ text: ({ Email: 'Emails', SMS: 'Text messages', Calls: 'Calls', Form: 'Form' } as any)[x.what] || x.what, tr: true as const, note: new Date(x.at).toISOString().slice(0, 10), state: x.given ? 'Yes' : 'No' })) } : null },
  },
  portal: [{ id: 'prefs', title: 'Messages you get', icon: 'bell', show: async (_q, at, contact, o) => `<p>${esc(t(o.lang, 'Choose which messages you want from us.'))}</p><p><a class="btn" href="${esc(prefsLink(o.base, { agency_id: at.agency, account_id: at.account, contact_id: contact }))}">${esc(t(o.lang, 'Choose your messages'))}</a></p>` }],
}, async app => { for (const f of [data, own, audit, hooks, api, flows, news_, rules, start]) await app.register(f) });
