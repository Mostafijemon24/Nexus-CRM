// Sends the finished installers to the CRM, so that clients can download them and installed apps update themselves.
// UPLOAD_KEY is shown once in the CRM, on the page Desktop app.
import { createHash } from 'node:crypto';
import { open, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const app = JSON.parse(await readFile(new URL('../app.json', import.meta.url), 'utf8')), { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')), key = process.env.UPLOAD_KEY, dir = new URL('../dist/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), PART = 8 * 1024 * 1024;
if (!key) { console.error('UPLOAD_KEY is missing. Make it in the CRM, on the page Desktop app.'); process.exit(1) }
const files = (await readdir(dir)).filter(n => /\.(exe|dmg|zip|AppImage|deb|blockmap)$/.test(n) && n.includes(version)); if (!files.length) { console.error('There is nothing in dist/ to send'); process.exit(1) }
const ask = async (path, body, headers = {}) => { for (let i = 1; ; i++) { const r = await fetch(app.url + path, { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/octet-stream', ...headers }, body }).catch(e => ({ ok: false, status: 0, text: async () => e.message })); if (r.ok) return await r.json(); const t = await r.text(); if (i > 4 || (r.status >= 400 && r.status < 500)) throw new Error(`${r.status} ${t.slice(0, 300)}`); await new Promise(ok => setTimeout(ok, i * 3000)) } };
for (const name of files.sort((a, b) => a.endsWith('.blockmap') - b.endsWith('.blockmap'))) {
  const f = await open(join(dir, name)), { size } = await f.stat(), h = createHash('sha512'), b = Buffer.alloc(PART), { id } = await ask(`/desktop/send?${new URLSearchParams({ name, version, size: String(size) })}`, ''); console.log(`Sending ${name}, ${(size / 1e6).toFixed(1)} MB`);
  for (let at = 0; at < size;) { const { bytesRead } = await f.read(b, 0, PART, at), x = b.subarray(0, bytesRead); h.update(x); await ask(`/desktop/send/${id}?at=${at}`, Buffer.from(x)); at += bytesRead }
  await f.close(); await ask(`/desktop/send/${id}/done?sha512=${encodeURIComponent(h.digest('base64'))}`, '');
}
console.log('Done. The page Desktop app shows the new version.');
