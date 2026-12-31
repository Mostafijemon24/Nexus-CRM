// The extension for the browser (folder extension/). A person makes a code in the CRM and types it into the extension, which gets a key for it. The key is a login that opens only the addresses in OPEN.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { sha } from '../crypto.ts';
import { tx } from '../db.ts';
import { account, agencyHost, audit, fail, hostOf, id, limit, me, site } from '../http.ts';
import { alarm, browserOf } from '../login/core.ts';
import { hoursFor } from '../login/rules.ts';
import { pack, place, corners, readPng, writePng } from '../mobile/pic.ts';
import { e164, spellings } from '../twilio.ts';
import { ways } from '../routes/inbox.ts';
import { LANGS, t } from '../words.ts';
import { bearer } from './ext-key.ts';

const AUTH = { scope: 'auth' } as const, IN = '/api/accounts/:acc', DIR = new URL('../../extension/', import.meta.url), ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', clean = (v: unknown) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const mails = (v: unknown) => [...new Set(String(v || '').toLowerCase().split(',').map(x => x.trim()).filter(x => x.length < 255 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(x)))].slice(0, 20), phones = (v: unknown) => [...new Set(String(v || '').split(',').map(x => x.replace(/[^\d+]/g, '')).filter(x => x.length > 6 && x.length < 20))].slice(0, 20);

/** What the extension says, in all languages. The texts are found in its own files. */
const SAYS = () => ['background.js', 'panel.js', 'api.js'].flatMap(f => [...readFileSync(new URL(f, DIR), 'utf8').matchAll(/(?:\b[Tt]|Failed)\('((?:[^'\\]|\\.)+)'/g)].map(m => m[1]!)).concat('Enter a name', 'Enter a valid email address', 'Not found', 'Your limit of contacts is reached');
const book = () => Object.fromEntries(LANGS.filter(l => l !== 'en').map(l => [l, Object.fromEntries(SAYS().map(x => [x, t(l, x)]).filter(([a, b]) => a !== b))]));

export default async function (app: FastifyInstance) {
  const M = '/api/me/extension', own = async (r: FastifyRequest) => { const m = await me(r), s = await site(r); if (s.kind !== 'agency') return fail(404, 'Not found'); return { m, a: s.agency } };
  app.get(M, async r => { const { m, a } = await own(r); return { name: a.brand?.short || a.name, rows: await tx(AUTH, q => q.all('select id, ext as name, host, ip, agent, created_at, seen_at, expires_at from sessions where user_id = $1 and ext is not null and expires_at > now() order by created_at desc limit 50', [m.id])) } });
  app.post(M + '/code', async r => { const { m } = await own(r); await limit('ext-code:' + m.id, 20, 60); const c = Array.from({ length: 10 }, () => ABC[randomInt(ABC.length)]).join(''); await tx(AUTH, async q => { await q.all('delete from m2_ext_codes where session_id = $1 or expires_at < now()', [m.session]); await q.all('insert into m2_ext_codes (code_hash, session_id) values ($1, $2)', [sha('ext:' + c), m.session]) }); return { code: c.replace(/(.{5})/, '$1-'), minutes: 10 } });
  app.delete(M + '/:id', async r => { const { m } = await own(r); await tx(AUTH, async q => { const x = await q.one('delete from sessions where user_id = $1 and id = $2 and ext is not null returning ext', [m.id, id((r.params as any).id)]); if (x) await audit(q, r, m, 'Disconnected a browser extension', x.ext) }); return {} });
  /** The folder as a ZIP: with the name, the address and the icon of the agency. The icon comes from the page as a picture, so that letters and pictures of every kind work the same way. */
  app.post(M + '/zip', { bodyLimit: 4e6 }, async (r, p) => {
    const { m, a } = await own(r); await limit('ext-zip:' + m.id, 30, 60); const pic = readPng(Buffer.from(String((r.body as any)?.icon || '').replace(/^data:image\/png;base64,/, ''), 'base64')); if (!pic || pic.w !== pic.h || pic.w < 128 || pic.w > 1024) return fail(400, 'The icon could not be read. Choose another PNG picture.');
    const host = agencyHost(a), base = `${config.https ? 'https' : 'http'}://${hostOf(r) === host || config.test ? r.headers.host : host}`, name = String(a.brand?.short || a.name).replace(/[\r\n<>]/g, ' ').trim(), color = /^#[0-9a-f]{6}$/i.test(a.brand?.color || '') ? a.brand.color : '#2f5bff', files: { name: string; data: Buffer | string }[] = [], root = 'browser-extension/', round = corners(pic, .2);
    for (const f of readdirSync(DIR, { recursive: true, withFileTypes: true })) if (f.isFile() && !/^icon-|\.md$/.test(f.name)) { const path = relative(fileURLToPath(DIR), join(f.parentPath, f.name)).replaceAll('\\', '/'); let d: Buffer | string = readFileSync(new URL(path, DIR));
      if (path === 'manifest.json') { const j = JSON.parse(d.toString()); j.name = name.slice(0, 60); j.short_name = name.slice(0, 12); j.action.default_title = name.slice(0, 60); j.host_permissions = [base.replace(/:\d+$/, '') + '/*']; /* This one talks to one address only. */ delete j.optional_host_permissions; j.content_security_policy.extension_pages = j.content_security_policy.extension_pages.replace('connect-src https: http:', 'connect-src ' + base); j.browser_specific_settings.gecko.id = `extension@${host.replace(/[^a-z0-9.-]/g, '')}`; d = JSON.stringify(j, null, 2) + '\n' }
      if (path === 'config.js') d = `// Made for ${name.replace(/[^\p{L}\p{N} .&-]/gu, '')}\nexport const CONFIG = ${JSON.stringify({ base, name, color })};\n`; if (path === 'words.js') d = `export const BOOK = ${JSON.stringify(book())};\n`; files.push({ name: root + path, data: d }) }
    for (const n of [16, 32, 48, 128]) files.push({ name: `${root}icons/icon-${n}.png`, data: writePng(place(round, n, n, n, null)) });
    files.push({ name: root + 'READ-ME.txt', data: [t(m.lang, 'How to install the extension'), '', 'Chrome, Edge, Brave, Opera', `1. ${t(m.lang, 'Unpack this ZIP file into a folder that stays where it is.')}`, `2. ${t(m.lang, 'Open chrome://extensions in the browser, in Edge edge://extensions.')}`, `3. ${t(m.lang, 'Turn on Developer mode.')}`, `4. ${t(m.lang, 'Press Load unpacked and choose the folder.')}`, '', 'Firefox', `1. ${t(m.lang, 'Open about:debugging, This Firefox, Load Temporary Add-on, and choose the file manifest.json.')}`, `2. ${t(m.lang, 'Firefox forgets it when it closes. To keep it, the extension must be signed by Mozilla.')}`, ''].join('\r\n') });
    return p.type('application/zip').header('content-disposition', 'attachment; filename="browser-extension.zip"').send(pack(files));
  });

  /* What the extension asks. Opening is by code, everything else by key. */
  app.post('/api/ext/connect', async r => {
    await limit('ext-connect:' + r.ip, 15, 15); const s = await site(r), c = clean((r.body as any)?.code); if (s.kind !== 'agency' || c.length !== 10) return fail(400, 'This code is not right or too old. Make a new one.', 'code');
    const x = await tx(AUTH, async q => {
      const o = await q.one(`delete from m2_ext_codes where code_hash = $1 and expires_at > now() and exists (select 1 from sessions s where s.id = session_id and s.host = $2 and s.expires_at > now() and s.step = 'ok') returning session_id`, [sha('ext:' + c), hostOf(r)]); if (!o) return null;
      if (await q.one('select 1 from m2_visits where session_id = $1 and ended_at is null', [o.session_id])) return null;
      const u = (await q.one('select u.id, u.name, s.how, s.strong, s.sso_id from sessions s join users u on u.id = s.user_id where s.id = $1', [o.session_id]))!, key = 'nxe_' + randomBytes(32).toString('base64url'), name = browserOf(String(r.headers['user-agent'] || '')), h = await hoursFor(q, s.agency.id);
      if ((await q.one('select count(*)::int as n from sessions where user_id = $1 and ext is not null', [u.id]))!.n >= 20) fail(409, 'Too many browsers are connected. Disconnect one first.');
      await q.all(`insert into sessions (token_hash, user_id, host, ip, agent, expires_at, how, strong, sso_id, ext, proved_at) values ($1, $2, $3, $4, $5, now() + least(interval '180 days', $6 * interval '1 hour'), $7, $8, $9, $10, 'epoch')`, [sha(key), u.id, hostOf(r), r.ip, String(r.headers['user-agent'] || '').slice(0, 300), h || 24 * 365, u.how, u.strong, u.sso_id, name]);
      await audit(q, r, u as any, 'Connected a browser extension', name, { agency: s.agency.id }); return { key, id: u.id as string, name } });
    if (!x) return fail(400, 'This code is not right or too old. Make a new one.', 'code'); alarm(r, [x.id], 'login', x.name); return { key: x.key };
  });
  app.get('/api/ext/start', async r => { const { m, a } = await own(r); return await tx(AUTH, async q => {
    const mine = await q.all('select account_id, role from memberships where user_id = $1 and agency_id = $2', [m.id, a.id]), top = mine.some(x => !x.account_id && x.role !== 'staff'), only = (await q.one('select x.account_id from sessions z join lw_sso x on x.id = z.sso_id where z.id = $1', [m.session]))?.account_id || null;
    return { me: { name: m.name, email: m.email, lang: m.lang }, name: a.brand?.short || a.name, color: a.brand?.color || '', accounts: await q.all(`select id, name from accounts where agency_id = $1 and status = 'Active' and ($2 or id = any($3)) and ($4::uuid is null or id = $4) order by lower(name) limit 2000`, [a.id, top && !only, mine.map(x => x.account_id).filter(Boolean), only]) } }) });
  app.post('/api/ext/out', async r => { const m = await me(r); if (bearer(r)) await tx(AUTH, q => q.all('delete from sessions where id = $1 and ext is not null', [m.session])); return {} });
  /** Which of these people are contacts already. */
  app.get(IN + '/ext/find', async r => {
    const c = await account(r), b = r.query as any, l = mails(b.emails), ph = phones(b.phones), like = String(b.q || '').trim().toLowerCase().slice(0, 100); return await tx(c.scope, async q => { const dial = ph.length ? (await ways(q)).dial : '', all = ph.flatMap(x => spellings(e164(x, dial) || x, dial)), mine = c.onlyMine ? c.me.id : null;
      return { rows: await q.all(`select id, name, email, phone, company from contacts where deleted_at is null and ($1::uuid is null or owner_id = $1) and (lower(email) = any($2) or regexp_replace(phone, '\\D', '', 'g') = any($3) or ($4 <> '' and (lower(name) like $5 or lower(email) like $5))) order by updated_at desc limit 30`, [mine, l, all, like, `%${like.replace(/[\\%_]/g, '\\$&')}%`]) } }) });
  /** New messages since the last look. In an account with health data the words stay in the program. */
  app.get(IN + '/ext/news', async r => {
    const c = await account(r), z = new Date(String((r.query as any).since || '')), since = isNaN(+z) ? new Date() : z, mine = c.onlyMine ? c.me.id : null; return await tx(c.scope, async q => { const W = `from conversations v join contacts c on c.id = v.contact_id where v.unread > 0 and not v.closed and c.deleted_at is null and ($1::uuid is null or c.owner_id = $1)`;
      return { now: new Date().toISOString(), unread: (await q.one(`select count(*)::int as n ${W}`, [mine]))!.n, health: !!c.hipaa, rows: (await q.all(`select c.id, c.name, v.channel, left(v.last_text, 140) as text, v.last_at as at ${W} and v.last_at > $2 and not coalesce(v.last_out, false) order by v.last_at desc limit 10`, [mine, since])).map(x => c.hipaa ? { id: x.id, at: x.at } : x) } }) });
}
