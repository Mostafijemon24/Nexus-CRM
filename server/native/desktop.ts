// The program for Windows, Mac and Linux: the ready project of an agency, its finished installers, and the news from which installed programs update themselves.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { homeUrl } from '../agencies/base.ts';
import { opt } from '../agencies/guard.ts';
import { config } from '../config.ts';
import { same, sha } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { esc } from '../draw.ts';
import { agency, audit, Fail, fail, id, isId, limit, me, oneOf, site, text, type Agency } from '../http.ts';
import { appId } from '../mods/mobile.ts';
import { readPng } from '../mobile/pic.ts';
import { notice } from '../pages.ts';
import { langIn } from '../routes/pay.ts';
import { html, missing } from '../routes/public.ts';
import { t } from '../words.ts';
import { deskApart } from './desk-make.ts';

const DIR = join(config.dataDir, 'desktop'), MOST = 700e6, PART = 9e6, KEEP = 3, SRC = new URL('../../desktop/template/', import.meta.url);
const SYSTEMS = ['windows', 'mac', 'linux'] as const; type System = typeof SYSTEMS[number];
/** Which file a person downloads. The others are for the updates. */
const MAIN: Record<System, RegExp> = { windows: /\.exe$/, mac: /\.dmg$/, linux: /\.AppImage$/ }, NAMES: Record<System, string> = { windows: 'Windows', mac: 'Mac', linux: 'Linux' };
const systemOf = (n: string): System | null => /\.exe(\.blockmap)?$/.test(n) ? 'windows' : /\.(dmg|zip)(\.blockmap)?$/.test(n) ? 'mac' : /\.(AppImage|deb)(\.blockmap)?$/.test(n) ? 'linux' : null;
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/, NAME = /^[A-Za-z0-9][\w.@ -]{0,150}$/, dark = (c: string) => parseInt(c.slice(1, 3), 16) * .299 + parseInt(c.slice(3, 5), 16) * .587 + parseInt(c.slice(5, 7), 16) * .114 < 150;
/** The first bytes tell whether this is what the name says. */
const REAL: [RegExp, (b: Buffer) => boolean][] = [[/\.exe$/, b => b.subarray(0, 2).toString() === 'MZ'], [/\.zip$/, b => b.readUInt32BE(0) === 0x504b0304], [/\.AppImage$/, b => b.readUInt32BE(0) === 0x7f454c46], [/\.deb$/, b => b.subarray(0, 7).toString() === '!<arch>'], [/\.blockmap$/, b => b.readUInt16BE(0) === 0x1f8b || b.length > 0]];

const WORDS = { file: 'File', view: 'View', open: 'Open', phone: 'Phone', hang: 'End call', start: 'Start with the computer', check: 'Look for a new version', restart: 'Restart for version {v}', quit: 'Quit', reload: 'Load again', cut: 'Cut', copy: 'Copy', paste: 'Paste', copyLink: 'Copy the link', calls: 'Incoming call', answer: 'Answer', decline: 'Decline', share: 'Choose what to share', cancel: 'Cancel', offline: 'There is no connection', offlineText: 'The program goes on by itself when the internet is back.', again: 'Try again', stays: 'The program stays open beside the clock, so that calls and messages reach you. You can end it there.', newer: 'Version {v} is ready. It starts the next time you open the program.', fetch: 'Version {v} is here. Click to download it.', latest: 'You have the latest version.' };
export async function deskProject(s: { id: string; name: string; color: string; icon: Buffer; url: string; support: string; company: string; lang: string }) {
  const dir = (s.name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'crm') + '-desktop', V: Record<string, string> = { PACKAGE: dir, APP_NAME: s.name, APP_ID: s.id, URL: s.url, SUPPORT: s.support, COMPANY: s.company }, base = fileURLToPath(SRC);
  const files = readdirSync(SRC, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => { const name = relative(base, join(f.parentPath, f.name)).replaceAll('\\', '/'), safe = name.endsWith('.json') ? (x: string) => JSON.stringify(x).slice(1, -1) : (x: string) => x.replace(/[\r\n|`<>]+/g, ' '); return { name, data: readFileSync(join(base, name), 'utf8').replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => k in V ? safe(V[k]!) : m) } });
  files.push({ name: 'app.json', data: JSON.stringify({ name: s.name, file: s.name.normalize('NFC').replace(/[<>:"/\\|?*$\u0000-\u001f]/g, ' ').replace(/[. ]+$/, '').trim() || 'CRM', id: s.id, url: s.url, color: s.color, ink: dark(s.color) ? '#ffffff' : '#0b0e18', company: s.company, support: s.support, words: Object.fromEntries(Object.entries(WORDS).map(([k, v]) => [k, t(s.lang, v)])) }, null, 2) + '\n' });
  return { name: dir + '.zip', zip: await deskApart({ icon: s.icon, color: s.color, dir, files }) };
}

const deskOpt = async (q: Q): Promise<any> => (await q.one('select data from nt_desk'))?.data || {}, saveDesk = (q: Q, g: string, d: object) => q.all('insert into nt_desk (agency_id, data) values ($1, $2) on conflict (agency_id) do update set data = excluded.data', [g, d]);
type Build = { id: string; system: System; version: string; name: string; size: number; sha512: string; disk: string; down: number; created_at: Date };
const builds = (g: string) => tx({ scope: 'agency', agency: g }, q => q.all<Build>('select * from nt_builds where agency_id = $1 order by created_at desc', [g]));
/** The newest version of each system. A version counts only when the file for people is there. */
export const newest = (l: Build[]) => Object.fromEntries(SYSTEMS.flatMap(s => { const v = l.find(b => b.system === s && MAIN[s].test(b.name))?.version; return v ? [[s, l.filter(b => b.system === s && b.version === v)]] : [] })) as Partial<Record<System, Build[]>>;
export const offers = (l: Build[]) => Object.entries(newest(l)).map(([s, f]) => { const b = f!.find(x => MAIN[s as System].test(x.name))!; return { system: s, version: b.version, size: b.size, at: b.created_at, url: '/desktop/updates/' + encodeURIComponent(b.name), deb: f!.filter(x => /\.deb$/.test(x.name)).map(x => '/desktop/updates/' + encodeURIComponent(x.name))[0] || null } });

/* A file arrives in parts, so that a slow line or a limit of the web server does no harm. What is begun and not finished goes away after a day. */
type Sent = { agency: string; name: string; version: string; system: System; size: number; at: number; hash: ReturnType<typeof createHash>; busy: boolean; time: number }; const OPEN = new Map<string, Sent>();
const part = (i: string) => join(DIR, i + '.part');
async function begin(g: string, b: any) {
  const name = String(b?.name || ''), size = Number(b?.size), version = String(b?.version || (/-(\d+\.\d+\.\d+)-/.exec(name)?.[1] ?? '')), system = systemOf(name); if (!NAME.test(name) || !system) return fail(400, 'Choose an installer: a file ending in .exe, .dmg, .zip, .AppImage or .deb', 'file'); if (!VERSION.test(version)) return fail(400, 'The version is three numbers with dots, for example 1.0.1', 'version'); if (!(size > 0 && size <= MOST)) return fail(413, 'This file is too large');
  for (const [k, x] of OPEN) if (Date.now() - x.time > 86400_000 || (x.agency === g && x.name === name)) { OPEN.delete(k); await rm(part(k), { force: true }) } if ([...OPEN.values()].filter(x => x.agency === g).length >= 12) return fail(429, 'Too many files at once. Try again in some minutes.');
  await mkdir(DIR, { recursive: true, mode: 0o700 }); const i = randomUUID(); OPEN.set(i, { agency: g, name, version, system, size, at: 0, hash: createHash('sha512'), busy: false, time: Date.now() }); return { id: i };
}
async function more(g: string, i: string, r: FastifyRequest) {
  const x = isId(i) ? OPEN.get(i) : null, at = Number((r.query as any).at); if (!x || x.agency !== g) return fail(404, 'This file is not known any more. Start again.'); if (x.busy) return fail(409, 'The last part is still arriving'); if (at !== x.at) { if (at < x.at) return { at: x.at }; return fail(409, 'A part is missing. Start again.') }
  const body = r.body as NodeJS.ReadableStream; if (!body || typeof (body as any).pipe !== 'function') return fail(400, 'This request is not complete'); x.busy = true; x.time = Date.now(); let n = 0; const h = x.hash.copy();
  try { await pipeline(body, new Transform({ transform(b: Buffer, _e, ok) { n += b.length; h.update(b); ok(n > PART || at + n > x.size ? Object.assign(new Error('large'), { large: true }) : null, b) } }), createWriteStream(part(i), { flags: at ? 'r+' : 'w', start: at, mode: 0o600 })); x.at = at + n; x.hash = h; return { at: x.at } }
  catch (e: any) { if (e.large) return fail(413, 'This part is too large'); if (e.code === 'ENOSPC') return fail(507, 'The disk of the server is full'); return fail(400, 'The file did not arrive completely. Try again.') } finally { x.busy = false }
}
async function finish(g: string, i: string, said: unknown) {
  const x = isId(i) ? OPEN.get(i) : null; if (!x || x.agency !== g) return fail(404, 'This file is not known any more. Start again.'); if (x.busy || x.at !== x.size) return fail(409, 'The file did not arrive completely. Try again.'); const sum = x.hash.copy().digest('base64');
  const head = await new Promise<Buffer>((ok, no) => { const l: Buffer[] = []; createReadStream(part(i), { start: 0, end: 63 }).on('data', b => l.push(b as Buffer)).on('end', () => ok(Buffer.concat(l))).on('error', no) }), real = REAL.find(([n]) => n.test(x.name));
  OPEN.delete(i); if ((said && said !== sum) || (real && (head.length < 8 || !real[1](head)))) { await rm(part(i), { force: true }); return fail(400, said && said !== sum ? 'The file was damaged on the way. Try again.' : 'This is not the kind of file that its name says', 'file') }
  const disk = randomUUID(); await rename(part(i), join(DIR, disk));
  const old = await tx({ scope: 'agency', agency: g }, async q => {
    const was = await q.all('delete from nt_builds where agency_id = $1 and name = $2 returning disk', [g, x.name]); await q.all('insert into nt_builds (agency_id, system, version, name, size, sha512, disk) values ($1, $2, $3, $4, $5, $6, $7)', [g, x.system, x.version, x.name, x.size, sum, disk]);
    const v = (await q.all('select version from nt_builds where agency_id = $1 and system = $2 group by version order by max(created_at) desc', [g, x.system])).slice(KEEP).map(r => r.version); return [...was, ...(v.length ? await q.all('delete from nt_builds where agency_id = $1 and system = $2 and version = any($3) returning disk', [g, x.system, v]) : [])];
  }); for (const o of old) await rm(join(DIR, o.disk), { force: true }); return { name: x.name, version: x.version, system: x.system };
}
export async function tidyDesk() {
  for (const n of await readdir(DIR).catch(() => [] as string[])) { const i = n.replace(/\.part$/, ''); if (!isId(i) || OPEN.has(i)) continue; const s = await stat(join(DIR, n)).catch(() => null); if (s && Date.now() - s.mtimeMs > 86400_000 && (n.endsWith('.part') || !await tx({ scope: 'system' }, q => q.one('select 1 from nt_builds where disk = $1', [n])))) await rm(join(DIR, n), { force: true }) }
}
/** The words that electron-updater reads: version, files with their size and SHA-512, and a date. Every value is written as a quoted text. */
export const feed = (l: Build[]) => { const f = l.filter(b => !b.name.endsWith('.blockmap')).sort((a, b) => Number(/\.(exe|zip|AppImage)$/.test(b.name)) - Number(/\.(exe|zip|AppImage)$/.test(a.name))), q = (s: string) => JSON.stringify(s); return `version: ${q(f[0]!.version)}\nfiles:\n${f.map(b => `  - url: ${q(encodeURIComponent(b.name))}\n    sha512: ${q(b.sha512)}\n    size: ${b.size}`).join('\n')}\npath: ${q(encodeURIComponent(f[0]!.name))}\nsha512: ${q(f[0]!.sha512)}\nreleaseDate: ${q(f[0]!.created_at.toISOString())}\n` };

export async function desktopRoutes(app: FastifyInstance) {
  const G = '/api/agency/desktop', color = (a: Agency) => /^#[0-9a-f]{6}$/i.test(a.brand?.color || '') ? a.brand.color as string : '#2f5bff', top = (a: Agency) => a.slug.replace(/[^a-z0-9]/g, '') || 'crm';
  app.get(G, async r => { const c = await agency(r), o = await tx(c.scope, async q => ({ d: await opt(q, c.agency.id, 'desktop'), m: await opt(q, c.agency.id, 'mobile'), k: await deskOpt(q) })), l = await builds(c.agency.id); return { id: o.k.id || (o.m.id ? o.m.id + '.desktop' : `com.${top(c.agency)}.desktop`), locked: !!o.k.id, support: o.k.support || '', key: o.k.hint || null, key_at: o.k.at || null, offers: offers(l), files: l.filter(b => !b.name.endsWith('.blockmap')).map(b => ({ id: b.id, system: b.system, version: b.version, name: b.name, size: b.size, down: b.down, at: b.created_at })), page: homeUrl(c.agency) + '/desktop' } });
  app.post(G + '/project', { bodyLimit: 6e6 }, async (r, p) => {
    const c = await agency(r), b = r.body as any; await limit('desk-project:' + c.agency.id, 10, 10); const i = appId(b?.id), support = text(b?.support, 'an email address', 200, 5, 'support'); if (!/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(support)) fail(400, 'Enter a full email address', 'support');
    const m = /^data:image\/png;base64,([\w+/=]+)$/.exec(String(b?.icon || '')), icon = m && Buffer.from(m[1]!, 'base64'), pic = icon && readPng(icon); if (!pic || pic.w !== pic.h || pic.w < 512) return fail(400, 'The icon could not be read. Choose another PNG picture.', 'icon'); const url = homeUrl(c.agency);
    const d = await tx(c.scope, async q => { const k = await deskOpt(q); if (k.id && k.id !== i && (await q.one('select 1 from nt_builds where agency_id = $1', [c.agency.id]))) fail(409, 'The App ID cannot be changed after the first installer. Installed programs would get no more updates.', 'id'); await saveDesk(q, c.agency.id, { ...k, id: i, support }); await audit(q, r, c.me, 'Downloaded the desktop project', '', { agency: c.agency.id }); return await opt(q, c.agency.id, 'desktop') });
    const x = await deskProject({ id: i, name: d.name || c.agency.name, color: color(c.agency), icon: icon!, url, support, company: c.agency.name, lang: c.me.lang }); return p.type('application/zip').header('content-disposition', `attachment; filename="${x.name}"`).send(x.zip);
  });
  app.post(G + '/key', async r => { const c = await agency(r), s = randomBytes(24).toString('base64url'), k = `${c.agency.id}.${s}`; await tx(c.scope, async q => { await saveDesk(q, c.agency.id, { ...await deskOpt(q), hash: sha(k).toString('hex'), hint: s.slice(-4), at: new Date().toISOString() }); await audit(q, r, c.me, 'Made an upload key for the desktop app', '', { agency: c.agency.id }) }); return { key: k } });
  app.delete(G + '/key', async r => { const c = await agency(r); await tx(c.scope, async q => { const { hash, hint, at, ...o } = await deskOpt(q); await saveDesk(q, c.agency.id, o); await audit(q, r, c.me, 'Removed the upload key for the desktop app', '', { agency: c.agency.id }) }); return {} });
  app.delete(G + '/builds/:id', async r => { const c = await agency(r), x = await tx(c.scope, async q => { const b = await q.one('select * from nt_builds where id = $1 and agency_id = $2', [id((r.params as any).id), c.agency.id]) || fail(404, 'Not found'), l = await q.all('delete from nt_builds where agency_id = $1 and system = $2 and version = $3 returning disk', [c.agency.id, b.system, b.version]); await audit(q, r, c.me, 'Removed an installer', `${NAMES[b.system as System]} ${b.version}`, { agency: c.agency.id }); return l }); for (const o of x) await rm(join(DIR, o.disk), { force: true }); return {} });

  await app.register(async a => {
    // Parts of files come as they are.
    a.removeAllContentTypeParsers(); a.addContentTypeParser('*', { bodyLimit: PART }, (_r, s, done) => done(null, s)); a.addContentTypeParser('application/json', { parseAs: 'string' }, (_r, s, done) => { try { done(null, JSON.parse(String(s) || '{}')) } catch { done(new Fail(400, 'This is not JSON')) } });
    const byKey = async (r: FastifyRequest) => { await limit('desk-key:' + r.ip, 4000, 10); const s = await site(r), k = /^Bearer (([0-9a-f-]{36})\.[\w-]{32})$/.exec(String(r.headers.authorization || '')); if (s.kind !== 'agency' || !k || k[2] !== s.agency.id) return fail(401, 'This upload key is not right'); const o = await tx({ scope: 'agency', agency: s.agency.id }, deskOpt); if (!o.hash || !same(Buffer.from(o.hash, 'hex'), sha(k[1]!))) { await limit('desk-bad:' + r.ip, 20, 10); return fail(401, 'This upload key is not right') } return s.agency.id };
    const byLogin = async (r: FastifyRequest) => (await agency(r)).agency.id;
    for (const [B, who] of [['/desktop/send', byKey], [G + '/send', byLogin]] as const) {
      a.post(B, async r => begin(await who(r), r.query)); a.post(B + '/:id', async r => more(await who(r), (r.params as any).id, r));
      a.post(B + '/:id/done', async r => { const g = await who(r), x = await finish(g, (r.params as any).id, (r.query as any).sha512); await tx({ scope: 'agency', agency: g }, q => audit(q, r, { name: 'Desktop app' }, 'Added an installer', `${NAMES[x.system]} ${x.version}`, { agency: g })); return x });
    }
  });

  /* What everybody may see: installers hold no secrets, and people need them before they log in. */
  const at = async (r: FastifyRequest) => { const s = await site(r); return s.kind === 'agency' ? s.agency : null };
  app.get('/api/desktop', async r => { await me(r); const g = await at(r); return { offers: g ? offers(await builds(g.id)) : [] } });
  app.get('/desktop', async (r, p) => { const g = await at(r), l = langIn(r), o = g ? offers(await builds(g.id)) : []; if (!g || !o.length) return missing(p, l); const name = (await tx({ scope: 'auth' }, q => opt(q, g.id, 'desktop'))).name || g.name; return html(p, notice(l, name, t(l, 'The program for your computer. Choose your system and open the file after the download.'), o.map(x => `<p><a class="b" href="${esc(x.url)}" style="color:#fff;text-decoration:none" download>${esc(NAMES[x.system as System])}</a> <small dir="ltr">${esc(x.version)}, ${Math.round(x.size / 1e6)} MB</small>${x.deb ? ` <a href="${esc(x.deb)}" download>${esc(t(l, 'Package for Ubuntu and Debian'))}</a>` : ''}</p>`).join(''))) });
  app.get('/desktop/updates/:name', async (r, p: FastifyReply) => {
    const g = await at(r), n = String((r.params as any).name); if (!g) return fail(404, 'Not found'); const l = await builds(g.id), f = { 'latest.yml': 'windows', 'latest-mac.yml': 'mac', 'latest-linux.yml': 'linux' }[n] as System | undefined; p.header('content-security-policy', "default-src 'none'; sandbox");
    if (f) { const v = newest(l)[f]; if (!v) return fail(404, 'Not found'); return p.type('text/yaml; charset=utf-8').header('cache-control', 'no-cache').send(feed(v)) }
    const b = l.find(x => x.name === n), path = b && join(DIR, b.disk), s = path && await stat(path).catch(() => null); if (!b || !s) return fail(404, 'Not found'); let a = 0, z = s.size - 1; const m = /^bytes=(\d*)-(\d*)$/.exec(String(r.headers.range || ''));
    p.type('application/octet-stream').header('accept-ranges', 'bytes').header('cache-control', 'public, max-age=3600').header('content-disposition', `attachment; filename="${b.name.replace(/"/g, '')}"`);
    if (m && (m[1] || m[2])) { if (m[1]) { a = Number(m[1]); if (m[2]) z = Math.min(z, Number(m[2])) } else a = Math.max(0, s.size - Number(m[2])); if (a > z || a >= s.size) return p.status(416).header('content-range', `bytes */${s.size}`).send(); p.status(206).header('content-range', `bytes ${a}-${z}/${s.size}`) } else if (r.method === 'GET' && MAIN[b.system].test(b.name)) await tx({ scope: 'agency', agency: g.id }, q => q.all('update nt_builds set down = down + 1 where id = $1', [b.id]));
    return p.header('content-length', z - a + 1).send(createReadStream(path!, { start: a, end: z }));
  });
}
