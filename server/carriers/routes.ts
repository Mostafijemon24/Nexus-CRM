// Choosing a phone company: its keys, its numbers, and which one is in use.
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { connection, service } from '../connections.ts';
import { seal } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { account, agency, audit, fail, id, isId, limit } from '../http.ts';
import { nextPhone } from '../routes/channels.ts';
import { ways } from '../routes/inbox.ts';
import { OutError } from '../out.ts';
import { channel, noCall, secret, type Channel } from '../talk.ts';
import { TwilioError } from '../twilio.ts';
import { ABLE, broken, COMPANIES, NAMES, phone, type Company, type Num, type Phone } from './base.ts';

type Acc = Awaited<ReturnType<typeof account>>;
const K = '/api/accounts/:acc/channels/phones', at = (c: Acc) => ({ agency: c.agency.id, account: c.account.id }), SYS = { scope: 'system' } as const;
const said = async <T>(f: () => Promise<T>): Promise<T> => { try { return await f() } catch (e) { if (e instanceof TwilioError) return fail(400, e.message); throw e } };
const quiet = (x: Promise<unknown>) => x.catch(e => console.error('phone company:', e.message));
const of = (r: any): Company => { const k = String(r.params.co); return (Object.hasOwn(COMPANIES, k) && COMPANIES[k]) || fail(404, 'Not found') };
const row = (q: Q, co: string) => q.one<Channel>(`select * from channels where company = $1 and (kind = 'twilio' or kind like 'phone-%')`, [co]);
/** Reads the keys from the form. Those that were left empty stay as they are. */
const keysFrom = (co: Company, b: any, old: Record<string, string> | null) => Object.fromEntries(co.keys.map(([k, name]) => { const v = String(b?.[k] ?? '').trim(); if (v.length > 6000) fail(400, 'This is too long', k); return [k, v || old?.[k] || fail(400, `Enter: ${name}`, k)] })) as Record<string, string>;

export async function carrierRoutes(app: FastifyInstance) {
  /** All companies, what each can do, and what is connected. */
  app.get(K, async r => {
    const c = await account(r, 'admin'); return await tx(c.scope, async q => {
      const l = await q.all<Channel & { n: number }>(`select c.*, (select count(*) from numbers n where n.channel_id = c.id)::int as n from channels c where kind = 'twilio' or kind like 'phone-%'`), used = new Set((await tx(SYS, q => q.all(`select kind from connections where agency_id = $1 and account_id is null and kind = any($2)`, [c.agency.id, Object.keys(COMPANIES).map(k => k + '-main')]))).map(x => x.kind));
      const mine = (k: string) => { const x = l.find(y => y.company === k); return x ? { name: x.config.name, account: x.config.sid, dial: x.config.dial, error: x.error, numbers: x.n, now: x.kind === 'twilio', shared: !!x.config.shared, since: x.created_at } : null };
      return { able: ABLE, top: c.top, list: [{ key: 'twilio', name: 'Twilio', keys: [], links: { start: 'https://www.twilio.com/console', keys: '', numbers: '', a2p: '' }, can: Object.fromEntries(Object.keys(ABLE).map(k => [k, true])), speaks: null, mine: mine('twilio'), agency: false },
        ...Object.values(COMPANIES).map(co => ({ key: co!.key, name: co!.name, keys: co!.keys, links: co!.links, can: co!.can, tips: co!.tips || [], speaks: co!.speaks, hears: co!.hears, mine: mine(co!.key), agency: c.top && used.has(co!.key + '-main') }))] };
    });
  });
  /** Connects a company, or changes its keys. The keys are tried first. */
  app.put(K + '/:co', async r => {
    const c = await account(r, 'admin'), co = of(r), b = r.body as any, dial = String(b?.dial || '').replace(/\D/g, ''); if (!/^[1-9]\d{0,3}$/.test(dial)) fail(400, 'Enter the country code of your numbers, for example 1 or 880', 'dial'); await limit('twilio:' + c.account.id, 20, 15);
    const { old, now } = await tx(c.scope, async q => ({ old: await row(q, co.key) || null, now: await channel(q, 'twilio') })); let s: Record<string, string>, shared = !!old?.config.shared;
    if (b.agency) { if (!c.top) fail(403, 'Only people of the agency can do this'); const m = await connection({ agency: c.agency.id }, co.key + '-main'); if (!m) return fail(409, `Connect ${co.name} for the agency first`); s = m.secret; shared = true }
    else { if (shared && !c.top) fail(403, 'Your agency takes care of this connection'); if (shared) shared = !co.keys.some(([k]) => String(b[k] || '').trim()); s = keysFrom(co, b, old ? secret(old) as any : null) }
    const x = await said(() => co.check(s, old?.config)); if (old && old.config.sid !== x.account) fail(409, `This login belongs to another account at ${co.name}. Disconnect the present one first, because its numbers belong to it.`, co.keys[0]![0]);
    const i = old?.id || randomUUID(), hook = old?.hook || `${co.key}-${randomBytes(24).toString('hex')}`, p: Phone = { co, at: at(c), channel: i, hook, name: c.account.name, account: x.account, x: old?.config || {}, s: old ? { ...secret(old), ...s } : s }, made = old ? null : await said(() => co.setup(p)), all = { ...p.s, ...made?.s };
    const conf = { ...old?.config, ...x.x, ...made?.x, sid: x.account, name: x.name, dial, app: made?.x.app || old?.config.app, payer: old?.config.payer || (shared ? 'agency' : undefined), shared: shared || undefined };
    try {
      await tx(c.scope, async q => {
        await q.all(`insert into channels (id, agency_id, account_id, kind, company, config, secret_enc, hook) values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (id) do update set config = excluded.config, secret_enc = excluded.secret_enc, error = null, checked_at = now()`, [i, c.agency.id, c.account.id, now && now.id !== i ? 'phone-' + co.key : 'twilio', co.key, conf, seal(JSON.stringify(all), 'channel:' + i), hook]);
        if (b.use && now && now.id !== i) await swap(q, co.key); await audit(q, r, c.me, old ? 'Changed the login of a phone company' : 'Connected a phone company', `${co.name}: ${x.name}`, at(c));
      });
    } catch (e) { if (made) await quiet(co.undo({ ...p, x: conf, s: all })); throw e } return { balance: x.balance };
  });
  /** The company for new texts and calls. Numbers of the others stay, and answers still go out from the number that was written to. */
  const swap = async (q: Q, co: string) => { const n = await row(q, co) || fail(404, 'Connect this company first'); if (n.kind === 'twilio') return; await q.all(`update channels set kind = 'phone-' || company where kind = 'twilio'`); await q.all(`update channels set kind = 'twilio' where id = $1`, [n.id]); const m = await q.one('select id from numbers where channel_id = $1 order by is_main desc, created_at limit 1', [n.id]); if (m) { await q.all('update numbers set is_main = false where id <> $1', [m.id]); await q.all('update numbers set is_main = true where id = $1', [m.id]) } };
  app.post(K + '/:co/use', async r => { const c = await account(r, 'admin'), k = String((r.params as any).co); if (!Object.hasOwn(NAMES, k)) fail(404, 'Not found'); await tx(c.scope, async q => { await q.all('select pg_advisory_xact_lock(hashtext($1))', ['phones:' + c.account.id]); await swap(q, k); await audit(q, r, c.me, 'Changed the phone company in use', NAMES[k], at(c)) }); return {} });
  app.delete(K + '/:co', async r => {
    const c = await account(r, 'admin'), co = of(r), x = await tx(c.scope, async q => { const t = await row(q, co.key); if (!t) return fail(404, 'Not found'); if (t.config.shared && !c.top) fail(403, 'Your agency takes care of this connection'); const n = await q.all('select sid, before from numbers where channel_id = $1', [t.id]); await q.all('delete from channels where id = $1', [t.id]); await nextPhone(q); await audit(q, r, c.me, 'Disconnected a phone company', co.name, at(c)); return { p: phone(t), n } });
    for (const n of x.n) await quiet(co.give(x.p, n.sid, n.before)); await quiet(co.undo(x.p)); return {};
  });

  /* Numbers */
  const mine = async (r: any, change = false) => { const c = await account(r, 'admin'), co = of(r), t = await tx(c.scope, q => row(q, co.key)) || fail(409, `Connect ${co.name} first`); if (t.config.shared && change && !c.top) fail(403, 'Your agency takes care of the numbers. Ask them for a new one.'); return { c, co, t, p: phone(t) } };
  /** Numbers of one login can be spread over several clients of an agency. Each one belongs to one client only. */
  const taken = async (c: Acc) => new Set((await tx(SYS, q => q.all('select phone from numbers where agency_id = $1', [c.agency.id]))).map(x => x.phone as string));
  app.get(K + '/:co/numbers', async r => { const { c, co, t, p } = await mine(r); if (t.config.shared && !c.top) return []; const have = await taken(c); return (await said(() => co.numbers(p))).filter(n => !have.has(n.phone)) });
  const add = async (r: any, c: Acc, co: Company, p: Phone, n: Num) => {
    if (!n.sms && !n.voice) fail(409, 'This number can neither send texts nor make calls', 'sid'); if (n.no) fail(409, n.no, 'sid'); let i = '';
    await tx(c.scope, async q => { if (await q.one('select 1 from numbers where phone = $1', [n.phone])) fail(409, 'This number is here already', 'sid'); const first = !(await q.one('select 1 from numbers where is_main')); i = (await q.one('insert into numbers (agency_id, account_id, channel_id, sid, phone, label, sms, voice, mms, is_main, before) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id', [c.agency.id, c.account.id, p.channel, n.sid, n.phone, String(n.name || n.phone).slice(0, 60), n.sms, n.voice, n.mms, first, {}]))!.id; await audit(q, r, c.me, 'Added a phone number', n.phone, at(c)) });
    try { const before = await said(() => co.take(p, n)); await tx(c.scope, q => q.all('update numbers set before = $2 where id = $1', [i, before || {}])) } catch (e) { await tx(c.scope, q => q.all('delete from numbers where id = $1', [i])); throw e } return { id: i };
  };
  app.post(K + '/:co/numbers', async r => { const { c, co, p } = await mine(r, true), sid = String((r.body as any)?.sid || ''), have = await taken(c), n = (await said(() => co.numbers(p))).find(x => x.sid === sid); if (!n) return fail(400, 'Choose a number', 'sid'); if (have.has(n.phone)) fail(409, 'This number is used by another account', 'sid'); return await add(r, c, co, p, n) });
  app.get(K + '/:co/search', async r => {
    const { c, co, p } = await mine(r, true), z = r.query as any, country = String(z.country || '').toUpperCase(); if (!/^[A-Z]{2}$/.test(country)) fail(400, 'Choose a country', 'country'); await limit('numbers:' + c.account.id, 60, 10); const d = (v: unknown) => String(v || '').replace(/\D/g, '').slice(0, 12); return await said(() => co.search(p, { country, area: d(z.area), like: d(z.like), sms: z.sms !== 'false', voice: z.voice !== 'false' }));
  });
  /** Buying costs money, so the price that was shown comes back with the order, and nothing is ordered twice. */
  app.post(K + '/:co/buy', async r => {
    const { c, co, p } = await mine(r, true), b = r.body as any, tel = String(b?.phone || ''), country = String(b?.country || '').toUpperCase(); if (!/^\+?\d{6,15}$/.test(tel) || !/^[A-Z]{2}$/.test(country)) fail(400, 'Choose a number', 'phone'); if (b.agree !== true) fail(400, `Confirm that ${co.name} may charge you for this number`, 'agree'); await limit('buy:' + c.account.id, 10, 60);
    const x = await said(() => co.buy(p, { phone: tel, country, id: String(b.id || tel) })); await tx(c.scope, q => audit(q, r, c.me, 'Bought a phone number', `${co.name}: ${tel}`, at(c)));
    const n = (await quiet(co.numbers(p)) as Num[] | undefined)?.find(n => n.phone.replace(/\D/g, '') === tel.replace(/\D/g, '')); if (!n || n.no) return { wait: true }; return await add(r, c, co, p, n);
  });
  /** Gives a number back to the company for good. */
  app.post(K + '/:co/release/:id', async r => {
    const { c, co, p } = await mine(r, true), i = id((r.params as any).id), n = await tx(c.scope, q => q.one('select id, sid, phone from numbers where id = $1 and channel_id = $2', [i, p.channel])) || fail(404, 'Not found'); if (String((r.body as any)?.phone || '').replace(/\D/g, '') !== n.phone.replace(/\D/g, '')) fail(400, 'Type the number to confirm', 'phone');
    await said(() => co.release(p, n.sid)); await tx(c.scope, async q => { await q.all('delete from numbers where id = $1', [i]); await nextPhone(q); await audit(q, r, c.me, 'Gave a phone number back', `${co.name}: ${n.phone}`, at(c)) }); return {};
  });
  /** How far the registration for texts in the USA is. */
  app.get(K + '/:co/a2p', async r => { const { co, p } = await mine(r); if (!co.a2p) return { why: co.can.a2p }; await limit('a2p:' + p.at.account, 20, 10); return await said(() => co.a2p!(p)) });

  /* The phone in the browser */
  const C = '/api/accounts/:acc/calls/other';
  /** Passes for every connected company besides Twilio that has numbers for calls. */
  app.get(C, async r => {
    const c = await account(r), l = await tx(c.scope, async q => ({ w: await ways(q), l: await q.all<Channel>(`select * from channels c where c.company <> 'twilio' and (kind = 'twilio' or kind like 'phone-%') and exists (select 1 from numbers n where n.channel_id = c.id and n.voice) order by created_at`), no: await channel(q, 'twilio').then(t => t ? noCall(q, c.account.id, t) : null) })); await limit('pass:' + c.me.id, 120, 60);
    return { ways: l.w, list: (await Promise.all(l.l.map(async t => { const p = phone(t); if (p.co.can.calls !== true) return null; try { return { company: p.co.key, no: Object.fromEntries(Object.entries(p.co.can).filter(([, v]) => v !== true)), ...await p.co.pass(p, { id: c.me.id, name: c.me.name }) } } catch (e) { if (e instanceof TwilioError && (e.status === 401 || e.status === 403)) await broken(p, e.message); return { company: p.co.key, error: (e as Error).message } } }))).filter(Boolean) };
  });
  /** Right before the browser starts a call that was written down: which phone it is for. */
  app.post(C + '/start', async r => {
    const c = await account(r), b = r.body as any; await limit('start:' + c.me.id, 60, 5); return await tx(c.scope, async q => {
      let co: Channel | undefined, to: string, from: string, data: Record<string, string>;
      if (isId(b?.round)) { if (!await q.one('select 1 from dial_rounds where id = $1 and user_id = $2 and not ended', [b.round, c.me.id])) return fail(404, 'Not found'); const x = await q.one('select m.ours, m.theirs from dial_calls d join messages m on m.id = d.message_id where d.round = $1 order by d.at limit 1', [b.round]) || fail(404, 'Not found'); from = x.ours; to = x.ours; data = { round: b.round } }
      else { const m = await q.one(`select ours, theirs from messages where id = $1 and user_id = $2 and channel = 'Call' and is_out and status = 'Ringing' and at > now() - interval '3 minutes'`, [id(b?.m), c.me.id]) || fail(404, 'Not found'); from = m.ours; to = m.theirs; data = { m: b.m } }
      co = await q.one<Channel>('select c.* from channels c join numbers n on n.channel_id = c.id where n.phone = $1', [from]); if (!co || co.company === 'twilio') return fail(409, 'This number belongs to another phone company'); await q.all('update ca_calls set used = true where user_id = $1 and channel_id = $2 and is_out and not used', [c.me.id, co.id]);
      const x = await q.one('insert into ca_calls (agency_id, account_id, channel_id, user_id, is_out, phone, data) values ($1, $2, $3, $4, true, $5, $6) returning id', [c.agency.id, c.account.id, co.id, c.me.id, to, data]); return { id: x!.id, to, from, company: co.company };
    });
  });
  /** The browser rings: who is it? */
  app.get(C + '/ring', async r => { const c = await account(r); return await tx(c.scope, async q => await q.one(`select phone as "from", data from ca_calls where user_id = $1 and not is_out and at > now() - interval '70 seconds' order by at desc limit 1`, [c.me.id]) || { from: '', data: {} }) });

  /* The agency: one login for several clients, and what every client uses */
  app.get('/api/agency/phone/companies', async r => {
    const c = await agency(r); return await tx(SYS, async q => ({ list: Object.values(COMPANIES).map(co => ({ key: co!.key, name: co!.name, links: co!.links })), main: await q.all(`select id, kind, label, error from connections where agency_id = $1 and account_id is null and kind = any($2)`, [c.agency.id, Object.keys(COMPANIES).map(k => k + '-main')]),
      rows: await q.all(`select a.id, a.name, coalesce((select json_agg(json_build_object('company', c.company, 'now', c.kind = 'twilio', 'error', c.error, 'shared', c.config->'shared', 'numbers', (select count(*) from numbers n where n.channel_id = c.id)) order by c.kind <> 'twilio', c.company) from channels c where c.account_id = a.id and (c.kind = 'twilio' or c.kind like 'phone-%')), '[]') as phones from accounts a where a.agency_id = $1 order by lower(a.name) limit 500`, [c.agency.id]) }));
  });
}
/** The login of the agency for each company, with the same keys. */
export function agencyServices() { for (const co of Object.values(COMPANIES)) service(co!.key + '-main', { name: `${co!.name} of the agency`, about: `One ${co!.name} login for several clients. Each client gets its own numbers from it, and you pay the bill.`, icon: 'phone', level: 'agency', keys: co!.keys.map(([k, n, , h]) => [k, n, true, h]), check: async (u: any) => { try { return { label: (await co!.check(u.secret, {})).name } } catch (e) { throw e instanceof TwilioError ? new OutError(e.message, e.status) : e } } } as any) }
