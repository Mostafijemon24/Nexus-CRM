// A website moves in by itself: a small plugin on the old hosting sends it here in parts. Also the emails that hosted websites want to send.
import { within } from '../within.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import { config, urlFor } from '../config.ts';
import { same, sha } from '../crypto.ts';
import { tx } from '../db.ts';
import { deliver } from '../flows.ts';
import { agencyHost, fail, isId, limit, type Agency } from '../http.ts';
import { zip } from '../routes/sends.ts';
import { hashOf, HostError, mailKey, send, tmp } from './client.ts';
import { atOf, begin, serverOf, SYS, type Row } from './core.ts';

const PHP = readFileSync(new URL('./move-website.php', import.meta.url), 'utf8'), PART = 8 * 1048576;
const mac = (m: string) => createHmac('sha256', config.masterKey).update('wh-move:' + m).digest('hex').slice(0, 48), fileOf = (m: string) => tmp(m + '.move');
export const moveZip = (a: Agency, m: string) => zip('move-website/move-website.php', Buffer.from(PHP.replace('@@TO@@', `${urlFor(agencyHost(a))}/wp-move/${m}-${mac(m)}`)));

export async function doors(app: FastifyInstance) {
  const body = (r: FastifyRequest) => Buffer.isBuffer(r.body) ? r.body : Buffer.alloc(0);
  await app.register(async one => {
    one.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: PART }, (_r, b, done) => done(null, b));
    const move = async (r: FastifyRequest) => { const m = /^([0-9a-f-]{36})-([0-9a-f]{48})$/.exec(String((r.params as any).token)); if (!m || !isId(m[1]) || !same(sha(m[2]!), sha(mac(m[1]!)))) return fail(404, 'This move is not known. Make a new plugin in your CRM.'); await limit('wpmove:' + m[1], 3000, 10); const x = await tx(SYS, q => q.one(`select m.*, w.disk, w.status as site from wh_moves m join wh_sites w on w.id = m.site_id where m.id = $1`, [m[1]])); if (!x || Date.parse(x.until) < Date.now() || !['Waiting', 'Receiving'].includes(x.status) || x.site !== 'Online') return fail(409, 'This move is over. Make a new plugin in your CRM.'); return x };
    one.post('/wp-move/:token/start', { bodyLimit: PART }, async r => { const m = await move(r); let b: any = {}; try { b = JSON.parse(body(r).toString('utf8')) } catch {} const total = Number(b.total), src = /^https?:\/\/[^\s"'<>]{1,200}$/.test(String(b.source)) ? String(b.source) : null; if (!(total > 1024) || !Number.isSafeInteger(total)) fail(400, 'This request is not complete'); if (total > m.disk * 1048576) fail(413, `This website is larger than the space here (${Math.ceil(total / 1048576)} of ${m.disk} MB)`); await rm(fileOf(m.id), { force: true }); await (await open(fileOf(m.id), 'w', 0o600)).close(); await tx(SYS, q => q.all(`update wh_moves set status = 'Receiving', got = 0, total = $2, source = $3 where id = $1`, [m.id, total, src])); return {} });
    /** A part goes exactly to its place. One that came twice changes nothing. */
    one.post('/wp-move/:token/part', { bodyLimit: PART }, async r => {
      const m = await move(r), b = body(r), at = Number((r.query as any).offset); if (m.status !== 'Receiving' || !b.length || !Number.isSafeInteger(at) || at < 0) fail(400, 'This request is not complete');
      return await tx(SYS, async q => { const x = (await q.one('select got::float8 as got, total::float8 as total from wh_moves where id = $1 for update', [m.id]))!; if (at + b.length <= x.got) return { got: x.got }; if (at !== x.got) fail(409, 'A part is missing. Start the move again.'); if (at + b.length > x.total) fail(413, 'This is more than was announced. Start the move again.'); const f = await open(fileOf(m.id), 'r+'); try { await f.write(b, 0, b.length, at) } finally { await f.close() } await q.all('update wh_moves set got = $2 where id = $1', [m.id, at + b.length]); return { got: at + b.length } });
    });
    one.post('/wp-move/:token/done', { bodyLimit: PART }, async r => { const m = await move(r); if (m.status !== 'Receiving' || Number(m.got) !== Number(m.total)) fail(409, 'A part is missing. Start the move again.'); await tx(SYS, q => q.all(`update wh_moves set status = 'Received' where id = $1`, [m.id])); return {} });
  });

  /** Emails of a hosted website. They go out like every other email of the CRM, with a limit, so that a broken website cannot send spam. */
  app.post('/wp-mail', { bodyLimit: 2e6 }, async r => {
    const key = String(r.headers.authorization || '').replace(/^Bearer /, ''), ref = /^([0-9a-f]{16})-[0-9a-f]{40}$/.exec(key)?.[1]; if (!ref || !same(sha(key), sha(mailKey(ref)))) return fail(401, 'This key is not right'); const s = await tx(SYS, q => q.one<Row>(`select * from wh_sites where ref = $1 and status = 'Online' and parent_id is null`, [ref])); if (!s) return fail(404, 'Not found');
    const b = (r.body || {}) as any, plain = (v: unknown) => String(v || '').replace(/[\r\n]+/g, ' ').trim(), address = (v: unknown) => /<([^<>]+)>\s*$/.exec(plain(v))?.[1] || plain(v), ok = (v: string) => v.length < 255 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(v), to = [...new Set((Array.isArray(b.to) ? b.to : []).map(address))].slice(0, 10) as string[]; if (!to.length || !to.every(ok)) fail(400, 'Enter a full email address'); const html = b.html ? String(b.text || '').slice(0, 500_000) : '', text = (html ? within(() => html.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(p|div|tr|h\d|li)>/gi, '\n').replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n')) : String(b.text || '')).trim().slice(0, 100_000), reply = address(b.reply);
    for (let i = 0; i < to.length; i++) { await limit('wpmail:' + s.id, 100, 60); await limit('wpmail-day:' + s.id, 400, 1440) } await tx(SYS, async q => { for (const t of to) await deliver(q, atOf(s), 'mail', null, { to: t, subject: plain(b.subject).slice(0, 300) || s.name, text, ...(html ? { html } : {}), from: s.name, ...(ok(reply) ? { reply } : {}) }) }); return { ok: true };
  });
}
/** Hands a website that arrived completely to its server and starts to put it together. */
export async function moveIn() {
  for (const m of await tx(SYS, q => q.all(`select m.id, m.got, to_jsonb(w) as s from wh_moves m join wh_sites w on w.id = m.site_id where m.status = 'Received' limit 3`))) {
    const s = m.s as Row, up = randomUUID(), bad = (t: string) => tx(SYS, q => q.all(`update wh_moves set status = 'Failed', error = $2 where id = $1`, [m.id, t.slice(0, 300)]));
    try { if ((await stat(fileOf(m.id))).size !== Number(m.got)) throw new Error('The file is not complete'); await send(await serverOf(s.server_id), '/v1/uploads/' + up, { path: fileOf(m.id), hash: await hashOf(fileOf(m.id)) }); const safe = randomUUID(); await begin(s, 'import', 'Moving in a website', { upload: up, safe }, { input: { backup: safe }, before: q => q.all(`update wh_moves set status = 'Moving in' where id = $1`, [m.id]) }); await rm(fileOf(m.id), { force: true }) } catch (e: any) { if (e.status === 409 || (e instanceof HostError && !e.status)) continue; await bad(e.message); await rm(fileOf(m.id), { force: true }) }
  }
}
