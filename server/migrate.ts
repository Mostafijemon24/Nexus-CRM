// Applies the files in db/ once each, in order, and makes sure the limited role exists.
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { config } from './config.ts';

export async function migrate(log = console.log) {
  if (!config.adminUrl) throw new Error('DATABASE_ADMIN_URL is not set');
  const c = new pg.Client({ connectionString: config.adminUrl }); await c.connect();
  try {
    await c.query('select pg_advisory_lock(7421)');
    const pass = decodeURIComponent(new URL(config.appUrl).password);
    const exists = (await c.query(`select 1 from pg_roles where rolname = 'nexus_app'`)).rowCount;
    await c.query(`${exists ? 'alter' : 'create'} role nexus_app login nosuperuser nobypassrls nocreatedb nocreaterole password ${c.escapeLiteral(pass)}`);
    await c.query('create table if not exists migrations (name text primary key, at timestamptz not null default now())');
    const dir = new URL('../db/', import.meta.url), done = new Set((await c.query('select name from migrations')).rows.map(r => r.name));
    for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      await c.query('begin');
      try { await c.query(readFileSync(new URL(f, dir), 'utf8')); await c.query('insert into migrations (name) values ($1)', [f]); await c.query('commit') }
      catch (e) { await c.query('rollback'); throw new Error(`${f}: ${(e as Error).message}`) }
      log('applied ' + f);
    }
  } finally { await c.end() }
}
if (import.meta.main ?? process.argv[1]?.endsWith('migrate.ts')) await migrate();
