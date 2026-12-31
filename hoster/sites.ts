// WordPress sites on this server: what each one is made of, and the work on them.
// A site is: one container (wh-<id>), one volume with its files, one inner network of its own, and one database with a user that may see nothing else. Names are always made from the number of the site, never from what somebody typed.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import * as K from './checks.ts';
import { Bad } from './checks.ts';
import type { Conf } from './conf.ts';
import { DockerError, locked, type Engine, type Exec, type Mount, type Ran, type Run } from './docker.ts';

export type Site = { id: string; host: string; hosts: string[]; php: string; memory: number; cpus: number; disk: number; prefix: string; pass: string; state: 'up' | 'stopped' | 'suspended'; maintenance: string | null; xmlrpc: boolean; staging: boolean; full: boolean; slot: number; size: number; db: number; src: string; mail: { url: string; key: string } | null; made: string; ready: boolean };
export type Probe = (host: string, path: string) => Promise<{ status: number; text: string; ms: number }>;
export type Task = { id: string; site: string; kind: string; step: string; state: 'Running' | 'Done' | 'Failed'; error: string | null; result: any; at: string; ended: string | null };
type Step = (s: string) => void;
const HTML = '/var/www/html', MB = 1048576, asset = (n: string) => readFileSync(new URL('./php/' + n, import.meta.url), 'utf8');
const PLUGIN = asset('nexus-connect.php'), INFO = asset('info.php'), STARTER = asset('starter.php'), UID = '33:33';

/* Scripts that run inside a container of the site itself. Values only come in through the environment, always in quotes. */
const DUMP = `set -euo pipefail; umask 077; W=$(mktemp -d /var/tmp/w.XXXXXX); printf '%s' "$ABOUT" > "$W/nexus.json"
MYSQL_PWD="$WORDPRESS_DB_PASSWORD" mariadb-dump -h db -u "$WORDPRESS_DB_USER" --skip-ssl --single-transaction --quick --no-tablespaces --default-character-set=utf8mb4 "$WORDPRESS_DB_NAME" > "$W/db.sql"
cd /var/www; set +e; tar -c --warning=no-file-changed --exclude=html/.nexus-in --exclude=html/.nexus-in.zip --exclude=html/wp-content/cache -f - -C "$W" nexus.json db.sql -C /var/www html | gzip -c -5; R=("\${PIPESTATUS[@]}"); set -e; [ "\${R[0]}" -le 1 ] && [ "\${R[1]}" -eq 0 ]`;
const UNPACK = `set -euo pipefail; umask 022; cd ${HTML}; rm -rf .nexus-in .nexus-in.zip; mkdir .nexus-in; trap 'c=$?; [ $c -eq 0 ] || rm -rf .nexus-in .nexus-in.zip' EXIT
T() { tar -xf - -C .nexus-in --no-same-owner --no-same-permissions; }
case "$KIND" in
  gz) gzip -dc | head -c "$MOST" | T;;
  tar) head -c "$MOST" | T;;
  sql) head -c "$MOST" > .nexus-in/db.sql;;
  sqlgz) gzip -dc | head -c "$MOST" > .nexus-in/db.sql;;
  zip) head -c "$MOST" > .nexus-in.zip; n=$(unzip -l .nexus-in.zip | tail -n 1 | awk '{print $1}'); [ "\${n:-0}" -le "$MOST" ] || { echo "This archive is larger than the space of the website" >&2; exit 9; }; unzip -q -o .nexus-in.zip -d .nexus-in; rm -f .nexus-in.zip;;
esac`;
/** Finds the files and the database in an archive of another hosting company, and brings them to one shape. */
const SORT = `set -euo pipefail; export LC_ALL=C; cd ${HTML}/.nexus-in; find . -type l -delete; find . ! -type f ! -type d -delete; chmod -R u+rwX .
[ -f db.sql ] || { S=$(find . -maxdepth 7 -type f \\( -name '*.sql' -o -name '*.sql.gz' \\) -not -path '*/wp-content/plugins/*' -not -path '*/wp-content/themes/*' -size +1k -printf '%s\\t%p\\n' | sort -rn | head -n 1 | cut -f2-); if [ -n "$S" ]; then case "$S" in *.gz) gzip -dc "$S" | head -c "$MOST" > db.sql;; *) mv "$S" db.sql;; esac; fi; }
W=$(find . -maxdepth 7 -type d -name wp-content -printf '%d\\t%p\\n' | sort -n | head -n 1 | cut -f2-); if [ -n "$W" ] && [ "$W" != ./html/wp-content ]; then mkdir -p html; mv "$W" html/wp-content; fi
[ -d html/wp-content ] && echo files; [ -s db.sql ] && echo database; exit 0`;
/** Puts what was unpacked in the place of what is there. WHAT: all, files (of a move: only wp-content) or design (plugins and themes). */
const SWAP = `set -euo pipefail; cd ${HTML}; N=.nexus-in/html
case "$WHAT" in
  all) [ -f "$N/wp-includes/version.php" ] || { echo "The files of WordPress are missing in this copy" >&2; exit 9; }; [ -z "\${KEEP:-}" ] || { rm -f "$N/wp-config.php"; [ ! -f wp-config.php ] || cp wp-config.php "$N/wp-config.php"; }; find . -mindepth 1 -maxdepth 1 ! -name .nexus-in -exec rm -rf {} +; find "$N" -mindepth 1 -maxdepth 1 -exec mv -t . {} +;;
  files) if [ -d "$N/wp-content" ]; then rm -f "$N"/wp-content/{object-cache,advanced-cache,db}.php; rm -rf "$N"/wp-content/cache "$N"/wp-content/upgrade; find "$N/wp-content" -maxdepth 2 -path '*/mu-plugins/*' \\( -iname 'hostinger*' -o -iname 'endurance*' -o -iname 'wpengine*' -o -iname 'mu-plugin.php' -o -iname 'kinsta*' -o -iname 'pantheon*' -o -iname 'gd-*' -o -iname 'sso.php' -o -iname 'wpcom*' \\) -exec rm -rf {} +; for d in themes plugins; do mkdir -p "$N/wp-content/$d"; done; cp -an wp-content/themes/twenty* "$N/wp-content/themes/" 2>/dev/null || true; rm -rf wp-content; mv "$N/wp-content" wp-content; fi;;
  design) for d in plugins themes; do [ -d "$N/wp-content/$d" ] || continue; rm -rf "wp-content/$d"; mv "$N/wp-content/$d" "wp-content/$d"; done;;
esac`;
const LOAD = `set -euo pipefail; export LC_ALL=C; cd ${HTML}; [ -s .nexus-in/db.sql ]; sed -E -e '/^([Cc][Rr][Ee][Aa][Tt][Ee] [Dd][Aa][Tt][Aa][Bb][Aa][Ss][Ee]|[Uu][Ss][Ee] \`|[Uu][Ss][Ee] [a-zA-Z0-9_]+;)/d' -e '/^SET @@(GLOBAL|SESSION)\\.(GTID_PURGED|SQL_LOG_BIN)/d' -e '/^(CREATE |\\/\\*!)/s/DEFINER=\`[^\`]*\`@\`[^\`]*\`//g' .nexus-in/db.sql | MYSQL_PWD="$WORDPRESS_DB_PASSWORD" mariadb --sandbox --skip-ssl --default-character-set=utf8mb4 -h db -u "$WORDPRESS_DB_USER" "$WORDPRESS_DB_NAME"`;
const TIDY = `cd ${HTML} && rm -rf .nexus-in .nexus-in.zip`;

/** What stands at the front of a file says what it is, not its name. */
export async function kindOf(file: string): Promise<'gz' | 'tar' | 'zip' | 'sql' | 'sqlgz' | null> {
  const f = await open(file); let b: Buffer; try { b = Buffer.alloc(560); const { bytesRead } = await f.read(b, 0, 560, 0); b = b.subarray(0, bytesRead) } finally { await f.close() } if (b[0] === 0x1f && b[1] === 0x8b) { const { createGunzip } = await import('node:zlib'), g = createReadStream(file, { end: 65535 }).pipe(createGunzip()); const h = await new Promise<Buffer>(ok => { const l: Buffer[] = []; let n = 0; g.on('data', d => { l.push(d); n += d.length; if (n > 560) { g.destroy() } }); g.on('error', () => ok(Buffer.concat(l))); g.on('close', () => ok(Buffer.concat(l))) }); return h.subarray(257, 262).toString() === 'ustar' ? 'gz' : sql(h) ? 'sqlgz' : 'gz' }
  if (b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))) return 'zip'; if (b.subarray(257, 262).toString() === 'ustar') return 'tar'; return sql(b) ? 'sql' : null;
}
const sql = (b: Buffer) => !b.includes(0) && /^\s*(--|\/\*|SET |CREATE |DROP |INSERT |START |BEGIN|#)/i.test(b.toString('utf8').replace(/^\ufeff/, ''));

export function hoster(E: Engine, C: Conf, o: { probe?: Probe; wait?: number } = {}) {
  const S = new Map<string, Site>(), T = new Map<string, Task>(), P = { sites: join(C.data, 'sites'), tasks: join(C.data, 'tasks'), copies: join(C.data, 'copies'), work: join(C.data, 'work') }, sleep = (ms: number) => new Promise(r => setTimeout(r, Math.min(ms, o.wait ?? ms)));
  const image = { php: (v: string) => `wordpress:${C.wordpress}-php${v}-apache`, cli: (v: string) => `wordpress:cli-${C.cli}-php${v}`, db: 'mariadb:' + C.mariadb, gate: 'caddy:' + C.caddy }, name = (id: string) => 'wh-' + K.siteId(id), dbName = (id: string) => 'wh' + K.siteId(id), own = (id: string) => ({ 'nexus.hoster': 'site', 'nexus.site': id });
  const put = async (path: string, text: string, mode = 0o600) => { const t = `${path}.${randomBytes(4).toString('hex')}.new`; await writeFile(t, text, { mode }); await rename(t, path) }, save = (s: Site) => put(join(P.sites, s.id + '.json'), JSON.stringify(s));
  const get = (id: unknown): Site => S.get(K.siteId(id)) || (() => { throw new Bad('This website is not on this server', 404) })();
  const good = (r: Ran, what: string) => { if (r.code !== 0) throw new Error(`${what}: ${(r.err || r.out).replace(/\s+/g, ' ').trim().slice(-300) || 'it stopped with ' + r.code}`); return r };
  let root = '';

  /* ---- The database server ---- */
  /** As the owner of the database server. The text is only ever made from site numbers, checked table prefixes and hexadecimal passwords. */
  const asRoot = async (q: string, max = 4e6) => good(await E.exec('wh-db', ['mariadb', '-uroot', '--batch', '--skip-column-names', '--default-character-set=utf8mb4'], { env: ['MYSQL_PWD=' + root], stdin: q, max, ms: 120_000 }), 'The database refused this').out;
  const lines = (t: string) => t.split('\n').filter(Boolean).map(l => l.split('\t'));
  const pulled = new Set<string>(), pull = async (img: string) => { if (pulled.has(img)) return; try { await E.json('GET', `/images/${encodeURIComponent(img)}/json`) } catch (e: any) { if (e.status !== 404) throw e; const [n, t] = img.split(':'), a = String(await E.json('POST', `/images/create?fromImage=${encodeURIComponent('docker.io/library/' + n)}&tag=${encodeURIComponent(t!)}`) ?? ''); const bad = /"error":"([^"]+)"/.exec(typeof a === 'string' ? a : JSON.stringify(a)); if (bad) throw new Error('This part of WordPress could not be loaded: ' + bad[1]!.slice(0, 200)) } pulled.add(img) };
  const there = async (n: string) => { try { return await E.json('GET', `/containers/${n}/json`) } catch (e: any) { if (e.status === 404) return null; throw e } };
  const make = async (n: string, body: any) => { await E.json('DELETE', `/containers/${n}?force=1`).catch((e: any) => { if (e.status !== 404) throw e }); await E.json('POST', `/containers/create?name=${n}`, body); await E.json('POST', `/containers/${n}/start`) };
  /** Only the CRM's own front door, on the network we share with it, may say who a visitor is. A website next door asks from another network. */
  let near: string[] = []; const nearby = async () => { near = ((await E.json('GET', '/networks/' + C.front).catch(() => null))?.IPAM?.Config || []).map((x: any) => String(x.Subnet || '')).filter((x: string) => /^[0-9a-f.:]+\/\d+$/i.test(x)) };
  const netOf = async (n: string, body: any) => { try { await E.json('GET', '/networks/' + n) } catch (e: any) { if (e.status !== 404) throw e; await E.json('POST', '/networks/create', { Name: n, Driver: 'bridge', ...body }) } };
  const link = async (net: string, c: string, alias?: string) => { try { await E.json('POST', `/networks/${net}/connect`, { Container: c, EndpointConfig: alias ? { Aliases: [alias] } : {} }) } catch (e: any) { if (!/already exists|already attached/i.test(e.message)) throw e } };

  async function base() {
    await netOf(C.front, { Labels: { 'nexus.hoster': 'front' } }); const db = await there('wh-db'), wantDb = image.db + ':' + C.dbMemory; await pull(image.db);
    if (!db || db.Config?.Labels?.['nexus.v'] !== wantDb) await make('wh-db', {
      Image: image.db, Labels: { 'nexus.hoster': 'db', 'nexus.v': wantDb }, Env: ['MARIADB_ROOT_PASSWORD=' + root, 'MARIADB_ROOT_HOST=localhost', 'MARIADB_AUTO_UPGRADE=1'], Cmd: ['mariadbd', '--local-infile=0', '--skip-name-resolve', '--symbolic-links=0', '--max-connections=400', `--innodb-buffer-pool-size=${Math.round(C.dbMemory / 2)}M`],
      HostConfig: { ...locked({ memory: C.dbMemory, cpus: 2, net: C.front, mounts: [{ Type: 'volume', Source: 'wh-db', Target: '/var/lib/mysql' }] }), PidsLimit: 1024, CapAdd: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'], RestartPolicy: { Name: 'unless-stopped' } },
    }); else if (!db.State?.Running) await E.json('POST', '/containers/wh-db/start');
    for (let i = 0; ; i++) { try { await asRoot('select 1;'); break } catch (e) { if (i > 60) throw e; await sleep(1000) } }
    // The database does not stay in the front network: only the networks of the sites reach it.
    await E.json('POST', `/networks/${C.front}/disconnect`, { Container: 'wh-db', Force: true }).catch(() => {});
    await front(); const gate = await there('wh-gate'), wantGate = image.gate + (C.tls ? ':tls' : ''); await pull(image.gate);
    if (!gate || gate.Config?.Labels?.['nexus.v'] !== wantGate) await make('wh-gate', {
      Image: image.gate, Labels: { 'nexus.hoster': 'gate', 'nexus.v': wantGate }, Cmd: ['caddy', 'run', '--config', '/wpgate/Caddyfile', '--adapter', 'caddyfile'], ...(C.tls ? { ExposedPorts: { '80/tcp': {}, '443/tcp': {}, '443/udp': {} } } : {}),
      HostConfig: { ...locked({ memory: 384, cpus: 1, net: C.front, mounts: [{ Type: 'volume', Source: C.gateVolume, Target: '/wpgate', ReadOnly: true }, { Type: 'volume', Source: 'wh-gate', Target: '/data' }] }), PidsLimit: 512, CapAdd: ['NET_BIND_SERVICE'], RestartPolicy: { Name: 'unless-stopped' }, ...(C.tls ? { PortBindings: { '80/tcp': [{ HostPort: '80' }], '443/tcp': [{ HostPort: '443' }], '443/udp': [{ HostPort: '443' }] } } : {}) },
    }); else if (!gate.State?.Running) await E.json('POST', '/containers/wh-gate/start');
    for (const s of S.values()) await wire(s).catch(e => console.error('network of ' + s.id + ':', e.message));
  }
  /** The network of a site: the site, the database and the front door. Nobody else. */
  async function wire(s: Site) {
    const a = s.slot * 16, sub = `${C.net}.${a >> 8}.${a & 255}/28`; await netOf(name(s.id), { Labels: own(s.id), IPAM: { Config: [{ Subnet: sub }] }, EnableIPv6: false }); await link(name(s.id), 'wh-db', 'db'); await link(name(s.id), 'wh-gate');
  }

  /* ---- The front door ---- */
  const page = (title: string, text: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${K.html(title)}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:17px/1.6 system-ui,sans-serif;background:#f6f7fb;color:#161a2b;text-align:center}main{padding:24px;max-width:520px}h1{font-size:26px;margin:0 0 8px}p{margin:0;white-space:pre-line}@media(prefers-color-scheme:dark){body{background:#10131f;color:#eef0f8}}</style><main><h1>${K.html(title)}</h1><p>${K.html(text)}</p></main></html>`;
  const caddyfile = () => {
    const shown = (f: string) => `rewrite * /pages/${f}.html\n\t\troot * /wpgate\n\t\tfile_server {\n\t\t\tstatus 503\n\t\t}`;
    const never = (s: Site) => `(?i)^/+(wp-content/+uploads/.*\\.(php\\d?|phtml|phar)(/|$)|wp-content/+(debug\\.log|cache/.*\\.php)|wp-config[^/]*$|wp-content/+mu-plugins/.*\\.php|readme\\.html$|license\\.txt$${s.xmlrpc ? '' : '|xmlrpc\\.php'})`;
    // Inside "route" the order is the written one: first what is never shown, then the notice, then the website.
    const inner = (s: Site) => `\troute {\n${s.state !== 'up' ? `\t\t${shown('off')}\n` : `\t\t@never path_regexp never ${never(s)}\n\t\trespond @never 403\n\t\t@dots {\n\t\t\tpath_regexp dots /\\.\n\t\t\tnot path /.well-known/*\n\t\t}\n\t\trespond @dots 403\n${s.maintenance !== null ? `\t\t@closed {\n\t\t\tnot header X-Nexus-Peek ${C.peek}\n\t\t\tnot header Cookie *wordpress_logged_in_*\n\t\t\tnot path /wp-admin* /wp-login.php /wp-includes/* /wp-content/*\n\t\t\tnot query nexus_login=*\n\t\t}\n\t\thandle @closed {\n\t\t\theader Retry-After 3600\n\t\t\t${shown(s.id)}\n\t\t}\n` : ''}\t\trequest_body {\n\t\t\tmax_size 80MB\n\t\t}\n\t\treverse_proxy ${name(s.id)}:80 {\n\t\t\theader_up X-Nexus-Client {client_ip}\n\t\t\theader_up X-Forwarded-Proto ${C.scheme}\n\t\t\theader_up -X-Nexus-Peek\n\t\t\theader_down -X-Powered-By\n\t\t\theader_down -Server\n\t\t}\n`}\t}\n${s.state === 'up' ? `\thandle_errors {\n\t\t${shown('wait')}\n\t}\n` : ''}`;
    const all = [...S.values()].filter(s => s.ready || s.state === 'up');
    return `{\n\tadmin localhost:2019\n${C.tls ? `\ton_demand_tls {\n\t\task http://${C.self}:${C.port}/ask\n\t}\n` : '\tauto_https off\n\tservers {\n\t\ttrusted_proxies static ' + (near.join(' ') || '127.0.0.1/32') + '\n\t}\n'}}\n${C.tls ? `https://${C.zone} {\n\ttls {\n\t\ton_demand\n\t}\n\thandle /v1/* {\n\t\treverse_proxy ${C.self}:${C.port}\n\t}\n\thandle {\n\t\trespond 404\n\t}\n}\nhttps:// {\n\ttls {\n\t\ton_demand\n\t}\n\trespond 404\n}\n` : ''}:8080 {\n\trespond 404\n}\n` + all.map(s => `(site-${s.id}) {\n${inner(s)}}\n${C.tls ? `${s.hosts.map(h => 'https://' + h).join(', ')} {\n\ttls {\n\t\ton_demand\n\t}\n\tencode\n\timport site-${s.id}\n}\n` : ''}${s.hosts.map(h => `http://${h}:8080`).join(', ')} {\n\timport site-${s.id}\n}\n`).join('');
  };
  let turn: Promise<unknown> = Promise.resolve();
  /** Writes the settings of the front door again. One after the other, so that nobody overwrites a newer state with an older one. */
  const front = () => turn = turn.catch(() => {}).then(async () => {
    for (const d of ['pages', 'hosts']) await mkdir(join(C.gate, d), { recursive: true, mode: 0o755 });
    for (const [f, t, x] of [['off', 'This website is not available', 'Please come back later.'], ['wait', 'One moment, please', 'This website is starting. Load the page again in a few seconds.']] as const) await put(join(C.gate, 'pages', f + '.html'), page(t, x), 0o644);
    for (const s of S.values()) if (s.maintenance !== null) await put(join(C.gate, 'pages', s.id + '.html'), page('We will be back soon', s.maintenance || 'We are working on this website right now.'), 0o644);
    // The front door of the CRM looks into this folder: an empty file with the name of the address means that it belongs to a site.
    const want = new Set([...S.values()].filter(s => s.ready).flatMap(s => s.hosts)); for (const f of await readdir(join(C.gate, 'hosts'))) if (!want.has(f)) await rm(join(C.gate, 'hosts', f), { force: true }); for (const h of want) await writeFile(join(C.gate, 'hosts', h), '', { mode: 0o644 });
    await nearby(); await put(join(C.gate, 'Caddyfile'), caddyfile(), 0o644); const g = await there('wh-gate'); if (g?.State?.Running) good(await E.exec('wh-gate', ['caddy', 'reload', '--config', '/wpgate/Caddyfile', '--adapter', 'caddyfile', '--force']), 'The front door did not take the new settings');
  });
  const free = (hosts: string[], but?: string) => { for (const s of S.values()) if (s.id !== but && s.hosts.some(h => hosts.includes(h))) throw new Bad('This address is already in use', 409); if (hosts.includes(C.zone)) throw new Bad('This address is already in use', 409) };

  const probe: Probe = o.probe || ((host, path) => new Promise((ok, no) => { const t = Date.now(), r = request({ host: 'wh-gate', port: 8080, path, headers: { host, 'x-forwarded-proto': C.scheme, 'x-nexus-peek': C.peek, 'user-agent': 'Nexus-Check' }, timeout: 30_000 }, s => { let x = ''; s.setEncoding('utf8'); s.on('data', d => { if (x.length < 200_000) x += d }); s.on('end', () => ok({ status: s.statusCode || 0, text: x, ms: Date.now() - t })) }); r.on('timeout', () => r.destroy(new Error('no answer'))); r.on('error', no); r.end() }));
  /** Whether the site answers without a serious error. */
  async function alive(s: Site, tries = 1) {
    let last = { ok: false, status: 0, ms: 0 }; for (let i = 0; i < tries; i++) { if (i) await sleep(2000); try { const r = await probe(s.host, '/'); last = { ok: r.status > 0 && r.status < 500 && !/There has been a critical error on this website|Error establishing a database connection/i.test(r.text), status: r.status, ms: r.ms } } catch {} if (last.ok) return last } return last;
  }

  /* ---- One site ---- */
  const env = (s: Site) => {
    const extra = [`define('WP_HOME','${C.scheme}://${s.host}');define('WP_SITEURL','${C.scheme}://${s.host}');`, `define('DISALLOW_FILE_EDIT',true);define('AUTOMATIC_UPDATER_DISABLED',true);define('DISABLE_WP_CRON',true);define('FS_METHOD','direct');define('WP_MEMORY_LIMIT','256M');define('WP_ENVIRONMENT_TYPE','${s.staging ? 'staging' : 'production'}');`, `if(isset($_SERVER['HTTP_X_NEXUS_CLIENT'])&&filter_var($_SERVER['HTTP_X_NEXUS_CLIENT'],FILTER_VALIDATE_IP))$_SERVER['REMOTE_ADDR']=$_SERVER['HTTP_X_NEXUS_CLIENT'];`].join('');
    return ['WORDPRESS_DB_HOST=db', 'WORDPRESS_DB_USER=' + dbName(s.id), 'WORDPRESS_DB_NAME=' + dbName(s.id), 'WORDPRESS_DB_PASSWORD=' + s.pass, 'WORDPRESS_TABLE_PREFIX=' + s.prefix, 'WORDPRESS_CONFIG_EXTRA=' + extra, ...(s.src ? ['NEXUS_SRC=' + s.src] : []), ...(s.mail && !s.staging ? ['NEXUS_MAIL_URL=' + s.mail.url, 'NEXUS_MAIL_KEY=' + s.mail.key] : [])];
  };
  const files = (s: Site, ro = false): Mount[] => [{ Type: 'volume', Source: name(s.id), Target: HTML, ...(ro ? { ReadOnly: true } : {}) }];
  const PHP: [string, string][] = [['upload_max_filesize', '64M'], ['post_max_size', '72M'], ['memory_limit', '256M'], ['max_execution_time', '120'], ['expose_php', '0']];
  async function boot(s: Site) {
    await pull(image.php(s.php)); const kids = Math.max(4, Math.min(24, Math.floor(s.memory / 64)));
    await make(name(s.id), {
      Image: image.php(s.php), Labels: own(s.id), User: UID, Env: env(s), WorkingDir: HTML, Hostname: 'website', StopSignal: 'SIGWINCH',
      Cmd: ['apache2-foreground', ...PHP.flatMap(([k, v]) => ['-c', `php_value ${k} ${v}`]), '-c', 'ServerName localhost', '-c', 'ServerTokens Prod', '-c', 'ServerSignature Off', '-c', `MaxRequestWorkers ${kids}`, '-c', 'StartServers 2', '-c', 'MinSpareServers 1', '-c', 'MaxSpareServers 4', '-c', 'MaxConnectionsPerChild 500'],
      HostConfig: { ...locked({ memory: s.memory, cpus: s.cpus, net: name(s.id), mounts: files(s, s.full) }), ReadonlyRootfs: true, Tmpfs: { '/tmp': 'rw,nosuid,nodev,size=160m,mode=1777', '/run': 'rw,nosuid,nodev,noexec,size=16m,mode=1777' }, Ulimits: [{ Name: 'fsize', Soft: 2 ** 31, Hard: 2 ** 31 }], RestartPolicy: { Name: 'unless-stopped' } },
    });
  }
  /** The other tool, from the picture of the website itself: it has the full "find". Only for work on the files. */
  const sorter = (s: Site, script: string, vars: Record<string, string>) => E.run({ image: image.php(s.php), entry: ['bash', '-c', script], cmd: [], env: ['HOME=/tmp', ...Object.entries(vars).map(([k, v]) => `${k}=${v}`)], user: UID, mounts: files(s), memory: 512, cpus: 1, labels: { 'nexus.site': s.id }, ms: 3600_000 });
  const tool = (s: Site, script: string, more: Partial<Run> & { vars?: Record<string, string> } = {}) => pull(image.cli(s.php)).then(() => E.run({ image: image.cli(s.php), entry: ['bash', '-c', script], cmd: [], env: [...env(s), 'HOME=/tmp', ...Object.entries(more.vars || {}).map(([k, v]) => `${k}=${v}`)], user: UID, net: name(s.id), mounts: files(s), memory: 512, cpus: 1, labels: { 'nexus.site': s.id }, ms: 3600_000, ...more }));
  /** The official command line of WordPress, in a container of its own beside the site. Called only from this file, with words that were checked. */
  const wp = async (s: Site, args: string[], more: { stdin?: string; ms?: number; plugins?: boolean } = {}) => { await pull(image.cli(s.php)); return await E.run({ image: image.cli(s.php), entry: ['wp'], cmd: [...args, ...(more.plugins ? [] : ['--skip-plugins', '--skip-themes']), '--no-color', '--path=' + HTML], env: [...env(s), 'HOME=/tmp', 'WP_CLI_PHP_ARGS=-d memory_limit=512M -d error_reporting=0', 'WP_CLI_DISABLE_AUTO_CHECK_UPDATE=1'], user: UID, net: name(s.id), mounts: files(s), memory: 640, cpus: 1, labels: { 'nexus.site': s.id }, ms: more.ms || 300_000, stdin: more.stdin }) };
  const must = async (s: Site, what: string, args: string[], more: Parameters<typeof wp>[2] = {}) => good(await wp(s, args, more), what).out;
  /** A command in the running site, as the user of the website. When the site stands still or its files are locked, in a container of its own. */
  const inside = (s: Site, cmd: string[], j: Exec = {}): Promise<Ran> => s.state === 'up' && !s.full ? E.exec(name(s.id), cmd, { user: UID, ...j }) : pull(image.php(s.php)).then(() => E.run({ image: image.php(s.php), entry: [cmd[0]!], cmd: cmd.slice(1), user: UID, mounts: files(s), memory: 256, labels: { 'nexus.site': s.id }, ...j }));
  const connect = async (s: Site) => good(await tool(s, `mkdir -p ${HTML}/wp-content/mu-plugins && cat > ${HTML}/wp-content/mu-plugins/nexus-connect.php`, { stdin: PLUGIN, ms: 60_000 }), 'The connection with the CRM could not be put in');
  const newDb = (s: Site, again = false) => { const d = dbName(s.id); if (!/^[0-9a-f]{48}$/.test(s.pass)) throw new Error('This password is not right'); return asRoot(`${again ? `DROP DATABASE IF EXISTS \`${d}\`;` : ''}CREATE DATABASE IF NOT EXISTS \`${d}\` CHARACTER SET utf8mb4;${again ? '' : `CREATE USER IF NOT EXISTS '${d}'@'%' IDENTIFIED BY '${s.pass}' WITH MAX_USER_CONNECTIONS 30;`}GRANT ALL PRIVILEGES ON \`${d}\`.* TO '${d}'@'%';`) };
  const quick = (s: Site, q: string) => asRoot(`USE \`${dbName(s.id)}\`;${q}`), opts = (s: Site) => `\`${K.prefix(s.prefix)}options\``;
  const used = async () => { const v = await E.json('GET', '/system/df?type=volume'), m = new Map<string, number>(); for (const x of v.Volumes || v.VolumeUsage?.Items || []) m.set(x.Name, x.UsageData?.Size || 0); const d = new Map(lines(await asRoot('SELECT table_schema, COALESCE(SUM(data_length + index_length), 0) FROM information_schema.tables GROUP BY table_schema;')).map(([a, b]) => [a!, Number(b)])); return { files: m, dbs: d } };
  /** Measures the space of every site. One that is over its limit keeps running, but cannot save new files until it is below again. */
  async function measure(only?: string) {
    if (!S.size) return; const u = await used(); for (const s of S.values()) { if (only && s.id !== only) continue; s.size = u.files.get(name(s.id)) || 0; s.db = u.dbs.get(dbName(s.id)) || 0; const all = s.size + s.db, full = all > s.disk * MB || (s.full && all > s.disk * MB * .95); if (full !== s.full && !busy.has(s.id)) { s.full = full; await save(s); if (s.state === 'up') await boot(s) } else await save(s) }
  }

  /* ---- Copies ---- */
  const copyOf = (id: string, b: string) => join(P.copies, K.siteId(id), K.uuid(b) + '.tar.gz');
  async function pack(s: Site, to: string) {
    await mkdir(join(to, '..'), { recursive: true, mode: 0o700 }); const tmp = to + '.part', w = createWriteStream(tmp, { mode: 0o600 });
    try { const r = await tool(s, DUMP, { out: w, vars: { ABOUT: JSON.stringify({ v: 1, id: s.id, host: s.host, scheme: C.scheme, prefix: s.prefix, php: s.php, at: new Date().toISOString() }) } }); await new Promise<void>((ok, no) => w.end((e: any) => e ? no(e) : ok())); good(r, 'The backup could not be made'); await rename(tmp, to) } catch (e) { w.destroy(); await rm(tmp, { force: true }); throw e } return (await stat(to)).size;
  }
  /** Puts an archive that this service made into a site. what: all, or only plugins and themes. keep: the site keeps its own keys. */
  async function unpack(s: Site, from: string, what: 'all' | 'design', step: Step, keep = false) {
    step('Unpacking the copy'); const max = String(Math.max(s.disk * 2, 1024) * MB); good(await tool(s, UNPACK, { stdin: createReadStream(from), vars: { KIND: 'gz', MOST: max } }), 'The copy could not be unpacked');
    const about = JSON.parse(good(await tool(s, `cat ${HTML}/.nexus-in/nexus.json; tail -c 400 ${HTML}/.nexus-in/db.sql | grep -q 'Dump completed' || exit 7`), 'This copy is not complete').out); step('Putting the files in place');
    if (s.state === 'up') await E.json('POST', `/containers/${name(s.id)}/stop?t=5`).catch(() => {});
    good(await sorter(s, SWAP, { WHAT: what, KEEP: keep ? '1' : '' }), 'The files could not be put in place');
    if (what === 'all') { step('Loading the database'); await newDb(s, true); good(await tool(s, LOAD), 'The database could not be loaded'); s.prefix = K.prefix(about.prefix) }
    await tool(s, TIDY); await save(s); await connect(s); if (s.state === 'up') { await boot(s); await alive(s, 15) } return about as { host: string; scheme: string; prefix: string; php: string };
  }
  /** Changes the address inside all texts, also where it stands in the way page builders save it. */
  async function rename_(s: Site, from: string, to: string) {
    const a = from.replace(/^https?:/, ''), b = to.replace(/^https?:/, ''); if (a !== b) for (const [x, y] of [[a, b], [a.replaceAll('/', '\\/'), b.replaceAll('/', '\\/')]]) await must(s, 'The address could not be changed in the texts', ['search-replace', x!, y!, '--all-tables-with-prefix', '--quiet']);
    if (C.scheme === 'https') for (const [x, y] of [['http:' + b, 'https:' + b], ['http:' + b.replaceAll('/', '\\/'), 'https:' + b.replaceAll('/', '\\/')]]) await must(s, 'The address could not be changed in the texts', ['search-replace', x!, y!, '--all-tables-with-prefix', '--quiet']);
  }
  const url = (h: string) => `${C.scheme}://${h}`, robots = (s: Site, open: boolean) => quick(s, `UPDATE ${opts(s)} SET option_value = '${open ? 1 : 0}' WHERE option_name = 'blog_public';`), isOpen = async (s: Site) => (await quick(s, `SELECT option_value FROM ${opts(s)} WHERE option_name = 'blog_public';`)).trim() !== '0';
  /** Does something to a site that has a fresh copy. When the site worked before and does not afterwards, the copy goes back in. */
  async function safely(s: Site, b: string, step: Step, what: string, f: () => Promise<any>, before = false) {
    const was = before ? { ok: true } : await alive(s, 2); step('Making a backup'); const size = await pack(s, copyOf(s.id, b)); let r: any, err: any; try { r = await f() } catch (e) { err = e }
    step('Checking the website'); const now = await alive(s, 8); if (err || (was.ok && !now.ok)) { step('Putting everything back'); try { await unpack(s, copyOf(s.id, b), 'all', () => {}) } catch (e: any) { throw Object.assign(new Error(`This did not work: ${what}. Putting everything back did not work either: ${e.message.slice(0, 200)} The backup from just before is kept. Try to restore it.`), { result: { size } }) } const back = await alive(s, 8); throw Object.assign(new Error(`${err ? `This did not work: ${what}. ${String(err.message).slice(0, 250)}` : `The website did not answer after ${what}.`} ${back.ok || !was.ok ? 'Everything is back as it was before.' : 'The backup was put back, but the website still does not answer.'}`), { result: { size, back: true } }) } return { ...r, size, ok: now.ok };
  }

  /* ---- Work that takes longer ---- */
  const busy = new Set<string>(); let on = 0; const queue: (() => void)[] = [], enter = () => on < 2 ? (on++, Promise.resolve()) : new Promise<void>(ok => queue.push(ok)).then(() => { on++ }), leave = () => { on--; queue.shift()?.() }, noteDown = (t: Task) => put(join(P.tasks, t.id + '.json'), JSON.stringify(t));
  function start(id: string, site: string, also: string[], kind: string, f: (step: Step) => Promise<any>): Task {
    const old = T.get(K.uuid(id)); if (old) return old; for (const x of [site, ...also]) if (busy.has(x)) throw new Bad('Something else is running on this website right now. Try again when it is done.', 409); for (const x of [site, ...also]) busy.add(x);
    const t: Task = { id, site, kind, step: 'Waiting for its turn', state: 'Running', error: null, result: null, at: new Date().toISOString(), ended: null }; T.set(id, t);
    void (async () => { await noteDown(t); await enter(); try { t.result = await f(s => { t.step = s }) ?? {}; t.state = 'Done' } catch (e: any) { t.state = 'Failed'; t.error = e instanceof Bad || e instanceof DockerError || e instanceof Error ? e.message.slice(0, 500) : 'Unknown problem'; t.result = e.result || null; console.error(`${kind} of ${site}:`, e.message) } finally { t.ended = new Date().toISOString(); for (const x of [site, ...also]) busy.delete(x); leave(); await noteDown(t).catch(() => {}) } })(); return t;
  }
  const left = async () => { const f = await statfs(C.data); return { free: f.bavail * f.bsize, size: f.blocks * f.bsize } };
  async function room(disk: number) { const l = await left(); if (l.free < 3e9 + Math.min(disk, 1024) * MB) throw new Bad('There is not enough free space on this server', 507) }
  const read = (b: any) => ({ php: K.one(b.php ?? C.phpNow, C.php, 'PHP version'), memory: K.whole(b.memory ?? 512, 256, 8192, 'Memory'), cpus: Math.min(8, Math.max(.25, Number(b.cpus) || 1)), disk: K.whole(b.disk ?? 5120, 256, 1_000_000, 'Space') });
  const srcOf = (v: unknown) => !v ? '' : /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?\/s\/[0-9a-f]{24}\.js$/.test(String(v)) ? String(v) : (() => { throw new Bad('This address is not right') })(), mailOf = (v: any) => !v ? null : /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?\/wp-mail$/.test(String(v.url)) && /^[\w-]{20,100}$/.test(String(v.key)) ? { url: String(v.url), key: String(v.key) } : (() => { throw new Bad('This address is not right') })();
  const fresh = (id: string, b: any): Site => { if (S.has(K.siteId(id))) throw new Bad('This website exists already', 409); const h = K.host(b.host); free([h]); const taken = new Set([...S.values()].map(s => s.slot)); const theirs = (n: number) => `${C.net}.${n >> 4}` === C.video && (n & 15) < 2; let slot = 1; while (taken.has(slot) || theirs(slot)) slot++; if (slot > 4094) throw new Bad('This server is full', 507); return { id, host: h, hosts: [h], ...read(b), prefix: 'wp_', pass: randomBytes(24).toString('hex'), state: 'up', maintenance: null, xmlrpc: false, staging: b.staging === true, full: false, slot, size: 0, db: 0, src: srcOf(b.src), mail: mailOf(b.mail), made: new Date().toISOString(), ready: false } };
  /** Makes everything that a site needs. When a step fails, nothing stays behind. */
  async function born(s: Site, step: Step, f: () => Promise<any>) {
    S.set(s.id, s); await save(s); try { step('Preparing the server'); await base(); await wire(s); step('Making the database'); await newDb(s); await E.json('POST', '/volumes/create', { Name: name(s.id), Driver: 'local', Labels: own(s.id) }); step('Starting WordPress'); await boot(s); await front(); const r = await f(); s.ready = true; await save(s); await front(); await measure(s.id).catch(() => {}); return { ...r, size: s.size, db: s.db } } catch (e) { await gone(s.id).catch(x => console.error('clearing up:', x.message)); throw e }
  }
  /** Takes a site away for ever: container, network, files, database, copies. */
  async function gone(id: string) {
    const n = name(id), ok = (e: any) => { if (e.status !== 404) throw e }; await E.json('DELETE', `/containers/${n}?force=1`).catch(ok); for (const c of ['wh-db', 'wh-gate']) await E.json('POST', `/networks/${n}/disconnect`, { Container: c, Force: true }).catch(() => {}); await E.json('DELETE', '/networks/' + n).catch(ok); await E.json('DELETE', '/volumes/' + n).catch(ok);
    await asRoot(`DROP DATABASE IF EXISTS \`${dbName(id)}\`;DROP USER IF EXISTS '${dbName(id)}'@'%';`); await rm(join(P.copies, id), { recursive: true, force: true }); await rm(join(C.gate, 'pages', id + '.html'), { force: true }); S.delete(id); await rm(join(P.sites, id + '.json'), { force: true }); await front();
  }
  const wpReady = async (s: Site) => { for (let i = 0; i < 40; i++) { try { const r = await inside(s, ['test', '-s', HTML + '/wp-config.php']); if (r.code === 0) return } catch {} await sleep(1000) } throw new Error('WordPress did not start') };
  const json = (t: string) => { const m = /@@NEXUS@@([\s\S]*?)@@END@@/.exec(t); if (!m) throw new Error('WordPress did not answer'); return JSON.parse(m[1]!) }, info = async (s: Site, again: boolean) => json(await must(s, 'WordPress did not answer', ['eval-file', '-', ...(again ? ['fresh'] : [])], { stdin: INFO, ms: 120_000 }));
  const upload = (u: unknown) => join(P.work, K.uuid(u) + '.up');

  const kinds: Record<string, (id: string, b: any) => { also?: string[]; run: (step: Step) => Promise<any> }> = {
    create(id, b) {
      const s = fresh(id, b), title = K.words(b.title, 120, 'The name'), user = K.login(b.user), pass = String(b.password || ''), mail = K.mail(b.email), lang = K.locale(b.locale || 'en_US'), theme = b.theme ? K.slug(b.theme) : '', kind = K.one(b.starter || 'blank', ['blank', 'business', 'landing', 'blog'], 'The first pages'), code = (v: unknown) => /^[\w-]{1,80}$/.test(String(v || '')) ? String(v) : '-'; if (!/^[A-Za-z0-9_-]{12,72}$/.test(pass)) throw new Bad('This password is not right');
      return { run: async step => { await room(s.disk); return await born(s, step, async () => {
        await wpReady(s); step('Setting up WordPress'); await must(s, 'WordPress could not be set up', ['core', 'install', '--url=' + url(s.host), '--title=' + title, '--admin_user=' + user, '--admin_email=' + mail, '--skip-email', '--prompt=admin_password'], { stdin: pass + '\n' }); const notes: string[] = [];
        if (lang !== 'en_US') { step('Loading the language'); if ((await wp(s, ['language', 'core', 'install', lang, '--activate'])).code) notes.push('The language could not be loaded from WordPress.org. Choose it later in WordPress, under Settings.') }
        if (theme) { step('Loading the design'); if ((await wp(s, ['theme', 'activate', theme])).code && (await wp(s, ['theme', 'install', theme, '--activate'])).code) notes.push('The theme could not be loaded from WordPress.org. The standard theme is used.') }
        step('Making the first pages'); await must(s, 'The addresses of pages could not be set', ['rewrite', 'structure', '/%postname%/']); await connect(s); if (kind !== 'blank') await must(s, 'The first pages could not be made', ['eval-file', '-', kind, code(b.form), code(b.book)], { stdin: STARTER }); await must(s, 'The addresses of pages could not be set', ['rewrite', 'flush']); if (s.staging) await robots(s, false);
        step('Checking the website'); const a = await alive(s, 10); if (!a.ok) throw new Error('The new website did not answer'); return { notes, info: await info(s, false).catch(() => null) };
      }) } };
    },
    clone(id, b) {
      const from = get(b.from), s = fresh(id, { ...from, ...b, src: b.src, mail: b.mail }); s.php = from.php;
      return { also: [from.id], run: async step => { await room(s.disk); const tmp = join(P.work, randomUUID() + '.tar.gz'); try { step('Copying the website'); await pack(from, tmp); return await born(s, step, async () => { await wpReady(s); const was = await isOpen(from), a = await unpack(s, tmp, 'all', step, true); step('Changing the address'); await rename_(s, url(a.host), url(s.host)); await robots(s, s.staging ? false : was); await wp(s, ['cache', 'flush']); step('Checking the website'); const x = await alive(s, 10); if (!x.ok && (await alive(from, 2)).ok) throw new Error('The copy did not answer'); return { info: await info(s, false).catch(() => null) } }) } finally { await rm(tmp, { force: true }) } } };
    },
    backup: (id, b) => { const s = get(id), to = copyOf(id, b.backup); return { run: async step => { await room(Math.ceil((s.size + s.db) / MB)); step('Making a backup'); return { size: await pack(s, to) } } } },
    restore(id, b) {
      const s = get(id), from = b.upload ? upload(b.upload) : copyOf(id, b.backup), safe = K.uuid(b.safe), what = K.one(b.what || 'all', ['all', 'design'], 'What comes back'); if (!existsSync(from)) throw new Bad('This backup is not on the server any more', 410);
      return { run: async step => { try { return await safely(s, safe, step, 'putting back the backup', async () => { const a = await unpack(s, from, what as 'all', step); if (what === 'all' && a.host !== s.host) { step('Changing the address'); await rename_(s, `${K.one(a.scheme, ['http', 'https'], 'The address')}://${K.host(a.host)}`, url(s.host)) } return {} }) } finally { if (b.upload) await rm(from, { force: true }) } } };
    },
    /** A website from another company: an archive with wp-content and the database, or two files. */
    import(id, b) {
      const s = get(id), l = [b.upload, b.sql].filter(Boolean).map(upload), safe = K.uuid(b.safe); if (!l.length || l.some(x => !existsSync(x))) throw new Bad('The file did not arrive', 410);
      return { run: async step => { try { return await safely(s, safe, step, 'moving in the website', async () => {
        step('Unpacking the copy'); const MOST = String(s.disk * MB), got = new Set<string>(); for (const [i, f] of l.entries()) { const kind = await kindOf(f); if (!kind) throw new Error('This file is not an archive and not a database. Use zip, tar.gz or sql.'); if (i && !/^sql/.test(kind)) throw new Error('The second file must be the database, as sql or sql.gz'); if (i) good(await tool(s, `set -euo pipefail; umask 022; cd ${HTML}/.nexus-in; ${kind === 'sqlgz' ? 'gzip -dc | ' : ''}head -c "$MOST" > db.sql`, { stdin: createReadStream(f), vars: { MOST } }), 'The database could not be read'); else good(await tool(s, UNPACK, { stdin: createReadStream(f), vars: { KIND: kind, MOST } }), 'The archive could not be unpacked. It is damaged or larger than the space of this website') }
        for (const x of good(await sorter(s, SORT, { MOST }), 'The archive could not be read').out.split('\n')) if (x) got.add(x); if (!got.has('files')) throw new Error('There is no folder wp-content in this archive'); if (!got.has('database')) throw new Error('There is no database in this archive. Add it as a second file.');
        step('Putting the files in place'); good(await sorter(s, SWAP, { WHAT: 'files' }), 'The files could not be put in place'); step('Loading the database'); await newDb(s, true); good(await tool(s, LOAD), 'The database could not be loaded');
        const names = new Set((await quick(s, 'SHOW TABLES;')).split('\n').filter(Boolean)), pre = [...names].filter(n => n.endsWith('options') && names.has(n.slice(0, -7) + 'posts') && names.has(n.slice(0, -7) + 'usermeta')).map(n => n.slice(0, -7)).sort((x, y) => x.length - y.length)[0]; if (pre === undefined) throw new Error('This database is not from WordPress'); if (names.has(pre + 'blogs')) throw new Error('This is a network of several websites (multisite). Such a network cannot be moved in here.');
        s.prefix = K.prefix(pre); await tool(s, TIDY); await save(s); await connect(s); await boot(s); await alive(s, 10); const old = (await quick(s, `SELECT option_value FROM ${opts(s)} WHERE option_name IN ('siteurl', 'home') ORDER BY option_name;`)).split('\n').filter(x => /^https?:\/\/[a-z0-9.:\/_-]+$/i.test(x)).map(x => x.replace(/\/+$/, ''));
        step('Changing the address'); for (const x of new Set(old)) await rename_(s, x, url(s.host)); await quick(s, `UPDATE ${opts(s)} SET option_value = '${url(s.host)}' WHERE option_name IN ('siteurl', 'home');`); step('Bringing the database up to date'); await must(s, 'The database could not be brought up to date', ['core', 'update-db']); await wp(s, ['rewrite', 'flush']); await wp(s, ['cache', 'flush']); return { from: old[0] || null, info: await info(s, false).catch(() => null) };
      }) } finally { for (const f of l) await rm(f, { force: true }); await tool(s, TIDY).catch(() => {}) } } };
    },
    /** The work copy becomes the live site. */
    push(id, b) {
      const s = get(id), from = get(b.from), what = K.one(b.what, ['all', 'design'], 'What is taken over'), safe = K.uuid(b.safe); if (!from.staging) throw new Bad('Choose the work copy of this website');
      return { also: [from.id], run: async step => { const tmp = join(P.work, randomUUID() + '.tar.gz'); try { return await safely(s, safe, step, 'taking over the work copy', async () => { step('Copying the work copy'); await pack(from, tmp); const was = await isOpen(s); await unpack(s, tmp, what as 'all', step, true); if (what === 'all') { step('Changing the address'); await rename_(s, url(from.host), url(s.host)); await robots(s, was) } await wp(s, ['cache', 'flush']); await wp(s, ['rewrite', 'flush']); return { info: await info(s, false).catch(() => null) } }) } finally { await rm(tmp, { force: true }) } } };
    },
    update(id, b) {
      const s = get(id), what = K.one(b.what || 'all', ['all', 'core', 'plugins', 'themes'], 'What is updated'), names = Array.isArray(b.names) ? b.names.slice(0, 100).map(K.slug) : [], safe = K.uuid(b.safe);
      return { run: async step => await safely(s, safe, step, 'the update', async () => {
        step('Installing the updates'); const done: { name: string; to: string }[] = [], no: string[] = [], all = names.length ? names : ['--all'], list = (t: string) => { try { return (JSON.parse(t.slice(t.indexOf('['), t.lastIndexOf(']') + 1)) as any[]).filter(x => x?.name) } catch { return [] } };
        for (const k of ['plugin', 'theme'] as const) if (what === 'all' || what === k + 's') { const r = await wp(s, [k, 'update', ...all, '--format=json'], { ms: 900_000 }); for (const x of list(r.out)) x.status === 'Updated' ? done.push({ name: x.name, to: String(x.new_version || '') }) : no.push(x.name); if (r.code && !list(r.out).length) no.push(k + 's') }
        if (what === 'all' || what === 'core') { const r = good(await wp(s, ['core', 'update'], { ms: 900_000 }), 'WordPress could not be updated'); if (/updated successfully/i.test(r.out)) done.push({ name: 'WordPress', to: '' }); await must(s, 'The database could not be brought up to date', ['core', 'update-db']) }
        if (no.length && !done.length) throw new Error('These could not be updated: ' + no.join(', ').slice(0, 200)); await wp(s, ['cache', 'flush']); return { done, no, info: await info(s, false).catch(() => null) };
      }) };
    },
    /** Add, switch or delete a plugin or a theme. */
    extra(id, b) {
      const s = get(id), kind = K.one(b.type, ['plugin', 'theme'], 'The kind'), what = K.one(b.what, ['install', 'activate', 'deactivate', 'delete'], 'What happens'), n = K.slug(b.name), safe = K.uuid(b.safe); if (kind === 'theme' && what === 'deactivate') throw new Bad('A theme is changed by turning on another one');
      return { run: async step => await safely(s, safe, step, { install: 'adding this', activate: 'turning this on', deactivate: 'turning this off', delete: 'deleting this' }[what], async () => { step(what === 'install' ? 'Loading it from WordPress.org' : 'Changing the website'); await must(s, what === 'install' ? 'It could not be loaded from WordPress.org' : 'WordPress refused this', [kind, what, n, ...(what === 'install' && kind === 'plugin' ? ['--activate'] : [])], { ms: 600_000, plugins: what === 'activate' || what === 'deactivate' }); return { info: await info(s, false).catch(() => null) } }) };
    },
    php(id, b) {
      const s = get(id), v = K.one(b.php, C.php, 'PHP version'), was = s.php; return { run: async step => { const before = await alive(s, 2); step('Loading this PHP version'); await pull(image.php(v)); await pull(image.cli(v)); step('Starting with the other version'); s.php = v; await save(s); if (s.state === 'up') { await boot(s); if (before.ok && !(await alive(s, 15)).ok) { s.php = was; await save(s); await boot(s); await alive(s, 15); throw new Error('The website did not answer with this version, so the old one is running again') } } return { php: s.php } } };
    },
    /** Another main address. The old one stays and leads to the new one, because WordPress sends visitors there. */
    address(id, b) { const s = get(id), h = K.host(b.host), was = s.host; if (!s.hosts.includes(h)) throw new Bad('Add this address first'); return { run: async step => { step('Changing the address'); s.host = h; await save(s); if (s.state === 'up') { await boot(s); await alive(s, 10) } try { await rename_(s, url(was), url(h)); await quick(s, `UPDATE ${opts(s)} SET option_value = '${url(h)}' WHERE option_name IN ('siteurl', 'home');`) } catch (e) { s.host = was; await save(s); if (s.state === 'up') await boot(s); throw e } return {} } } },
    remove(id) { K.siteId(id); return { run: async step => { step('Deleting the website'); await base(); await gone(id); return {} } } },
  };

  const act = {
    /** Changes that need no waiting. */
    async set(id: string, b: any) {
      const s = get(id); if (busy.has(id)) throw new Bad('Something else is running on this website right now. Try again when it is done.', 409); busy.add(id); let again = false; try {
        if (b.hosts !== undefined) { if (!Array.isArray(b.hosts) || !b.hosts.length || b.hosts.length > 20) throw new Bad('This list is not right'); const l = [...new Set<string>(b.hosts.map(K.host))]; free(l, id); if (!l.includes(s.host)) throw new Bad('The main address cannot be taken away'); s.hosts = l } if (b.maintenance !== undefined) s.maintenance = b.maintenance === null ? null : b.maintenance === '' ? '' : K.words(b.maintenance, 500, 'The text'); if (b.xmlrpc !== undefined) s.xmlrpc = b.xmlrpc === true;
        if (b.memory !== undefined || b.disk !== undefined || b.cpus !== undefined) { const v = read({ ...s, ...b, php: s.php }); again ||= v.memory !== s.memory || v.cpus !== s.cpus; Object.assign(s, { memory: v.memory, cpus: v.cpus, disk: v.disk }) } if (b.src !== undefined && srcOf(b.src) !== s.src) { s.src = srcOf(b.src); again = true } if (b.mail !== undefined && JSON.stringify(mailOf(b.mail)) !== JSON.stringify(s.mail)) { s.mail = mailOf(b.mail); again = true }
        if (b.state !== undefined) { const to = K.one(b.state, ['up', 'stopped', 'suspended'], 'The state'); if (to !== s.state) { s.state = to; if (to === 'up') again = true; else { again = false; await E.json('POST', `/containers/${name(id)}/stop?t=10`).catch((e: any) => { if (e.status !== 404 && e.status !== 304) throw e }) } } } await save(s); if (again && s.state === 'up') { await boot(s); await alive(s, 5) } await front();
      } finally { busy.delete(id) } return look(s);
    },
    async restart(id: string) { const s = get(id); if (busy.has(id)) throw new Bad('Something else is running on this website right now. Try again when it is done.', 409); if (s.state !== 'up') throw new Bad('This website is stopped', 409); await boot(s); return { ...await alive(s, 10) } },
    async info(id: string, again: boolean) { const s = get(id); if (s.state !== 'up') throw new Bad('This website is stopped', 409); return await info(s, again) },
    async check(id: string) { return await alive(get(id)) },
    /** A link into the admin area. It works once, for one minute, and only its fingerprint is kept. */
    async login(id: string, user?: unknown) {
      const s = get(id); if (s.state !== 'up') throw new Bad('This website is stopped', 409); await inside(s, ['sh', '-c', `mkdir -p ${HTML}/wp-content/mu-plugins && cat > ${HTML}/wp-content/mu-plugins/nexus-connect.php`], { stdin: PLUGIN }).catch(() => {});
      const p = K.prefix(s.prefix), l = (await quick(s, `SELECT m.user_id FROM \`${p}usermeta\` m JOIN \`${p}users\` u ON u.ID = m.user_id WHERE m.meta_key = '${p}capabilities' AND m.meta_value LIKE '%"administrator"%' ORDER BY m.user_id LIMIT 50;`)).split('\n').filter(Boolean), u = user === undefined ? l[0] : l.find(x => x === String(user)); if (!u) throw new Bad('There is no administrator with this number on the website', 404);
      const t = randomBytes(32).toString('hex'), h = createHash('sha256').update(t).digest('hex'); await quick(s, `DELETE FROM ${opts(s)} WHERE option_name = '_nexus_login';INSERT INTO ${opts(s)} (option_name, option_value, autoload) VALUES ('_nexus_login', '${h}:${Math.floor(Date.now() / 1000) + 60}:${Number(u)}', 'no');`); return { url: `${url(s.host)}/?nexus_login=${t}` };
    },
    /** An application password with which the CRM reads and writes posts. */
    async app(id: string) { const s = get(id), l = await info(s, false), u = l.admins[0]; if (!u) throw new Bad('There is no administrator on the website', 404); await wp(s, ['user', 'application-password', 'delete', String(u.id), '--all']).catch(() => {}); const p = (await must(s, 'WordPress refused this', ['user', 'application-password', 'create', String(u.id), 'CRM', '--porcelain'])).trim().split('\n').pop()!.trim(); if (!/^[A-Za-z0-9]{16,64}$/.test(p)) throw new Error('WordPress gave no password'); return { user: u.login as string, password: p, title: String(l.title || '') } },
    async password(id: string, user: unknown, pass: unknown) { const s = get(id), n = K.whole(user, 1, 1e12, 'The user'); if (!/^[A-Za-z0-9_-]{12,72}$/.test(String(pass || ''))) throw new Bad('This password is not right'); await must(s, 'WordPress refused this', ['user', 'update', String(n), '--skip-email', '--prompt=user_pass'], { stdin: pass + '\n' }); return {} },
    async cache(id: string) { const s = get(id); good(await inside(s, ['sh', '-c', `cd ${HTML}/wp-content && { [ ! -d cache ] || find cache -mindepth 1 -delete; }`]), 'The cache could not be cleared'); await must(s, 'WordPress refused this', ['cache', 'flush']); await wp(s, ['transient', 'delete', '--all']); await wp(s, ['rewrite', 'flush']); return {} },
    async logs(id: string) { const s = get(id); return { text: await E.text(`/containers/${name(s.id)}/logs?stdout=1&stderr=1&timestamps=1&tail=400`, 400_000).then(t => t.replace(/nexus_login=[0-9a-f]+/g, 'nexus_login=…').split('\n').filter(l => !l.includes('(internal dummy connection)')).join('\n')) } },
    async usage(id: string) {
      const s = get(id); await measure(id); const x = s.state === 'up' ? await E.json('GET', `/containers/${name(id)}/stats?stream=false`).catch(() => null) : null, cpu = x?.cpu_stats?.system_cpu_usage ? (x.cpu_stats.cpu_usage.total_usage - x.precpu_stats.cpu_usage.total_usage) / Math.max(1, x.cpu_stats.system_cpu_usage - (x.precpu_stats.system_cpu_usage || 0)) * (x.cpu_stats.online_cpus || 1) * 100 : 0, m = x?.memory_stats, n = Object.values(x?.networks || {}) as any[];
      return { size: s.size, db: s.db, disk: s.disk * MB, full: s.full, memory: m?.usage ? m.usage - (m.stats?.inactive_file ?? m.stats?.total_inactive_file ?? 0) : 0, most: s.memory * MB, cpu: Math.round(cpu * 10) / 10, cpus: s.cpus, in: n.reduce((a, y) => a + y.rx_bytes, 0), out: n.reduce((a, y) => a + y.tx_bytes, 0) };
    },
    /* Files: always as the user of the website and inside its own container, so a path can never lead out of it. */
    files: {
      async list(id: string, p: unknown) {
        const s = get(id), at = K.path(p, true), r = await inside(s, ['find', '-H', `${HTML}/${at}`, '-mindepth', '1', '-maxdepth', '1', '-printf', '%y\\t%s\\t%T@\\t%f\\0'], { max: 2e6 }); if (r.code && !r.out) throw new Bad('This folder is not there', 404);
        const l = r.out.split('\0').filter(Boolean).map(x => { const [t, z, d, ...n] = x.split('\t'), f = n.join('\t'); return { name: f, dir: t === 'd', link: t === 'l', size: Number(z), at: new Date(Number(d) * 1000).toISOString() } }).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)); return { path: at, n: l.length, rows: l.slice(0, 1000) };
      },
      async read(id: string, p: unknown) { const s = get(id), at = K.path(p), r = await inside(s, ['head', '-c', '1048577', '--', `${HTML}/${at}`], { max: 1.1e6 }); if (r.code) throw new Bad('This file is not there', 404); if (Buffer.byteLength(r.out) > 1048576) throw new Bad('This file is too large to be changed here. Download it.', 413); if (r.out.includes('\0') || r.out.includes('\ufffd')) throw new Bad('This file is not a text. Download it.', 415); return { path: at, text: r.out } },
      async write(id: string, p: unknown, from: Readable | string) { const s = get(id), at = K.change(p); if (s.full) throw new Bad('The space of this website is used up. Delete something first.', 409); good(await inside(s, ['sh', '-c', 'umask 022; set -e; t="$1.nexus-new"; cat > "$t"; mv -f -- "$t" "$1"', 'sh', `${HTML}/${at}`], { stdin: from, ms: 600_000 }), 'The file could not be saved'); return {} },
      async folder(id: string, p: unknown) { const s = get(id); good(await inside(s, ['mkdir', '--', `${HTML}/${K.change(p)}`]), 'The folder could not be made'); return {} },
      async move(id: string, p: unknown, to: unknown) { const s = get(id), a = K.change(p), b = K.change(to); if ((await inside(s, ['test', '-e', `${HTML}/${b}`])).code === 0) throw new Bad('There is something with this name already', 409); good(await inside(s, ['mv', '-n', '--', `${HTML}/${a}`, `${HTML}/${b}`]), 'It could not be moved'); return {} },
      async remove(id: string, p: unknown) { const s = get(id); good(await inside(s, ['rm', '-rf', '--', `${HTML}/${K.change(p)}`], { ms: 300_000 }), 'It could not be deleted'); return {} },
      async send(id: string, p: unknown, out: any) { const s = get(id), at = K.path(p); if ((await inside(s, ['test', '-f', `${HTML}/${at}`])).code) throw new Bad('This file is not there', 404); return () => inside(s, ['cat', '--', `${HTML}/${at}`], { out, ms: 1800_000 }) },
    },
    copies: { async list(id: string) { get(id); const l = await readdir(join(P.copies, id)).catch(() => [] as string[]); return await Promise.all(l.filter(f => /\.tar\.gz$/.test(f)).map(async f => ({ id: f.slice(0, 36), size: (await stat(join(P.copies, id, f))).size }))) }, async remove(id: string, b: string) { await rm(copyOf(id, b), { force: true }); return {} }, path: copyOf },
    async info_() { const l = await left(), i = await E.json('GET', '/info'), v = await E.json('GET', '/version'); return { zone: C.zone, tls: C.tls, wordpress: C.wordpress, php: C.php, phpNow: C.phpNow, docker: v.Version, cores: i.NCPU, memory: i.MemTotal, disk: l, sites: S.size, given: [...S.values()].filter(s => s.state === 'up').reduce((a, s) => a + s.memory, 0) * MB, dbMemory: C.dbMemory * MB } },
  };
  const look = (s: Site) => ({ id: s.id, host: s.host, hosts: s.hosts, php: s.php, memory: s.memory, cpus: s.cpus, disk: s.disk, state: s.state, maintenance: s.maintenance, xmlrpc: s.xmlrpc, staging: s.staging, full: s.full, size: s.size, db: s.db, ready: s.ready, busy: busy.has(s.id), made: s.made });
  return {
    conf: C, act, look, get, measure, upload, base, sites: () => [...S.values()], known: (h: string) => h === C.zone || [...S.values()].some(s => s.ready && s.hosts.includes(h)), task: (i: string) => T.get(K.uuid(i)) || (() => { throw new Bad('This work is not known here', 404) })(),
    start(site: string, kind: string, task: string, b: any) { const old = T.get(K.uuid(task)); if (old) return old; if (!Object.hasOwn(kinds, kind)) throw new Bad('This is not known here', 404); if (kind !== 'create' && kind !== 'clone' && kind !== 'remove') { const s = get(site); if (s.state === 'suspended') throw new Bad('This website is suspended', 409) } const w = kinds[kind]!(K.siteId(site), b || {}); return start(task, site, w.also || [], kind, w.run) },
    async load() {
      for (const d of Object.values(P)) await mkdir(d, { recursive: true, mode: 0o700 }); for (const f of await readdir(P.work)) await rm(join(P.work, f), { recursive: true, force: true }); const k = join(C.data, 'db.key'); if (!existsSync(k)) await put(k, randomBytes(24).toString('hex')); root = readFileSync(k, 'utf8').trim();
      for (const f of await readdir(P.sites)) if (/^[0-9a-f]{16}\.json$/.test(f)) { const s = JSON.parse(readFileSync(join(P.sites, f), 'utf8')) as Site; S.set(s.id, s) } for (const f of await readdir(P.tasks)) if (/^[0-9a-f-]{36}\.json$/.test(f)) { const t = JSON.parse(readFileSync(join(P.tasks, f), 'utf8')) as Task; if (Date.now() - Date.parse(t.at) > 3 * 86400_000) { await rm(join(P.tasks, f), { force: true }); continue } if (t.state === 'Running') { t.state = 'Failed'; t.error = 'The server of the websites was started again while this was running'; t.ended = new Date().toISOString(); await noteDown(t) } T.set(t.id, t) }
      // Tools that were cut off by a restart, and sites that were only half made.
      for (const c of await E.json('GET', '/containers/json?all=1&filters=' + encodeURIComponent(JSON.stringify({ label: ['nexus.hoster=tool'] }))).catch(() => [])) await E.json('DELETE', `/containers/${c.Id}?force=1&v=1`).catch(() => {}); if (S.size || C.tls) { await base(); for (const s of [...S.values()]) if (!s.ready) await gone(s.id).catch(e => console.error('clearing up:', e.message)); else if (s.state === 'up' && (await there(name(s.id)))?.State?.Running === false) await E.json('POST', `/containers/${name(s.id)}/start`).catch(e => console.error('starting:', e.message)) }
    },
    /** Every quarter of an hour: the timetable of each WordPress, because it does not run by itself. */
    async cron() { for (const s of S.values()) if (s.ready && s.state === 'up' && !busy.has(s.id)) await probe(s.host, '/wp-cron.php?doing_wp_cron=1').catch(() => {}) },
    idle: async () => { while (busy.size) await new Promise(r => setTimeout(r, 5)) },
  };
}
export type Hoster = ReturnType<typeof hoster>;

