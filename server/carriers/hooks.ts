// What Telnyx, Plivo and Vonage tell us and ask us. Nothing is believed before its signature is checked.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { tx } from '../db.ts';
import { fail, isId } from '../http.ts';
import { answerFor } from '../routes/hooks.ts';
import type { Channel } from '../talk.ts';
import { api } from '../twilio.ts';
import { loginOf } from '../talk.ts';
import { COMPANIES, phone, type Ask, type Phone } from './base.ts';

const OVER = ['completed', 'busy', 'failed', 'no-answer', 'canceled'];
/** Books what a text has cost, when the company says it in its report. */
async function priced(p: Phone, b: Record<string, string>, way: 'in' | 'out') {
  if (b.Cost === undefined || b.Cost === '' || !b.MessageSid || !Number.isFinite(Number(b.Cost))) return;
  await tx({ scope: 'system' }, q => q.all('select book_use($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, null, $13, null)', [p.at.agency, p.at.account, 'sms', way, Number(b.Parts) || 1, 'parts', Math.abs(Number(b.Cost)), b.Currency || 'USD', p.x.payer || 'own', p.co.name, p.account, b.MessageSid, new Date()]));
}
const LEGS = new Set(['voice', 'out', 'ended', 'other', 'leg', 'taken', 'helper', 'line', 'ai-out']);
/** Every leg of a call has its own price. It comes with the last report, or it is asked for later. */
async function watch(p: Phone, sid: string, way: string, b: Record<string, string>) {
  if (b.CallCost && Number.isFinite(Number(b.CallCost))) return await bookCall(p, sid, way, { cost: Math.abs(Number(b.CallCost)), currency: b.Currency || 'USD', seconds: Number(b.CallDuration) || 0 }).catch(e => console.error('usage:', e.message));
  if (p.co.cost) await tx({ scope: 'account', ...p.at }, q => q.all(`insert into ca_notes (agency_id, account_id, channel_id, k, v) values ($1, $2, $3, $4, $5) on conflict do nothing`, [p.at.agency, p.at.account, p.channel, 'cost:' + sid, { way, n: 0 }]));
}
const bookCall = (p: Phone, sid: string, way: string, x: { cost: number; currency: string; seconds: number }) => tx({ scope: 'system' }, q => q.all('select book_use($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, null, $13, null)', [p.at.agency, p.at.account, 'call', way, Math.round(x.seconds / 60 * 1000) / 1000, 'minutes', x.cost, x.currency, p.x.payer || 'own', p.co.name, p.account, sid, new Date()]));
/** Asks for the prices of calls that are over. A price can take a while, so it is asked for less and less often, for two days. */
export async function callCosts(now = false) {
  const l = await tx({ scope: 'system' }, q => q.all(`select n.*, to_jsonb(c) as c from ca_notes n join channels c on c.id = n.channel_id where n.k like 'cost:%' and ($1 or n.at < now() - interval '3 minutes' * (1 + (n.v->>'n')::int * 3)) order by n.at limit 40`, [now]));
  for (const x of l) { const sid = x.k.slice(5), p = phone(x.c as Channel); let r = null; try { r = await p.co.cost!(p, sid) } catch {} if (r) await bookCall(p, sid, x.v.way, r).catch(e => console.error('usage:', e.message)); await tx({ scope: 'system' }, q => r || x.v.n > 20 ? q.all('delete from ca_notes where channel_id = $1 and k = $2', [x.channel_id, x.k]) : q.all('update ca_notes set at = now(), v = v || $3 where channel_id = $1 and k = $2', [x.channel_id, x.k, { n: x.v.n + 1 }])) }
}
export const tidy = () => tx({ scope: 'system' }, async q => { await q.all(`delete from ca_notes where at < now() - interval '3 days'`); await q.all(`delete from ca_calls where at < now() - interval '1 day'`) });
/** One event, through the same steps that a request of Twilio takes. */
export async function handle(c: Channel, a: Ask, what: string, b: Record<string, string>, z: Record<string, string>, extra: object = {}): Promise<string> {
  const S = { scope: 'account', agency: c.agency_id, account: c.account_id } as const;
  // A number that was taken away here can still point to us at the company.
  if (what === 'sms' && !await tx(S, q => q.one('select 1 from numbers where phone = $1 and channel_id = $2', [b.To || '', c.id]))) return '';
  if (what === 'ended') {
    // Not every company says the number of a call when it is started. Then it comes with the first report.
    if (isId(z.m) && b.CallSid) { const m = await tx(S, q => q.one(`update messages set provider_id = coalesce(provider_id, $2), leg_id = coalesce(leg_id, $2) where id = $1 and channel = 'Call' and is_out returning status, provider_id`, [z.m, b.CallSid])); if (m?.status === 'No answer' && m.provider_id === b.CallSid && !OVER.includes(b.CallStatus || '')) await api(loginOf(c), 'POST', `/Calls/${b.CallSid}.json`, { Status: 'canceled' }).catch(() => {}) }
    if (!OVER.includes(b.CallStatus || '')) return '';
  }
  if (b.DialCallStatus === 'completed' && !b.DialCallDuration && isId(z.m)) { const l = await tx(S, q => q.one('select round(extract(epoch from now() - part_at))::int as s from line_calls where message_id = $1', [z.m])); if (l?.s > 0) b.DialCallDuration = String(l.s) }
  if (b.CallSid && LEGS.has(what)) await watch(a.me, b.CallSid, what === 'voice' ? 'in' : 'out', b); const x = await answerFor(c, what, b, z, extra); if (what === 'sms' || what === 'status' && b.Final !== '0') await priced(a.me, b, what === 'sms' ? 'in' : 'out').catch(e => console.error('usage:', e.message)); return x;
}
async function come(r: FastifyRequest, p: FastifyReply) {
  const { co, hook, what } = r.params as Record<string, string>, C = COMPANIES[co!]; if (!C || !/^[0-9a-f]{48}$/.test(hook!) || !/^[a-z-]{2,20}$/.test(what!)) return fail(404, 'Not found');
  const c = await tx({ scope: 'auth' }, q => q.one<Channel>('select * from channels where hook = $1 and company = $2', [`${co}-${hook}`, co])); if (!c) return fail(404, 'Not found');
  const raw = Buffer.isBuffer(r.body) ? r.body.toString('utf8') : '', json = /json/.test(String(r.headers['content-type'] || '')) || /^\s*\{/.test(raw); let b: any = {}; if (raw) try { b = json ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw)) } catch { return fail(400, 'This cannot be read') }
  const a: Ask = { me: phone(c), what: what!, z: { ...r.query as any }, b, raw, method: r.method, path: r.raw.url || '', headers: r.headers as any }; if (!C.signed(a)) return fail(403, `This request was not signed by ${C.name}`);
  a.again = (w, b2, z2) => handle(c, a, w, b2, z2); const n = await C.read(a); if (n.done !== undefined) return p.type(/^\s*[[{]/.test(n.done) ? 'application/json' : n.done ? 'text/xml; charset=utf-8' : 'text/plain').send(n.done);
  const b2 = n.b || a.b, x = await handle(c, a, n.what || what!, b2, n.z || a.z, { ...(n.files ? { files: n.files } : {}), ...(n.lost ? { lost: n.lost } : {}) }), w = await C.write(a, x, b2); return p.type(w.type).send(w.body);
}
export default async function (app: FastifyInstance) {
  // The signature is made over the exact bytes, so nothing is read before that.
  app.removeAllContentTypeParsers(); app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 512 * 1024 }, (_r, b, done) => done(null, b));
  for (const co of ['telnyx', 'plivo', 'vonage']) app.route({ method: ['GET', 'POST'], url: `/hooks/${co}/:hook/:what`, handler: async (r, p) => { (r.params as any).co = co; return await come(r, p) } });
}
