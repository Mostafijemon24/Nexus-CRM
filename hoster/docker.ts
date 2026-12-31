// Talks to Docker over its socket, with the Docker Engine API (v1.44, Docker 25 or newer). Commands are always lists of words and never pass through a shell of this machine.
import { request, type ClientRequest } from 'node:http';
import type { Duplex, Readable, Writable } from 'node:stream';

export type Mount = { Type: 'volume'; Source: string; Target: string; ReadOnly?: boolean };
export type Job = { stdin?: Readable | string; /** Where the output goes. Without it the output comes back as text. */ out?: Writable; ms?: number; /** The most text that is kept. */ max?: number };
export type Run = Job & { image: string; cmd: string[]; entry?: string[]; env?: string[]; user?: string; net?: string; mounts?: Mount[]; memory?: number; cpus?: number; labels?: Record<string, string>; /** A place in memory for files that are in work. */ tmp?: string };
export type Exec = Job & { env?: string[]; user?: string; dir?: string };
export type Ran = { code: number; out: string; err: string };
export class DockerError extends Error { status: number; constructor(m: string, status = 0) { super(m); this.status = status } }
/** What the rest of this service needs. The tests bring one that only pretends. */
export type Engine = { json(method: string, path: string, body?: unknown): Promise<any>; text(path: string, max?: number): Promise<string>; run(o: Run): Promise<Ran>; exec(name: string, cmd: string[], o?: Exec): Promise<Ran> };

/** The locks that every container of a customer gets: no rights of the kernel, no new rights, a number of processes, memory and processor time. */
export const locked = (o: { memory: number; cpus: number; mounts?: Mount[]; net?: string }) => ({
  NetworkMode: o.net || 'none', Mounts: o.mounts || [], Memory: o.memory * 1048576, MemorySwap: o.memory * 1048576, NanoCpus: Math.round(o.cpus * 1e9), PidsLimit: 256, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'], Init: true, Privileged: false,
  LogConfig: { Type: 'json-file', Config: { 'max-size': '5m', 'max-file': '2' } },
});
const API = '/v1.44', part = (o: any) => Buffer.from(JSON.stringify(o));

/** Splits the joined stream of Docker into output and errors: 1 byte says which, 3 are empty, 4 give the length. */
export function split(on: (which: number, b: Buffer) => void) {
  let rest: Buffer = Buffer.alloc(0), left = 0, which = 1;
  return (b: Buffer) => { rest = rest.length ? Buffer.concat([rest, b]) : b; for (;;) { if (!left) { if (rest.length < 8) return; which = rest[0]!; left = rest.readUInt32BE(4); rest = rest.subarray(8); if (!left) continue } if (!rest.length) return; const x = rest.subarray(0, left); rest = rest.subarray(x.length); left -= x.length; on(which, x) } };
}
export function docker(socketPath = process.env.DOCKER_SOCKET || '/var/run/docker.sock'): Engine {
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): ClientRequest => { const b = body === undefined ? null : part(body), r = request({ socketPath, method, path: API + path, headers: { host: 'docker', ...(b ? { 'content-type': 'application/json', 'content-length': String(b.length) } : {}), ...headers } }); if (b) r.write(b); r.end(); return r };
  const raw = (method: string, path: string, body?: unknown, max = 32e6, ms = /\/wait$/.test(path) ? 6 * 3600_000 : 600_000) => new Promise<{ status: number; body: Buffer }>((ok, no) => { const r = send(method, path, body), t = setTimeout(() => r.destroy(new DockerError('Docker did not answer')), ms); r.on('error', e => { clearTimeout(t); no(e instanceof DockerError ? e : new DockerError('Docker is not running: ' + e.message)) }).on('response', s => { const l: Buffer[] = []; let n = 0; s.on('data', d => { if (n < max) { l.push(d); n += d.length } }).on('end', () => { clearTimeout(t); ok({ status: s.statusCode || 0, body: Buffer.concat(l) }) }).on('error', no) }) });
  const json = async (method: string, path: string, body?: unknown) => { const r = await raw(method, path, body), t = r.body.toString('utf8'); if (r.status >= 400) { let m = t; try { m = JSON.parse(t).message || t } catch {} throw new DockerError(m.slice(0, 500), r.status) } try { return JSON.parse(t) } catch { return t } };
  /** Opens the two-way stream of a container or a command in it. */
  const join = (path: string, body: unknown, o: Job) => new Promise<{ end: Promise<{ out: string; err: string }>; socket: Duplex }>((ok, no) => {
    const r = send('POST', path, body, { connection: 'Upgrade', upgrade: 'tcp' }); r.on('error', no); r.on('response', s => { let t = ''; s.on('data', d => { t += d }); s.on('end', () => no(new DockerError(t.slice(0, 300) || 'Docker refused this', s.statusCode))) });
    r.on('upgrade', (_s, socket, head) => {
      let out = '', err = '', wait = false; const max = o.max ?? 4e6, dec = new TextDecoder('utf-8', { fatal: false });
      const end = new Promise<{ out: string; err: string }>((yes, bad) => {
        const take = split((w, b) => { if (w === 2) { if (err.length < 20_000) err += b.toString('utf8') } else if (o.out) { if (!o.out.write(b) && !wait) { wait = true; socket.pause(); o.out.once('drain', () => { wait = false; socket.resume() }) } } else if (out.length < max) out += dec.decode(b, { stream: true }) });
        o.out?.on('error', e => { socket.destroy(); bad(e) }); if (head.length) take(head); socket.on('data', take); socket.on('error', bad); socket.on('close', () => yes({ out, err })); socket.on('end', () => yes({ out, err }));
      }); end.catch(() => {});
      ok({ end, socket });
    });
  });
  const feed = (socket: Duplex, o: Job) => { if (typeof o.stdin === 'string') socket.end(o.stdin); else if (o.stdin) { o.stdin.on('error', () => socket.destroy()); o.stdin.pipe(socket) } };
  const timed = async <T>(ms: number, stop: () => void, f: Promise<T>): Promise<T> => { let t: any; try { return await Promise.race([f, new Promise<never>((_o, no) => { t = setTimeout(() => { stop(); no(new DockerError('This took too long and was stopped')) }, ms) })]) } finally { clearTimeout(t) } };
  return {
    json, text: async (path, max = 2e6) => { const r = await raw('GET', path, undefined, max * 2); if (r.status >= 400) throw new DockerError(r.body.toString('utf8').slice(0, 300), r.status); let s = ''; split((_w, b) => { s += b.toString('utf8') })(r.body); return s.slice(-max) },
    async run(o) {
      const input = o.stdin !== undefined, H: any = { ...locked({ memory: o.memory || 512, cpus: o.cpus || 1, mounts: o.mounts, net: o.net }), ...(o.tmp ? { Tmpfs: { [o.tmp]: 'rw,nosuid,nodev,size=64m,mode=1777' } } : {}) };
      const c = await json('POST', '/containers/create', { Image: o.image, Cmd: o.cmd, ...(o.entry ? { Entrypoint: o.entry } : {}), Env: o.env || [], User: o.user || '33:33', Labels: { 'nexus.hoster': 'tool', ...o.labels }, AttachStdin: input, AttachStdout: true, AttachStderr: true, OpenStdin: input, StdinOnce: input, Tty: false, HostConfig: H });
      try {
        const s = await join(`/containers/${c.Id}/attach?stream=1&stdout=1&stderr=1${input ? '&stdin=1' : ''}`, undefined, o); await json('POST', `/containers/${c.Id}/start`); feed(s.socket, o);
        return await timed(o.ms || 120_000, () => s.socket.destroy(), (async () => { const w = await json('POST', `/containers/${c.Id}/wait`), t = await s.end; return { code: w.StatusCode as number, ...t } })());
      } finally { await json('DELETE', `/containers/${c.Id}?force=1&v=1`).catch(() => {}) }
    },
    async exec(name, cmd, o = {}) {
      const input = o.stdin !== undefined, e = await json('POST', `/containers/${name}/exec`, { AttachStdin: input, AttachStdout: true, AttachStderr: true, Tty: false, Cmd: cmd, Env: o.env || [], ...(o.user ? { User: o.user } : {}), ...(o.dir ? { WorkingDir: o.dir } : {}) });
      const s = await join(`/exec/${e.Id}/start`, { Detach: false, Tty: false }, o); feed(s.socket, o); const t = await timed(o.ms || 60_000, () => s.socket.destroy(), s.end), i = await json('GET', `/exec/${e.Id}/json`); return { code: i.ExitCode ?? -1, ...t };
    },
  };
}
