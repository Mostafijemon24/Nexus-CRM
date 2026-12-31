// Barcodes, exchange rates, link pages, click maps, Google Sheets, cards for phones, moving drawings.
import { register } from '../registry.ts';
import codes from '../more1/codes.ts';
import rates, { rateRound } from '../more1/rates.ts';

register({
  paths: [[/^barcodes(\W|$)/, 'money']],
  hourly: { 'more1-rates': rateRound },
}, async app => { for (const f of [codes, rates]) await f(app) });
