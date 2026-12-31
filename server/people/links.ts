// Tracked links: a short address that counts who opened it, knows for whom it was sent, and can start an automation.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { crud } from '../crud.ts';
import { tx } from '../db.ts';
import { account, fail, Fail, id, limit, text } from '../http.ts';
import { homeOf, merge, values } from '../fill.ts';
import { tagsOf } from '../flows.ts';
import { active, missing, placeOf } from '../routes/public.ts';
import { whose } from './who.ts';

const BOT = /bot\b|crawl|spider|preview|externalhit|slack|whatsapp|telegram|skype|headless|monitor|curl|wget|python|proofpoint|barracuda|mimecast/i, CODE = () => [...randomBytes(8)].map(b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
const web = (v: unknown) => { const s = text(v, 'where it leads', 1000, 1, 'url'), full = /^https?:\/\//i.test(s) ? s : 'https://' + s; try { const u = new URL(full.replace(/\{\{[^{}]*\}\}/g, 'x')); if (/^https?:$/.test(u.protocol) && u.hostname.includes('.') && !u.username && !/^[^/]*\/\/[^/]*\{\{/.test(full)) return full } catch {} return fail(400, 'Enter a full web address', 'url') };
/** The links are in the messages of the whole team. Somebody who sees only the own contacts may use them and add one, not send everybody's customers elsewhere. */
const ours = (c: { onlyMine: boolean }) => c.onlyMine ? fail(403, 'You do not have access to this') : {};
export default async function (app: FastifyInstance) {
  crud(app, {
    path: 'trigger-links', table: 'trigger_links', what: 'a tracked link', own: 'all', search: ['x.name', 'x.url'], select: `x.id, x.name, x.url, x.code, x.tags, x.clicks, x.updated_at, (select count(distinct contact_id)::int from link_clicks c where c.link_id = x.id) as people`,
    read: (b, _q, c, old) => ({ ...(old && ours(c)), name: text(b.name, 'a name', 120, 1, 'name'), url: web(b.url), tags: tagsOf(b.tags), updated_at: new Date(), ...(old ? {} : { code: CODE(), key: randomBytes(16).toString('hex') }) }),
    gone: async (q, c, x) => { ours(c); if (await q.one(`select 1 from workflows where is_on and deleted_at is null and (position($1 in draft::text) > 0 or position($2 in draft::text) > 0)`, [x.id, 'link:' + x.code])) fail(409, 'An automation still uses this link. Take it out there first.') },
    extra: async (q, c) => ({ base: (await homeOf(q, { agency: c.agency.id, account: c.account.id })).base }), max: 1000,
  });
  app.get('/api/accounts/:acc/trigger-links/:id/clicks', async r => { const c = await account(r); return await tx(c.scope, async q => ({
    rows: await q.all(`select k.id, k.name, count(*)::int as n, max(x.created_at) as last from link_clicks x join contacts k on k.id = x.contact_id and k.deleted_at is null where x.link_id = $1 and ($2::uuid is null or k.owner_id = $2) group by k.id order by 4 desc limit 200`, [id((r.params as any).id), c.onlyMine ? c.me.id : null]), unknown: (await q.one('select count(*)::int n from link_clicks where link_id = $1 and contact_id is null', [(r.params as any).id]))!.n,
    days: await q.all(`select to_char(d, 'YYYY-MM-DD') as d, count(x.id)::int as n from generate_series((now() at time zone $2)::date - 29, (now() at time zone $2)::date, interval '1 day') d left join link_clicks x on x.link_id = $1 and (x.created_at at time zone $2)::date = d::date group by 1 order by 1`, [(r.params as any).id, c.account.timezone]) })) });
  const go = async (r: any, p: any) => {
    let s; try { s = await placeOf(r) } catch (e) { if (e instanceof Fail) return missing(p); throw e } const code = String(r.params.code).toLowerCase(), x = /^[a-z0-9]{8}$/.test(code) ? await tx({ scope: 'agency', agency: s.agency.id }, q => q.one('select id, account_id, name, url, key, tags from trigger_links where code = $1 and ($2::uuid is null or account_id = $2)', [code, s.kind === 'pages' ? s.account : null])) : null; if (!x) return missing(p);
    const a = { agency: s.agency.id, account: x.account_id as string }; try { await active(a) } catch { return missing(p) } let url = x.url as string; const them = r.params.who ? whose(x.key, r.params.who) : null, real = r.method === 'GET' && !BOT.test(String(r.headers['user-agent'] || ''));
    const count = real && await limit('link:' + r.ip, 120, 10).then(() => true, () => false);
    await tx({ scope: 'account', ...a }, async q => {
      const k = them && await q.one('select id, tags from contacts where id = $1 and deleted_at is null for update', [them]); if (/\{\{/.test(url)) { const v = k ? await values(q, a, k.id) : {}; url = merge(url, Object.fromEntries(Object.entries(v).map(([n, y]) => [n, encodeURIComponent(y)]))) }
      // Mail programs open a link twice in the same moment. That is one click.
      if (!count || (k && await q.one(`select 1 from link_clicks where link_id = $1 and contact_id = $2 and created_at > now() - interval '3 seconds'`, [x.id, k.id]))) return;
      await q.all('insert into link_clicks (agency_id, account_id, link_id, contact_id) values ($1, $2, $3, $4)', [a.agency, a.account, x.id, k?.id || null]); await q.all('update trigger_links set clicks = clicks + 1 where id = $1', [x.id]); if (!k) return;
      if (x.tags.some((g: string) => !k.tags.includes(g))) await q.all('update contacts set tags = array(select distinct unnest(tags || $2::text[])), updated_at = now() where id = $1', [k.id, x.tags]); await q.all(`select score_for($1, $2, 'link', $3, $4), emit($1, $2, 'link', $3, $4)`, [a.agency, a.account, k.id, { link: x.id, name: x.name, url: x.url }]);
    });
    return p.header('cache-control', 'no-store').header('referrer-policy', 'strict-origin-when-cross-origin').redirect(url, 302);
  };
  app.get('/l/:code', go); app.get('/l/:code/:who', go);
}
