// Barcodes, exchange rates, link pages, click maps, Google Sheets, cards for phones, moving drawings.
import { register } from '../registry.ts';
import codes from '../more1/codes.ts';

register({
  paths: [[/^barcodes(\W|$)/, 'money']],
}, async app => { for (const f of [codes]) await f(app) });
