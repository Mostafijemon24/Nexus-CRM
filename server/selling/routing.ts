// Lead routing: rules, whose turn it is, and passing on when nobody answers. The choice itself is made in the database (route_contact), so that two contacts at the same moment never get the same turn.
import type { FastifyInstance } from 'fastify';
import { at, crud } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, id, isId, maybe, text } from '../http.ts';
import { notify } from '../notify.ts';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/, TEAM = `select distinct u.id, u.name from users u join memberships m on m.user_id = u.id where m.account_id = app_account() order by u.name`;
const people = async (q: Q, v: unknown) => (await q.all('select distinct user_id from memberships where account_id = app_account() and user_id = any($1::uuid[])', [(Array.isArray(v) ? v : [v]).filter(isId)])).map(x => x.user_id as string);
const settings = async (q: Q) => (await q.one('select is_on, pass_min, skip_away from route_settings')) || { is_on: false, pass_min: null, skip_away: true };
export async function routing(app: FastifyInstance) {
  const B = '/api/accounts/:acc/lead-routing', enter = async (r: any, need: 'any' | 'admin' = 'any') => { const c = await account(r, need); if (c.onlyMine) fail(403, 'You do not have access to this'); return c };
  app.get(B, async r => { const c = await enter(r); return await tx(c.scope, async q => ({
    ...await settings(q), people: await q.all(`select t.id, t.name, coalesce(p.is_on, true) as is_on, coalesce(p.weight, 1) as weight, p.day_max, coalesce(p.hours, '{}') as hours, case when p.away_until > now() then to_char(p.away_until at time zone $1, 'YYYY-MM-DD') end as away, (select count(*)::int from route_log l where l.user_id = t.id and l.at > now() - interval '30 days') as got from (${TEAM}) t left join route_people p on p.user_id = t.id order by t.name`, [c.account.timezone]),
    rules: await q.all('select id, field, is_not, answer, people from route_rules order by position, created_at'), fields: await q.all('select key, label, type, options from custom_fields order by position'), tags: (await q.all('select distinct unnest(tags) as t from contacts where deleted_at is null order by 1 limit 300')).map(x => x.t), sources: (await q.all('select source as s from contacts where source is not null and deleted_at is null group by 1 order by count(*) desc limit 100')).map(x => x.s),
    waiting: (await q.one(`select count(*)::int n from route_log where status = 'Waiting'`))!.n })) });
  app.get(B + '/log', async r => { const c = await enter(r), off = Math.max(0, Math.floor(Number((r.query as any).offset)) || 0); return await tx(c.scope, async q => ({ total: (await q.one('select count(*)::int n from route_log'))!.n, rows: await q.all(`select l.id, l.contact_id, k.name as contact, u.name as who, l.rule, l.why, l.field, l.answer, l.tries, l.status, l.at, l.due_at, l.answered_at from route_log l left join contacts k on k.id = l.contact_id left join users u on u.id = l.user_id order by l.at desc, l.id limit 50 offset ${off}`) })) });
  app.put(B, async r => {
    const c = await enter(r, 'admin'), b = r.body as any; await tx(c.scope, async q => {
      const o = await settings(q), n = b.pass_min === undefined ? o.pass_min : b.pass_min === '' || b.pass_min == null ? null : Number(b.pass_min); if (n !== null && !(Number.isInteger(n) && n >= 1 && n <= 10080)) fail(400, 'Choose after how long', 'pass_min');
      await q.all('insert into route_settings (agency_id, account_id, is_on, pass_min, skip_away) values ($1, $2, $3, $4, $5) on conflict (account_id) do update set is_on = excluded.is_on, pass_min = excluded.pass_min, skip_away = excluded.skip_away', [c.agency.id, c.account.id, b.is_on === undefined ? o.is_on : !!b.is_on, n, b.skip_away === undefined ? o.skip_away : !!b.skip_away]); await audit(q, r, c.me, 'Changed lead routing', '', at(c));
    }); return {};
  });
  app.put(B + '/people/:id', async r => {
    const c = await enter(r, 'admin'), b = r.body as any, i = id((r.params as any).id); await tx(c.scope, async q => {
      if (!(await people(q, i)).length) fail(404, 'Not found'); const w = Number(b.weight ?? 1), d = b.day_max === '' || b.day_max == null ? null : Number(b.day_max); if (!(Number.isInteger(w) && w >= 1 && w <= 10)) fail(400, 'Choose a share between 1 and 10', 'weight'); if (d !== null && !(Number.isInteger(d) && d >= 1 && d <= 1000)) fail(400, 'Enter a number, or leave it empty', 'day_max');
      const hours: Record<string, [string, string][]> = {}; for (let k = 1; k <= 7; k++) { const l = (Array.isArray(b.hours?.[k]) ? b.hours[k] : []).slice(0, 6).map((x: any) => { const e = x?.[1] === '00:00' ? '24:00' : x?.[1]; if (!TIME.test(String(x?.[0])) || !(TIME.test(String(e)) || e === '24:00') || e <= x[0]) fail(400, 'Working hours must end after they start', 'hours'); return [x[0], e] }); if (l.length) hours[k] = l }
      const away = b.away ? /^\d{4}-\d\d-\d\d$/.test(b.away) ? b.away : fail(400, 'Enter a full date', 'away') : null;
      await q.all(`insert into route_people (agency_id, account_id, user_id, is_on, weight, day_max, hours, away_until) values ($1, $2, $3, $4, $5, $6, $7, ($8::date + 1)::timestamp at time zone $9) on conflict (account_id, user_id) do update set is_on = excluded.is_on, weight = excluded.weight, day_max = excluded.day_max, hours = excluded.hours, away_until = excluded.away_until, credit = 0`, [c.agency.id, c.account.id, i, b.is_on !== false, w, d, JSON.stringify(hours), away, c.account.timezone]);
    }); return {};
  });
  crud(app, { path: 'lead-routing/rules', table: 'route_rules', what: 'a routing rule', need: 'admin', order: 'x.position, x.created_at', max: 100, read: async (b, q, _c, old) => {
    const f = String(b.field || ''); if (!['source', 'tag', 'area', 'email', 'company'].includes(f) && !(f.startsWith('custom:') && await q.one('select 1 from custom_fields where key = $1', [f.slice(7)]))) fail(400, 'Choose what to look at', 'field');
    const a = text(b.answer, 'an answer', 200, 1, 'answer'); if (f === 'area' && !/\d/.test(a)) fail(400, 'Enter how the phone number starts', 'answer'); const l = await people(q, b.people); if ((Array.isArray(b.people) ? b.people : [b.people]).filter(Boolean).length && !l.length) fail(400, 'Choose somebody from the team', 'people');
    return { field: f, is_not: !!b.is_not, answer: a, people: l, ...(old ? {} : { position: (await q.one('select coalesce(max(position), 0) + 1 as p from route_rules'))!.p }) };
  } });
  app.post(B + '/rules/:id/up', async r => { const c = await enter(r, 'admin'), i = id((r.params as any).id); await tx(c.scope, async q => { const l = await q.all('select id from route_rules order by position, created_at for update'), n = l.findIndex(x => x.id === i); if (n < 0) fail(404, 'Not found'); if (n) l.splice(n - 1, 0, l.splice(n, 1)[0]); for (const [k, x] of l.entries()) await q.all('update route_rules set position = $2 where id = $1', [x.id, k + 1]) }); return {} });
  app.post(B + '/try', async r => {
    const c = await enter(r), b = r.body as any; return await tx(c.scope, async q => {
      const v = b?.field ? { [String(b.field)]: b.answer } : b || {}, on = (k: string) => maybe(v[k], k, 200), own = Object.fromEntries(Object.keys(v).filter(k => k.startsWith('custom:') && v[k]).slice(0, 50).map(k => [k.slice(7), on(k)])), x = (await q.one('select t.*, u.name from route_try($1, $2, $3, $4, $5, $6) t left join users u on u.id = t.who', [on('source'), on('tag'), on('area'), on('email'), on('company'), own]))!; return { name: x.name || null, rule: x.rule, why: x.why };
    });
  });
}
/** Whoever had nobody free is tried again, and a lead that nobody answered goes to the next person. */
export async function passOn() {
  const l = await tx({ scope: 'system' }, q => q.all(`select l.id, l.agency_id, l.account_id, l.contact_id, l.user_id, l.status from route_log l join route_settings s on s.account_id = l.account_id and s.is_on where l.contact_id is not null and (l.status = 'Waiting' or l.status = 'Given' and l.due_at <= now()) order by l.at limit 200`));
  for (const x of l) await tx({ scope: 'account', agency: x.agency_id, account: x.account_id }, async q => {
    const a = { agency: x.agency_id, account: x.account_id }, k = await q.one('select owner_id, name from contacts where id = $1 and deleted_at is null', [x.contact_id]);
    if (x.status === 'Waiting') { if (!k || k.owner_id) return void await q.all(`delete from route_log where id = $1`, [x.id]); return void await q.all('select route_contact($1)', [x.contact_id]) }
    if (!await q.one(`select 1 from route_log where id = $1 and status = 'Given' and due_at <= now() for update skip locked`, [x.id])) return;
    if (!k || k.owner_id !== x.user_id) return void await q.all(`update route_log set status = 'Changed', due_at = null where id = $1`, [x.id]); // somebody else took it by hand
    const next = (await q.one('select route_contact($1, false) as who', [x.contact_id]))!.who;
    await q.all(`update route_log set status = $2, due_at = null where id = $1`, [x.id, next ? 'Passed on' : 'Nobody']);
    if (!next) await notify(q, a, { kind: 'lead', title: 'Nobody has answered this contact', text: k.name, go: 'contact/' + x.contact_id, contact: x.contact_id, to: (await q.all(`select user_id from memberships where role = 'admin' and account_id = $1`, [a.account])).map(m => m.user_id) });
  }).catch(e => console.error('lead routing:', e.message));
}
