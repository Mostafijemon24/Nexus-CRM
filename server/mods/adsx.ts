// More ad networks, results sent back to them, audiences, directories, and messages on TikTok.
import { register } from '../registry.ts';
import '../adsx/net.ts';
import ads from '../adsx/ads.ts';
import audiences, { syncAudiences } from '../adsx/audiences.ts';
import leads, { pollLinkedIn } from '../adsx/leads.ts';
import places, { readPlaces } from '../adsx/places.ts';
import results, { askGoogle, sendResults } from '../adsx/results.ts';
import tiktok, { tiktokHook } from '../adsx/tiktok.ts';
import { before, came, setOfAds } from '../adsx/who.ts';
import { send } from '../meta/flows.ts';

const P = { contact_id: { to: 'contacts', need: true as const } }, NAME: Record<string, string> = { google: 'Google', meta: 'Meta', linkedin: 'LinkedIn', tiktok: 'TikTok', microsoft: 'Microsoft' };
register({
  parts: { Marketing: ['ax_settings', 'ax_people', 'ax_clicks', 'ax_rules', 'ax_sends', 'ax_audiences', 'ax_members'], Reputation: ['ax_places'] },
  links: { ax_people: P, ax_clicks: P, ax_rules: { stage_id: { to: 'stages' } }, ax_sends: { rule_id: { to: 'ax_rules' }, contact_id: { to: 'contacts' } }, ax_members: { audience_id: { to: 'ax_audiences', need: true }, contact_id: { to: 'contacts' } } },
  // What was reported must never be reported again.
  keep: ['ax_sends'],
  notices: { ax_failed: 'Results that an ad network did not take' },
  rounds: { axresults: sendResults, axaudiences: syncAudiences, axleads: pollLinkedIn }, hourly: { axgoogle: askGoogle, axplaces: readPlaces },
  paths: [[/^tiktok-inbox/, 'inbox']],
  steps: { ax_tiktok: c => send(c, 'TikTok') }, wrong: { ax_tiktok: n => String(n.text || '').trim() ? null : 'Write a message' },
  before: (r, p, at) => before(r, p, at), came,
  cards: { ax: async (q, _at, contact) => {
    const s = await setOfAds(q); if (!s.share) return null; const m = await q.one('select may from ax_people where contact_id = $1', [contact]), l = await q.all('select net, target_name, status, at from ax_sends where contact_id = $1 order by created_at desc limit 3', [contact]), yes = m ? m.may : s.share === 'all' || !!(s.yes_tag && await q.one('select 1 from contacts where id = $1 and $2 = any(tags)', [contact, s.yes_tag]));
    return { title: 'Ad networks', icon: 'target', go: 'ax-person/' + contact, rows: [{ text: yes ? 'May be passed on to ad networks' : 'Is not passed on to ad networks', tr: true }, ...l.map((x: any) => ({ text: `${NAME[x.net]}: ${x.target_name}`, state: x.status }))] };
  } },
}, async app => { await app.register(ads); await app.register(leads); await app.register(results); await app.register(audiences); await app.register(places); await app.register(tiktok); await app.register(tiktokHook) });
