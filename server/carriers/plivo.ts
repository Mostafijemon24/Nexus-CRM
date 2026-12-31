// Plivo. It has its own XML for calls, so ours is rewritten, and rooms, hold and pause are put together from its REST API.
// Sources: plivo/plivo-node, plivo-python and plivo-go (addresses, fields, XML elements, signatures), plivo-browser-sdk, and the pages about calls, conferences and callbacks on plivo.com/docs.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { open, seal } from '../crypto.ts';
import { tx } from '../db.ts';
import { waiting } from '../line/settings.ts';
import { hookUrl, identity, TwilioError, whoIs } from '../twilio.ts';
import { ask, bare, cannot, clientOf, COMPANIES, e, fetchFile, more, near, note, ours, person, personAt, plus, recall, sound, started, steps, tag, take, text, userAt, willRing, type Ask, type Company, type Phone, type Tag } from './base.ts';

const API = 'https://api.plivo.com/v1/Account/', NAME = 'Plivo';
const SPEAKS = ['en-US', 'en-GB', 'en-AU', 'es-ES', 'es-US', 'fr-FR', 'fr-CA', 'de-DE', 'it-IT', 'pt-BR', 'pt-PT'];
const HEARS = ['en-US', 'en-GB', 'en-AU', 'es-US', 'es-ES', 'fr-FR', 'de-DE', 'it-IT', 'pt-BR'];
const WHY: Record<string, string> = { 30: 'The phone company took this message for spam', 420: 'This number is not part of a registration for texts in the USA (10DLC) yet. Finish it at Plivo.', 950: 'The daily limit for texts to T-Mobile phones is reached' };
const go = (p: Pick<Phone, 's'>, method: string, path: string, json?: unknown) => ask(NAME, `${API}${e(p.s.id)}/${path}`, { method, headers: { authorization: 'Basic ' + Buffer.from(`${p.s.id}:${p.s.token}`).toString('base64'), accept: 'application/json' }, ...(json ? { json } : {}) }, r => ({ text: typeof r.json?.error === 'string' ? r.json.error : r.json?.error?.error || r.json?.message }));
const quiet = (x: Promise<unknown>) => x.catch(() => {}), gone = (er: unknown) => er instanceof TwilioError && er.status === 404, sip = (n: string) => `sip:${n}@phone.plivo.com`;
type Tape = { sid: string; status: string };

const tapesOf = async (p: Phone, leg: string): Promise<Tape[]> => await recall(p, 'tape:' + leg) || [];
/** A recording runs until it is stopped here. Plivo has no pause, so a pause ends it, and the next part is a new one. */
async function tape(p: Phone, leg: string, back: string): Promise<Tape> { const r = await go(p, 'POST', `Call/${e(leg)}/Record/`, { time_limit: 14400, file_format: 'mp3', callback_url: back, callback_method: 'POST' }), t = { sid: String(r.recording_id), status: 'in-progress' }; await note(p, 'tape:' + leg, [...await tapesOf(p, leg), t]); return t }
async function untape(p: Phone, leg: string) { const l = await tapesOf(p, leg); if (!l.some(t => t.status === 'in-progress')) return false; await go(p, 'DELETE', `Call/${e(leg)}/Record/`).catch(er => { if (!gone(er)) throw er }); await note(p, 'tape:' + leg, l.map(t => ({ ...t, status: 'completed' }))); return true }
/** Gives one side of a call new instructions. Two connected sides are always sent on together, so that nobody is left behind in silence. */
async function send(p: Phone, leg: string, url: string) {
  const d = await recall(p, 'dial:' + leg) as { a: string; b: string } | null; if (!d) return await go(p, 'POST', `Call/${e(leg)}/`, { legs: 'aleg', aleg_url: url, aleg_method: 'POST' });
  const room = ours(url).what === 'room', other = room ? url : hookUrl(p.hook, 'x', { k: 'end' }); if (room) await Promise.all([untape(p, d.a), untape(p, d.b)]);
  const r = await go(p, 'POST', `Call/${e(d.a)}/`, { legs: 'both', aleg_url: leg === d.a ? url : other, aleg_method: 'POST', bleg_url: leg === d.b ? url : other, bleg_method: 'POST' }); await take(p, 'dial:' + d.a); await take(p, 'dial:' + d.b); return r;
}
const room = (p: Phone, name: string) => go(p, 'GET', `Conference/${e(name)}/`);
const member = async (p: Phone, name: string, leg: string) => { const m = ((await room(p, name)).members || []).find((m: any) => m.call_uuid === leg); if (!m) throw new TwilioError('This person is not in the call', 404); return `Conference/${e(name)}/Member/${e(m.member_id)}/` };

/* What we ask, from the words of Twilio into those of Plivo */
async function api(p: Phone, method: string, path: string, f: Record<string, any>): Promise<any> {
  const [u, qs = ''] = path.split('?') as [string, string?], z = new URLSearchParams(qs); let m: RegExpExecArray | null;
  if (u === '' && method === 'GET') { await go(p, 'GET', ''); return { status: 'active' } }
  if (u === '/Messages.json') { const files = [f.MediaUrl || []].flat(), r = await go(p, 'POST', 'Message/', { src: f.From, dst: f.To, ...(f.Body ? { text: f.Body } : {}), type: files.length ? 'mms' : 'sms', ...(files.length ? { media_urls: files } : {}), url: f.StatusCallback, method: 'POST' }); return { sid: [r.message_uuid].flat()[0], num_segments: 1 } }
  if (u === '/Calls.json') {
    const z = ours(f.Url).z, back = z.m && f.StatusCallback ? more(f.StatusCallback, { m: z.m }) : f.StatusCallback, late = f.AsyncAmd === 'true';
    await go(p, 'POST', 'Call/', { from: f.From, to: f.To, answer_url: f.Url, answer_method: 'POST', ring_url: back, ring_method: 'POST', hangup_url: back, hangup_method: 'POST', ring_timeout: Number(f.Timeout) || 30, ...(f.MachineDetection && late ? { machine_detection: 'true', machine_detection_url: f.AsyncAmdStatusCallback, machine_detection_method: 'POST' } : f.MachineDetection === 'Enable' ? { machine_detection: 'hangup' } : {}) });
    return { sid: null }; // the number of the call itself comes with the first report
  }
  if (m = /^\/Calls\/([^/]+)\.json$/.exec(u)) {
    const leg = m[1]!; if (method === 'GET') return await go(p, 'GET', `Call/${e(leg)}/`);
    if (f.Status) { try { return await go(p, 'DELETE', `Call/${e(leg)}/`) } catch (er) { if (!gone(er)) throw er; return await go(p, 'DELETE', `Request/${e(leg)}/`) } }
    if (f.Twiml) { const k = randomBytes(9).toString('hex'), beep = await take(p, 'machine:' + leg); await note(p, 'x:' + k, { xml: f.Twiml, beep: !!beep }); return await send(p, leg, hookUrl(p.hook, 'x', { k })) } return await send(p, leg, f.Url);
  }
  if (u === '/Conferences.json') { const n = z.get('FriendlyName') || ''; try { await room(p, n); return { conferences: [{ sid: n }] } } catch (er) { if (gone(er)) return { conferences: [] }; throw er } }
  if (m = /^\/Conferences\/([^/]+)\/Participants\.json$/.exec(u)) {
    let to = String(f.To); const c = /^client:([^?]+)\??(.*)$/.exec(to); if (c) { const w = whoIs(c[1]!), n = w && await personAt(p, w.user); if (!n) throw new TwilioError('This person has not opened the phone here yet', 409); await willRing(p, w!.user, f.From, Object.fromEntries(new URLSearchParams(c[2]!))); to = sip(n.name) }
    const r = await go(p, 'POST', 'Call/', { from: f.From, to, answer_url: hookUrl(p.hook, 'guest', { ...ours(f.StatusCallback).z, room: m[1]! }), answer_method: 'POST', hangup_url: f.StatusCallback, hangup_method: 'POST', ring_timeout: Number(f.Timeout) || 30 }); return { call_sid: r.request_uuid };
  }
  if (m = /^\/Conferences\/([^/]+)\/Participants\/([^/]+)\.json$/.exec(u)) {
    const [, name, leg] = m as unknown as [string, string, string]; if (f.EndConferenceOnExit) { await member(p, name, leg); if (f.EndConferenceOnExit === 'true') await note(p, `last:${name}:${leg}`, true); else await take(p, `last:${name}:${leg}`); return {} }
    const w = await member(p, name, leg); if (method === 'DELETE') return await go(p, 'DELETE', w);
    if (f.Hold === 'true') { await go(p, 'POST', w + 'Mute/'); await go(p, 'POST', w + 'Deaf/'); const [s] = steps(await tx({ scope: 'account', ...p.at }, q => waiting(q, p.at, f.HoldUrl))); await quiet(s?.tag === 'Play' ? go(p, 'POST', w + 'Play/', { url: s.text }) : go(p, 'POST', w + 'Speak/', { text: s?.text || '', voice: 'WOMAN', language: near(SPEAKS, s?.a.language, 'en-US') })); return {} }
    if (f.Hold === 'false') { await quiet(go(p, 'DELETE', w + 'Play/')); await quiet(go(p, 'DELETE', w + 'Speak/')); await go(p, 'DELETE', w + 'Deaf/'); return await go(p, 'DELETE', w + 'Mute/') } throw cannot(true);
  }
  if (m = /^\/(Calls|Conferences)\/([^/]+)\/Recordings\.json$/.exec(u)) { const leg = m[2]!; if (method === 'GET') return { recordings: m[1] === 'Calls' ? await tapesOf(p, leg) : [] }; if (m[1] === 'Conferences') throw cannot(true); return await tape(p, leg, f.RecordingStatusCallback) }
  if (m = /^\/(Calls|Conferences)\/([^/]+)\/Recordings\/([^/]+)\.json$/.exec(u)) { if (m[1] === 'Conferences') throw cannot(true); if (f.Status === 'paused' && m[3] !== 'Twilio.CURRENT' && await untape(p, m[2]!)) return {}; throw new TwilioError('There is no recording', 404) }
  if ((m = /^\/Recordings\/([^/]+)\.json$/.exec(u)) && method === 'DELETE') return await go(p, 'DELETE', `Recording/${e(m[1]!)}/`);
  throw cannot(true);
}

/* Instructions of a call */
async function xmlFor(p: Phone, xml: string, b: Record<string, string>, beep = false): Promise<string> {
  const speak = (t: Tag) => tag('Speak', { voice: 'WOMAN', language: near(SPEAKS, t.a.language, 'en-US') }, text(t.text)), jump = (url: string) => tag('Redirect', { method: 'POST' }, text(url));
  const roomTag = async (t: Tag, action?: string) => {
    const name = t.text, leg = b.CallSid || '', back = action ? ours(action) : null; if (t.a.endConferenceOnExit === 'true' && leg) await note(p, `last:${name}:${leg}`, true); else if (leg) await take(p, `last:${name}:${leg}`);
    if (t.a.record && t.a.recordingStatusCallback && leg) { const url = t.a.recordingStatusCallback; setTimeout(() => quiet(tape(p, leg, url)), 800).unref() }
    return tag('Conference', { startConferenceOnEnter: t.a.startConferenceOnEnter, endConferenceOnExit: false, action, method: action && 'POST', callbackUrl: hookUrl(p.hook, 'member', { ...back?.z, ...(back ? { w: back.what } : {}) }), callbackMethod: 'POST' }, text(name));
  };
  const one = async (t: Tag, next?: Tag): Promise<string> => {
    const a = t.a; if (t.tag === 'Say') return speak(t); if (t.tag === 'Play') return tag('Play', { loop: a.loop }, text(t.text)); if (t.tag === 'Pause') return tag('Wait', { length: a.length || 1 }); if (t.tag === 'Redirect') return jump(t.text); if (t.tag === 'Reject') return tag('Hangup', { reason: 'rejected' });
    if (t.tag === 'Gather') { const words = (await Promise.all(t.kids.map(k => one(k)))).join(''), hear = a.input?.includes('speech'); return tag('GetInput', { action: a.action, method: 'POST', inputType: hear ? a.input!.includes('dtmf') ? 'dtmf speech' : 'speech' : 'dtmf', executionTimeout: Math.min(60, Math.max(5, Number(a.timeout) || 5)), numDigits: a.numDigits, ...(hear ? { language: near(HEARS, a.language, 'en-US') } : {}), redirect: true }, words) + (a.actionOnEmptyResult && next?.tag !== 'Redirect' ? jump(a.action!) : '') }
    if (t.tag === 'Record') return tag('Record', { action: a.action, method: 'POST', maxLength: a.maxLength, playBeep: a.playBeep, finishOnKey: a.finishOnKey, fileFormat: 'mp3', redirect: true });
    if (t.tag === 'Dial') {
      const c = t.kids.find(k => k.tag === 'Conference'); if (c) return await roomTag(c, a.action);
      const to: string[] = []; let z: Record<string, string> = {}, o: Record<string, string> = {}; for (const k of t.kids) {
        if (k.tag === 'Client') { const c = clientOf(k), w = whoIs(c.who), n = w && await personAt(p, w.user); if (!n) continue; await willRing(p, w!.user, b.From || '', c.data); z = { m: ours(k.a.statusCallback!).z.m!, w: 'leg' }; to.push(tag('User', {}, sip(n.name))) }
        else { const back = k.a.statusCallback || k.a.url!, w = ours(back); z = { m: w.z.m!, w: w.what === 'screen' ? 'taken' : w.what, ...(k.a.url ? { c: '1' } : {}) }; if (k.a.url) o = { confirmSound: k.a.url, ...(w.what === 'screen' ? { confirmKey: '1', confirmTimeout: '12' } : {}) }; to.push(tag('Number', {}, text(k.text))) }
      }
      if (!to.length) return a.action ? jump(more(a.action, { nobody: '1' })) : ''; if (a.record) z.rec = '1';
      return tag('Dial', { action: a.action, method: 'POST', timeout: a.timeout, callerId: a.callerId || (b.From?.startsWith('+') ? b.From : undefined), callbackUrl: hookUrl(p.hook, 'dial', z), callbackMethod: 'POST', ...o, redirect: true }, to.join(''));
    }
    return t.tag === 'Hangup' ? tag('Hangup') : '';
  };
  const l = steps(xml); return `<?xml version="1.0" encoding="UTF-8"?><Response>${beep ? tag('Wait', { length: 30, beep: true }) : ''}${(await Promise.all(l.map((t, i) => one(t, l[i + 1])))).join('')}</Response>`;
}
const END = '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup></Hangup></Response>', DONE = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
const STATE: Record<string, string> = { ring: 'ringing', cancel: 'canceled', cancelled: 'canceled', timeout: 'no-answer' }, state = (s = '') => STATE[s] || s;

const same = (a: string, l: string) => l.split(',').some(x => { const y = Buffer.from(x.trim()), z = Buffer.from(a); return y.length === z.length && timingSafeEqual(y, z) });
/** The rules of plivo/utils/signature_v3.py, and for texts also of the older V2. */
function signed(a: Ask) {
  if (!a.me.s.token) return false;
  const u = new URL(new URL(hookUrl('a', 'b')).origin + a.path), h = (k: string) => String(a.headers[k] || ''), n = h('x-plivo-signature-v3-nonce'), hmac = (s: string) => createHmac('sha256', a.me.s.token).update(s).digest('base64'), base = u.origin + decodeURIComponent(u.pathname);
  if (n) {
    const f = a.method === 'POST' ? a.b as Record<string, string> : {}, keys = Object.keys(f).sort(), q = new Map<string, string>(); for (const [k, v] of u.searchParams) if (!q.has(k)) q.set(k, v);
    const z = [...q.keys()].sort().map(k => `${k}=${q.get(k)}`).join('&'), s = base + (z || keys.length ? '?' + z : '') + (z && keys.length ? '.' : '') + keys.map(k => k + f[k]).join('') + '.' + n; return same(hmac(s), h('x-plivo-signature-v3')) || same(hmac(s), h('x-plivo-signature-ma-v3'));
  }
  const n2 = h('x-plivo-signature-v2-nonce'); return !!n2 && /^(sms|status)$/.test(a.what) && (same(hmac(base + n2), h('x-plivo-signature-v2')) || same(hmac(base + n2), h('x-plivo-signature-ma-v2')));
}

export const plivo: Company = COMPANIES.plivo = {
  key: 'plivo', name: NAME, speaks: SPEAKS, hears: HEARS, links: { start: 'https://console.plivo.com/dashboard/', keys: 'https://console.plivo.com/dashboard/', numbers: 'https://console.plivo.com/dashboard/', a2p: 'https://console.plivo.com/dashboard/' },
  can: { sms: true, mms: true, calls: true, forward: true, menus: true, voicemail: true, record: true, start: true, pause: true, hold: true, transfer: true, watch: 'Listening in on a call works with a number of Twilio or Telnyx, not with Plivo.', together: true, lines: true, machine: 'At Plivo answering machines are noticed when three people are dialed at once. With one line, press the button for voicemail yourself.', notice: true, agents: true, costs: true, a2p: true, app: 'At Plivo only an open browser rings. The phone app rings while it is closed only with Twilio.', port: 'Bring a number to Plivo in the Plivo console. Then add it here.' },
  keys: [['id', 'Auth ID', false, 'You find it on the first page of the Plivo console.'], ['token', 'Auth Token', true, 'It is next to the Auth ID.']],
  async check(s) { if (!/^[A-Za-z0-9]{10,40}$/.test(s.id)) throw new TwilioError('The Auth ID is not complete. Copy it again from the Plivo console.', 400); const r = await go({ s }, 'GET', ''); return { account: r.auth_id || s.id, name: r.name || NAME, balance: r.cash_credits != null ? `${Number(r.cash_credits).toFixed(2)} USD` : null } },
  async setup(p) {
    const name = (k: string) => `Nexus-${k}-${p.name.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 30)}-${randomBytes(3).toString('hex')}`, url = (w: string) => hookUrl(p.hook, w), hang = { hangup_url: url('ended'), hangup_method: 'POST' };
    const app = String((await go(p, 'POST', 'Application/', { app_name: name('phone'), answer_url: url('voice'), answer_method: 'POST', ...hang, message_url: url('sms'), message_method: 'POST' })).app_id);
    try { return { x: { app, web: String((await go(p, 'POST', 'Application/', { app_name: name('browser'), answer_url: url('out'), answer_method: 'POST', ...hang })).app_id) } } } catch (er) { await quiet(go(p, 'DELETE', `Application/${e(app)}/`)); throw er }
  },
  async undo(p) { for (const a of [p.x.web, p.x.app]) if (a) await quiet(go(p, 'DELETE', `Application/${e(a)}/`)) },
  async numbers(p) { const l: any[] = []; for (let i = 0; i < 25; i++) { const r = await go(p, 'GET', `Number/?limit=20&offset=${i * 20}`); l.push(...r.objects || []); if (!r.meta?.next) break } return l.map(n => ({ sid: String(n.number), phone: plus(n.number), name: n.alias || plus(n.number), sms: !!n.sms_enabled, mms: !!n.mms_enabled, voice: !!n.voice_enabled, used: !!n.application, ...(n.active === false ? { no: 'Plivo is still preparing this number' } : {}) })) },
  async take(p, n) { const r = await go(p, 'GET', `Number/${e(n.sid)}/`), app = /Application\/(\w+)/.exec(r.application || '')?.[1] || ''; await go(p, 'POST', `Number/${e(n.sid)}/`, { app_id: p.x.app }); return { app } },
  give: async (p, sid, b) => { if (b?.app) await go(p, 'POST', `Number/${e(sid)}/`, { app_id: b.app }) },
  async search(p, o) {
    const z = new URLSearchParams({ country_iso: o.country, services: [o.sms && 'sms', o.voice && 'voice'].filter(Boolean).join(',') || 'voice', limit: '20' }); if (o.area) z.set('pattern', o.area);
    return ((await go(p, 'GET', `PhoneNumber/?${z}`)).objects || []).filter((n: any) => String(n.number).includes(o.like)).map((n: any) => ({ id: String(n.number), phone: plus(n.number), place: [n.city, n.region].filter(Boolean).join(', '), sms: !!n.sms_enabled, voice: !!n.voice_enabled, mms: !!n.mms_enabled, price: n.monthly_rental_rate ? `${n.monthly_rental_rate} USD` : null }));
  },
  async buy(p, o) { const r = await go(p, 'POST', `PhoneNumber/${bare(o.phone)}/`, { app_id: p.x.app }); return { sid: bare(o.phone), wait: r.status !== 'fulfilled' } }, release: (p, sid) => go(p, 'DELETE', `Number/${e(sid)}/`),
  api, media: (_p, url, max) => fetchFile(url, {}, max),
  async recording(p, sid, range) { let r; try { r = await go(p, 'GET', `Recording/${e(sid)}/`) } catch (er) { if (gone(er)) return new Response(null, { status: 404 }); throw er } return r.recording_url ? sound(String(r.recording_url).replace(/^http:/, 'https:'), {}, range) : new Response(null, { status: 404 }) },
  signed,
  async read(a) {
    const b: Record<string, string> = { ...a.b, ...(a.method === 'GET' ? a.z : {}) }, z = { ...a.z }, p = a.me; b.From = plus(b.From); b.To = plus(b.To);
    if (a.what === 'sms') { const n = Math.min(10, Number(b.MediaCount) || (b.Media0 ? 10 : 0)), urls = Array.from({ length: n }, (_, i) => b['Media' + i]).filter(Boolean) as string[], l = await Promise.allSettled(urls.map(async (u, i) => { const data = await fetchFile(u), type = kind(data); return { name: `file-${i + 1}.${type.split('/')[1]!.replace(/[^\w]+.*/, '')}`, type, data } })), files = l.filter(x => x.status === 'fulfilled').map(x => (x as any).value); return { b: { ...b, MessageSid: b.MessageUUID!, Body: b.Text || '', Parts: b.Units || '1', ...(b.TotalAmount ? { Cost: b.TotalAmount } : {}) }, files, lost: urls.length - files.length } }
    if (a.what === 'status') { const s = b.Status || '', c = b.ErrorCode || '', bad = s === 'failed' || s === 'undelivered', out = bad && c === '200'; return { b: { MessageSid: b.MessageUUID!, MessageStatus: s, Parts: b.Units || '1', ...(b.TotalAmount && !/queued/.test(s) ? { Cost: b.TotalAmount } : { Final: '0' }), ...(bad ? { ErrorCode: out ? '21610' : c, ErrorText: out ? '' : WHY[c] || `Plivo did not deliver this message${c ? ` (error ${c})` : ''}` } : {}) } } }
    if (a.what === 'x') { if (z.k === 'end') return { done: END }; const x = await take(p, 'x:' + z.k); return { done: x ? await xmlFor(p, x.xml, { CallSid: b.CallUUID || '' }, x.beep) : END } }
    b.CallSid = b.CallUUID || b.call_uuid || ''; b.CallStatus = state(b.CallStatus);
    if (/RecordingID|recording_id/.test(Object.keys(b).join())) { const s = Number(b.RecordingDuration ?? b.recording_duration); b.RecordingSid = b.RecordingID || b.recording_id || ''; b.RecordingDuration = String(s); b.RecordingStatus = 'completed'; if (/^(recorded|line)$/.test(a.what) && !(s > 0)) return { done: '' } }
    if (a.what === 'dial') {
      const w = String(z.w), act = b.DialAction, leg = b.DialBLegUUID || '', A = b.DialALegUUID || b.CallSid; if (!leg || !/^(leg|other|taken)$/.test(w)) return { done: DONE };
      if (act !== 'connected' && (act !== 'answer' || z.c) || await recall(p, 'on:' + leg)) return { done: DONE }; await note(p, 'on:' + leg, true); await note(p, 'dial:' + A, { a: A, b: leg }); await note(p, 'dial:' + leg, { a: A, b: leg });
      if (z.rec) setTimeout(() => quiet(tape(p, A, hookUrl(p.hook, 'recorded', { m: z.m! }))), 300).unref();
      const u = w === 'leg' ? await userAt(p, /^(?:sip:)?([^@]+)/.exec(b.DialBLegTo || '')?.[1] || '') : null; return { what: w, z: { m: z.m!, ...(u ? { u } : {}) }, b: { CallSid: leg, ParentCallSid: A, CallStatus: 'in-progress' } };
    }
    if (a.what === 'member') { if (b.ConferenceAction !== 'exit' || !b.ConferenceName) return { done: DONE }; if (!await take(p, `last:${b.ConferenceName}:${b.CallSid}`)) return { done: DONE }; await quiet(go(p, 'DELETE', `Conference/${e(b.ConferenceName)}/`)); const { w, ...rest } = z; return w ? { what: w, z: rest, b } : { done: DONE } }
    if (a.what === 'guest') return { what: 'helper', z, b: { ...b, CallStatus: 'in-progress' } };
    if (a.what === 'machine') { if (String(b.Machine).toLowerCase() !== 'true') return { done: '' }; await note(p, 'machine:' + b.CallSid, true); return { b: { ...b, AnsweredBy: 'machine_start' } } }
    if (a.what === 'out') { const by = /^(?:sip:)?([^@]+)/.exec(b.From)?.[1] || '', k = Object.entries(b).find(([n]) => /nexus/i.test(n))?.[1], s = await started(p, { id: k, user: await userAt(p, by.replace(/^\+/, '')), to: /^(?:sip:)?([^@]+)/.exec(b.To)?.[1] || b.To }); return s ? { b: { ...b, From: 'client:' + identity(p.at.account, s.user_id), To: s.phone, ...s.data } } : { b } }
    if (b.DialStatus) b.DialCallStatus = state(b.DialStatus); else if (/^(dialed|done|menu-rang)$/.test(a.what)) b.DialCallStatus = 'no-answer'; if (b.DialBLegDuration) b.DialCallDuration = b.DialBLegDuration;
    if (a.what === 'ended' && b.Duration) b.CallDuration = b.Duration; if (b.Speech) { b.SpeechResult = b.Speech; delete b.Digits } return { b, z };
  },
  async write(a, xml, b) {
    const type = 'text/xml; charset=utf-8'; if (a.what === 'guest') return { type, body: `<?xml version="1.0" encoding="UTF-8"?><Response>${tag('Conference', { startConferenceOnEnter: true, endConferenceOnExit: false, callbackUrl: hookUrl(a.me.hook, 'member'), callbackMethod: 'POST' }, text(a.z.room || ''))}</Response>` };
    // What a forwarded phone hears before it is connected. Plivo waits for one certain key.
    if (a.what === 'screen') { const s = steps(xml)[0]?.kids[0]; return { type, body: `<?xml version="1.0" encoding="UTF-8"?><Response>${tag('Speak', { voice: 'WOMAN', language: 'en-US' }, text((s?.text || '').replace('Press any key', 'Press 1')))}</Response>` } }
    return { type, body: xml ? await xmlFor(a.me, xml, b) : DONE };
  },
  async pass(p, u) {
    const about = 'plivo:' + p.channel, n = await person(p, u.id, async () => { const password = randomBytes(12).toString('hex'), r = await go(p, 'POST', 'Endpoint/', { username: 'nexus' + randomBytes(5).toString('hex'), password, alias: `${u.name.replace(/[^\w ]+/g, '')} ${u.id.slice(0, 8)}`.trim().slice(0, 50), app_id: p.x.web }); return { name: String(r.username), ref: JSON.stringify({ id: r.endpoint_id, p: seal(password, about) }) } }, ref => go(p, 'DELETE', `Endpoint/${e(JSON.parse(ref).id)}/`)); return { user: n.name, password: open(JSON.parse(n.ref).p, about) };
  },
  async a2p(p) { const [b, c] = await Promise.all([go(p, 'GET', '10dlc/Brand/'), go(p, 'GET', '10dlc/Campaign/')]); return { brands: (b.brands || []).map((x: any) => ({ name: x.brand_alias || x.brand_id, status: x.registration_status || '', why: null })), campaigns: (c.campaigns || []).map((x: any) => ({ name: x.usecase || x.campaign_id, status: x.registration_status || '' })) } },
  async cost(p, sid) { const r = await go(p, 'GET', `Call/${e(sid)}/`); return r.total_amount == null || !r.end_time ? null : { cost: Math.abs(Number(r.total_amount)), currency: 'USD', seconds: Number(r.bill_duration) || 0 } },
};
/** Plivo does not say what kind of file came in, so its first bytes do. */
const kind = (d: Buffer) => { const h = d.subarray(0, 12).toString('latin1'); return h.startsWith('\x89PNG') ? 'image/png' : h.startsWith('\xff\xd8') ? 'image/jpeg' : h.startsWith('GIF8') ? 'image/gif' : h.slice(8) === 'WEBP' ? 'image/webp' : h.startsWith('%PDF') ? 'application/pdf' : h.slice(4, 8) === 'ftyp' ? 'video/mp4' : 'application/octet-stream' };
