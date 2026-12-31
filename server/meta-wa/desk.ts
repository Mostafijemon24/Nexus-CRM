// The settings of WhatsApp after it is connected: numbers, business profile, reply hours, quality, blocked people, links to a chat.
import { askOld } from '../bits/history.ts';
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, id, isId, limit, maybe, oneOf, text } from '../http.ts';
import { graph } from '../meta/graph.ts';
import { out } from '../out.ts';
import { channel, type At, type Channel } from '../talk.ts';
import { signKeys, said } from './app.ts';
import { at, insertNumbers, register, W } from './connect.ts';
import { dead, need, numbersOf, pinOpen, pinSeal, refresh, setState, type Num } from './numbers.ts';

type Acc = Awaited<ReturnType<typeof account>>;
const N = W + '/numbers/:id', TIME = /^([01]\d|2[0-3]):[0-5]\d$/, EMOJI = /\p{Extended_Pictographic}/u;
export const SORTS = ['OTHER', 'AUTO', 'BEAUTY', 'APPAREL', 'EDU', 'ENTERTAIN', 'EVENT_PLAN', 'FINANCE', 'GROCERY', 'GOVT', 'HOTEL', 'HEALTH', 'NONPROFIT', 'PROF_SERVICES', 'RETAIL', 'TRAVEL', 'RESTAURANT', 'ALCOHOL', 'ONLINE_GAMBLING', 'PHYSICAL_GAMBLING', 'OTC_DRUGS'];
const show = (n: any) => ({ id: n.id, ext_id: n.ext_id, phone: n.phone, name: n.name, label: n.label, name_state: n.name_state, quality: n.quality, tier: n.tier, state: n.state, is_main: n.is_main, careful: n.careful, biz_app: n.biz_app, pin: !!n.pin_enc, checked_at: n.checked_at });
const nums = (q: Q) => q.all('select * from wa_numbers order by is_main desc, created_at, phone');
const one = async (q: Q, r: any, lock = false) => (await q.one<Num & { [k: string]: any }>(`select * from wa_numbers where id = $1 ${lock ? 'for update' : ''}`, [id(r.params.id)])) || fail(404, 'Not found');
/** What Meta said to a request of a person. A sign-in that is over is kept, so that the screen shows it everywhere. */
async function ask<T>(c: Acc, f: () => Promise<T>, field?: string): Promise<T> { try { return await f() } catch (e: any) { if (e.gone) { const x = await tx(c.scope, q => channel(q, 'whatsapp')); if (x) await dead(at(c), x.id) } return said(() => Promise.reject(e), field) } }
const with_ = (c: Acc, r: any) => tx(c.scope, async q => { const n = await one(q, r), x = await said(() => need(q)); return { n, token: x.token as string, app: String(x.c.config.app_id || '') } });
const hoursOf = (v: any) => { const h: Record<string, [string, string][]> = {}; for (let d = 1; d <= 7; d++) { const l = (Array.isArray(v?.[d]) ? v[d] : []).slice(0, 6).map((x: any) => { if (!TIME.test(String(x?.[0])) || !TIME.test(String(x?.[1]))) fail(400, 'Enter a full time in the opening hours', 'hours'); const e = x[1] === '00:00' ? '24:00' : x[1]; if (e <= x[0]) fail(400, 'Opening hours must end after they start', 'hours'); return [x[0], e] as [string, string] }).sort((a: any, z: any) => a[0] < z[0] ? -1 : 1); for (let i = 1; i < l.length; i++) if (l[i][0] < l[i - 1][1]) fail(400, 'Opening hours of one day overlap', 'hours'); if (l.length) h[d] = l } return h };
const web = (v: unknown) => { const s = maybe(v, 'website', 256); if (!s) return null; let u; try { u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s) } catch { return fail(400, 'This is not a web address', 'websites') } return u.hostname.includes('.') ? u.href : fail(400, 'This is not a web address', 'websites') };
/** Blocked people carry a phone number or an ID of WhatsApp. */
const theyAre = (w: string) => /^\+?\d{6,20}$/.test(w) ? { user: '+' + w.replace(/\D/g, '') } : { user_id: w };

export default async function (app: FastifyInstance) {
  app.get(W, async r => {
    const c = await account(r); return await tx(c.scope, async q => {
      const x = await channel(q, 'whatsapp'), k = await signKeys(q); if (!x) return { on: false, signup: !!k?.extra.wa_config, old: (await q.one(`select count(*)::int as n from (select 1 from messages where channel = 'WhatsApp' limit 1000) t`))!.n };
      const since = (await q.one(`select max(at) as at from wa_marks where kind = 'account' and now in ('CONNECTED', 'AGAIN')`))?.at || new Date(0), s = x.state || {}, l = await nums(q);
      return { on: true, signup: !!k?.extra.wa_config, way: x.config.way === 'signup' ? 'signup' : 'own', waba: x.config.waba, name: x.config.name, app_id: x.config.app_id, error: x.error, checked_at: x.checked_at, review: s.review || null, verified: s.verified || null, until: s.until || null, ban: s.ban || null, news: s.news || null, more: s.more || [], numbers: l.map(show), zone: c.account.timezone, old_chats: await q.all(`select o.number, coalesce(n.label, n.phone) as name, n.id, o.state, o.progress, o.people, o.messages, o.error, o.asked_at, o.updated_at from wa_old o join wa_numbers n on n.ext_id = o.number where n.biz_app order by o.asked_at desc`),
        first: (await q.one(`select min(at) as at from messages where channel = 'WhatsApp' and not is_out and at >= $1 and ours = any($2)`, [since, l.map(n => n.ext_id)]))?.at || null };
    });
  });
  app.post(W + '/refresh', async r => { const c = await account(r, 'admin'); await limit('wa:' + c.account.id, 40, 15); await said(() => refresh(at(c), true)); return {} });

  /* ---- Numbers ---- */
  app.put(N, async r => {
    const c = await account(r, 'admin'), b = r.body as any; await tx(c.scope, async q => { const n = await one(q, r, true), a = at(c);
      if (b?.label !== undefined) { const v = maybe(b.label, 'name', 60); await q.all('update wa_numbers set label = $2 where id = $1', [n.id, v]); await audit(q, r, c.me, 'Named a WhatsApp number', `${n.phone} ${v || ''}`, a) }
      if (b?.main === true) { await q.all('update wa_numbers set is_main = (id = $1) where is_main or id = $1', [n.id]); await audit(q, r, c.me, 'Changed the main WhatsApp number', n.phone, a) }
      if (b?.careful !== undefined) { await q.all('update wa_numbers set careful = $2 where id = $1', [n.id, !!b.careful]); await audit(q, r, c.me, b.careful ? 'WhatsApp stops sending when quality is low' : 'WhatsApp keeps sending when quality is low', n.phone, a) } }); return {};
  });
  app.post(W + '/numbers', async r => {
    const c = await account(r, 'admin'), ext = String((r.body as any)?.ext_id || ''), a = at(c); if (!/^\d{5,30}$/.test(ext)) return fail(400, 'Choose a number'); await limit('wa:' + c.account.id, 40, 15);
    const x = await tx(c.scope, q => said(() => need(q))), l = await ask(c, () => numbersOf(x.token, x.waba)), s = l.find(n => n.ext_id === ext); if (!s) return fail(404, 'This number is not in your WhatsApp account at Meta any more');
    const n = await tx(c.scope, async q => { const ch = await q.one<Channel>(`select * from channels where kind = 'whatsapp' for update`); if (!ch) return fail(404, 'Not found'); const have = await nums(q), i = insertNumbers([s], ch, a, have.length ? null : ext); await q.all(i.sql, i.v); await setState(q, ch.id, { more: (ch.state?.more || []).filter((m: any) => m.id !== ext) }); await audit(q, r, c.me, 'Added a WhatsApp number', s.phone, a); return (await q.one<Num>('select * from wa_numbers where ext_id = $1', [ext]))! });
    return { problem: s.on || s.biz_app ? null : await register(a, x.token, n) };
  });
  app.delete(N, async r => {
    const c = await account(r, 'admin'); await tx(c.scope, async q => {
      const ch = await q.one<Channel>(`select * from channels where kind = 'whatsapp' for update`), n = await one(q, r, true), l = await nums(q); if (l.length < 2) fail(409, 'This is the only number. Disconnect WhatsApp instead.'); await q.all('delete from wa_numbers where id = $1', [n.id]);
      if (n.is_main) await q.all('update wa_numbers set is_main = true where id = $1', [l.find(x => x.id !== n.id)!.id]); await q.all(`update messages set status = 'Cancelled', error = 'This WhatsApp number was removed' where channel = 'WhatsApp' and ours = $1 and status in ('Scheduled', 'Waiting')`, [n.ext_id]);
      if (ch) await setState(q, ch.id, { more: [...(ch.state?.more || []).filter((m: any) => m.id !== n.ext_id), { id: n.ext_id, phone: n.phone, name: n.name, state: n.state }] }); await audit(q, r, c.me, 'Removed a WhatsApp number', n.phone, at(c));
    }); return {};
  });
  const pinIn = (v: unknown) => /^\d{6}$/.test(String(v ?? '')) ? String(v) : fail(400, 'The PIN has exactly 6 digits', 'pin');
  app.post(N + '/register', async r => {
    const c = await account(r, 'admin'), b = r.body as any, typed = b?.pin ? pinIn(b.pin) : null; await limit('wapin:' + c.account.id, 10, 60); const { n, token } = await with_(c, r); if (n.biz_app) fail(409, 'This number also runs in the WhatsApp Business app, so it does not need this');
    const p = await ask(c, () => register(at(c), token, n, typed || pinOpen(n) || undefined)); if (p) return fail(400, p.text, 'pin'); await tx(c.scope, q => audit(q, r, c.me, 'Registered a WhatsApp number', n.phone, at(c))); return {};
  });
  app.post(N + '/pin', async r => {
    const c = await account(r, 'admin'), b = r.body as any, pin = pinIn(b?.pin); if (String(b?.again) !== pin) fail(400, 'The two PINs are not the same', 'again'); await limit('wapin:' + c.account.id, 10, 60); const { n, token } = await with_(c, r);
    await ask(c, () => graph(token, n.ext_id, { json: { pin } }), 'pin'); await tx(c.scope, async q => { await q.all('update wa_numbers set pin_enc = $2 where id = $1', [n.id, pinSeal(n.id, pin)]); await audit(q, r, c.me, 'Changed the PIN of a WhatsApp number', n.phone, at(c)) }); return {};
  });

  /** Once more, when Meta did not take the question the first time. It is only possible in the first 24 hours. */
  app.post(N + '/old', async r => { const c = await account(r, 'admin'), { n, token } = await with_(c, r); await limit('wa:' + c.account.id, 40, 15); if (!n.biz_app) fail(409, 'This number does not run in the WhatsApp Business app'); const e = await ask(c, () => askOld(at(c), token, n.ext_id)); await tx(c.scope, q => audit(q, r, c.me, 'Asked WhatsApp for the old chats', n.phone, at(c))); if (e) return fail(400, e); return {} });

  /* ---- Business profile ---- */
  const FIELDS = 'about,address,description,email,profile_picture_url,websites,vertical';
  app.get(N + '/profile', async r => {
    const c = await account(r), { n, token } = await with_(c, r); await limit('waread:' + c.account.id, 200, 10); const p = (await ask(c, () => graph(token, `${n.ext_id}/whatsapp_business_profile?fields=${FIELDS}`)))?.data?.[0] || {};
    const v = { about: p.about || '', address: p.address || '', description: p.description || '', email: p.email || '', websites: (p.websites || []).slice(0, 2), vertical: SORTS.includes(p.vertical) ? p.vertical : 'OTHER', picture: p.profile_picture_url || null }; await tx(c.scope, q => q.all('update wa_numbers set profile = $2 where id = $1', [n.id, v])); return { ...v, picture: !!v.picture, sorts: SORTS };
  });
  // The picture lies at WhatsApp. The browser only gets it from here, because pages of this program load nothing from elsewhere.
  app.get(N + '/picture', async (r, p) => {
    const c = await account(r), n = await tx(c.scope, q => one(q, r)), u = String(n.profile?.picture || ''); let ok = false; try { const x = new URL(u); ok = x.protocol === 'https:' && /\.(whatsapp\.net|fbcdn\.net)$/.test(x.hostname) } catch {} if (!ok) return fail(404, 'Not found'); await limit('waread:' + c.account.id, 200, 10);
    const f = await said(() => out(u)).catch(() => null), t = String(f?.headers.get('content-type') || '').split(';')[0]!; if (!f?.ok || !['image/jpeg', 'image/png', 'image/webp'].includes(t) || f.data.length > 6e6) return fail(404, 'Not found'); return p.header('cache-control', 'private, max-age=60').type(t).send(f.data);
  });
  app.put(N + '/profile', { bodyLimit: 8 * 1048576 }, async r => {
    const c = await account(r, 'admin'), b = r.body as any, w = [...new Set((Array.isArray(b?.websites) ? b.websites : []).slice(0, 2).map(web).filter(Boolean))], mail = maybe(b?.email, 'email', 128); if (mail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) fail(400, 'This email address is not complete', 'email');
    const v: any = { messaging_product: 'whatsapp', address: maybe(b?.address, 'address', 256) || '', description: maybe(b?.description, 'description', 256) || '', email: mail || '', websites: w, vertical: oneOf(b?.vertical, SORTS as any, 'category') }, about = maybe(b?.about, 'about', 139); if (about) v.about = about; await limit('wa:' + c.account.id, 40, 15); const { n, token, app: appId } = await with_(c, r);
    if (b?.picture?.data) {
      const f = Buffer.from(String(b.picture.data), 'base64'), type = f[0] === 0xff && f[1] === 0xd8 ? 'image/jpeg' : f.subarray(1, 4).toString() === 'PNG' ? 'image/png' : null; if (!type) return fail(400, 'Use a JPG or PNG picture', 'picture'); if (f.length > 5 * 1048576) return fail(400, 'The picture may have 5 MB at most', 'picture');
      const up = await ask(c, () => graph(token, `${appId}/uploads?${new URLSearchParams({ file_name: type === 'image/png' ? 'picture.png' : 'picture.jpg', file_length: String(f.length), file_type: type })}`, { method: 'POST' }), 'picture'), h = await ask(c, () => graph(token, String(up.id), { body: new Uint8Array(f), headers: { authorization: 'OAuth ' + token, file_offset: '0', 'content-type': 'application/octet-stream' }, ms: 60_000 }), 'picture'); if (!h?.h) return fail(400, 'Meta did not take the picture', 'picture'); v.profile_picture_handle = h.h;
    }
    await ask(c, () => graph(token, `${n.ext_id}/whatsapp_business_profile`, { json: v })); await tx(c.scope, q => audit(q, r, c.me, 'Changed the WhatsApp business profile', n.phone, at(c))); return {};
  });

  /* ---- Reply hours and first words ---- */
  app.get(N + '/hours', async r => {
    const c = await account(r), { n, token } = await with_(c, r); await limit('waread:' + c.account.id, 200, 10); let h = n.hello || {}, stale = false;
    try { const x = (await ask(c, () => graph(token, `${n.ext_id}?fields=conversational_automation`)))?.conversational_automation; if (x) h = { ...h, ...(typeof x.enable_welcome_message === 'boolean' ? { open: x.enable_welcome_message } : {}), prompts: x.prompts || [], commands: (x.commands || []).map((k: any) => ({ name: k.command_name, about: k.command_description })) } } catch { stale = true }
    return { always: !n.hours, hours: n.hours || {}, away: n.away || '', welcome: h.welcome || '', open: h.open === true, prompts: h.prompts || [], commands: h.commands || [], stale, zone: c.account.timezone };
  });
  app.put(N + '/hours', async r => {
    const c = await account(r, 'admin'), b = r.body as any, always = !!b?.always, hours = always ? null : hoursOf(b?.hours); if (hours && !Object.keys(hours).length) fail(400, 'Open at least one day, or choose Always', 'hours'); const away = always ? null : text(b?.away, 'the message outside opening hours', 1000, 1, 'away');
    const welcome = maybe(b?.welcome, 'welcome message', 1000), prompts = [...new Set<string>((Array.isArray(b?.prompts) ? b.prompts : []).map((x: unknown) => maybe(x, 'question', 80)).filter(Boolean))].slice(0, 4), commands = (Array.isArray(b?.commands) ? b.commands : []).slice(0, 30).map((x: any) => ({ name: String(x?.name || '').trim().replace(/^\//, ''), about: String(x?.about || '').trim() })).filter((x: any) => x.name || x.about);
    if (prompts.some(p => EMOJI.test(p))) fail(400, 'WhatsApp does not allow emojis in these questions', 'prompts'); for (const k of commands) { if (!/^[\p{L}\p{N}_-]{1,32}$/u.test(k.name)) fail(400, 'A command is one word of up to 32 letters', 'commands'); if (!k.about || k.about.length > 256 || EMOJI.test(k.about)) fail(400, 'Every command needs a short explanation without emojis', 'commands') } if (new Set(commands.map((k: any) => k.name.toLowerCase())).size < commands.length) fail(400, 'Two commands have the same name', 'commands');
    await limit('wa:' + c.account.id, 40, 15); const { n, token } = await with_(c, r), opens = !!b?.open && !!welcome, was = { open: n.hello?.open === true, prompts: n.hello?.prompts || [], commands: n.hello?.commands || [] }, sent = JSON.stringify({ open: opens, prompts, commands }) !== JSON.stringify(was) || b?.touched === true;
    if (sent) await ask(c, () => graph(token, `${n.ext_id}/conversational_automation`, { json: { enable_welcome_message: opens, prompts, commands: commands.map((k: any) => ({ command_name: k.name, command_description: k.about })) } }), 'prompts');
    await tx(c.scope, async q => { await q.all('update wa_numbers set hours = $2, away = $3, hello = $4 where id = $1', [n.id, hours && JSON.stringify(hours), away, { welcome, open: opens, prompts, commands }]); await audit(q, r, c.me, 'Changed the WhatsApp reply hours', n.phone, at(c)) }); return {};
  });

  /* ---- Quality and blocked people ---- */
  app.get(W + '/quality', async r => {
    const c = await account(r), x = r.query as any, before = /^\d{1,18}$/.test(String(x.before || '')) ? x.before : null; return await tx(c.scope, async q => { const ch = await channel(q, 'whatsapp'), l = await q.all(`select m.id, m.kind, m.was, m.now, m.text, m.at, coalesce(n.label, n.phone) as number from wa_marks m left join wa_numbers n on n.id = m.number_id where $1::bigint is null or m.id < $1 order by m.id desc limit 21`, [before]), held = (await q.one(`select count(*)::int as n from messages m join wa_numbers n on n.ext_id = m.ours where m.channel = 'WhatsApp' and m.status = 'Waiting' and m.bulk and n.careful and n.low_at is not null`))!.n;
      return { numbers: (await nums(q)).map(show), limits: (ch?.state?.limits || []).filter((z: any) => !z.until || z.until > Date.now()), ban: ch?.state?.ban || null, marks: l.slice(0, 20), next: l.length > 20 ? l[19]!.id : null, held } });
  });
  app.get(N + '/blocked', async r => {
    const c = await account(r), after = String((r.query as any).after || '').slice(0, 500), { n, token } = await with_(c, r); await limit('waread:' + c.account.id, 200, 10); const d = await ask(c, () => graph(token, `${n.ext_id}/block_users?${new URLSearchParams({ limit: '25', ...(after ? { after } : {}) })}`)), l = (d?.data || []).map((x: any) => String(x.wa_id || x.user_id || '')).filter(Boolean), keys = l.flatMap((x: string) => [x, '+' + x]);
    const who = l.length ? await tx(c.scope, q => q.all(`select p.contact_id, p.theirs, p.phone, k.name, k.deleted_at, k.owner_id from net_people p join contacts k on k.id = p.contact_id where p.channel = 'WhatsApp' and p.ours = $1 and (p.theirs = any($2) or p.phone = any($2))`, [n.ext_id, keys])) : [];
    return { rows: l.map((x: string) => { const p = who.find(w => [w.theirs, w.phone].some(z => z === x || z === '+' + x)), mine = p && !p.deleted_at && (!c.onlyMine || p.owner_id === c.me.id); return { who: x, phone: /^\d+$/.test(x) ? '+' + x : null, contact: mine ? p.contact_id : null, name: mine ? p.name : null } }), next: d?.paging?.next || l.length === 25 ? d?.paging?.cursors?.after || null : null };
  });
  app.post(N + '/blocked', async r => {
    const c = await account(r, 'admin'), i = id((r.body as any)?.contact), { n, token } = await with_(c, r), p = await tx(c.scope, q => q.one(`select id, theirs, phone, in_at > now() - interval '24 hours' as fresh from net_people where contact_id = $1 and channel = 'WhatsApp' and ours = $2 order by in_at desc nulls last limit 1`, [i, n.ext_id])); await limit('wa:' + c.account.id, 40, 15);
    if (!p?.fresh) return fail(409, 'WhatsApp only blocks people who have written to this number in the last 24 hours', 'contact'); const d = await ask(c, () => graph(token, `${n.ext_id}/block_users`, { json: { messaging_product: 'whatsapp', block_users: [theyAre(p.phone || p.theirs)] } }), 'contact'), e = d?.block_users?.failed_users?.[0]?.errors?.[0]; if (e) return fail(400, e.code === 131047 ? 'WhatsApp only blocks people who have written to this number in the last 24 hours' : String(e.message || 'WhatsApp did not block this person').slice(0, 300), 'contact');
    await tx(c.scope, async q => { await q.all('update net_people set blocked_at = now() where id = $1', [p.id]); await q.all(`update messages set status = 'Cancelled', error = 'This person is blocked on WhatsApp' where channel = 'WhatsApp' and contact_id = $1 and ours = $2 and status in ('Scheduled', 'Waiting')`, [i, n.ext_id]); await audit(q, r, c.me, 'Blocked somebody on WhatsApp', p.phone || p.theirs, at(c)) }); return {};
  });
  app.post(N + '/unblock', async r => {
    const c = await account(r, 'admin'), w = text((r.body as any)?.who, 'person', 200, 3), { n, token } = await with_(c, r), z = w.replace(/^\+/, ''); await limit('wa:' + c.account.id, 40, 15); const d = await ask(c, () => graph(token, `${n.ext_id}/block_users`, { method: 'DELETE', json: { messaging_product: 'whatsapp', block_users: [theyAre(w)] } })), e = d?.block_users?.failed_users?.[0]?.errors?.[0]; if (e) return fail(400, String(e.message || 'WhatsApp did not unblock this person').slice(0, 300));
    await tx(c.scope, async q => { await q.all(`update net_people set blocked_at = null where channel = 'WhatsApp' and ours = $1 and (theirs = any($2) or phone = any($2))`, [n.ext_id, [z, '+' + z]]); await audit(q, r, c.me, 'Unblocked somebody on WhatsApp', w, at(c)) }); return {};
  });

  /* ---- Links that open a chat ---- */
  const L = N + '/links', code = (r: any) => /^[A-Za-z0-9]{4,40}$/.test(r.params.code) ? r.params.code as string : fail(404, 'Not found'), linkOf = (x: any) => ({ code: String(x.code), text: String(x.prefilled_message || ''), url: /^https:\/\//.test(x.deep_link_url || '') ? x.deep_link_url : `https://wa.me/message/${x.code}` });
  app.get(L, async r => { const c = await account(r), after = String((r.query as any).after || '').slice(0, 500), { n, token } = await with_(c, r); await limit('waread:' + c.account.id, 200, 10); const d = await ask(c, () => graph(token, `${n.ext_id}/message_qrdls?${new URLSearchParams({ fields: 'code,prefilled_message,deep_link_url', limit: '25', ...(after ? { after } : {}) })}`)); return { rows: (d?.data || []).map(linkOf), next: d?.paging?.next ? d.paging.cursors?.after || null : null } });
  const words = (r: any) => text(r.body?.text, 'the first message', 140, 1, 'text');
  app.post(L, async r => { const c = await account(r, 'admin'), t = words(r), { n, token } = await with_(c, r); await limit('wa:' + c.account.id, 40, 15); const d = await ask(c, () => graph(token, `${n.ext_id}/message_qrdls`, { json: { prefilled_message: t, generate_qr_image: 'SVG' } }), 'text'); await tx(c.scope, q => audit(q, r, c.me, 'Made a WhatsApp QR code', t, at(c))); return linkOf(d) });
  app.put(L + '/:code', async r => { const c = await account(r, 'admin'), t = words(r), k = code(r), { n, token } = await with_(c, r); await limit('wa:' + c.account.id, 40, 15); await ask(c, () => graph(token, `${n.ext_id}/message_qrdls`, { json: { prefilled_message: t, code: k } }), 'text'); await tx(c.scope, q => audit(q, r, c.me, 'Changed a WhatsApp QR code', t, at(c))); return {} });
  app.delete(L + '/:code', async r => { const c = await account(r, 'admin'), k = code(r), { n, token } = await with_(c, r); await ask(c, () => graph(token, `${n.ext_id}/message_qrdls/${k}`, { method: 'DELETE' })); await tx(c.scope, q => audit(q, r, c.me, 'Deleted a WhatsApp QR code', k, at(c))); return {} });
}
/** Stands on the page of a contact who is blocked. */
export const blockedCard = async (q: Q, _at: At, contact: string) => { const l = isId(contact) ? await q.all(`select p.blocked_at, coalesce(n.label, n.phone) as number from net_people p left join wa_numbers n on n.ext_id = p.ours where p.contact_id = $1 and p.blocked_at is not null`, [contact]) : []; return l.length ? { title: 'WhatsApp', icon: 'ban', go: 'set-whatsapp/quality', rows: l.map(x => ({ text: 'This person is blocked on WhatsApp', tr: true as const, note: x.number || '' })) } : null };
