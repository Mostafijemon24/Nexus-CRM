// Contacts that are in the list twice: finding them, putting two together, and taking that back.
import type { FastifyInstance } from 'fastify';
import { at, j } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, id, isId } from '../http.ts';
import { LINKS, type Place } from '../registry.ts';
import { setSettings, settingsOf, type Settings } from './settings.ts';

const PAIRS = `with k as materialized (select id, created_at, lower(email) as mail, case when length(regexp_replace(phone, '\\D', '', 'g')) >= 7 then right(regexp_replace(phone, '\\D', '', 'g'), 9) end as phone,
    lower(btrim(regexp_replace(name, '\\s+', ' ', 'g'))) as name, regexp_split_to_array(lower(btrim(regexp_replace(name, '[^[:alpha:]]+', ' ', 'g'))), ' ') as w from contacts where deleted_at is null and account_id = app_account()),
  n as (select id, created_at, name, w[1] as first, w[cardinality(w)] as last from k where cardinality(w) > 1),
  keys as (select id, created_at, 'email' as why, mail as v from k where $1 and mail is not null union all select id, created_at, 'phone', phone from k where $2 and phone is not null
    union all select id, created_at, 'name', 's ' || (select string_agg(x, ' ' order by x) from unnest(string_to_array(name, ' ')) x) from n where $3 union all select id, created_at, 'near', 'a ' || last || ' ' || left(first, 1) from n where $3 union all select id, created_at, 'near', 'b ' || first || ' ' || left(last, 1) from n where $3),
  g as (select *, row_number() over (partition by why, v order by created_at, id) as no, count(*) over (partition by why, v) as size from keys),
  p as (select a.id as a, b.id as b, a.why from g a join g b on a.why = b.why and a.v = b.v and a.no < b.no where a.size > 1 and (a.size <= 10 or a.no = 1)),
  z as (select p.a, p.b, case when why = 'near' then 'name' else why end as why from p where why <> 'near' or similarity((select name from k where id = p.a), (select name from k where id = p.b)) >= 0.6),
  o as (select least(a, b) as a, greatest(a, b) as b, array_agg(distinct why) as why from z group by 1, 2)
  select o.*, count(*) over ()::int as total from o where not exists (select 1 from not_same s where least(s.a_id, s.b_id) = o.a and greatest(s.a_id, s.b_id) = o.b)`;
export const pairs = (q: Q, t: Settings['twins'], o: { both?: boolean; offset?: number; limit?: number } = {}) => q.all(`${PAIRS} ${o.both ? `and why @> array['email', 'phone']` : ''} order by cardinality(why) desc, a, b limit ${o.limit || 20} offset ${o.offset || 0}`, [o.both || t.email, o.both || t.phone, !o.both && t.name]);

/* Every column of the database that points to a contact: what the database knows itself, and what the modules said. */
let REFS: { table: string; col: string; id: boolean }[] | null = null;
export async function refs(q: Q) {
  if (REFS) return REFS; const l = await q.all(`select c.conrelid::regclass::text as t, a.attname as col from pg_constraint c cross join lateral unnest(c.conkey, c.confkey) as u(own, far) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = u.own join pg_attribute f on f.attrelid = c.confrelid and f.attnum = u.far where c.contype = 'f' and c.confrelid = 'contacts'::regclass and f.attname = 'id' and c.conrelid <> 'contacts'::regclass`);
  for (const [t, cols] of Object.entries(LINKS)) for (const [col, k] of Object.entries(cols)) if (k.to === 'contacts' && t !== 'contacts' && !l.some(x => x.t === t && x.col === col)) l.push({ t, col });
  const has = new Set((await q.all(`select table_name t from information_schema.columns where table_schema = 'public' and column_name = 'id'`)).map(x => x.t)); return REFS = l.map(x => ({ table: x.t, col: x.col, id: has.has(x.t) })).sort((a, b) => (a.table + a.col).localeCompare(b.table + b.col));
}
const COLS = ['name', 'email', 'phone', 'company', 'source', 'owner_id'] as const, quiet = async <T>(q: Q, f: () => Promise<T>) => { const was = (await q.one(`select coalesce(current_setting('app.quiet', true), '') v`))!.v; await q.all(`select set_config('app.quiet', 'on', true)`); const x = await f(); await q.all(`select set_config('app.quiet', $1, true)`, [was]); return x };
const row = (q: Q, i: string) => q.one(`select c.*, to_jsonb(c) as whole from contacts c where id = $1 and deleted_at is null for update`, [i]);
/** Puts gone into keep. pick: fields that are taken from gone. Everything happens in this transaction, or nothing. */
export async function merge(q: Q, a: Place, keep: string, gone: string, o: { pick?: string[]; user?: { id: string; name: string } | null; auto?: boolean; r?: any } = {}) {
  if (keep === gone) fail(400, 'Choose two different contacts'); const [x, y] = [keep, gone].sort(), first = await row(q, x!), second = await row(q, y!), k = first?.id === keep ? first : second, g = first?.id === keep ? second : first; if (!k || !g) return fail(404, 'One of these contacts is not here any more');
  const moved: Record<string, string[]> = {}, dropped: { table: string; row: any }[] = [], drop = async (table: string, where: string, v: unknown[]) => { for (const z of await q.all(`delete from ${table} t where ${where} returning to_jsonb(t) as j`, v)) dropped.push({ table, row: z.j }) };
  return await quiet(q, async () => {
    await drop('not_same', '(a_id = $1 and b_id = $2) or (a_id = $2 and b_id = $1)', [keep, gone]);
    // One conversation stays: the newer one shows, and what was unread stays unread.
    if (await q.one('select 1 from conversations where contact_id = $1', [keep]) && await q.one('select 1 from conversations where contact_id = $1', [gone])) { const c = (await q.one('select * from conversations where contact_id = $1', [gone]))!; await q.all(`update conversations set channel = case when $2 > last_at then $3 else channel end, last_text = case when $2 > last_at then $4 else last_text end, last_out = case when $2 > last_at then $5 else last_out end, last_at = greatest(last_at, $2), unread = unread + $6, closed = closed and $7, starred = starred or $8, waiting_since = least(waiting_since, $9), answer_by = least(answer_by, $10) where contact_id = $1`, [keep, c.last_at, c.channel, c.last_text, c.last_out, c.unread, c.closed, c.starred, c.waiting_since, c.answer_by]); await drop('conversations', 't.contact_id = $1', [gone]) }
    // In the same automation twice: the way of the other contact ends.
    await q.all(`update workflow_runs r set status = 'Stopped', reason = 'Merged with another contact', ended_at = now(), step = null, wait = null where contact_id = $2 and status = 'Active' and not test and exists (select 1 from workflow_runs m where m.workflow_id = r.workflow_id and m.about = r.about and m.contact_id = $1 and m.status = 'Active' and not m.test)`, [keep, gone]);
    // One row for each contact, where both count: a "no" to messages stays a no, points add up, and a course that one of them may see stays open.
    await q.all(`update rp_wishes k set reminders = k.reminders and g.reminders, news_email = k.news_email and g.news_email, news_sms = k.news_sms and g.news_sms, often = case when g.often = 'month' then 'month' else k.often end from rp_wishes g where k.contact_id = $1 and g.contact_id = $2`, [keep, gone]);
    await q.all(`update loyalty_cards k set balance = k.balance + g.balance, total = k.total + g.total from loyalty_cards g where k.contact_id = $1 and g.contact_id = $2`, [keep, gone]);
    await q.all(`update member_access k set status = 'Active', source = g.source, ends_at = g.ends_at, order_id = g.order_id, subscription_id = g.subscription_id from member_access g where k.contact_id = $1 and g.contact_id = $2 and (k.course_id = g.course_id or k.community_id = g.community_id) and g.status = 'Active' and k.status in ('Waiting', 'Ended')`, [keep, gone]);
    for (const f of await refs(q)) {
      const key = `${f.table}.${f.col}`; if (!f.id) { await q.all(`update ${f.table} set ${f.col} = $1 where ${f.col} = $2`, [keep, gone]); continue }
      await q.all('savepoint one_table'); try { const l = await q.all(`update ${f.table} set ${f.col} = $1 where ${f.col} = $2 returning id`, [keep, gone]); if (l.length) moved[key] = l.map(z => String(z.id)); await q.all('release savepoint one_table') }
      catch (e: any) {
        if (e.code !== '23505') throw e; await q.all('rollback to savepoint one_table'); moved[key] = [];
        for (const z of await q.all(`select id from ${f.table} where ${f.col} = $1`, [gone])) { await q.all('savepoint one_row'); try { await q.all(`update ${f.table} set ${f.col} = $1 where id = $2`, [keep, z.id]); moved[key].push(String(z.id)); await q.all('release savepoint one_row') } catch (e2: any) { if (e2.code !== '23505') throw e2; await q.all('rollback to savepoint one_row'); await drop(f.table, 't.id = $1', [z.id]) } }
      }
    }
    moved['outside_ids.here'] = (await q.all(`update outside_ids set here = $1 where here = $2 and kind = 'contact' returning id`, [keep, gone])).map(z => z.id); await q.all('delete from contacts where id = $1', [gone]);
    const pick = new Set(o.pick || []), v = COLS.map(c => pick.has(c) ? g[c] ?? k[c] : k[c] ?? g[c]), custom: any = { ...g.custom, ...k.custom }; for (const [c, w] of Object.entries(g.custom)) if (pick.has('custom.' + c)) custom[c] = w;
    const now = (await q.one(`update contacts c set name = $2, email = $3, phone = $4, company = $5, source = $6, owner_id = $7, custom = $8, tags = array(select distinct unnest(tags || $9::text[]) order by 1), no_sms = no_sms or $10, no_email = no_email or $11, no_calls = no_calls or $12, score = score + $13, created_at = least(created_at, $14), no_wa = no_wa or $15, no_dm = no_dm or $16, updated_at = now() where id = $1 returning to_jsonb(c) as j`, [keep, ...v, custom, g.tags, g.no_sms, g.no_email, g.no_calls, g.score, g.created_at, g.no_wa, g.no_dm]))!.j;
    const m = (await q.one('insert into merges (agency_id, account_id, contact_id, name, gone, was, moved, dropped, user_id, auto) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id', [a.agency, a.account, keep, g.name, g.whole, j({ before: k.whole, after: now }), moved, j(dropped), o.user?.id || null, !!o.auto]))!.id as string;
    await audit(q, o.r || null, o.user || null, 'Merged two contacts', `${g.name} (${gone}) → ${now.name} (${keep}), undo: ${m}`, a); return { id: m, contact: keep, name: g.name as string };
  }).then(async x => { await q.all(`select emit($1, $2, 'merged', $3, $4)`, [a.agency, a.account, keep, { merge: x.id, name: x.name }]); return x });
}
export const UNDO_DAYS = 30;
/** Brings the second contact back with everything that was moved. What came after the merge stays where it is. */
export async function unmerge(q: Q, a: Place, i: string, user: { id: string; name: string }, r?: any) {
  const m = await q.one(`select *, created_at < now() - interval '${UNDO_DAYS} days' as late from merges where id = $1 for update`, [i]); if (!m) return fail(404, 'Not found'); if (m.undone_at) return fail(409, 'This was already undone'); if (m.late) return fail(409, 'This is too long ago to undo'); const k = m.contact_id && await row(q, m.contact_id); if (!k) return fail(409, 'The contact is not here any more, so this cannot be undone');
  await quiet(q, async () => {
    const cols = async (t: string) => (await q.all(`select column_name c from information_schema.columns where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER' order by ordinal_position`, [t])).map(x => `"${x.c}"`).join(', '), known = new Set((await refs(q)).map(x => x.table)), back = async (t: string, x: any) => { const c = await cols(t); await q.all(`insert into ${t} (${c}) select ${c} from jsonb_populate_record(null::${t}, $1::jsonb) on conflict do nothing`, [j(x)]) };
    const g = { ...m.gone }; for (const [c, t] of [['owner_id', 'users'], ['company_id', 'companies']] as const) if (g[c] && !await q.one(`select 1 from ${t} where id = $1`, [g[c]])) g[c] = null; await back('contacts', g);
    for (const [key, ids] of Object.entries(m.moved as Record<string, string[]>)) { const [t, col] = key.split('.') as [string, string]; if (!ids.length || !(known.has(t) || t === 'outside_ids') || !/^[a-z_]+$/.test(col)) continue; await q.all(`update ${t} set ${col} = $1 where id::text = any($2::text[]) and ${col} = $3`, [g.id, ids, k.id]) }
    for (const d of m.dropped) if (d.table === 'loyalty_cards') await q.all('update loyalty_cards set balance = greatest(balance - $2, 0), total = greatest(total - $3, 0) where contact_id = $1', [k.id, d.row.balance, d.row.total]);
    for (const d of m.dropped) if (known.has(d.table)) { await q.all('savepoint back'); try { await back(d.table, d.row); await q.all('release savepoint back') } catch { await q.all('rollback to savepoint back') } } // what it pointed to is gone
    // Only what nobody changed since goes back to how it was.
    const { before, after } = m.was, same = (c: string) => JSON.stringify(k.whole[c]) === JSON.stringify(after[c]), set: [string, unknown][] = []; for (const c of ['name', 'email', 'phone', 'company', 'source', 'owner_id', 'custom', 'tags', 'no_sms', 'no_email', 'no_calls', 'no_wa', 'no_dm', 'created_at']) if (same(c) && JSON.stringify(before[c]) !== JSON.stringify(after[c])) set.push([c, before[c]]);
    set.push(['score', k.score - (m.gone.score || 0)]); await q.all(`update contacts set ${set.map(([c], n) => `${c} = $${n + 2}`).join(', ')}, updated_at = now() where id = $1`, [k.id, ...set.map(x => x[1])]); await q.all('update merges set undone_at = now() where id = $1', [i]);
  });
  await audit(q, r || null, user, 'Undid a merge', m.name, a); return { id: m.gone.id as string };
}
/** Once an hour, for accounts that asked for it: the same phone number and the same email address. */
export async function autoMerge() {
  const l = await tx({ scope: 'system' }, q => q.all(`select agency_id, account_id from people_settings where (twins->>'auto')::boolean`));
  for (const x of l) { const a = { agency: x.agency_id, account: x.account_id }, scope = { scope: 'account', ...a } as const; for (let i = 0; i < 500; i++) { const p = await tx(scope, async q => { const [z] = await pairs(q, (await settingsOf(q)).twins, { both: true, limit: 1 }); if (!z) return null; const [k, g] = (await q.all('select id from contacts where id = any($1) order by created_at, id', [[z.a, z.b]])).map(y => y.id as string); return await merge(q, a, k!, g!, { auto: true }) }).catch(e => { console.error('merge:', e.message); return null }); if (!p) break } }
}
export default async function (app: FastifyInstance) {
  const B = '/api/accounts/:acc/duplicates', enter = async (r: any, need: 'any' | 'admin' = 'any') => { const c = await account(r, need); if (c.onlyMine) fail(403, 'You do not have access to this'); return c };
  const people = (q: Q, ids: string[]) => q.all(`select c.id, c.name, c.email, c.phone, c.company, c.source, c.owner_id, u.name as owner, c.tags, c.custom, c.created_at, c.updated_at, (select count(*)::int from messages m where m.contact_id = c.id) as messages, (select count(*)::int from deals d where d.contact_id = c.id) as deals, (select count(*)::int from notes n where n.contact_id = c.id) as notes, (select count(*)::int from appointments p where p.contact_id = c.id) as bookings from contacts c left join users u on u.id = c.owner_id where c.id = any($1) and c.deleted_at is null`, [ids]);
  const full = async (q: Q, l: any[]) => { const k = await people(q, l.flatMap(x => [x.a, x.b])); return l.map(x => ({ why: x.why, people: k.filter(y => y.id === x.a || y.id === x.b).sort((m, n) => +m.created_at - +n.created_at) })).filter(x => x.people.length === 2) };
  const labels = (q: Q) => q.all('select key, label from custom_fields order by position, created_at');
  app.get(B, async r => { const c = await enter(r), off = Math.max(0, Math.floor(Number((r.query as any).offset)) || 0); return await tx(c.scope, async q => { const s = await settingsOf(q), l = await pairs(q, s.twins, { offset: off }); return { rules: s.twins, total: l[0]?.total || 0, rows: await full(q, l), fields: await labels(q), done: off ? [] : await q.all(`select m.id, m.name, m.auto, m.undone_at, m.created_at, m.contact_id, k.name as into_name, u.name as who from merges m left join contacts k on k.id = m.contact_id left join users u on u.id = m.user_id where m.created_at > now() - interval '${UNDO_DAYS} days' order by m.created_at desc limit 20`) } }) });
  app.get(B + '/pair', async r => { const c = await enter(r), z = r.query as any; return await tx(c.scope, async q => { const [x] = await full(q, [{ a: id(z.a), b: id(z.b), why: [] }]); return x ? { ...x, fields: await labels(q) } : fail(404, 'Not found') }) });
  app.post(B + '/merge', async r => { const c = await enter(r), b = r.body as any; return await tx(c.scope, q => merge(q, at(c), id(b?.keep), id(b?.gone), { pick: (Array.isArray(b?.pick) ? b.pick : []).map(String).slice(0, 200), user: c.me, r })) });
  app.post(B + '/undo/:id', async r => { const c = await enter(r); return await tx(c.scope, q => unmerge(q, at(c), id((r.params as any).id), c.me, r)) });
  app.post(B + '/not', async r => { const c = await enter(r), b = r.body as any; return await tx(c.scope, async q => { if (!isId(b?.a) || !isId(b.b) || b.a === b.b || (await q.all('select id from contacts where id = any($1)', [[b.a, b.b]])).length !== 2) fail(400, 'Choose two different contacts'); if (b.undo) await q.all('delete from not_same where least(a_id, b_id) = least($1::uuid, $2::uuid) and greatest(a_id, b_id) = greatest($1::uuid, $2::uuid)', [b.a, b.b]); else await q.all('insert into not_same (agency_id, account_id, a_id, b_id, user_id) values ($1, $2, $3, $4, $5) on conflict do nothing', [c.agency.id, c.account.id, b.a, b.b, c.me.id]); return {} }) });
  app.put(B + '/rules', async r => { const c = await enter(r, 'admin'), b = r.body as any; await tx(c.scope, async q => { const s = (await settingsOf(q)).twins; for (const k of ['phone', 'email', 'name', 'auto'] as const) if (k in (b || {})) s[k] = !!b[k]; await setSettings(q, at(c), { twins: s }); await audit(q, r, c.me, 'Changed the rules for duplicates', '', { agency: c.agency.id, account: c.account.id }) }); return {} });
}
