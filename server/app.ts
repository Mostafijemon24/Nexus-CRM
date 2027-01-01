import { byKey } from './more2/ext-key.ts';
import Fastify from 'fastify';
import { servicesAt } from './selling/services.ts';
import files from '@fastify/static';
import assets from './assets.ts';
import { fileURLToPath } from 'node:url';
import { baseHost, config, urlFor } from './config.ts';
import { tx } from './db.ts';
import { sha, same } from './crypto.ts';
import { answered, failed } from './agencies/health.ts';
import { seen } from './law/hipaa.ts';
import { sayAll } from './login/core.ts';
import { danger } from './login/proof.ts';
import { stepped } from './more2/support.ts';
import login from './login/routes.ts';
import { notice } from './pages.ts';
import { agencyHost, Fail, fail, findSite, hostOf, site, tooDeep } from './http.ts';
import auth from './routes/auth.ts';
import people from './routes/people.ts';
import tenants from './routes/tenants.ts';
import contacts from './routes/contacts.ts';
import deals from './routes/deals.ts';
import tasks from './routes/tasks.ts';
import calendar from './routes/calendar.ts';
import backup from './routes/backup.ts';
import channels from './routes/channels.ts';
import inbox from './routes/inbox.ts';
import calls from './routes/calls.ts';
import hooks from './routes/hooks.ts';
import designs from './routes/designs.ts';
import flows from './routes/flows.ts';
import sends from './routes/sends.ts';
import ai from './routes/ai.ts';
import chat from './routes/chat.ts';
import money from './routes/money.ts';
import billing from './routes/billing.ts';
import pay from './routes/pay.ts';
import open, { clientSite, html, isOpen, OPEN } from './routes/public.ts';
import connections from './routes/connections.ts';
import './mods/index.ts';
import { clear } from './shield/net.ts';
import { shieldFirst } from './shield/core.ts';
import { checks } from './shield/check.ts';
import { spam } from './shield/spam.ts';
import { langIn } from './agencies/base.ts';
import { esc } from './draw.ts';
import { t } from './words.ts';
import { EARLY, FRAMES, HOSTS, ROUTES } from './registry.ts';

const WEB = fileURLToPath(new URL('../web/', import.meta.url));
/** Where the browser speaks to the other phone companies. */
const PHONES = 'wss://rtc.telnyx.com wss://*.rtc.telnyx.com wss://client.plivo.com wss://client-fb.plivo.com https://stats.plivo.com https://nimbus.plivo.com ' + ['us', 'eu', 'ap'].flatMap(r => [`https://ws-${r}.vonage.com`, `wss://ws-${r}.vonage.com`, ...['', '-3', '-4'].map(n => `https://api-${r}${n}.vonage.com`)]).join(' ');
const CSP = `default-src 'none'; script-src 'self' https://cdn.jsdelivr.net/npm/@vonage/client-sdk@2.11.4/dist/vonageClientSDK.min.js; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://eventgw.twilio.com wss://voice-js.roaming.twilio.com https://media.twiliocdn.com https://sdk.twilio.com ${PHONES}; media-src 'self' mediastream: blob: https://media.twiliocdn.com https://sdk.twilio.com https://cdn.plivo.com; form-action 'self'; base-uri 'none'; frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'`;

/** An address for the log: without what was asked for, and without the secret part of a personal link. */
export const logged = (url: string) => url.split('?')[0]!.replace(/[\w.~%-]{40,}/g, '…');
export async function build() {
  // Who the visitor is gets decided once, in clear(): with TRUST_PROXY=on it believes the machine in front (Caddy) in our own network, and nobody else.
  const app = Fastify({ trustProxy: true, rewriteUrl: r => { clear(r); return r.url! }, bodyLimit: 1024 * 1024, routerOptions: { maxParamLength: 600 }, logger: config.test ? false : { level: 'info', redact: ['req.headers.cookie', 'err.detail', 'err.where', 'err.internalQuery'], serializers: { req: (r: any) => ({ method: r.method, url: logged(r.url), host: r.host }) } } });
  // Every address of the program, for the test that tries them all.
  const doors: [string, string][] = []; app.decorate('doors', doors); app.addHook('onRoute', o => { for (const m of [o.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS') doors.push([m, o.url]) });
  shieldFirst(app); checks(app); spam(app);
  app.addHook('onRequest', async (r, p) => {
    p.header('content-security-policy', CSP).header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer').header('x-frame-options', 'DENY').header('permissions-policy', 'camera=(self), geolocation=(self), microphone=(self)');
    if (config.https) p.header('strict-transport-security', 'max-age=31536000');
    // Clients put the booking page inside their own website. Nothing else of the CRM may be shown inside another site.
    if (/^\/book\/[^/]+$/.test(r.url.split('?')[0]!) || FRAMES.some(f => f.test(r.url.split('?')[0]!))) p.header('content-security-policy', CSP.replace("frame-ancestors 'none'", 'frame-ancestors *')).removeHeader('x-frame-options');
    // A client's own web address shows that client's pages. The CRM itself is not reachable there.
    const host = hostOf(r); if (host !== baseHost && !host.endsWith('.' + baseHost) && !/^\/(internal|hooks|healthz)/.test(r.url)) { const s = (r as any).site = await findSite(host); const path = r.url.split('?')[0]!; if (s?.kind === 'pages' && !OPEN.test(path)) { if (!isOpen(path)) return await clientSite(r, p, s); if (s.account) for (const f of EARLY) if (await f(r, p, { agency: s.agency.id, account: s.account }, decodeURIComponent(path))) return p } }
    // A page at the address that an agency had before leads to the new one.
    if (r.method === 'GET' && host.endsWith('.' + baseHost) && /text\/html/.test(String(r.headers.accept))) { const s = (r as any).site = await findSite(host) || undefined; if (s?.kind === 'agency' && `${s.agency.slug}.${baseHost}` !== host) return p.redirect(urlFor(agencyHost(s.agency)) + r.url) }
    if (!r.url.startsWith('/api/')) return; p.header('cache-control', 'no-store');
    // The API for other programs takes a key and never looks at cookies, so it needs no such check.
    // Other subdomains count as the "same site" for cookies, so every change must come from exactly this address.
    if (r.method !== 'GET' && r.method !== 'HEAD' && !r.url.startsWith('/api/v1/') && !byKey(r)) { let from = ''; try { from = new URL(String(r.headers.origin)).host } catch {} if (from !== String(r.headers.host).toLowerCase() || r.headers['x-nexus'] !== '1') throw new Fail(403, 'This request was blocked') }
    const z = r.query as any; if (Number(z?.offset) > 1e6) z.offset = '1000000';
    await site(r);
  });
  app.addHook('preValidation', async r => { if (r.body && typeof r.body === 'object' && !Buffer.isBuffer(r.body) && typeof (r.body as any).pipe !== 'function' && tooDeep(r.body)) fail(400, 'This request is not complete') });
  app.addHook('onResponse', answered); app.addHook('onSend', seen); app.addHook('preHandler', danger); app.addHook('onSend', sayAll); app.addHook('onSend', stepped);
  app.setErrorHandler((e: any, r, p) => {
    if (e instanceof Fail) { if ((e as any).shield && !r.headers['x-nexus'] && /text\/html/.test(String(r.headers.accept))) return html(p, notice('en', 'One moment, please', e.message), e.status); if ((e as any).after) p.header('retry-after', String((e as any).after)); return p.status(e.status).send({ error: e.message, field: e.field, anyway: (e as any).anyway, shield: (e as any).shield, code: (e as any).code, ways: (e as any).ways }) }
    if (e.code === 'NEXUS_BUSY' || e.code === '57014' || e.code === '55P03' || e.code === '53300' || /timeout exceeded when trying to connect/.test(e.message || '')) { r.log.warn(e); return p.status(503).header('retry-after', '5').send({ error: 'The server is very busy right now. Try again in a moment.' }) }
    if (e.code === '23P01') return p.status(409).send({ error: 'This person already has a booking at this time' });
    if (e.code === '23505') return p.status(409).send({ error: 'This already exists' }); if (e.statusCode === 413) return p.status(413).send({ error: 'This file is too large' }); if (e.statusCode && e.statusCode < 500) return p.status(e.statusCode).send({ error: 'This request is not complete' });
    // A value that the database cannot keep, such as a number of 40 digits or a character that is none. It is the fault of what was sent.
    if (/^(22000|22003|22007|22008|22021|22P02|22P05)$/.test(e.code || '')) { r.log.warn(e); return p.status(400).send({ error: 'This request is not complete' }) }
    failed(r, e); r.log.error(e); if (config.test) console.error(e); return p.status(500).send({ error: 'Something went wrong on the server. Try again.' });
  });
  app.setNotFoundHandler((r, p) => {
    // Somebody who types a wrong address gets a page with a way back, not a line of code.
    if (r.method === 'GET' && !/^\/(api|internal|hooks)\b/.test(r.url) && /text\/html/.test(String(r.headers.accept))) { const l = langIn(r); return html(p, notice(l, 'This page does not exist', 'The address may have a typing mistake, or the page was moved.', `<p><a class="b" href="/" style="text-decoration:none">${esc(t(l, 'Go to the home page'))}</a></p>`), 404) }
    return p.status(404).send({ error: 'Not found' });
  });
  // Asked many times at once, the database still answers only once.
  let alive: Promise<unknown> | null = null; app.get('/healthz', async () => { await (alive ??= tx({ scope: 'auth' }, q => q.one('select 1')).finally(() => { alive = null })); return { ok: true } });
  // Caddy asks here before it gets a certificate for an address, so nobody can make it request certificates for random names.
  app.get('/internal/domain', async (r, p) => { const q = r.query as any; if (!config.internalKey || !same(sha(String(r.headers['x-key'] || q.key || '')), sha(config.internalKey))) return p.status(403).send(); const h = String(q.domain || '').toLowerCase(); if (h && [config.video.domain, config.video.turn].includes(h)) return p.status(200).send(); if (await findSite(h)) return p.status(200).send(); for (const f of HOSTS) if (await f(h)) return p.status(200).send(); return p.status(404).send() });
  for (const x of [auth, login, people, tenants, contacts, deals, tasks, calendar, backup, channels, inbox, calls, hooks, designs, flows, sends, ai, chat, money, billing, pay, open, connections, ...ROUTES]) await app.register(x);
  assets(app, WEB); await app.register(files, { root: WEB, cacheControl: false, setHeaders: (res, path) => { res.header('cache-control', path.includes('/fonts/') ? 'public, max-age=31536000, immutable' : 'no-cache') } });
  for (const u of ['/book/:slug', '/booking/:token']) app.get(u, async (r, p) => { await site(r); const to = await servicesAt(r); return to ? p.redirect(to) : p.sendFile('book.html') });
  return app;
}
