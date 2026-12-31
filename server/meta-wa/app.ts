// The Meta app of the agency or the platform: what it needs besides its two keys, and the addresses that Meta calls.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { baseHost, config, urlFor } from '../config.ts';
import { open } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { agency, audit, fail, limit, platform } from '../http.ts';
import { appToken, graph, verifyWord } from '../meta/graph.ts';

export const WA_FIELDS = 'messages,calls,smb_message_echoes,history,smb_app_state_sync,user_preferences,account_alerts,account_review_update,account_update,business_capability_update,message_template_components_update,message_template_quality_update,message_template_status_update,template_category_update,phone_number_name_update,phone_number_quality_update,security';
/** What each kind of account may tell. The first list is everything that this program understands; the second is what the inbox cannot do without. */
const OBJECTS: [string, string, string, string][] = [
  ['whatsapp_business_account', 'WhatsApp', WA_FIELDS, 'messages,account_update,phone_number_quality_update,phone_number_name_update,message_template_status_update'],
  ['page', 'Facebook pages', 'messages,messaging_postbacks,messaging_optins,messaging_referrals,message_deliveries,message_reads,message_echoes,message_reactions,message_edits,feed,leadgen', 'messages,messaging_postbacks,message_deliveries,message_reads,feed'],
  ['instagram', 'Instagram', 'messages,messaging_postbacks,messaging_seen,messaging_referral,message_reactions,comments,live_comments', 'messages,messaging_postbacks,comments'],
];
export const BASE = () => urlFor(baseHost!), said = async <T>(f: () => Promise<T>, field?: string): Promise<T> => { try { return await f() } catch (e: any) { if (e.known) return fail(400, e.message, field); throw e } };
export type Keys = { id: string; client_id: string; secret: string; extra: any };
const keys = (k: any): Keys | null => k ? { id: k.id, client_id: k.client_id, secret: open(k.secret_enc, 'app:' + k.id), extra: k.extra || {} } : null;
/** The app whose sign-up window is used for the accounts of an agency: its own, else the one of the platform. One without a sign-up configuration comes last. */
export const signKeys = async (q: Q) => keys(await q.one(`select * from app_keys where provider = 'facebook' order by nullif(extra->>'wa_config', '') is null, agency_id is null limit 1`));
export type Sub = { object: string; callback_url?: string; active?: boolean };
export const subs = async (app: { id: string; secret: string }): Promise<Sub[]> => (await graph(appToken(app.id, app.secret), `${app.id}/subscriptions`))?.data || [];
export async function subscribe(app: { id: string; secret: string }, object: string, url: string, word: string, fields: string, least = fields) {
  const go = (f: string) => graph(appToken(app.id, app.secret), `${app.id}/subscriptions`, { form: { object, callback_url: url, verify_token: word, fields: f, include_values: 'true' }, ms: 40_000 });
  try { await go(fields) } catch (e: any) { if (e.code !== 100 || least === fields) throw e; await go(least) }
}

export default async function (app: FastifyInstance) {
  for (const level of ['agency', 'platform'] as const) {
    const B = `/api/${level}/meta-app`, ctx = async (r: FastifyRequest) => { if (level === 'agency') { const c = await agency(r); return { me: c.me, scope: c.scope, ag: c.agency.id as string | null } } const c = await platform(r); return { me: c.me, scope: c.scope, ag: null } };
    const mine = async (c: Awaited<ReturnType<typeof ctx>>) => keys(await tx(c.scope, q => q.one(`select * from app_keys where provider = 'facebook' and agency_id is not distinct from $1`, [c.ag]))) || fail(404, 'Enter the app ID and the app secret first');
    const addr = (k: Keys) => `${BASE()}/hooks/meta/app/${k.id}`;
    app.get(B, async r => { const k = await mine(await ctx(r)); return { client_id: k.client_id, wa_config: k.extra.wa_config || '', login_config: k.extra.login_config || '', hook: addr(k), word: verifyWord(k.id, k.secret), remove: addr(k) + '/delete', back: BASE() + '/oauth/back', base: BASE(), host: baseHost, open: config.https } });
    app.put(B, async r => {
      const c = await ctx(r), k = await mine(c), b = r.body as any, v: Record<string, string> = {}; for (const [f, l] of [['wa_config', 'WhatsApp'], ['login_config', 'Facebook']] as const) { const s = String(b?.[f] ?? '').trim(); if (s && !/^\d{5,30}$/.test(s)) fail(400, `The configuration ID for ${l} has only digits`, f); v[f] = s }
      await tx(c.scope, async q => { await q.all('update app_keys set extra = extra || $2::jsonb where id = $1', [k.id, JSON.stringify(v)]); await audit(q, r, c.me, 'Changed the settings of the Meta app', k.client_id, { agency: c.ag || undefined }) }); return {};
    });
    /** Where Meta sends the news of this app right now. */
    app.get(B + '/hooks', async r => { const c = await ctx(r), k = await mine(c); await limit('metaapp:' + c.me.id, 60, 10); const l = await said(() => subs({ id: k.client_id, secret: k.secret })); return { rows: OBJECTS.map(([o, name]) => { const s = l.find(x => x.object === o && x.active !== false); return { object: o, name, state: !s?.callback_url ? 'none' : s.callback_url === addr(k) ? 'ok' : 'other', url: s?.callback_url || null } }) } });
    app.post(B + '/hooks', async r => {
      const c = await ctx(r), k = await mine(c), rows = []; await limit('metaapp:' + c.me.id, 60, 10);
      for (const [o, name, all, least] of OBJECTS) { let error: string | null = null; try { await subscribe({ id: k.client_id, secret: k.secret }, o, addr(k), verifyWord(k.id, k.secret), all, least) } catch (e: any) { if (!e.known) throw e; error = e.message } rows.push({ object: o, name, state: error ? 'error' : 'ok', error }) }
      await tx(c.scope, q => audit(q, r, c.me, 'Set the addresses of the Meta app', k.client_id, { agency: c.ag || undefined })); return { rows };
    });
  }
}
