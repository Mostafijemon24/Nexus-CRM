// Cards held to a phone or to a reader on the counter, through Stripe Terminal. Every payment is an open invoice and goes through the same desk as payments online.
// Addresses and fields: the official library of Stripe for Node, resources/Terminal and resources/TestHelpers/Terminal.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { tx, type Q } from '../db.ts';
import { homeOf, type At } from '../fill.ts';
import { account, audit, email, fail, id, isId, limit, maybe, oneOf, text } from '../http.ts';
import { deskOf, desks, secretOf, settle, type Desk, type Try } from '../pay/desk.ts';
import { acc, conf, currencyOf, invoice, linkOf, openOf, say, show, tell } from '../pay/money.ts';
import { EVENTS, PayError, stripe, toStripe } from '../pay/stripe.ts';
import { channel, personFor } from '../talk.ts';
import { e164 } from '../twilio.ts';
import { t } from '../words.ts';
import { charge, connectSquare, disconnectSquare, lookSquare, newCode, refundOnReader, squareOf, stopCheckout } from './square.ts';

const NAMES = new Intl.DisplayNames(['en'], { type: 'region' }), LAND = new Map<string, string>(); for (let a = 65; a < 91; a++) for (let b = 65; b < 91; b++) { const c = String.fromCharCode(a, b), n = NAMES.of(c)!; if (n !== c && !LAND.has(n.toLowerCase())) LAND.set(n.toLowerCase(), c) }
/** Two letters for a country, from the letters or the English name. */
export const country = (v: unknown) => { const s = String(v || '').trim(); return /^[a-z]{2}$/i.test(s) ? NAMES.of(s.toUpperCase()) !== s.toUpperCase() ? s.toUpperCase() : null : LAND.get(s.toLowerCase()) || null };
/** Where Stripe offers paying by holding a card to a phone, as its page said in December 2026. The list grows, so it is only a hint: Stripe itself decides. */
export const TAP = new Set('AU AT BE CA CY CZ DK FI FR DE HU IE IT JP LT LU NL NZ PL PT SG ES SE CH GB US'.split(' ')), SOON = new Set('BG HR EE HK LV LI MY MT MX NO RO SK SI'.split(' '));
const WORDS: Record<string, string> = { terminal_reader_offline: 'This reader is not online. Turn it on, check its internet connection and try again.', terminal_reader_busy: 'This reader is busy with another payment. Finish or cancel it first.', terminal_reader_timeout: 'The reader did not answer in time. Try again.', terminal_reader_invalid_location_for_payment: 'This reader stands in another country than your Stripe account, so it cannot take payments.' };
const plain = async <T>(p: Promise<T>) => say(p.catch(e => { if (e instanceof PayError && WORDS[e.code]) e.message = WORDS[e.code]!; throw e }));
const stripeOf = async (at: At) => await deskOf(at, 'Stripe') || fail(409, 'Connect Stripe first, under Payment settings');
const squareIn = async (at: At) => await squareOf(at) || fail(409, 'Connect Square first, under Take a payment');
/** Square has practice readers without a device. Their names stand on its page Sandbox test values. */
const PRACTICE = '9fa747a2-25ff-48ee-b078-04381f7c828f';
const place = (q: Q) => q.one('select * from nt_terminal');

/** Stripe reports card payments in person only to those who asked for it. Logins from before this part existed get the longer list. */
async function hear(at: At, d: Desk) {
  if (!d.config.hook || d.config.events === EVENTS.length) return; await stripe(secretOf(d).key, 'POST', '/webhook_endpoints/' + d.config.hook, { enabled_events: EVENTS });
  await tx(acc(at), q => q.all(`update pay_logins set config = config || jsonb_build_object('events', $2::int) where id = $1`, [d.id, EVENTS.length]));
}
/** The place of this business at Stripe. It is made again when another Stripe account was connected. */
async function placeAt(at: At, d: Desk) {
  const x = await tx(acc(at), place); if (!x) return fail(409, 'First say where you take payments: the name and address of your business'); if (x.location && x.login_id === d.id) return x.location as string;
  const l = await plain(stripe(secretOf(d).key, 'POST', '/terminal/locations', { display_name: x.name, address: x.address, metadata: { crm: at.account } })); await tx(acc(at), q => q.all('update nt_terminal set location = $2, login_id = $3 where account_id = $1', [at.account, l.id, d.id])); return l.id as string;
}
const KIND: Record<string, string> = { bbpos_wisepos_e: 'BBPOS WisePOS E', stripe_s700: 'Stripe Reader S700', stripe_s710: 'Stripe Reader S710', stripe_t600: 'Stripe Reader T600', verifone_P400: 'Verifone P400' };
const kindOf = (s: string) => s.startsWith('simulated_') ? 'Practice reader' : KIND[s] || s.replace(/_/g, ' ');
const seen = (r: any) => [r.status === 'online', r.last_seen_at ? new Date(r.last_seen_at) : null];
/** Asks Stripe how the readers are. Without an answer the last known state stays. */
async function look(at: At, d: Desk) {
  const l = await stripe(secretOf(d).key, 'GET', '/terminal/readers', { limit: 100 }).catch(() => null); if (!l) return;
  await tx(acc(at), async q => { for (const r of l.data || []) await q.all('update nt_readers set online = $3, seen_at = coalesce($4, seen_at), label = coalesce(nullif($5, \'\'), label) where login_id = $1 and provider_id = $2', [d.id, r.id, ...seen(r), r.label || '']) });
}

/** Stops a payment that nobody finished. Says whether it was paid in the meantime. */
async function stop(at: At, d: Desk, x: Try) {
  // Square answers with an error when the payment is over already. What became of it is asked right after.
  if (x.provider === 'Square' && x.provider_id) { await stopCheckout(d, x.provider_id).catch(e => { if (e.unsure || e.status >= 500) throw e }); return (await settle(at, x.id)).done }
  const key = secretOf(d).key; if (x.data.reader && !x.data.done) await stripe(key, 'POST', `/terminal/readers/${x.data.reader}/cancel_action`).catch(() => {});
  if (x.provider_id) await stripe(key, 'POST', `/payment_intents/${x.provider_id}/cancel`).catch(e => { if (e.unsure || e.status >= 500) throw e }); else await tx(acc(at), q => q.all(`update pay_tries set status = 'Failed', done_at = now() where id = $1 and status = 'Open'`, [x.id]));
  return (await settle(at, x.id)).done;
}

export async function terminalRoutes(app: FastifyInstance) {
  const B = '/api/accounts/:acc/money/terminal', who = async (r: FastifyRequest, admin = false) => { const c = await account(r, admin ? 'admin' : 'any'); return { ...c, at: { agency: c.agency.id, account: c.account.id } as At, mine: c.onlyMine ? c.me.id : null } };
  const log = (q: Q, r: FastifyRequest, c: any, what: string, item = '') => audit(q, r, c.me, what, item, { agency: c.at.agency, account: c.at.account });
  const mine = async (q: Q, c: { mine: string | null }, i: unknown) => { const x = await q.one<Try>(`select t.* from pay_tries t join invoices v on v.id = t.ref where t.id = $1 and t.what = 'invoice' and t.data ? 'card' and ($2::uuid is null or v.user_id = $2 or exists (select 1 from contacts k where k.id = v.contact_id and k.owner_id = $2))`, [id(i), c.mine]); return x || fail(404, 'Not found') };

  app.get(B, async r => {
    const c = await who(r), d = await deskOf(c.at, 'Stripe'), sq = await squareOf(c.at); await Promise.all([d && look(c.at, d), sq && lookSquare(sq)]);
    return await tx(c.scope, async q => { const p = await place(q), h = await homeOf(q, c.at), a = p?.address; return { ready: !!d, live: !!d?.config.live, place: p && { name: p.name, address: a, tips: p.tips }, tap: a ? TAP.has(a.country) ? 'yes' : SOON.has(a.country) ? 'soon' : 'no' : null, currency: currencyOf(h), guess: { name: h.name, line1: h.profile.address || '', country: country(h.profile.country) || '' }, square: sq && { live: !!sq.config.live, name: sq.config.name, end: sq.config.end, currency: sq.config.currency, tips: !!sq.config.tips, error: sq.error }, readers: await q.all(`select r.id, r.label, r.kind, r.serial, r.online, r.seen_at, l.kind as by, case when $1 then r.code when r.code is not null then '' end as code, r.code_until from nt_readers r join pay_logins l on l.id = r.login_id order by r.created_at`, [c.admin]) } });
  });
  app.put(B, async r => {
    const c = await who(r, true), b = r.body as any, d = await stripeOf(c.at), a = b?.address || {}; await limit('terminal:' + c.at.account, 30, 15);
    const code = country(a.country) || fail(400, 'Enter the country as two letters, for example US', 'country'), address = { line1: text(a.line1, 'the street and number', 200, 1, 'line1'), city: maybe(a.city, 'city', 100) || undefined, state: maybe(a.state, 'state', 100) || undefined, postal_code: maybe(a.postal_code, 'postal_code', 20) || undefined, country: code }, name = text(b.name, 'a name', 100, 1, 'name'), old = await tx(c.scope, place), key = secretOf(d).key;
    // Readers belong to a place. As long as the country stays, the place at Stripe is changed and not made again.
    let loc: any = null; if (old?.location && old.login_id === d.id && old.address.country === code) loc = await stripe(key, 'POST', '/terminal/locations/' + old.location, { display_name: name, address }).catch(e => { if (e.status === 404) return null; return say(Promise.reject(e)) });
    loc ||= await plain(stripe(key, 'POST', '/terminal/locations', { display_name: name, address, metadata: { crm: c.at.account } })); await hear(c.at, d).catch(() => {});
    await tx(c.scope, async q => { await q.all('insert into nt_terminal (account_id, agency_id, login_id, location, name, address, tips) values ($1, $2, $3, $4, $5, $6, $7) on conflict (account_id) do update set login_id = $3, location = $4, name = $5, address = $6, tips = $7, updated_at = now()', [c.at.account, c.at.agency, d.id, loc.id, name, address, b.tips !== false]); await log(q, r, c, 'Changed where cards are taken', name) }); return {};
  });

  /* Square: its own login, only for its readers. */
  app.post(B + '/square', async r => { const c = await who(r, true); await limit('pay-login:' + c.at.account, 20, 15); const x = await plain(connectSquare(c.at, r.body)); if (!x.choose) await tx(c.scope, q => log(q, r, c, 'Connected a payment provider', 'Square')); return x });
  app.put(B + '/square', async r => { const c = await who(r, true), d = await squareIn(c.at); await tx(c.scope, q => q.all(`update pay_logins set config = config || jsonb_build_object('tips', $2::boolean) where id = $1`, [d.id, !!(r.body as any)?.tips])); return {} });
  app.delete(B + '/square', async r => { const c = await who(r, true); await disconnectSquare(c.at); await tx(c.scope, q => log(q, r, c, 'Disconnected a payment provider', 'Square')); return {} });
  app.post(B + '/square/readers', async r => {
    const c = await who(r, true), b = r.body as any, d = await squareIn(c.at), try_ = !!b?.practice; if (try_ && d.config.live) fail(400, 'A practice reader works only with a test key of Square'); const label = text(b?.label || (try_ ? 'Practice reader' : ''), 'a name', 60, 1, 'label'); await limit('terminal:' + c.at.account, 30, 15); const x = try_ ? { id: PRACTICE, code: null, until: null } : await plain(newCode(d, label));
    return await tx(c.scope, async q => { const v = (await q.one(`insert into nt_readers (agency_id, account_id, login_id, provider_id, label, kind, online, code, code_until, device) values ($1, $2, $3, $4, $5, 'Square Terminal', $6, $7, $8, $9) on conflict (account_id, provider_id) do update set login_id = $3, label = $5 returning id`, [c.at.agency, c.at.account, d.id, x.id, label, try_, x.code, x.until, try_ ? PRACTICE : null]))!; await log(q, r, c, 'Added a card reader', label); return { id: v.id, code: x.code, until: x.until } });
  });

  app.post(B + '/readers', async r => {
    const c = await who(r, true), b = r.body as any, d = await stripeOf(c.at), code = b?.practice ? d.config.live ? fail(400, 'A practice reader works only with a test key of Stripe', 'code') : 'simulated-wpe' : text(b?.code, 'the code that the reader shows', 100, 3, 'code').toLowerCase(), label = text(b?.label || (b?.practice ? 'Practice reader' : ''), 'a name', 60, 1, 'label'); await limit('terminal:' + c.at.account, 30, 15);
    const location = await placeAt(c.at, d), x = await plain(stripe(secretOf(d).key, 'POST', '/terminal/readers', { registration_code: code, label, location, metadata: { crm: c.at.account } }));
    return await tx(c.scope, async q => { const v = await q.one('insert into nt_readers (agency_id, account_id, login_id, provider_id, label, kind, serial, online, seen_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (account_id, provider_id) do update set login_id = $3, label = $5, online = $8, seen_at = $9 returning id', [c.at.agency, c.at.account, d.id, x.id, label, kindOf(String(x.device_type)), String(x.serial_number || '').slice(0, 80), ...seen(x)]); await log(q, r, c, 'Added a card reader', label); return v });
  });
  /** A new code for a Square Terminal, because one is good only for some minutes. */
  app.post(B + '/square/readers/:id/code', async r => { const c = await who(r, true), d = await squareIn(c.at), x = await tx(c.scope, q => q.one('select * from nt_readers where id = $1 and login_id = $2 and device is null', [id((r.params as any).id), d.id])) || fail(404, 'Not found'); await limit('terminal:' + c.at.account, 30, 15); const n = await plain(newCode(d, x.label)); await tx(c.scope, q => q.all('update nt_readers set provider_id = $2, code = $3, code_until = $4 where id = $1', [x.id, n.id, n.code, n.until])); return { code: n.code, until: n.until } });
  app.delete(B + '/readers/:id', async r => {
    const c = await who(r, true), x = await tx(c.scope, q => q.one('select * from nt_readers where id = $1', [id((r.params as any).id)])) || fail(404, 'Not found'), d = await deskOf(c.at, 'Stripe');
    if (d?.id === x.login_id) await stripe(secretOf(d!).key, 'DELETE', '/terminal/readers/' + x.provider_id).catch(e => e.status === 404 ? null : say(Promise.reject(e))); await tx(c.scope, async q => { await q.all('delete from nt_readers where id = $1', [x.id]); await log(q, r, c, 'Removed a card reader', x.label) }); return {};
  });

  /** A pass with which the part of Stripe inside the phone app talks to Stripe. It works once and only for this place. */
  app.post(B + '/token', async r => { const c = await who(r); await limit('terminal-pass:' + c.me.id, 60, 15); const d = await stripeOf(c.at), location = await placeAt(c.at, d), x = await plain(stripe(secretOf(d).key, 'POST', '/terminal/connection_tokens', { location })), p = await tx(c.scope, place); return { secret: x.secret, location, live: !!d.config.live, name: p!.name } });

  app.post(B + '/charge', async r => {
    const c = await who(r), b = r.body as any, by = oneOf(b?.by, ['reader', 'phone'] as const, 'a way'), box = by === 'reader' ? await tx(c.scope, q => q.one(`select r.device, l.kind from nt_readers r join pay_logins l on l.id = r.login_id where r.id = $1`, [id(b.reader)])) || fail(404, 'Not found') : null, sq = box?.kind === 'Square', d = sq ? await squareIn(c.at) : await stripeOf(c.at), key = secretOf(d).key; if (sq && !box!.device) fail(409, 'Type the code on the Square Terminal first'); await limit('terminal-pay:' + c.me.id, 60, 15); if (!sq) await hear(c.at, d).catch(() => {}); if (by === 'phone') await placeAt(c.at, d);
    const reader = by === 'reader' ? await tx(c.scope, q => q.one('select * from nt_readers where id = $1 and login_id = $2', [id(b.reader), d.id])) || fail(404, 'Not found') : null, inv = id(b.invoice);
    const running = (q: Q) => q.all<Try>(`select * from pay_tries where ref = $1 and what = 'invoice' and status = 'Open' and data ? 'card'`, [inv]);
    // A payment that was begun and left lying is stopped first, so that one bill is never on two devices.
    for (const x of await tx(c.scope, running)) { if (x.data.user !== c.me.id && Date.now() - +x.created_at < 180_000) fail(409, 'Somebody else is taking this payment right now'); await plain(stop(c.at, x.provider === d.kind ? d : await deskOf(c.at, x.provider) || d, x)) }
    const n = await tx(c.scope, async q => {
      const i = await q.one(`select * from invoices x where id = $1 and ($2::uuid is null or user_id = $2 or exists (select 1 from contacts k where k.id = x.contact_id and k.owner_id = $2)) for update`, [inv, c.mine]) || fail(404, 'Not found'), left = openOf(i); if (i.kind !== 'Invoice' || !['Sent', 'Partial'].includes(i.status) || left <= 0) fail(409, left <= 0 ? 'This invoice is paid already' : 'This invoice is not open'); if ((await running(q)).length) fail(409, 'Somebody else is taking this payment right now');
      const part = b.amount == null ? left : Number(b.amount), tip = b.tip == null ? 0 : Number(b.tip); if (!Number.isSafeInteger(part) || part <= 0 || part > left) fail(400, 'Enter an amount up to what is still open', 'amount'); if (!Number.isSafeInteger(tip) || tip < 0 || tip > part) fail(400, 'Enter a tip up to the amount itself', 'tip'); if (sq && i.currency !== d.config.currency) fail(409, `This Square account takes only ${d.config.currency}`);
      const x = randomUUID(); await q.all(`insert into pay_tries (id, agency_id, account_id, what, ref, provider, amount, tip, currency, data) values ($1, $2, $3, 'invoice', $4, $9, $5, $6, $7, $8)`, [x, c.at.agency, c.at.account, i.id, part + tip, tip, i.currency, { card: by, user: c.me.id, ...(reader ? { reader: reader.provider_id } : {}) }, d.kind]); return { id: x, i, amount: part + tip };
    });
    let pi: any; const C = n.i.currency as string, about = `${n.i.number}${n.i.title ? ': ' + n.i.title : ''}`; try {
      if (sq) { const x = await charge(d, box!.device, { id: n.id, amount: n.amount, tip: b.tip ? Number(b.tip) : 0, currency: C, note: about }); await tx(c.scope, q => q.all('update pay_tries set provider_id = $2 where id = $1', [n.id, x.id])); return { id: n.id, amount: n.amount } }
      pi = await stripe(key, 'POST', '/payment_intents', { amount: toStripe(n.amount, C), currency: C.toLowerCase(), payment_method_types: ['card_present', ...(C === 'CAD' ? ['interac_present'] : [])], capture_method: 'automatic', description: about.slice(0, 500), metadata: { try: n.id } }, n.id);
      await tx(c.scope, q => q.all('update pay_tries set provider_id = $2 where id = $1', [n.id, pi.id]));
      if (reader) await stripe(key, 'POST', `/terminal/readers/${reader.provider_id}/process_payment_intent`, { payment_intent: pi.id, process_config: { enable_customer_cancellation: true, skip_tipping: true } });
    } catch (e: any) {
      if (pi) await stripe(key, 'POST', `/payment_intents/${pi.id}/cancel`).catch(() => {}); await tx(c.scope, q => q.all(`update pay_tries set status = 'Failed', done_at = now(), data = data || jsonb_build_object('error', $2::text) where id = $1 and status = 'Open' and ($3 or provider_id is null)`, [n.id, String(e.message).slice(0, 300), !e.unsure])); return plain(Promise.reject(e));
    }
    return { id: n.id, amount: n.amount, ...(by === 'phone' ? { secret: pi.client_secret } : {}) };
  });
  /** How a payment stands. While it is open, Stripe is asked, so it also works where Stripe cannot reach this server. */
  app.get(B + '/charge/:id', async r => {
    const c = await who(r), x = await tx(c.scope, q => mine(q, c, (r.params as any).id)); let error: string | null = null;
    if (x.status === 'Open') {
      const d = await deskOf(c.at, x.provider) || fail(409, `${x.provider} is not connected any more`); await plain(settle(c.at, x.id)); if (x.provider === 'Stripe' && x.data.reader) { const a = (await stripe(secretOf(d).key, 'GET', '/terminal/readers/' + x.data.reader).catch(() => null))?.action; if (a?.process_payment_intent?.payment_intent === x.provider_id && a.status === 'failed') error = /cancel/.test(a.failure_code || '') ? 'The customer cancelled on the reader' : a.failure_message || 'The payment did not work' }
    }
    return await tx(c.scope, async q => { const y = await mine(q, c, x.id), i = await invoice(q, y.ref!); const w = await channel(q, 'twilio'); return { id: y.id, status: y.status, error: y.status === 'Failed' ? y.data.ended === 'TIMED_OUT' ? 'The Square Terminal did not take the payment within five minutes. Check that it is on and connected.' : y.data.ended === 'BUYER_CANCELED' ? 'The customer cancelled on the reader' : (y.data.error !== 'The payment page was closed' && y.data.error) || 'The payment was cancelled' : y.status === 'Open' ? error : null, amount: y.amount, tip: y.tip, currency: y.currency, by: y.data.card, number: i.number, invoice: i.id, method: y.status === 'Done' ? (await q.one(`select method from payments where invoice_id = $1 and provider = $3 and provider_id = $2`, [i.id, y.data.paid || y.provider_id, y.provider]))?.method || 'Card' : null, receipt: y.data.receipt || null, email: i.email, phone: i.phone, sms: !!w, left: openOf(i) } });
  });
  app.post(B + '/charge/:id/cancel', async r => { const c = await who(r), x = await tx(c.scope, q => mine(q, c, (r.params as any).id)); if (x.status !== 'Open') return { paid: x.status === 'Done' }; return { paid: await plain(stop(c.at, await deskOf(c.at, x.provider) || fail(409, `${x.provider} is not connected any more`), x)) } });
  /** Practice: a card is held to the pretend reader. Stripe offers this only with a test key. */
  app.post(B + '/charge/:id/practice', async r => { const c = await who(r), x = await tx(c.scope, q => mine(q, c, (r.params as any).id)), d = await stripeOf(c.at), b = r.body as any; if (d.config.live || x.provider !== 'Stripe' || !x.data.reader) return fail(409, 'This works only with a practice reader'); await plain(stripe(secretOf(d).key, 'POST', `/test_helpers/terminal/readers/${x.data.reader}/present_payment_method`, { type: 'card_present', card_present: { number: b?.no ? '4000000000000002' : '4242424242424242' } })); return {} });
  /** The bill of somebody who walked away. Only one that was made here, without a customer and without any payment. */
  app.post(B + '/drop', async r => { const c = await who(r); return await tx(c.scope, async q => { const i = await q.one(`update invoices x set status = 'Void', updated_at = now() where id = $1 and user_id = $2 and kind = 'Invoice' and status = 'Sent' and paid = 0 and contact_id is null and sent_by = 'Link' and created_at > now() - interval '1 day' and not exists (select 1 from pay_tries where ref = x.id and status = 'Open' and data ? 'card') returning number`, [id((r.body as any)?.invoice), c.me.id]); return { dropped: !!i } }) });

  /** Sends the receipt to an address or number that the customer says. The person becomes a contact, so the payment has a name. */
  app.post(B + '/charge/:id/receipt', async r => {
    const c = await who(r), b = r.body as any, by = oneOf(b?.by, ['Email', 'SMS'] as const, 'a way'); await limit('terminal-receipt:' + c.me.id, 30, 15);
    await tx(c.scope, async q => {
      const x = await mine(q, c, (r.params as any).id), i = await invoice(q, x.ref!); if (x.status !== 'Done') fail(409, 'This is not paid yet'); const h = await homeOf(q, c.at), w = (s: string) => t(h.lang, s); let k = i.contact_id as string | null;
      const dial = (await channel(q, 'twilio'))?.config.dial, to = by === 'Email' ? email(b.to || i.email) : e164(String(b.to || i.phone || ''), dial) || fail(400, 'Enter the phone number with the country code', 'to'), same = by === 'Email' ? to === i.email?.toLowerCase() : to === e164(i.phone || '', dial);
      if (!k || !same) { const p = await personFor(q, c.at, by === 'Email' ? { email: to, source: 'Card payment' } : { phone: to, dial, source: 'Card payment' }); if (!k) { await q.all('update invoices set contact_id = $2 where id = $1', [i.id, p]); await q.all('update payments set contact_id = $2 where invoice_id = $1 and contact_id is null', [i.id, p]) } k = p }
      const p = await q.one(`select method, at from payments where invoice_id = $1 and provider_id = $2`, [i.id, x.data.paid || x.provider_id]), z = x.data.receipt || {}, sum = show(x.amount, x.currency, h.lang), lines = [w('Thank you. We have received your payment.'), '', `${w('Invoice')} ${i.number}`, `${w('Received')}: ${sum}`, ...(x.tip ? [`${w('Tip')}: ${show(x.tip, x.currency, h.lang)}`] : []), ...(p?.method ? [`${w('Card')}: ${p.method}`] : []), ...(z.app || z.aid ? [[z.app, z.aid && 'AID ' + z.aid].filter(Boolean).join(', ')] : []), ...(z.auth ? [`${w('Approval code')}: ${z.auth}`] : []), '', linkOf(h, i), '', h.name];
      const why = await tell(q, c.at, k!, by, { key: `card:${x.id}:${by}:${Date.now()}`, use: 'receipt', vars: { number: i.number, amount: sum, link: linkOf(h, i) }, subject: `${w('Receipt')} ${i.number}: ${h.name}`, text: lines.join('\n'), sms: `${h.name}: ${w('Thank you. We have received your payment.')} ${sum}. ${linkOf(h, i)}`, user: c.me.id }); if (why) fail(409, why); await log(q, r, c, 'Sent a receipt', i.number);
    }); return {};
  });

  /** Canada: money from an Interac card can go back only while the card is held to the reader. Stripe then reports it, and it lands in the books like every refund. */
  app.post(B + '/refund', async r => {
    const c = await who(r, true), b = r.body as any, by = (await tx(c.scope, q => q.one('select provider from payments where id = $1', [id(b?.payment)])))?.provider, d = by === 'Square' ? await squareIn(c.at) : await stripeOf(c.at), x = await tx(c.scope, async q => { const p = await q.one(`select * from payments where id = $1 and provider = $2`, [id(b?.payment), d.kind]) || fail(404, 'Not found'), rd = await q.one('select * from nt_readers where id = $1 and login_id = $2', [id(b.reader), d.id]) || fail(404, 'Not found'), n = b.amount == null ? p.amount - p.refunded : Number(b.amount); if (!Number.isSafeInteger(n) || n <= 0 || n > p.amount - p.refunded) fail(400, 'Enter an amount up to what was paid', 'amount'); await log(q, r, c, 'Started giving money back on the reader', show(n, p.currency)); return { p, rd, n } });
    if (by === 'Square') { if (!/^Interac\b/.test(x.p.method || '')) return fail(409, 'Money from this card goes back without the reader'); await plain(refundOnReader(d, x.rd.device, x.p.provider_id, x.n, x.p.currency)); return {} }
    await plain(stripe(secretOf(d).key, 'POST', `/terminal/readers/${x.rd.provider_id}/refund_payment`, { payment_intent: x.p.provider_id, amount: toStripe(x.n, x.p.currency), refund_payment_config: { enable_customer_cancellation: true } })); return {};
  });
}
/** News from Stripe about a payment in person. Returns true when it was one. */
export async function terminalNews(d: Desk, type: string, o: any) {
  const pi = type.startsWith('payment_intent.') ? o.id : type.startsWith('terminal.reader.') ? o.action?.process_payment_intent?.payment_intent : null; if (!pi) return false; const at = { agency: d.agency_id!, account: d.account_id! }; if (!d.account_id) return true;
  const x = await tx(acc(at), q => q.one(`select id from pay_tries where provider = 'Stripe' and provider_id = $1 and data ? 'card'`, [typeof pi === 'string' ? pi : pi.id])); if (x && isId(x.id)) await settle(at, x.id); return true;
}
