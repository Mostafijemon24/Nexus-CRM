// @ts-nocheck
// Every address of the program with odd contents: wrong kinds of values in every field, and numbers of nobody and of others. None of it may break the server.
// The whole list takes five minutes: SWEEP=<file> runs all of it and writes down each 500 as it comes. Without it the kinds that found something are used.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { outFake } from './fakes.ts';
import { fill } from './places.ts';

const F = await outFake(); process.env.TEST_OUT = F.url;
const { done, newAgency, owner, server } = await import('./setup.ts'), { hashPassword } = await import('../server/crypto.ts');
const db = new pg.Pool({ connectionString: process.env.DATABASE_ADMIN_URL, max: 2 }), p = await owner(), A = await newAgency(p, 'Odd', 'odd'), B = await newAgency(p, 'Far', 'far'), O = 'aaaaaaaa-0000-4000-8000-00000000000a', X = 'bbbbbbbb-0000-4000-8000-00000000000b';
after(async () => { await db.end(); await done(); F.close() });
// Every name that the server reads from what was sent.
const src = readdirSync(new URL('../server', import.meta.url), { recursive: true }).filter(f => f.endsWith('.ts')).map(f => readFileSync(new URL('../server/' + f, import.meta.url), 'utf8')).join('\n'), names = [...new Set([...src.matchAll(/\b(?:b|body|x|v|d|o|z|c)\??\.([a-z][a-z_0-9]{0,24})\b(?!\()/g)].map(m => m[1]))].filter(k => !['length', 'constructor', 'prototype'].includes(k));
const all = v => Object.fromEntries(names.map(k => [k, v]));
/** What stands in every field, one kind after the other. */
const KINDS = { words: 'Word', numbers: 3, ids: O, others: X, lists: [O], rows: [{ id: O, name: 'Word', k: 'text', kind: 'text', type: 'text', value: 1 }], things: { id: O, a: { b: [1] } }, nothing: null, yes: true, huge: 1e300, minus: -1, day: '2031-01-07', time: '2031-01-07T10:00:00Z', mail: 'a@b.example', web: 'https://b.example/x', empty: [], odd: [null, 1, [], {}, 'x'] };
const FULL = !!process.env.SWEEP || !!process.env.ONLY; if (!FULL) for (const k of ['numbers', 'ids', 'huge', 'minus', 'day', 'time', 'mail', 'web', 'yes', 'empty', 'rows']) delete KINDS[k];
const SKIP = /logout|\/api\/me\/(leave|delete)|^(PUT|POST|DELETE) \/api\/(agency\/(slug|domain|sso|security)|platform)|^DELETE \/api\/(accounts\/:acc|agency\/accounts\/:id)$|\/restore$|\/live$/;

test('odd contents never break the server', { timeout: 1_500_000 }, async () => {
  const c = await db.connect(), boss = async g => (await c.query('select user_id as u from memberships where agency_id = $1', [g])).rows[0].u, put = async (id, g, n, w) => { await c.query('insert into accounts (id, agency_id, name) values ($1, $2, $3) on conflict do nothing', [id, g, w]); await fill(c, { agency: g, account: id, user: await boss(g), id }, n, w); await fill(c, { agency: g, account: null, user: await boss(g), id }, n + 1000, w) };
  /** Rows of fill() hold empty documents, which the program never saves. These get what it makes itself, so that a 500 is a real one. */
  const real = async () => {
    const P = `/api/accounts/${O}`, made = async (u, b) => { const r = await A.b.post(P + u, b); assert.equal(r.status, 200, u + ' ' + r.raw.body); return r.json.id }, sql = (s, v) => c.query(s, v);
    if (!ids) ids = { ai_agents: await made('/ai/agents', { kind: 'chat', name: 'Real' }), call_menus: await made('/call-menus', { name: 'Real', phones: [], draft: {} }), work_agents: await made('/work-agents', { name: 'Real', draft: {} }), forms: await made('/forms', { name: 'Real', draft: { pages: [{ id: 'p', f: [{ id: 'a', t: 'Text', l: 'Name' }] }] } }) };
    for (const [t, i] of Object.entries(ids)) docs[t] ??= (await sql(`select draft from ${t} where id = $1`, [i])).rows[0].draft; for (const [t, d] of Object.entries(docs)) await sql(`update ${t} set draft = $2, live = $2 where id = $1`, [O, d]);
    await sql(`update service_bookings set items = '[]' where account_id = $1`, [O]);    await sql(`update form_entries set answers = '[]' where account_id = $1`, [O]); await sql(`update goals set metric = 'income' where account_id = $1`, [O]); await sql(`update appointments set guest_zone = 'Europe/Paris' where account_id = $1`, [O]); await sql(`update calendars set place = '[]' where account_id = $1 and jsonb_typeof(place) <> 'array'`, [O]).catch(() => {});
    await sql(`update designs set password = $2 where account_id = $1`, [O, await hashPassword('x')]); await sql(`update rp_audits set doc = '{"areas":[],"checks":[],"todo":[],"next":[]}' where account_id = $1`, [O]); await sql(`update net_posts set pic = 'https://x.fbcdn.net/a.jpg' where account_id = $1`, [O]); await sql(`update lessons set file_id = null where account_id = $1`, [O]);
    await sql(`update merges m set gone = to_jsonb(c) || '{"id":"cccccccc-0000-4000-8000-00000000000c","email":null,"phone":null}', was = '{"before":{},"after":{}}', dropped = '[]' from contacts c where c.id = m.contact_id and m.account_id = $1`, [O]);
  }; let ids; const docs = {};
  await put(O, A.id, 910001, 'odown'); await put(X, B.id, 910002, 'odfar'); await real(); const doors = server.doors.filter(([m, u]) => !SKIP.test(`${m} ${u}`) && !(process.env.ONLY && !u.includes(process.env.ONLY))), bad = new Map(); let last = '', n = 0; const say = console.error; console.error = (...a) => { last = String(a[0]?.stack || a.join(' ')) };
  const at = (u, i) => u.replace(':acc', O).replace(/:[a-z_]+(\([^)]*\))?|\*/gi, i);
  const go = async (m, u, i, kind, b) => {
    if (n++ % 40 === 0) await db.query('truncate attempts'); if (n % 400 === 0) await db.query(`update sessions set proved_at = now()`); last = ''; const url = at(u, i) + (m === 'GET' ? '?' + new URLSearchParams(Object.fromEntries(Q.map(k => [k, typeof b === 'string' ? b : JSON.stringify(b)]))) : ''), who = /^\/api\/platform/.test(u) ? p : A.b;
    const t = Date.now(); if (process.env.SWEEP && n % 2000 === 0) appendFileSync(process.env.SWEEP + '.n', `${n} ${m} ${u} ${kind} ${new Date().toISOString()}\n`); const r = await ({ GET: who.get, POST: who.post, PUT: who.put, DELETE: who.del }[m] || who.post)(url, m === 'GET' ? undefined : all(b)).catch(e => ({ status: 599, e })); if ((r.status === 500 || r.status === 599) && !/openWith/.test(last)) { // a secret that this server did not seal: only fill() makes those
      const k = `${m} ${u}`; if (!bad.has(k)) { bad.set(k, [r.status, kind, (r.e?.stack || last).split('\n').filter(l => !/node_modules|node:/.test(l)).slice(0, 4).join(' | ').slice(0, 500)]); if (process.env.SWEEP) appendFileSync(process.env.SWEEP, k + ' ' + bad.get(k).join(' ') + '\n') } } if (process.env.SWEEP && Date.now() - t > 1500) appendFileSync(process.env.SWEEP + '.n', `slow ${m} ${u} ${kind} ${Date.now() - t}\n`);
  }, Q = 'q search tag owner user contact from to month day days date status st kind sort order by page offset limit calendar pipeline form product project campaign ref id tz zone lang as at what where range before after score'.split(' ');
  try {
    for (const [m, u] of doors.filter(d => d[0] === 'GET')) for (const [k, v] of Object.entries({ ...KINDS, odd: '\u0000%_\\' })) for (const i of /:acc.*:|^(?!.*:acc).*:/.test(u) ? [O, X] : [O]) if (i === O || k === 'others') await go(m, u, i, k, v);
    for (const [k, v] of Object.entries(KINDS)) { for (const [m, u] of doors.filter(d => ['POST', 'PUT', 'PATCH'].includes(d[0]))) await go(m, u, k === 'others' ? X : O, k, v); await put(O, A.id, 910001, 'odown').catch(() => {}); await real() }
    for (const [m, u] of doors.filter(d => d[0] === 'DELETE')) for (const i of [X, O]) await go(m, u, i, 'delete', 'Word');
    for (const [m, u] of doors.filter(d => /:/.test(d[1].replace(':acc', '')))) for (const i of ['0', '-1', '99999999999999999999', 'x'.repeat(300), '%00', '%F0%9F%98%80', '..%2f..', "a'b"].slice(...(FULL ? [0] : [2, 6]))) await go(m, u, i, 'address ' + i.slice(0, 20), 'Word');
  } finally { console.error = say; c.release() }
  assert.ok(n > 1000 || process.env.ONLY); assert.deepEqual([...bad].map(([k, v]) => k + ' ' + v.join(' ')), []);
});
