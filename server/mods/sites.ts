// Websites: sites, funnels, surveys, quizzes, QR codes, visits, redirects, timers, brands, media, WordPress and the creator studio.
import { register } from '../registry.ts';
import { orders } from '../sites/blocks.ts';
import { brands } from '../sites/brands.ts';
import { funnels } from '../sites/funnels.ts';
import { media, tidyMedia } from '../sites/media.ts';
import { codes } from '../sites/qr.ts';
import { redirect, redirects } from '../sites/redirects.ts';
import { results } from '../sites/results.ts';
import { timers } from '../sites/timers.ts';
import { tidyVisits, visits } from '../sites/visits.ts';
import { ownSite, websites } from '../sites/web.ts';
import { wordpress } from '../sites/wordpress.ts';

register({
  first: { 'Pages and forms': ['media_folders'] }, parts: { 'Pages and forms': ['web_sites', 'web_pages', 'web_funnels', 'web_sales', 'web_templates', 'web_redirects', 'qr_codes', 'qr_scans', 'media_files', 'brands', 'timers', 'timer_starts', 'creations'] },
  unique: { web_sites: { slug: 'slug' }, qr_codes: { code: 'code' } },
  links: { assets: { folder_id: { to: 'media_folders' } }, media_files: { folder_id: { to: 'media_folders' } }, web_sites: { domain_id: { to: 'page_domains' } }, web_pages: { site_id: { to: 'web_sites', need: true }, design_id: { to: 'designs', need: true } }, web_funnels: { design_id: { to: 'designs', need: true } }, web_sales: { design_id: { to: 'designs', need: true }, order_id: { to: 'orders', need: true } }, qr_scans: { qr_id: { to: 'qr_codes', need: true } }, timer_starts: { timer_id: { to: 'timers', need: true }, contact_id: { to: 'contacts', need: true } } },
  named: ['media_files', 'timers', 'web_sites'], inside: ['style'],
  // Visits are counters without names. They are large, and old ones are thrown away after 400 days anyway.
  skip: ['web_visits'],
  paths: [[/^web\//, 'sites']], open: ['site', 'q', 'timer', 'media'], hourly: { 'visits': tidyVisits, 'media': tidyMedia },
  early: redirect,
  before: async (r, p, at, path) => await redirect(r, p, at, path) || await ownSite(r, p, at, path),
}, async app => { for (const f of [websites, funnels, results, codes, visits, redirects, media, brands, timers, orders, wordpress]) await app.register(f) });
