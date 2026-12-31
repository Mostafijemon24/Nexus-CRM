import { register } from '../registry.ts';
import { tx } from '../db.ts';
import { SYS } from '../wphost/core.ts';
import { doors } from '../wphost/move.ts';
import { owner } from '../wphost/platform.ts';
import { hourly, look, round, sendCopies } from '../wphost/rounds.ts';
import { routes } from '../wphost/routes.ts';

register({
  // Left out of backups: a hosted website lives on its own server and has its own backups with files and database. Rows that came back from an old copy would point at a website that is gone or belongs to somebody else by now.
  skip: ['wh_sites', 'wh_hosts', 'wh_jobs', 'wh_backups', 'wh_days', 'wh_moves'],
  paths: [[/^wphost/, 'sites']], notices: { wp_site: 'A hosted WordPress website needs attention' },
  rounds: { 'websites': round, 'websites that answer': look, 'website backups': sendCopies }, hourly: { 'websites': hourly },
  open: ['wp-mail', 'wp-move'],
  hosts: async h => !!await tx(SYS, q => q.one('select 1 from wh_hosts h join wh_sites w on w.id = h.site_id join wh_servers s on s.id = w.server_id where h.host = $1 and h.ok and s.is_local', [h])),
}, async app => { await app.register(routes); await app.register(owner); await app.register(doors) });
