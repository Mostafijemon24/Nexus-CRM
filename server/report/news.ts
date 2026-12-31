// News for the team: from the database to the bell, by email, as a daily summary, and into Slack. Also the warnings about limits.
import { hipaaOf } from '../law/hipaa.ts';
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from '../db.ts';
import { draw } from '../draw.ts';
import { homeOf, locale, type At } from '../fill.ts';
import { account, audit, fail, isId, oneOf, own, text } from '../http.ts';
import { at } from '../crud.ts';
import { NOTICES } from '../registry.ts';
import { notify } from '../notify.ts';
import { deliver } from '../flows.ts';
import { moment, t } from '../words.ts';
import { connection, service, SERVICES, told } from '../connections.ts';
import { good } from '../out.ts';
import { NAMES, once, saveSet, setOf, WHAT, withBase } from './settings.ts';

const SYS = { scope: 'system' } as const, acc = (a: At) => ({ scope: 'account', ...a }) as const;
export const KINDS = { 'message.new': 'New message from a customer', 'call.missed': 'Missed call', 'booking.new': 'New booking', 'booking.cancelled': 'Booking cancelled', 'form.new': 'Form answered', 'deal.won': 'Deal won', 'payment.in': 'Payment received', 'invoice.late': 'Invoice overdue', 'task.given': 'A task is given to you', 'task.due': 'A task is due today', 'flow.failed': 'Automation failed', 'link.broken': 'A connection does not work any more', 'limit.near': 'A spending limit is near or reached' };
/** On from the start by email too: things that stay broken until somebody acts. */
const MAIL = ['flow.failed', 'link.broken', 'limit.near'];
const admins = (q: Q, a: At) => q.all(`select user_id as id from memberships where (account_id = $1 and role = 'admin') or (account_id is null and role in ('owner', 'admin') and agency_id = $2 and not exists (select 1 from memberships m where m.account_id = $1 and m.role = 'admin'))`, [a.account, a.agency]).then(l => l.map(x => x.id as string));

/** Turns one thing that happened into news for people. */
async function tell(q: Q, a: At, o: any) {
  const d = o.data, h = await homeOf(q, a), k = o.contact_id ? await q.one('select name, owner_id from contacts where id = $1 and deleted_at is null', [o.contact_id]) : null; if (o.contact_id && !k) return; const name = k?.name || '', money = (n: number, c: string) => draw.mfmt(n, c, 'en-GB');
  let to: (string | null)[] = [], go: string | null = o.contact_id ? 'contact/' + o.contact_id : null, body = name; const people = async (i: string) => (await q.all('select user_id from appointment_people where appointment_id = $1', [i])).map(x => x.user_id);
  switch (o.kind) {
    case 'message.new': go = `inbox/${o.contact_id}`; body = [name, d.text].filter(Boolean).join(': '); break;
    case 'call.missed': break;
    case 'booking.new': case 'booking.cancelled': to = await people(d.id); go = 'appointments'; body = [name, d.title, moment(new Date(d.at), h.timezone, 'en')].filter(Boolean).join(', '); break;
    case 'form.new': { const f = await q.one('select name from forms where id = $1 union all select name from designs where id = $2 limit 1', [d.form || null, d.design || null]); body = [name, f?.name].filter(Boolean).join(', '); break }
    case 'deal.won': to = [d.owner]; go = 'opps/' + d.id; body = [d.name, Number(d.value) ? money(Math.round(d.value * 10 ** draw.mdec(h.profile.currency || 'USD')), h.profile.currency || 'USD') : ''].filter(Boolean).join(', '); break;
    case 'payment.in': go = 'transactions'; body = [money(d.amount, d.currency), name].filter(Boolean).join(', '); break;
    case 'invoice.late': go = 'invoice/' + d.id; body = [d.number, name, money(d.total - d.paid, d.currency)].filter(Boolean).join(', '); break;
    case 'task.given': case 'task.due': to = [d.to]; go = 'tasks'; body = [d.title, name].filter(Boolean).join(', '); break;
    case 'flow.failed': to = await admins(q, a); go = 'wf-logs'; body = [(await q.one('select name from workflows where id = $1', [d.flow]))?.name, name, d.reason].filter(Boolean).join(', '); break;
    case 'link.broken': to = d.to ? [d.to] : await admins(q, a); go = /^(twilio$|phone-)/.test(d.kind) ? 'set-phone' : d.kind === 'email' ? 'set-email' : 'set-integrations'; body = [d.label || SERVICES[d.kind]?.name || (d.kind === 'email' ? 'Mailbox' : /^(twilio$|phone-)/.test(d.kind) ? 'Phone company' : d.kind), d.error].filter(Boolean).join(': '); break;
    default: if (!NOTICES[o.kind]) return;
  }
  // Ten messages of one person in a row are one piece of news, as long as nobody has read it.
  if (o.contact_id && o.kind === 'message.new') { const n = await q.all(`update notices set body = $3, created_at = now() where contact_id = $1 and kind = $2 and read_at is null and mailed_at is null returning id`, [o.contact_id, o.kind, body.slice(0, 1000)]); if (n.length) return }
  to = to.filter(Boolean); if (!to.length && !k?.owner_id) to = await admins(q, a); await notify(q, a, { kind: o.kind, title: NOTICES[o.kind]!, text: body, go: go || undefined, contact: o.contact_id, to, but: o.user_id });
  return { title: NOTICES[o.kind]!, body };
}
export async function news() {
  for (let i = 0; i < 20; i++) {
    const g = await tx(SYS, q => q.all('select agency_id as agency, account_id as account from rp_outbox group by 1, 2 limit 50')); if (!g.length) break;
    for (const a of g) { const said: { kind: string; title: string; body: string }[] = []; await tx(acc(a), async q => { for (const o of await q.all('delete from rp_outbox where id in (select id from rp_outbox order by id limit 100 for update skip locked) returning *')) { await q.all('savepoint one'); try { const x = await tell(q, a, o); if (x && await hipaaOf(q, a.account)) x.body = ''; if (x) said.push({ kind: o.kind, ...x }) } catch (e) { await q.all('rollback to savepoint one'); console.error('news:', (e as Error).message) } } }); if (said.length) await slack(a, said).catch(e => console.error('slack:', e.message)) }
  }
}

/* ---- Slack ---- */
service('slack', { name: 'Slack', about: 'Sends the news you choose into one of your Slack channels.', icon: 'message-square', oauth: { provider: 'slack', scope: 'chat:write,chat:write.public,channels:read' }, check: async u => { const r = good(await u.call('https://slack.com/api/auth.test', { method: 'POST' })); if (!r.ok) throw new Error('Slack did not accept this sign-in'); return { label: String(r.team || 'Slack') } } });
async function slack(a: At, l: { kind: string; title: string; body: string }[]) {
  const c = await connection(a, 'slack'); const f = c?.row?.state?.kinds as string[] | undefined, to = c?.row?.state?.channel; if (!c || !to || !f?.length) return; const x = l.filter(n => f.includes(n.kind)); if (!x.length) return;
  const safe = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); let r: any; try { r = good(await c.call('https://slack.com/api/chat.postMessage', { json: { channel: to, text: x.map(n => `*${safe(n.title)}*\n${safe(n.body)}`).join('\n\n').slice(0, 3500) } })) } catch (e) { return void await told(a, c.row!.id, (e as Error).message) }
  await told(a, c.row!.id, r.ok ? null : r.error === 'channel_not_found' || r.error === 'not_in_channel' ? 'The Slack channel was not found. Choose another one.' : `Slack answered: ${String(r.error).slice(0, 100)}`);
}

/* ---- By email ---- */
type Mine = { from: string; to: string; quiet: boolean; daily: boolean; at: string };
const MY: Mine = { quiet: false, from: '20:00', to: '08:00', daily: false, at: '08:00' }, clock = (z: string, d = new Date()) => new Intl.DateTimeFormat('en-GB', { timeZone: z, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d), dayOf = (z: string) => new Intl.DateTimeFormat('en-CA', { timeZone: z }).format(new Date());
export const quietNow = (m: { quiet: boolean; from: string; to: string }, now: string) => m.quiet && (m.from > m.to ? now >= m.from || now < m.to : now >= m.from && now < m.to);
/** Emails about news. During the quiet hours they wait. With a daily summary they come once a day. */
export async function mails() {
  for (const a of await tx(SYS, q => q.all(`select distinct agency_id as agency, account_id as account from notices where mailed_at is null and created_at < now() - interval '30 seconds' limit 200`))) await tx(acc(a), async q => {
    const rows = await q.all(`select n.*, u.email, u.lang, coalesce(p.mail, n.kind = any($1)) as mail, coalesce(m.doc, '{}') as my, k.timezone from notices n join users u on u.id = n.user_id join accounts k on k.id = n.account_id left join notice_prefs p on p.account_id = n.account_id and p.user_id = n.user_id and p.kind = n.kind left join rp_mine m on m.account_id = n.account_id and m.user_id = n.user_id where n.mailed_at is null and n.created_at < now() - interval '30 seconds' order by n.created_at limit 500 for update of n skip locked`, [MAIL]), by = new Map<string, any[]>();
    for (const r of rows) by.set(r.user_id, [...by.get(r.user_id) || [], r]); const h = rows.length ? await homeOf(q, a) : null;
    for (const l of by.values()) {
      const my = { ...MY, ...l[0].my } as Mine, now = clock(l[0].timezone), T = (s: string) => t(l[0].lang, s), want = l.filter(x => x.mail && !x.read_at), skip = l.filter(x => !x.mail || x.read_at); if (skip.length) await q.all('update notices set mailed_at = now() where id = any($1::uuid[])', [skip.map(x => x.id)]); if (!want.length || quietNow(my, now)) continue;
      if (my.daily && (now < my.at || !await once(q, a, `daily:${l[0].user_id}:${dayOf(l[0].timezone)}`))) continue;
      const line = (x: any) => `${T(x.title)}\n${x.body}${x.go ? `\n${h!.base}/#${x.go}` : ''}`; await deliver(q, a, 'mail', `news:${want[0].id}`, { to: l[0].email, from: h!.name, subject: my.daily ? `${T('Your daily summary')}: ${h!.name}` : want.length === 1 ? [T(want[0].title), want[0].body].filter(Boolean).join(': ').slice(0, 180) : `${T('News from your account')}: ${h!.name}`, text: `${want.map(line).join('\n\n')}\n\n${T('You can choose what you get here:')}\n${h!.base}/#set-notify` });
      await q.all('update notices set mailed_at = now() where id = any($1::uuid[])', [want.map(x => x.id)]);
    }
  });
}
/** Tasks of today, once in the morning. */
export async function due() {
  for (const x of await tx(SYS, q => q.all(`select agency_id as agency, id as account from accounts a where status = 'Active' and extract(hour from now() at time zone timezone) between 7 and 20 and not exists (select 1 from rp_once o where o.account_id = a.id and o.key = 'due:' || (now() at time zone a.timezone)::date) limit 300`))) await tx(acc(x), async q => {
    const a = { agency: x.agency, account: x.account }, d = (await q.one('select (now() at time zone timezone)::date::text as d from accounts where id = $1', [a.account]))!.d; if (!await once(q, a, 'due:' + d)) return;
    for (const k of await q.all(`select title, contact_id, assignee_id from tasks where done_at is null and due_on = $1 and assignee_id is not null limit 500`, [d])) await tell(q, a, { kind: 'task.due', contact_id: null, data: { title: k.title, to: k.assignee_id } });
  });
}
/** A warning at the share that was chosen, and one when a limit is reached. Each only once a month. */
export async function limits() {
  for (const s of await tx(SYS, q => q.all(`select agency_id as agency, account_id as account, doc from rp_settings where doc->'limits' is not null`))) { const L = withBase(s.doc).limits, a = { agency: s.agency, account: s.account }; if (!WHAT.some(k => L[k].max !== null)) continue; await tx(acc(a), async q => {
    const m = (await q.one(`select to_char(now() at time zone timezone, 'YYYY-MM') as m from accounts where id = $1`, [a.account]))!.m;
    for (const k of WHAT) { const x = L[k]; if (x.max === null) continue; const n = Number((await q.one('select rp_used($1, $2) as n', [a.account, k]))!.n), p = x.max ? n / x.max * 100 : 100, step = p >= 100 ? 100 : p >= L.warn ? L.warn : 0; if (!step || !await once(q, a, `limit:${k}:${m}:${step === 100 ? 'full' : 'near'}:${x.max}`)) continue;
      await notify(q, a, { kind: 'limit.near', title: step === 100 ? 'A limit of this month is reached' : 'A limit of this month is near', text: `${NAMES[k]}: ${Math.round(n * 100) / 100} / ${x.max}${step === 100 && x.act === 'stop' ? '. ' + 'Nothing more of this goes out this month.' : ''}`, go: 'set-limits', to: await admins(q, a) }) }
  }) }
}

export default async function (app: FastifyInstance) {
  const B = '/api/accounts/:acc/report';
  app.get(B + '/news', async r => { const c = await account(r), z = r.query as any, off = Math.max(0, Math.floor(Number(z.offset)) || 0); return await tx(c.scope, async q => ({ unread: (await q.one(`select count(*)::int n from notices n where user_id = $1 and read_at is null and not exists (select 1 from notice_prefs p where p.user_id = n.user_id and p.kind = n.kind and not p.app)`, [c.me.id]))!.n, ...(z.count ? {} : { rows: await q.all(`select id, kind, title, body, go, read_at, created_at from notices n where user_id = $1 and not exists (select 1 from notice_prefs p where p.user_id = n.user_id and p.kind = n.kind and not p.app) order by created_at desc limit 30 offset ${off}`, [c.me.id]) }) })) });
  app.post(B + '/news/read', async r => { const c = await account(r), i = (r.body as any)?.id; if (c.me.by) return {}; /* support looked, not the person */ await tx(c.scope, q => q.all('update notices set read_at = now() where user_id = $1 and read_at is null and ($2::uuid is null or id = $2)', [c.me.id, isId(i) ? i : null])); return {} });
  const target = async (q: Q, c: any, v: unknown) => { if (!v || v === c.me.id) return c.me.id as string; if (!c.admin) return fail(403, 'Only an admin of this account can do this'); return isId(v) && await q.one('select 1 from memberships where user_id = $1 and (account_id = $2 or account_id is null) limit 1', [v, c.account.id]) ? v : fail(404, 'Not found') };
  app.get(B + '/notify', async r => { const c = await account(r); return await tx(c.scope, async q => {
    const u = await target(q, c, (r.query as any).user), p = await q.all('select kind, app, mail, push from notice_prefs where user_id = $1', [u]), s = c.admin ? await q.one(`select id, label, state, error from connections where kind = 'slack' limit 1`) : null;
    return { user: u, kinds: Object.entries(NOTICES).filter(([k]) => k !== 'test.news').map(([k, name]) => ({ kind: k, name, app: true, mail: MAIL.includes(k), push: true, ...p.find(x => x.kind === k) })), my: { ...MY, ...(await q.one('select doc from rp_mine where user_id = $1', [u]))?.doc }, people: c.admin ? await q.all('select distinct u.id, u.name from users u join memberships m on m.user_id = u.id where m.account_id = $1 or u.id = $2 order by u.name', [c.account.id, c.me.id]) : [], slack: s && { id: s.id, label: s.label, error: s.error, channel: s.state?.channel || '', name: s.state?.name || '', kinds: s.state?.kinds || [] } };
  }) });
  app.put(B + '/notify', async r => { const c = await account(r), b = (r.body || {}) as any, hm = (v: unknown, n: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : fail(400, 'Enter a time', n); await tx(c.scope, async q => {
    const u = await target(q, c, b.user); for (const k of (Array.isArray(b.kinds) ? b.kinds : []).slice(0, 200)) if (own(NOTICES, k?.kind)) await q.all('insert into notice_prefs (agency_id, account_id, user_id, kind, app, mail, push) values ($1, $2, $3, $4, $5, $6, $7) on conflict (account_id, user_id, kind) do update set app = excluded.app, mail = excluded.mail, push = excluded.push', [c.agency.id, c.account.id, u, k.kind, !!k.app, !!k.mail, !!(k.push ?? k.app)]);
    if (b.my) { const m = { quiet: !!b.my.quiet, from: hm(b.my.from, 'from'), to: hm(b.my.to, 'to'), daily: !!b.my.daily, at: hm(b.my.at, 'at') }; if (m.quiet && m.from === m.to) fail(400, 'The two times must be different', 'to'); await q.all(`insert into rp_mine (agency_id, account_id, user_id, doc) values ($1, $2, $3, $4) on conflict (account_id, user_id) do update set doc = excluded.doc`, [c.agency.id, c.account.id, u, m]) }
  }); return {} });
  app.get(B + '/slack', async r => { const c = await account(r, 'admin'), s = await connection(at(c), 'slack'); if (!s) return fail(409, 'Connect Slack first'); const x: any[] = []; let cur = ''; for (let i = 0; i < 5; i++) { let j: any; try { j = good(await s.call(`https://slack.com/api/conversations.list?${new URLSearchParams({ types: 'public_channel', exclude_archived: 'true', limit: '200', ...(cur ? { cursor: cur } : {}) })}`)) } catch (e) { return fail(409, (e as Error).message) } if (!j.ok) return fail(409, `Slack answered: ${String(j.error).slice(0, 80)}`); x.push(...(j.channels || []).map((k: any) => ({ id: k.id, name: k.name }))); cur = j.response_metadata?.next_cursor || ''; if (!cur) break } return { channels: x } });
  app.put(B + '/slack', async r => { const c = await account(r, 'admin'), b = r.body as any, s = await connection(at(c), 'slack'); if (!s) return fail(409, 'Connect Slack first'); await told(at(c), s.row!.id, null, { channel: text(b?.channel, 'a channel', 40, 1, 'channel'), name: String(b?.name || '').slice(0, 100), kinds: (Array.isArray(b?.kinds) ? b.kinds : []).filter((k: string) => own(NOTICES, k)) }); return {} });

  app.get(B + '/limits', async r => { const c = await account(r, 'admin'); return await tx(c.scope, async q => ({ limits: (await setOf(q)).limits, used: Object.fromEntries(await Promise.all(WHAT.map(async k => [k, Number((await q.one('select rp_used($1, $2) as n', [c.account.id, k]))!.n)]))), currency: c.account.profile?.currency || 'USD', spent: await q.all(`select kind, currency, sum(price)::float8 as price from usage where at >= date_trunc('month', now() at time zone $1) at time zone $1 group by 1, 2 having sum(price) > 0`, [c.account.timezone]) })) });
  app.put(B + '/limits', async r => { const c = await account(r, 'admin'), b = (r.body || {}) as any, o: any = { warn: Number(oneOf(String(b.warn ?? 80), ['50', '80', '90'], 'warn')) };
    for (const k of WHAT) { const v = b[k] || {}, m = v.max === null || v.max === undefined || v.max === '' ? null : Number(v.max); if (m !== null && !(Number.isFinite(m) && m >= 0 && m <= 1e7)) fail(400, 'Enter a number', k); o[k] = { max: m === null ? null : /ai|voice/.test(k) ? Math.round(m * 100) / 100 : Math.floor(m), act: v.act === 'tell' ? 'tell' : 'stop' } }
    await tx(c.scope, async q => { await saveSet(q, at(c), 'limits', o); await audit(q, r, c.me, 'Changed the spending limits', '', at(c)) }); return {} });
}
