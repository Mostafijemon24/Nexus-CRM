// A pretend Docker for the tests of WordPress hosting. It remembers what it was asked and answers like the real parts did when they were tried.
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Engine, Exec, Ran, Run } from '../hoster/docker.ts';

const no = (status: number, m = 'No such thing') => Object.assign(new Error(m), { status }), eat = async (x: any) => { if (!x) return Buffer.alloc(0); if (typeof x === 'string') return Buffer.from(x); const l: Buffer[] = []; for await (const b of x) l.push(Buffer.from(b)); return Buffer.concat(l) }, ok = (out = ''): Ran => ({ code: 0, out, err: '' });
export function pretend() {
  const F = { boxes: new Map<string, any>(), nets: new Map<string, Set<string>>(), vols: new Set<string>(), calls: [] as string[], runs: [] as { site: string; what: string; cmd: string[]; env: string[]; user?: string; stdin: string; mounts: any[]; net?: string }[], sql: [] as string[], about: new Map<string, any>(), files: new Map<string, string>(), sizes: new Map<string, number>(), /** What waits in WordPress. */ update: null as string | null, fail: new Set<string>(), broken: new Set<string>(), slow: null as null | Promise<void> };
  const info = (site: string) => ({ version: '7.2', core: null, asked: 1, php: (F.boxes.get('wh-' + site)?.body.Image || 'php8.3').replace(/^.*php/, '').replace(/-.*/, '') + '.1', title: 'A website', locale: 'en_US', hidden: false, plugins: [{ slug: 'akismet', name: 'Akismet', version: '1', on: false, update: F.update }], themes: [{ slug: 'ipsum', name: 'Ipsum', version: '1.0', on: true, parent: false, update: null }], admins: [{ id: 1, login: 'dana.site', email: 'd@x.example' }] });
  const E: Engine = {
    async json(m, p, b: any) {
      F.calls.push(m + ' ' + p); const u = new URL(p, 'http://d'), s = u.pathname.split('/').filter(Boolean), [k, n, a] = s as [string, string, string];
      if (k === 'images') return m === 'GET' ? {} : ''; if (k === 'info') return { NCPU: 4, MemTotal: 16e9 }; if (k === 'version') return { Version: '29' }; if (k === 'system') return { Volumes: [...F.vols].map(v => ({ Name: v, UsageData: { Size: F.sizes.get(v) ?? 50e6 } })) };
      if (k === 'networks') { if (n === 'create') { F.nets.set(b.Name, new Set()); return {} } const N = F.nets.get(n); if (!N) throw no(404); if (a === 'connect') N.add(b.Container); if (a === 'disconnect') N.delete(b.Container); if (m === 'DELETE') F.nets.delete(n); return {} }
      if (k === 'volumes') { if (n === 'create') F.vols.add(b.Name); else if (!F.vols.delete(n)) throw no(404); return {} }
      if (n === 'json') return []; if (n === 'create') { F.boxes.set(u.searchParams.get('name')!, { body: b, on: false }); return {} } const x = F.boxes.get(n); if (!x) throw no(404); if (m === 'DELETE') F.boxes.delete(n); if (a === 'start') x.on = true; if (a === 'stop') x.on = false; if (a === 'stats') return { memory_stats: { usage: 9e7, stats: {} }, networks: {} }; return { State: { Running: x.on }, Config: { Labels: x.body.Labels } };
    },
    async text() { return 'GET /?nexus_login=abc123 200\n127.0.0.1 "OPTIONS *" (internal dummy connection)\nPHP Warning: x' },
    async exec(name, cmd, o: Exec = {}) {
      const text = (await eat(o.stdin)).toString(); if (name === 'wh-db') { F.sql.push(text); if (/information_schema/.test(text)) return ok([...F.vols].map(v => v.replace('wh-', 'wh') + '\t1000000').join('\n')); if (/blog_public';$/.test(text) && /SELECT/.test(text)) return ok('1\n'); if (/usermeta/.test(text) && /SELECT/.test(text)) return ok('1\n'); if (/SHOW TABLES/.test(text)) return ok('abc_options\nabc_posts\nabc_usermeta\n'); if (/IN \('siteurl'/.test(text)) return ok('https://old.example\n'); return ok() }
      F.runs.push({ site: name.slice(3), what: 'exec', cmd, env: o.env || [], user: o.user, stdin: text, mounts: [] }); const key = (p: string) => name + p.replace('/var/www/html', '');
      if (cmd[0] === 'find') return ok('d\t4096\t1700000000.0\twp-content\0f\t12\t1700000000.0\todd\tname.txt\0'); if (cmd[0] === 'head' || cmd[0] === 'cat') { const t = F.files.get(key(cmd.at(-1)!)); if (t === undefined) return { code: 1, out: '', err: '' }; if (o.out) { o.out.write(t); return ok() } return ok(t) } if (cmd[0] === 'test') return { code: cmd[1] === '-s' ? 0 : F.files.has(key(cmd.at(-1)!)) ? 0 : 1, out: '', err: '' }; if (cmd[0] === 'sh' && /nexus-new/.test(cmd[2]!)) F.files.set(key(cmd[4]!), text); if (cmd[0] === 'rm') F.files.delete(key(cmd.at(-1)!)); return ok();
    },
    async run(o: Run) {
      const site = o.labels?.['nexus.site'] || '', script = o.entry?.[2] || '', e = Object.fromEntries((o.env || []).map(x => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)])), raw = await eat(o.stdin); F.runs.push({ site, what: o.entry![0]!, cmd: o.cmd, env: o.env || [], user: o.user, stdin: raw.length < 3e4 ? raw.toString() : '', mounts: o.mounts || [], net: o.net }); if (F.slow) await F.slow;
      if (o.entry![0] === 'wp') { const c = o.cmd.join(' '); for (const f of F.fail) if (c.startsWith(f)) return { code: 1, out: '', err: 'Error: ' + f }; if (c.startsWith('eval-file - --') || c.startsWith('eval-file - fresh')) return ok(`noise\n@@NEXUS@@${JSON.stringify(info(site))}@@END@@`); if (c.startsWith('user application-password create')) return ok('Abcd1234Abcd1234Abcd1234\n'); if (c.startsWith('plugin update')) { const v = F.update; F.update = null; return ok(v ? JSON.stringify([{ name: 'akismet', old_version: '1', new_version: v, status: 'Updated' }]) : '[]') } return ok() }
      if (/mariadb-dump/.test(script)) { await new Promise<void>(r => (o.out as any).write(gzipSync(e.ABOUT!), () => r())); return ok() } if (/case "\$KIND"/.test(script)) { try { F.about.set(site, gunzipSync(raw).toString()) } catch { F.about.set(site, '') } return ok() } if (/nexus\.json; tail/.test(script)) return ok(F.about.get(site) || '{}'); if (/WHAT/.test(script)) return ok(); if (/echo database/.test(script)) return ok('files\ndatabase\n'); return ok();
    },
  };
  const probe = async (host: string) => ({ status: F.broken.has(host) ? 500 : 200, text: 'Hello', ms: 40 });
  return { F, E, probe };
}
