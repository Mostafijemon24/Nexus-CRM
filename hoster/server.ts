// The narrow door of this service. Every request must be signed by the CRM. There is no way to send a command, a path of this machine or an image name.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { rename, rm, stat, statfs } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Bad, path as cleanPath, uuid } from './checks.ts';
import { DockerError } from './docker.ts';
import { checker, EMPTY } from './sign.ts';
import type { Hoster } from './sites.ts';

type C = { q: URLSearchParams; b: any; m: string[]; req: IncomingMessage; res: ServerResponse; hash: string };
type R = (c: C) => Promise<unknown>;
const RAW = Symbol('sent');
export function serve(H: Hoster) {
  const check = checker(H.conf.key), D = H.conf.data, same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  /** Takes a file in. It only counts when its fingerprint is the signed one. */
  const take = async (c: C, to: string, max: number) => {
    const f = await statfs(D), h = createHash('sha256'); let n = 0; const room = Math.min(max, Math.max(0, f.bavail * f.bsize - 2e9)), tmp = to + '.part';
    try { await pipeline(c.req, new Transform({ transform(b, _e, ok) { n += b.length; if (n > room) return ok(new Bad('This file is too large for this server', 413)); h.update(b); ok(null, b) } }), createWriteStream(tmp, { mode: 0o600 })); if (!same(h.digest('hex'), c.hash)) throw new Bad('The file did not arrive complete'); await rename(tmp, to) } catch (e) { await rm(tmp, { force: true }); throw e } return n;
  };
  const send = async (res: ServerResponse, file: string) => { const s = await stat(file).catch(() => { throw new Bad('This backup is not on the server any more', 410) }); res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': s.size }); await pipeline(createReadStream(file), res); return RAW };
  const ID = '([0-9a-f]{16})', U = '([0-9a-f-]{36})', A = H.act, routes: [string, RegExp, R, ('file' | '')?][] = [
    ['GET', /^\/v1\/info$/, () => A.info_()], ['GET', /^\/v1\/sites$/, async () => H.sites().map(H.look)], ['GET', new RegExp(`^/v1/tasks/${U}$`), async c => H.task(c.m[1]!)],
    ['POST', new RegExp(`^/v1/sites/${ID}/tasks/${U}/(create|clone|backup|restore|import|push|update|extra|php|address|remove)$`), async c => H.start(c.m[1]!, c.m[3]!, c.m[2]!, c.b)],
    ['GET', new RegExp(`^/v1/sites/${ID}$`), async c => H.look(H.get(c.m[1]))], ['POST', new RegExp(`^/v1/sites/${ID}/set$`), c => A.set(c.m[1]!, c.b)], ['POST', new RegExp(`^/v1/sites/${ID}/restart$`), c => A.restart(c.m[1]!)], ['GET', new RegExp(`^/v1/sites/${ID}/info$`), c => A.info(c.m[1]!, c.q.get('fresh') === '1')], ['GET', new RegExp(`^/v1/sites/${ID}/check$`), c => A.check(c.m[1]!)],
    ['POST', new RegExp(`^/v1/sites/${ID}/login$`), c => A.login(c.m[1]!, c.b.user)], ['POST', new RegExp(`^/v1/sites/${ID}/app$`), c => A.app(c.m[1]!)], ['POST', new RegExp(`^/v1/sites/${ID}/password$`), c => A.password(c.m[1]!, c.b.user, c.b.password)], ['POST', new RegExp(`^/v1/sites/${ID}/cache$`), c => A.cache(c.m[1]!)], ['GET', new RegExp(`^/v1/sites/${ID}/logs$`), c => A.logs(c.m[1]!)], ['GET', new RegExp(`^/v1/sites/${ID}/usage$`), c => A.usage(c.m[1]!)],
    ['GET', new RegExp(`^/v1/sites/${ID}/files$`), c => A.files.list(c.m[1]!, c.q.get('path') || '')], ['GET', new RegExp(`^/v1/sites/${ID}/text$`), c => A.files.read(c.m[1]!, c.q.get('path'))], ['POST', new RegExp(`^/v1/sites/${ID}/text$`), c => A.files.write(c.m[1]!, c.b.path, String(c.b.text ?? ''))], ['POST', new RegExp(`^/v1/sites/${ID}/folder$`), c => A.files.folder(c.m[1]!, c.b.path)], ['POST', new RegExp(`^/v1/sites/${ID}/move$`), c => A.files.move(c.m[1]!, c.b.path, c.b.to)], ['POST', new RegExp(`^/v1/sites/${ID}/unlink$`), c => A.files.remove(c.m[1]!, c.b.path)],
    ['PUT', new RegExp(`^/v1/sites/${ID}/file$`), async c => { const p = cleanPath(c.q.get('path')), t = H.upload(crypto.randomUUID()); try { await take(c, t, 64e6); return await A.files.write(c.m[1]!, p, createReadStream(t)) } finally { await rm(t, { force: true }) } }, 'file'],
    ['GET', new RegExp(`^/v1/sites/${ID}/file$`), async c => { const go = await A.files.send(c.m[1]!, c.q.get('path'), c.res); c.res.writeHead(200, { 'content-type': 'application/octet-stream' }); await go(); c.res.end(); return RAW }],
    ['GET', new RegExp(`^/v1/sites/${ID}/copies$`), c => A.copies.list(c.m[1]!)], ['GET', new RegExp(`^/v1/sites/${ID}/copies/${U}$`), c => send(c.res, A.copies.path(c.m[1]!, c.m[2]!))], ['DELETE', new RegExp(`^/v1/sites/${ID}/copies/${U}$`), c => A.copies.remove(c.m[1]!, c.m[2]!)],
    ['PUT', new RegExp(`^/v1/uploads/${U}$`), async c => ({ size: await take(c, H.upload(uuid(c.m[1])), 50e9) }), 'file'], ['DELETE', new RegExp(`^/v1/uploads/${U}$`), async c => { await rm(H.upload(c.m[1]), { force: true }); return {} }],
  ];
  const json = (res: ServerResponse, status: number, o: unknown) => { const b = Buffer.from(JSON.stringify(o)); res.writeHead(status, { 'content-type': 'application/json', 'content-length': b.length }); res.end(b) };
  const body = async (req: IncomingMessage, hash: string) => { const l: Buffer[] = []; let n = 0; for await (const d of req) { n += d.length; if (n > 2e6) throw new Bad('This is too much at once', 413); l.push(d) } const b = Buffer.concat(l); if (!same(createHash('sha256').update(b).digest('hex'), hash)) throw new Bad('This request is not signed', 401); if (!b.length) return {}; try { const o = JSON.parse(b.toString('utf8')); if (o && typeof o === 'object' && !Array.isArray(o)) return o } catch {} throw new Bad('This request is not right') };
  const server = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://x'), m = req.method || 'GET'; try {
      if (m === 'GET' && u.pathname === '/health') return json(res, 200, { ok: true }); if (m === 'GET' && u.pathname === '/ask') return json(res, H.known(String(u.searchParams.get('domain') || '').toLowerCase()) ? 200 : 404, {});
      const hash = check(m, req.url || '/', req.headers); if (hash === null) return json(res, 401, { error: 'This request is not signed' });
      for (const [k, re, f, kind] of routes) { const x = k === m && re.exec(u.pathname); if (!x) continue; if (m === 'GET' && hash !== EMPTY) throw new Bad('This request is not right'); const b = kind === 'file' || m === 'GET' ? {} : await body(req, hash), r = await f({ q: u.searchParams, b, m: x as unknown as string[], req, res, hash }); return r === RAW ? undefined : json(res, 200, r ?? {}) } json(res, 404, { error: 'This is not known here' });
    } catch (e: any) { if (!(e instanceof Bad)) console.error(m, u.pathname, e.message); if (res.headersSent) return void res.destroy(); json(res, e instanceof Bad ? e.status : e instanceof DockerError ? 502 : 500, { error: e instanceof Bad || e instanceof Error ? e.message.slice(0, 500) : 'Unknown problem' }) }
  });
  server.requestTimeout = 6 * 3600_000; server.headersTimeout = 30_000; return server;
}
