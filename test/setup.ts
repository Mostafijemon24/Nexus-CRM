// Starts from an empty database each time. Needs TEST_ADMIN_URL, a PostgreSQL user that may create databases.
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const admin = process.env.TEST_ADMIN_URL || 'postgres://nexus:devpass@127.0.0.1:5432/postgres', u = new URL(admin), db = 'nexus_test_' + randomBytes(4).toString('hex');
const c = new pg.Client({ connectionString: admin }); await c.connect(); await c.query(`create database ${db}`); await c.end();
u.pathname = '/' + db; const app = new URL(u); app.username = 'nexus_app'; app.password = 'apppass';
Object.assign(process.env, { NODE_ENV: 'test', BASE_DOMAIN: 'crm.test', DATABASE_ADMIN_URL: u.href, DATABASE_URL: app.href, MASTER_KEY: randomBytes(32).toString('base64'), SETUP_CODE: 'setup-code-1', DATA_DIR: mkdtempSync(join(tmpdir(), 'nexus-test-')), INTERNAL_KEY: 'internal', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret' });
// Test files run at the same time and share one database role, so they take turns here.
const turn = new pg.Client({ connectionString: admin }); await turn.connect(); await turn.query('select pg_advisory_lock(7499)');
export const { migrate } = await import('../server/migrate.ts'); await migrate(() => {}); await turn.end();
export const { build } = await import('../server/app.ts'); export const server = await build();
export const { pool, tx } = await import('../server/db.ts');
export const done = async () => { await server.close(); await pool.end(); const c = new pg.Client({ connectionString: admin }); await c.connect(); await c.query(`drop database ${db} with (force)`); await c.end() };
let ip = 1;
/** A browser of one person at one address. */
export function browser(host: string) {
  let cookie = ''; const addr = `10.0.${ip >> 8}.${ip++ & 255}`;
  const go = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await server.inject({ method: method as any, url, remoteAddress: addr, headers: { host, origin: 'https://' + host, 'x-nexus': '1', cookie, ...headers }, ...(body === undefined ? {} : { payload: body as any }) });
    const s = ([] as string[]).concat(r.headers['set-cookie'] || []).find(x => !/^(nx-dev|(__Host-)?nexusid)=/.test(x)); if (s) cookie = s.split(';')[0]!; let json: any; try { json = r.json() } catch {} return { status: r.statusCode, json, raw: r };
  };
  return { get: (u: string) => go('GET', u), post: (u: string, b: unknown = {}, h?: any) => go('POST', u, b, h), put: (u: string, b: unknown) => go('PUT', u, b), del: (u: string, b?: unknown) => go('DELETE', u, b), get cookie() { return cookie }, set cookie(v) { cookie = v } };
}
export const PW = 'correct horse 1';
export const tok = (link: string) => link.split('/').pop()!;
export async function owner() { const b = browser('crm.test'); const r = await b.post('/api/auth/setup', { code: 'setup-code-1', name: 'Olive Owner', email: 'olive@crm.test', password: PW }); if (r.status !== 200) throw new Error(JSON.stringify(r.json)); return b }
export async function newAgency(p: any, name: string, slug: string) { const r = await p.post('/api/platform/agencies', { name, slug, email: `boss@${slug}.example` }), b = browser(slug + '.crm.test'); const a = await b.post('/api/auth/accept', { token: tok(r.json.link), name: name + ' boss', password: PW }); if (a.status !== 200) throw new Error(JSON.stringify([r.json, a.json])); return { b, id: r.json.id as string } }
export const newAccount = async (b: any, name: string) => (await b.post('/api/agency/accounts', { name, timezone: 'Asia/Dhaka' })).json.id as string;
export async function join_(b: any, host: string, base: string, email: string, role: string, extra: object = {}) { const r = await b.post(base, { email, role, ...extra }), n = browser(host); const a = await n.post('/api/auth/accept', { token: tok(r.json.link), name: email.split('@')[0], password: PW }); if (a.status !== 200) throw new Error(JSON.stringify([r.json, a.json])); return n }
