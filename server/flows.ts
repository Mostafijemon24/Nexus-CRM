// Automations. The database writes down what happened; this program reads it, starts people on their way and takes each of them from step to step.
// What a step does, the line in the log and the number of the next step are saved together. If the server stops in between, either all of it happened or nothing.
import { tx, type Q } from './db.ts';
import { Fail, isId } from './http.ts';
import { draw } from './draw.ts';
import { saveInvoice, sendInvoice } from './pay/money.ts';
import { savePaper, sendPaper } from './pay/papers.ts';
import { clean, channel, queue } from './talk.ts';
import { e164 } from './twilio.ts';
import { answerText, homeOf, mailOf, merge, values, type At, type Values } from './fill.ts';
import { setStatus } from './calendar.ts';
import { gate } from './selling/gate.ts';
import { BOUGHT, SHOP_IS } from './books/who.ts';
import { ABOUT, FITS, register, STARTS, STEPS } from './registry.ts';
import { pick } from './line/pools.ts';

export type Node = { id: string; t: string; name?: string; yes?: Node[]; no?: Node[]; [k: string]: any };
export type Doc = { trig: Node[]; nodes: Node[]; set: any; mails?: any[] };
type Run = { id: string; agency_id: string; account_id: string; workflow_id: string; version: number; contact_id: string; about: string; step: string | null; wait: any; wake_at: Date; data: any; doc: Doc | null; n: number; tries: number; depth: number; test: boolean; fast: boolean; started_at: Date };
type Log = { status: 'Done' | 'Waiting' | 'Skipped' | 'Failed'; text: string; message?: string | null };
type Result = { log?: Log; next?: string | null; wait?: any; wake?: Date; stop?: string; data?: object };
const SYS = { scope: 'system' } as const, MAX_STEPS = 500, UNIT: Record<string, number> = { minutes: 1, hours: 60, days: 1440, weeks: 10080 };
const mins = (w: any) => Math.max(0, Math.min(Number(w?.n) || 0, 100000)) * (UNIT[w?.u] || 1440);
/** What modules add. SAME: a start under another name, for one channel. SEEN: reads more about an event before anybody looks at it. FACTS: things a condition can ask. WAITS: kinds of waiting. */
export const SAME: Record<string, { t: string; channel?: string; fits?: (n: any, d: any) => boolean }> = {}, SEEN: ((q: Q, kind: string, d: any, contact: string) => Promise<void>)[] = [], FACTS: Record<string, (c: { q: Q; at: At; r: any }) => Promise<string[]>> = {}, WAITS: Record<string, (c: any) => Promise<any>> = {};
export const BRANCH = new Set(['if', 'split', 'loop', 'ai_if']), SENDS = new Set(['sms', 'email']);

/* ---- The plan ---- */
/** Which event each start listens to. The others are looked at by the clock. */
register({ starts: Object.keys({ contact_new: 'contact_new', contact_changed: 'contact_changed', tag_added: 'tag_added', tag_removed: 'tag_removed', opted_out: 'opted_out', note: 'note', task_new: 'task_new', task_done: 'task_done', form: 'form', replied: 'replied', call: 'call', not_delivered: 'not_delivered', opened: 'opened', clicked: 'clicked', booked: 'booked', visit: 'visit', moved: 'moved', deal_new: 'deal_new', deal_stage: 'deal_stage', deal_status: 'deal_status', invoice: 'invoice', estimate: 'estimate', paid: 'paid', pay_failed: 'pay_failed', left_order: 'left_order', subscription: 'subscription', document: 'document' }) });
export { STARTS };
export const CLOCK = new Set(['date', 'schedule', 'quiet', 'stale']);
/** A row of emails is the same thing as waiting and sending, one after the other. */
export const asFlow = (kind: string, d: any): Doc => kind === 'emails' ? { trig: d.trig || [], set: d.set || {}, nodes: (d.mails || []).flatMap((m: any) => [...(m.wait?.k === 'before' || m.wait?.k === 'after' ? [{ id: m.id + '-w', t: 'wait', k: 'date', field: 'appointment', side: m.wait.k, n: m.wait.n, u: m.wait.u, late: 'skip' }] : Number(m.wait?.n) > 0 ? [{ id: m.id + '-w', t: 'wait', k: 'time', n: m.wait.n, u: m.wait.u }] : []), { id: m.id, t: 'email', subject: m.subject, body: m.body, design: m.design }]) } : { trig: d.trig || [], nodes: d.nodes || [], set: d.set || {} };
type Place = { node: Node; list: Node[]; i: number; up: Node | null; side: string };
/** The rows inside a step: yes and no, or one for each answer. */
const inner = (n: Node): [string, Node[]][] => [...(Array.isArray(n.yes) ? [['yes', n.yes]] : []), ...(Array.isArray(n.no) ? [['no', n.no]] : []), ...(n.ways && (n.t !== 'wait' || n.k === 'answer') ? Object.entries(n.ways).filter(x => Array.isArray(x[1])) : [])] as [string, Node[]][];
const index = (d: Doc) => { const m = new Map<string, Place>(), walk = (list: Node[], up: Node | null, side: Place['side']) => list.forEach((node, i) => { m.set(node.id, { node, list, i, up, side }); for (const [k, l] of inner(node)) walk(l, node, k) }); walk(d.nodes, null, ''); return m };
export const every = (d: Doc) => [...index(d).values()].map(p => p.node);
/** The step after this one: the next in the row, else what follows the fork it is in. The rounds of a loop lead back to the loop. */
export const after = (m: Map<string, Place>, id: string, skip = 0): string | null => { let p = m.get(id); while (p) { const n = p.list[p.i + 1 + skip]; if (n) return n.id; if (!p.up) return null; if (p.up.t === 'loop' && p.side === 'yes') return p.up.id; skip = 0; p = m.get(p.up.id) } return null };
const waits = (n: Node) => n.t === 'wait' && n.k === 'answer' ? ['replied'] : (n.t === 'wait' && n.k === 'event') || n.t === 'goal' ? [STARTS[n.ev] || n.ev] : [];
/** What an automation wants to hear about. inside: only what matters to people who are already on their way. */
export const listens = (d: Doc, inside = false) => [...new Set([...(inside ? [] : d.trig.map(t => STARTS[t.t]).filter(Boolean) as string[]), ...every(d).flatMap(waits), ...(d.set.stop_reply ? ['replied'] : []), ...(d.set.stop_book ? ['booked'] : []), 'moved', 'visit'])];

const LOADED = new Map<string, Doc>();
export async function docOf(q: Q, r: Pick<Run, 'workflow_id' | 'version' | 'doc'>, kind?: string): Promise<Doc | null> {
  if (r.doc) return r.doc; const k = r.workflow_id + ':' + r.version, hit = LOADED.get(k); if (hit) return hit;
  const v = await q.one(`select v.data, w.kind from versions v join workflows w on w.id = v.ref where v.ref = $1 and v.version = $2`, [r.workflow_id, r.version]); if (!v) return null; const d = asFlow(kind || v.kind, v.data);
  if (LOADED.size > 500) LOADED.clear(); LOADED.set(k, d); return d;
}
/** After a change: what this automation still has to hear about, counting the people who are in older versions. */
export async function refresh(q: Q, id: string) {
  const w = await q.one('select id, kind, version, is_on from workflows where id = $1', [id]); if (!w) return; const l = new Set<string>();
  if (w.is_on) { const d = await docOf(q, { workflow_id: id, version: w.version, doc: null }); if (d) for (const x of listens(d)) l.add(x) }
  for (const x of await q.all(`select distinct version from workflow_runs where workflow_id = $1 and status = 'Active' and not test`, [id])) { const d = await docOf(q, { workflow_id: id, version: x.version, doc: null }); if (d) for (const y of listens(d, true)) l.add(y) }
  await q.all('update workflows set listens = $2 where id = $1', [id, [...l]]);
}

/* ---- Starting ---- */
const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(x => String(x).trim().toLowerCase()).filter(Boolean);
/** Whether something that happened is what this start is waiting for. An empty choice means any. */
export function fits(n: Node, kind: string, d: any): boolean {
  if ((STARTS[n.t] || n.ev || n.t) !== kind) return false; const same = SAME[n.t]; if (same) { n = { ...n, channel: same.channel || n.channel }; if (same.fits && !same.fits(n, d)) return false } if (n.ours && d.ours && n.ours !== d.ours) return false; const is = (a: unknown, b: unknown) => !a || String(a).toLowerCase() === String(b ?? '').toLowerCase(), words = list(n.words), said = String(d.text || d.url || '').toLowerCase();
  switch (kind) {
    case 'contact_new': return is(n.source, d.source); case 'contact_changed': return !n.field || (d.fields || []).includes(n.field); case 'tag_added': case 'tag_removed': return !n.tag || list(d.tags).includes(String(n.tag).toLowerCase()); case 'opted_out': return is(n.channel, d.channel);
    case 'replied': return is(n.channel, d.channel) && (!words.length || !d.filled && words.some(w => n.exact ? said.trim() === w : said.includes(w))); case 'call': return is(n.status, d.status) && (!n.way || (n.way === 'out') === !!d.out); case 'form': return !n.form || [d.form, d.page].includes(n.form); case 'clicked': return !words.length || words.some(w => said.includes(w));
    case 'booked': case 'moved': return is(n.calendar, d.calendar); case 'visit': return is(n.calendar, d.calendar) && is(n.status, d.status); case 'deal_new': return is(n.pipeline, d.pipeline); case 'deal_stage': return is(n.pipeline, d.pipeline) && is(n.stage, d.stage); case 'deal_status': return is(n.pipeline, d.pipeline) && is(n.status, d.status);
    case 'invoice': case 'estimate': case 'subscription': case 'document': return is(n.status, d.status); case 'paid': return !n.product || (d.products || []).includes(n.product);
    case 'note': case 'task_new': case 'task_done': return !words.length || words.some(w => `${d.text || ''} ${d.title || ''}`.toLowerCase().includes(w)); default: return FITS[kind]?.(n, d) ?? true;
  }
}
const about = (kind: string, d: any) => String((/^(booked|visit|moved)$/.test(kind) && d.appointment) || (/^deal_/.test(kind) && d.deal) || (kind === 'paid' && d.payment) || (/^(invoice|estimate)$/.test(kind) && d.invoice) || (kind === 'left_order' && d.order) || (kind === 'subscription' && d.subscription) || (kind === 'document' && d.document) || (ABOUT[kind] && d[ABOUT[kind]]) || '');
type Start = { data?: any; depth?: number; about?: string; test?: boolean; fast?: boolean; doc?: Doc | null };
/** Puts one person at the beginning. Somebody who is already on the way for the same thing does not start twice. */
export async function start(q: Q, at: At, w: { id: string; version: number }, contact: string, o: Start = {}) {
  const d = o.doc || await docOf(q, { workflow_id: w.id, version: w.version, doc: null }); if (!d || !d.nodes.length) return null;
  if (!o.test) {
    if (d.set.again === false && await q.one('select 1 from workflow_runs where workflow_id = $1 and contact_id = $2 and not test limit 1', [w.id, contact])) return null;
    // Two programs that answer each other would never stop.
    if ((await q.one(`select count(*)::int n from workflow_runs where workflow_id = $1 and contact_id = $2 and about = $3 and started_at > now() - interval '1 day' and not test`, [w.id, contact, o.about || '']))!.n >= 20) return null;
  }
  return (await q.one(`insert into workflow_runs (agency_id, account_id, workflow_id, version, contact_id, about, step, data, doc, depth, test, fast) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) on conflict (workflow_id, contact_id, about) where status = 'Active' and not test do nothing returning id`, [at.agency, at.account, w.id, w.version, contact, o.about || '', d.nodes[0]!.id, o.data || {}, o.doc || null, o.depth || 0, !!o.test, !!o.fast]))?.id as string | null ?? null;
}
const end = (q: Q, id: string, status: string, reason: string | null) => q.all(`update workflow_runs set status = $2, reason = $3, ended_at = now(), step = null, wait = null where id = $1 and status = 'Active'`, [id, status, reason]);

/** One thing that happened: it can stop people, wake them up, take them to a goal, and start new ones. */
async function onEvent(q: Q, at: At, e: any) {
  const d = e.data, k = e.kind as string; for (const f of SEEN) await f(q, k, d, e.contact_id);
  for (const r of await q.all<Run>(`select * from workflow_runs where contact_id = $1 and status = 'Active' and started_at <= $2 for update`, [e.contact_id, e.at])) {
    const doc = await docOf(q, r); if (!doc) { await end(q, r.id, 'Stopped', 'This version is gone'); continue } const mine = d.appointment && r.about === d.appointment;
    if (k === 'replied' && doc.set.stop_reply) { await end(q, r.id, 'Stopped', 'They replied'); continue }
    if (k === 'booked' && doc.set.stop_book && r.about !== d.appointment) { await end(q, r.id, 'Stopped', 'They booked a time'); continue }
    if (k === 'visit' && mine && d.status === 'Cancelled' && doc.set.stop_cancel !== false && r.data.status !== 'Cancelled') { await end(q, r.id, 'Stopped', 'The booking was cancelled'); continue }
    const m = index(doc), goal = every(doc).find(n => n.t === 'goal' && STARTS[n.ev] === k && fits({ ...n, t: n.ev }, k, d) && n.id !== r.step && !(r.data.goals || []).includes(n.id));
    if (goal) { await q.all(`update workflow_runs set step = $2, wait = null, wake_at = now(), n = n + 1, data = data || $3 where id = $1`, [r.id, goal.id, { goals: [...(r.data.goals || []), goal.id] }]); await log(q, r, r.n + 1, goal, { status: 'Done', text: 'Reached this goal' }); continue }
    const w = r.wait && r.step ? m.get(r.step)?.node : null; if (!w || r.wait.for === 'window') continue;
    if ((w.k === 'event' && fits({ ...w, t: w.ev }, k, d)) || (w.k === 'answer' && k === 'replied' && (!w.channel || w.channel === d.channel))) await q.all(`update workflow_runs set wake_at = now(), wait = wait || '{"hit":true}', data = data || $2 where id = $1 and not wait ? 'hit'`, [r.id, { ...(d.text ? { text: d.text } : {}), ...(w.k === 'answer' ? { tap: d.tap || '', title: d.title || '' } : {}) }]);
    else if (k === 'moved' && mine && w.k === 'date') await q.all('update workflow_runs set wake_at = now() where id = $1', [r.id]); // the time is worked out again
  }
  const live = await q.all('select id, version from workflows where is_on and deleted_at is null and listens @> array[$1] order by created_at', [k]);
  for (const w of live) { if (d.flow === w.id) continue; const doc = await docOf(q, { workflow_id: w.id, version: w.version, doc: null }); if (doc?.trig.some(t => fits(t, k, d))) await start(q, at, w, e.contact_id, { data: d, depth: e.depth, about: about(k, d) }) }
}
async function events() {
  const l = await tx(SYS, q => q.all('select id, agency_id, account_id from events order by id limit 200')); const stuck = new Set<string>();
  for (const x of l) {
    if (stuck.has(x.account_id)) continue; const at = { agency: x.agency_id, account: x.account_id }, scope = { scope: 'account', ...at } as const;
    try { await tx(scope, async q => { const e = await q.one('delete from events where id = $1 returning *', [x.id]); if (e) await onEvent(q, at, e) }) }
    catch (err) { console.error('event:', (err as Error).message); stuck.add(x.account_id); await tx(scope, q => q.all('with u as (update events set tries = tries + 1 where id = $1 returning id, tries) delete from events where id in (select id from u where tries >= 5)', [x.id])) }
  } return l.length;
}

/** Starts that belong to a day: birthdays, fixed times, people who were not seen for a while, deals that stand still. */
async function clocks() {
  const l = await tx(SYS, q => q.all(`select w.id, w.agency_id, w.account_id from workflows w where w.is_on and w.deleted_at is null and w.clock ? 'on'`));
  for (const x of l) {
    const at = { agency: x.agency_id, account: x.account_id };
    await tx({ scope: 'account', ...at }, async q => {
      const w = (await q.one('select * from workflows where id = $1 for update', [x.id]))!, doc = await docOf(q, { workflow_id: w.id, version: w.version, doc: null }); if (!doc || !w.is_on) return; const z = (await q.one('select timezone from accounts where id = $1', [at.account]))!.timezone as string, clock = { ...w.clock };
      const now = (await q.one(`select to_char(now() at time zone $1, 'YYYY-MM-DD') as day, to_char(now() at time zone $1, 'HH24:MI') as time, extract(isodow from now() at time zone $1)::int as dow, extract(day from now() at time zone $1)::int as dom, extract(day from (date_trunc('month', now() at time zone $1) + interval '1 month - 1 day'))::int as last`, [z]))!;
      for (const t of doc.trig) {
        if (!CLOCK.has(t.t) || clock[t.id] === now.day || now.time < (t.at || '09:00')) continue; clock[t.id] = now.day;
        if (t.t === 'schedule' && (t.every === 'week' ? !(t.days || [1]).map(Number).includes(now.dow) : t.every === 'month' ? now.dom !== Math.min(Number(t.dom) || 1, now.last) : t.every === 'once' ? t.on !== now.day : false)) continue;
        const n = Math.max(0, Number(t.days_n) || 0), off = t.side === 'before' ? n : t.side === 'after' ? -n : 0, found = t.t === 'date'
          ? await q.all(`select id, '' as about from contacts c, (select $2::date + $3::int as d) x where deleted_at is null and c.custom->>$1 ~ '^\\d{4}-\\d\\d-\\d\\d$' and case when $4 then right(c.custom->>$1, 5) = to_char(d, 'MM-DD') or (right(c.custom->>$1, 5) = '02-29' and to_char(d, 'MM-DD') = '02-28' and to_char(d + 1, 'MM-DD') = '03-01') else c.custom->>$1 = to_char(d, 'YYYY-MM-DD') end`, [t.field || '', now.day, off, t.yearly !== false])
          : t.t === 'quiet' ? await q.all(`select a.contact_id as id, '' as about from appointments a join contacts c on c.id = a.contact_id and c.deleted_at is null where a.status in ('Confirmed', 'Showed') group by 1 having (max(a.starts_at) at time zone $1)::date = $2::date - $3::int`, [z, now.day, n || 180])
          : t.t === 'stale' ? await q.all(`select d.contact_id as id, d.id::text as about from deals d where d.status = 'Open' and d.contact_id is not null and (d.stage_at at time zone $1)::date = $2::date - $3::int and ($4 = '' or d.pipeline_id::text = $4)`, [z, now.day, n || 7, t.pipeline || ''])
          : (await audience(q, { tags: t.tag ? [t.tag] : [], everybody: !t.tag })).map(id => ({ id, about: '' }));
        for (const p of found) await start(q, at, w, p.id, { about: p.about, data: p.about ? { deal: p.about } : {} });
      }
      await q.all('update workflows set clock = $2 where id = $1', [w.id, clock]);
    }).catch(e => console.error('clock:', e.message));
  }
}
/** The people a campaign or a fixed time is for. */
export async function audience(q: Q, a: any, ch?: 'SMS' | 'Email'): Promise<string[]> {
  const v: unknown[] = [], w = ['c.deleted_at is null'], add = (s: string, x: unknown) => { v.push(x); w.push(s.replaceAll('?', '$' + v.length)) }, tags = (Array.isArray(a?.tags) ? a.tags : []).map(String), not = (Array.isArray(a?.not) ? a.not : []).map(String);
  if (tags.length) add(a.match === 'all' ? 'c.tags @> ?::text[]' : 'c.tags && ?::text[]', tags); if (not.length) add('not c.tags && ?::text[]', not); if (a?.source) add('c.source = ?', String(a.source)); if (isId(a?.owner)) add('c.owner_id = ?', a.owner); if (SHOP_IS[a?.shop]) w.push(SHOP_IS[a.shop]!); if (a?.product) add(BOUGHT, String(a.product).slice(0, 200));
  const f = ch === 'SMS' ? `regexp_replace(c.phone, '\\D', '', 'g')` : 'lower(c.email)'; if (ch) w.push(ch === 'SMS' ? `length(${f}) > 6 and not c.no_sms` : `c.email <> '' and not c.no_email`);
  return (await q.all(`select id from (select ${ch ? `distinct on (${f})` : ''} c.id, c.created_at from contacts c where ${w.join(' and ')} ${ch ? `order by ${f}, c.updated_at desc` : ''}) x order by created_at, id`, v)).map(x => x.id);
}

/* ---- One step ---- */
const log = (q: Q, r: Run, n: number, node: Node, l: Log) => q.all('insert into run_logs (agency_id, account_id, run_id, n, step, kind, status, text, message_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [r.agency_id, r.account_id, r.id, n, node.id, node.t, l.status, clean(l.text, 500), l.message || null]);
const ok = (text: string, x: Partial<Result> = {}, message?: string | null): Result => ({ log: { status: 'Done', text, message }, ...x }), skip = (text: string): Result => ({ log: { status: 'Skipped', text } });
export const FIELDS = ['name', 'email', 'phone', 'company', 'source'];
type Ctx = { q: Q; at: At; r: Run; n: Node; doc: Doc; m: Map<string, Place>; v: () => Promise<Values> };
/** The person who should do or hear something: somebody by name, or whoever looks after the contact. */
const people = async (q: Q, r: Run, who: unknown) => { const l = (Array.isArray(who) ? who : [who]).filter(Boolean), ids = l.filter(isId) as string[]; if (l.includes('owner') || !l.length) { const o = (await q.one('select owner_id from contacts where id = $1', [r.contact_id]))?.owner_id; if (o) ids.push(o) } return ids.length ? await q.all('select distinct u.id, u.name, u.email from users u join memberships m on m.user_id = u.id where u.id = any($1::uuid[])', [ids]) : [] };
const money = (s: string) => { const n = Number(s.replace(/[^\d.-]/g, '')); return Number.isFinite(n) && n >= 0 ? n : 0 };

/** The value of one field in a condition. */
async function fact(c: Ctx, f: string): Promise<string[]> {
  const { q, r } = c, one = async (sql: string, v: unknown[] = [r.contact_id]) => { const x = await q.one(sql, v); return x ? [String(Object.values(x)[0] ?? '')] : [''] }, yes = async (sql: string, v: unknown[] = [r.contact_id]) => [await q.one(sql, v) ? 'yes' : 'no'];
  if (FACTS[f]) return FACTS[f](c); if (f === 'tag') return (await q.one('select tags from contacts where id = $1', [r.contact_id]))!.tags; if (f === 'waited') return [r.data.waited || 'no'];
  if (f === 'booked') return yes(`select 1 from appointments where contact_id = $1 and calendar_id is not null and status = 'Confirmed' and starts_at > now()`); if (f === 'replied') return yes(`select 1 from messages where contact_id = $1 and not is_out and channel <> 'Call' and at > $2`, [r.contact_id, r.started_at]);
  if (f === 'visit') return r.data.appointment ? one('select status from appointments where id = $1', [r.data.appointment]) : one('select status from appointments where contact_id = $1 and calendar_id is not null order by starts_at desc limit 1');
  if (f === 'opened' || f === 'clicked') return yes(`select 1 from messages where run_id = $1 and ${f}_at is not null`, [r.id]); if (f === 'no_sms' || f === 'no_email') return yes(`select 1 from contacts where id = $1 and ${f}`);
  if (f === 'deal_stage' || f === 'deal_status' || f === 'deal_pipeline' || f === 'deal_value') { const col = { deal_stage: 'stage_id', deal_status: 'status', deal_pipeline: 'pipeline_id', deal_value: 'value' }[f]; return r.data.deal ? one(`select ${col} from deals where id = $1`, [r.data.deal]) : one(`select ${col} from deals where contact_id = $1 order by status = 'Open' desc, created_at desc limit 1`) }
  if (f === 'owes') return yes(`select 1 from invoices where contact_id = $1 and kind = 'Invoice' and status in ('Sent', 'Partial')`); if (f === 'bought') return yes(`select 1 from payments where contact_id = $1 and status in ('Paid', 'Partly refunded')`); if (f === 'subscribed') return yes(`select 1 from subscriptions where contact_id = $1 and status in ('Active', 'Trial')`);
  if (f === 'invoice') return r.data.invoice ? one('select status from invoices where id = $1', [r.data.invoice]) : one('select status from invoices where contact_id = $1 order by created_at desc limit 1');
  if (f === 'owner') return one('select owner_id from contacts where id = $1'); if (f === 'weekday' || f === 'hour') return one(`select extract(${f === 'weekday' ? 'isodow' : 'hour'} from now() at time zone timezone)::int from accounts where id = $1`, [r.account_id]);
  return [(await c.v())[f] || ''];
}
export const holds = (l: string[], op: string, want: string) => { const w = String(want ?? '').trim().toLowerCase(), v = l.map(x => String(x).trim().toLowerCase()), s = v.join(', '); switch (op) { case 'is not': return !v.includes(w); case 'contains': return s.includes(w); case 'does not contain': return !s.includes(w); case 'is filled': return s !== ''; case 'is empty': return s === ''; case 'is more than': return parseFloat(s) > parseFloat(w); case 'is less than': return parseFloat(s) < parseFloat(w); default: return v.includes(w) } };

/** Hands work to the AI, or returns it when it is finished. */
async function aiJob({ q, at, r, n }: Ctx, kind: string, data: object): Promise<any> {
  const again = (job: string) => ({ wait: { for: 'ai', job }, wake: new Date(Date.now() + 3600_000) }); if (r.wait?.for === 'ai') { const j = await q.one('select status, result, error from ai_jobs where id = $1', [r.wait.job]); return j && j.status !== 'Done' && j.status !== 'Failed' ? again(r.wait.job) : j || { status: 'Failed', error: 'The AI could not do this' } }
  const j = (await q.one('insert into ai_jobs (agency_id, account_id, kind, run_id, step, data) values ($1, $2, $3, $4, $5, $6) returning id', [at.agency, at.account, kind, r.id, n.id, { ...data, contact: r.contact_id }]))!.id as string; return { log: { status: 'Waiting', text: kind === 'call' ? 'The AI agent calls' : 'The AI is working on it' }, ...again(j) };
}
const DO: Record<string, (c: Ctx) => Promise<Result>> = {
  async sms({ q, at, r, n, v }) {
    const c = await channel(q, 'twilio'), k = (await q.one('select phone, no_sms from contacts where id = $1', [r.contact_id]))!; if (!c) return skip('Text messages are not connected'); if (k.no_sms) return skip('This person has opted out of text messages'); const to = e164(k.phone, c.config.dial); if (!to) return skip('This contact has no full phone number');
    const from = await pick(q, at, { kind: 'sms', use: 'automations', to, contact: r.contact_id, asked: n.number, usual: true }); if (!from) return skip('There is no number for text messages');
    const body = merge(n.text, await v()).trim().slice(0, 1600); if (!body) return skip('The message was empty'); return ok('Text message sent to ' + to, {}, await queue(q, at, { contact: r.contact_id, channel: 'SMS', body, ours: from.phone, theirs: to, when: from.when, auto: 'Automation', flow_id: r.workflow_id, step: n.id, run_id: r.id }));
  },
  async email({ q, at, r, n, v }) {
    const c = await channel(q, 'email'), k = (await q.one('select email, no_email from contacts where id = $1', [r.contact_id]))!; if (!c) return skip('Email is not connected'); if (k.no_email) return skip('This person does not want email'); if (!k.email) return skip('This contact has no email address');
    const x = await v(), saved = isId(n.saved) ? await q.one(`select coalesce(live, draft) as d from designs where id = $1 and deleted_at is null and kind = 'email'`, [n.saved]) : null, design = n.design || saved?.d; let subject = merge(n.subject || design?.meta?.subject || '', x).replace(/[\r\n]+/g, ' ').trim().slice(0, 300) || x.business!, body = merge(n.body, x), mail: any = null;
    if (design?.steps) { mail = await mailOf(q, at, design, subject, await homeOf(q, at)); body = merge(mail.text, x) } if (!body.trim()) return skip('The message was empty');
    return ok('Email sent to ' + k.email, {}, await queue(q, at, { contact: r.contact_id, channel: 'Email', body, subject, ours: c.config.address, theirs: k.email.toLowerCase(), auto: 'Automation', mail_id: mail?.id, vars: mail?.vars(x), bulk: true, flow_id: r.workflow_id, step: n.id, run_id: r.id }));
  },
  async team({ q, at, r, n, v }) {
    const l = await people(q, r, n.who), x = await v(); if (!l.length) return skip('Nobody looks after this contact, so nobody was told'); for (const p of l) await deliver(q, at, 'mail', `${r.id}:${r.n}:${p.id}`, { to: p.email, subject: merge(n.subject, x).slice(0, 300) || 'News from ' + x.business, text: `${merge(n.text, x)}\n\n${x.name || x.email || x.phone}\n${[x.phone, x.email].filter(Boolean).join('\n')}`, from: x.business }, { run: r.id });
    return ok('Told ' + l.map(p => p.name).join(', '));
  },
  async wait(c) {
    if (WAITS[c.n.k]) return await WAITS[c.n.k]!(c);
    const { q, r, n, m } = c, zone = (await q.one('select timezone from accounts where id = $1', [r.account_id]))!.timezone;
    if (r.wait) { // here again: the time is over, or what was awaited has happened
      if (n.k === 'event') return { ...(r.wait.hit ? ok('It happened, so this goes on') : ok('It did not happen in time')), data: { waited: r.wait.hit ? 'yes' : 'no' } };
      if (n.k !== 'date') return {};
    }
    if (r.fast) return skip('Not waited, because this is a test');
    let wake: Date | undefined;
    if (n.k === 'event') wake = new Date(Date.now() + (mins(n) || 30 * 1440) * 60000);
    else if (n.k === 'date') {
      const at = n.field === 'appointment' || !n.field ? (r.data.appointment ? await q.one(`select starts_at as t from appointments where id = $1 and status <> 'Cancelled'`, [r.data.appointment]) : await q.one(`select starts_at as t from appointments where contact_id = $1 and calendar_id is not null and status = 'Confirmed' and starts_at > now() order by starts_at limit 1`, [r.contact_id])) : await q.one(`select ((custom->>$2)::date + $3::time) at time zone $4 as t from contacts where id = $1 and custom->>$2 ~ '^\\d{4}-\\d\\d-\\d\\d$'`, [r.contact_id, n.field, n.at || '09:00', zone]);
      if (!at?.t) return n.late === 'skip' ? { ...skip('There is no date, so the next step was left out'), next: after(m, n.id, 1) } : skip('There is no date to wait for'); wake = new Date(+at.t + (n.side === 'after' ? 1 : -1) * mins(n) * 60000);
      if (+wake <= Date.now()) return r.wait ? {} : n.late === 'skip' && +wake < Date.now() - 60000 ? { ...skip('This time is already over, so the next step was left out'), next: after(m, n.id, 1) } : skip('This time is already over');
    } else if (n.k === 'clock') { const days = (Array.isArray(n.days) && n.days.length ? n.days : [1, 2, 3, 4, 5, 6, 7]).map(Number), t = /^\d\d:\d\d$/.test(n.at) ? n.at : '09:00'; wake = (await q.one(`select min((d::date + $2::time) at time zone $1) as t from generate_series((now() at time zone $1)::date::timestamp, (now() at time zone $1)::date + 8, interval '1 day') d where extract(isodow from d)::int = any($3::int[]) and (d::date + $2::time) at time zone $1 > now()`, [zone, t, days]))!.t }
    else wake = new Date(Date.now() + mins(n) * 60000);
    if (!wake || +wake <= Date.now()) return {}; return { ...(r.wait ? {} : { log: { status: 'Waiting', text: n.k === 'event' ? 'Waits for something to happen' : 'Waits' } as Log }), wait: { for: n.k || 'time' }, wake };
  },
  async if(c) { const { n } = c, rows = (n.rows || []) as any[], hit: boolean[] = []; for (const x of rows) hit.push(holds(await fact(c, x.f), x.op, merge(x.v, await c.v()))); const y = rows.length > 0 && (n.any ? hit.some(Boolean) : hit.every(Boolean)), l = y ? n.yes : n.no; return ok(y ? 'Yes' : 'No', { next: l?.[0]?.id ?? after(c.m, n.id) }) },
  async split({ n, m }) { const a = Math.random() * 100 < (Number(n.share) || 50), l = a ? n.yes : n.no; return ok(a ? 'Path A' : 'Path B', { next: l?.[0]?.id ?? after(m, n.id) }) },
  async loop({ r, n, m }) { const done = Number(r.data.loops?.[n.id]) || 0, max = Math.min(Number(n.times) || 1, 100), more = done < max && n.yes?.length; return ok(more ? `Round ${done + 1} of ${max}` : 'All rounds are done', { next: more ? n.yes![0]!.id : n.no?.[0]?.id ?? after(m, n.id), data: { loops: { ...r.data.loops, [n.id]: more ? done + 1 : 0 } } }) },
  async goto({ n, m }) { return m.has(n.to) ? ok('Went to another step', { next: n.to }) : skip('The step it leads to is gone') },
  async goal() { return {} },
  async stop() { return ok('Ended here', { stop: 'Ended by a step' }) },
  async tag_add({ q, r, n }) { const t = tagsOf(n.tags); if (!t.length) return skip('No tag was chosen'); await q.all('update contacts set tags = array(select distinct unnest(tags || $2::text[])), updated_at = now() where id = $1 and not tags @> $2::text[]', [r.contact_id, t]); return ok('Added ' + t.join(', ')) },
  async tag_remove({ q, r, n }) { const t = tagsOf(n.tags); await q.all('update contacts set tags = array(select x from unnest(tags) x where x <> all($2::text[])), updated_at = now() where id = $1 and tags && $2::text[]', [r.contact_id, t]); return ok('Removed ' + t.join(', ')) },
  async field({ q, r, n, v }) {
    const val = merge(n.value, await v()).trim().slice(0, 2000) || null, f = String(n.field || ''); if (FIELDS.includes(f)) { if (f === 'name' && !val) return skip('A name cannot be empty'); if (f === 'email' && val && !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(val)) return skip('This is not an email address'); await q.all(`update contacts set ${f} = $2, updated_at = now() where id = $1`, [r.contact_id, f === 'email' ? val?.toLowerCase() : val]); return ok(`${f}: ${val ?? ''}`) }
    const d = f.startsWith('custom.') ? await q.one('select key, label, type, options from custom_fields where key = $1', [f.slice(7)]) : null; if (!d) return skip('This field is gone'); let x: any = val; if (val !== null) { if (d.type === 'number') x = Number(val.replace(/,/g, '')); if (d.type === 'toggle') x = /^(true|yes|1|on)$/i.test(val); if (d.type === 'select') x = d.options.find((o: string) => o.toLowerCase() === val.toLowerCase()); if (x === undefined || (typeof x === 'number' && !Number.isFinite(x)) || (d.type === 'date' && !/^\d{4}-\d\d-\d\d$/.test(val))) return skip('This does not fit the field') }
    await q.all(x === null ? 'update contacts set custom = custom - $2::text, updated_at = now() where id = $1 and $3::jsonb is null' : 'update contacts set custom = custom || jsonb_build_object($2::text, $3::jsonb), updated_at = now() where id = $1', [r.contact_id, d.key, x === null ? null : JSON.stringify(x)]); return ok(`${d.label}: ${val ?? ''}`);
  },
  async owner({ q, r, n }) {
    if (n.who === 'none') { await q.all('update contacts set owner_id = null, updated_at = now() where id = $1', [r.contact_id]); return ok('Nobody looks after this contact now') }
    if (n.only_free && (await q.one('select owner_id from contacts where id = $1', [r.contact_id]))?.owner_id) return skip('Somebody already looks after this contact');
    const ids = (Array.isArray(n.who) ? n.who : [n.who]).filter(isId), p = await q.one(`select u.id, u.name from users u where u.id = any($1::uuid[]) and exists (select 1 from memberships m where m.user_id = u.id) order by pf_off($2, u.id), (select count(*) from contacts c where c.owner_id = u.id and c.created_at > now() - interval '30 days'), random() limit 1`, [ids, r.account_id]); if (!p) return skip('This person has left the team');
    await q.all('update contacts set owner_id = $2, updated_at = now() where id = $1', [r.contact_id, p.id]); return ok('Given to ' + p.name);
  },
  async note({ q, at, r, n, v }) { const b = merge(n.text, await v()).trim(); if (!b) return skip('The note was empty'); await q.all('insert into notes (agency_id, account_id, contact_id, body) values ($1, $2, $3, $4)', [at.agency, at.account, r.contact_id, b.slice(0, 5000)]); return ok('Wrote a note') },
  async task({ q, at, r, n, v }) { const [p] = await people(q, r, n.who), title = merge(n.title, await v()).trim().slice(0, 200) || 'Contact this person'; await q.all(`insert into tasks (agency_id, account_id, title, note, due_on, due_time, priority, assignee_id, contact_id, deal_id) select $1, $2, $3, $4, (now() at time zone a.timezone)::date + $5::int, nullif($6, '')::time, $7, $8, $9, (select id from deals where id::text = $10) from accounts a where a.id = $2`, [at.agency, at.account, title, merge(n.note, await v()).slice(0, 2000) || null, Math.min(Math.max(Number(n.days) || 0, 0), 365), n.at || '', ['Low', 'Medium', 'High'].includes(n.priority) ? n.priority : 'Medium', p?.id || null, r.contact_id, r.data.deal || '']); return ok(p ? `Task for ${p.name}` : 'Task without a person') },
  async deal({ q, at, r, n, v }) {
    const x = await v(), s = await q.one('select s.id, s.name, s.pipeline_id from stages s where s.id::text = $1', [n.stage || '']); if (!s) return skip('This stage is gone'); const status = ['Open', 'Won', 'Lost'].includes(n.status) ? n.status : null, value = String(n.value || '').trim() ? money(merge(n.value, x)) : null;
    const old = n.always ? null : await q.one(`select id, name, status, value::float8 as value from deals where contact_id = $1 and pipeline_id = $2 and (id::text = $3 or status = 'Open') order by id::text = $3 desc, created_at desc limit 1`, [r.contact_id, s.pipeline_id, r.data.deal || '']), CLOSED = `case when coalesce($3, status) = 'Open' then null when status = coalesce($3, status) then closed_at else now() end`;
    // A large deal is not won before a manager said yes: everything else happens now, and the rest after that.
    let wait = ''; const mayWin = async (deal: string, name: string, size: number) => { if (status !== 'Won') return status; try { await gate(q, at, { kind: 'Deal', ref: deal, size, about: name, contact: r.contact_id }); return status } catch (e) { if (e instanceof Fail) { wait = '. ' + e.message; return null } throw e } };
    if (old) { await q.all(`update deals set stage_id = $2, stage_at = case when stage_id = $2 then stage_at else now() end, closed_at = ${CLOSED}, status = coalesce($3, status), value = coalesce($4, value), updated_at = now() where id = $1`, [old.id, s.id, old.status === 'Won' ? status : await mayWin(old.id, old.name, value ?? old.value), value]); return ok('Deal is in ' + s.name + wait, { data: { deal: old.id } }) }
    const deal = (await q.one('select gen_random_uuid() as id'))!.id as string, title = merge(n.name || '{{name|New deal}}', x).slice(0, 160) || 'New deal', d = await q.one(`insert into deals (id, agency_id, account_id, pipeline_id, stage_id, contact_id, name, value, status, source, owner_id, closed_at, position) select $9, $1, $2, $3, $4, c.id, $6, $7, $8, 'Automation', c.owner_id, case when $8 = 'Open' then null else now() end, (select coalesce(min(position), 0) - 1 from deals where stage_id = $4) from contacts c where c.id = $5 returning id`, [at.agency, at.account, s.pipeline_id, s.id, r.contact_id, title, value || 0, await mayWin(deal, title, value || 0) || 'Open', deal]); return ok('New deal in ' + s.name + wait, { data: { deal: d.id } });
  },
  async visit({ q, at, r, n }) { const a = r.data.appointment ? await q.one('select * from appointments where id = $1', [r.data.appointment]) : await q.one(`select * from appointments where contact_id = $1 and calendar_id is not null and status = 'Confirmed' order by starts_at > now() desc, abs(extract(epoch from starts_at - now())) limit 1`, [r.contact_id]); if (!a) return skip('There is no booking'); if (!['Confirmed', 'Showed', 'No-show', 'Cancelled'].includes(n.status)) return skip('No status was chosen'); await setStatus(q, at, a as any, n.status, n.tell !== false); return ok('Booking is now: ' + n.status) },
  async talk({ q, r, n }) { await q.all('update conversations set closed = case $2 when $$close$$ then true when $$open$$ then false else closed end, starred = case $2 when $$star$$ then true when $$unstar$$ then false else starred end, unread = case $2 when $$read$$ then 0 when $$unread$$ then greatest(unread, 1) else unread end where contact_id = $1', [r.contact_id, n.do]); return ok('Changed the conversation') },
  async optout({ q, r, n }) { const c = ({ Email: 'no_email', WhatsApp: 'no_wa', Messenger: 'no_dm' } as any)[n.channel] || 'no_sms'; await q.all(`update contacts set ${c} = $2, updated_at = now() where id = $1`, [r.contact_id, n.do !== 'allow']); return ok(n.do === 'allow' ? 'Messages are allowed again' : 'No more messages of this kind') },
  /* Payments. When something goes wrong while sending, the half-made invoice or document goes away again. */
  async invoice({ q, at, r, n, v }) {
    const x = await v(), h = await homeOf(q, at), c = h.profile.currency || 'USD', price = draw.mread(merge(n.amount, x), c), p = isId(n.product) ? await q.one('select id, name, about, price, taxed, currency from products where id = $1 and deleted_at is null', [n.product]) : null; if (!p && !price) return skip('There was no amount'); const est = n.kind === 'Estimate', days = Math.min(Math.max(Number(n.days) || 0, 0), 365);
    await q.all('savepoint bill'); try {
      const taxes = await q.all('select name, rate::float8 as rate, included from taxes where usual order by created_at'), id = await saveInvoice(q, at, { kind: est ? 'Estimate' : 'Invoice', contact: r.contact_id, title: merge(n.title, x).slice(0, 200), currency: p?.currency || c, due_on: new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10), doc: { items: [p ? { product: p.id, name: p.name, about: p.about, qty: Number(n.qty) || 1, price: price || p.price, taxed: p.taxed } : { name: merge(n.item, x).trim().slice(0, 300) || (est ? 'Estimate' : 'Invoice'), qty: 1, price, taxed: true }], taxes } });
      if (n.by === 'Draft') return ok('Wrote a draft', { data: { invoice: id } }); const i = await sendInvoice(q, at, id, { by: n.by === 'SMS' ? 'SMS' : 'Email', auto: 'Automation' }); return ok(`Sent ${i.number}`, { data: { invoice: id } });
    } catch (e) { if (!(e instanceof Fail)) throw e; await q.all('rollback to savepoint bill'); return skip(e.message) }
  },
  async document({ q, at, r, n }) {
    const d = isId(n.document) ? await q.one('select * from documents where id = $1 and template', [n.document]) : null, k = (await q.one('select name, email, phone from contacts where id = $1', [r.contact_id]))!; if (!d) return skip('This template is gone'); if (!k.email && n.by !== 'SMS') return skip('This contact has no email address');
    await q.all('savepoint paper'); try { const l = await q.all('select name, email, phone from signers where document_id = $1 order by n', [d.id]), id = await savePaper(q, at, { ...d, id: null, template: false, contact: r.contact_id, signers: [{ name: k.name, email: k.email, phone: k.phone, contact_id: r.contact_id }, ...l.slice(1)] }, null); await sendPaper(q, at, id, { by: n.by === 'SMS' ? 'SMS' : 'Email', user: null, who: 'Automation' }); return ok(`Sent ${d.name}`, { data: { document: id } }) } catch (e) { if (!(e instanceof Fail)) throw e; await q.all('rollback to savepoint paper'); return skip(e.message) }
  },
  async webhook({ q, at, r, n, v }) {
    const x = await v(), url = merge(n.url, x), k = await q.one('select id, name, email, phone, company, source, tags, custom from contacts where id = $1', [r.contact_id]); if (!/^https?:\/\/[^\s]+$/i.test(url)) return skip('This is not a web address');
    await deliver(q, at, 'webhook', `${r.id}:${r.n}`, { url, method: n.method === 'GET' ? 'GET' : n.method === 'PUT' ? 'PUT' : 'POST', headers: n.headers || '', body: n.body ? merge(n.body, x) : { contact: k, automation: r.workflow_id, ...(r.data.appointment ? { appointment: { id: r.data.appointment, when: x.appointment_when } } : {}), ...(x.answers ? { answers: Object.fromEntries((await q.one('select answers from form_entries where id = $1', [r.data.entry])).answers.map((a: any) => [a.q, answerText(a.a)])) } : {}) } }, { run: r.id }); return ok('Handed to ' + new URL(url).host);
  },
  /* AI steps: the work is handed over and this person rests here until it is done. */
  async ai_write(c) { const j = await aiJob(c, 'write', { text: merge(c.n.text, await c.v()).slice(0, 8000), know: c.n.know !== false }); if (!('status' in j)) return j; return j.status === 'Done' ? ok('The AI wrote: ' + j.result.text, { data: { ai: j.result.text } }) : { ...skip(j.error || 'The AI could not do this'), data: { ai: '' } } },
  async ai_if(c) { const j = await aiJob(c, 'decide', { text: merge(c.n.text, await c.v()).slice(0, 4000) }); if (!('status' in j)) return j; const y = j.status === 'Done' && j.result.yes, l = y ? c.n.yes : c.n.no; return { log: { status: j.status === 'Done' ? 'Done' : 'Skipped', text: j.status === 'Done' ? `${y ? 'Yes' : 'No'}: ${j.result.reason}` : j.error }, next: l?.[0]?.id ?? after(c.m, c.n.id) } },
  async ai_call(c) { const j = await aiJob(c, 'call', { agent: c.n.agent, over: ['wa', 'any'].includes(c.n.over) ? c.n.over : '', why: merge(c.n.why, await c.v()).slice(0, 1000) }); if (!('status' in j)) return j; return j.status === 'Done' ? ok('The AI agent called') : skip(j.error || 'The call could not be made') },
  async flow_add({ q, at, r, n }) { const w = isId(n.flow) ? await q.one('select id, version, name from workflows where id = $1 and is_on and deleted_at is null', [n.flow]) : null; if (!w) return skip('This automation is off'); return await start(q, at, w as any, r.contact_id, { depth: r.depth + 1, data: { ...r.data, loops: undefined, goals: undefined, waited: undefined }, about: r.about }) ? ok('Started ' + w.name) : skip('This person is already in it') },
  async flow_remove({ q, r, n }) { const l = isId(n.flow) ? await q.all(`update workflow_runs set status = 'Stopped', reason = 'Taken out by another automation', ended_at = now(), step = null, wait = null where workflow_id = $1 and contact_id = $2 and status = 'Active' and id <> $3 returning id`, [n.flow, r.contact_id, r.id]) : []; return l.length ? ok('Taken out') : skip('This person was not in it') },
};
export const actions = () => [...Object.keys(DO), ...Object.keys(STEPS)];
export const tagsOf = (v: unknown) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,;]/)).map(x => String(x).trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
/** Something for the world outside that is not a message to the customer. The key makes sure it is written down once. */
export const deliver = (q: Q, at: At, kind: 'mail' | 'webhook', key: string | null, payload: object, o: { run?: string; files?: unknown[] } = {}) => q.one('insert into deliveries (agency_id, account_id, kind, key, payload, run_id, files) values ($1, $2, $3, $4, $5, $6, $7) on conflict (account_id, key) do nothing returning id', [at.agency, at.account, kind, key, payload, o.run || null, o.files?.length ? JSON.stringify(o.files) : null]);

/** A test that only looks: the step is done, what it would have sent is read, and then everything of this step is taken back. */
async function dry(c: Ctx, work: (c: Ctx) => Promise<Result>): Promise<Result> {
  const { q, r, n } = c, out = () => q.all(`select id::text, channel, coalesce((select p.phone from net_people p where p.contact_id = messages.contact_id and p.channel = messages.channel and p.theirs = messages.theirs limit 1), case when channel in ('Facebook', 'Instagram', 'TikTok') then (select name from contacts k where k.id = messages.contact_id) end, theirs) as theirs, subject, body, extra from messages where contact_id = $1 and is_out and status in ('Waiting', 'Scheduled')`, [r.contact_id]); if (n.t === 'ai_call') return ok('Would let the AI agent call'); if (n.t === 'manual') return ok('Would put this down for a person to do'); if (n.t === 'comment_reply') return ok('Would answer the comment: ' + merge(n.text, await c.v()));
  const old = new Set((await out()).map(x => x.id)); await q.all('savepoint dry'); const x = await work(c), l = (await out()).filter(m => !old.has(m.id)), far = await q.all(`select payload->>'to' as to, payload->>'url' as url, payload->>'text' as text from deliveries where run_id = $1`, [r.id]), meta = await q.all(`select 1 from meta_jobs where run_id = $1`, [r.id]); if (!l.length && !far.length && !meta.length) { await q.all('release savepoint dry'); return x }
  await q.all('rollback to savepoint dry'); const buttons = (e: any) => (e?.buttons || e?.list?.rows || (e?.link ? [e.link] : [])).map((b: any) => `[${b.title}]`).join(' ');
  const text = [...l.map(m => `Would send on ${m.channel} to ${m.theirs}: ${[m.subject, m.extra?.template ? `(${m.extra.template.name})` : '', m.body, buttons(m.extra)].filter(Boolean).join(' ')}`), ...far.map(d => d.url ? `Would call ${d.url}` : `Would write to ${d.to}: ${d.text || ''}`), ...meta.map(() => 'Would block or unblock this person')].join('\n'); return { ...ok(text), ...(x.next !== undefined ? { next: x.next } : {}) };
}
/* ---- On the way ---- */
type Went = 'again' | 'rests' | 'gone';
async function step(at: At, id: string): Promise<Went> {
  return await tx({ scope: 'account', ...at }, async q => {
    const r = await q.one<Run>(`select * from workflow_runs where id = $1 and status = 'Active' and wake_at <= now() for update skip locked`, [id]); if (!r) return 'gone';
    const doc = await docOf(q, r), k = await q.one(`select c.deleted_at, a.status, a.timezone, g.status as agency, may(a.id, 'flows') as may from contacts c join accounts a on a.id = c.account_id join agencies g on g.id = c.agency_id where c.id = $1`, [r.contact_id]);
    if (!doc) { await end(q, id, 'Stopped', 'This version is gone'); return 'gone' } if (!k || k.deleted_at) { await end(q, id, 'Stopped', 'This contact was deleted'); return 'gone' }
    if (k.status !== 'Active' || k.agency !== 'Active' || !k.may) { await q.all(`update workflow_runs set wake_at = now() + interval '1 hour' where id = $1`, [id]); return 'rests' }
    const m = index(doc), place = r.step ? m.get(r.step) : null; if (!place) { await end(q, id, 'Done', null); return 'gone' } if (r.n >= MAX_STEPS) { await end(q, id, 'Failed', 'This went round in circles, so it was stopped'); return 'gone' }
    const n = place.node, s = doc.set; await q.all(`select set_config('app.depth', $1, true)`, [String(r.depth + 1)]);
    if (SENDS.has(n.t) && s.from && s.to && !r.fast) { // messages only go out at the hours that were chosen
      const days = Array.isArray(s.days) && s.days.length ? s.days : [1, 2, 3, 4, 5, 6, 7], o = (await q.one<{ t: Date; now: Date }>('select open_until(now(), 0, $1::jsonb, $2) as t, now() as now', [JSON.stringify(Object.fromEntries(days.map((d: any) => [d, [[s.from, s.to]]]))), k.timezone]))!;
      if (+o.t > +o.now) { await q.all('update workflow_runs set wake_at = $2, wait = $3 where id = $1', [id, o.t, { for: 'window' }]); return 'rests' }
    }
    if (r.wait?.for === 'window' || r.wait?.for === 'retry') r.wait = null; let vals: Promise<Values> | null = null;
    const c: Ctx = { q, at, r, n, doc, m, v: () => vals ??= values(q, at, r.contact_id, r.data) }, work = DO[n.t] || STEPS[n.t] || (async () => skip('This step is not known')), x = r.test && r.data.dry ? await dry(c, work) : await work(c);
    if (x.log) await log(q, r, r.n + 1, n, x.log); const count = r.n + (x.log ? 1 : 0), data = x.data ? { ...r.data, ...x.data } : r.data;
    if (x.wake) { await q.all('update workflow_runs set wake_at = $2, wait = $3, n = $4, data = $5, tries = 0 where id = $1', [id, x.wake, x.wait || {}, count, data]); return 'rests' }
    const next = x.stop ? null : x.next !== undefined ? x.next : after(m, n.id);
    await q.all(`update workflow_runs set step = $2, wait = null, n = $3, data = $4, tries = 0, wake_at = now(), status = case when $2::text is null then 'Done' else status end, reason = $5, ended_at = case when $2::text is null then now() end where id = $1`, [id, next, count, data, x.stop || null]); return next ? 'again' : 'gone';
  });
}
/** Something went wrong that was not foreseen. Nothing of the step was saved, so it can be tried again safely. */
async function trouble(at: At, id: string, e: Error) {
  console.error('automation:', e.message);
  await tx({ scope: 'account', ...at }, async q => {
    const r = await q.one<Run>(`select * from workflow_runs where id = $1 and status = 'Active' for update`, [id]); if (!r) return; const doc = await docOf(q, r), m = doc && index(doc), p = r.step ? m?.get(r.step) : null; if (!doc || !p) return void await end(q, id, 'Failed', 'Something went wrong');
    const known = (e as any).status >= 400 && (e as any).status < 500, max = known ? 0 : Number(doc.set.tries ?? 3); if (r.tries < max) return void await q.all(`update workflow_runs set tries = tries + 1, wake_at = now() + $2 * interval '1 minute', wait = '{"for":"retry"}' where id = $1`, [id, [1, 5, 30, 120][r.tries] || 120]);
    await log(q, r, r.n + 1, p.node, { status: 'Failed', text: known ? e.message : 'This step did not work' });
    if (doc.set.fail === 'stop') return void await q.all(`update workflow_runs set status = 'Failed', reason = 'A step did not work', n = n + 1, ended_at = now() where id = $1`, [id]);
    if (doc.set.fail === 'task') await DO.task!({ q, at, r, n: { id: '', t: 'task', title: 'An automation got stuck here. Please have a look.', who: 'owner' }, doc, m: m!, v: async () => ({}) });
    const next = after(m!, p.node.id); await q.all(`update workflow_runs set step = $2, wait = null, tries = 0, n = n + 1, wake_at = now(), status = case when $2::text is null then 'Done' else status end, ended_at = case when $2::text is null then now() end where id = $1`, [id, next]);
  }).catch(async x => {
    // Not even that worked. It must not stay first in the line, because all accounts wait in the same one.
    console.error('automation:', x.message); await tx({ scope: 'account', ...at }, q => q.all(`update workflow_runs set status = 'Failed', reason = 'Something went wrong', wait = null, ended_at = now() where id = $1 and status = 'Active'`, [id])).catch(y => console.error('automation:', y.message));
  });
}
async function runs() {
  const l = await tx(SYS, q => q.all(`select id, agency_id, account_id from workflow_runs where status = 'Active' and wake_at <= now() order by wake_at limit 200`));
  // A few accounts side by side; inside one account one person after the other.
  const by = [...new Set(l.map(x => x.account_id))].map(a => l.filter(x => x.account_id === a)); let i = 0;
  await Promise.all(Array.from({ length: Math.min(4, by.length) }, async () => { while (i < by.length) for (const x of by[i++]!) { const at = { agency: x.agency_id, account: x.account_id }; for (let k = 0; k < 40; k++) { let w: Went = 'gone'; try { w = await step(at, x.id) } catch (e) { await trouble(at, x.id, e as Error) } if (w !== 'again') break } } })); return l.length;
}
/** Called by the worker every few seconds. */
export async function flows() { await clocks(); for (let i = 0; i < 20; i++) { const e = await events(), r = await runs(); if (!e && !r) break } }
