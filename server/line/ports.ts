// Bringing a number that the business has already to Twilio. In the USA the request goes to Twilio from here. For every other number there is a list of what to do by hand, because Twilio takes those requests only in its own console.
// Twilio's rules used here: twilio.com/docs/phone-numbers/port-in (Portability API, Port In Request API: numbers in the USA, landline and mobile, not toll-free) and /docs/phone-numbers/document-apis.
import type { FastifyInstance } from 'fastify';
import { at as atOf, j } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, email, fail, id, limit, maybe, oneOf, text } from '../http.ts';
import { notify } from '../notify.ts';
import { loginOf } from '../routes/channels.ts';
import { channel, type At } from '../talk.ts';
import { e164, TwilioError, type Login } from '../twilio.ts';
import { portable, portIn, portState, portStop, sendBill } from './phone.ts';
import { OutError } from '../out.ts';

/** What has to be done by hand. The texts are on the screen. */
export const STEPS = ['contract', 'bill', 'details', 'ask', 'letter', 'date', 'moved', 'tested', 'end'] as const;
const STATES: Record<string, string> = { inprogress: 'In progress', pending: 'In progress', completed: 'Completed', expired: 'Expired', inreview: 'In review', waitingforsignature: 'Waiting for signature', actionrequired: 'Action required', canceled: 'Canceled', cancelled: 'Canceled' }, END = ['Completed', 'Canceled', 'Expired'];
/** Twilio writes the same state in several ways. A new one is shown as it comes. */
export const stateOf = (s: unknown) => { const w = String(s || '').trim(); return STATES[w.toLowerCase().replace(/[^a-z]/g, '')] || w.replace(/_/g, ' ').slice(0, 60) || 'In review' };
const known = async <T>(f: () => Promise<T>): Promise<T> => { try { return await f() } catch (e) { if (e instanceof TwilioError || e instanceof OutError) return fail(409, e.message); throw e } };

/** What Twilio says about a number. Only numbers that start with +1 are asked about: the request itself is only possible in the USA. */
async function look(l: Login, phone: string) {
  if (!phone.startsWith('+1')) return { phone, way: 'hand' as const, ok: true, kind: null, country: null, pin: false, reason: null };
  const r = await known(() => portable(l, phone)), kind = String(r.number_type || '').toUpperCase(), country = String(r.country || '').toUpperCase() || null, own = country === 'US' && kind !== 'TOLL-FREE' && r.portable === true;
  return { phone, way: own ? 'twilio' as const : 'hand' as const, ok: r.portable === true, kind: kind === 'MOBILE' ? 'Mobile' : kind === 'LOCAL' ? 'Landline' : kind === 'TOLL-FREE' ? 'Toll-free' : null, country, pin: !!r.pin_and_account_number_required, reason: r.portable === true ? null : String(r.not_portable_reason || 'Twilio cannot take this number over').slice(0, 300) };
}
/** What the answer of Twilio changes in our row. */
function newsOf(r: any) { const n = r.phone_numbers?.[0] || {}, day = String(n.port_date || r.target_port_in_date || '').slice(0, 10); return { status: stateOf(r.port_in_request_status), sign: /^https:\/\//.test(r.signature_request_url || '') ? String(r.signature_request_url).slice(0, 1000) : null, day: /^\d{4}-\d\d-\d\d$/.test(day) ? day : null, why: String(n.rejection_reason || n.not_portability_reason || r.order_cancellation_reason || '').slice(0, 500) || null } }
async function keep(q: Q, at: At, p: any, r: any) {
  const n = newsOf(r), end = END.includes(n.status); await q.all(`update line_ports set status = $2, sign_url = $3, port_date = coalesce($4, port_date), error = $5, checked_at = now(), updated_at = now(), done_at = case when $6 then coalesce(done_at, now()) end where id = $1`, [p.id, n.status, n.sign, n.day, n.why, end]);
  if (p.status !== n.status) await notify(q, at, { kind: 'line_port', title: n.status === 'Completed' ? 'Your number has arrived at Twilio' : n.status === 'Action required' ? 'Your number cannot move yet' : 'Your number is on its way', text: [p.phone, n.status, n.why].filter(Boolean).join(': '), go: 'set-phone/bring' }); return n;
}
/** Once an hour: how far the requests are. */
export async function watchPorts() {
  const l = await tx({ scope: 'system' }, q => q.all(`update line_ports set checked_at = now() where id in (select id from line_ports where sid is not null and done_at is null and (checked_at is null or checked_at < now() - interval '50 minutes') order by checked_at nulls first limit 100 for update skip locked) returning id, agency_id, account_id, phone, sid, status`));
  for (const p of l) { const at = { agency: p.agency_id, account: p.account_id }, S = { scope: 'account', ...at } as const; try { const t = await tx(S, q => channel(q, 'twilio')); if (!t) continue; const r = await portState(loginOf(t), p.sid); await tx(S, q => keep(q, at, p, r)) } catch (e) { console.error('port:', (e as Error).message) } }
}
const dayIn = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

export async function portRoutes(app: FastifyInstance) {
  const K = '/api/accounts/:acc/line/ports', one = async (q: Q, r: any) => await q.one('select * from line_ports where id = $1 for update', [id(r.params.id)]) || fail(404, 'Not found'), tw = async (q: Q) => await channel(q, 'twilio') || fail(409, 'Connect Twilio first');
  app.get(K, async r => { const c = await account(r, 'admin'); return await tx(c.scope, async q => ({ rows: await q.all(`select p.id, p.phone, p.way, p.status, p.kind, p.country, p.pin_needed, p.data, p.steps, p.sign_url, p.port_date::text, p.error, p.checked_at, p.sent_at, p.done_at, p.created_at, exists (select 1 from numbers n where n.phone = p.phone) as here from line_ports p order by p.done_at is not null, p.created_at desc limit 100`), steps: STEPS, first_day: dayIn(8) })) });
  app.post(K + '/check', async r => { const c = await account(r, 'admin'); await limit('port:' + c.account.id, 30, 60); const { t, have } = await tx(c.scope, async q => { const t = await tw(q); return { t, have: (await q.all('select phone from numbers')).map(x => x.phone) } }), phone = e164((r.body as any)?.phone, t.config.dial) || fail(400, 'Enter a full phone number with its country code', 'phone'); if (have.includes(phone)) fail(409, 'This number is here already', 'phone'); return await look(loginOf(t), phone) });
  /** A request by hand is only a list. One to Twilio is checked again, the bill goes up first, and then the request. */
  app.post(K, async r => {
    const c = await account(r, 'admin'), b = r.body as any, at = atOf(c); await limit('port:' + c.account.id, 30, 60); const t = await tx(c.scope, tw), l = loginOf(t), phone = e164(b?.phone, t.config.dial) || fail(400, 'Enter a full phone number with its country code', 'phone'), k = await look(l, phone);
    const make = async (way: string, status: string, data: object, day: string | null = null) => await tx(c.scope, async q => { const x = await q.one(`insert into line_ports (agency_id, account_id, phone, way, status, kind, country, pin_needed, data, port_date, user_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict do nothing returning *`, [at.agency, at.account, phone, way, status, k.kind, k.country, k.pin, data, day, c.me.id]); if (!x) return fail(409, 'There is already a request for this number', 'phone'); await audit(q, r, c.me, 'Started to bring a phone number', phone, at); return x });
    if (b.way === 'hand' || k.way === 'hand') { const x = await make('hand', 'In progress', { reason: k.reason }); return { id: x.id, way: 'hand' } }
    const f = b.bill || {}, data = Buffer.from(String(f.data || '').replace(/^data:[^,]*,/, ''), 'base64'), type = data.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : data[0] === 255 && data[1] === 216 ? 'image/jpeg' : data.length > 8 && data.readUInt32BE(0) === 0x89504e47 ? 'image/png' : ''; if (!data.length) fail(400, 'Add the last bill of your phone company', 'bill'); if (!type) fail(400, 'Use a PDF, JPG or PNG file', 'bill'); if (data.length > 10e6) fail(400, 'The bill may have up to 10 MB', 'bill');
    const mobile = k.kind === 'Mobile', pin = maybe(b.pin, 'pin', 20), acct = maybe(b.account_number, 'account_number', 60), day = b.day ? String(b.day) : null; if ((k.pin || mobile) && !pin) fail(400, 'Enter the PIN of your phone company', 'pin'); if ((k.pin || mobile) && !acct) fail(400, 'Enter the account number at your phone company', 'account_number'); if (day && (!/^\d{4}-\d\d-\d\d$/.test(day) || day < dayIn(7))) fail(400, 'Choose a day at least 7 days from now', 'day'); if (b.agree !== true) fail(400, 'Confirm that you may move this number', 'agree');
    const who = { customer_name: text(b.customer_name, 'the name on the contract', 150, 1, 'customer_name'), customer_type: oneOf(b.customer_type, ['Business', 'Individual'], 'who has the contract'), ...(acct ? { account_number: acct } : {}), account_telephone_number: e164(b.main_phone, t.config.dial) || phone, authorized_representative: text(b.signer, 'who signs', 150, 1, 'signer'), authorized_representative_email: email(b.signer_email, 'signer_email'),
      address: { street: text(b.street, 'the street', 200, 1, 'street'), ...(maybe(b.street_2, 'street_2', 100) ? { street_2: String(b.street_2).trim() } : {}), city: text(b.city, 'the city', 100, 1, 'city'), state: text(b.state, 'the state', 60, 2, 'state'), zip: text(b.zip, 'the ZIP code', 12, 3, 'zip'), country: 'US' } };
    const p = await make('twilio', 'Sending', { customer_name: who.customer_name, signer: who.authorized_representative, signer_email: who.authorized_representative_email }, day), fell = async (e: unknown) => { const sure = !(e instanceof TwilioError) || !e.unsure && e.status > 0; await tx(c.scope, q => sure && e instanceof TwilioError ? q.all('delete from line_ports where id = $1', [p.id]) : q.all(`update line_ports set status = 'Not clear', error = $2, updated_at = now() where id = $1`, [p.id, 'Twilio did not answer. Look in the Twilio Console whether the request is there before you send it again.'])) };
    let doc = ''; try { doc = await sendBill(l, { name: text(f.name, 'file', 150, 1, 'bill').replace(/[/\\\r\n"]/g, '_'), type, data }) } catch (e) { await tx(c.scope, q => q.all('delete from line_ports where id = $1', [p.id])); return await known(() => { throw e }) }
    let a: any; try { a = await portIn(l, { documents: [doc], phone_numbers: [{ phone_number: phone, ...(pin ? { pin } : {}) }], losing_carrier_information: who, notification_emails: [c.me.email], ...(day ? { target_port_in_date: day } : {}) }) } catch (e) { await fell(e); return await known(() => { throw e }) }
    const sid = String(a.port_in_request_sid || ''); await tx(c.scope, async q => { await q.all('update line_ports set sid = $2, sent_at = now(), status = $3 where id = $1', [p.id, /^KW[0-9a-f]{32}$/i.test(sid) ? sid : null, stateOf(a.port_in_request_status)]); await keep(q, at, { ...p, status: stateOf(a.port_in_request_status) }, a) }); return { id: p.id, way: 'twilio' };
  });
  app.post(K + '/:id/look', async r => { const c = await account(r, 'admin'); await limit('port:' + c.account.id, 30, 60); const { p, t } = await tx(c.scope, async q => ({ p: await one(q, r), t: await tw(q) })); if (!p.sid) return fail(409, 'This request is not at Twilio'); const a = await known(() => portState(loginOf(t), p.sid)); return { status: (await tx(c.scope, q => keep(q, atOf(c), p, a))).status } });
  /** The list by hand: what is done, and the day on which the number moves. */
  app.put(K + '/:id', async r => { const c = await account(r, 'admin'), b = r.body as any; await tx(c.scope, async q => { const p = await one(q, r); if (p.way !== 'hand' || p.done_at) fail(409, 'This request cannot be changed any more'); const s = STEPS.filter(k => Array.isArray(b?.steps) && b.steps.includes(k)), day = /^\d{4}-\d\d-\d\d$/.test(String(b?.day || '')) ? b.day : null, all = s.length === STEPS.length; await q.all(`update line_ports set steps = $2, port_date = $3, status = $4, done_at = case when $5 then now() end, updated_at = now() where id = $1`, [p.id, j(s), day, all ? 'Completed' : 'In progress', all]) }); return {} });
  app.post(K + '/:id/cancel', async r => {
    const c = await account(r, 'admin'), { p, t } = await tx(c.scope, async q => ({ p: await one(q, r), t: await channel(q, 'twilio') })); if (p.done_at) fail(409, 'This request is over'); if (p.sid) { if (!t) return fail(409, 'Connect Twilio first'); await known(() => portStop(loginOf(t), p.sid)) }
    await tx(c.scope, async q => { await q.all(`update line_ports set status = 'Canceled', done_at = now(), updated_at = now() where id = $1`, [p.id]); await audit(q, r, c.me, 'Canceled the move of a phone number', p.phone, atOf(c)) }); return {};
  });
  app.delete(K + '/:id', async r => { const c = await account(r, 'admin'); await tx(c.scope, async q => { const p = await one(q, r); if (p.sid && !p.done_at) fail(409, 'Cancel the request first'); await q.all('delete from line_ports where id = $1', [p.id]) }); return {} });
}
