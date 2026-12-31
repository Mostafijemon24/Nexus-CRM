// What browsers ask about calls over WhatsApp. The server only passes on descriptions and news; the sound never comes here, except recordings that somebody starts.
import type { FastifyInstance } from 'fastify';
import { barred } from '../law/hipaa.ts';
import { stopped } from '../agencies/guard.ts';
import { sha } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, id, isId, limit, maybe, oneOf } from '../http.ts';
import { waToken, wayTo, freeNow, type Way } from '../meta/base.ts';
import { alone, doCall, endCall, goLive, hangUp, join, RING, said, sweep } from '../meta/calls.ts';
import { graph } from '../meta/graph.ts';
import { queueNet, queueTemplate } from '../meta/out.ts';
import { PEOPLE } from '../routes/deals.ts';
import { oneContact } from '../routes/inbox.ts';
import { touch, type At } from '../talk.ts';
import { until } from './wait.ts';
import { closedDays } from '../ends/day.ts';
import { bridge, bridgeUp, hasBridge } from '../wavoice/way.ts';

const K = '/api/accounts/:acc/wa-calls', at = (c: any): At => ({ agency: c.agency.id, account: c.account.id });
type Acc = Awaited<ReturnType<typeof account>>;
const sdp = (v: unknown) => typeof v === 'string' && /^v=0\r?\n/.test(v) && v.length < 30_000 ? v : fail(400, 'This request is not complete'), tabOf = (v: unknown) => typeof v === 'string' && /^[\w-]{8,60}$/.test(v) ? v : fail(400, 'This request is not complete');
export const gone = (e: any) => fail(409, said(e)), later = (e: any) => !e?.status || e.status >= 500 || !!e.again;

/* ---- May this person be called? wa__calling_user-call-permissions ---- */
type Can = { state: 'no' | 'some' | 'always'; until: string | null; call: boolean; ask: boolean; asked: { days: number; used: number; most: number; until: string | null }[]; why: string | null };
const time = (v: any) => { if (!v) return null; const d = new Date(/^\d+$/.test(String(v)) ? Number(v) * 1000 : v); return isNaN(+d) ? null : d.toISOString() }, days = (s: string) => /^PT(\d+)H$/.test(s) ? Number(RegExp.$1) / 24 : /^P(\d+)D$/.test(s) ? Number(RegExp.$1) : 1;
/** to: a phone number or the ID of the person, as Meta wants it. */
export const whoTo = (w: Way) => { const phone = (w.phone || (/^\+/.test(w.theirs) ? w.theirs : '')).replace(/\D/g, ''); return { ...(phone ? { to: phone } : {}), ...(/^\+/.test(w.theirs) ? {} : { recipient: w.theirs }) } as { to?: string; recipient?: string } };
export async function mayCall(scope: any, w: Way): Promise<Can> {
  const { token } = await tx(scope, q => waToken(q)), t = whoTo(w), r = await graph(token, `${w.ours}/call_permissions?${t.recipient ? 'recipient=' + encodeURIComponent(t.recipient) : 'user_wa_id=' + t.to}`, { ms: 12_000 }).catch(gone), p = r.permission || {}, a = (n: string) => (r.actions || []).find((x: any) => x.action_name === n), ask = a('send_call_permission_request'), call = a('start_call');
  const state = p.status === 'permanent' ? 'always' as const : p.status === 'temporary' ? 'some' as const : 'no' as const, end = time(p.expiration_time); if (w.id) await tx(scope, q => q.all('update net_people set call_until = $2, call_no = call_no and $2::timestamptz is null where id = $1', [w.id, state === 'always' ? '2100-01-01' : state === 'some' ? end : null]));
  const full = (call?.limits || []).find((x: any) => Number(x.current_usage) >= Number(x.max_allowed));
  return { state, until: end, call: state !== 'no' && call?.can_perform_action !== false, ask: !!ask?.can_perform_action, asked: (ask?.limits || []).map((x: any) => ({ days: days(String(x.time_period)), used: Number(x.current_usage) || 0, most: Number(x.max_allowed) || 0, until: time(x.limit_expiration_time) })), why: state !== 'no' && call?.can_perform_action === false ? full ? 'WhatsApp allows no more calls to this person today' : 'WhatsApp does not allow a call to this person now' : null };
}
/** The number that calls: the one this person last wrote to, else the main one. Only numbers with calls turned on. */
export async function wayFor(q: Q, contact: string, ours?: unknown): Promise<{ w: Way; n: any } | { why: string }> {
  const on = await q.all('select ext_id, phone, name, call_set from wa_numbers where calls order by is_main desc, created_at'); if (!on.length) return { why: 'Calls over WhatsApp are not turned on' }; const own = typeof ours === 'string' && on.some(n => n.ext_id === ours) ? ours : null;
  let w = await wayTo(q, contact, 'WhatsApp', own); if (!('why' in w) && !on.some(n => n.ext_id === (w as Way).ours)) w = await wayTo(q, contact, 'WhatsApp', on[0]!.ext_id); if ('why' in w) return w; const n = on.find(x => x.ext_id === (w as Way).ours); return n ? { w, n } : { why: 'Calls over WhatsApp are not turned on for this number' };
}

/* ---- Settings: wa__calling_call-settings ---- */
type Hours = Record<string, [string, string][]>; type Day = { date: string; from: string | null; to: string | null };
type Set_ = { hours: 'always' | 'open' | 'own'; own: Hours; days: Day[]; biz: boolean; callback: boolean; voice: { on: boolean; after: number; words: string; lang: string }; record: boolean; notice: string; bridge: boolean };
export const setsOf = (x: any): Set_ => ({ hours: x?.hours || 'always', own: x?.own || {}, days: x?.days || [], biz: x?.biz ?? !x?.hours, callback: x?.callback ?? true, voice: { on: false, after: 25, words: 'REGRET', lang: 'en', ...x?.voice }, record: !!x?.record, bridge: !!x?.bridge, notice: x?.notice || 'This call is recorded so that we can help you better. Is that all right?' });
const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'], WORDS = ['STANDARD', 'REGRET', 'BUSY'] as const, LANGS = ['en', 'de', 'es', 'es_ES', 'fr', 'hi', 'id', 'it', 'kn', 'nl', 'pt', 'te', 'vi'] as const, hm = (s: string) => s === '24:00' ? '2359' : s.replace(':', '');
const OPEN = `select coalesce(nullif(n.hours, '{}'), (select t.hours from targets t where t.account_id = n.account_id and t.hours <> '{}')) as hours from wa_numbers n where n.id = $1`;
/** What we ask Meta for. A closed day can only be said as one minute after midnight, because Meta knows opening times and nothing else. */
export function wanted(o: { calls: boolean; icon: boolean; s: Set_; open: Hours | null; zone: string; today: string }): object {
  if (!o.calls) return { calling: { status: 'DISABLED' } }; const h = o.s.hours === 'always' ? null : o.s.hours === 'open' ? o.open : o.s.own;
  const week = h && DAYS.flatMap((d, i) => (h[String(i + 1)] || []).map(([a, b]) => ({ day_of_week: d, open_time: hm(a), close_time: hm(b) }))); if (o.s.hours !== 'always' && !week?.length) fail(400, o.s.hours === 'open' ? 'No opening hours are set yet. Choose own hours, or calls at all times.' : 'Choose at least one open day', 'hours');
  if (h) for (const [i, l] of Object.entries(h)) { if (l.length > 2) fail(400, 'WhatsApp allows at most two times for each day', 'hours'); const s = [...l].sort((a, b) => a[0].localeCompare(b[0])); for (const [n, [a, b]] of s.entries()) if (hm(a) >= hm(b) || (n && s[n - 1]![1] > a)) fail(400, `The hours of day ${i} do not fit together`, 'hours') }
  const v = o.s.voice; return { calling: { status: 'ENABLED', call_icon_visibility: o.icon ? 'DEFAULT' : 'DISABLE_ALL', callback_permission_status: o.s.callback ? 'ENABLED' : 'DISABLED',
    call_hours: week ? { status: 'ENABLED', timezone_id: o.zone, weekly_operating_hours: week, holiday_schedule: o.s.days.filter(d => d.date >= o.today).slice(0, 20).map(d => ({ date: d.date, start_time: d.from ? hm(d.from) : '0000', end_time: d.to ? hm(d.to) : '0001' })) } : { status: 'DISABLED' },
    voicemail: v.on ? { status: 'ENABLED', triggers: ['REJECT', 'TIMEOUT'], audio: { default: { announcement_source: 'preset', announcement_preset: v.words, announcement_language: v.lang, timeout_seconds: v.after } } } : { status: 'DISABLED' } } };
}
/** What Meta says about a number, in our words. */
const real = (r: any) => { const c = r?.calling || {}; return { on: c.status === 'ENABLED', icon: c.call_icon_visibility !== 'DISABLE_ALL', callback: c.callback_permission_status === 'ENABLED', hours: c.call_hours?.status === 'ENABLED', week: c.call_hours?.weekly_operating_hours || [], days: c.call_hours?.holiday_schedule || [], voice: c.voicemail?.status === 'ENABLED', sip: c.sip?.status === 'ENABLED', limits: (c.restrictions?.restrictions_list || []).map((x: any) => ({ out: x.type === 'RESTRICTED_BUSINESS_INITIATED_CALLING', until: time(x.expiration) })) } };
async function look(scope: any, n: { id: string; ext_id: string }): Promise<{ state: any; error: string | null }> {
  try { const { token } = await tx(scope, q => waToken(q)), state = real(await graph(token, `${n.ext_id}/settings`, { ms: 12_000 })); await tx(scope, q => q.all('update wa_numbers set calls = $2, icon = $3, call_state = $4, call_seen = now() where id = $1', [n.id, state.on, state.icon, state])); return { state, error: null } }
  catch (e: any) { return { state: null, error: said(e) } }
}
const today = (zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());
/** The closed days of the business, together with the days typed here. Meta takes 20. What is typed here wins, because it can have special hours. */
const both = (s: Set_, shut: string[]): Set_ => s.biz ? { ...s, days: [...s.days, ...shut.filter(d => !s.days.some(x => x.date === d)).map(date => ({ date, from: null, to: null }))].sort((a, b) => a.date.localeCompare(b.date)) } : s;
/** What was sent, to see later whether something has changed. Without closed days it is the hours alone. */
const mark = (open: unknown, s: Set_, shut: string[]) => JSON.stringify(open ?? null) + (s.biz && s.hours !== 'always' && shut.length ? '|' + shut.join() : ''), shutIn = (q: Q, account: string) => closedDays(q, account, null, new Date(), 366);
async function push(scope: any, n: any, zone: string, o: { calls: boolean; icon: boolean; s: Set_ }) {
  const [open, { token }, shut] = await tx(scope, async q => [(await q.one(OPEN, [n.id]))?.hours as Hours | null, await waToken(q), await shutIn(q, n.account_id)] as const), doc = wanted({ ...o, s: both(o.s, shut), open, zone, today: today(zone) }); await graph(token, `${n.ext_id}/settings`, { json: doc, ms: 20_000 }); return doc;
}
/** Opening hours change without anybody opening these settings, so numbers that follow them are told again. */
export async function followHours() {
  for (const n of await tx({ scope: 'system' }, q => q.all(`select n.id, n.agency_id, n.account_id, n.ext_id, n.icon, n.call_set, a.timezone from wa_numbers n join accounts a on a.id = n.account_id where n.calls and (n.call_set->>'hours' = 'open' or n.call_set->>'hours' = 'own' and n.call_set->>'biz' = 'true')`))) {
    const scope = { scope: 'account', agency: n.agency_id, account: n.account_id } as const, s = setsOf(n.call_set), [open, shut] = await tx(scope, async q => [(await q.one(OPEN, [n.id]))?.hours, await shutIn(q, n.account_id)] as const), now = mark(open, s, shut); if ((s.hours === 'open' && !open) || now === n.call_set.sent) continue;
    try { await push(scope, n, n.timezone, { calls: true, icon: n.icon, s }); await tx(scope, q => q.all(`update wa_numbers set call_set = call_set || jsonb_build_object('sent', $2::text) where id = $1`, [n.id, now])) } catch (e: any) { if (!e.known && !e.status) console.error('call hours:', e.message) }
  }
}

export default async function (app: FastifyInstance) {
  /** One long question. Without call: which calls ring for me. With call: what became of the call in this browser, which also shows that the browser is still there. */
  app.get(K + '/wait', async r => {
    const c = await account(r), z = r.query as any, me = c.me.id; let left = false; r.raw.on('close', () => { left = true }); const stamp = String(z.stamp || ''), sign = (x: object) => sha(JSON.stringify(x)).toString('hex').slice(0, 20), out = <T extends object>(x: T) => ({ ...x, stamp: sign(x) });
    if (z.call) {
      const i = id(z.call), tab = tabOf(z.tab); return await until(c.account.id, stamp ? 9000 : 0, () => tx(c.scope, async q => { const x = await q.one(`update wa_calls set beat_at = now() where id = $1 and user_id = $2 and (tab = $3 or state = 'ended') returning state, shown, case when is_out then answer end as answer, why, ext_id is not null as known`, [i, me, tab]) || fail(404, 'This call is over'); return out(x) }), x => x.stamp !== stamp, () => left);
    }
    await sweep(at(c)); const up = await bridgeUp(); return await until(c.account.id, stamp ? 25_000 : 0, () => tx(c.scope, async q => {
      if (!await q.one('select 1 from wa_numbers where calls')) return out({ on: false, calls: [] as any[] });
      const l = await q.all(`select w.id, w.message_id as message, w.contact_id as contact, k.name, m.theirs, w.offer, n.name as line, n.phone as ours, $1 = any(w.seen) as seen, w.bridged and $2 as wv from wa_calls w join messages m on m.id = w.message_id join contacts k on k.id = w.contact_id left join wa_numbers n on n.ext_id = w.ours where w.state = 'ringing' and not w.is_out and $1 = any(w.ring) and not $1 = any(w.no) and w.at > now() - interval '75 seconds' and not coalesce(w.bridged and w.plan->>'after' = '0' and w.at > now() - interval '6 seconds', false) order by w.at`, [me, up]);
      const asked = up ? await q.all(`select l.id, w.id as call, w.message_id as message, w.contact_id as contact, k.name, m.theirs, n.name as line, n.phone as ours, true as wv, l.how, coalesce((select b.name from users b where b.id = l.by_id), '') as by from wv_legs l join wa_calls w on w.id = l.call_id join messages m on m.id = w.message_id join contacts k on k.id = w.contact_id left join wa_numbers n on n.ext_id = w.ours where l.user_id = $1 and l.state = 'ringing' and w.state = 'live' and l.at > now() - interval '40 seconds' order by l.at`, [me]) : [];
      if (l.some(x => !x.seen)) await q.all('update wa_calls set seen = seen || $1::uuid where id = any($2::uuid[]) and not $1 = any(seen)', [me, l.map(x => x.id)]); return out({ on: true, calls: [...l.map(({ seen: _, ...x }) => x), ...asked] as any[] });
    }), x => !x.on || x.stamp !== stamp, () => left);
  });
  const mine = async (q: Q, c: Acc, i: unknown, tab?: unknown) => await q.one('select * from wa_calls where id = $1 and user_id = $2 and ($3::text is null or tab = $3) for update', [id(i), c.me.id, tab === undefined ? null : tabOf(tab)]) || fail(404, 'This call is over');

  /** The first who answers gets the call. Meta is told in two steps, so that no word is lost: first the line, then the call. */
  app.post(K + '/:id/take', async r => {
    const c = await account(r), i = id((r.params as any).id), b = r.body as any, tab = tabOf(b?.tab), s = sdp(b.sdp), x = await tx(c.scope, async q => {
      const x = await q.one(`update wa_calls set state = 'taken', user_id = $2, tab = $3, answer = $4, bridged = false, beat_at = now() where id = $1 and state = 'ringing' and not is_out and $2 = any(ring) and at > now() - interval '75 seconds' returning *`, [i, c.me.id, tab, s]); if (x) { await q.all('update messages set user_id = $2 where id = $1', [x.message_id, c.me.id]); return x }
      const y = await q.one('select state from wa_calls where id = $1 and $2 = any(ring) and not is_out', [i, c.me.id]); return y ? fail(409, y.state === 'taken' || y.state === 'live' ? 'Somebody else took this call' : 'This call is over') : fail(404, 'Not found');
    });
    try { await doCall(at(c), x.ours, { call_id: x.ext_id, action: 'pre_accept', session: { sdp_type: 'answer', sdp: s } }) }
    catch (e: any) { await tx(c.scope, async q => { if (later(e)) { if (await q.one(`update wa_calls set state = 'ringing', user_id = null, tab = null, answer = null where id = $1 and state = 'taken' returning id`, [i])) await q.all('update messages set user_id = null where id = $1', [x.message_id]) } else await endCall(q, at(c), x, { why: said(e) }) }); return gone(e) }
    return { record: x.record && await tx(c.scope, async q => setsOf((await q.one('select call_set from wa_numbers where ext_id = $1', [x.ours]))?.call_set).notice) };
  });
  app.post(K + '/:id/live', async r => {
    const c = await account(r), x = await tx(c.scope, q => mine(q, c, (r.params as any).id, (r.body as any)?.tab)); if (x.state === 'live') return {}; if (x.state !== 'taken') fail(409, 'This call is over');
    try { await doCall(at(c), x.ours, { call_id: x.ext_id, action: 'accept', session: { sdp_type: 'answer', sdp: x.answer } }) } catch (e: any) { await hangUp(at(c), x); await tx(c.scope, q => endCall(q, at(c), x, { why: said(e) })); return gone(e) }
    await tx(c.scope, q => goLive(q, x)); return {};
  });
  /** Not me. The others still hear it; when everybody whose browser has shown it says no, the caller hears it too. */
  app.post(K + '/:id/no', async r => {
    const c = await account(r), x = await tx(c.scope, q => q.one(`update wa_calls set no = no || $2::uuid where id = $1 and state = 'ringing' and not is_out and $2 = any(ring) and not $2 = any(no) returning *, seen <@ no as all`, [id((r.params as any).id), c.me.id])); if (!x) return {};
    if (x.all && !(x.bridged && x.plan?.agent)) { await hangUp(at(c), x, 'reject'); await tx(c.scope, q => endCall(q, at(c), x)) } return {};
  });
  app.post(K + '/:id/end', async r => {
    const c = await account(r), x = await tx(c.scope, q => mine(q, c, (r.params as any).id)); if (x.state === 'ended') return {}; await hangUp(at(c), x); await tx(c.scope, async q => { const y = await mine(q, c, x.id); await endCall(q, at(c), y, {}) }); return {};
  });

  app.get(K + '/can', async r => {
    const c = await account(r), i = id((r.query as any).contact), x = await tx(c.scope, async q => { const k = await oneContact(q, c, i), w = await wayFor(q, i, (r.query as any).number), t = await q.all(`select id, name from wa_templates where status = 'APPROVED' and exists (select 1 from jsonb_array_elements(parts) p where lower(p->>'type') = 'call_permission_request') order by name`); return { k, w, t } });
    const base = { name: x.k.name, templates: x.t }; if ('why' in x.w) return { ...base, on: false, why: x.w.why }; const { w, n } = x.w; await limit('wa-can:' + c.account.id, 200, 5);
    return { ...base, on: true, number: n.ext_id, line: n.phone, free: freeNow(w), wv: setsOf(n.call_set).bridge && await bridgeUp(true), ...await mayCall(c.scope, w) };
  });
  app.post(K + '/ask', async r => {
    const c = await account(r), b = r.body as any, i = id(b?.contact_id), body = maybe(b.body, 'body', 1024), x = await tx(c.scope, async q => { await oneContact(q, c, i); const h = (await stopped(q, c.account.id) || await barred(q, c.account.id, 'meta')); if (h) fail(403, h); return await wayFor(q, i, b.number_id) }); if ('why' in x) return fail(409, x.why); await limit('wa-ask:' + c.account.id, 60, 10);
    const m = await mayCall(c.scope, x.w); if (m.state === 'always') fail(409, SAY_ALWAYS); if (!m.ask) fail(409, 'WhatsApp does not allow another request for a call yet'); if (!b.template && !body) fail(400, 'Write a message first', 'body');
    return await tx(c.scope, async q => { const o = { contact: i, ours: x.w.ours, user: c.me.id }, s = isId(b.template) ? await queueTemplate(q, at(c), { ...o, template: b.template }) : await queueNet(q, at(c), { ...o, net: 'WhatsApp', body: body!, extra: { ask: 'call' } as any }); if ('why' in s) return fail(409, s.why); await q.all('update net_people set call_asked = now() where contact_id = $1 and ours = $2', [i, x.w.ours]); return { id: s.id } });
  });

  /** Our own call. The browser has made its description; Meta answers with an ID and tells the rest as news. */
  app.post(K, async r => {
    const c = await account(r), b = r.body as any, i = id(b?.contact_id), own = sdp(b.sdp), tab = tabOf(b.tab); await limit('wa-call:' + c.account.id, 60, 5); if (b.wv) await tx(c.scope, q => oneContact(q, c, i));
    const br = b.wv ? await bridge('offer', { at: at(c), user: c.me.id, tab, sdp: own }) : null, s = br ? sdp(br.sdp) : own, drop = <T>(v: T) => { if (br) void bridge('drop', { room: br.room }).catch(() => {}); return v };
    const x = await tx(c.scope, async q => {
      const held = (await stopped(q, c.account.id) || await barred(q, c.account.id, 'meta')); if (held) fail(403, held); if ((await q.one(`select rp_over($1, 'calls') as x`, [c.account.id]))!.x) fail(402, 'The limit for call minutes of this month is reached'); const k = await oneContact(q, c, i); if (k.deleted_at) fail(409, 'This contact was deleted'); if (k.no_calls && !b.anyway) return { ask: k.name as string };
      const g = await wayFor(q, i, b.number_id); if ('why' in g) return fail(409, g.why); const { w, n } = g, record = setsOf(n.call_set).record;
      const m = (await q.one(`insert into messages (agency_id, account_id, contact_id, channel, is_out, status, ours, theirs, user_id, extra) values ($1, $2, $3, 'Call', true, 'Ringing', $4, $5, $6, $7) returning id`, [c.agency.id, c.account.id, i, n.phone, w.phone, c.me.id, { via: 'WhatsApp', ours: w.ours, user: w.theirs }]))!.id as string;
      const l = (await q.one(`insert into wa_calls (agency_id, account_id, message_id, contact_id, ours, is_out, state, user_id, tab, beat_at, record, bridged) values ($1, $2, $3, $4, $5, true, 'ringing', $6, $7, now(), $8, $9) returning id`, [c.agency.id, c.account.id, m, i, w.ours, c.me.id, tab, record, !!br]))!.id as string; await touch(q, at(c), i, { channel: 'Call', text: 'Outgoing call', out: true }); return { k, w, m, l, record: record && setsOf(n.call_set).notice };
    }).catch(e => { drop(0); throw e }); if ('ask' in x) return drop({ ask: true, name: x.ask });
    let ext = ''; try { const a = await doCall(at(c), x.w.ours, { ...whoTo(x.w), action: 'connect', session: { sdp_type: 'offer', sdp: s }, biz_opaque_callback_data: x.l }); ext = String(a?.calls?.[0]?.id || ''); if (!ext) throw new Error('WhatsApp did not answer in time') }
    catch (e: any) { await tx(c.scope, async q => { const y = await q.one('select * from wa_calls where id = $1 for update', [x.l]); await endCall(q, at(c), y, { why: said(e), status: 'Failed' }); if (e.code === 138006 && x.w.id) await q.all('update net_people set call_until = null where id = $1', [x.w.id]) }); return drop(gone(e)) }
    // News about this call may have come first. What it said is taken over.
    const over = await tx(c.scope, async q => {
      await alone(q, at(c), ext); const early = await q.one('delete from wa_calls where ext_id = $1 and id <> $2 returning *', [ext, x.l]), y = (await q.one('update wa_calls set ext_id = $2, answer = coalesce(answer, $3), shown = shown or $4 where id = $1 returning *', [x.l, ext, early?.answer || null, !!early?.shown]))!; if (early?.state === 'live') await goLive(q, y, early.live_at); if (early?.state === 'ended') await endCall(q, at(c), { ...y, live_at: early.live_at }, { why: early.why }); return y.state === 'ended';
    }); if (over) await hangUp(at(c), { ours: x.w.ours, ext_id: ext }); const leg = br ? (await bridge('bind', { room: br.room, call: x.l })).leg : undefined; return { ...(br ? { answer: br.answer, leg } : {}), id: x.l, message: x.m, contact: { id: x.k.id, name: x.k.name }, to: x.w.phone || '', record: x.record };
  });

  /* Recordings: the browser mixes both sides and sends pieces while the call runs, so little is lost when it is closed. */
  await app.register(async one => {
    one.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 400_000 }, (_r, b, done) => done(null, b));
    one.put(K + '/:id/sound/:key', async r => {
      const c = await account(r), z = r.query as any, key = tabOf((r.params as any).key), n = Math.floor(Number(z.n)), type = oneOf(String(z.type || '').split(';')[0], ['audio/webm', 'audio/ogg', 'audio/mp4'] as const, 'type'), data = Buffer.isBuffer(r.body) && r.body.length ? r.body : fail(400, 'This request is not complete'); if (!(n >= 0 && n < 5000)) fail(400, 'This request is not complete');
      return await tx(c.scope, async q => {
        const x = await mine(q, c, (r.params as any).id); if (!x.record) fail(403, 'Recording is turned off for this number'); if (x.state === 'ended' ? +x.ended_at < Date.now() - 180_000 : x.state !== 'live') fail(409, 'This call is over');
        const s = await q.one('select id, data is not null as done, (select coalesce(sum(length(p.data)), 0) from wa_sound_parts p where p.sound_id = s.id)::float8 as size from wa_sounds s where message_id = $1 and key = $2', [x.message_id, key]) || await q.one('insert into wa_sounds (agency_id, account_id, message_id, key, type) values ($1, $2, $3, $4, $5) returning id, false as done, 0 as size', [c.agency.id, c.account.id, x.message_id, key, type]); if (s.done) fail(409, 'This recording is finished'); if (s.size > 100e6) fail(413, 'This file is too large');
        await q.all('insert into wa_sound_parts (sound_id, agency_id, account_id, n, data) values ($1, $2, $3, $4, $5) on conflict (sound_id, n) do nothing', [s.id, c.agency.id, c.account.id, n, data]); await q.all('update wa_sounds set beat_at = now() where id = $1', [s.id]); return {};
      });
    });
  });
  app.post(K + '/:id/sound/:key/end', async r => { const c = await account(r), key = tabOf((r.params as any).key); await tx(c.scope, async q => { const x = await mine(q, c, (r.params as any).id), s = await q.one('select id, at from wa_sounds where message_id = $1 and key = $2 and data is null', [x.message_id, key]); if (s) await join(q, s.id, Math.min(Number((r.body as any)?.seconds) || 0, (Date.now() - +s.at) / 1000 + 30)) }); return {} });

  app.get(K + '/settings', async r => {
    const c = await account(r, 'admin'), d = await tx(c.scope, async q => ({ linked: !!await q.one(`select 1 from channels where kind = 'whatsapp'`), people: await q.all(PEOPLE), l: await q.all(`select n.id, n.ext_id, n.phone, n.name, n.tier, n.calls, n.icon, n.ring, n.missed_text, n.call_set, n.call_state, coalesce(nullif(n.hours, '{}'), (select t.hours from targets t where t.account_id = n.account_id and t.hours <> '{}')) is not null as has_open from wa_numbers n order by n.is_main desc, n.created_at`) })); await limit('wa-set:' + c.account.id, 120, 5);
    return { bridge: { has: hasBridge(), up: await bridgeUp() }, linked: d.linked, people: d.people, timezone: c.account.timezone, langs: LANGS, numbers: await Promise.all(d.l.map(async ({ call_set, call_state, ...n }) => { const s = await look(c.scope, n); return { ...n, calls: s.state?.on ?? n.calls, icon: s.state?.icon ?? n.icon, ...setsOf(call_set), state: s.state, error: s.error, trouble: call_state?.error || null } })) };
  });
  app.put(K + '/settings/:id', async r => {
    const c = await account(r, 'admin'), i = id((r.params as any).id), b = (r.body || {}) as any, n = await tx(c.scope, q => q.one('select * from wa_numbers where id = $1', [i])) || fail(404, 'Not found'), clock = (v: unknown) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(v) ? v : fail(400, 'Enter a time like 09:00', 'hours');
    const own: Hours = {}; for (const [k, l] of Object.entries(b.own || {})) if (/^[1-7]$/.test(k) && Array.isArray(l) && l.length) own[k] = (l as any[]).map(x => [clock(x?.[0]), x?.[1] === '00:00' ? '24:00' : clock(x?.[1])]);
    const closed: Day[] = String(b.days || '').split('\n').map(x => x.trim()).filter(Boolean).map(x => { const m = /^(\d{4}-\d\d-\d\d)(?:\s+(\d\d:\d\d)\s*(?:-|–|to)\s*(\d\d:\d\d))?$/.exec(x); if (!m || isNaN(Date.parse(m[1]!)) || (m[2] && clock(m[2]) >= clock(m[3]))) return fail(400, 'Write each day like 2027-12-25, or 2027-12-24 09:00-12:00 for special hours', 'days'); return { date: m[1]!, from: m[2] || null, to: m[3] || null } }).filter(d => d.date >= today(c.account.timezone)); if (closed.length > 20) fail(400, 'WhatsApp allows at most 20 special days', 'days');
    const s: Set_ = { hours: oneOf(b.hours || 'always', ['always', 'open', 'own'] as const, 'hours'), own, days: closed, biz: !!b.biz, callback: !!b.callback, voice: { on: !!b.voice, after: Math.min(30, Math.max(5, Math.round(Number(b.after)) || 25)), words: oneOf(b.words || 'REGRET', WORDS, 'words'), lang: oneOf(b.lang || 'en', LANGS, 'lang') }, record: !!b.record, bridge: !!b.bridge, notice: maybe(b.notice, 'notice', 500) || '' }; if (s.record && !s.notice) fail(400, 'Write what your team says before a call is recorded. In many countries that is the law.', 'notice');
    const o = { calls: !!b.calls, icon: !!b.icon, s }, missed = maybe(b.missed_text, 'missed_text', 1000), ring = (await tx(c.scope, q => q.all('select distinct user_id from memberships where user_id = any($1::uuid[])', [(Array.isArray(b.ring) ? b.ring : []).filter(isId)]))).map(x => x.user_id); if (ring.length > RING) fail(400, `At most ${RING} people can be rung at the same time`, 'ring'); await limit('wa-set:' + c.account.id, 120, 5); await push(c.scope, n, c.account.timezone, o).catch(e => { if (e?.constructor?.name === 'Fail') throw e; return gone(e) });
    await tx(c.scope, async q => { const open = (await q.one(OPEN, [i]))?.hours, sent = mark(open, s, await shutIn(q, c.account.id)); await q.all(`update wa_numbers set calls = $2, icon = $3, ring = $4, missed_text = $5, call_set = $6 where id = $1`, [i, o.calls, o.icon, ring, missed, { ...s, sent }]); await audit(q, r, c.me, o.calls ? 'Changed calls over WhatsApp' : 'Turned off calls over WhatsApp', n.phone, at(c)) });
    return (await look(c.scope, n));
  });
}
const SAY_ALWAYS = 'This person has already allowed calls for good';
