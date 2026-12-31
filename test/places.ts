// @ts-nocheck
// Puts one row into every table of a place. All rows of a place have the same number, so any address of the program that gets it finds something.
// What a row says does not have to make sense: it only has to be there, with a word in it that must never show up anywhere else.
const LEFT = new Set('users agencies accounts migrations settings sessions user_secrets attempts memberships links backups restores plan_subs lw_sso agency_opts resell audit_log app_keys agency_limits pf_people pf_pics wh_servers'.split(' '));
const later = new Date(Date.now() + 2 * 86400e3), ends = { ends_at: later };
/** What the rules of some tables want. null: leave it out. */
const FIX = (n: number, at: any) => ({ appointments: ends, rental_bookings: ends, room_bookings: ends, sh_events: ends, backup_settings: { level: at.account ? 'account' : 'agency' }, backup_places: { level: at.account ? 'account' : 'agency' }, products: { kind: 'One-time', unit: null }, coupons: { code: 'C' + n }, record_links: { company_id: null, deal_id: null }, services: { minutes: 30 }, course_files: { contact_id: null, folder: 'Course' }, member_access: { community_id: null }, market_listings: { community_id: null }, partners: { parent_id: null }, ticket_links: { other_id: at.agency }, time_weeks: { week: '2026-12-07' }, meta_jobs: { kind: 'block' }, mb_pushes: { user_id: null }, lw_regs: { state: 'TX' }, wh_sites: { ref: String(n).padStart(16, 'a') }, bk_links: { kind: 'customer' } });
/** Returns the tables that got a row, and those that did not. */
export async function fill(c, at: { agency: string; account: string | null; user: string; id: string }, n: number, word: string) {
  const all = async (s, v?) => (await c.query(s, v)).rows, low = word.toLowerCase(), T = {}, made = [], bad = {}, wants = FIX(n, at), fixed = new Set();
  const cols = await all(`select c.relname as t, a.attname as c, regexp_replace(format_type(a.atttypid, null), '\\(.*\\)', '') as ty, a.attnotnull as nn, a.attgenerated <> '' as gen, a.attidentity <> '' as ident, pg_get_expr(d.adbin, d.adrelid) as def from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace order by c.relname, a.attnum`);
  const checks = await all(`select conrelid::regclass::text as t, pg_get_constraintdef(oid) as d from pg_constraint where contype = 'c' and connamespace = 'public'::regnamespace`), people = new Set((await all(`select conrelid::regclass || '.' || attname as x from pg_constraint join pg_attribute a on attrelid = conrelid and attnum = conkey[1] where contype = 'f' and confrelid = 'users'::regclass`)).map(x => x.x));
  for (const x of cols) (T[x.t] ??= []).push(x);
  const value = (t, x, ck) => {
    const k = x.c, ty = x.ty, list = ck.map(d => new RegExp(`(?<![\\w.])\\(?\\(?${k}\\)?(?:::text)? = ANY \\(\\(?ARRAY\\[(.*?)\\]`).exec(d)?.[1]).find(Boolean), own = !/name|title|label|note|body|^text/.test(k);
    if (x.gen || /^(deleted|gone|blocked)_at$/.test(k)) return; if (k === 'agency_id') return at.agency; if (k === 'account_id') return at.account; if (people.has(t + '.' + k)) return at.user; if (x.ident) return k === 'id' ? n : undefined;
    if (ty === 'uuid') return at.id; if (ty === 'uuid[]') return /people|seen|owners|ring|^no$/.test(k) ? [at.user] : [at.id];
    if (list) { const l = [...list.matchAll(/'((?:[^']|'')*)'/g)].map(m => m[1].replace(/''/g, "'")); return x.def && l.includes(/^'(.*?)'::/.exec(x.def)?.[1]) ? l.find(v => /^(Active|On|On sale|Published|Open|Sent)$/.test(v)) : l[0] }
    if (ty === 'bytea') return Buffer.from(word + t); if (x.def && own) return;
    if (ty === 'text') return /mail/.test(k) ? `${word}@secret.example` : /enc$/.test(k) ? undefined : /slug|^key$|code/.test(k) ? low + t.replace(/_/g, '').slice(0, 9) : /url$/.test(k) ? `https://${word}.example/${t}` : /currency/.test(k) ? 'USD' : /phone/.test(k) ? '+1555000' + n : x.nn || !x.def ? `${word} ${t} ${k}` : undefined;
    if (x.nn) return /^(int|big|small|num|double|real)/.test(ty) ? 1 : ty === 'boolean' ? true : /^(timestamp|date)/.test(ty) ? new Date(Date.now() + 86400e3) : ty === 'jsonb' ? '{}' : /^time/.test(ty) ? '10:00' : ty === 'text[]' ? [] : ty === 'tstzrange' ? '[2030-01-01,2030-01-02)' : ty === 'inet' ? '10.0.0.1' : ty === 'interval' ? '1 day' : undefined;
  };
  await c.query('begin'); await c.query('set local session_replication_role = replica');
  for (const [t, l] of Object.entries(T) as any) {
    if (LEFT.has(t) || !l.some(x => x.c === 'agency_id') || !!at.account !== l.some(x => x.c === 'account_id')) continue; const ck = checks.filter(x => x.t.replace(/"/g, '') === t).map(x => x.d), row = {};
    for (const x of l) { let v = value(t, x, ck); if (v === undefined && x.nn && !x.def && !x.ident) v = 'x'; if (v !== undefined) row[x.c] = v }
    for (let i = 0; i < 12; i++) {
      await c.query('savepoint s'); const k = Object.keys(row); try { await c.query(`insert into "${t}" (${k.map(x => `"${x}"`)}) overriding system value values (${k.map((x, i) => '$' + (i + 1))})`, k.map(x => row[x])); made.push(t); delete bad[t]; break } catch (e) {
        await c.query('rollback to savepoint s'); bad[t] = e.message; if (wants[t] && !fixed.has(t)) { fixed.add(t); for (const [k, v] of Object.entries(wants[t])) v === null ? delete row[k] : row[k] = v; continue }
        // A rule about one word of the row: leave that out when the table has its own, or make it short and simple.
        const m = e.code === '23514' && /\(?(\w+)\)? (?:~|=)/.exec((await all('select pg_get_constraintdef(oid) as d from pg_constraint where conname = $1', [e.constraint]))[0].d), x = m && l.find(x => x.c === m[1]); if (!x || row[x.c] === undefined) break; if (!x.nn || x.def) delete row[x.c]; else if (typeof row[x.c] === 'string') row[x.c] = (low + t.replace(/\W|_/g, '')).slice(0, 12); else break;
      }
    }
  }
  await c.query('commit'); return { made, bad };
}
