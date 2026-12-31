// WhatsApp, Messenger and Instagram in campaigns, automations, sequences and bulk work.
import { register } from '../registry.ts';
import { fits, jobsTidy, metaJobs, steps, wrong } from '../meta/flows.ts';

register({
  // Work that is handed to Meta takes seconds and belongs to one person on their way.
  skip: ['meta_jobs'], links: { campaigns: { template_b: { to: 'wa_templates' } } },
  // Automations, campaigns and sequences name templates and forms inside their settings.
  named: ['wa_templates', 'wa_flows', 'lead_forms'], inside: ['steps'],
  steps, wrong, fits, rounds: { 'work at Meta': metaJobs }, hourly: { 'work at Meta': jobsTidy },
});
