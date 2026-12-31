// WhatsApp, Messenger and Instagram in automations: what starts them, what their steps do, and what they can ask about a person.
import { tx, type Q } from '../db.ts';
import { after, BRANCH, FACTS, SAME, SEEN, SENDS, WAITS, type Node } from '../flows.ts';
import { merge, type At } from '../fill.ts';
import { Fail, isId } from '../http.ts';
import { STARTS } from '../registry.ts';
import { channel } from '../talk.ts';
import { freeNow, isNet, NAMES, pageToken, waToken, wayTo, type Net } from './base.ts';
import { graph, MetaError } from './graph.ts';
import { queueNet, queueTemplate, type Extra } from './out.ts';
import { waChoices } from './flows-campaign.ts';

type Ctx = { q: Q; at: At; r: any; n: Node; doc: any; m: Map<string, any>; v: () => Promise<Record<string, string>> };
const said = (status: 'Done' | 'Skipped' | 'Waiting', text: string, x: object = {}, message?: string | null) => ({ log: { status, text, message: message || null }, ...x });

/* ---- Starts ---- */
/** The names of starts as people know them. Each one is one of the general events with a channel. */
export const names: typeof SAME = {
  wa_ad: { t: 'meta_ad', channel: 'WhatsApp' }, wa_msg: { t: 'replied', channel: 'WhatsApp', fits: (_n, d) => !d.filled }, fb_msg: { t: 'replied', channel: 'Facebook' }, ig_msg: { t: 'replied', channel: 'Instagram' }, wa_tap: { t: 'meta_tap', channel: 'WhatsApp' }, fb_tap: { t: 'meta_tap', channel: 'Facebook' }, ig_tap: { t: 'meta_tap', channel: 'Instagram' },
  fb_comment: { t: 'comment', channel: 'Facebook' }, ig_comment: { t: 'comment', channel: 'Instagram' }, fb_comment_dm: { t: 'replied', channel: 'Facebook', fits: (_n, d) => !!d.after_comment }, wa_failed: { t: 'not_delivered', channel: 'WhatsApp' }, wa_read: { t: 'opened', channel: 'WhatsApp' },
};
Object.assign(SAME, names); for (const [k, x] of Object.entries(names)) STARTS[k] = x.t;
/** Reads what the start may ask for and the event does not say: whether this is a filled in form (its text is ours, so key words never fit and the form would be sent again and again), our number or page, the button, the template, the comment before it. */
SEEN.push(async (q, k, d, contact) => {
  if (d.message && ['replied', 'meta_tap', 'meta_ad', 'not_delivered', 'opened'].includes(k)) { const m = await q.one('select channel, ours, extra, at, id from messages where id = $1', [d.message]); if (!m) return; d.channel ??= m.channel; d.ours = m.ours; if (m.extra?.flow) d.filled = true; if (m.extra?.tap) d.tap ??= m.extra.tap.id; if (m.extra?.tap?.title) d.title ??= m.extra.tap.title; if (m.extra?.template) d.template = m.extra.template.id;
    if (k === 'replied' && (m.channel === 'Facebook' || m.channel === 'Instagram')) d.after_comment = (await q.one(`select p.id from post_comments p where p.contact_id = $1 and p.channel = $2 and p.dm_at > $3::timestamptz - interval '7 days' and p.dm_at <= $3 and not exists (select 1 from messages i where i.contact_id = $1 and i.channel = $2 and not i.is_out and i.id <> $4 and i.at between p.dm_at and $3) limit 1`, [contact, m.channel, m.at, m.id]))?.id; }
  if (d.comment && k === 'comment') { const c = await q.one('select channel, ours from post_comments where id::text = $1 or ext_id = $1 limit 1', [String(d.comment)]); if (c) { d.ours = c.ours; d.channel ??= c.channel } }
});
const template = (n: any, d: any) => !n.template || n.template === d.template;
export const fits = { opened: (n: any, d: any) => (n.channel ? n.channel === d.channel : !d.channel || d.channel === 'Email') && template(n, d), not_delivered: (n: any, d: any) => (!n.channel || n.channel === d.channel) && template(n, d) };

/* ---- Questions about a person ---- */
const near = (q: Q, c: string, net: Net) => q.one(`select 1 from net_people where contact_id = $1 and channel = $2 and until > now()`, [c, net]), yes = (x: unknown) => [x ? 'yes' : 'no'];
Object.assign(FACTS, {
  no_wa: async c => yes((await c.q.one('select no_wa from contacts where id = $1', [c.r.contact_id]))?.no_wa), no_dm: async c => yes((await c.q.one('select no_dm from contacts where id = $1', [c.r.contact_id]))?.no_dm),
  wa_ok: async c => yes(!('why' in await wayTo(c.q, c.r.contact_id, 'WhatsApp'))), wa_open: async c => yes(await near(c.q, c.r.contact_id, 'WhatsApp')), fb_open: async c => yes(await near(c.q, c.r.contact_id, 'Facebook')), ig_open: async c => yes(await near(c.q, c.r.contact_id, 'Instagram')),
  has_wa: async c => yes(await c.q.one(`select 1 from net_people where contact_id = $1 and channel = 'WhatsApp' and in_at is not null`, [c.r.contact_id])), has_fb: async c => yes(await c.q.one(`select 1 from net_people where contact_id = $1 and channel = 'Facebook'`, [c.r.contact_id])), has_ig: async c => yes(await c.q.one(`select 1 from net_people where contact_id = $1 and channel = 'Instagram'`, [c.r.contact_id])),
  last_channel: async c => [(await c.q.one(`select channel from messages where contact_id = $1 and not is_out and channel <> 'Call' order by at desc limit 1`, [c.r.contact_id]))?.channel || ''],
} satisfies typeof FACTS);

/* ---- Sending ---- */
const links = /^https?:\/\/[^\s]+\.[^\s]+$/i, opts = (l: unknown) => (Array.isArray(l) ? l : []).filter(x => String(x?.title || '').trim());
/** The buttons of a step that sends. The number of the step stands in front, so an answer belongs to exactly this question. */
export const buttonsOf = (n: any): { id: string; title: string; about?: string }[] => n.kind === 'buttons' ? opts(n.buttons).slice(0, n.t === 'wa_send' ? 3 : 13) : n.kind === 'list' ? opts(n.rows).slice(0, 10) : [];
async function made(c: Ctx, body: string): Promise<{ extra?: Extra; files?: any[] } | { why: string }> {
  const { n, q } = c, v = await c.v(), id = (b: any) => `${n.id}:${b.id}`, l = buttonsOf(n).map(b => ({ ...b, title: merge(b.title, v).trim(), about: merge(b.about || '', v).trim() }));
  if (n.kind === 'buttons' && l.length) return { extra: { buttons: l.map(b => ({ id: id(b), title: b.title })) } }; if (n.kind === 'list' && l.length) return { extra: { list: { button: String(n.button || 'Choose'), rows: l.map(b => ({ id: id(b), title: b.title, ...(b.about ? { about: b.about } : {}) })) } } };
  if (n.kind === 'link') { const url = merge(n.url, v).trim(); return links.test(url) ? { extra: { link: { title: merge(n.label || 'Open', v), url } } } : { why: 'The link was empty for this person' } }
  if (n.kind === 'file') { const f = isId(n.asset) ? await q.one('select name, type, data from assets where id = $1', [n.asset]) : null; return f ? { files: [f] } : { why: 'The picture is gone' } } return body ? {} : { why: 'The message was empty' };
}
export async function send(c: Ctx, net: Net) {
  const { q, at, r, n } = c, name = NAMES[net], base = { contact: r.contact_id, auto: 'Automation', flow_id: r.workflow_id, step: n.id, run_id: r.id };
  const byTemplate = async (how: string) => { const x = isId(n.template) ? await queueTemplate(q, at, { ...base, template: n.template, values: n.vals || {}, data: r.data, prefer: n.number || null }) : { why: 'Choose a template first' }; return 'why' in x ? said('Skipped', x.why) : said('Done', how, {}, x.id) };
  if (net === 'WhatsApp' && n.mode === 'template') return byTemplate('WhatsApp template sent');
  const w = await wayTo(q, r.contact_id, net, n.number || null), way = (text: string) => said('Skipped', text, { next: n.ways?.closed?.[0]?.id ?? after(c.m, n.id) }); if ('why' in w) return n.closed === 'way' ? way(w.why) : said('Skipped', w.why);
  if (!freeNow(w)) { if (n.closed === 'way') return way('The time for a free answer is over, so it went the other way'); return net === 'WhatsApp' && n.closed === 'template' ? byTemplate('The time for a free answer is over, so the template was sent') : said('Skipped', 'The time for a free answer is over, so nothing was sent') }
  const body = merge(n.text, await c.v()).trim(), x = await made(c, body); if ('why' in x) return said('Skipped', x.why); if (!body && x.extra) return said('Skipped', 'The message was empty');
  const s = await queueNet(q, at, { ...base, net, way: w, body, ...x }); return 'why' in s ? said('Skipped', s.why) : said('Done', `Message sent on ${name}`, {}, s.id);
}
async function ask(c: Ctx) {
  const { q, at, r, n } = c, net: Net = isNet(n.net) ? n.net : 'WhatsApp', body = merge(n.text, await c.v()).trim(); if (net === 'Instagram') return said('Skipped', 'Instagram has no button for this'); if (net === 'Facebook' && n.what !== 'phone') return said('Skipped', 'Messenger has no button for this'); if (!body) return said('Skipped', 'The message was empty');
  if (n.what === 'phone' && n.known !== false && (await q.one('select phone from contacts where id = $1', [r.contact_id]))?.phone) return said('Skipped', 'The phone number is already known');
  const s = await queueNet(q, at, { contact: r.contact_id, net, body, extra: { ask: n.what === 'place' ? 'place' : 'phone' }, auto: 'Automation', flow_id: r.workflow_id, step: n.id, run_id: r.id }); return 'why' in s ? said('Skipped', s.why) : said('Done', n.what === 'place' ? 'Asked for the place' : 'Asked for the phone number', {}, s.id);
}

/* ---- Waiting for an answer, with a way for each button ---- */
const low = (s: unknown) => String(s ?? '').trim().toLowerCase();
/** The buttons that an answer can come from: those of the message itself and those of its template. */
async function choices(q: Q, n: any): Promise<{ key: string; title: string }[]> {
  if (!n) return []; const l = buttonsOf(n).map(b => ({ key: String(b.id), title: b.title })); if (n.t !== 'wa_send' || !isId(n.template) || !(n.mode === 'template' || n.closed === 'template')) return l;
  const t = await q.one('select parts from wa_templates where id = $1', [n.template]); for (const [i, b] of ((t?.parts || []).find((p: any) => String(p.type).toUpperCase() === 'BUTTONS')?.buttons || []).entries()) if (String(b.type).toUpperCase() === 'QUICK_REPLY' && !l.some(x => low(x.title) === low(b.text))) l.push({ key: 't' + i, title: b.text }); return l;
}
WAITS.answer = async (c: any) => {
  const { q, r, n, m } = c as Ctx, go = (k: string) => n.ways?.[k]?.[0]?.id ?? after(m, n.id);
  if (r.wait && r.wait.for === 'answer') {
    if (!r.wait.hit) return said('Done', 'No answer came in time', { next: go('none'), data: { waited: 'no', answer: '' } });
    const from = m.get(n.from)?.node, l = await choices(q, from), tap = String(r.data.tap || ''), text = low(r.data.text), v = await (c as Ctx).v(), hit = l.find(x => tap === `${from?.id}:${x.key}`) || l.find(x => [low(r.data.title), text].includes(low(merge(x.title, v))));
    return said('Done', hit ? `Answered: ${hit.title}` : 'Another answer came', { next: go(hit ? hit.key : 'else'), data: { waited: 'yes', answer: String(r.data.text || '') } });
  }
  if (r.fast) return said('Skipped', 'Not waited, because this is a test'); const min = Math.max(1, Math.min(Number(n.n) || 1, 100000)) * ({ minutes: 1, hours: 60, days: 1440, weeks: 10080 }[String(n.u)] || 1440);
  return { ...said('Waiting', 'Waits for an answer'), wait: { for: 'answer' }, wake: new Date(Date.now() + min * 60000) };
};

/* ---- Work at Meta that is not a message ---- */
/** The other parts of this program that do it: their files and functions. They are loaded when they are needed. */
export const OUTER = {
  async answer(q: Q, at: At, o: { comment: string; text: string; auto: string }): Promise<{ id: string } | { why: string }> { return await (await part('./social.ts', 'answerComment', 'Answers to comments'))(q, at, o) },
  async private(q: Q, at: At, o: { comment: string; text: string; auto: string }): Promise<{ id: string } | { why: string }> { return await (await part('./social.ts', 'privateAnswer', 'Private answers to comments'))(q, at, o) },
  async form(q: Q, at: At, o: { contact: string; form: string; text: string; label?: string; data?: any; auto: string; flow_id: string; step: string; run_id: string }): Promise<{ id: string } | { why: string }> { return await (await part('./forms.ts', 'sendForm', 'WhatsApp forms'))(q, at, o) },
};
async function part(file: string, name: string, what: string): Promise<(...a: any[]) => Promise<any>> { let m: any = null; try { m = await import(file) } catch (e: any) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e } if (typeof m?.[name] !== 'function') throw new Fail(409, `${what} cannot be sent by this version of the program yet`); return m[name] }
/** Hands the work over and rests until it is done. */
async function job(c: Ctx, data: object, waits: string, done: string) {
  const { q, at, r } = c, rest = (id: string) => ({ wait: { for: 'meta', job: id }, wake: new Date(Date.now() + 3600_000) });
  if (r.wait?.for === 'meta') { const j = await q.one('select status, error from meta_jobs where id = $1', [r.wait.job]); if (j?.status === 'Waiting' || j?.status === 'Working') return rest(r.wait.job); if (j?.status === 'Done') return said('Done', done); throw new Fail(409, j?.error || 'Meta could not do this') }
  const id = (await q.one('insert into meta_jobs (agency_id, account_id, contact_id, run_id, kind, data) values ($1, $2, $3, $4, $5, $6) returning id', [at.agency, at.account, r.contact_id, r.id, 'block', data]))!.id as string; return { ...said('Waiting', waits), ...rest(id) };
}
/** The comment this is about: the one that started the automation, else the last one of this person. */
const commentOf = (q: Q, r: any) => q.one(`select * from post_comments where contact_id = $1 and ((id::text = $2 or ext_id = $2) or ($2 = '' and at > now() - interval '7 days')) order by at desc limit 1`, [r.contact_id, String(r.data.comment || r.data.after_comment || '')]);
async function comment(c: Ctx, kind: 'answer' | 'private') {
  const { q, at, r } = c, text = merge(c.n.text, await c.v()).trim(); if (!text) return said('Skipped', 'The message was empty'); const x = await commentOf(q, r); if (!x) return said('Skipped', 'There is no comment of this person');
  const s = await OUTER[kind](q, at, { comment: x.id, text: text.slice(0, 1000), auto: 'Automation' }); return 'why' in s ? said('Skipped', s.why) : said('Done', kind === 'answer' ? 'Answered the comment' : 'Sent a private answer to the comment', {}, kind === 'private' ? s.id : null);
}
async function block(c: Ctx) {
  const net: Net = isNet(c.n.net) ? c.n.net : 'WhatsApp', off = c.n.do === 'unblock', done = off ? `Unblocked on ${NAMES[net]}` : `Blocked on ${NAMES[net]}`, waits = 'Meta is asked to do this'; if (c.r.wait?.for === 'meta') return job(c, {}, waits, done);
  if (!await c.q.one('select 1 from net_people where contact_id = $1 and channel = $2', [c.r.contact_id, net])) return said('Skipped', `This person has never written on ${NAMES[net]}`); return job(c, { net, off }, waits, done);
}
async function blockNow(at: At, contact: string, d: { net: Net; off: boolean }) {
  const l = await tx({ scope: 'account', ...at }, async q => { const l = await q.all('select id, ours, theirs, phone from net_people where contact_id = $1 and channel = $2', [contact, d.net]), out: { id: string; token: string; via: string; theirs: string; phone: string | null }[] = []; for (const p of l) if (d.net === 'WhatsApp') out.push({ id: p.id, token: (await waToken(q)).token, via: p.ours, theirs: p.theirs, phone: p.phone }); else { const t = await pageToken(q, d.net, p.ours); out.push({ id: p.id, token: t.token, via: t.page.id, theirs: p.theirs, phone: null }) } return out });
  for (const p of l) {
    if (d.net !== 'WhatsApp') { await graph(p.token, `${p.via}/moderate_conversations`, { method: 'POST', json: { user_ids: [{ id: p.theirs }], actions: [d.off ? 'unblock_user' : 'block_user'] } }); continue }
    const a = await graph(p.token, `${p.via}/block_users`, { method: d.off ? 'DELETE' : 'POST', json: { messaging_product: 'whatsapp', block_users: [/^\+?\d+$/.test(p.theirs) ? { user: p.theirs } : { user_id: p.theirs, ...(p.phone ? { user: p.phone } : {}) }] } }), f = a?.block_users?.failed_users?.[0]; if (f) throw new MetaError(f.errors?.[0]?.error_data?.details || f.errors?.[0]?.message || 'WhatsApp could not do this', { code: Number(f.errors?.[0]?.code) || 0 });
    await tx({ scope: 'account', ...at }, async q => { await q.all('update net_people set blocked_at = case when $2 then null else now() end where id = $1', [p.id, d.off]); if (!d.off) await q.all(`update messages set status = 'Cancelled', error = 'This person is blocked on WhatsApp' where channel = 'WhatsApp' and contact_id = $1 and ours = $2 and is_out and status in ('Scheduled', 'Waiting')`, [contact, p.via]) });
  }
}
/** Works off what is waiting and wakes up the automations. */
export async function metaJobs() {
  const l = await tx({ scope: 'system' }, async q => { await q.all(`update meta_jobs set status = 'Failed', error = 'The connection broke while this was being done. Look at Facebook whether it worked.' where status = 'Working' and next_at < now()`); return await q.all(`with j as (select id from meta_jobs where status = 'Waiting' and next_at <= now() order by next_at limit 40 for update skip locked) update meta_jobs m set status = 'Working', tries = tries + 1, next_at = now() + interval '10 minutes' from j where m.id = j.id returning m.*`) });
  for (const j of l) {
    const at = { agency: j.agency_id, account: j.account_id }; let error: string | null = null, again = false;
    try { await blockNow(at, j.contact_id, j.data) }
    catch (e: any) { const known = e instanceof Fail || e.known; if (!known) console.error('meta work:', e.message); error = known ? String(e.message).slice(0, 300) : 'This did not work'; again = !!e.again && j.tries < 4 }
    await tx({ scope: 'account', ...at }, async q => { await q.all(`update meta_jobs set status = $2, error = $3, next_at = now() + $4 * interval '1 minute' where id = $1`, [j.id, !error ? 'Done' : again ? 'Waiting' : 'Failed', error, again ? [1, 5, 30][j.tries - 1] || 30 : 0]); if (!again) await q.all(`update workflow_runs set wake_at = now() where id = $1 and status = 'Active' and wait->>'job' = $2`, [j.run_id, j.id]) });
  } return l.length;
}
/** Finished work means nothing later. */
export const jobsTidy = () => tx({ scope: 'system' }, q => q.all(`delete from meta_jobs where status in ('Done', 'Failed') and at < now() - interval '30 days'`));

for (const x of ['wa_send', 'fb_send', 'ig_send', 'net_ask', 'form_send', 'comment_dm']) SENDS.add(x); BRANCH.add('wa_window');
export const steps: Record<string, (c: any) => Promise<any>> = {
  wa_send: c => send(c, 'WhatsApp'), fb_send: c => send(c, 'Facebook'), ig_send: c => send(c, 'Instagram'), net_ask: ask, net_block: block, comment_reply: c => comment(c, 'answer'), comment_dm: c => comment(c, 'private'),
  async wa_window({ q, r, n, m }: Ctx) { const net: Net = isNet(n.net) ? n.net : 'WhatsApp', w = await wayTo(q, r.contact_id, net), o = !('why' in w) && freeNow(w), l = o ? n.yes : n.no; return said('Done', o ? 'Free answers are possible now' : 'Free answers are not possible now', { next: l?.[0]?.id ?? after(m, n.id) }) },
  async form_send({ q, at, r, n, v }: Ctx) { const w = await wayTo(q, r.contact_id, 'WhatsApp'); if ('why' in w) return said('Skipped', w.why); if (!freeNow(w)) return said('Skipped', 'The time for a free answer is over, so nothing was sent'); const x = await OUTER.form(q, at, { contact: r.contact_id, form: n.form, text: merge(n.text, await v()).trim(), label: String(n.label || ''), data: r.data, auto: 'Automation', flow_id: r.workflow_id, step: n.id, run_id: r.id }); return 'why' in x ? said('Skipped', x.why) : said('Done', 'WhatsApp form sent', {}, x.id) },
};
const text = (n: any) => String(n.text || '').trim() ? null : 'Write a message first';
/** What is still missing in a step that sends. */
const sending = (n: any): string | null => {
  if (n.t === 'wa_send' && n.mode === 'template') return isId(n.template) ? null : 'Choose a template'; if (n.t === 'wa_send' && n.closed === 'template' && !isId(n.template)) return 'Choose the template for the time when the window is closed'; if (n.kind === 'file') return isId(n.asset) ? null : 'Choose a picture'; const t = text(n); if (t) return t;
  if (n.kind === 'buttons' || n.kind === 'list') { const l = buttonsOf(n); if (!l.length) return 'Add at least one button'; if (new Set(l.map(b => low(b.title))).size < l.length) return 'Two buttons have the same text'; if (l.some(b => b.title.length > (n.kind === 'list' ? 24 : 20))) return n.kind === 'list' ? 'A line of a list can have up to 24 characters' : 'A button can have up to 20 characters' } return n.kind === 'link' && !/^https?:\/\/|\{\{/.test(String(n.url || '')) ? 'Enter a full web address' : null;
};
export const wrong: Record<string, (n: any) => string | null> = { wa_send: sending, fb_send: sending, ig_send: sending, net_ask: text, comment_reply: text, comment_dm: text, form_send: n => isId(n.form) ? text(n) : 'Choose a WhatsApp form' };
/** For the builder: what is connected and what can be chosen. */
export async function flowChoices(q: Q) {
  const c = await waChoices(q), wa = c.on, me = await channel(q, 'meta'), pages = ((me?.config.pages || []) as any[]).filter(p => p.on);
  return { wa, fb: pages.length > 0, ig: pages.some(p => p.ig), pages: pages.flatMap(p => [{ id: p.id, name: p.name, net: 'Facebook' }, ...(p.ig ? [{ id: p.ig, name: '@' + (p.ig_name || p.name), net: 'Instagram' }] : [])]), forms: wa ? await q.all(`select id, name from wa_flows where ext_id is not null and status in ('PUBLISHED', 'THROTTLED') order by lower(name)`) : [], leads: me ? await q.all('select id, name from lead_forms order by lower(name)') : [],
    posts: me ? await q.all(`select channel as net, post as id, max(url) as url, count(*)::int as n, (array_agg(text order by at desc))[1] as last from post_comments where post is not null group by 1, 2 order by max(at) desc limit 50`) : [], numbers: c.numbers, templates: c.templates };
}
