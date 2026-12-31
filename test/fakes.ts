// Pretend providers for the tests: Twilio, a server for sending mail and a mailbox. They speak the same protocols on this machine only.
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as tcp } from 'node:net';
import { SMTPServer } from 'smtp-server';

export const SID = 'AC' + 'a'.repeat(32), TOKEN = 'tw-token-1', PN = (n: number) => 'PN' + String(n).padStart(32, '0');
export async function twilio(port = 0) {
  const s = { sent: [] as any[], calls: [] as any[], numbers: new Map<string, any>(), apps: new Map<string, any>(), keys: new Set<string>(), recordings: new Map<string, Buffer>(), mode: '' as '' | 'down' | 'cut' | '21610' | 'busy', n: 0, url: '', slow: 0, auth: new Set<string>() };
  for (const [i, phone, o] of [[1, '+15125550140', {}], [2, '+15125550142', { sms_url: 'https://old.example/sms', voice_url: 'https://demo.twilio.com/welcome' }], [3, '+15125550199', { trunk_sid: 'TK1' }]] as const) s.numbers.set(PN(i), { sid: PN(i), phone_number: phone, friendly_name: ['Main line', 'Recall', 'Trunk'][i - 1], capabilities: { voice: true, sms: true, mms: true }, sms_url: '', sms_method: 'POST', voice_url: '', voice_method: 'POST', status_callback: '', trunk_sid: null, ...o });
  const h = createServer(async (q, r) => {
    let b = ''; for await (const x of q) b += x; const f = Object.fromEntries(new URLSearchParams(b)), u = new URL(q.url!, 'http://x'), p = u.pathname.replace(`/2010-04-01/Accounts/${SID}`, ''), json = (o: object, c = 200) => { r.writeHead(c, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)) };
    s.auth.add(String(q.headers.authorization)); if (q.headers.authorization !== 'Basic ' + Buffer.from(`${SID}:${TOKEN}`).toString('base64')) return json({ code: 20003, message: 'Authenticate', status: 401 }, 401);
    if (p === '.json') return json({ sid: SID, friendly_name: 'Riverbend phones', status: 'active' });
    if (p === '/Applications.json') { const sid = 'AP' + ++s.n; s.apps.set(sid, f); return json({ sid }, 201) } if (p === '/Keys.json') { const sid = 'SK' + ++s.n; s.keys.add(sid); return json({ sid, secret: 'key-secret-1' }, 201) }
    if (q.method === 'DELETE') { const i = p.split('/').pop()!.replace('.json', ''); s.apps.delete(i); s.keys.delete(i); s.recordings.delete(i); r.writeHead(204); return r.end() }
    if (p === '/IncomingPhoneNumbers.json') return json({ incoming_phone_numbers: [...s.numbers.values()] });
    let m = /^\/IncomingPhoneNumbers\/(\w+)\.json$/.exec(p); if (m) { const n = s.numbers.get(m[1]!); if (!n) return json({ code: 20404, message: 'Not found' }, 404); for (const [k, v] of Object.entries(f)) n[k.replace(/[A-Z]/g, (c, i) => (i ? '_' : '') + c.toLowerCase())] = v; return json(n) }
    if (p === '/Messages.json') {
      if (s.slow) await new Promise(ok => setTimeout(ok, s.slow)); if (s.mode === 'down') return json({ message: 'Service unavailable' }, 503); if (s.mode === 'cut') { s.sent.push(f); return q.socket.destroy() } if (s.mode === '21610') return json({ code: 21610, message: 'Attempt to send to unsubscribed recipient', status: 400 }, 400);
      const sid = 'SM' + String(++s.n).padStart(6, '0'); s.sent.push({ ...f, sid }); return json({ sid, status: 'queued', num_segments: '1' }, 201);
    }
    if (p === '/Calls.json') { const sid = 'CA' + String(++s.n).padStart(6, '0'); s.calls.push({ sid, made: true, ...f }); return json({ sid, status: 'queued' }, 201) } if (/^\/Calls\/\w+\/Recordings\.json$/.test(p)) { s.calls.push({ rec: true, ...f }); return json({ sid: 'RE' + ++s.n }, 201) }
    m = /^\/Calls\/(\w+)\.json$/.exec(p); if (m) { s.calls.push({ sid: m[1], ...f }); return json({ sid: m[1] }) }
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
