// Visits of pages, forms and connected websites. Nothing is stored in the browser of a visitor. They are told apart by a hash that changes every day, and what it was made with is deleted.
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { tx, type Q } from '../db.ts';
import { hostOf, isId, limit } from '../http.ts';
import type { At } from '../fill.ts';
import { maker } from '../routes/designs.ts';
import { active, placeOf } from '../routes/public.ts';

const SYS = { scope: 'system' } as const; let salt: { day: string; v: Buffer } | null = null;
async function saltOf(day: string) { if (salt?.day === day) return salt.v; const v = await tx(SYS, async q => { await q.all('insert into visit_salts (day) values ($1) on conflict do nothing', [day]); return (await q.one('select salt from visit_salts where day = $1', [day]))!.salt as Buffer }); salt = { day, v }; return v }
export const who = async (r: FastifyRequest, at: At) => createHash('sha256').update(await saltOf(new Date().toISOString().slice(0, 10))).update(`${at.account}|${r.ip}|${r.headers['user-agent'] || ''}`).digest().subarray(0, 16);
const BOT = /bot|crawl|spider|slurp|preview|headless(?!chrome)|lighthouse|facebookexternalhit|curl|wget|python|monitor|uptime/i;
export const device = (ua: string) => /ipad|tablet|kindle|silk|android(?!.*mobile)/i.test(ua) ? 'Tablet' : /mobi|iphone|ipod|android/i.test(ua) ? 'Phone' : 'Computer';
export const browser = (ua: string) => /edg(e|a|ios)?\//i.test(ua) ? 'Edge' : /opr\/|opera/i.test(ua) ? 'Opera' : /samsungbrowser/i.test(ua) ? 'Samsung Internet' : /firefox|fxios/i.test(ua) ? 'Firefox' : /chrome|crios|chromium/i.test(ua) ? 'Chrome' : /safari/i.test(ua) ? 'Safari' : 'Other';
const NAMES: [RegExp, string][] = [[/(^|\.)google\./, 'Google'], [/(^|\.)bing\.com$/, 'Bing'], [/duckduckgo\.com$/, 'DuckDuckGo'], [/yahoo\./, 'Yahoo'], [/(^|\.)(facebook|fb)\.(com|me)$/, 'Facebook'], [/instagram\.com$/, 'Instagram'], [/linkedin\.com$|lnkd\.in$/, 'LinkedIn'], [/(^|\.)(twitter|x)\.com$|(^|\.)t\.co$/, 'X'], [/youtube\.com$|youtu\.be$/, 'YouTube'], [/tiktok\.com$/, 'TikTok'], [/whatsapp\.com$|wa\.me$/, 'WhatsApp'], [/pinterest\./, 'Pinterest'], [/chatgpt\.com$|openai\.com$/, 'ChatGPT'], [/perplexity\.ai$/, 'Perplexity']];
/** Where somebody came from: what the link says, else the site that sent them. Empty means they typed the address or it is not known. */
export function sourceOf(from: unknown, query: unknown, own: string[]) {
  let q = new URLSearchParams(); try { q = new URLSearchParams(String(query || '').slice(0, 1000)) } catch {} const clean = (s: string | null) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 80), campaign = clean(q.get('utm_campaign')), tag = clean(q.get('utm_source')); let host = ''; try { host = new URL(String(from || '')).hostname.toLowerCase().replace(/^www\./, '') } catch {}
  const name = (h: string) => NAMES.find(([re]) => re.test(h))?.[1] || h.slice(0, 80); if (tag) return { source: name(tag.toLowerCase()) === tag.toLowerCase() ? tag[0]!.toUpperCase() + tag.slice(1) : name(tag.toLowerCase()), campaign }; if (q.get('gclid')) return { source: 'Google Ads', campaign }; if (q.get('fbclid') && !host) return { source: 'Facebook', campaign }; return { source: host && !own.includes(host) ? name(host) : '', campaign };
}
async function note(r: FastifyRequest, at: At, kind: 'page' | 'form' | 'website', ref: string, b: any, own: string[]) {
  const ua = String(r.headers['user-agent'] || '').slice(0, 500); if (!ua || BOT.test(ua)) return; let path = String(b?.path || '/').split(/[?#]/)[0]!.replace(/[\u0000-\u001f"<>]/g, '').slice(0, 300) || '/'; if (!path.startsWith('/')) path = '/' + path; const s = sourceOf(b?.from, b?.q, own), cc = process.env.TRUST_PROXY === 'on' ? String(r.headers['cf-ipcountry'] || '').toUpperCase() : '', h = await who(r, at);
  await tx({ scope: 'account', agency: at.agency, account: at.account }, q => q.all('insert into web_visits (agency_id, account_id, kind, ref, path, source, campaign, device, browser, country, who) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)', [at.agency, at.account, kind, ref, kind === 'website' ? own[0]! + path : path, s.source, s.campaign, device(ua), browser(ua), /^[A-Z]{2}$/.test(cc) && cc !== 'XX' ? cc : '', h]));
}
/** A form was sent or something was bought: the last page this visitor saw today gets the credit. */
export const converted = async (r: FastifyRequest, at: At) => { try { const h = await who(r, at); await tx({ scope: 'account', agency: at.agency, account: at.account }, q => q.all(`update web_visits set sent = true where id = (select id from web_visits where who = $1 and at > now() - interval '1 day' order by at desc limit 1)`, [h])) } catch (e) { console.error('visit:', (e as Error).message) } };
export async function tidyVisits() { await tx(SYS, async q => { await q.all(`delete from visit_salts where day < (now() at time zone 'utc')::date`); await q.all(`delete from web_visits where at < now() - interval '400 days'`) }) }

/** Everything the screen shows about a time. */
export async function report(q: Q, zone: string, days: number, kind: string, ref: string) {
  const v = [days, zone, ['page', 'form', 'website'].includes(kind) ? kind : null, isId(ref) ? ref : null], W = `at >= ((now() at time zone $2)::date - $1::int + 1)::timestamp at time zone $2 and ($3::text is null or kind = $3) and ($4::uuid is null or ref = $4)`, unit = days > 45 ? 'week' : 'day';
  const top = (col: string, n = 8) => q.all(`select ${col} as name, count(*)::int as n from web_visits where ${W} group by 1 order by 2 desc, 1 limit ${n}`, v);
  const sum = (await q.one(`select count(*)::int as visits, count(distinct (who, (at at time zone 'utc')::date))::int as people, count(*) filter (where sent)::int as sent from web_visits where ${W}`, v))!, before = (await q.one(`select count(*)::int as visits from web_visits where at >= ((now() at time zone $2)::date - 2 * $1::int + 1)::timestamp at time zone $2 and at < ((now() at time zone $2)::date - $1::int + 1)::timestamp at time zone $2 and ($3::text is null or kind = $3) and ($4::uuid is null or ref = $4)`, v))!;
  const line = await q.all(`select to_char(d, 'YYYY-MM-DD') as d, coalesce(x.n, 0)::int as n, coalesce(x.s, 0)::int as sent from generate_series(date_trunc('${unit}', (now() at time zone $2)::date - $1::int + 1), (now() at time zone $2)::date, interval '1 ${unit}') d left join (select date_trunc('${unit}', at at time zone $2) as t, count(*) as n, count(*) filter (where sent) as s from web_visits where ${W} group by 1) x on x.t = d order by d`, v);
  const forms = (await q.one(`select count(*)::int as n from form_entries where state = 'ok' and at >= ((now() at time zone $2)::date - $1::int + 1)::timestamp at time zone $2 and ($3::uuid is null or form_id = $3 or design_id = $3)`, [days, zone, v[3]]))!.n;
  return { ...sum, before: before.visits, forms, unit, line, sources: await top('source'), campaigns: (await top('campaign')).filter(x => x.name), devices: await top('device', 4), browsers: await top('browser', 6), countries: (await top('country', 12)).filter(x => x.name), pages: await q.all(`select path, kind, count(*)::int as visits, count(distinct (who, (at at time zone 'utc')::date))::int as people, count(*) filter (where sent)::int as sent from web_visits where ${W} group by 1, 2 order by 3 desc, 1 limit 100`, v) };
}
export async function visits(app: FastifyInstance) {
  app.get('/api/accounts/:acc/web/visits', async r => { const c = await maker(r), b = r.query as any, days = [7, 30, 90, 365].includes(Number(b.days)) ? Number(b.days) : 90; return await tx(c.scope, async q => ({ days, ...await report(q, c.account.timezone, days, String(b.kind || ''), String(b.ref || '')), sites: await q.all('select id, url from sites order by url') })) });
  app.post('/api/public/visit', async r => {
    const b = r.body as any; if (!isId(b?.ref)) return {}; await limit('visit:' + r.ip, 300, 10); const s = await placeOf(r), x = await tx({ scope: 'agency', agency: s.agency.id }, async q => { for (const [t, k] of [['designs', 'page'], ['forms', 'form']] as const) { const d = await q.one(`select account_id from ${t} where id = $1 and is_on and deleted_at is null and ($2::uuid is null or account_id = $2)`, [b.ref, s.kind === 'pages' ? s.account : null]); if (d) return { kind: k as 'page' | 'form', account: d.account_id as string } } return null }); if (!x) return {};
    const at = { agency: s.agency.id, account: x.account }; await active(at); await note(r, at, x.kind, b.ref, b, [hostOf(r).replace(/^www\./, '')]); return {};
  });
  /** A website somewhere else. The address of the page that asks must be the connected one. */
  app.post('/s/:key/visit', async (r, p) => {
    const k = String((r.params as any).key), s = /^[a-z0-9]{24}$/.test(k) ? await tx({ scope: 'auth' }, q => q.one(`select s.id, s.url, s.agency_id, s.account_id from sites s join accounts a on a.id = s.account_id and a.status = 'Active' where s.key = $1`, [k])) : null; if (!s) return p.status(204).send(); await limit('visit:' + r.ip, 300, 10);
    const host = (x: string) => x.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/:].*$/, '').toLowerCase(), own = host(s.url); if (host(String(r.headers.origin || '')) === own) { let b: any = r.body; if (typeof b === 'string') try { b = JSON.parse(b.slice(0, 5000)) } catch { b = {} } await note(r, { agency: s.agency_id, account: s.account_id }, 'website', s.id, b, [own]) } return p.status(204).send();
  });
}
