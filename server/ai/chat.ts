// The agent that answers text messages, emails and the chat on a website. An answer goes out once, even when the server stops in the middle, and never when the customer has written again in the meantime.
import { randomUUID } from 'node:crypto';
import { tx, type Q } from '../db.ts';
import { homeOf } from '../fill.ts';
import { fail } from '../http.ts';
import { freeNow, isNet, offOf, wayTo, type Net } from '../meta/base.ts';
import { MAXLEN, queueNet } from '../meta/out.ts';
import { queue, say, type At } from '../talk.ts';
import { answer, context, inHours, situation, tellPeople, type Line } from './agent.ts';
import { AiError } from './client.ts';

const SYS = { scope: 'system' } as const, NONE = '00000000-0000-0000-0000-000000000000', KEY = { SMS: 'sms', Email: 'email', Chat: 'chat', WhatsApp: 'wa', Facebook: 'fb', Instagram: 'ig', TikTok: 'tk' } as const;
type Ch = keyof typeof KEY;
export const agentOn = (q: Q, ch: Ch) => q.one(`select id, name, live from ai_agents where kind = 'chat' and is_on and deleted_at is null and (live->'on'->>$1)::boolean order by created_at limit 1`, [KEY[ch]]);

/** Somebody wrote. When an agent looks after this channel, it answers a moment later. Runs in the transaction that stores the message. */
export async function heard(q: Q, at: At, m: { contact: string; channel: Ch; visitor?: string | null; ours?: string | null; theirs?: string | null; reply?: string | null; subject?: string | null }): Promise<string | null> {
  const a = await agentOn(q, m.channel); if (!a) return null; const d = a.live, wait = m.channel === 'Chat' ? 1 : m.channel === 'Email' ? Math.max(30, d.limits.wait) : d.limits.wait;
  const t = (await q.one(`insert into ai_talks (agency_id, account_id, agent_id, contact_id, channel, visitor_id) values ($1, $2, $3, $4, $5, $6) on conflict (contact_id, channel, coalesce(visitor_id, '${NONE}')) where channel <> 'Call' do update set agent_id = excluded.agent_id returning *, updated_at < now() - interval '24 hours' as old`, [at.agency, at.account, a.id, m.contact, m.channel, m.visitor || null]))!;
  const back = t.status !== 'On' && t.status !== 'Off' && t.resume_at && +t.resume_at <= Date.now(), on = t.status === 'On' || back, go = on && await inHours(q, at, d.hours, true);
  await q.all(`update ai_talks set status = $2, reason = case when $2 = 'On' then null else reason end, resume_at = case when $2 = 'On' then null else resume_at end, seq = seq + 1, follow = 0, tries = 0, draft = null, sent = case when $3 then 0 else sent end, due_at = case when $4 then now() + $5 * interval '1 second' end, ours = $6, theirs = $7, reply_to = $8, subject = $9, updated_at = now() where id = $1`, [t.id, on ? 'On' : t.status, t.old || back, go, wait, m.ours || null, m.theirs || null, m.reply || null, m.subject || null]);
  return go ? t.id : null;
}

const lines = async (q: Q, t: any): Promise<Line[]> => (await q.all(`select m.is_out, m.channel, m.body, m.subject, m.auto, m.at, u.name as who, (select string_agg(f.name, ', ') from files f where f.message_id = m.id) as files from messages m left join users u on u.id = m.user_id where m.contact_id = $1 and m.channel <> 'Call' and ($2::uuid is null or m.visitor_id = $2) and ($3 <> 'Chat' or m.visitor_id = $2) and m.status not in ('Scheduled', 'Cancelled', 'Failed') and not m.bulk order by m.at desc, m.id limit 30`, [t.contact_id, t.visitor_id, t.channel])).reverse().map(m => ({ r: m.is_out ? 'us' as const : 'them' as const, x: (m.channel === 'Email' ? unquote(m.body) : m.body).slice(0, 3000) + (m.files ? ` [files: ${m.files}]` : ''), who: m.is_out ? m.who ? `${m.who} from the team` : m.auto && m.auto !== 'AI agent' ? 'Automatic message' : 'You' : undefined }));
/** Only what is new in an email, without the older mails below it. */
export const unquote = (s: string) => { const i = s.search(/\n[^\S\n]*(>|On .{5,200}wrote:|-{3,}\s*(Original|Forwarded)|_{10,}|From: .+\n)/i); return (i > 0 ? s.slice(0, i) : s).trim() };

/** Writes and sends one answer. Several programs may try the same one; only the first gets it. */
export async function turn(at: At, id: string): Promise<void> {
  const scope = { scope: 'account', ...at } as const, lease = randomUUID();
  const x = await tx(scope, async q => {
    const t = await q.one(`update ai_talks set lease = $2, lease_until = now() + interval '4 minutes', tries = tries + 1 where id = $1 and status = 'On' and due_at <= now() and (lease_until is null or lease_until < now()) returning *`, [id, lease]); if (!t) return null;
    const a = await q.one('select name, live from ai_agents where id = $1 and is_on and deleted_at is null', [t.agent_id]), k = (await q.one('select c.no_sms, c.no_email, c.no_wa, c.no_dm, c.deleted_at, a.status, g.status as agency from contacts c join accounts a on a.id = c.account_id join agencies g on g.id = c.agency_id where c.id = $1', [t.contact_id]))!;
    if (!a || k.deleted_at || k.status !== 'Active' || k.agency !== 'Active' || (t.channel === 'SMS' && k.no_sms) || (t.channel === 'Email' && k.no_email) || (isNet(t.channel) && k[offOf(t.channel)])) { await q.all('update ai_talks set due_at = null, lease = null, lease_until = null where id = $1', [id]); return null }
    if (t.sent >= a.live.limits.max) { await hand(q, at, t, a.live, 'The most messages for one day were reached'); return null }
    const l = await lines(q, t), last = l.at(-1), follow = last?.r === 'us'; if (!last || (follow && (!a.live.follow.on || t.follow >= a.live.follow.times))) { await q.all('update ai_talks set due_at = null, lease = null, lease_until = null where id = $1', [id]); return null }
    if (follow && !await inHours(q, at, { on: true, from: '09:00', to: '20:00', days: [1, 2, 3, 4, 5, 6, 7] })) { await q.all(`update ai_talks set due_at = now() + interval '1 hour', lease = null, lease_until = null, tries = 0 where id = $1`, [id]); return null }
    // The other company has closed its door until the customer writes again.
    if (isNet(t.channel)) { const w = await wayTo(q, t.contact_id, t.channel, t.ours); if ('why' in w || !freeNow(w)) { await q.all('update ai_talks set due_at = null, lease = null, lease_until = null where id = $1', [id]); return null } }
    const c = await context(q, at, { kind: 'chat', name: a.name, doc: a.live }, { channel: t.channel, talk: t as any, contact: t.contact_id, known: t.channel !== 'Chat' }); return { t, a, c, follow, words: await situation(q, c, l, { follow, subject: t.subject }) };
  }); if (!x) return; const { t, a, c } = x, d = a.live;
  let said = '', stop: AiError | null = null; try { said = await answer(c, x.words, { feature: t.channel === 'Chat' ? 'Website chat' : t.channel === 'Email' ? 'Email agent' : 'Text messages', ref: t.id }) } catch (e: any) { stop = e instanceof AiError ? e : new AiError('failed', 'The AI agent could not answer', true); if (!(e instanceof AiError)) console.error('agent:', e.message) }
  await tx(scope, async q => {
    const n = await q.one('select * from ai_talks where id = $1 for update', [id]); if (!n || n.lease !== lease) return; // a person stepped in, or somebody else has it now
    if (n.seq !== t.seq) return void await q.all('update ai_talks set lease = null, lease_until = null, tries = 0 where id = $1', [id]); // there is something newer to answer
    if (stop) { if (stop.again && n.tries < 5) return void await q.all(`update ai_talks set lease = null, lease_until = null, due_at = now() + $2 * interval '1 second' where id = $1`, [id, [5, 20, 60, 180][n.tries - 1] || 180]); return void await hand(q, at, n, d, stop.message, stop.why) }
    const body = said.slice(0, t.channel === 'SMS' ? 1600 : isNet(t.channel) ? Math.min(MAXLEN[t.channel as Net], 2000) : 20000), suggest = d.mode === 'suggest' && t.channel !== 'Chat'; if (body && suggest) await q.all('update ai_talks set draft = $2, draft_at = now() where id = $1', [id, body]); else if (body) await out(q, at, n, body);
    const goal = c.end.goal && d.stop_goal, more = d.follow.on && !c.end.goal && !c.end.hand && (body || c.end.quiet) && !c.end.quiet && n.follow + (x.follow ? 1 : 0) < d.follow.times && !suggest;
    await q.all(`update ai_talks set lease = null, lease_until = null, tries = 0, sent = sent + $2, follow = follow + $3, due_at = case when $4 then now() + $5 * interval '1 hour' end, status = $6, reason = $7, resume_at = case when $6 = 'Goal reached' then now() + interval '7 days' else resume_at end, updated_at = now() where id = $1`, [id, body && !suggest ? 1 : 0, x.follow ? 1 : 0, more, d.follow.hours, goal ? 'Goal reached' : 'On', goal ? c.did.at(-1) || null : null]);
    if (c.end.hand) await hand(q, at, n, d, c.end.hand);
  });
}
/** Instagram counts bytes, not letters. */
const byBytes = (s: string, ch: string) => { if (ch !== 'Instagram') return s; while (Buffer.byteLength(s) > 1000) s = s.slice(0, -10); return s };
async function out(q: Q, at: At, t: any, body: string) {
  if (t.channel === 'Chat') return await say(q, at, { contact: t.contact_id, visitor: t.visitor_id, body, auto: 'AI agent' });
  if (isNet(t.channel)) return await queueNet(q, at, { contact: t.contact_id, net: t.channel, ours: t.ours, body: byBytes(body, t.channel), auto: 'AI agent' });
  const s = String(t.subject || '').trim(); return await queue(q, at, { contact: t.contact_id, channel: t.channel, body, ours: t.ours, theirs: t.theirs, auto: 'AI agent', ...(t.channel === 'Email' ? { subject: /^re:/i.test(s) ? s : 'Re: ' + s, reply: t.reply_to?.startsWith('<') ? t.reply_to : null } : {}) });
}
/** From here on a person answers. The team hears about it once. */
async function hand(q: Q, at: At, t: any, d: any, reason: string, why = '') {
  await q.all(`update ai_talks set status = 'Handed over', reason = $2, due_at = null, lease = null, lease_until = null, resume_at = now() + $3 * interval '1 hour', updated_at = now() where id = $1`, [t.id, reason, why === 'limit' || why === 'key' || why === 'none' ? 1 : Math.max(1, d.limits.back)]); await q.all('update conversations set unread = greatest(unread, 1), closed = false where contact_id = $1', [t.contact_id]);
  await tellPeople(q, at, await homeOf(q, at), d.act.tell || [], t.contact_id, `ai-hand:${t.id}:${why ? new Date().toISOString().slice(0, 10) + why : t.seq}`, 'A customer waits for a person', `The AI agent has handed this conversation over.\n${reason}`);
}
/** Sends the suggestion of an agent, after a person has read it. */
export async function useDraft(q: Q, at: At, t: any, body: string, user: string) {
  const s = String(t.subject || '').trim(), i = t.channel === 'Chat' ? await say(q, at, { contact: t.contact_id, visitor: t.visitor_id, body, user }) : isNet(t.channel) ? await queueNet(q, at, { contact: t.contact_id, net: t.channel, ours: t.ours, body, user }).then(r => 'why' in r ? fail(409, r.why) : r.id) : await queue(q, at, { contact: t.contact_id, channel: t.channel, body, ours: t.ours, theirs: t.theirs, user, ...(t.channel === 'Email' ? { subject: /^re:/i.test(s) ? s : 'Re: ' + s, reply: t.reply_to?.startsWith('<') ? t.reply_to : null } : {}) });
  await q.all(`update ai_talks set status = 'On', reason = null, resume_at = null, draft = null, sent = sent + 1, updated_at = now() where id = $1`, [t.id]); return i; // the agent goes on with its suggestions
}

/** The worker looks for answers that are due, a few at the same time. */
export async function chats() {
  const l = await tx(SYS, q => q.all(`select id, agency_id, account_id from ai_talks where due_at <= now() and status = 'On' and channel <> 'Call' and (lease_until is null or lease_until < now()) order by due_at limit 40`)); let i = 0;
  await Promise.all(Array.from({ length: Math.min(8, l.length) }, async () => { while (i < l.length) { const t = l[i++]!; await turn({ agency: t.agency_id, account: t.account_id }, t.id).catch(e => console.error('agent:', e.message)) } }));
}
/** The chat on a website should answer within seconds, so the server itself starts at once; the worker is only the safety net. */
export const soon = (at: At, id: string, ms = 1100) => { setTimeout(() => { turn(at, id).catch(e => console.error('agent:', e.message)) }, ms).unref() };
