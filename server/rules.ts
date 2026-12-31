// What happens by itself with mail and text messages that come in: forwarding rules and answers to key words. Also the target for answering.
import { offOf, type Net } from './meta/base.ts';
import { queueNet } from './meta/out.ts';
import { tx, type Q } from './db.ts';
import { isId } from './http.ts';
import { deliver, start, tagsOf } from './flows.ts';
import { queue, type At, type Channel, type NewFile } from './talk.ts';
import { homeOf, merge, values } from './fill.ts';
import { t } from './words.ts';

export type Mail = { id: string; from: string; name: string; to: string[]; subject: string; text: string; html: string; files: NewFile[] };
type Rule = { id: string; what: 'to' | 'from' | 'subject' | 'text'; words: string; action: string; target: string; keep: boolean; attach: boolean; is_on: boolean };
const ADDRESS = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
export const addresses = (s: string) => [...new Set(s.split(/[,;\s]+/).map(x => x.trim().toLowerCase()).filter(x => ADDRESS.test(x)))].slice(0, 10);
/** The first rule that fits, from top to bottom. Several words with commas between them: one of them is enough. */
export const pick = <R extends Pick<Rule, 'what' | 'words' | 'is_on'>>(rules: R[], m: Pick<Mail, 'from' | 'name' | 'to' | 'subject' | 'text'>) => rules.find(r => { if (!r.is_on) return false; const s = (r.what === 'to' ? m.to.join(' ') : r.what === 'from' ? `${m.from} ${m.name}` : r.what === 'subject' ? m.subject : m.text).toLowerCase(), l = r.words.toLowerCase().split(',').map(x => x.trim()).filter(Boolean); return !l.length || l.some(w => s.includes(w)) });
export const rules = (q: Q) => q.all<Rule & { hits: number; hit_at: Date | null }>('select * from mail_rules order by position, created_at');

/** Runs in the same transaction that stores the mail. contact: the rule needs somebody to act on. */
export async function applyRules(q: Q, at: At, c: Channel, m: Mail): Promise<{ keep: boolean; contact: boolean; act?: (contact: string) => Promise<unknown> } | null> {
  const r = pick(await rules(q), m); if (!r) return null;
  const hit = () => q.all('update mail_rules set hits = hits + 1, hit_at = now() where id = $1', [r.id]), keep = { keep: true, contact: true };
  if (r.action === 'drop') { await hit(); return { keep: false, contact: false } }
  if (r.action === 'forward') {
    const to = addresses(r.target).filter(x => x !== c.config.address); let n = 0;
    for (const a of to) if (await deliver(q, at, 'mail', `forward:${r.id}:${a}:${m.id}`.slice(0, 900), { to: a, forward: true, from: `${m.name || m.from} (${c.config.name || c.config.address})`.slice(0, 120), reply: m.from, subject: m.subject || '', text: m.text.slice(0, 200000), html: m.html.slice(0, 1e6), head: { from: m.name ? `${m.name} <${m.from}>` : m.from, to: m.to.slice(0, 5).join(', ') } }, r.attach && m.files.length ? { files: m.files.map(f => ({ name: f.name, type: f.type, data: f.data.toString('base64') })) } : {})) n++;
    if (n) await hit(); return { keep: r.keep, contact: false };
  }
  return { ...keep, act: async (contact: string) => {
    await hit(); const title = `${m.subject || m.name || m.from}`.slice(0, 200);
    if (r.action === 'give' && isId(r.target)) await q.all('update contacts set owner_id = $2, updated_at = now() where id = $1 and exists (select 1 from memberships where user_id = $2)', [contact, r.target]);
    if (r.action === 'task') await q.all(`insert into tasks (agency_id, account_id, title, due_on, assignee_id, contact_id) select $1, $2, $3, (now() at time zone timezone)::date, (select user_id from memberships where user_id::text = $4 limit 1), $5 from accounts where id = $2`, [at.agency, at.account, title, r.target, contact]);
    if (r.action === 'tag') await q.all('update contacts set tags = array(select distinct unnest(tags || $2::text[])), updated_at = now() where id = $1 and not tags @> $2::text[]', [contact, tagsOf(r.target)]);
    if (r.action === 'flow' && isId(r.target)) { const w = await q.one('select id, version from workflows where id = $1 and is_on and deleted_at is null', [r.target]); if (w) await start(q, at, w as any, contact, { data: { text: m.subject } }) }
  } };
}

/** Somebody sent a word such as HOURS. The longest word that fits wins. True when there was an answer, so that no agent answers as well. */
export async function answerWord(q: Q, at: At, m: { contact: string; text: string; ours: string; theirs: string; channel?: Net }) {
  const said = m.text.trim().toLowerCase(), bare = said.replace(/[^\p{L}\p{M}\p{N}\s]/gu, '').trim(); if (!bare) return false;
  const k = (await q.all('select * from keywords where is_on order by length(word) desc, created_at')).find(k => { const w = k.word.toLowerCase(); return k.whole ? bare === w : ` ${bare.replace(/\s+/g, ' ')} `.includes(` ${w} `) }); if (!k) return false;
  await q.all('update keywords set hits = hits + 1 where id = $1', [k.id]); const c = (await q.one('select no_sms, no_wa, no_dm from contacts where id = $1', [m.contact]))!, net = m.channel;
  // Two machines could answer each other for ever.
  if (k.answer && !c[net ? offOf(net) : 'no_sms'] && (await q.one(`select count(*)::int n from messages where contact_id = $1 and auto = 'Keyword' and at > now() - interval '1 hour'`, [m.contact]))!.n < 10) { const body = merge(k.answer, await values(q, at, m.contact)); if (net) await queueNet(q, at, { contact: m.contact, net, ours: m.ours, body: body.slice(0, 1000), auto: 'Keyword' }); else await queue(q, at, { contact: m.contact, channel: 'SMS', body: body.slice(0, 1600), ours: m.ours, theirs: m.theirs, auto: 'Keyword' }) }
  if (k.tag) await q.all('update contacts set tags = array(select distinct unnest(tags || $2::text[])), updated_at = now() where id = $1 and not tags @> $2::text[]', [m.contact, tagsOf(k.tag)]);
  if (k.flow_id) { const w = await q.one('select id, version from workflows where id = $1 and is_on and deleted_at is null', [k.flow_id]); if (w) await start(q, at, w as any, m.contact, { data: { text: m.text.slice(0, 500) } }) } return !!k.answer;
}

/** Tells the team when an answer is late. Once for each time somebody waits. */
export async function late() {
  const l = await tx({ scope: 'system' }, q => q.all(`select id, agency_id, account_id from conversations where waiting_since is not null and not late_told and answer_by <= now() order by answer_by limit 100`));
  for (const x of l) { const at = { agency: x.agency_id, account: x.account_id }; await tx({ scope: 'account', ...at }, async q => {
    const v = await q.one(`update conversations v set late_told = true from contacts c, targets t where v.id = $1 and not v.late_told and v.waiting_since is not null and c.id = v.contact_id and t.account_id = v.account_id returning v.contact_id, v.last_text, v.closed, t.minutes, t.tell, t.is_on, c.name, c.owner_id, c.deleted_at`, [x.id]); if (!v || !v.is_on || v.closed || v.deleted_at) return;
    const h = await homeOf(q, at); for (const p of await q.all('select distinct u.id, u.email, u.lang from users u join memberships m on m.user_id = u.id where u.id = any($1::uuid[])', [[...v.tell, v.owner_id].filter(Boolean)])) await deliver(q, at, 'mail', null, { to: p.email, from: h.name, subject: `${t(p.lang, 'Still waiting for an answer')}: ${v.name}`, text: `${v.name}\n\n${v.last_text}\n\n${h.base}/#inbox/${v.contact_id}` });
  }).catch(e => console.error('target:', e.message)) }
}
