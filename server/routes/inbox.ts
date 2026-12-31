// The inbox: conversations, messages with their files, saved replies.
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from '../db.ts';
import { account, email, fail, id, isId, oneOf, text } from '../http.ts';
import { isNet, NETS, type Net } from '../meta/base.ts';
import { MAXLEN, netsOf, queueNet, queueTemplate, react } from '../meta/out.ts';
import { queue, say, type NewFile } from '../talk.ts';
import { useDraft } from '../ai/chat.ts';
import { e164 } from '../twilio.ts';
import { PEOPLE } from './deals.ts';
import { once } from '../mobile/once.ts';
import { pick, pooled } from '../line/pools.ts';

type Acc = Awaited<ReturnType<typeof account>>;
const V = '/api/accounts/:acc/conversations', M = '/api/accounts/:acc/messages', S = '/api/accounts/:acc/snippets';
export const mineOf = (c: Acc) => c.onlyMine ? c.me.id : null, MINE = '($1::uuid is null or c.owner_id = $1)';
export const MSG = `m.company, m.id, m.contact_id, m.channel, m.is_out, m.status, m.subject, m.body, m.ours, m.theirs, m.auto, m.error, m.error_code, m.send_at, m.at, m.seconds, m.recordings, m.note, m.user_id, m.opened_at, m.extra, (select left(coalesce(nullif(z.body, ''), z.subject, ''), 140) from messages z where z.contact_id = m.contact_id and z.provider_id = coalesce(m.extra->>'to', case when m.channel in ('WhatsApp', 'Facebook', 'Instagram', 'TikTok') then m.reply_to end)) as quote, u.name as who, coalesce((select json_agg(json_build_object('id', f.id, 'name', f.name, 'type', f.type, 'size', f.size) order by f.created_at, f.id) from files f where f.message_id = m.id), '[]') as files`;
/** Whether text messages, calls and email can be used right now, for the composer and the phone. */
export const ways = async (q: Q) => { const l = await q.all('select kind, config from channels'), t = l.find(x => x.kind === 'twilio')?.config, m = l.find(x => x.kind === 'email')?.config; return { dial: t?.dial || '', calls: !!t?.app, email: m ? { address: m.address, name: m.name, receives: !!m.imap_host } : null, nets: l.filter(x => x.kind === 'whatsapp').map(() => 'WhatsApp').concat(l.some(x => x.kind === 'meta') ? ['Facebook', 'Instagram'] : []).concat(l.some(x => x.kind === 'tiktok') ? ['TikTok'] : []), pools: t ? await pooled(q) : {}, numbers: t ? await q.all('select id, phone, label, sms, voice, mms, is_main, record, (select c.company from channels c where c.id = numbers.channel_id) as company from numbers order by is_main desc, created_at') : [] } };
/** Reads the words that were searched for. */
const like = (s: string) => `%${s.toLowerCase().trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`;
const SAFE = /^image\/(png|jpe?g|gif|webp)$/;
export const oneContact = async (q: Q, c: Acc, i: string) => await q.one(`select c.id, c.name, c.email, c.phone, c.company, c.tags, c.owner_id, c.no_sms, c.no_email, c.no_calls, c.no_wa, c.no_dm, c.deleted_at, u.name as owner from contacts c left join users u on u.id = c.owner_id where ${MINE} and c.id = $2`, [mineOf(c), i]) || fail(404, 'Not found');

export default async function (app: FastifyInstance) {
  app.get(V, async r => {
    const c = await account(r), z = r.query as any, v: unknown[] = [mineOf(c)], w = [MINE, 'c.deleted_at is null'], add = (s: string, x: unknown) => { v.push(x); w.push(s.replaceAll('?', '$' + v.length)) }, tab = String(z.tab || 'all');
    w.push(tab === 'closed' ? 'v.closed' : tab === 'starred' ? 'v.starred' : 'not v.closed'); if (tab === 'unread') w.push('v.unread > 0'); if (tab === 'mine') add('c.owner_id = ?', c.me.id); if (['SMS', 'Email', 'Call', 'Chat', ...NETS].includes(z.channel)) add('v.channel = ?', z.channel); if (z.owner === 'none') w.push('c.owner_id is null'); else if (isId(z.owner)) add('c.owner_id = ?', z.owner); if (z.tag) add('? = any(c.tags)', String(z.tag)); if (z.wait) w.push('not v.last_out');
    if (String(z.q || '').trim()) { w[2] = 'true'; add('(c.search like ? or c.id in (select people_who_wrote(?)))', like(String(z.q))) }
    if (z.before && isId(z.id) && !isNaN(Date.parse(z.before))) { v.push(z.before, z.id); w.push(`(date_trunc('milliseconds', v.last_at), v.contact_id) < ($${v.length - 1}::timestamptz, $${v.length}::uuid)`) }
    return await tx(c.scope, async q => ({ ways: await ways(q), rows: await q.all(`select v.contact_id as id, c.name, v.channel, v.last_text, v.last_out, v.last_at, v.unread, v.starred, v.closed, exists (select 1 from messages m where m.contact_id = c.id and m.status = 'Failed' and m.is_out and m.at > now() - interval '7 days') as failed from conversations v join contacts c on c.id = v.contact_id where ${w.join(' and ')} order by date_trunc('milliseconds', v.last_at) desc, v.contact_id desc limit 40`, v), ...(await count(q, c)) }));
  });
  const count = async (q: Q, c: Acc) => await q.one(`select (count(*) filter (where v.unread > 0 and not v.closed))::int as unread, max(v.last_at) as last from conversations v join contacts c on c.id = v.contact_id where ${MINE} and c.deleted_at is null`, [mineOf(c)]);
  /** Asked every few seconds by an open screen, so it stays small. stamp changes when anything in this conversation changes. */
  app.get('/api/accounts/:acc/pulse', async r => {
    const c = await account(r), k = (r.query as any).contact; return await tx(c.scope, async q => ({ ...await count(q, c), ...(isId(k) ? { stamp: (await q.one(`select md5(coalesce(string_agg(m.id::text || m.status || coalesce(m.note, '') || m.recordings::text || coalesce(m.opened_at::text, '') || coalesce(m.extra::text, ''), ',' order by m.at desc, m.id), '')) as s from (select m.* from messages m join contacts c on c.id = m.contact_id where ${MINE} and m.contact_id = $2 order by m.at desc, m.id limit 40) m`, [mineOf(c), k])).s + ((await q.one(`select string_agg(t.status || t.seq || (t.draft is not null)::text || coalesce((t.due_at < now() + interval '20 seconds')::text, ''), ',' order by t.id) as s from ai_talks t join contacts c on c.id = t.contact_id where ${MINE} and t.contact_id = $2`, [mineOf(c), k]))?.s || '') } : {}) }));
  });
  app.get(V + '/:id', async r => {
    const c = await account(r), i = id((r.params as any).id), z = r.query as any, before = z.before && !isNaN(Date.parse(z.before)) ? z.before : null;
    return await tx(c.scope, async q => {
      const k = await oneContact(q, c, i), items = await q.all(`select * from (select 'm' as t, m.at, m.id, row_to_json(m) as x from (select ${MSG} from messages m left join users u on u.id = m.user_id where m.contact_id = $1) m union all select 'n', n.created_at, n.id, json_build_object('id', n.id, 'body', n.body, 'who', u.name, 'at', n.created_at, 'user_id', n.user_id) from notes n left join users u on u.id = n.user_id where n.contact_id = $1) z where ($2::timestamptz is null or at < $2 or (at = $2 and id > $3)) order by at desc, id limit 50`, [i, before, isId(z.id) ? z.id : null]);
      return { contact: k, state: await q.one('select starred, closed, unread from conversations where contact_id = $1', [i]) || { starred: false, closed: false, unread: 0 }, items: items.reverse().map(x => ({ t: x.t, ...x.x })), more: items.length === 50, ways: await ways(q), nets: await netsOf(q, i), people: await q.all(PEOPLE), snippets: await q.all('select id, name, body from snippets order by lower(name)'), chat: await q.one(`select page, seen_at, seen_at > now() - interval '30 seconds' as here from chat_visitors where contact_id = $1 order by seen_at desc limit 1`, [i]), talks: await q.all(`select t.id, t.channel, t.status, t.reason, t.draft, t.resume_at, t.due_at is not null and t.due_at < now() + interval '20 seconds' as busy, g.name as agent, g.is_on from ai_talks t join ai_agents g on g.id = t.agent_id and g.deleted_at is null where t.contact_id = $1 and t.channel <> 'Call' and t.updated_at > now() - interval '30 days' and (t.visitor_id is null or t.visitor_id = (select id from chat_visitors where contact_id = $1 order by seen_at desc limit 1)) order by t.updated_at desc`, [i]), subject: (await q.one(`select subject from messages where contact_id = $1 and channel = 'Email' and subject is not null order by at desc limit 1`, [i]))?.subject || '', calendars: await q.all(`select id, name, slug from calendars where deleted_at is null and is_on order by created_at`) };
    });
  });
  app.post(V + '/:id', async r => {
    const c = await account(r), i = id((r.params as any).id), b = r.body as any; await tx(c.scope, async q => {
      await oneContact(q, c, i); const on = (k: string) => typeof b?.[k] === 'boolean' ? b[k] : null;
      await q.all(`update conversations set starred = coalesce($2, starred), closed = coalesce($3, closed), unread = case when $4::boolean is null then unread when $4 then greatest(unread, 1) else 0 end where contact_id = $1`, [i, on('starred'), on('closed'), on('unread')]);
      if ('owner_id' in b && !c.onlyMine) { if (b.owner_id && (!isId(b.owner_id) || !(await q.one('select 1 from memberships where user_id = $1', [b.owner_id])))) fail(400, 'Choose somebody from the team', 'owner_id'); await q.all('update contacts set owner_id = $2, updated_at = now() where id = $1', [i, b.owner_id || null]) }
    }); return {};
  });

  /** The AI agent in one conversation: stop it, let it go on, use or throw away what it suggests. */
  app.post(V + '/:id/agent', async r => {
    const c = await account(r), i = id((r.params as any).id), b = r.body as any, what = oneOf(b?.do, ['off', 'on', 'send', 'drop'] as const, 'what'); await tx(c.scope, async q => {
      await oneContact(q, c, i); const t = await q.one(`select * from ai_talks where id = $1 and contact_id = $2 and channel <> 'Call' for update`, [id(b.talk), i]); if (!t) return fail(404, 'Not found');
      if (what === 'send') { if (!t.draft) fail(409, 'This suggestion is gone'); await useDraft(q, at(c), t, text(b.body, 'a message', t.channel === 'SMS' ? 1600 : isNet(t.channel) ? MAXLEN[t.channel as Net] : 20000, 1, 'body'), c.me.id) }
      else if (what === 'drop') await q.all('update ai_talks set draft = null where id = $1', [t.id]);
      else await q.all(`update ai_talks set status = $2, reason = $3, resume_at = null, due_at = null, lease = null, lease_until = null, seq = seq + 1, draft = null, tries = 0, updated_at = now() where id = $1`, [t.id, what === 'on' ? 'On' : 'Off', what === 'on' ? null : 'Turned off by hand']);
    }); return {};
  });

  /* Messages */
  const MAX: Record<string, number> = { SMS: 5e6, Email: 10e6, WhatsApp: 10e6, Facebook: 10e6, Instagram: 10e6, TikTok: 10e6 };
  const readFiles = (v: unknown, ch: string): NewFile[] => { const l = (Array.isArray(v) ? v : []).slice(0, 10).map((f: any) => ({ name: text(f?.name, 'file', 150, 1, 'files'), type: /^[\w.+-]+\/[\w.+-]+$/.test(String(f.type)) ? String(f.type).toLowerCase() : 'application/octet-stream', data: Buffer.from(String(f.data || ''), 'base64') })); if (l.reduce((n, f) => n + f.data.length, 0) > MAX[ch]!) fail(413, ch === 'SMS' ? 'Pictures in a text message may have 5 MB together' : ch === 'Email' ? 'Files in an email may have 10 MB together' : 'Files may have 10 MB together here', 'files'); if (l.some(f => !f.data.length)) fail(400, 'This file is empty', 'files'); if (ch === 'SMS' && l.some(f => !SAFE.test(f.type))) fail(400, 'Only pictures can go in a text message', 'files'); return l };
  app.post(M, { bodyLimit: 15 * 1024 * 1024 }, async r => {
    const c = await account(r), b = r.body as any, ch = oneOf(b?.channel, ['SMS', 'Email', 'Chat', ...NETS] as const, 'channel'), files = ch === 'Chat' ? [] : readFiles(b.files, ch), body = typeof b.body === 'string' ? b.body.replace(/\0/g, '').trim() : ''; let when: Date | null = null;
    if (!body && !files.length && !b.template) fail(400, 'Write a message first', 'body'); if (body.length > (ch === 'SMS' ? 1600 : ch === 'Chat' ? 4000 : 50000)) fail(400, ch === 'SMS' ? 'A text message may have up to 1,600 characters' : 'This text is too long', 'body');
    return await tx(c.scope, q => once(q, at(c), c.me.id, b.once, async () => {
      if (b.when) { if (!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d$/.test(String(b.when))) fail(400, 'Choose a day and a time', 'when'); when = (await q.one<{ t: Date }>('select ($1::timestamp at time zone $2) as t', [b.when, c.account.timezone]).catch(() => fail(400, 'Choose a day and a time', 'when')))!.t; if (+when < Date.now()) fail(400, 'This time is already over', 'when'); if (+when > Date.now() + 366 * 86400_000) fail(400, 'Choose a time within one year', 'when') }
      const k = await oneContact(q, c, id(b.contact_id)); if (k.deleted_at) fail(409, 'This contact was deleted'); const w = await ways(q), base = { contact: k.id, body, user: c.me.id, when, files };
      if (ch === 'SMS') {
        if (k.no_sms) fail(409, 'This person has opted out of text messages'); const n = await pick(q, at(c), { kind: 'sms', use: 'inbox', to: e164(k.phone, w.dial), contact: k.id, asked: b.number_id, usual: true, free: true }); if (!n) return fail(409, 'Connect a phone number for text messages first');
        if (files.length && !n.mms) fail(409, 'This number cannot send pictures', 'files'); const to = e164(k.phone, w.dial); if (!to) return fail(400, 'This contact has no full phone number'); return { id: await queue(q, at(c), { ...base, channel: ch, ours: n.phone, theirs: to }) };
      }
      if (ch === 'Chat') { const v = await q.one('select id from chat_visitors where contact_id = $1 order by seen_at desc limit 1', [k.id]); if (!v) return fail(409, 'This person has never written in the website chat'); if (when) fail(400, 'A chat message goes out at once', 'when'); return { id: await say(q, at(c), { contact: k.id, visitor: v.id, body, user: c.me.id }) } }
      if (isNet(ch)) {
        const to = { contact: k.id, user: c.me.id, when, ours: typeof b.number_id === 'string' && ch === 'WhatsApp' ? b.number_id : null }, old = isId(b.reply_to) ? await q.one('select provider_id from messages where id = $1 and contact_id = $2 and channel = $3', [b.reply_to, k.id, ch]) : null, vals = Object.fromEntries(Object.entries(b.values || {}).slice(0, 30).map(([a, z]) => [a.slice(0, 80), String(z ?? '').slice(0, 600)]));
        const x = b.template && ch === 'WhatsApp' ? await queueTemplate(q, at(c), { ...to, template: id(b.template), values: vals }) : await queueNet(q, at(c), { ...to, net: ch, body, files, reply: old?.provider_id || null, extra: ['call', 'place', 'phone'].includes(b.ask) && ch === 'WhatsApp' ? { ask: b.ask } : undefined }); return 'why' in x ? fail(409, x.why) : x;
      }
      if (!w.email) return fail(409, 'Connect a mailbox first'); if (k.no_email) fail(409, 'This person does not want email'); if (!k.email) return fail(400, 'This contact has no email address');
      const subject = text(b.subject, 'a subject', 300, 1, 'subject').replace(/[\r\n]+/g, ' '), old = isId(b.reply_to) ? await q.one(`select provider_id from messages where id = $1 and contact_id = $2 and channel = 'Email'`, [b.reply_to, k.id]) : null;
      const more = (v: unknown, f: string) => { const l = [...new Set(String(v ?? '').split(/[,;\s]+/).filter(Boolean).map(x => email(x, f)))]; if (l.length > 10) fail(400, 'Up to 10 addresses are possible here', f); return l }, cc = more(b.cc, 'cc'), bcc = more(b.bcc, 'bcc').filter(x => !cc.includes(x)), all = [...cc, ...bcc], no = all.length && await q.one('select email from contacts where lower(email) = any($1) and no_email and deleted_at is null limit 1', [all]); if (no) fail(409, 'One of the people who get a copy does not want email', cc.includes(String(no.email).toLowerCase()) ? 'cc' : 'bcc');
      return { id: await queue(q, at(c), { ...base, ...(all.length ? { extra: { ...(cc.length ? { cc } : {}), ...(bcc.length ? { bcc } : {}) } } : {}), channel: ch, subject, ours: w.email.address, theirs: k.email.toLowerCase(), reply: old?.provider_id?.startsWith('<') ? old.provider_id : null }) };
    }));
  });
  app.post(M + '/:id/react', async r => { const c = await account(r), i = id((r.params as any).id), e = String((r.body as any)?.emoji || '').slice(0, 16); if (!await tx(c.scope, q => q.one(`select 1 from messages m join contacts c on c.id = m.contact_id where ${MINE} and m.id = $2`, [mineOf(c), i]))) fail(404, 'Not found'); await react(at(c), i, e).catch(x => fail(409, x.message)); return {} });
  const at = (c: Acc) => ({ agency: c.agency.id, account: c.account.id });
  /** Sends a failed message again, sends a planned one now, or stops one that has not gone out. The status in the condition makes two clicks count as one. */
  app.post(M + '/:id/:what', async r => {
    const c = await account(r), i = id((r.params as any).id), what = oneOf((r.params as any).what, ['resend', 'now', 'cancel'] as const, 'what'); await tx(c.scope, async q => {
      const own = `from contacts c where c.id = m.contact_id and ${MINE} and m.id = $2 and m.is_out and m.channel <> 'Call'`, x = await q.one(what === 'cancel' ? `update messages m set status = 'Cancelled', error = null ${own} and m.status in ('Scheduled', 'Waiting') returning m.id` : `update messages m set status = 'Waiting', tries = 0, error = null, error_code = null, send_at = now(), at = now() ${own} and m.status in (${what === 'now' ? `'Scheduled'` : `'Failed', 'Cancelled'`}) returning m.id`, [mineOf(c), i]); if (!x) fail(409, 'This message has already changed. Look at it again.');
    }); return {};
  });
  app.get('/api/accounts/:acc/files/:id', async (r, p) => {
    const c = await account(r), f = await tx(c.scope, q => q.one(`select f.name, f.type, f.data from files f join messages m on m.id = f.message_id join contacts c on c.id = m.contact_id where ${MINE} and f.id = $2`, [mineOf(c), id((r.params as any).id)])); if (!f) return fail(404, 'Not found');
    const show = SAFE.test(f.type); return p.type(show ? f.type : 'application/octet-stream').header('content-disposition', `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`).header('cache-control', 'private, max-age=86400').send(f.data);
  });

  /* Saved replies */
  app.get(S, async r => { const c = await account(r); return await tx(c.scope, q => q.all('select id, name, body from snippets order by lower(name)')) });
  const snippet = (b: any) => [text(b?.name, 'a name', 80, 1, 'name'), text(b.body, 'the text', 5000, 1, 'body')];
  // Everybody answers with them. Whoever sees only the own contacts uses them, and adds to them, but does not change what others send.
  const team = async (r: any) => { const c = await account(r); if (c.onlyMine) fail(403, 'You do not have access to this'); return c };
  app.post(S, async r => { const c = await account(r), v = snippet(r.body); return await tx(c.scope, q => q.one('insert into snippets (agency_id, account_id, name, body) values ($1, $2, $3, $4) returning id', [c.agency.id, c.account.id, ...v])) });
  app.put(S + '/:id', async r => { const c = await team(r), v = snippet(r.body); if (!(await tx(c.scope, q => q.one('update snippets set name = $2, body = $3 where id = $1 returning id', [id((r.params as any).id), ...v])))) fail(404, 'Not found'); return {} });
  app.delete(S + '/:id', async r => { const c = await team(r); await tx(c.scope, q => q.all('delete from snippets where id = $1', [id((r.params as any).id)])); return {} });
}
