// Connecting outside services: keys of the agency at Google and others, sign-in, and logins with a key.
import { googleBack } from '../bits/login.ts';
import { appsOff } from '../agencies/agency.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { baseHost, urlFor } from '../config.ts';
import { seal, sha, sign, unsign } from '../crypto.ts';
import { tx } from '../db.ts';
import { appKeys, back, exchange, keep, PROVIDERS, secretOf, SERVICES, signIn, use, type At, type Row } from '../connections.ts';
import { CARDS } from '../registry.ts';
import { account, agency, audit, fail, hostOf, id, isId, limit, me, oneOf, platform, text } from '../http.ts';

type Ctx = { at: At; me: { id: string; name: string; session: string }; scope: any; admin: boolean; level: 'account' | 'agency' };
export default async function (app: FastifyInstance) {
  for (const level of ['account', 'agency'] as const) {
    const B = level === 'account' ? '/api/accounts/:acc/connections' : '/api/agency/connections';
    const ctx = async (r: FastifyRequest): Promise<Ctx> => { if (level === 'account') { const c = await account(r); return { at: { agency: c.agency.id, account: c.account.id }, me: c.me, scope: c.scope, admin: c.admin, level } } const c = await agency(r); return { at: { agency: c.agency.id, account: null }, me: c.me, scope: c.scope, admin: true, level } };
    const may = (c: Ctx, k: unknown) => { const kind = oneOf(k, Object.keys(SERVICES), 'a service'), s = SERVICES[kind]!; if ((s.level || 'account') !== level && s.level !== 'both') fail(404, 'Not found'); if (!s.own && !c.admin) fail(403, 'Only an admin of this account can do this'); return { kind, s } };
    app.get(B, async r => {
      const c = await ctx(r); return await tx(c.scope, async q => {
        const off = c.at.account ? await appsOff(q, c.at.agency, c.at.account) : new Set<string>(), rows = await q.all('select id, kind, label, config, error, checked_at, created_at, user_id from connections order by created_at'), have: Record<string, boolean> = {}; for (const p of Object.keys(PROVIDERS)) have[p] = !!await appKeys(q, p);
        return { services: Object.entries(SERVICES).filter(([, s]) => !s.hidden && ((s.level || 'account') === level || s.level === 'both')).filter(([kind]) => !off.has(kind) || rows.some(x => x.kind === kind)).map(([kind, s]) => ({ kind, name: s.name, about: s.about, icon: s.icon, own: !!s.own, approval: s.approval || null, provider: s.oauth?.provider || null, ready: !s.oauth || have[s.oauth.provider], keys: s.keys || [], rows: rows.filter(x => x.kind === kind && (!s.own || c.admin || x.user_id === c.me.id)).map(x => ({ ...x, mine: x.user_id === c.me.id })) })) };
      });
    });
    app.post(B + '/:kind', async r => {
      const c = await ctx(r), { kind, s } = may(c, (r.params as any).kind), b = r.body as any; await limit('connect:' + c.me.id, 30, 10);
      if (c.at.account && (await tx(c.scope, q => appsOff(q, c.at.agency, c.at.account!))).has(kind)) return fail(403, 'Your agency has turned this service off');
      if (s.done) return fail(404, 'Not found'); if (s.oauth) { const k = await tx(c.scope, q => appKeys(q, s.oauth!.provider)); if (!k) return fail(400, 'The agency has to enter the keys for this provider first'); const go = String(b?.back || '').replace(/[^\w/-]/g, '').slice(0, 80) || (level === 'account' ? 'set-integrations' : 'a-api'); return { url: signIn(s.oauth.provider, k.id, s.oauth.scope, sign({ k: 'connect', s: c.me.session, h: hostOf(r), at: c.at, kind, go }, 15 * 60_000)) } }
      const secret: any = {}, conf: any = {}; for (const [k, l, hidden] of s.keys || []) (hidden ? secret : conf)[k] = text(b?.[k], l, 4000, 1, k); let x; try { x = await keep(c.at, kind, secret, conf, s.own ? c.me.id : null) } catch (e) { return fail(400, (e as Error).message) }
      await tx(c.scope, q => audit(q, r, c.me, 'Connected a service', s.name, { agency: c.at.agency, account: c.at.account || undefined })); return x;
    });
    app.post(B + '/finish', async r => {
      const c = await ctx(r), b = r.body as any, m = await me(r), st = unsign(String(b?.state || '')); if (!st || st.k !== 'connect' || st.s !== m.session || st.h !== hostOf(r) || st.at.agency !== c.at.agency || (st.at.account || null) !== (c.at.account || null)) return fail(400, 'This sign-in has expired. Start again.');
      const { kind, s } = may(c, st.kind); await limit('connect:' + sha(String(b.state)).toString('hex'), 1, 20); const from = new URLSearchParams(String(b.back || '').slice(0, 4000)); let x; try { const login = s.login ? await s.login(c.at, from, st) : await tx(c.scope, q => exchange(q, s.oauth!.provider, String(b.code || ''), String(b.state))), conf = s.conf ? s.conf(from, (await tx(c.scope, q => appKeys(q, s.oauth!.provider)))?.extra || {}) : {}; x = s.done ? await s.done(c.at, login, c.me.id, st) : await keep(c.at, kind, login, conf, s.own ? c.me.id : null) } catch (e) { return fail(400, (e as Error).message) }
      await tx(c.scope, q => audit(q, r, c.me, 'Connected a service', s.name, { agency: c.at.agency, account: c.at.account || undefined })); return { ...x, name: s.name };
    });
    const one = async (c: Ctx, r: FastifyRequest) => { const x = await tx(c.scope, q => q.one<Row>('select * from connections where id = $1', [id((r.params as any).id)])); if (!x || (!c.admin && x.user_id !== c.me.id)) return fail(404, 'Not found'); return x };
    app.post(B + '/:id/test', async r => { const c = await ctx(r), x = await one(c, r); await limit('connect:' + c.me.id, 30, 10); let error: string | null = null; try { await SERVICES[x.kind]?.check?.(use(c.at, x, secretOf(x))) } catch (e) { error = (e as Error).message } await tx(c.scope, q => q.all('update connections set error = $2, checked_at = now() where id = $1', [x.id, error])); return error ? fail(400, error) : {} });
    app.delete(B + '/:id', async r => { const c = await ctx(r), x = await one(c, r); await tx(c.scope, async q => { await q.all('delete from connections where id = $1', [x.id]); await audit(q, r, c.me, 'Disconnected a service', SERVICES[x.kind]?.name || x.kind, { agency: c.at.agency, account: c.at.account || undefined }) }); return {} });
  }
  /** What all modules know about one contact. */
  app.get('/api/accounts/:acc/contacts/:id/more', async r => { const c = await account(r), i = id((r.params as any).id), at = { agency: c.agency.id as string, account: c.account.id as string }; return await tx(c.scope, async q => { if (!await q.one('select 1 from contacts where id = $1 and ($2::uuid is null or owner_id = $2)', [i, c.onlyMine ? c.me.id : null])) return fail(404, 'Not found'); const l = []; for (const f of Object.values(CARDS)) { const x = await f(q, at, i); if (x) l.push(x) } return l }) });

  /** Every provider sends people back to this one address on the main domain. The same login must finish it on its own address. */
  app.get('/oauth/back', async (r, p) => { const q = r.query as any, st = unsign(String(q.state || '')); if (st?.k === 'portal' && hostOf(r) === baseHost) return await googleBack(p, st, q); if (!st || st.k !== 'connect' || hostOf(r) !== baseHost || (st.at.account && !isId(st.at.account))) return fail(400, 'This sign-in has expired. Start again.'); return p.redirect(`${urlFor(st.h)}/#connect-back/${encodeURIComponent(st.go)}?${new URLSearchParams({ account: st.at.account || '', code: String(q.auth_code || q.code || ''), error: String(q.error || ''), state: String(q.state), ...(SERVICES[st.kind]?.conf || SERVICES[st.kind]?.login ? { back: r.url.split('?')[1] || '' } : {}) })}`) });

  /* Keys of the program that the agency or the platform registered */
  for (const level of ['agency', 'platform'] as const) {
    const B = `/api/${level}/app-keys`, ctx = async (r: FastifyRequest) => { if (level === 'agency') { const c = await agency(r); return { me: c.me, scope: c.scope, ag: c.agency.id as string | null } } const c = await platform(r); return { me: c.me, scope: c.scope, ag: null } };
    app.get(B, async r => { const c = await ctx(r); return await tx(c.scope, async q => { const l = await q.all('select id, provider, client_id, agency_id, extra from app_keys'); return { back: back(), providers: Object.entries(PROVIDERS).filter(([, p]) => !p.same).map(([k, p]) => { const own = l.find(x => x.provider === k && x.agency_id === c.ag); return { kind: k, name: p.name, site: p.site, client_id: own?.client_id || null, ...(p.extra ? { extra: p.extra.map(([n, label, how, help, choices]) => ({ n, label, how, help, choices, v: how === 'secret' ? !!own?.extra[n] : own?.extra[n] ?? null })) } : {}), ...(p.hook && own ? { hook: urlFor(baseHost) + p.hook(own.id) } : {}), above: !own && l.some(x => x.provider === k), uses: Object.values(SERVICES).filter(s => s.oauth && (PROVIDERS[s.oauth.provider]?.same || s.oauth.provider) === k).map(s => s.name) } }) } }) });
    app.put(B + '/:provider', async r => { const c = await ctx(r), b = r.body as any, p = oneOf((r.params as any).provider, Object.keys(PROVIDERS).filter(k => !PROVIDERS[k]!.same), 'a provider'), cid = text(b?.client_id, 'client ID', 300, 5, 'client_id'), P = PROVIDERS[p]!, had = P.extra && !String(b?.secret || '').trim() ? await tx(c.scope, q => q.one('select 1 from app_keys where provider = $1 and agency_id is not distinct from $2 and client_id = $3', [p, c.ag, cid])) : null, s = had ? null : text(b?.secret, 'client secret', 500, 5, 'secret'); await tx(c.scope, async q => { const x = (await q.one(`insert into app_keys (agency_id, provider, client_id, secret_enc) values ($1, $2, $3, '') on conflict (agency_id, provider) do update set client_id = excluded.client_id returning id`, [c.ag, p, cid]))!; if (s) await q.all('update app_keys set secret_enc = $2 where id = $1', [x.id, seal(s, 'app:' + x.id)]); const more = Object.fromEntries((P.extra || []).flatMap(([n, l, how, , choices]) => { const v = String(b?.[n] || '').trim(); return !v ? [] : how === 'select' ? [[n, oneOf(v, choices!.map(z => z[0]), l)]] : [[n, seal(text(v, l, 500, 5, n), `app:${x.id}:${n}`)]] })); if (P.extra) await q.all('update app_keys set extra = extra || $2::jsonb where id = $1', [x.id, JSON.stringify(more)]); await audit(q, r, c.me, 'Saved provider keys', PROVIDERS[p]!.name, { agency: c.ag || undefined }) }); return {} });
    app.delete(B + '/:provider', async r => { const c = await ctx(r); await tx(c.scope, q => q.all('delete from app_keys where provider = $1 and agency_id is not distinct from $2', [String((r.params as any).provider), c.ag])); return {} });
  }
}
