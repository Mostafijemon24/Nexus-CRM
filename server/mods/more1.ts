// Barcodes, exchange rates, link pages, click maps, Google Sheets, cards for phones, moving drawings.
import { register } from '../registry.ts';
import codes from '../more1/codes.ts';
import heat, { thin } from '../more1/heat.ts';
import rates, { rateRound } from '../more1/rates.ts';

register({
  parts: { 'Pages and forms': ['mz_links', 'mz_heat'] },
  links: { mz_links: { design_id: { to: 'designs', need: true } }, mz_heat: { design_id: { to: 'designs', need: true } } },
  paths: [[/^barcodes(\W|$)/, 'money'], [/^link-pages(\W|$)/, 'sites']],
  hourly: { 'more1-rates': rateRound, 'more1-heat': thin },
}, async app => { for (const f of [codes, rates, heat]) await f(app) });
