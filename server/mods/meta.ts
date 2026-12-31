// WhatsApp, Messenger, Instagram: what the rest of the program has to know about them.
import { tx } from '../db.ts';
import { register } from '../registry.ts';
import hooks from '../meta/hooks.ts';
import { newsRound } from '../meta/in.ts';

register({
  parts: { Conversations: ['net_people', 'post_comments', 'leads', 'lead_forms'], Settings: ['wa_numbers', 'wa_templates', 'wa_flows'] },
  // News is worked off within seconds and means nothing later.
  skip: ['meta_news'],
  links: {
    net_people: { contact_id: { to: 'contacts', need: true } }, wa_numbers: { channel_id: { to: 'channels', need: true } }, wa_templates: { asset_id: { to: 'assets' } }, wa_flows: { form_id: { to: 'forms' } }, post_comments: { contact_id: { to: 'contacts' } },
    leads: { form_id: { to: 'lead_forms' }, contact_id: { to: 'contacts' } }, campaigns: { template_id: { to: 'wa_templates' } },
  },
  starts: ['meta_ad', 'meta_tap', 'comment', 'lead_form'],
  about: { meta_ad: 'ad', meta_tap: 'message', comment: 'comment', lead_form: 'form' },
  fits: {
    meta_ad: (n, d) => (!n.channel || n.channel === d.channel) && (!n.words || String(`${d.ad || ''} ${d.title || ''} ${d.ref || ''}`).toLowerCase().includes(String(n.words).toLowerCase())),
    meta_tap: (n, d) => (!n.channel || n.channel === d.channel) && (!n.words || [d.tap, d.title].some(x => String(x || '').toLowerCase() === String(n.words).trim().toLowerCase())),
    comment: (n, d) => (!n.channel || n.channel === d.channel) && (!n.post || String(d.post || '').includes(String(n.post))) && (!n.words || String(n.words).split(',').some(w => w.trim() && String(d.text || '').toLowerCase().includes(w.trim().toLowerCase()))),
    lead_form: (n, d) => !n.form || n.form === d.form || n.form === d.form_ext,
  },
  rounds: { meta: newsRound },
  hourly: { meta: async () => { await tx({ scope: 'system' }, q => q.all(`delete from meta_news where at < now() - interval '3 days'`)) } },
}, async app => { await app.register(hooks) });
