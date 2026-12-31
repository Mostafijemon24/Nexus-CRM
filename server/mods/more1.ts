// Barcodes, exchange rates, link pages, click maps, Google Sheets, cards for phones, moving drawings.
import { register } from '../registry.ts';
import codes from '../more1/codes.ts';
import heat, { thin } from '../more1/heat.ts';
import rates, { rateRound } from '../more1/rates.ts';
import wallet, { walletRound } from '../more1/wallet.ts';
import sheets, { sheetRound, sheetTidy, steps, wrong } from '../more1/sheets.ts';

register({
  starts: ['sheet_row'], steps, wrong, rounds: { 'more1-sheets': sheetRound, 'more1-wallet': walletRound },
  parts: { 'Pages and forms': ['mz_links', 'mz_heat', 'mz_sheet_forms'], 'Memberships': ['mz_wallet_look'] },
  links: { mz_links: { design_id: { to: 'designs', need: true } }, mz_heat: { design_id: { to: 'designs', need: true } }, mz_sheet_forms: { form_id: { to: 'forms' }, design_id: { to: 'designs' } } },
  // Work that is under way: in a copy it would be done a second time.
  skip: ['mz_sheet_jobs', 'mz_sheet_watch', 'mz_sheet_sent',
    // Certificates and keys stay out of copies. Cards on phones belong to the records of this place; a copy would answer for them twice.
    'mz_wallets', 'mz_passes', 'mz_pass_phones',
    // Exchange rates belong to the agency and can be fetched again.
    'mz_rate_set', 'mz_rates'],
  paths: [[/^barcodes(\W|$)/, 'money'], [/^phone-wallet(\W|$)/, 'marketing'], [/^(link-pages|sheets)(\W|$)/, 'sites']],
  hourly: { 'more1-rates': rateRound, 'more1-heat': thin, 'more1-sheets': sheetTidy },
}, async app => { for (const f of [codes, rates, heat, sheets, wallet]) await f(app) });
