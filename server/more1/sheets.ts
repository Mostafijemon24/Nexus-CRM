// Google Sheets: steps and a start of automations, and answers of forms that go into a sheet.
// Addresses and fields: the official description of the Google Sheets API v4, https://sheets.googleapis.com/$discovery/rest?version=v4
import type { FastifyInstance } from 'fastify';
import { at } from '../crud.ts';
import { connection, service, told, type At, type Use } from '../connections.ts';
import { tx, type Q } from '../db.ts';
import { merge } from '../fill.ts';
import { docOf, start } from '../flows.ts';
import { account, audit, fail, id, isId, limit, text } from '../http.ts';
import { OutError, type Out } from '../out.ts';
import { maker } from '../routes/designs.ts';
import { personFor } from '../talk.ts';

const API = 'https://sheets.googleapis.com/v4/spreadsheets', SYS = { scope: 'system' } as const, KIND = 'mz_sheets', MOST = 20000, DEEP = 5;
service(KIND, { name: 'Google Sheets', about: 'Automations add, change and find rows, new rows start automations, and answers of forms go into a sheet.', icon: 'table', oauth: { provider: 'google', scope: 'https://www.googleapis.com/auth/spreadsheets' }, check: async () => ({ label: 'Google Sheets' }), approval: 'Google shows a warning to people outside your organisation until your program is verified.' });

type Tab = { id: number; title: string; columns: string[] };
/** An answer that can come right later is worth another try. */
const later = (e: unknown) => !(e instanceof OutError) || !e.status || e.status === 429 || e.status >= 500;
const said = (r: Out): any => {
  if (r.ok) return r.json || {}; const m = String(r.json?.error?.message || '').slice(0, 200);
  throw new OutError(r.status === 404 ? 'This spreadsheet was not found. Check that it still exists.' : r.status === 403 ? 'The connected Google account may not open this spreadsheet. Share it with that account as an editor.' : r.status === 401 ? 'The sign-in is not valid any more. Connect it again.' : r.status === 429 ? 'Google asks to wait. It is tried again in a moment.' : 'Google Sheets did not accept this' + (m ? ': ' + m : ''), r.status, r.json);
};
const post = async (u: Use, path: string, json: object) => said(await u.call(API + path, { method: 'POST', json })), enc = encodeURIComponent;
export const sheetId = (v: unknown) => { const s = String(v || '').trim(), m = /\/spreadsheets\/d\/([\w-]{15,120})/.exec(s)?.[1] || (/^[\w-]{25,120}$/.test(s) ? s : ''); return m || fail(400, 'Paste the address of the spreadsheet, as it stands in the browser', 'url') };
const ready = async (a: At): Promise<Use> => await connection(a, KIND) || (() => { throw new OutError('Google Sheets is not connected', 400) })();
const cell = (v: unknown) => { const s = String(v ?? '').slice(0, 45000); return { userEnteredValue: /^-?(0|[1-9]\d{0,14})(\.\d{1,8})?$/.test(s) ? { numberValue: Number(s) } : { stringValue: s } } };
/** Rows of one tab from a certain row on, counted from 0. */
async function rows(u: Use, sheet: string, tab: number, from = 0, to?: number): Promise<string[][]> { const r = await post(u, `/${enc(sheet)}/values:batchGetByDataFilter`, { dataFilters: [{ gridRange: { sheetId: tab, startRowIndex: from, ...(to == null ? {} : { endRowIndex: to }) } }], majorDimension: 'ROWS', valueRenderOption: 'FORMATTED_VALUE' }); return (r.valueRanges?.[0]?.valueRange?.values || []).map((l: any) => (Array.isArray(l) ? l : []).map((x: any) => String(x ?? ''))) }
/** Text goes in as text, so what a visitor typed can never become a formula. */
const append = (u: Use, sheet: string, tab: number, l: string[][]) => post(u, `/${enc(sheet)}:batchUpdate`, { requests: [{ appendCells: { sheetId: tab, rows: l.map(r => ({ values: r.map(cell) })), fields: 'userEnteredValue' } }] });
const put = (u: Use, sheet: string, tab: number, row: number, cells: [number, string][]) => post(u, `/${enc(sheet)}/values:batchUpdateByDataFilter`, { valueInputOption: 'RAW', data: cells.map(([c, v]) => ({ dataFilter: { gridRange: { sheetId: tab, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: c, endColumnIndex: c + 1 } }, majorDimension: 'ROWS', values: [[Object.values(cell(v).userEnteredValue)[0]]] })) });
export async function look(u: Use, sheet: string): Promise<{ id: string; title: string; url: string; tabs: Tab[] }> {
  const r = said(await u.call(`${API}/${enc(sheet)}?fields=${enc('spreadsheetId,spreadsheetUrl,properties.title,sheets.properties(sheetId,title,sheetType)')}`)), l = (r.sheets || []).map((s: any) => s.properties).filter((p: any) => p && (!p.sheetType || p.sheetType === 'GRID')).slice(0, 40), tabs: Tab[] = [];
  const v = l.length ? (await post(u, `/${enc(sheet)}/values:batchGetByDataFilter`, { dataFilters: l.map((p: any) => ({ gridRange: { sheetId: p.sheetId || 0, startRowIndex: 0, endRowIndex: 1 } })), majorDimension: 'ROWS' })).valueRanges || [] : [], heads = (p: any) => v.find((x: any) => x.dataFilters?.some((f: any) => (f.gridRange?.sheetId || 0) === (p.sheetId || 0)))?.valueRange?.values?.[0] || [];
  for (const p of l) tabs.push({ id: p.sheetId || 0, title: String(p.title || ''), columns: heads(p).map((x: any) => String(x ?? '')).slice(0, 200) }); return { id: sheet, title: String(r.properties?.title || ''), url: String(r.spreadsheetUrl || ''), tabs };
}
const letter = (i: number): string => (i > 25 ? letter(Math.floor(i / 26) - 1) : '') + String.fromCharCode(97 + i % 26);
/** The names of the columns for {{hook.…}}: the title in small letters, or col_a when it has no Latin letters. */
export const keysOf = (head: string[]) => { const had = new Set<string>(); return head.map((h, i) => { let k = h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60); if (!k || had.has(k) || k === 'row') k = 'col_' + letter(i); had.add(k); return k }) };
const asData = (head: string[], r: string[], row: number) => ({ ...Object.fromEntries(keysOf(head).map((k, i) => [k, String(r[i] ?? '').slice(0, 2000)])), row }), same = (a: unknown, b: unknown) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
/** Cells by the name of their column, in the order of the sheet. Columns that are missing are added at the end of the first row. */
async function fit(u: Use, sheet: string, tab: number, names: string[]): Promise<string[]> {
  const head = (await rows(u, sheet, tab, 0, 1))[0] || [], miss = names.filter((n, i) => n && !head.some(h => same(h, n)) && names.findIndex(x => same(x, n)) === i); if (!miss.length) return head;
  if (!head.length) { await append(u, sheet, tab, [miss]); return miss } const full = [...head, ...miss], grid = said(await u.call(`${API}/${enc(sheet)}?fields=${enc('sheets.properties(sheetId,gridProperties.columnCount)')}`)).sheets?.find((s: any) => (s.properties?.sheetId || 0) === tab)?.properties?.gridProperties?.columnCount || 0;
  if (grid && full.length > grid) await post(u, `/${enc(sheet)}:batchUpdate`, { requests: [{ appendDimension: { sheetId: tab, dimension: 'COLUMNS', length: full.length - grid } }] }); await put(u, sheet, tab, 0, miss.map((m, i) => [head.length + i, m])); return full;
}

/* ---- Steps of automations ---- */
type Job = { id: string; agency_id: string; account_id: string; run_id: string; data: { do: 'add' | 'set' | 'find'; sheet: string; tab: number; cells: [string, string][]; col: string; val: string; make: boolean; on?: string }; tries: number };
export async function work(u: Use, d: Job['data']): Promise<{ text: string; row?: object; found?: boolean }> {
  if (d.do === 'add') { const head = await fit(u, d.sheet, d.tab, d.cells.map(c => c[0])), line = head.map(h => d.cells.find(c => same(c[0], h))?.[1] ?? ''); while (line.length && line.at(-1) === '') line.pop(); if (!line.length) throw new OutError('Every cell of the new row is empty', 400); await append(u, d.sheet, d.tab, [line]); return { text: 'Added a row to the sheet', row: asData(head, line, 0) } }
  const all = await rows(u, d.sheet, d.tab, 0, MOST), head = all[0] || [], c = head.findIndex(h => same(h, d.col)); if (c < 0) throw new OutError(`The column "${d.col}" is not in the first row of the sheet`, 400);
  let i = -1; if (d.val.trim()) for (let k = all.length - 1; k > 0; k--) if (same(all[k]![c], d.val)) { i = k; break }
  if (d.do === 'find') return i < 0 ? { text: 'No row was found', found: false } : { text: `Found row ${i + 1}`, found: true, row: asData(head, all[i]!, i + 1) };
  if (i < 0) { if (!d.make) return { text: 'No row was found, so nothing was changed', found: false }; const cells = [...d.cells]; if (!cells.some(x => same(x[0], d.col))) cells.push([d.col, d.val]); return { ...await work(u, { ...d, do: 'add', cells }), found: false } }
  const full = await fit(u, d.sheet, d.tab, d.cells.map(x => x[0])), l = d.cells.filter(x => x[0]).map(([n, v]) => [full.findIndex(h => same(h, n)), v] as [number, string]); if (l.length) await put(u, d.sheet, d.tab, i, l); const now = [...all[i]!]; for (const [k, v] of l) now[k] = v; return { text: `Changed row ${i + 1}`, found: true, row: asData(full, now, i + 1) };
}
const step = (what: Job['data']['do']) => async (c: any): Promise<any> => {
  const { q, r, n } = c, again = (job: string) => ({ wait: { for: 'sheet', job }, wake: new Date(Date.now() + 3600_000) }), old = r.data.hook || {}, skip = (t: string) => ({ log: { status: 'Skipped', text: t } });
  if (r.wait?.for === 'sheet') { const j = await q.one('select status, result, error from mz_sheet_jobs where id = $1', [r.wait.job]); if (j && j.status !== 'Done' && j.status !== 'Failed') return again(r.wait.job); if (j?.status !== 'Done') return { log: { status: 'Failed', text: j?.error || 'Google Sheets could not be reached' }, ...(n.miss === 'stop' ? { stop: 'Google Sheets did not work' } : {}) };
    return { log: { status: j.result.found === false && what !== 'add' ? 'Skipped' : 'Done', text: j.result.text }, data: { hook: { ...old, sheet: { ...(j.result.row || {}), found: j.result.found === false ? 'no' : 'yes' } } }, ...(what === 'find' && j.result.found === false && n.miss === 'stop' ? { stop: 'No row was found in the sheet' } : {}) } }
  if (!n.sheet || n.tab == null) return skip('No sheet is chosen in this step'); const v = await c.v(), cells = (Array.isArray(n.cells) ? n.cells : []).slice(0, 100).filter((x: any) => x?.[0] && String(x[1] ?? '').trim()).map((x: any) => [String(x[0]).slice(0, 200), merge(String(x[1] ?? ''), v).slice(0, 45000)]);
  if (r.test && r.data.dry) return { log: { status: 'Done', text: what === 'find' ? 'Would look for a row in the sheet' : `Would write to the sheet: ${cells.map((x: string[]) => x.join(': ')).join(', ')}`.slice(0, 500) } };
  // A row that starts the same automation again would never end.
  if (what !== 'find' && (what === 'add' || n.make) && (c.doc.trig || []).some((t: any) => t.t === 'sheet_row' && t.sheet === n.sheet && Number(t.tab) === Number(n.tab))) return { log: { status: 'Failed', text: 'This automation starts with new rows of the same sheet, so adding a row here would never end' } };
  const j = await q.one('insert into mz_sheet_jobs (agency_id, account_id, run_id, step, data) values ($1, $2, $3, $4, $5) returning id', [c.at.agency, c.at.account, r.id, n.id, { do: what, sheet: String(n.sheet), tab: Number(n.tab) || 0, cells, col: String(n.col || ''), val: merge(String(n.val || ''), v).slice(0, 2000), make: !!n.make }]); return { log: { status: 'Waiting', text: 'Google Sheets is working on it' }, ...again(j.id) };
};
export const steps = { sheet_add: step('add'), sheet_set: step('set'), sheet_find: step('find') };
const place = (n: any) => !n.sheet || n.tab == null ? 'Choose a spreadsheet' : null, filled = (n: any) => (n.cells || []).some((c: any) => c?.[0] && String(c[1] || '').trim());
export const wrong = { sheet_row: place, sheet_add: (n: any) => place(n) || (filled(n) ? null : 'Fill in at least one column'), sheet_set: (n: any) => place(n) || (!n.col || !n.val ? 'Say which row should change' : filled(n) ? null : 'Fill in at least one column'), sheet_find: (n: any) => place(n) || (!n.col || !n.val ? 'Say what to look for' : null) };
const wait = (tries: number) => [20, 60, 300, 900, 3600][tries] || 3600;
async function jobs() {
  // Work that was cut off by a restart is not repeated on its own: the row may be there already.
  await tx(SYS, q => q.all(`update mz_sheet_jobs set status = 'Failed', error = 'This was interrupted. Look in the sheet whether it was done.' where status = 'Working' and due_at < now() - interval '10 minutes'`));
  const l = await tx(SYS, q => q.all<Job>(`update mz_sheet_jobs set status = 'Working', due_at = now(), tries = tries + 1 where id in (select id from mz_sheet_jobs where status = 'Queued' and due_at <= now() order by due_at limit 25 for update skip locked) returning *`));
  for (const j of l) { const a = { agency: j.agency_id, account: j.account_id }; let res: any = null, err: string | null = null, again = false; try { res = await work(await ready(a), j.data) } catch (e) { err = (e as Error).message; again = later(e) && j.tries < 5 }
    await tx({ scope: 'account', ...a }, async q => { await q.all(`update mz_sheet_jobs set status = $2, result = $3, error = $4, due_at = now() + $5 * interval '1 second' where id = $1`, [j.id, again ? 'Queued' : err ? 'Failed' : 'Done', res, err, again ? wait(j.tries) : 0]); if (!again) await q.all(`update workflow_runs set wake_at = now() where id = $1 and status = 'Active' and wait->>'job' = $2`, [j.run_id, j.id]) }) }
  return l.length;
}

/* ---- New rows as a start ---- */
/** Notes for each start with a new row which rows are old. A start that is new or points to another sheet begins with what comes next. */
async function watches() {
  const on = await tx(SYS, q => q.all(`select w.id, w.version, w.agency_id, w.account_id from workflows w join accounts a on a.id = w.account_id and a.status = 'Active' join agencies g on g.id = w.agency_id and g.status = 'Active' where w.is_on and w.deleted_at is null and 'sheet_row' = any(w.listens)`)), keep: string[] = [];
  for (const w of on) await tx({ scope: 'account', agency: w.agency_id, account: w.account_id }, async q => { const d = await docOf(q, { workflow_id: w.id, version: w.version, doc: null }); for (const t of d?.trig || []) if (t.t === 'sheet_row' && t.sheet && t.tab != null) keep.push((await q.one(`insert into mz_sheet_watch (agency_id, account_id, workflow_id, node, place) values ($1, $2, $3, $4, $5) on conflict (workflow_id, node) do update set place = excluded.place, seen = case when mz_sheet_watch.place = excluded.place then mz_sheet_watch.seen end returning id`, [w.agency_id, w.account_id, w.id, t.id, `${t.sheet}|${Number(t.tab) || 0}`]))!.id) });
  await tx(SYS, q => q.all('delete from mz_sheet_watch where not id = any($1::uuid[])', [keep]));
  const l = await tx(SYS, q => q.all(`update mz_sheet_watch m set due_at = now() + interval '2 minutes' from workflows w where w.id = m.workflow_id and m.id in (select id from mz_sheet_watch where due_at <= now() order by due_at limit 30 for update skip locked) returning m.*, w.version`)); let n = 0;
  for (const x of l) { const a = { agency: x.agency_id as string, account: x.account_id as string }; try { n += await fresh(a, x) } catch (e) { await tx({ scope: 'account', ...a }, q => q.all(`update mz_sheet_watch set error = $2, due_at = now() + interval '10 minutes' where id = $1`, [x.id, (e as Error).message.slice(0, 300)])) } } return n;
}
async function fresh(a: { agency: string; account: string }, x: any) {
  const u = await ready(a), [sheet, t] = x.place.split('|') as [string, string], tab = Number(t);
  // Rows that our own automations just wrote here count on from them. Two that write into the sheet of each other would never stop.
  const deep = (await tx({ scope: 'account', ...a }, q => q.one(`select coalesce(max(r.depth) + 1, 0)::int as n from mz_sheet_jobs j join workflow_runs r on r.id = j.run_id where j.created_at > now() - interval '1 hour' and j.status = 'Done' and (j.data->>'do' = 'add' or j.data->>'make' = 'true' and j.result->>'found' = 'false') and j.data->>'sheet' = $1 and j.data->>'tab' = $2`, [sheet, String(tab)])))!.n as number;
  const note = (seen: number) => tx({ scope: 'account', ...a }, q => q.all('update mz_sheet_watch set seen = $2, error = $4 where id = $1 and place = $3', [x.id, seen, x.place, deep > DEEP ? 'Automations start each other through this sheet, so its new rows start nothing for one hour' : null])), full = async () => (await rows(u, sheet, tab)).length;
  if (x.seen == null) { await note(await full()); return 0 } const from = Math.max(1, x.seen) - 1; let l: string[][] = []; try { l = await rows(u, sheet, tab, from, from + 201) } catch (e) { if (!(e instanceof OutError) || e.status !== 400) throw e }
  // Rows were taken away: count again, and go on with what comes next.
  if (!l.length || (x.seen && !l[0]!.some(c => c))) { await note(await full()); return 0 } const add = x.seen ? l.slice(1) : l; if (!add.length) { await note(x.seen); return 0 }
  const head = x.seen ? (await rows(u, sheet, tab, 0, 1))[0] || [] : add.shift() || [], first = x.seen || 1; let n = 0;
  for (const [i, r] of add.entries()) { const row = first + i + 1; if (r.some(c => c.trim())) n += await tx({ scope: 'account', ...a }, async q => {
    // The row counts as seen in the same step in which the automation starts, so it never starts twice.
    if (!await q.one('update mz_sheet_watch set seen = $2 where id = $1 and place = $3 and coalesce(seen, 0) < $2 returning id', [x.id, row, x.place]) || deep > DEEP) return 0; const d = asData(head, r, row) as Record<string, any>, val = (re: RegExp) => { const k = Object.keys(d).find(z => re.test(z)); return k ? String(d[k]).trim() : '' };
    const m = val(/^(e_?mail|e_?mail_address)$/).toLowerCase(), okay = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(m), phone = val(/^(phone|mobile|tel|telephone|phone_number|mobile_number|whatsapp)$/).slice(0, 40), name = (val(/^(name|full_name|contact|customer)$/) || [val(/^first_name$/), val(/^last_name$/)].filter(Boolean).join(' ')).slice(0, 160); if (!okay && phone.replace(/\D/g, '').length < 7) return 0;
    const who = await personFor(q, a, { email: okay ? m : undefined, phone: phone || undefined, name, source: 'Google Sheets' }); if (!who) return 0; await q.all(`update contacts set phone = coalesce(phone, nullif($2, '')), email = coalesce(email, nullif($3, '')), name = case when $4 <> '' and (name = email or name = phone) then $4 else name end where id = $1`, [who, phone, okay ? m : '', name]);
    return await start(q, a, { id: x.workflow_id, version: x.version }, who, { data: { hook: { ...d, sheet: d } }, about: 'row ' + row, depth: deep }) ? 1 : 0;
  }) }
  await note(first + add.length); return n;
}

/* ---- Answers of forms ---- */
const plain = (v: any): string => v === true ? 'Yes' : v === false ? 'No' : Array.isArray(v) ? v.map(plain).filter(Boolean).join(', ') : v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${k}: ${plain(x)}`).join(', ') : String(v ?? '');
async function answers() {
  const l = await tx(SYS, async q => { await q.all(`update mz_sheet_sent set state = 'Failed' where state = 'Working' and due_at < now() - interval '10 minutes'`); return await q.all(`select f.id, f.agency_id, f.account_id, f.sheet, f.tab, coalesce(p.name, d.name) as name from mz_sheet_forms f join accounts a on a.id = f.account_id and a.status = 'Active' left join forms p on p.id = f.form_id left join designs d on d.id = f.design_id where f.is_on and exists (select 1 from mz_sheet_sent s where s.link_id = f.id and s.state = 'Queued' and s.due_at <= now()) limit 20`) }); let n = 0;
  for (const f of l) { const a = { agency: f.agency_id as string, account: f.account_id as string }, S = { scope: 'account' as const, ...a };
    const got = await tx(S, q => q.all(`with s as (update mz_sheet_sent set state = 'Working', due_at = now(), tries = tries + 1 where link_id = $1 and entry_id in (select entry_id from mz_sheet_sent where link_id = $1 and state = 'Queued' and due_at <= now() order by due_at limit 50 for update skip locked) returning entry_id, tries) select e.id, e.answers, e.score, e.total, e.page, s.tries, k.name as contact, to_char(e.at at time zone c.timezone, 'YYYY-MM-DD HH24:MI') as day from s join form_entries e on e.id = s.entry_id join accounts c on c.id = e.account_id left join contacts k on k.id = e.contact_id order by e.at`, [f.id])); if (!got.length) continue;
    const ids = got.map(g => g.id), end = (state: string, err: string | null, secs = 0) => tx(S, async q => { await q.all(`update mz_sheet_sent set state = $2, due_at = now() + $4 * interval '1 second' where link_id = $1 and entry_id = any($3::uuid[])`, [f.id, state, ids, secs]); await q.all(`update mz_sheet_forms set error = $2, sent = sent + $3, last_at = case when $3 > 0 then now() else last_at end where id = $1`, [f.id, err, state === 'Done' ? ids.length : 0]) });
    try { const list = got.map(g => { const o: [string, string][] = [['Date', g.day], ['Contact', g.contact || '']]; for (const x of Array.isArray(g.answers) ? g.answers : []) { const t = String(x.q || x.id || '').slice(0, 200).trim(); if (t) { let k = t; for (let i = 2; o.some(y => same(y[0], k)); i++) k = `${t} (${i})`; o.push([k, plain(x.a)]) } } if (g.score != null) o.push(['Score', String(g.score)]); if (g.total != null) o.push(['Total', String(g.total)]); o.push(['Page', g.page || '']); return o });
      const u = await ready(a), head = await fit(u, f.sheet, Number(f.tab), list.flatMap(o => o.map(x => x[0]))); await append(u, f.sheet, Number(f.tab), list.map(o => head.map(h => o.find(x => same(x[0], h))?.[1] ?? ''))); await end('Done', null); n += ids.length;
    } catch (e) { const go = later(e) && got[0]!.tries < 6; await end(go ? 'Queued' : 'Failed', (e as Error).message.slice(0, 300), go ? wait(got[0]!.tries) : 0); if ((e as OutError).status === 401) { const u = await connection(a, KIND).catch(() => null); if (u?.row) await told(a, u.row.id, (e as Error).message) } }
  }
  return n;
}
export async function sheetRound() { let n = 0; for (const f of [jobs, watches, answers]) n += await f(); return n }
export const sheetTidy = () => tx(SYS, async q => { await q.all(`delete from mz_sheet_jobs where status in ('Done', 'Failed') and created_at < now() - interval '30 days'`); await q.all(`delete from mz_sheet_sent s using form_entries e where e.id = s.entry_id and s.state = 'Done' and e.at < now() - interval '60 days'`) });

export default async function (app: FastifyInstance) {
  const S = '/api/accounts/:acc/sheets', say = async <T>(f: () => Promise<T>) => { try { return await f() } catch (e) { if (e instanceof OutError) return fail(400, e.message, 'url'); throw e } };
  /** Everything about sheets: which answers go where, and which automations watch one. */
  app.get(S, async r => { const c = await maker(r); return await tx(c.scope, async q => ({ on: !!await q.one('select 1 from connections where kind = $1', [KIND]), rows: await q.all(`select f.id, f.form_id, f.design_id, coalesce(p.name, d.name) as name, f.sheet, f.title, f.tab, f.is_on, f.error, f.sent, f.last_at, (select count(*)::int from mz_sheet_sent s where s.link_id = f.id and s.state in ('Queued', 'Working')) as open, (select count(*)::int from mz_sheet_sent s where s.link_id = f.id and s.state = 'Failed') as failed from mz_sheet_forms f left join forms p on p.id = f.form_id left join designs d on d.id = f.design_id order by f.created_at desc`), watch: await q.all(`select m.id, m.workflow_id, w.name, m.seen, m.error, m.place from mz_sheet_watch m join workflows w on w.id = m.workflow_id order by w.name`), forms: await q.all('select id, name from forms where deleted_at is null order by lower(name)'), pages: await q.all(`select id, name from designs where kind = 'page' and deleted_at is null order by lower(name)`) })) });
  app.post(S + '/look', async r => { const c = await maker(r); await limit('sheets:' + c.account.id, 60, 5); return await say(async () => { const x = await look(await ready(at(c)), sheetId((r.body as any)?.url)); return { ...x, tabs: x.tabs.map(t => ({ ...t, keys: keysOf(t.columns) })) } }) });
  app.post(S + '/new', async r => { const c = await maker(r), name = text((r.body as any)?.name, 'name', 100, 1, 'name'); await limit('sheets:' + c.account.id, 60, 5); return await say(async () => { const u = await ready(at(c)), x = await post(u, '', { properties: { title: name } }), i = String(x.spreadsheetId || ''); if (!i) throw new OutError('Google Sheets did not accept this'); return { id: i, title: name, url: String(x.spreadsheetUrl || ''), tabs: (x.sheets || []).map((s: any) => ({ id: s.properties?.sheetId || 0, title: String(s.properties?.title || ''), columns: [], keys: [] })) } }) });
  app.post(S, async r => {
    const c = await account(r, 'admin'), b = r.body as any, form = isId(b?.form) ? b.form as string : fail(400, 'Choose a form', 'form'); if (!b.sheet || b.tab == null) return fail(400, 'Choose a spreadsheet', 'url');
    return await tx(c.scope, async q => { const f = await q.one(`select id, name, 'form_id' as k from forms where id = $1 and deleted_at is null union all select id, name, 'design_id' from designs where id = $1 and kind = 'page' and deleted_at is null`, [form]) || fail(404, 'Not found'), con = await q.one('select 1 from connections where kind = $1', [KIND]); if (!con) return fail(400, 'Google Sheets is not connected');
      const x = (await q.one(`insert into mz_sheet_forms (agency_id, account_id, ${f.k}, sheet, title, tab) values ($1, $2, $3, $4, $5, $6) returning id`, [c.agency.id, c.account.id, form, sheetId(b.sheet), String(b.title || '').slice(0, 200), String(Number(b.tab) || 0)]))!; if (b.old) await q.all(`insert into mz_sheet_sent (link_id, entry_id, agency_id, account_id) select $1, id, agency_id, account_id from form_entries where ${f.k} = $2 and state = 'ok' on conflict do nothing`, [x.id, form]); await audit(q, r, c.me, 'Answers go to a sheet', f.name, at(c)); return x });
  });
  app.post(S + '/:id/:what', async r => { const c = await account(r, 'admin'), p = r.params as any, i = id(p.id); return await tx(c.scope, async q => { const x = await q.one(p.what === 'on' || p.what === 'off' ? 'update mz_sheet_forms set is_on = $2, error = null where id = $1 returning id' : p.what === 'again' ? 'update mz_sheet_forms set error = null where id = $1 and $2 returning id' : fail(404, 'Not found'), [i, p.what !== 'off']); if (!x) return fail(404, 'Not found'); if (p.what === 'again') await q.all(`update mz_sheet_sent set state = 'Queued', tries = 0, due_at = now() where link_id = $1 and state = 'Failed'`, [i]); return {} }) });
  app.delete(S + '/:id', async r => { const c = await account(r, 'admin'); await tx(c.scope, async q => { await q.one('delete from mz_sheet_forms where id = $1 returning id', [id((r.params as any).id)]) || fail(404, 'Not found'); await audit(q, r, c.me, 'Answers do not go to a sheet any more', '', at(c)) }); return {} });
}
