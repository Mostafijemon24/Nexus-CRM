import { register } from '../registry.ts';
import person from '../profile/person.ts';
import biz from '../profile/biz.ts';
import agency from '../profile/agency.ts';

// Only the address and the choice of parts are a table of the account. What stands on the page is in the business profile, which every backup holds anyway.
// People and agency pictures (pf_people, pf_pics) do not belong to an account: they are in the backup of the agency, see server/backup/engine.ts.
register({ parts: { 'Public profile': ['pf_pages'] }, unique: { pf_pages: { slug: 'slug' } }, open: ['biz', 'card', 'pf'] }, async app => { await person(app); await biz(app); await agency(app) });
