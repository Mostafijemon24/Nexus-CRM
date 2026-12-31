// People who try to cheat: codes and gift cards used too often, news that nobody signed, and doors that are open to everybody.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { paypalFake, PN, SID, sig, SK, stripeFake, TOKEN, twilio } from './fakes.ts';

const S = await stripeFake(), Y = await paypalFake(); process.env.TEST_STRIPE = S.url; process.env.TEST_PAYPAL = Y.url; const T = await twilio(); process.env.TEST_TWILIO = T.url;
const { browser, done, newAccount, newAgency, owner, server, tx } = await import('./setup.ts'), { openTries } = await import('../server/pay/desk.ts'), { leftOrders } = await import('../server/pay/money.ts'), { noCall, personFor, queue, sendWaiting } = await import('../server/talk.ts'), { outbox } = await import('../server/mail.ts'), { idle, tick } = await import('../server/worker.ts'), agent = await import('../server/ai/agent.ts');
after(async () => { await done(); S.close(); Y.close(); T.close() });
const eq: typeof assert.equal = assert.equal, plat = await owner(), A = await newAgency(plat, 'Alpha', 'alpha'), Z = await newAgency(plat, 'Zeta', 'zeta'), acc = await newAccount(A.b, 'Riverside'), acc2 = await newAccount(A.b, 'Other'), P = `/api/accounts/${acc}`, M = P + '/money', H = 'alpha.crm.test'; void Z; void acc2;
const q = (s: string, v?: any[]) => tx({ scope: 'account', agency: A.id, account: acc }, x => x.all(s, v)), good = async (r: any) => { const x = await r; eq(x.status, 200, JSON.stringify(x.json) + String(x.raw.body).slice(0, 300)); return x.json }, bad = async (r: any, code: number, field?: string) => { const x = await r; eq(x.status, code, JSON.stringify(x.json)); if (field) eq(x.json.field, field); return x.json.error as string };
const news = async (type: string, o: any, x: { secret?: string; id?: string; raw?: (s: string) => string } = {}) => { const [l] = await q(`select hook from pay_logins where kind = 'Stripe'`), n = S.news(type, o, x.secret, x.id); return (await server.inject({ method: 'POST', url: '/hooks/pay/' + l!.hook, headers: { host: 'crm.test', ...n.head }, payload: x.raw ? x.raw(n.raw) : n.raw })).statusCode };
const twenty = async (f: (i: number) => Promise<any>) => { const l = await Promise.all(Array.from({ length: 20 }, (_, i) => f(i))); return { ok: l.filter(x => x.status === 200), no: l.filter(x => x.status !== 200) } }, who = (i: number | string) => ({ name: 'Guest ' + i, email: `guest${i}@home.example` });
const later = () => q(`update orders set created_at = now() - interval '2 hours' where status = 'Open'`), one = async (s: string, v?: any[]) => Object.values((await q(s, v))[0]!)[0];
await good(A.b.post(M + '/providers/Stripe', { key: SK })); await good(A.b.post(M + '/providers/PayPal', { id: 'paypal-client-1', secret: 'paypal-secret-1', live: false }));
const thing = async (name: string, price: number, stock: number | null = null) => (await good(A.b.post(M + '/products', { name, price, kind: 'Digital', ...(stock === null ? {} : { stock }) }))).id as string, link = async (product: string, x: object = {}) => '/api/public/pay/' + (await good(A.b.post(M + '/links', { name: 'Shop', items: [{ product, qty: 1 }], ...x }))).slug;

test('a code that works once works once, however many people try at the same time', async () => {
  const l = await link(await thing('Guide', 5000)); await good(A.b.post(M + '/coupons', { code: 'ONCE', kind: 'percent', value: 9000, max_uses: 1 }));
  const r = await twenty(i => browser(H).post(l, { ...who(i), code: 'ONCE' })); eq(r.ok.length, 1); assert.ok(r.no.every(x => x.status === 400 && x.json.field === 'code')); eq(await one(`select used from coupons where code = 'ONCE'`), 1);
  S.pay(r.ok[0].json.url); await openTriesNow(); eq(await one(`select count(*)::int from orders where status = 'Paid'`), 1); eq(await one(`select used from coupons where code = 'ONCE'`), 1, 'not counted twice');
  await good(A.b.post(M + '/coupons', { code: 'AGAIN', kind: 'percent', value: 9000, max_uses: 1 })); const u = (await good(browser(H).post(l, { ...who('a'), code: 'AGAIN' }))).url; await bad(browser(H).post(l, { ...who('b'), code: 'AGAIN' }), 400, 'code');
  await later(); await leftOrders(); eq(await one(`select used from coupons where code = 'AGAIN'`), 0, 'free again when nobody paid'); eq(S.session(u).status, 'expired', 'and the old page is closed'); await leftOrders(); eq(await one(`select used from coupons where code = 'AGAIN'`), 0);
  const g = browser(H); await good(g.post(l, { ...who('c'), code: 'AGAIN' })); await good(g.post(l, { ...who('c'), code: 'AGAIN' })); eq(await one(`select used from coupons where code = 'AGAIN'`), 1, 'the same customer may begin again');
});
const openTriesNow = async () => { await q(`update pay_tries set check_at = now() - interval '1 minute' where status = 'Open'`); await openTries() };

test('a gift card cannot be spent twice with an old payment page', async () => {
  const l = await link(await thing('Lamp', 5000)), card = async () => (await good(A.b.post(M + '/gifts', { value: 3000 }))).code as string, bal = (c: string) => one('select balance from gift_cards where code = $1', [c]);
  for (const provider of ['Stripe', 'PayPal']) {
    const c = await card(), old = (await good(browser(H).post(l, { ...who('s'), gift: c, provider }))).url; eq(await bal(c), 0); if (provider === 'PayPal') Y.agree(old);
    if (provider === 'PayPal') { await later(); await leftOrders(); eq(await bal(c), 3000); const n = Y.captures; await openTriesNow(); eq(Y.captures, n, 'the money is not taken for the lower price'); eq(await one(`select count(*)::int from orders where status = 'Paid' and gift > 0`), 0) }
    else { await later(); await leftOrders(); eq(await bal(c), 3000); eq(S.session(old).status, 'expired') }
  }
  const c = await card(), url = (await good(browser(H).post(l, { ...who('t'), gift: c }))).url; S.mode = 'down'; await later(); await leftOrders(); eq(await bal(c), 0, 'nobody knows whether the page is still open'); S.mode = ''; S.pay(url); await leftOrders(); eq(await bal(c), 0); eq(await one(`select status from orders where gift_id = (select id from gift_cards where code = $1)`, [c]), 'Paid', 'paid at the last moment');
  const d = await card(), r = await twenty(i => browser(H).post(l, { ...who(i), gift: d })); eq(r.ok.length, 1); eq(await bal(d), 0);
});

test('a payment link and the stock are never sold too often', async () => {
  const p = await thing('Print', 2000), l = await link(p, { max_uses: 1 }), r = await twenty(i => browser(H).post(l, who(i))); eq(r.ok.length, 1);
  const few = await thing('Seat', 2000, 3), l2 = await link(few), r2 = await twenty(i => browser(H).post(l2, who(i))); eq(r2.ok.length, 3); eq(await one('select stock from products where id = $1', [few]), 0); for (const x of r2.ok) S.pay(x.json.url); await openTriesNow(); assert.deepEqual((await q('select stock, sold from products where id = $1', [few]))[0], { stock: 0, sold: 3 });
  const two = await thing('Cup', 2000, 2), l3 = await link(two); await good(browser(H).post(l3, who('x'))); eq(await one('select stock from products where id = $1', [two]), 1); await later(); await leftOrders(); eq(await one('select stock from products where id = $1', [two]), 2);
  for (const n of ['-3', '0.5', '99999999', 'NaN', '1e9']) { const l4 = (await good(A.b.post(M + '/links', { name: 'Choose', items: [{ product: p, qty: 1, choose: true }] }))).slug, x = await browser(H).post('/api/public/pay/' + l4, { ['p:' + p]: 'on', ['q:' + p]: n, ...who('n') }); if (x.status === 200) { const o = (await q(`select total, items from orders order by created_at desc limit 1`))[0]!; assert.ok(o.total >= 2000, n + ' ' + JSON.stringify(o)) } }
});

const at = { agency: A.id, account: acc }, hook = async (what: string, body: Record<string, string>, path = '') => { path ||= `/hooks/twilio/${await one(`select hook from channels where kind = 'twilio'`)}/${what}`; return await server.inject({ method: 'POST', url: path, headers: { host: 'crm.test', 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sig('https://crm.test' + path, body) }, payload: new URLSearchParams(body).toString() }) };
const add = async (name: string, x: object = {}) => (await good(A.b.post(P + '/contacts', { name, force: true, ...x }))).id as string;

test('nobody gets into the customer page of another person with an address that was only said', async () => {
  const vera = await add('Vera Victim', { phone: '+15125550188' });
  const L = '/api/public/portal/' + acc, evil = browser(H), login = async (email: string) => { outbox.length = 0; const r = await good(evil.post(L + '/login', { email })); let m; for (let i = 0; i < 80 && !m; i++) { await tick(); await idle(); m = outbox.find(x => x.to === email && /^\d{6} /.test(x.subject)); if (!m) await new Promise(ok => setTimeout(ok, 25)) } return { ticket: r.ticket, code: m && /^(\d{6})/.exec(m.subject)?.[1] } };
  // Somebody types the phone number of Vera into the chat, and tells the AI agent another email address. The same with a false caller number.
  for (const known of [false, true]) {
    const mail = known ? 'thief2@evil.example' : 'thief@evil.example', doc = agent.agentDoc(known ? 'voice' : 'chat', { act: { save: true } }), c = await tx({ scope: 'account', ...at }, q => agent.context(q, at, { kind: known ? 'voice' : 'chat', name: 'Ava', doc }, { channel: known ? 'Call' : 'Chat', contact: vera, known }));
    assert.match(await agent.run(c, 'save_details', { details: [{ field: 'email', value: mail }] }), /Saved/); const x = await login(mail);
    if (x.code) { await good(evil.post(L + '/code', x)); const who = (await q(`select k.id from member_sessions s join members m on m.id = s.member_id join contacts k on k.id = m.contact_id`)); assert.ok(who.every(k => k.id !== vera), 'got in as Vera') }
    outbox.length = 0; await good(evil.post('/api/public/my/' + acc, { email: mail })); await tick(); await idle(); eq(outbox.filter(m => m.to === mail && /\/my\//.test(m.text || '')).length, 0, 'and no link to her invoices');
  }
  // The team knows better: whoever is invited by them may come in with it.
  await q('delete from member_sessions'); await good(A.b.post(P + '/members', { contact: vera })); const x = await login('thief2@evil.example'); assert.ok(x.code); await good(evil.post(L + '/code', x)); eq((await q(`select m.contact_id from member_sessions s join members m on m.id = s.member_id`))[0]!.contact_id, vera);
});

test('expensive countries, and texts and calls without end', async () => {
  await good(A.b.put(P + '/channels/twilio', { sid: SID, token: TOKEN, dial: '1' })); await good(A.b.post(P + '/channels/numbers', { sid: PN(1) }));
  const text = async (to: string, auto: string | null) => { const id = await tx({ scope: 'account', ...at }, async q => { const k = (await personFor(q, at, { phone: to, source: 'Form' }))!; return await queue(q, at, { contact: k, channel: 'SMS', body: 'Your code', ours: '+15125550140', theirs: to, auto }) }); await sendWaiting(); return (await q('select status, error from messages where id = $1', [id]))[0]! };
  eq((await text('+15125550170', 'Portal')).status, 'Sent'); for (const to of ['+8821612345678', '+18765550101', '+19005550101', '+447700900111']) assert.match((await text(to, 'Portal')).error, /not allowed texts/, to);
  assert.match((await text('+8821612345678', null)).error, /not allowed texts/, 'a satellite phone not even by hand'); eq((await text('+447700900111', null)).status, 'Sent', 'a person of the team may');
  await hook('sms', { MessageSid: 'SMuk1', From: '+447700900111', To: '+15125550140', Body: 'Hello' }); eq((await text('+447700900111', 'Automation')).status, 'Sent', 'who writes from there gets an answer');
  let n = 0; for (let i = 0; i < 25; i++) if ((await text('+15125550171', 'Form answer')).status === 'Sent') n++; eq(n, 20, 'one number is not flooded'); eq((await text('+15125550171', null)).status, 'Sent');
  const call = (number: string, x: object = {}) => A.b.post(P + '/calls', { number, ...x }); await good(A.b.put('/api/agency/phone', { countries: '1' })); assert.match(await bad(call('+447700900111'), 403), /not allowed calls/); assert.match(await bad(call('+18765550101'), 403), /not allowed calls/); await good(call('+15125550172'));
  await good(A.b.put('/api/agency/phone', { countries: '' })); assert.match(await bad(call('+19005550101'), 403), /not allowed calls/); await good(call('+447700900111')); eq(await tx({ scope: 'account', ...at }, async q => noCall(q, acc, (await q.one(`select * from channels where kind = 'twilio'`)) as any, '+4915112345678', true)), 'Your agency has not allowed calls to this country', 'an AI agent does not call there by itself');
  const [num] = (await good(A.b.get(P + '/channels'))).numbers; await bad(A.b.put(`${P}/channels/numbers/${num.id}`, { ...num, forward: '+8821612345678' }), 400, 'forward');
  await good(plat.put(`/api/platform/abuse/limits/${A.id}`, { calls_hour: 4 })); const before = Number(await one(`select count(*)::int from messages where channel = 'Call'`)); let ok = 0; for (let i = 0; i < 6; i++) if ((await call('+15125550172')).status === 200) ok++; eq(ok, 4 - before); await good(plat.put(`/api/platform/abuse/limits/${A.id}`, {}));
});

test('nobody is recorded without hearing it first', async () => {
  const m = (await good(A.b.post(P + '/calls', { number: '+15125550173', record: true }))).id, me = (await A.b.get('/api/boot')).json.me.id as string, x = await hook('out', { CallSid: 'CArec1', From: `client:a${acc.replaceAll('-', '')}_${me.replaceAll('-', '')}`, m }); assert.match(x.body, /record="record-from-answer-dual"/, x.body); const u = /url="https:\/\/crm\.test(\/hooks\/twilio\/\w+\/notice[^"]*)"/.exec(x.body.replaceAll('&#38;', '&')); assert.ok(u, 'the other side hears a sentence first'); assert.match((await hook('', { CallSid: 'CArec2' }, u![1]!)).body, /This call is recorded/);
});

test('a stranger does not learn the name behind an email address, and cannot send advertising with a name', async () => {
  const mail = 'hidden@home.example'; await add('Secret Realname', { email: mail, company: 'Secret Clinic' }); await good(A.b.post(P + '/calendars', { name: 'Visit', minutes: 30, notice_min: 0, hours: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(d => [d, [['09:00', '17:00']]])), people: [(await A.b.get('/api/boot')).json.me.id] }));
  const g = browser('alpha.crm.test'), S1 = '/api/public/book/' + await one(`select slug from calendars where name = 'Visit' order by created_at desc limit 1`), day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10), flat: string[] = await good(g.get(`${S1}/times?from=${day(1)}&to=${day(12)}`));
  assert.ok(flat.length > 3); const b = await good(g.post(S1, { name: 'Curious', email: mail, start: flat[0] })), seen = await good(g.get('/api/public/booking/' + b.token)); eq(seen.name, 'Curious'); assert.ok(!/Secret/.test(JSON.stringify(seen)));
  eq(await one('select contact_id from appointments order by created_at desc limit 1'), await one('select id from contacts where email = $1', [mail]), 'the team still sees who it is');
  for (const name of ['Win https://evil.example now', 'www.evil.example', 'evil.example/win']) await bad(g.post(S1, { name, email: 'target@else.example', start: flat[2] }), 400, 'name');
  const code = await one(`insert into orders (agency_id, account_id, number, contact_id, items, currency, subtotal, total) select agency_id, account_id, 'X-1', id, '[{"name":"Tip","qty":1,"price":500}]', 'USD', 500, 500 from contacts where email = $1 returning code`, [mail]); await q(`update contacts set created_at = now() - interval '2 days' where email = $1`, [mail]);
  const page = String((await g.get('/order/' + code)).raw.body); assert.match(page, /X-1/); assert.match(page, /hidden@home\.example/); assert.ok(!/Secret/.test(page), 'no name on the page of an order that anybody could make');
});

test('STOP stays STOP when the person is added again', async () => {
  await add('Stopper', { phone: '(512) 555-0166' }); await hook('sms', { MessageSid: 'SMstop9', From: '+15125550166', To: '+15125550140', Body: 'STOP' }); const no = (id: string) => q('select no_sms, no_calls, no_email from contacts where id = $1', [id]).then(x => x[0]!);
  const again = await add('Stopper again', { phone: '+1 512 555 0166' }); eq((await no(again)).no_sms, true); eq((await A.b.post(P + '/messages', { contact_id: again, channel: 'SMS', body: 'Hi' })).status, 409);
  await q(`update contacts set deleted_at = now() where phone like '%0166'`); const third = await add('Third', { phone: '512-555-0166' }); eq((await no(third)).no_sms, true, 'also after the first entry was deleted');
  const late = await add('Late', {}); await q(`update contacts set phone = '+15125550166' where id = $1`, [late]); eq((await no(late)).no_sms, true);
  await hook('sms', { MessageSid: 'SMstart9', From: '+15125550166', To: '+15125550140', Body: 'START' }); eq((await no(third)).no_sms, false); eq((await no(late)).no_sms, false, 'a yes counts for all of them');
  const m1 = await add('Mail one', { email: 'both@home.example' }), other = await add('Other number', { phone: '+15125550167' }); await q('update contacts set no_email = true where id = $1', [m1]); eq((await no(await add('Mail two', { email: 'Both@home.example' }))).no_email, true); eq((await no(other)).no_sms, false);
  const Z = await newAccount(A.b, 'Elsewhere'), z = (await good(A.b.post(`/api/accounts/${Z}/contacts`, { name: 'Same person', email: 'both@home.example' }))).id; eq((await tx({ scope: 'account', agency: A.id, account: Z }, x => x.one('select no_email from contacts where id = $1', [z])))!.no_email, false, 'another business is another business');
});

test('free days are given once, also when somebody tries twenty times at once', async () => {
  await good(A.b.post('/api/agency/pay', { key: SK })); const plan = (await good(A.b.post('/api/agency/plans', { name: 'Trial plan', month: 5000, trial: 14, card_first: false, features: ['inbox'], limits: {} }))).id, sys = (s: string, v?: any[]) => tx({ scope: 'system' }, x => x.all(s, v));
  const join = (email: string, i: number) => browser('alpha.crm.test').post('/api/public/join', { plan, business: 'Try ' + i, name: 'Tim Try', email, password: 'correct horse 2' }), clear = () => tx({ scope: 'auth' }, x => x.all('delete from attempts')); await clear();
  await Promise.all(Array.from({ length: 6 }, (_, i) => join(i % 2 ? `tim+${i}@try.example` : 'tim@try.example', i))); eq((await sys(`select 1 from plan_subs where plan_id = $1 and status = 'Trial'`, [plan])).length, 1); await clear();
  const r = await good(join('tim+again@try.example', 9)); assert.ok(S.session(r.url), 'the next one pays'); eq(S.session(r.url)!.body.subscription_data.trial_period_days, undefined); await clear(); await good(join('new@try.example', 10)); eq((await sys(`select 1 from plan_subs where plan_id = $1 and status = 'Trial'`, [plan])).length, 2);
});

test('a form that takes money cannot be sent for nothing', async () => {
  const f = (t: string, id: string, l: string, x: object = {}) => ({ id, t, l, w: 'full', ...x }), form = async (name: string, more: object[]) => { const F = await good(A.b.post(P + '/forms', { name, draft: { th: {}, after: { msg: 'Thanks', pay: true }, pages: [{ t: '', f: [f('email', 'e', 'Email', { r: 1 }), ...more] }] } })); await good(A.b.post(`${P}/forms/${F.id}/publish`, { on: true })); return '/api/public/form/' + (await good(A.b.get(`${P}/forms/${F.id}`))).slug };
  const send = (u: string, answers: object) => browser(H).post(u, { answers: { e: 'form@home.example', ...answers } }), orders = () => one('select count(*)::int from orders'), one_ = await form('Order', [f('product', 'p', 'What', { r: 1, o: ['Whitening = $120.50'] })]), n0 = await orders() as number;
  for (const p of ['Whitening = $120.50', 'Whitening = $120.50\0', ['Whitening = $120.50\0'], ' Whitening = $120.50\0 ']) { const r = await good(send(one_, { p })); assert.ok(r.next, JSON.stringify(p)); eq(S.session(r.next)!.body.line_items[0].price_data.unit_amount, '12050') } await bad(send(one_, { p: 'Whitening = $0.01' }), 422); eq(await orders(), n0 + 4);
  const many = await form('Many', [f('number', 'a', 'Pieces', { r: 1 }), f('number', 'b', 'Nights', { r: 1 }), f('calc', 'c', 'Total', { calc: 'mult' })]); await bad(send(many, { a: '-3', b: '5' }), 422); await bad(send(many, { a: '-3', b: '-5' }), 422); await bad(send(many, { a: '1e20', b: '5' }), 400); assert.ok((await good(send(many, { a: '3', b: '5' }))).next);
});

test('news that nobody signed is refused at every door, also when a secret is missing', async () => {
  const tw = await one(`select hook from channels where kind = 'twilio'`), pay = (await q(`select hook, kind from pay_logins where kind = 'Stripe'`))[0]!.hook, before = await one('select count(*)::int from messages');
  const doors = [`/hooks/twilio/${tw}/sms`, `/hooks/twilio/${tw}/voice`, `/hooks/pay/${pay}`, '/hooks/pay/' + 'a'.repeat(40), '/hooks/flow/' + 'a'.repeat(40), '/hooks/books/quickbooks/platform', '/hooks/books/xero/platform', '/hooks/books/shopify/platform', '/hooks/books/shop/00000000-0000-0000-0000-000000000000', '/hooks/books/woo-keys', '/hooks/meta/app/00000000-0000-0000-0000-000000000000', '/hooks/tiktok/00000000-0000-0000-0000-000000000000', '/hooks/video', '/hooks/video/00000000-0000-0000-0000-000000000000', '/hooks/file/abc.def', '/hooks/sound/abc.def', '/hooks/tune/abc.def'];
  const wrong: Record<string, string> = { 'x-twilio-signature': 'x', 'stripe-signature': `t=${Math.floor(Date.now() / 1000)},v1=00`, 'x-hub-signature-256': 'sha256=00', 'intuit-signature': 'AA==', 'x-xero-signature': 'AA==', 'x-shopify-hmac-sha256': 'AA==', 'x-wc-webhook-signature': 'AA==', 'tiktok-signature': 't=1,s=00', authorization: 'Bearer a.b.c' };
  for (const url of doors) for (const h of [{}, wrong]) { const get = /file|sound|tune/.test(url), r = await server.inject({ method: get ? 'GET' : 'POST', url, headers: { host: 'crm.test', ...(get ? {} : { 'content-type': 'application/json' }), ...h }, ...(get ? {} : { payload: '{"id":"evt_1","type":"checkout.session.completed","From":"+15125550199","Body":"hi"}' }) }); assert.ok(r.statusCode >= 400 && r.statusCode < 500, `${url}: ${r.statusCode} ${r.body.slice(0, 80)}`) } eq(await one('select count(*)::int from messages'), before);
  const { signed } = await import('../server/twilio.ts'), { createHmac } = await import('node:crypto'); eq(signed('', createHmac('sha1', '').update('https://crm.test/hooks/x').digest('base64'), '/hooks/x', {}), false, 'a login without a secret believes nobody');
});

test('money back, twenty times at once, never gives back more than was paid', async () => {
  const u = (await good(browser(H).post(await link(await thing('Chair', 4000)), who('back')))).url; S.pay(u); await openTriesNow(); const p = await one(`select x.id from payments x join contacts c on c.id = x.contact_id where c.email = 'guestback@home.example'`), n = S.refunds.length;
  for (const amount of [-100, 0, 4001, 0.5, 1e18]) await bad(A.b.post(`${M}/transactions/${p}/refund`, { amount }), 400); const r = await twenty(() => A.b.post(`${M}/transactions/${p}/refund`, { amount: 1500 })); eq(r.ok.length, 2); eq(S.refunds.length, n + 2); eq(Number(await one('select refunded from payments where id = $1', [p])), 3000);
});
