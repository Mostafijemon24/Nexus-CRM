// Messages on TikTok: the login of the business account, what comes in, and what stands on the settings screen.
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { back, keep, service, signIn, type At as Whose } from '../connections.ts';
import { baseHost, urlFor } from '../config.ts';
import { open, same, seal, sign, token } from '../crypto.ts';
import { at as here } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, hostOf, isId, limit } from '../http.ts';
import { afterMessage, ASK, byUs, DO, keepNews, Later, mine, readTo, soonNews } from '../meta/in.ts';
import { whoWrote, wroteNow } from '../meta/base.ts';
import { out } from '../out.ts';
import { receive, type At, type Channel } from '../talk.ts';
import { tik } from './net.ts';
import { tkFile, tkUse, TK_HOURS } from './tiktok-out.ts';

const SYS = { scope: 'system' } as const;
const SCOPES = 'user.info.basic user.info.username user.info.stats user.info.profile user.account.type user.insights message.list.read message.list.send message.list.manage';
const APPROVAL = 'TikTok has to accept your program for its Business Messaging API, and it is an open test at TikTok. The account must be a verified business account. TikTok does not offer it to accounts that are registered in the European Economic Area, Switzerland or the United Kingdom. For accounts in the United States it asks for an extra review first.';
/** The keys of the program at TikTok, with our own number of them: the address for news carries it. */
const keyRow = (q: Q) => q.one(`select id, client_id, secret_enc from app_keys where provider = 'tiktokbiz' order by agency_id is null limit 1`);
const hookOf = (id: string) => `${urlFor(baseHost)}/hooks/tiktok/${id}`;
/** Tells TikTok where to send new messages. One address is enough for the whole program. */
async function listen(at: At): Promise<string | null> { const k = await tx({ scope: 'account', ...at }, keyRow); if (!k) return 'The keys for this provider are missing'; try { await tik({ call: out }, 'business/webhook/update/', { json: { app_id: k.client_id, secret: open(k.secret_enc, 'app:' + k.id), event_type: 'DIRECT_MESSAGE', callback_url: hookOf(k.id) } }); return null } catch (e: any) { return String(e.message).slice(0, 300) } }

service('ax_tiktok', { name: 'TikTok messages', about: 'Messages of people on TikTok arrive in the inbox and can be answered there.', icon: 'message-square', hidden: true, approval: APPROVAL, oauth: { provider: 'tiktokbiz', scope: SCOPES },
  check: async u => { const id = String(u.secret.open || ''); if (!id) throw new Error('TikTok did not say which account this is'); const a = await tik(u, 'business/get/', { get: { business_id: id, fields: ['username', 'display_name', 'profile_image'] } }); return { label: a.username ? '@' + String(a.username).replace(/^@/, '') : a.display_name || 'TikTok', config: { business: id, username: String(a.username || '').replace(/^@/, ''), name: a.display_name || a.username || 'TikTok' } } },
  done: async (w: Whose, login) => {
    if (!w.account) throw new Error('This belongs to an account'); const at = { agency: w.agency, account: w.account }, S = { scope: 'account', ...at } as const, r = await keep(at, 'ax_tiktok', login, {}, null);
    try { await tx(SYS, async q => {
      const c = (await q.one('select config from connections where id = $1', [r.id]))!.config, k = await q.one(`select id from app_keys where provider = 'tiktokbiz' and (agency_id = $1 or agency_id is null) order by agency_id is null limit 1`, [at.agency]); await q.all('select pg_advisory_xact_lock(hashtext($1))', ['tiktok:' + c.business]);
      if (await q.one(`select 1 from channels where kind = 'tiktok' and config->>'business' = $1 and account_id <> $2`, [c.business, at.account])) throw new Error('This TikTok account is already used by another account. Disconnect it there first.');
      const id = (await q.one(`insert into channels (agency_id, account_id, kind, config, secret_enc, hook, app, checked_at) values ($1, $2, 'tiktok', $3, '', $4, $5, now()) on conflict (account_id, kind) do update set config = excluded.config, app = excluded.app, error = null, checked_at = now() returning id`, [at.agency, at.account, c, token(), k?.id || null]))!.id; await q.all('update channels set secret_enc = $2 where id = $1', [id, seal('{}', 'channel:' + id)]); await q.all(`delete from connections where kind = 'ax_tiktok' and account_id = $1 and id <> $2`, [at.account, r.id]);
    }) } catch (e) { await tx(S, q => q.all('delete from connections where id = $1', [r.id])); throw e }
    const bad = await listen(at); if (bad) await tx(S, q => q.all(`update channels set error = $1 where kind = 'tiktok'`, [`New messages do not arrive yet: ${bad}`])); return { label: r.label };
  } });

/* ---- What comes in ---- */
type Body = { event: string; c: any };
ASK.tk = async (scope, n) => { const g = { files: [] as any[], lost: [] as string[] }, { event, c } = n.body as Body; if (event === 'im_mark_read_msg' || c.type !== 'image' || !c.image?.media_id) return g; try { const f = await tkFile({ agency: scope.agency, account: scope.account }, { business: n.ours, talk: String(c.conversation_id), message: String(c.message_id), media: String(c.image.media_id) }); g.files.push({ name: `image.${f.type.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg'}`, ...f }) } catch (e: any) { if (e.again) throw e; g.lost.push('image') } return g };
DO.tk = async (q, at, n, g) => {
  const { event, c } = n.body as Body, echo = event === 'im_send_msg', talk = String(c.conversation_id || ''), theirs = String((echo ? c.to_user : c.from_user)?.id || ''), when = new Date(Math.min(Number(c.timestamp) || Date.now(), Date.now()));
  if (event === 'im_mark_read_msg') { const t = Number(c.read?.last_read_timestamp), p = await q.one(`select theirs from net_people where channel = 'TikTok' and ours = $1 and talk = $2`, [n.ours, talk]); if (t && p) await readTo(q, 'TikTok', n.ours, p.theirs, new Date(Math.min(t, Date.now()))); return }
  if (!theirs || !talk || !c.message_id || theirs === n.ours) return; const type = String(c.type), text = type === 'text' ? String(c.text?.body || '') : type === 'share_post' ? String(c.share_post?.embed_url || '') : type === 'image' ? '' : 'A message of a kind that cannot be shown here', body = [text, g.lost.length ? '[1 files could not be fetched]' : ''].filter(Boolean).join('\n'), extra = type === 'text' || type === 'image' ? {} : type === 'share_post' ? { post: true } : { odd: true }, who = { ours: n.ours, theirs, username: String((echo ? c.to : c.from) || '') || null };
  // Our own answers come back too. They are here already, or will be in a moment.
  if (echo) { if (await mine(q, String(c.message_id))) return; if (n.tries < 2) throw new Later('This may be a message of ours that is being stored'); const p = await whoWrote(q, at, 'TikTok', who); await q.all('update net_people set talk = $2 where id = $1', [p.id, talk]); return byUs(q, at, { contact: p.contact, net: 'TikTok', ours: n.ours, theirs, body, extra: null, provider: String(c.message_id), files: g.files, at: when, auto: 'TikTok app' }) }
  const p = await whoWrote(q, at, 'TikTok', who); await q.all('update net_people set talk = $2 where id = $1', [p.id, talk]); const id = await receive(q, at, { contact: p.contact, channel: 'TikTok', body, ours: n.ours, theirs, provider: String(c.message_id), files: g.files, extra, at: Date.now() - +when < 60_000 ? new Date() : when }); if (!id) return;
  await wroteNow(q, p.id, when, TK_HOURS); await afterMessage(q, at, { contact: p.contact, net: 'TikTok', ours: n.ours, theirs, text: type === 'text' ? text : '' });
};
export async function tiktokHook(app: FastifyInstance) {
  app.removeAllContentTypeParsers(); app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 1048576 }, (_r, b, done) => done(null, b));
  app.post('/hooks/tiktok/:id', async (r, p) => {
    const i = (r.params as any).id, k = isId(i) ? await tx(SYS, q => q.one(`select id, secret_enc from app_keys where id = $1 and provider = 'tiktokbiz'`, [i])) : null; if (!k) return fail(404, 'Not found'); const raw = Buffer.isBuffer(r.body) ? r.body : Buffer.alloc(0), h = Object.fromEntries(String(r.headers['tiktok-signature'] || '').split(',').map(x => x.trim().split('=') as [string, string])), t = Number(h.t);
    if (!t || Math.abs(Date.now() / 1000 - t) > 600 || !same(Buffer.from(String(h.s || '')), Buffer.from(createHmac('sha256', open(k.secret_enc, 'app:' + k.id)).update(`${h.t}.`).update(raw).digest('hex')))) return fail(403, 'This request was not signed by TikTok');
    let b: any, c: any; try { b = JSON.parse(raw.toString('utf8')); c = typeof b.content === 'string' ? JSON.parse(b.content) : b.content } catch { return fail(400, 'This is not JSON') } if (!c || !['im_receive_msg', 'im_send_msg', 'im_mark_read_msg'].includes(b.event)) return p.type('text/plain').send('ok');
    const go = await tx(SYS, async q => { const l: [Channel, string[]][] = []; for (const x of await q.all<Channel>(`select * from channels where kind = 'tiktok' and app = $1 and config->>'business' = $2`, [k.id, String(b.user_openid || '')])) l.push([x, await keepNews(q, x, [{ what: 'tk', ours: String(b.user_openid), body: { event: b.event, c } }])]); return l });
    for (const [x, ids] of go) soonNews(x.id, { agency: x.agency_id, account: x.account_id }, ids); return p.type('text/plain').send('ok');
  });
}

/* ---- The settings ---- */
const B = '/api/accounts/:acc/tiktok-inbox';
export default async function (app: FastifyInstance) {
  const show = (c: any) => tx(c.scope, async (q: Q) => { const k = await keyRow(q), x = await q.one(`select c.config, c.error, c.checked_at, (select error from connections where kind = 'ax_tiktok' limit 1) as login from channels c where c.kind = 'tiktok'`); return { ready: !!k, approval: APPROVAL, hook: k ? hookOf(k.id) : null, back: back(), on: x ? { name: x.config.name, username: x.config.username, error: x.error || x.login, checked_at: x.checked_at } : null } });
  app.get(B, async r => show(await account(r, 'admin')));
  app.post(B + '/connect', async r => { const c = await account(r, 'admin'); await limit('connect:' + c.me.id, 30, 10); const k = await tx(c.scope, keyRow); if (!k) return fail(400, 'The agency has to enter the keys for this provider first'); return { url: signIn('tiktokbiz', k.client_id, SCOPES, sign({ k: 'connect', s: c.me.session, h: hostOf(r), at: here(c), kind: 'ax_tiktok', go: 'ax-tiktok' }, 15 * 60_000)) } });
  app.post(B + '/check', async r => { const c = await account(r, 'admin'), at = here(c); await limit('connect:' + c.me.id, 30, 10); let bad: string | null = null; try { const u = await tkUse(at); await tik(u, 'business/get/', { get: { business_id: u.config.business, fields: ['username'] } }); bad = await listen(at); if (bad) bad = `New messages do not arrive yet: ${bad}` } catch (e: any) { bad = String(e.message).slice(0, 300) } await tx(c.scope, q => q.all(`update channels set error = $1, checked_at = now() where kind = 'tiktok'`, [bad])); return await show(c) });
  app.delete(B, async r => { const c = await account(r, 'admin'); await tx(c.scope, async q => { await q.all(`delete from channels where kind = 'tiktok'`); await q.all(`delete from connections where kind = 'ax_tiktok'`); await audit(q, r, c.me, 'Disconnected a service', 'TikTok messages', here(c)) }); return {} });
}
