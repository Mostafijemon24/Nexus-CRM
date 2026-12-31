// Pretend providers for the tests: Twilio, a server for sending mail and a mailbox. They speak the same protocols on this machine only.
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as tcp } from 'node:net';
import { SMTPServer } from 'smtp-server';

export const SID = 'AC' + 'a'.repeat(32), TOKEN = 'tw-token-1', PN = (n: number) => 'PN' + String(n).padStart(32, '0');
export async function twilio(port = 0) {
  const s = { sent: [] as any[], calls: [] as any[], numbers: new Map<string, any>(), apps: new Map<string, any>(), keys: new Set<string>(), recordings: new Map<string, Buffer>(), mode: '' as '' | 'down' | 'cut' | '21610' | 'busy', n: 0, url: '', slow: 0, auth: new Set<string>(), /** Recordings that run, by where they belong. */ tapes: new Map<string, { sid: string; status: string }[]>(), rooms: [] as { sid: string; name: string; people: Map<string, any> }[], /** Called after a leg got new instructions. */ onLeg: null as null | ((leg: string, f: any) => void), bill: { messages: [] as any[], calls: [] as any[], days: new Map<string, any[]>() } };
  for (const [i, phone, o] of [[1, '+15125550140', {}], [2, '+15125550142', { sms_url: 'https://old.example/sms', voice_url: 'https://demo.twilio.com/welcome' }], [3, '+15125550199', { trunk_sid: 'TK1' }]] as const) s.numbers.set(PN(i), { sid: PN(i), phone_number: phone, friendly_name: ['Main line', 'Recall', 'Trunk'][i - 1], capabilities: { voice: true, sms: true, mms: true }, sms_url: '', sms_method: 'POST', voice_url: '', voice_method: 'POST', status_callback: '', trunk_sid: null, ...o });
  const h = createServer(async (q, r) => {
    let b = ''; for await (const x of q) b += x; const f = Object.fromEntries(new URLSearchParams(b)), u = new URL(q.url!, 'http://x'), p = u.pathname.replace(`/2010-04-01/Accounts/${SID}`, ''), json = (o: object, c = 200) => { r.writeHead(c, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)) };
    s.auth.add(String(q.headers.authorization)); if (q.headers.authorization !== 'Basic ' + Buffer.from(`${SID}:${TOKEN}`).toString('base64')) return json({ code: 20003, message: 'Authenticate', status: 401 }, 401);
    if (p === '.json') return json({ sid: SID, friendly_name: 'Riverbend phones', status: 'active' });
    if (p === '/Applications.json') { const sid = 'AP' + ++s.n; s.apps.set(sid, f); return json({ sid }, 201) } if (p === '/Keys.json') { const sid = 'SK' + ++s.n; s.keys.add(sid); return json({ sid, secret: 'key-secret-1' }, 201) }
    // Rooms (conferences) and the recordings of a running call
    if (p === '/Conferences.json') return json({ conferences: s.rooms.filter(x => x.name === u.searchParams.get('FriendlyName')).map(x => ({ sid: x.sid, friendly_name: x.name, status: 'in-progress' })) });
    const cf = /^\/Conferences\/(\w+)\/Participants(?:\/(\w+))?\.json$/.exec(p); if (cf) { const x = s.rooms.find(x => x.sid === cf[1]); if (!x || cf[2] && !x.people.has(cf[2])) return json({ code: 20404, message: 'Not found' }, 404); s.calls.push({ room: x.sid, leg: cf[2], how: q.method, ...f }); if (!cf[2]) { const sid = 'CAhelp' + ++s.n; x.people.set(sid, f); return json({ call_sid: sid, conference_sid: x.sid }, 201) } if (q.method === 'DELETE') { x.people.delete(cf[2]); r.writeHead(204); return r.end() } Object.assign(x.people.get(cf[2]), f); return json({ call_sid: cf[2] }) }
    const tp = /^\/((?:Calls|Conferences)\/\w+)\/Recordings(?:\/([\w.]+))?\.json$/.exec(p); if (tp && (q.method === 'GET' || tp[2])) { const l = s.tapes.get(tp[1]!) || []; if (q.method === 'GET') return json({ recordings: l }); const t = tp[2] === 'Twilio.CURRENT' ? l.find(x => x.status !== 'completed') : l.find(x => x.sid === tp[2]); if (!t || t.status === 'completed') return json({ code: 21220, message: 'Recording is not in progress' }, 404); t.status = f.Status!; s.calls.push({ tape: t.sid, ...f }); return json(t) }
    if (q.method === 'DELETE') { const i = p.split('/').pop()!.replace('.json', ''); s.apps.delete(i); s.keys.delete(i); s.recordings.delete(i); r.writeHead(204); return r.end() }
    if (p === '/IncomingPhoneNumbers.json') return json({ incoming_phone_numbers: [...s.numbers.values()] });
    let m = /^\/IncomingPhoneNumbers\/(\w+)\.json$/.exec(p); if (m) { const n = s.numbers.get(m[1]!); if (!n) return json({ code: 20404, message: 'Not found' }, 404); for (const [k, v] of Object.entries(f)) n[k.replace(/[A-Z]/g, (c, i) => (i ? '_' : '') + c.toLowerCase())] = v; return json(n) }
    // The bill: what each text and call cost, and the total of a day as Twilio counts it. Two on a page, so that following the pages is tried too.
    if (q.method === 'GET' && /^\/(Messages|Calls|Usage\/Records)\.json$/.test(p)) {
      const k = p === '/Messages.json' ? 'messages' : p === '/Calls.json' ? 'calls' : 'usage_records', d = u.searchParams.get('DateSent') || u.searchParams.get('StartTime') || u.searchParams.get('StartDate')!, all = k === 'usage_records' ? s.bill.days.get(d) || [] : s.bill[k as 'calls'].filter(x => new Date(x.date_sent || x.start_time).toISOString().slice(0, 10) === d), at = Number(u.searchParams.get('Page')) || 0, l = all.slice(at * 2, at * 2 + 2); u.searchParams.set('Page', String(at + 1)); return json({ [k]: l, next_page_uri: all.length > at * 2 + 2 ? u.pathname + '?' + u.searchParams : null });
    }
    if (p === '/Messages.json') {
      if (s.slow) await new Promise(ok => setTimeout(ok, s.slow)); if (s.mode === 'down') return json({ message: 'Service unavailable' }, 503); if (s.mode === 'cut') { s.sent.push(f); return q.socket.destroy() } if (s.mode === '21610') return json({ code: 21610, message: 'Attempt to send to unsubscribed recipient', status: 400 }, 400);
      const sid = 'SM' + String(++s.n).padStart(6, '0'); s.sent.push({ ...f, sid }); return json({ sid, status: 'queued', num_segments: '1' }, 201);
    }
    if (p === '/Calls.json') { const sid = 'CA' + String(++s.n).padStart(6, '0'); s.calls.push({ sid, made: true, ...f }); return json({ sid, status: 'queued' }, 201) } if (/^\/Calls\/\w+\/Recordings\.json$/.test(p)) { s.calls.push({ rec: true, leg: p.split('/')[2], ...f }); const sid = 'RE' + ++s.n, w = p.slice(1).replace('/Recordings.json', ''); s.tapes.set(w, [...s.tapes.get(w) || [], { sid, status: 'in-progress' }]); return json({ sid }, 201) }
    m = /^\/Calls\/(\w+)\.json$/.exec(p); if (m) { s.calls.push({ sid: m[1], ...f }); s.onLeg?.(m[1]!, f); return json({ sid: m[1] }) }
    m = /^\/Recordings\/(\w+)\.mp3$/.exec(p); if (m && s.recordings.has(m[1]!)) { const d = s.recordings.get(m[1]!)!, g = /^bytes=(\d+)-(\d*)$/.exec(String(q.headers.range || '')); if (g) { const e = Math.min(Number(g[2] || d.length - 1), d.length - 1); r.writeHead(206, { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'content-range': `bytes ${g[1]}-${e}/${d.length}`, 'content-length': e - Number(g[1]) + 1 }); return r.end(d.subarray(Number(g[1]), e + 1)) } r.writeHead(200, { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'content-length': d.length }); return r.end(d) }
    if (p === '/Media/1') { r.writeHead(200, { 'content-type': 'image/png' }); return r.end(PNG) } json({ code: 20404, message: 'Not found' }, 404);
  });
  await new Promise<void>(ok => h.listen(port, '127.0.0.1', ok)); s.url = `http://127.0.0.1:${(h.address() as any).port}`; return Object.assign(s, { close: () => { h.closeAllConnections(); h.close() } });
}
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
/** The signature as Twilio describes it in its own library. */
export const sig = (url: string, body: Record<string, string>, token = TOKEN) => createHmac('sha1', token).update(url + Object.keys(body).sort().map(k => k + body[k]).join('')).digest('base64');

export async function mailbox(user: string, password: string) {
  const box = { got: [] as { from: string; to: string; raw: string }[], mails: [] as { uid: number; at: Date; raw: string }[], validity: 7, next: 1, refuse: '' as '' | 'no' | 'later', smtp: 0, imap: 0, logins: 0 };
  const put = (raw: string, at = new Date()) => { box.mails.push({ uid: box.next++, at, raw: raw.replace(/\r?\n/g, '\r\n') }) };
  const smtp = new SMTPServer({ authOptional: false, disabledCommands: ['STARTTLS'], allowInsecureAuth: true, logger: false, onAuth: (a, _s, cb) => a.username === user && a.password === password ? cb(null, { user }) : cb(Object.assign(new Error('Wrong login'), { responseCode: 535 })), onRcptTo: (_a, _s, cb) => box.refuse ? cb(Object.assign(new Error(box.refuse === 'no' ? 'No such user' : 'Try later'), { responseCode: box.refuse === 'no' ? 550 : 451 })) : cb(), onData: (st, s, cb) => { let raw = ''; st.setEncoding('utf8'); st.on('data', d => { raw += d }); st.on('end', () => { box.got.push({ from: (s.envelope.mailFrom as any).address, to: s.envelope.rcptTo[0]!.address, raw }); cb() }) } });
  await new Promise<void>(ok => smtp.listen(0, '127.0.0.1', ok)); box.smtp = (smtp.server.address() as any).port;
  const date = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}-${d.toUTCString().slice(8, 11)}-${d.getUTCFullYear()} ${d.toISOString().slice(11, 19)} +0000`;
  const imap = tcp(c => {
    c.on('error', () => {}); c.write('* OK [CAPABILITY IMAP4rev1] ready\r\n'); let rest = '';
    const line = (l: string) => {
      const [tag, cmd0 = '', ...a] = l.split(' '); let cmd = cmd0.toUpperCase(); if (cmd === 'UID') cmd += ' ' + a.shift()!.toUpperCase(); const ok = (t = 'done') => c.write(`${tag} OK ${t}\r\n`), strip = (s = '') => s.replace(/^"|"$/g, '');
      if (cmd === 'LOGIN') { box.logins++; return strip(a[0]) === user && strip(a[1]) === password ? ok() : c.write(`${tag} NO [AUTHENTICATIONFAILED] wrong\r\n`) }
      if (cmd === 'CAPABILITY') { c.write('* CAPABILITY IMAP4rev1\r\n'); return ok() } if (cmd === 'LIST' || cmd === 'LSUB') { c.write(`* ${cmd} (\\HasNoChildren) "/" INBOX\r\n`); return ok() }
      if (cmd === 'SELECT' || cmd === 'EXAMINE') { c.write(`* FLAGS (\\Seen)\r\n* ${box.mails.length} EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY ${box.validity}] v\r\n* OK [UIDNEXT ${box.next}] n\r\n`); return ok(`[READ-${cmd === 'EXAMINE' ? 'ONLY' : 'WRITE'}] ok`) }
      if (cmd === 'UID FETCH') {
        const [lo, hi] = a[0]!.split(':'), max = box.next - 1, from = Number(lo), to = hi === undefined ? from : hi === '*' ? Math.max(max, 0) : Number(hi), body = /BODY\.PEEK\[\]/i.test(l), want = box.mails.map((m, i) => ({ ...m, seq: i + 1 })).filter(m => m.uid >= Math.min(from, to) && m.uid <= Math.max(from, to));
        for (const m of want) c.write(body ? `* ${m.seq} FETCH (UID ${m.uid} BODY[]<0> {${Buffer.byteLength(m.raw)}}\r\n${m.raw})\r\n` : `* ${m.seq} FETCH (UID ${m.uid} INTERNALDATE "${date(m.at)}")\r\n`); return ok();
      }
      if (cmd === 'LOGOUT') { c.write('* BYE\r\n'); ok(); return c.end() } if (['NOOP', 'CLOSE', 'UNSELECT', 'CHECK'].includes(cmd)) return ok(); c.write(`${tag} BAD unknown\r\n`);
    };
    c.on('data', d => { rest += d; let i; while ((i = rest.indexOf('\r\n')) >= 0) { const l = rest.slice(0, i); rest = rest.slice(i + 2); if (l) line(l) } });
  });
  await new Promise<void>(ok => imap.listen(0, '127.0.0.1', ok)); box.imap = (imap.address() as any).port; const socks = new Set<any>(); imap.on('connection', s => { socks.add(s); s.on('close', () => socks.delete(s)) });
  return Object.assign(box, { put, close: () => { smtp.close(() => {}); socks.forEach(s => s.destroy()); imap.close() } });
}

/** The AI service. `say` gets each request and returns what the AI answers: a text, tools it wants to use, an object for a fixed form, or an error. */
export type Say = { text?: string; json?: object; tools?: [string, object][]; stop?: string; status?: number; message?: string; in?: number; out?: number; cut?: boolean; wait?: number };
export async function claude(port = 0) {
  const s = { seen: [] as any[], keys: new Set<string>(), good: new Set(['sk-ant-test-key-000000000001', 'sk-ant-test-key-000000000002']), say: ((_b: any) => ({ text: 'Fine.' })) as (b: any) => Say | Promise<Say>, url: '', n: 0 };
  const h = createServer(async (q, r) => {
    let b = ''; for await (const x of q) b += x; const json = (o: object, c = 200) => { r.writeHead(c, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)) }, key = String(q.headers['x-api-key'] || q.headers.authorization || '').replace(/^Bearer /, ''); s.keys.add(key);
    if (!s.good.has(key)) return json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401); if (q.url!.startsWith('/v1/models')) return json({ data: [], has_more: false, first_id: null, last_id: null });
    const body = JSON.parse(b); s.seen.push(body); const a = await s.say(body); if (a.wait) await new Promise(ok => setTimeout(ok, a.wait)); if (a.cut) return q.socket.destroy(); if (a.status) return json({ type: 'error', error: { type: 'api_error', message: a.message || 'Overloaded' } }, a.status);
    const content = [...(a.text ? [{ type: 'text', text: a.text, citations: null }] : []), ...(a.json ? [{ type: 'text', text: JSON.stringify(a.json), citations: null }] : []), ...(a.tools || []).map(([name, input]) => ({ type: 'tool_use', id: 'toolu_' + ++s.n, name, input }))], usage = { input_tokens: a.in ?? 1000, output_tokens: a.out ?? 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, msg = { id: 'msg_' + ++s.n, type: 'message', role: 'assistant', model: body.model, content, stop_reason: a.stop || (a.tools ? 'tool_use' : 'end_turn'), stop_sequence: null, usage };
    if (!body.stream) return json(msg); r.writeHead(200, { 'content-type': 'text/event-stream' }); const ev = (type: string, o: object) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
    ev('message_start', { message: { ...msg, content: [], stop_reason: null } }); content.forEach((c: any, index) => { ev('content_block_start', { index, content_block: c.type === 'text' ? { ...c, text: '' } : { ...c, input: {} } }); ev('content_block_delta', { index, delta: c.type === 'text' ? { type: 'text_delta', text: c.text } : { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } }); ev('content_block_stop', { index }) }); ev('message_delta', { delta: { stop_reason: msg.stop_reason, stop_sequence: null }, usage }); ev('message_stop', {}); r.end();
  });
  await new Promise<void>(ok => h.listen(port, '127.0.0.1', ok)); s.url = `http://127.0.0.1:${(h.address() as any).port}`; return Object.assign(s, { close: () => { h.closeAllConnections(); h.close() } });
}

/** Reads a[b][0][c]=1 back into an object, as Stripe does. */
const nest = (f: URLSearchParams) => { const o: any = {}; for (const [k, v] of f) { const p = k.replace(/\]/g, '').split('['); let x = o; p.forEach((n, i) => { if (i === p.length - 1) x[n] = v; else x = x[n] ??= /^\d+$/.test(p[i + 1]!) ? [] : {} }) } return o };
export const SK = 'sk_test_' + 'a'.repeat(24), WH = 'whsec_test_1';
/** Stripe. `pay` is the customer who fills in the card on the payment page, `renew` the next month of a subscription. */
export async function stripeFake(port = 0) {
  const day = 86400, now = () => Math.floor(Date.now() / 1000), s = { url: '', n: 0, seen: [] as { method: string; path: string; body: any; once?: string }[], once: new Map<string, any>(), sessions: new Map<string, any>(), subs: new Map<string, any>(), invoices: new Map<string, any>(), intents: new Map<string, any>(), refunds: [] as any[], hooks: new Map<string, any>(), coupons: new Map<string, any>(), rates: new Map<string, any>(), prices: [] as any[], mode: '' as '' | 'down' | 'decline', keys: new Set([SK]) };
  const id = (p: string) => `${p}_${String(++s.n).padStart(6, '0')}`, num = (v: any) => Number(v) || 0;
  const line = (l: any) => num(l.quantity || 1) * num(l.price_data.unit_amount), taxOn = (l: any, n: number) => (l.tax_rates || []).reduce((t: number, r: string) => { const x = s.rates.get(r); return t + (x.inclusive === 'true' ? 0 : Math.round(n * num(x.percentage) / 100)) }, 0);
  const total = (l: any[], off = 0) => { const n = l.reduce((a, x) => a + line(x), 0); return n - off + l.reduce((a, x) => a + taxOn(x, line(x)), 0) };
  const bill = (sub: any, amount: number, reason: string, ok: boolean) => { const i = { id: id('in'), object: 'invoice', customer: sub.customer, currency: sub.currency, amount_paid: ok ? amount : 0, amount_due: amount, status: ok ? 'paid' : 'open', billing_reason: reason, attempt_count: 1, next_payment_attempt: ok ? null : now() + 3 * day, livemode: false, hosted_invoice_url: 'https://pay.example/' + s.n, parent: { type: 'subscription_details', subscription_details: { subscription: sub.id, metadata: sub.metadata } }, pi: id('pi') }; s.invoices.set(i.id, i); s.intents.set(i.pi, { id: i.pi, amount, invoice: i.id }); return i };
  const api = Object.assign(s, {
    session: (url: string) => s.sessions.get(url.split('/').pop()!),
    pay(url: string, o: { decline?: boolean; tax?: number } = {}) {
      const x = s.sessions.get(url.split('/').pop()!); if (!x) throw new Error('no such page: ' + url); if (o.decline) { x.payment_intent = { id: id('pi'), last_payment_error: { message: 'Your card was declined.' } }; return x } const b = x.body, cus = b.customer || id('cus'); x.status = 'complete'; x.customer = cus; x.payment_status = 'paid'; x.total_details = { amount_tax: o.tax || 0 };
      if (b.mode === 'subscription') {
        const rec = b.line_items.filter((l: any) => l.price_data.recurring), trial = num(b.subscription_data?.trial_period_days), r = rec[0].price_data.recurring, c = b.discounts?.[0] && s.coupons.get(b.discounts[0].coupon), n = b.line_items.reduce((a: number, l: any) => a + line(l), 0), off = c ? c.percent_off ? Math.round(n * num(c.percent_off) / 100) : num(c.amount_off) : 0;
        const sub = { id: id('sub'), object: 'subscription', customer: cus, currency: rec[0].price_data.currency, status: trial ? 'trialing' : 'active', metadata: b.subscription_data?.metadata || {}, cancel_at_period_end: false, pause_collection: null, items: { data: rec.map((l: any) => ({ id: id('si'), quantity: num(l.quantity || 1), current_period_end: now() + (trial || (r.interval === 'year' ? 365 : r.interval === 'week' ? 7 : 30)) * day, price: { unit_amount: num(l.price_data.unit_amount), product: id('prod'), recurring: { interval: l.price_data.recurring.interval, interval_count: num(l.price_data.recurring.interval_count || 1) } } })) } }; s.subs.set(sub.id, sub); x.subscription = sub;
        const amount = trial ? 0 : total(b.line_items, off), i = bill(sub, amount, 'subscription_create', true); x.amount_total = amount; x.invoice = i.id; if (!amount) x.payment_status = 'no_payment_required';
      } else { const n = b.line_items.reduce((a: number, l: any) => a + line(l), 0) + (o.tax || 0), pi = { id: id('pi'), amount: n, payment_method: id('pm'), metadata: b.payment_intent_data?.metadata, latest_charge: { id: id('ch'), payment_method_details: { type: 'card', card: { brand: 'visa', last4: '4242' } } } }; s.intents.set(pi.id, pi); x.payment_intent = pi; x.amount_total = n } return x;
    },
    renew(sub: string, ok = true) { const x = s.subs.get(sub), n = x.items.data.reduce((a: number, i: any) => a + i.quantity * i.price.unit_amount, 0); if (ok) for (const i of x.items.data) i.current_period_end += 30 * day; x.status = ok ? 'active' : 'past_due'; return bill(x, n, 'subscription_cycle', ok) },
    /** The text and the signature as Stripe sends them. */
    news(type: string, object: any, secret = WH, event = id('evt')) { const raw = JSON.stringify({ id: event, object: 'event', type, data: { object } }), t = now(); return { raw, head: { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}` } } },
  });
  const h = createServer(async (q, r) => {
    let b = ''; for await (const x of q) b += x; const u = new URL(q.url!, 'http://x'), p = u.pathname.replace('/v1', ''), body = nest(q.method === 'GET' ? u.searchParams : new URLSearchParams(b)), once = q.headers['idempotency-key'] as string | undefined, json = (o: object, c = 200) => { if (c === 200 && once) s.once.set(once, o); r.writeHead(c, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)) }, no = (message: string, c = 400, code = '') => json({ error: { message, code } }, c), G = q.method === 'GET', D = q.method === 'DELETE'; let m;
    s.seen.push({ method: q.method!, path: p, body, once }); if (s.mode === 'down') return q.socket.destroy(); if (!s.keys.has(String(q.headers.authorization).replace('Bearer ', ''))) return no('Invalid API Key provided', 401); if (once && s.once.has(once)) return json(s.once.get(once));
    if (p === '/balance') return json({ object: 'balance' }); if (p === '/webhook_endpoints') { const x = { id: id('we'), secret: WH, ...body }; s.hooks.set(x.id, x); return json(x) } if (D && (m = /^\/webhook_endpoints\/(\w+)$/.exec(p))) { s.hooks.delete(m[1]!); return json({ deleted: true }) }
    if (p === '/tax_rates') { const x = { id: id('txr'), ...body }; s.rates.set(x.id, x); return json(x) } if (p === '/coupons') { const x = { id: id('co'), ...body }; s.coupons.set(x.id, x); return json(x) } if (p === '/prices') return json({ data: s.prices, has_more: false });
    if (p === '/checkout/sessions') { if (body.line_items.some((l: any) => !(num(l.price_data.unit_amount) >= 0) || !l.price_data.product_data?.name)) return no('Invalid line item'); const x = { id: id('cs'), object: 'checkout.session', status: 'open', payment_status: 'unpaid', client_reference_id: body.client_reference_id, livemode: false, body } as any; x.url = 'https://checkout.stripe.test/c/' + x.id; s.sessions.set(x.id, x); return json(x) }
    if ((m = /^\/checkout\/sessions\/(\w+)$/.exec(p))) { const x = s.sessions.get(m[1]!); return x ? json({ ...x, body: undefined }) : no('No such checkout.session', 404) }
    if ((m = /^\/subscriptions\/(\w+)$/.exec(p))) { const x = s.subs.get(m[1]!); if (!x) return no('No such subscription', 404); if (D) x.status = 'canceled'; else if (!G) { if ('pause_collection' in body) x.pause_collection = body.pause_collection || null; if ('cancel_at_period_end' in body) x.cancel_at_period_end = body.cancel_at_period_end === 'true'; if (body.items) { const d = body.items[0].price_data; Object.assign(x.items.data[0].price, { unit_amount: num(d.unit_amount), recurring: { interval: d.recurring.interval, interval_count: 1 } }) } } return json(x) }
    if (p === '/invoices') return json({ data: [...s.invoices.values()].filter(i => i.parent.subscription_details.subscription === body.subscription && (!body.status || i.status === body.status)).reverse() });
    if ((m = /^\/invoices\/(\w+)\/pay$/.exec(p))) { const i = s.invoices.get(m[1]!); if (s.mode === 'decline') { i.attempt_count++; return no('Your card was declined.', 402, 'card_declined') } Object.assign(i, { status: 'paid', amount_paid: i.amount_due }); s.subs.get(i.parent.subscription_details.subscription).status = 'active'; return json(i) }
    if (p === '/invoice_payments') return json({ data: [...s.invoices.values()].filter(i => body.invoice ? i.id === body.invoice : i.pi === body.payment?.payment_intent).map(i => ({ invoice: i.id, payment: { type: 'payment_intent', payment_intent: i.pi } })) });
    if (p === '/refunds') { const pi = s.intents.get(body.payment_intent); if (!pi) return no('No such payment_intent', 404); const n = num(body.amount), had = s.refunds.filter(x => x.payment_intent === pi.id).reduce((a, x) => a + x.amount, 0); if (n + had > pi.amount) return no('Refund amount is greater than unrefunded amount'); const x = { id: id('re'), payment_intent: pi.id, amount: n, status: 'succeeded' }; s.refunds.push(x); return json(x) }
    if (p === '/billing_portal/sessions') return json({ url: 'https://billing.stripe.test/' + body.customer });
    if (p === '/payment_intents') { if (s.mode === 'decline') return no('Your card was declined.', 402, 'card_declined'); const x = { id: id('pi'), amount: num(body.amount), status: 'succeeded', livemode: false }; s.intents.set(x.id, x); return json(x) } no('Unrecognized request URL', 404);
  });
  await new Promise<void>(ok => h.listen(port, '127.0.0.1', ok)); s.url = `http://127.0.0.1:${(h.address() as any).port}`; return Object.assign(api, { close: () => { h.closeAllConnections(); h.close() } });
}
/** PayPal: an order is made, the customer agrees, and only then the money is taken. */
export async function paypalFake(port = 0) {
  const s = { url: '', n: 0, orders: new Map<string, any>(), refunds: [] as any[], captures: 0, once: new Map<string, any>(), decline: false }; const h = createServer(async (q, r) => {
    let b = ''; for await (const x of q) b += x; const p = new URL(q.url!, 'http://x').pathname, json = (o: object, c = 200) => { r.writeHead(c, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)) }, once = q.headers['paypal-request-id'] as string | undefined; let m;
    if (p === '/v1/oauth2/token') return q.headers.authorization === 'Basic ' + Buffer.from('paypal-client-1:paypal-secret-1').toString('base64') ? json({ access_token: 'pp-pass', expires_in: 3000 }) : json({ error: 'invalid_client' }, 401); if (q.headers.authorization !== 'Bearer pp-pass') return json({}, 401); const body = b ? JSON.parse(b) : {}; if (once && s.once.has(once)) return json(s.once.get(once));
    if (p === '/v2/checkout/orders') { const o: any = { id: 'PP' + ++s.n, status: 'PAYER_ACTION_REQUIRED', purchase_units: body.purchase_units, links: [{ rel: 'payer-action', href: 'https://paypal.test/PP' + s.n }] }; s.orders.set(o.id, o); if (once) s.once.set(once, o); return json(o) }
    if ((m = /^\/v2\/checkout\/orders\/(\w+)(\/capture)?$/.exec(p))) { const o = s.orders.get(m[1]!); if (!o) return json({ name: 'RESOURCE_NOT_FOUND' }, 404); if (m[2]) { if (s.decline) return json({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'INSTRUMENT_DECLINED', description: 'The card was declined.' }] }, 422); if (o.status !== 'APPROVED') return json({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_NOT_APPROVED' }] }, 422); s.captures++; o.status = 'COMPLETED'; o.purchase_units[0].payments = { captures: [{ id: 'CAP' + ++s.n, status: 'COMPLETED', amount: o.purchase_units[0].amount }] }; if (once) s.once.set(once, o) } return json(o) }
    if ((m = /^\/v2\/payments\/captures\/(\w+)\/refund$/.exec(p))) { const x = { id: 'RF' + ++s.n, status: 'COMPLETED', capture: m[1], amount: body.amount }; s.refunds.push(x); if (once) s.once.set(once, x); return json(x) } json({}, 404);
  });
  await new Promise<void>(ok => h.listen(port, '127.0.0.1', ok)); s.url = `http://127.0.0.1:${(h.address() as any).port}`; return Object.assign(s, { agree: (url: string) => { s.orders.get(url.split('/').pop()!).status = 'APPROVED' }, close: () => { h.closeAllConnections(); h.close() } });
}

/** Stands in for every other service: Google, Microsoft, LinkedIn... Set process.env.TEST_OUT to its url before importing setup.ts. An address is written as host/path. */
export async function outFake(port = 0) {
  type Ask = { method: string; at: string; query: URLSearchParams; headers: Record<string, any>; body: any; text: string };
  const on: [RegExp, (a: Ask) => any][] = [], log: Ask[] = [];
  const s = createServer((r, w) => { const l: Buffer[] = []; r.on('data', d => l.push(d)); r.on('end', async () => {
    const u = new URL(r.url!, 'http://x'), text = Buffer.concat(l).toString('utf8'); let body: any = text; try { body = JSON.parse(text) } catch { if (/x-www-form/.test(r.headers['content-type'] || '')) body = Object.fromEntries(new URLSearchParams(text)) }
    const a: Ask = { method: r.method!, at: u.pathname.slice(1), query: u.searchParams, headers: r.headers, body, text }; log.push(a); const h = on.findLast(([x]) => x.test(`${a.method} ${a.at}`)); let v: any; try { v = h ? await h[1](a) : { status: 404, json: { error: { message: 'Nothing here' } } } } catch (e) { v = { status: 500, json: { error: { message: String(e) } } } }
    const raw = v instanceof Buffer ? { data: v } : v && ('status' in v || 'data' in v) ? v : { json: v }; w.writeHead(raw.status || 200, { 'content-type': raw.type || (raw.data ? 'application/octet-stream' : 'application/json'), ...raw.headers }); w.end(raw.data ?? JSON.stringify(raw.json ?? {}));
  }) });
  await new Promise<void>(ok => s.listen(port, '127.0.0.1', ok)); s.unref();
  /** answer(/^GET www.googleapis.com\/calendar/, a => ({ items: [] })). The newest one that fits wins. Return { status, json } for an error. */
  return { url: `http://127.0.0.1:${(s.address() as any).port}`, log, answer: (x: RegExp, f: (a: Ask) => any) => { on.push([x, f]) }, close: () => s.close() };
}

/** Meta as WhatsApp, Messenger and Instagram see it. Give it the outFake; it answers for graph.facebook.com and keeps what was sent. news() signs a delivery like Meta does. */
export const META = { app: '900100200300', secret: 'meta-app-secret-1', token: 'EAAtoken1', page: '700800900', pageToken: 'EAApage1', ig: '178400001', waba: '555000111', phone: '106540001' };
export function metaFake(F: Awaited<ReturnType<typeof outFake>>) {
  const s = { sent: [] as any[], n: 0, no: null as null | { code: number; message?: string; error_subcode?: number; is_transient?: boolean }, templates: [] as any[], uploads: 0 }, G = 'graph\\.facebook\\.com/v27\\.0/', err = (e: any, status = 400) => ({ status, json: { error: { message: 'Meta says no', type: 'OAuthException', ...e } } });
  const may = (a: any, t: string[]) => t.includes(String(a.headers.authorization || '').replace('Bearer ', '')), on = (r: string, t: string[], f: (a: any) => any) => F.answer(new RegExp(r.replace('G/', G)), a => may(a, t) ? s.no ? err(s.no) : f(a) : err({ code: 190 }, 401));
  on(`^POST G/\\d+/media$`, [META.token], () => ({ id: 'media' + ++s.uploads })); on(`^GET G/media\\w+$`, [META.token], a => ({ id: a.at.split('/').pop(), url: 'https://lookaside.fbsbx.com/' + a.at.split('/').pop(), mime_type: 'image/png', file_size: 70 })); F.answer(/^GET lookaside\.fbsbx\.com/, a => may(a, [META.token]) ? { data: PNG, type: 'image/png' } : { status: 401, json: {} }); F.answer(/^GET scontent\.fbcdn\.net/, () => ({ data: PNG, type: 'image/png' }));
  on(`^POST G/${META.phone}/messages$`, [META.token], a => { s.sent.push(a.body); return { messaging_product: 'whatsapp', messages: [{ id: 'wamid.OUT' + ++s.n }] } }); on(`^POST G/(${META.page})/messages$`, [META.pageToken], a => { s.sent.push(a.body); return { recipient_id: a.body.recipient.id || 'psid-from-comment', message_id: 'm_OUT' + ++s.n } });
  on(`^GET G/(psid|igsid)\\w*$`, [META.pageToken], a => a.query.get('fields')!.includes('username') ? { name: 'Ines Gram', username: 'ines.gram' } : { first_name: 'Paula', last_name: 'Page' });
  return s;
}
export const wa = (v: any, field = 'messages') => ({ object: 'whatsapp_business_account', entry: [{ id: META.waba, changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15550783881', phone_number_id: META.phone }, ...v } }] }] });
