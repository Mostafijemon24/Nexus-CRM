// People: companies, duplicates, bulk work, own record types, website visitors, tags, scores, group chat, tracked links.
import { register } from '../registry.ts';
import { isId } from '../http.ts';

import * as objects from '../people/objects.ts';
import * as manual from '../people/manual.ts';
import * as visitors from '../people/visitors.ts';
import * as twins from '../people/twins.ts';
import bulk, { bulkRound, bulkTidy } from '../people/bulk.ts';
import chat from '../people/chat.ts';
import companies from '../people/companies.ts';
import links from '../people/links.ts';
import lists, { quietScores, scoreCard } from '../people/lists.ts';
import moving from '../people/moving.ts';
import { merge } from '../fill.ts';

const contact = { contact_id: { to: 'contacts' } } as const, words = (s: unknown) => String(s ?? '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
const said = (status: string, text: string) => ({ log: { status, text } });
register({
  first: { Companies: ['companies'] },
  parts: {
    Companies: ['company_notes'], 'Merged contacts': ['not_same', 'merges'], 'Website visitors': ['visitors', 'visits'], 'Bulk actions': ['bulk_jobs', 'bulk_items', 'outside_ids'], 'Record types': ['objects', 'records', 'record_links'],
    'People settings': ['people_settings', 'custom_values', 'tags', 'data_rules', 'score_rules', 'score_log'], 'Tracked links': ['trigger_links', 'link_clicks'], 'Manual actions': ['manual_actions'], 'Team chat': ['chat_rooms', 'room_people', 'room_messages', 'room_files'],
  },
  skip: ['bulk_files'], // files of exports: made again with one click, and gone after a week anyway
  unique: { trigger_links: { code: 'code' } },
  links: {
    contacts: { company_id: { to: 'companies' } }, company_notes: { company_id: { to: 'companies', need: true } }, not_same: { a_id: { to: 'contacts', need: true }, b_id: { to: 'contacts', need: true } }, merges: contact, visitors: contact, visits: { visitor_id: { to: 'visitors', need: true } },
    bulk_items: { job_id: { to: 'bulk_jobs', need: true }, ...contact }, records: { object_id: { to: 'objects', need: true } }, record_links: { record_id: { to: 'records', need: true }, contact_id: { to: 'contacts', need: true }, company_id: { to: 'companies', need: true }, deal_id: { to: 'deals', need: true } },
    data_rules: { stage_id: { to: 'stages', need: true } }, score_log: { contact_id: { to: 'contacts', need: true }, rule_id: { to: 'score_rules' } }, link_clicks: { link_id: { to: 'trigger_links', need: true }, ...contact }, manual_actions: { contact_id: { to: 'contacts', need: true }, workflow_id: { to: 'workflows' } },
    room_people: { room_id: { to: 'chat_rooms', need: true } }, room_messages: { room_id: { to: 'chat_rooms', need: true } }, room_files: { message_id: { to: 'room_messages', need: true } },
  },
  named: ['trigger_links', 'objects', 'score_rules', 'companies'], inside: ['gone', 'was', 'moved', 'dropped', 'item', 'state'], ids: ['here', 'run_id', 'what'],
  starts: ['link', 'page', 'score', 'merged'], about: {},
  fits: {
    link: (n, d) => !n.link || n.link === d.link, page: (n, d) => { const w = words(n.words); return !w.length || w.some(x => String(d.url || '').toLowerCase().includes(x)) },
    // Only the moment in which the score goes over the line, not every change after it.
    score: (n, d) => { const x = Number(n.n) || 0; return n.side === 'below' ? d.score < x && d.from >= x : n.side === 'any' || d.score >= x && d.from < x },
  },
  steps: {
    manual: manual.step,
    async score({ q, at, r, n }) { const p = Math.round(Number(n.points) || 0); if (!p) return said('Skipped', 'No points were entered'); const s = (await q.one('select add_score($1, $2, $3, $4, $5) as s', [at.agency, at.account, r.contact_id, n.way === 'less' ? -Math.abs(p) : p, 'step']))!.s; return said('Done', `Lead score: ${s}`) },
    async record({ q, at, r, n, v }) { const o = isId(n.object) && await q.one('select * from objects where id = $1 and is_on', [n.object]); if (!o) return said('Skipped', 'This record type is gone'); const name = merge(n.called || '{{name}}', await v()).trim().slice(0, 200); if (!name) return said('Skipped', 'The record would have no name'); try { await objects.record(q, at, o, name, {}, null, o.links.includes('contact') ? { contact: r.contact_id } : {}) } catch (e: any) { if (!(e.status >= 400)) throw e; return said('Skipped', 'This record type has fields that must be filled in') } return said('Done', `New record in ${o.name}: ${name}`) },
    async value({ q, n, v }) { const x = await q.one('update custom_values set value = $2, updated_at = now() where key = $1 returning name', [String(n.key || ''), merge(n.value || '', await v()).trim().slice(0, 5000)]); return x ? said('Done', `Changed ${x.name}`) : said('Skipped', 'This custom value is gone') },
  },
  wrong: { score: n => Math.round(Number(n.points) || 0) ? null : 'Enter how many points', record: n => isId(n.object) ? null : 'Choose a record type', value: n => n.key ? null : 'Choose a custom value', manual: n => (n.kind === 'SMS' || n.kind === 'WhatsApp') && !String(n.text || '').trim() ? 'Write a message first' : null },
  rounds: { 'bulk work': bulkRound }, hourly: { 'lead scores': quietScores, 'website visitors': visitors.forget, duplicates: twins.autoMerge, 'old bulk work': bulkTidy },
  open: ['l'], notices: { chat: 'Mentions and direct messages of the team', manual: 'A manual action is waiting for you', bulk: 'Bulk actions and imports are finished' },
  cards: { score: scoreCard, records: objects.card, manual: manual.card, visitor: visitors.card },
}, async app => { for (const x of [companies, twins.default, visitors.default, bulk, objects.default, lists, links, manual.default, chat, moving]) await app.register(x) });
