// Rules and access: calling and texting laws, health data, privacy requests, single sign-on and passkeys.
import { register } from '../registry.ts';
import hipaa, { hipaaNews } from '../law/hipaa-api.ts';
import privacy, { privacyNews } from '../law/privacy.ts';
import sso from '../law/sso-api.ts';
import passkeys from '../law/passkeys.ts';
import scim from '../law/scim.ts';
import tele, { teleNews } from '../law/tele-api.ts';

register({
  parts: { Settings: ['lw_set', 'lw_regs', 'lw_lists', 'lw_numbers', 'lw_purposes', 'lw_checks', 'lw_reviews', 'lw_incidents', 'lw_processing'], 'Contacts and notes': ['lw_private', 'lw_emergencies'] },
  // The log of looks must never be changed, agreements belong to agencies too, and logins are never in a backup.
  skip: ['lw_views', 'lw_kept', 'lw_seals', 'lw_proofs', 'lw_log', 'lw_baa', 'lw_sso', 'lw_domains'],
  links: { lw_purposes: { workflow_id: { to: 'workflows', need: true } }, lw_numbers: { list_id: { to: 'lw_lists', need: true } }, lw_private: { contact_id: { to: 'contacts', need: true } }, lw_emergencies: { contact_id: { to: 'contacts' } } }, unique: { lw_set: { code: 'code' } },
  notices: { law: 'Rules, agreements and deadlines' }, hourly: { law_tele: teleNews, law_hipaa: hipaaNews, law_privacy: privacyNews }, open: ['privacy'], keep: ['rp_requests', 'lw_incidents', 'lw_emergencies', 'lw_reviews'],
}, async app => { for (const f of [tele, hipaa, privacy, sso, scim, passkeys]) await app.register(f) });
