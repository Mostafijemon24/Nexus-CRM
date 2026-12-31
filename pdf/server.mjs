// Turns finished pages into PDF files. It runs in a container of its own without any network: it gets HTML from the CRM and gives a PDF back.
// The browser starts for one job and ends with it, so nothing of one business is left when the next one comes, and no memory is used in between.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME || 'chromium-headless-shell', PORT = Number(process.env.PORT || 3100), KEY = process.env.INTERNAL_KEY || '', MAX = 40e6, WAIT = Number(process.env.PDF_WAIT || 45_000), LINE = 30;
const FLAGS = ['--headless', '--remote-debugging-pipe', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--no-zygote', '--renderer-process-limit=1', '--js-flags=--jitless', '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9', '--font-render-hinting=none', '--hide-scrollbars'];
const sha = s => createHash('sha256').update(String(s)).digest();
const SIZE = { a4: [8.27, 11.69], letter: [8.5, 11] };

async function make({ html, foot = '', paper = 'a4', plain = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'pdf-')), b = spawn(CHROME, [...FLAGS, '--user-data-dir=' + dir, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], detached: true, env: { PATH: process.env.PATH, LANG: process.env.LANG || 'C.UTF-8', HOME: dir } /* never the key of this service */ });
  let n = 0, buf = Buffer.alloc(0), log = ''; const open = new Map(), on = [], dead = [], fail = e => { for (const x of open.values()) x.no(e); open.clear(); for (const f of dead) f(e) };
  b.stderr.on('data', d => { log = (log + d).slice(-600) }); b.on('error', e => fail(new Error('The browser did not start: ' + e.message))); b.on('exit', c => fail(new Error(`The browser ended (${c}) ${log}`))); b.stdio[3].on('error', () => {});
  b.stdio[4].on('data', d => { buf = Buffer.concat([buf, d]); for (let i; (i = buf.indexOf(0)) >= 0;) { const m = JSON.parse(buf.subarray(0, i).toString()); buf = buf.subarray(i + 1); if (m.id) { const x = open.get(m.id); open.delete(m.id); if (m.error) x?.no(new Error(m.error.message)); else x?.ok(m.result) } else for (const f of on) f(m) } });
  const say = (method, params = {}, sessionId) => new Promise((ok, no) => { open.set(++n, { ok, no }); b.stdio[3].write(JSON.stringify({ id: n, method, params, sessionId }) + '\0') });
  let timer; const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('It took too long')), WAIT); dead.push(no) }); late.catch(() => {});
  try {
    return await Promise.race([late, (async () => {
      const { targetId } = await say('Target.createTarget', { url: 'about:blank' }), { sessionId: s } = await say('Target.attachToTarget', { targetId, flatten: true }), t = (m, p) => say(m, p, s);
      // No scripts, and nothing is loaded from anywhere: pictures and fonts are inside the page.
      await t('Emulation.setScriptExecutionDisabled', { value: true }); on.push(m => { if (m.method === 'Fetch.requestPaused') t('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'AccessDenied' }).catch(() => {}) }); await t('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
      await t('Page.enable'); await t('Emulation.setEmulatedMedia', { media: 'print' }); const { frameTree } = await t('Page.getFrameTree'), loaded = new Promise(ok => on.push(m => m.method === 'Page.loadEventFired' && ok())); await t('Page.setDocumentContent', { frameId: frameTree.frame.id, html });
      await Promise.race([loaded, new Promise(ok => setTimeout(ok, 5000))]); await t('Runtime.evaluate', { expression: 'document.body&&document.body.offsetHeight,document.fonts.ready.then(()=>document.fonts.size)', awaitPromise: true });
      const [w, h] = SIZE[paper] || SIZE.a4, r = await t('Page.printToPDF', { paperWidth: w, paperHeight: h, marginTop: .55, marginBottom: plain ? .4 : .75, marginLeft: .55, marginRight: .55, printBackground: true, preferCSSPageSize: true, displayHeaderFooter: !plain, headerTemplate: '<span></span>', footerTemplate: foot || '<span></span>', generateTaggedPDF: true });
      return Buffer.from(r.data, 'base64');
    })()]);
  } finally { clearTimeout(timer); try { process.kill(-b.pid, 'SIGKILL') } catch {} setTimeout(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) } catch {} }, 200) }
}

let busy = Promise.resolve(), line = 0;
/** One after the other: two browsers at once would be too much for a small server. */
const turn = f => { line++; const r = busy.then(f).finally(() => { line-- }); busy = r.catch(() => {}); return r };
http.createServer((q, a) => {
  const end = (s, b, type = 'text/plain; charset=utf-8') => { a.writeHead(s, { 'content-type': type }); a.end(b) };
  if (q.method === 'GET' && q.url === '/healthz') return end(200, 'ok'); if (q.method !== 'POST' || q.url !== '/pdf') return end(404, 'Not found'); if (KEY && !timingSafeEqual(sha(q.headers['x-key']), sha(KEY))) return end(403, 'Wrong key'); if (line >= LINE) return end(503, 'Too many are waiting');
  const l = []; let n = 0; q.on('data', d => { n += d.length; if (n > MAX) { end(413, 'Too large'); q.destroy() } else l.push(d) }); q.on('end', async () => {
    let o; try { o = JSON.parse(Buffer.concat(l).toString()) } catch { return end(400, 'Not readable') } if (typeof o?.html !== 'string') return end(400, 'No page');
    try { const f = await turn(() => a.destroyed ? Promise.reject(new Error('Nobody waits any more')) : make(o)); end(200, f, 'application/pdf') } catch (e) { console.error(e.message); end(500, String(e.message).slice(0, 300)) }
  }); q.on('error', () => {});
}).listen(PORT, () => console.log('ready on ' + PORT));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
