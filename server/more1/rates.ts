// Exchange rates: typed by the agency or fetched once a day. Reports and the pipeline can be shown in one currency, with the rate and its day. The amounts themselves are never changed.
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from '../db.ts';
import { draw } from '../draw.ts';
import { account, agency, audit, fail, limit, maybe, oneOf } from '../http.ts';
import { open, seal } from '../crypto.ts';
import { fetchFrom } from '../campaigns.ts';
import type { Report, Shown, Table } from '../report/data.ts';

/** The free sources. open: https://github.com/fawazahmed0/exchange-api (README, "URL Structure" and "Fallback"). ecb: https://github.com/lineofflight/frankfurter (README and the paths under /v2). */
export const SOURCES = {
  open: { n: 'Currency API (free, more than 200 currencies)', urls: ['https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/{base_small}.json', 'https://latest.currency-api.pages.dev/v1/currencies/{base_small}.json'] },
  ecb: { n: 'Frankfurter (free, rates of central banks)', urls: ['https://api.frankfurter.dev/v2/rates?base={base}'] },
  own: { n: 'Another address, for example of a provider where you have a key', urls: [] },
} as const;
const CODE = /^[A-Z]{3}$/, SYS = { scope: 'system' } as const, about = (ag: string) => 'mz-rate:' + ag, dayNow = () => new Date().toISOString().slice(0, 10);
/** No currency is further from another one than this. A rate beyond it would break every sum that is counted with it. */
const LEAST = 1e-9, MOST = 1e9, real = (d: string) => /^\d{4}-\d\d-\d\d$/.test(d) && !isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
export const code = (v: unknown, f = 'currency') => { const s = String(v || '').trim().toUpperCase(); if (!CODE.test(s)) fail(400, 'Enter a currency with three letters, such as USD', f); try { new Intl.NumberFormat('en', { style: 'currency', currency: s }) } catch { fail(400, 'This currency is not known', f) } return s };
/** Reads the answers that such services give: {date, usd: {eur: 0.9}}, a list of {date, base, quote, rate}, or an object with the rates under rates, conversion_rates, quotes or data. */
export function readRates(x: any, base: string): { day: string; rates: Record<string, number> } | null {
  const out: Record<string, number> = {}; let day = ''; const isDay = (v: unknown) => real(String(v).slice(0, 10)) && Date.parse(String(v).slice(0, 10)) < Date.now() + 2 * 86400_000 ? String(v).slice(0, 10) : '', put = (k: string, v: unknown) => { let c = k.toUpperCase(); if (c.length === 6 && c.startsWith(base)) c = c.slice(3); const w = typeof v === 'object' && v ? (v as any).value : v, n = typeof w === 'number' || typeof w === 'string' && /^\d+(\.\d+)?(e-?\d+)?$/i.test(w) ? Number(w) : 0; if (CODE.test(c) && c !== base && n >= LEAST && n < MOST) out[c] = n };
  if (Array.isArray(x)) for (const r of x) { if (String(r?.base).toUpperCase() !== base) continue; put(String(r.quote), r.rate); day = isDay(r.date) > day ? isDay(r.date) : day }
  else if (x && typeof x === 'object') { const from = x.base || x.base_code || x.source; if (typeof from === 'string' && CODE.test(from.toUpperCase()) && from.toUpperCase() !== base) return null; const l = x[base.toLowerCase()] || x.rates || x.conversion_rates || x.quotes || x.data; if (l && typeof l === 'object') for (const [k, v] of Object.entries(l)) put(k, v); const at = Number(x.time_last_update_unix || x.timestamp); day = isDay(x.date) || (at > 1e9 && at < 4e9 ? new Date(at * 1000).toISOString().slice(0, 10) : '') }
  const now = dayNow(); return Object.keys(out).length ? { day: !day || day > now ? now : day, rates: out } : null;
}
/** Currencies worth keeping: the common ones, those of the clients, and those that the agency typed once. Two hundred others would only fill the tables. */
const wanted = async (q: Q, ag: string) => new Set([...KEEP, ...(await q.all(`select distinct upper(profile->>'currency') as c from accounts where agency_id = $1 union select distinct quote from mz_rates where agency_id = $1`, [ag])).map(x => x.c as string).filter(c => CODE.test(c || ''))]);
const KEEP = ['USD', 'EUR', 'GBP', 'BDT', 'INR', 'AED', 'SAR', 'PKR', 'IDR', 'CNY', 'CAD', 'AUD', 'BRL', 'MXN', 'NGN', 'ZAR', 'JPY', 'CHF', 'SGD', 'MYR', 'TRY', 'EGP', 'KWD', 'QAR', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'THB', 'PHP', 'KES', 'LKR', 'NPR', 'HKD', 'KRW', 'TWD', 'VND', 'CZK', 'HUF', 'RON', 'ILS', 'CLP', 'COP', 'PEN', 'ARS', 'GHS', 'UGX', 'TZS', 'MAD', 'OMR', 'BHD', 'JOD', 'UAH'];
/** Fetches the rates of one agency. Returns why it did not work, or null. */
export async function pull(ag: string): Promise<string | null> {
  const s = await tx(SYS, q => q.one(`update mz_rate_set set tried_at = now() where agency_id = $1 and mode = 'Fetched' returning *`, [ag])); if (!s) return null; const urls = s.source === 'own' ? [s.url || ''] : SOURCES[s.source as 'open'].urls; let why = 'The source gave no rates for this currency';
  const key = s.key_enc ? open(s.key_enc, about(ag)) : '', fill = (u: string) => u.replaceAll('{base}', s.base).replaceAll('{base_small}', s.base.toLowerCase()).replaceAll('{key}', encodeURIComponent(key));
  for (const u of urls) try {
    const r = await fetchFrom(fill(u), { headers: { accept: 'application/json', ...(s.source === 'own' && s.head && key ? { [s.head]: key } : {}) }, ms: 20_000, max: 2_000_000 }); if (!r.ok) { why = `The source answered with error ${r.status}`; continue } let x: any; try { x = JSON.parse(r.data.toString('utf8')) } catch { why = 'The answer of the source could not be read'; continue }
    const got = readRates(x, s.base); if (!got) { why = 'The source gave no rates for this currency'; continue }
    return await tx(SYS, async q => {
      const w = await wanted(q, ag), l = Object.entries(got.rates).filter(([c]) => w.has(c)); await q.all(`insert into mz_rates (agency_id, base, quote, day, rate, source) select $1, $2, x.c, $3, x.r, $4 from unnest($5::text[], $6::numeric[]) x(c, r) on conflict (agency_id, base, quote, day) do update set rate = excluded.rate, source = excluded.source, at = now() where mz_rates.source <> 'Typed'`, [ag, s.base, got.day, s.source === 'open' ? 'Currency API' : s.source === 'ecb' ? 'Frankfurter' : new URL(s.url).hostname, l.map(x => x[0]), l.map(x => x[1])]);
      await q.all('update mz_rate_set set got_at = now(), error = null where agency_id = $1', [ag]); return null;
    }).then(async () => (await revalue(ag), null));
  } catch (e) { why = /address|round/.test((e as Error).message) ? (e as Error).message : 'The source did not answer' }
  await tx(SYS, q => q.all('update mz_rate_set set error = $2 where agency_id = $1', [ag, why])); return why;
}
/** Open deals in another currency follow the newest rate. Won and lost ones keep the rate of their last change. This is no news about the deal, so nobody is told. */
export async function revalue(ag: string) {
  for (const a of await tx(SYS, q => q.all(`select id, coalesce(upper(profile->>'currency'), 'USD') as cur from accounts where agency_id = $1`, [ag]))) await tx({ scope: 'account', agency: ag, account: a.id }, async q => {
    const l = await q.all(`select distinct own_currency as c from deals where status = 'Open' and own_currency is not null`); if (l.length) await q.all(`select set_config('app.quiet', 'on', true)`);
    for (const { c } of l) { const r = await rateOf(q, ag, c, a.cur); if (r) await q.all(`update deals set value = least(round(own_value * $2::numeric, 2), 999999999999), own_rate = $2, own_day = $3 where own_currency = $1 and status = 'Open' and (own_rate, own_day) is distinct from ($2::numeric, $3::date)`, [c, r.rate, r.day]) }
  }).catch(e => console.error('rates:', e.message));
}
export type Rate = { rate: number; day: string; source: string };
export const rateOf = async (q: Q, ag: string, from: string, to: string, day = dayNow()): Promise<Rate | null> => await q.one<Rate>('select rate::float8 as rate, day::text as day, source from mz_rate($1, $2, $3, $4::date)', [ag, from, to, day]) || null;
/** Every currency that an amount in this one can be shown in. */
export const reach = async (q: Q, ag: string, from: string) => (await q.all<{ c: string }>(`select c from (select distinct quote as c from mz_rates where agency_id = $1 union select distinct base from mz_rates where agency_id = $1) x where c <> $2 and exists (select 1 from mz_rate($1, $2, c, current_date)) order by c`, [ag, from])).map(x => x.c);
export type Fx = { from: string; list: string[]; want: string; rate: number; day: string; source: string; left?: string[] };
/** What a screen needs to show its amounts in another currency. */
export async function fx(q: Q, ag: string, from: string, want?: unknown, day?: string): Promise<Fx> {
  const list = await reach(q, ag, from), to = list.includes(String(want)) ? String(want) : from, r = to === from ? null : await rateOf(q, ag, from, to, day); return { from, list, want: r ? to : from, rate: r?.rate ?? 1, day: r?.day || '', source: r?.source || '' };
}
/** Currencies of payments that could not be counted, because no rate is known. */
export const leftOut = async (q: Q, ag: string, from: string) => (await q.all(`select c from (select distinct currency as c from payments where status in ('Paid', 'Refunded') union select distinct currency from bk_orders where not test) x where c <> $2 and not exists (select 1 from mz_rate($1, c, $2, current_date)) order by c`, [ag, from])).map(x => x.c as string);
const times = (r: number, dec: number) => (v: any) => typeof v === 'number' ? Math.round(v * r * 10 ** dec) / 10 ** dec : v, table = (t: Table, f: (v: any) => any): Table => ({ cols: t.cols, rows: t.rows.map(l => l.map((v, i) => t.cols[i]?.[1] === 'money' ? f(v) : v)) });
const chart = (c: any, f: (v: any) => any) => c.f !== 'money' ? c : { ...c, ...(c.series ? { series: c.series.map((s: any) => ({ ...s, v: s.v.map(f) })) } : {}), ...(c.rows ? { rows: c.rows.map((r: any) => [r[0], f(r[1]), ...r.slice(2)]) } : {}) };
export const turnReport = (x: Report, r: Fx): Report => { if (r.want === r.from) return x; const f = times(r.rate, draw.mdec(r.want)); return { ...x, stats: x.stats.map(s => s.f === 'money' ? { ...s, v: f(s.v), ...(s.prev === undefined ? {} : { prev: f(s.prev) }) } : s), charts: x.charts.map(c => chart(c, f)), table: table(x.table, f) } };
export const turnPart = (x: Shown, r: Fx): Shown => { if (r.want === r.from) return x; const f = times(r.rate, draw.mdec(r.want)); return { ...x, ...(x.f === 'money' && x.v !== undefined ? { v: f(x.v), prev: f(x.prev) } : {}), ...(x.chart ? { chart: chart(x.chart, f) } : {}), ...(x.table ? { table: table(x.table, f) } : {}) } };
/** Income of many accounts in many currencies, each as one sum. */
export async function oneCur(q: Q, ag: string, want: unknown, l: Record<string, number>[][]) {
  const have = [...new Set(l.flat().flatMap(x => Object.keys(x)))], set = await q.one('select base from mz_rate_set'), list = (await q.all(`select distinct quote as c from mz_rates union select distinct base from mz_rates order by 1`)).map(x => x.c as string), to = CODE.test(String(want)) && (list.includes(String(want)) || have.includes(String(want))) ? String(want) : '';
  if (!to) return { list, want: '', rates: [], left: [], sums: [], total: [0, 0], base: set?.base || '' }; const R: Record<string, Rate | null> = {}; for (const c of have) R[c] = await rateOf(q, ag, c, to); const add = (x: Record<string, number>) => Math.round(Object.entries(x).reduce((n, [c, v]) => n + (R[c] ? v * R[c]!.rate * 10 ** (draw.mdec(to) - draw.mdec(c)) : 0), 0)), sums = l.map(p => p.map(add)), sum = (a: number[]) => a.reduce((n, x) => n + x, 0);
  return { list, want: to, base: set?.base || '', rates: have.filter(c => c !== to && R[c]).map(c => ({ from: c, ...R[c]! })), left: have.filter(c => !R[c]), sums: sums[0]!, total: [sum(sums[0]!), sum(sums[1] || [])] };
}
/** The value of a deal as it was typed: in the currency of the account, or in another one with the rate of today. */
export async function dealValue(q: Q, ag: string, cur: string, n: number, v: unknown, old?: any) {
  if (v === undefined && old?.own_currency && n === Number(old.value)) return { value: n, own: [old.own_value, old.own_currency, old.own_rate, old.own_day] };
  const c = v ? code(v) : cur; if (c === cur) return { value: n, own: [null, null, null, null] }; const r = old?.status !== 'Open' && old?.own_currency === c && old.own_rate ? { rate: Number(old.own_rate), day: old.own_day } : await rateOf(q, ag, c, cur); if (!r) return fail(400, `There is no exchange rate from ${c} to ${cur} yet. An admin of the agency can add it under Exchange rates.`, 'currency'); const value = Math.round(n * r.rate * 100) / 100; if (value >= 1e12) fail(400, 'Enter an amount', 'value'); return { value, own: [n, c, r.rate, r.day] };
}

/** Once an hour: each agency that fetches gets new rates when the last try is 20 hours old, or 3 hours after one that failed. */
export async function rateRound() {
  let n = 0; for (const s of await tx(SYS, q => q.all(`select r.agency_id from mz_rate_set r join agencies a on a.id = r.agency_id and a.status = 'Active' where r.mode = 'Fetched' and (r.tried_at is null or r.tried_at < now() - case when r.error is null then interval '20 hours' else interval '3 hours' end) limit 500`))) if (!await pull(s.agency_id)) n++; return n;
}
export default async function (app: FastifyInstance) {
  const B = '/api/agency/rates', at = (c: any) => ({ agency: c.agency.id });
  app.get(B, async r => {
    const c = await agency(r); return await tx(c.scope, async q => { const s = await q.one('select mode, base, source, url, head, key_enc is not null as key, error, tried_at, got_at from mz_rate_set') || { mode: 'Typed', base: 'USD', source: 'open', url: '', head: '', key: false }, l = await q.all(`select distinct on (quote) quote, base, day::text as day, rate::float8 as rate, source from mz_rates where base = $1 order by quote, day desc`, [s.base]);
      return { set: s, rows: l, sources: Object.entries(SOURCES).map(([k, x]) => [k, x.n]), used: (await q.all(`select coalesce(upper(profile->>'currency'), 'USD') as c, count(*)::int as n from accounts group by 1 order by 2 desc`)).filter(x => CODE.test(x.c)), missing: [...new Set((await q.all(`select distinct coalesce(upper(profile->>'currency'), 'USD') as c from accounts`)).map(x => x.c as string).filter(x => CODE.test(x) && x !== s.base && !l.some(y => y.quote === x)))] }; });
  });
  app.get(B + '/:quote', async r => { const c = await agency(r), quote = code((r.params as any).quote); return await tx(c.scope, async q => { const s = await q.one('select base from mz_rate_set'), base = s?.base || 'USD'; return { base, quote, rows: await q.all('select day::text as day, rate::float8 as rate, source from mz_rates where base = $1 and quote = $2 order by day desc limit 400', [base, quote]) } }) });
  app.put(B, async r => {
    const c = await agency(r), b = r.body as any, mode = oneOf(b?.mode, ['Typed', 'Fetched'] as const, 'how the rates come'), base = code(b.base, 'base'), source = oneOf(b.source || 'open', ['open', 'ecb', 'own'] as const, 'a source'), own = mode === 'Fetched' && source === 'own', url = own ? String(b.url || '').trim() : null, head = own ? maybe(b.head, 'head', 60) : null, key = own && b.key ? String(b.key).trim().slice(0, 500) : null;
    if (own) { let u: URL; try { u = new URL(url!.replace(/\{(base|base_small|key)\}/g, 'x')) } catch { return fail(400, 'Enter an address that begins with https', 'url') } if (u.protocol !== 'https:' || u.username || url!.length > 500) fail(400, 'Enter an address that begins with https', 'url'); if (!/\{base(_small)?\}/.test(url!)) fail(400, 'Write {base} in the address where the currency belongs', 'url'); if (head && !/^[A-Za-z][A-Za-z0-9-]*$/.test(head) || head && /^(host|cookie|content-length|connection|transfer-encoding)$/i.test(head)) fail(400, 'This is no name of a header', 'head') }
    await tx(c.scope, async q => { const old = await q.one('select * from mz_rate_set for update'), keep = own && !key && old?.url === url ? old?.key_enc : null; await q.all(`insert into mz_rate_set (agency_id, mode, base, source, url, head, key_enc) values ($1, $2, $3, $4, $5, $6, $7) on conflict (agency_id) do update set mode = excluded.mode, base = excluded.base, source = excluded.source, url = excluded.url, head = excluded.head, key_enc = excluded.key_enc, error = null, updated_at = now()`, [c.agency.id, mode, base, source, url, head, key ? seal(key, about(c.agency.id)) : keep]); await audit(q, r, c.me, 'Changed the exchange rates', mode === 'Typed' ? base : `${base}, ${source}`, at(c)) });
    if (mode === 'Fetched') { await limit('mz-pull:' + c.agency.id, 20, 60); return { error: await pull(c.agency.id) } } return {};
  });
  app.post(B + '/fetch', async r => { const c = await agency(r); await limit('mz-pull:' + c.agency.id, 20, 60); const e = await pull(c.agency.id); if (e) fail(502, e); return {} });
  app.post(B, async r => {
    const c = await agency(r), b = r.body as any, quote = code(b?.quote, 'quote'), rate = Number(String(b.rate ?? '').replace(',', '.')), day = b.day || dayNow(); if (!(rate >= LEAST && rate < MOST)) fail(400, 'Enter a rate above zero', 'rate'); if (!real(String(day)) || day > new Date(Date.now() + 86400_000).toISOString().slice(0, 10) || day < '1990-01-01') fail(400, 'Enter a day that is not in the future', 'day');
    await tx(c.scope, async q => { const base = (await q.one('select base from mz_rate_set'))?.base || 'USD'; if (quote === base) fail(400, 'This is the main currency. Choose another one.', 'quote'); await q.all(`insert into mz_rates (agency_id, base, quote, day, rate, source) values ($1, $2, $3, $4, $5, 'Typed') on conflict (agency_id, base, quote, day) do update set rate = excluded.rate, source = 'Typed', at = now()`, [c.agency.id, base, quote, day, rate]); await audit(q, r, c.me, 'Typed an exchange rate', `1 ${base} = ${rate} ${quote}, ${day}`, at(c)) }); await revalue(c.agency.id); return {};
  });
  app.delete(B + '/:quote/:day', async r => { const c = await agency(r), z = r.params as any, quote = code(z.quote); if (z.day !== 'all' && !/^\d{4}-\d\d-\d\d$/.test(z.day)) fail(404, 'Not found'); await tx(c.scope, async q => { const base = (await q.one('select base from mz_rate_set'))?.base || 'USD'; if (!(await q.all(`delete from mz_rates where base = $1 and quote = $2 and ($3 = 'all' or day::text = $3) returning 1`, [base, quote, z.day])).length) fail(404, 'Not found'); await audit(q, r, c.me, 'Deleted an exchange rate', `${quote}, ${z.day}`, at(c)) }); return {} });
  app.get('/api/accounts/:acc/fx', async r => { const c = await account(r); return await tx(c.scope, q => fx(q, c.agency.id, c.account.profile?.currency || 'USD', (r.query as any).cur)) });
}
