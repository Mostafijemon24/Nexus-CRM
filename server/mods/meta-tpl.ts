// WhatsApp templates and WhatsApp forms.
import { register } from '../registry.ts';
import { hourly, syncTemplates, templateRoutes } from '../meta/templates.ts';
import { formCard, formRoutes, syncForms } from '../meta/forms.ts';

register({
  parts: { Conversations: ['wa_answers'] },
  links: { wa_answers: { flow_id: { to: 'wa_flows' }, contact_id: { to: 'contacts', need: true }, message_id: { to: 'messages' } } },
  // Buttons of templates name our own forms, automations and campaigns name both.
  named: ['wa_templates', 'wa_flows'], inside: ['parts'],
  starts: ['wa_form'], about: { wa_form: 'answer' }, fits: { wa_form: (n, d) => !n.form || n.form === d.form },
  notices: { wa_template: 'WhatsApp templates', wa_form: 'Filled in WhatsApp forms' },
  cards: { wa_forms: formCard },
  hourly: { 'whatsapp templates': hourly(syncTemplates), 'whatsapp forms': hourly(syncForms) },
}, async app => { await app.register(templateRoutes); await app.register(formRoutes) });
