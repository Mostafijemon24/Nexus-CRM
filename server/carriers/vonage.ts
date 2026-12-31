// Vonage. A call is a list of steps in JSON (NCCO), so our TwiML is worked through here step by step. Rooms, hold and pause between two phones have no safe counterpart there and stay off.
// Sources: Vonage/vonage-python-sdk, vonage-node-sdk, vonage-java-sdk and vonage-php-sdk-core (addresses, fields, NCCO actions, webhooks), @vonage/client-sdk, and developer.vonage.com (NCCO reference, webhooks, recordings).
import { createHash, createHmac, createPrivateKey, randomBytes, randomUUID, sign as rsa, timingSafeEqual } from 'node:crypto';
import { sign, unsign } from '../crypto.ts';
import { tx } from '../db.ts';
import type { Channel } from '../talk.ts';
import { hookUrl, identity, TwilioError, whoIs } from '../twilio.ts';
import { handle } from './hooks.ts';
import { ask, bare, cannot, clientOf, COMPANIES, e, fetchFile, more, near, note, ours, person, personAt, plus, recall, sound, started, steps, take, userAt, willRing, type Ask, type Company, type Phone, type Tag } from './base.ts';

const REST = 'https://rest.nexmo.com', API = 'https://api.nexmo.com', NAME = 'Vonage';
const SPEAKS = ['en-US', 'en-GB', 'en-AU', 'en-IN', 'en-IE', 'en-NZ', 'en-ZA', 'es-ES', 'es-MX', 'es-US', 'fr-FR', 'fr-CA', 'de-DE', 'pt-BR', 'pt-PT', 'it-IT', 'nl-NL', 'hi-IN', 'bn-IN', 'id-ID', 'cmn-CN', 'ar'];
const no = (r: any) => ({ text: r.json?.detail || r.json?.['error-code-label'] || r.json?.title || r.json?.error_title });
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** A pass signed with the private key of the application. */
const jwt = (p: Pick<Phone, 's' | 'x'>, more: object = {}, life = 300) => { const now = Math.floor(Date.now() / 1000), t = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ application_id: p.x.app, iat: now, exp: now + life, jti: randomUUID(), ...more }); return t + '.' + rsa('RSA-SHA256', Buffer.from(t), createPrivateKey(p.s.pem)).toString('base64url') };
const basic = (p: Pick<Phone, 's'>) => ({ authorization: 'Basic ' + Buffer.from(`${p.s.key}:${p.s.secret}`).toString('base64'), accept: 'application/json' });
const go = (p: Pick<Phone, 's' | 'x'>, method: string, path: string, json?: unknown) => ask(NAME, API + path, { method, headers: { authorization: 'Bearer ' + jwt(p), accept: 'application/json' }, ...(json ? { json } : {}) }, no), own = (p: Pick<Phone, 's'>, method: string, path: string, json?: unknown) => ask(NAME, API + path, { method, headers: basic(p), ...(json ? { json } : {}) }, no);
/** The older service for numbers answers with 200 also when it refuses. */
const rest = async (p: Pick<Phone, 's'>, method: string, path: string, form?: Record<string, string>) => { const r = await ask(NAME, REST + path, { method, headers: basic(p), ...(form ? { form } : {}) }, no); if (r['error-code'] && r['error-code'] !== '200') throw new TwilioError(`Vonage: ${r['error-code-label'] || r['error-code']}`, 400); return r };
const quiet = (x: Promise<unknown>) => x.catch(() => {}), gone = (er: unknown) => er instanceof TwilioError && er.status === 404, put = (p: Phone, leg: string, json: object) => go(p, 'PUT', `/v1/calls/${e(leg)}`, json);
const hang = (p: Phone, leg: string) => put(p, leg, { action: 'hangup' });
const channelOf = (p: Phone) => tx({ scope: 'account', ...p.at }, q => q.one<Channel>('select * from channels where id = $1', [p.channel]));

/* What we ask, from the words of Twilio into those of Vonage */
async function api(p: Phone, method: string, path: string, f: Record<string, any>): Promise<any> {
  const u = path.split('?')[0]!; let m: RegExpExecArray | null;
  if (u === '' && method === 'GET') { await rest(p, 'GET', '/account/get-balance'); return { status: 'active' } }
  if (u === '/Messages.json') {
    const files = [f.MediaUrl || []].flat() as string[], one = (x: object) => go(p, 'POST', '/v1/messages', { from: bare(String(f.From)), to: bare(String(f.To)), webhook_url: f.StatusCallback, webhook_version: 'v1', ...x }); if (!files.length) return { sid: (await one({ channel: 'sms', message_type: 'text', text: f.Body || '' })).message_uuid, num_segments: 1 };
    // One picture belongs to one message there. The text goes with the first.
    let first = ''; for (const [i, url] of files.entries()) { const r = await one({ channel: 'mms', message_type: 'image', image: { url, ...(i === 0 && f.Body ? { caption: f.Body } : {}) } }).catch(er => { if (!first) throw er; return null }); first ||= r?.message_uuid } return { sid: first, num_segments: 1 };
  }
  if (u === '/Calls.json') {
    const z = ours(f.Url).z, late = f.AsyncAmd === 'true' ? ours(f.AsyncAmdStatusCallback).z : null, event = more(f.StatusCallback, { ...(z.m ? { m: z.m } : {}), ...(late?.l ? { l: late.l, ...(f.MachineDetection === 'DetectMessageEnd' ? { beep: '1' } : {}) } : {}) });
    const r = await go(p, 'POST', '/v1/calls', { to: [{ type: 'phone', number: bare(f.To) }], from: { type: 'phone', number: bare(f.From) }, answer_url: [f.Url], answer_method: 'POST', event_url: [event], event_method: 'POST', ringing_timer: Math.min(120, Number(f.Timeout) || 30), ...(late ? { advanced_machine_detection: listen(f.MachineDetection) } : {}) }); return { sid: r.uuid };
  }
  if (m = /^\/Calls\/([^/]+)\.json$/.exec(u)) {
    const leg = m[1]!; if (method === 'GET') return await go(p, 'GET', `/v1/calls/${e(leg)}`); if (f.Status) return await hang(p, leg); let xml = f.Twiml as string | undefined;
    if (!xml) { const { what, z } = ours(f.Url), c = await channelOf(p); if (what === 'room' || !c) throw cannot(vonage.can.hold); const a = { me: p, what, z, b: {}, raw: '', method: 'POST', path: '', headers: {} }; xml = await handle(c, a, what, { CallSid: leg, CallStatus: 'in-progress' }, z) }
    const d = await take(p, 'dial:' + leg), n = await ncco(p, xml, { CallSid: leg, CallStatus: 'in-progress', From: f.From }), r = await put(p, leg, { action: 'transfer', destination: { type: 'ncco', ncco: n } });
    // The other side of the old conversation would stay behind alone.
    if (d) { await take(p, 'dial:' + d); await quiet(hang(p, d)) } return r;
  }
  if ((m = /^\/Recordings\/([^/]+)\.json$/.exec(u)) && method === 'DELETE') return await go(p, 'DELETE', `/v3/media/${e(m[1]!)}`);
  if (/\/Recordings/.test(u) && method === 'GET') return { recordings: [] }; throw cannot(/Recordings/.test(u) ? vonage.can.start : vonage.can.hold);
}
const listen = (mode?: string) => mode === 'DetectMessageEnd' ? { behavior: 'continue', mode: 'detect_beep', beep_timeout: 45 } : { behavior: 'continue', mode: 'detect' };

/* The steps of a call */
type Ring = { a: string; to: { user?: string; name?: string; phone?: string; from: string; data?: Record<string, string>; on?: string; amd?: string; l?: string }[]; what: string; m: string; back: string; timeout: number; at: number };
/** People are called one after another, because one step can ring one phone only. */
async function call(p: Phone, k: string, r: Ring): Promise<any[]> {
  const x = r.to[r.at]!; if (x.user) await willRing(p, x.user, x.from, x.data || {}); const z: Record<string, string> = { k, i: String(r.at), ...(x.l ? { l: x.l } : {}), ...(x.amd === 'DetectMessageEnd' ? { beep: '1' } : {}) }, t = (url: string) => more(url, { t: sign({ k: 'ca-on', m: r.m, r: k, i: r.at }, 3 * 60_000) });
  return [{ action: 'connect', endpoint: [x.user ? { type: 'app', user: x.name } : { type: 'phone', number: bare(x.phone!), ...(x.on ? { onAnswer: { url: t(x.on) } } : {}) }], from: bare(x.from), eventType: 'synchronous', timeout: r.timeout, limit: 7200, eventUrl: [hookUrl(p.hook, 'rung', z)], eventMethod: 'POST', ...(x.amd ? { advancedMachineDetection: listen(x.amd) } : {}) }];
}
async function ncco(p: Phone, xml: string, b: Record<string, string>, a?: Ask): Promise<any[]> {
  // A call that is passed on does not say who called, but every new leg needs a number of ours or of the caller.
  if (/<Dial/.test(xml) && !/<Dial[^>]*callerId/.test(xml) && !bare(b.From || '')) b = { ...b, From: (await tx({ scope: 'account', ...p.at }, q => q.one('select coalesce((select case when is_out then ours else theirs end from messages where provider_id = $2 or leg_id = $2 or exists (select 1 from line_calls l where l.message_id = messages.id and l.cust = $2) limit 1), (select phone from numbers where channel_id = $1 order by is_main desc limit 1)) as n', [p.channel, b.CallSid || ''])))?.n || '' };
  const out: any[] = [], talk = (t: Tag, bargeIn = false) => ({ action: 'talk', text: t.text.slice(0, 1500), language: near(SPEAKS, t.a.language, 'en-US'), ...(bargeIn ? { bargeIn } : {}) }), play = (t: Tag, bargeIn = false) => ({ action: 'stream', streamUrl: [t.text], loop: Number(t.a.loop ?? 1), ...(bargeIn ? { bargeIn } : {}) }), next = async (url: string, x: Record<string, string>) => { const { what, z } = ours(url); return a?.again ? await ncco(p, await a.again(what, { ...b, ...x }, z), b, a) : [] };
  for (const t of steps(xml)) {
    if (t.tag === 'Say') { if (t.text.trim()) out.push(talk(t)) } else if (t.tag === 'Play') out.push(play(t)); else if (t.tag === 'Pause') out.push({ action: 'wait', timeout: Number(t.a.length) || 1 }); else if (t.tag === 'Redirect') return [...out, ...await next(t.text, {})];
    else if (t.tag === 'Gather') { for (const k of t.kids) if (k.tag === 'Say') out.push(talk(k, true)); else if (k.tag === 'Play') out.push(play(k, true)); out.push({ action: 'input', type: ['dtmf'], dtmf: { timeOut: Math.min(10, Math.max(1, Number(t.a.timeout) || 5)), maxDigits: Number(t.a.numDigits) || 1, submitOnHash: false }, eventUrl: [more(t.a.action!, t.a.actionOnEmptyResult ? {} : { need: '1' })], eventMethod: 'POST' }); return out }
    else if (t.tag === 'Record') { out.push({ action: 'record', format: 'mp3', endOnSilence: 5, ...(t.a.finishOnKey ? { endOnKey: t.a.finishOnKey } : {}), timeOut: Number(t.a.maxLength) || 180, beepStart: t.a.playBeep === 'true', eventUrl: [t.a.action], eventMethod: 'POST' }) }
    else if (t.tag === 'Dial') {
      const c = t.kids.find(k => k.tag === 'Conference'), tape = (url: string) => out.push({ action: 'record', format: 'mp3', split: 'conversation', channels: 2, eventUrl: [url], eventMethod: 'POST' });
      if (c) { if (c.a.record && c.a.recordingStatusCallback) tape(c.a.recordingStatusCallback); if (t.a.action && b.CallSid) await note(p, 'room:' + b.CallSid, t.a.action); out.push({ action: 'conversation', name: c.text, startOnEnter: c.a.startConferenceOnEnter !== 'false', endOnExit: c.a.endConferenceOnExit === 'true' }); return out }
      const r: Ring = { a: b.CallSid || '', to: [], what: '', m: '', back: t.a.action || '', timeout: Math.min(120, Number(t.a.timeout) || 25), at: 0 };
      for (const k of t.kids) {
        if (k.tag === 'Client') { const c = clientOf(k), w = whoIs(c.who), n = w && await personAt(p, w.user); r.what = 'leg'; r.m = ours(k.a.statusCallback!).z.m!; if (n) r.to.push({ user: w!.user, name: n.name, from: t.a.callerId || b.From || b.To || '', data: c.data }) }
        else { const back = ours(k.a.statusCallback || k.a.url!), screen = back.what === 'screen'; r.what = screen ? 'screen' : back.what; r.m = back.z.m!; r.to.push({ phone: k.text, from: t.a.callerId || '', ...(k.a.url ? { on: k.a.url } : {}), ...(k.a.machineDetection ? { amd: k.a.machineDetection, l: ours(k.a.amdStatusCallback!).z.l } : {}) }) }
      }
      if (!r.to.length) return t.a.action ? [...out, ...await next(t.a.action, { DialCallStatus: 'no-answer', CallStatus: 'in-progress' })] : out; if (t.a.record && t.a.recordingStatusCallback) tape(t.a.recordingStatusCallback);
      const k = randomBytes(9).toString('hex'); await note(p, 'ring:' + k, r); return [...out, ...await call(p, k, r)];
    } else if (t.tag === 'Hangup' || t.tag === 'Reject') break;
  }
  // A list without steps ends the call. To be sure it is also ended by hand.
  if (!out.length && b.CallSid && steps(xml).length) { const leg = b.CallSid; setTimeout(() => quiet(hang(p, leg)), 300).unref() } return out;
}
const STATE: Record<string, string> = { started: 'initiated', answered: 'in-progress', cancelled: 'canceled', rejected: 'no-answer', timeout: 'no-answer', unanswered: 'no-answer' }, TRY = ['busy', 'timeout', 'failed', 'rejected', 'unanswered'];
const length = (b: any) => Math.max(0, Math.round((+new Date(b.end_time) - +new Date(b.start_time)) / 1000)) || 0;
const cost = (p: Phone, leg: string) => tx({ scope: 'account', ...p.at }, q => q.all('insert into ca_notes (agency_id, account_id, channel_id, k, v) values ($1, $2, $3, $4, $5) on conflict do nothing', [p.at.agency, p.at.account, p.channel, 'cost:' + leg, { way: 'out', n: 0 }]));

/** One of the phones that are called one after another. */
async function rung(a: Ask): Promise<import('./base.ts').News> {
  const p = a.me, b = a.b, k = 'ring:' + a.z.k, r = await recall(p, k) as Ring | null, leg = String(b.uuid || ''), s = String(b.status || ''), stop = { done: '' }; if (!r || !leg || Number(a.z.i) !== r.at) return stop; const own = { CallSid: r.a, CallStatus: 'in-progress' };
  if (/^(human|machine)$/.test(s)) return heard(a, r.m, leg) || stop;
  if (s === 'answered') { await cost(p, leg); if (r.what === 'screen') { await note(p, 'up:' + a.z.k, leg); return stop } return await joined(p, r, leg) }
  const on = await recall(p, 'on:' + leg); if (s === 'completed' && on || TRY.includes(s) || s === 'completed' && r.what === 'screen') {
    if (on) { await take(p, k); const { what, z } = ours(r.back); const d = Number(b.duration) || 0; await a.again!(what, { ...own, DialCallStatus: 'completed', DialCallDuration: String(d) }, z); return stop }
    if (r.at + 1 < r.to.length) { r.at++; await note(p, k, r); return { done: JSON.stringify(await call(p, a.z.k!, r)) } }
    await take(p, k); if (!r.back) return { done: '[]' }; const { what, z } = ours(r.back), x = { ...own, DialCallStatus: s === 'busy' || s === 'failed' ? s : 'no-answer' }; return { done: JSON.stringify(await ncco(p, await a.again!(what, x, z), own, a)) };
  } return stop;
}
async function joined(p: Phone, r: Ring, leg: string): Promise<import('./base.ts').News> { if (await recall(p, 'on:' + leg)) return { done: '' }; await note(p, 'on:' + leg, true); await note(p, 'dial:' + leg, r.a); await note(p, 'dial:' + r.a, leg); const u = r.to[r.at]?.user; return { what: r.what === 'screen' ? 'taken' : r.what, z: { m: r.m, ...(u ? { u } : {}) }, b: { CallSid: leg, ParentCallSid: r.a, CallStatus: 'in-progress' } } }
/** Who picked up. When a message shall be left, the beep is waited for. */
const heard = (a: Ask, m: string, leg: string) => !a.z.l ? null : a.b.status === 'human' ? { what: 'machine', z: { m, l: a.z.l }, b: { CallSid: leg, AnsweredBy: 'human' } } : a.z.beep && !/^beep_/.test(a.b.sub_state || '') ? null : { what: 'machine', z: { m, l: a.z.l }, b: { CallSid: leg, AnsweredBy: 'machine_end_beep' } };

export const vonage: Company = COMPANIES.vonage = {
  key: 'vonage', name: NAME, speaks: SPEAKS, hears: [], links: { start: 'https://dashboard.vonage.com/sign-up', keys: 'https://dashboard.nexmo.com/', numbers: 'https://dashboard.nexmo.com/buy-numbers', a2p: 'https://dashboard.nexmo.com/' },
  tips: ['Open the API settings in the Vonage dashboard and set the default SMS setting to Messages API. Without this, incoming texts do not arrive here.', 'Vonage deletes recordings after 30 days. Download the ones that you want to keep.'],
  can: { sms: true, mms: true, calls: true, forward: true, menus: true, voicemail: true, record: true, start: 'At Vonage a recording can only begin together with the call.', pause: 'At Vonage a running recording cannot be paused. Turn recording off for calls with private details.', hold: 'Hold, asking a colleague first and three people in a call do not work with Vonage. You can pass a call on.', transfer: true, watch: 'Listening in on a call works with a number of Twilio or Telnyx, not with Vonage.', together: 'At Vonage people are called one after another, not all at once.', lines: true, machine: true, notice: true, agents: 'AI phone agents do not work with Vonage, because it does not wait long enough for an answer. Use a number of Twilio, Telnyx or Plivo for them.', costs: true, a2p: 'We cannot read the state of the registration from Vonage. Look at it in the Vonage dashboard.', app: 'At Vonage only an open browser rings. The phone app rings while it is closed only with Twilio.', port: 'Bring a number to Vonage in the Vonage dashboard. Then add it here.' },
  keys: [['key', 'API key', false, 'You find it on the first page of the Vonage dashboard.'], ['secret', 'API secret', true, 'It is on the same page.'], ['sign', 'Signature secret', true, 'It is in the API settings of the dashboard. With it we check that a message really comes from Vonage.']],
  async check(s) { if (String(s.sign).length < 8) throw new TwilioError('The signature secret is not complete. Copy it again from the API settings at Vonage.', 400); const r = await rest({ s }, 'GET', '/account/get-balance'); return { account: s.key, name: `Vonage ${s.key}`, balance: r.value != null ? `${Number(r.value).toFixed(2)} EUR` : null } },
  async setup(p) {
    const url = (w: string) => ({ address: hookUrl(p.hook, w), http_method: 'POST' });
    const r = await own(p, 'POST', '/v2/applications', { name: `Nexus ${p.name}`.slice(0, 60), capabilities: { voice: { webhooks: { answer_url: url('voice'), event_url: url('ended') }, signed_callbacks: true }, messages: { version: 'v1', webhooks: { inbound_url: url('sms'), status_url: url('news') } }, rtc: { webhooks: { event_url: url('news') }, signed_callbacks: true } } });
    if (!r.id || !r.keys?.private_key) throw new TwilioError('Vonage did not send the key of the new application', 502); return { x: { app: r.id }, s: { pem: r.keys.private_key } };
  },
  undo: p => p.x.app ? quiet(own(p, 'DELETE', `/v2/applications/${e(p.x.app)}`)) : Promise.resolve(),
  async numbers(p) { const l: any[] = []; for (let i = 1; i < 20; i++) { const r = await rest(p, 'GET', `/account/numbers?size=100&index=${i}`); l.push(...r.numbers || []); if (l.length >= (r.count || 0) || !r.numbers?.length) break } return l.map(n => { const can = (k: string) => (n.features || []).includes(k); return { sid: `${n.country}-${n.msisdn}`, phone: plus(n.msisdn), name: plus(n.msisdn), sms: can('SMS'), mms: can('MMS'), voice: can('VOICE'), used: !!n.app_id } }) },
  async take(p, n) { const [country, msisdn] = n.sid.split('-') as [string, string], x = ((await rest(p, 'GET', `/account/numbers?pattern=${e(msisdn)}&search_pattern=0`)).numbers || []).find((x: any) => x.msisdn === msisdn); await rest(p, 'POST', '/number/update', { country, msisdn, app_id: p.x.app }); return { app: x?.app_id || '' } },
  give: async (p, sid, b) => { const [country, msisdn] = sid.split('-') as [string, string]; if (b?.app) await rest(p, 'POST', '/number/update', { country, msisdn, app_id: b.app }) },
  async search(p, o) {
    const z = new URLSearchParams({ country: o.country, size: '20', features: [o.sms && 'SMS', o.voice && 'VOICE'].filter(Boolean).join(',') || 'VOICE' }), code = o.country === 'US' || o.country === 'CA' ? '1' : ''; if (o.area) { z.set('pattern', code + o.area); z.set('search_pattern', code ? '0' : '1') } else if (o.like) { z.set('pattern', o.like); z.set('search_pattern', '1') }
    return ((await rest(p, 'GET', `/number/search?${z}`)).numbers || []).filter((n: any) => String(n.msisdn).includes(o.like)).map((n: any) => ({ id: String(n.msisdn), phone: plus(n.msisdn), place: n.country || '', sms: (n.features || []).includes('SMS'), voice: (n.features || []).includes('VOICE'), mms: (n.features || []).includes('MMS'), price: n.cost ? `${n.cost} EUR` : null }));
  },
  async buy(p, o) { await rest(p, 'POST', '/number/buy', { country: o.country, msisdn: bare(o.phone) }); return { sid: `${o.country}-${bare(o.phone)}` } }, release: (p, sid) => { const [country, msisdn] = sid.split('-') as [string, string]; return rest(p, 'POST', '/number/cancel', { country, msisdn }) },
  api, media: (_p, url, max) => fetchFile(url, {}, max),
  recording: (p, sid, range) => sound(`${API}/v3/media/${e(sid)}`, { authorization: 'Bearer ' + jwt(p) }, range),
  signed(a) {
    // What a called phone hears before it is connected. Vonage does not say whether it signs this request, so the address itself is signed by us.
    if (/^(notice|screen|press)$/.test(a.what)) { const t = unsign(a.z.t || ''); return t?.k === 'ca-on' && t.m === a.z.m }
    const [h, c, s] = String(a.headers.authorization || '').replace(/^Bearer /, '').split('.'); if (!h || !c || !s || !a.me.s.sign) return false; const w = createHmac('sha256', a.me.s.sign).update(`${h}.${c}`).digest(), y = Buffer.from(s, 'base64url'); if (w.length !== y.length || !timingSafeEqual(w, y)) return false;
    try { const o = JSON.parse(Buffer.from(c, 'base64url').toString()), alg = JSON.parse(Buffer.from(h, 'base64url').toString()).alg; return alg === 'HS256' && (!o.api_key || o.api_key === a.me.s.key) && Math.abs(Date.now() / 1000 - Number(o.iat)) < 300 && (!a.raw || o.payload_hash === createHash('sha256').update(a.raw).digest('hex')) } catch { return false }
  },
  async read(a) {
    const p = a.me, d: any = a.method === 'GET' ? a.z : a.b, z = { ...a.z }, b: Record<string, string> = { CallSid: d.uuid || '', From: plus(d.from), To: plus(d.to), CallStatus: STATE[d.status] || d.status || (a.what === 'voice' ? 'ringing' : 'in-progress') };
    if (a.what === 'news') return { done: '' };
    if (a.what === 'sms') { const f = [d.image, d.audio, d.video, d.file, d.vcard].filter(x => x?.url), l = await Promise.allSettled(f.map(async (x: any, i: number) => { const end = /\.(\w{2,5})(?:$|\?)/.exec(x.name || x.url)?.[1]?.toLowerCase() || 'bin'; return { name: x.name || `file-${i + 1}.${end}`, type: TYPES[end] || 'application/octet-stream', data: await fetchFile(x.url) } })), files = l.filter(x => x.status === 'fulfilled').map(x => (x as any).value); return { b: { MessageSid: d.message_uuid || '', From: plus(d.from), To: plus(d.to), Body: d.text || f[0]?.caption || '', ...paid(d) }, files, lost: f.length - files.length } }
    if (a.what === 'status') { const s = d.status, bad = s === 'rejected' || s === 'undeliverable'; return { b: { MessageSid: d.message_uuid || '', MessageStatus: s === 'submitted' ? 'sent' : bad ? 'undelivered' : s || '', ...paid(d), ...(bad ? { ErrorCode: String(d.error?.title || ''), ErrorText: `Vonage: ${d.error?.detail || d.error?.title || 'this message was not delivered'}`.slice(0, 280) } : {}) } } }
    if (a.what === 'rung') return await rung(a);
    if (a.what === 'press') { const t = unsign(z.t!)!, leg = await take(p, 'up:' + t.r), r = await recall(p, 'ring:' + t.r) as Ring | null; if (!leg || !r) return { done: '[]' }; if (!d.dtmf?.digits) { await quiet(hang(p, leg)); return { done: '[]' } } return await joined(p, r, leg) }
    if (d.recording_url) { b.RecordingSid = new URL(d.recording_url).pathname.split('/').at(-1)!; b.RecordingDuration = String(length(d)); b.RecordingStatus = 'completed'; b.CallSid = ''; return { b, z } }
    if (d.dtmf) { b.Digits = d.dtmf.digits || ''; const need = z.need; delete z.need; if (need && !b.Digits) return { done: '[]' }; return { b, z } }
    if (a.what === 'voice' && d.from_user) { let id: string | null = null; try { const c = typeof d.custom_data === 'string' ? JSON.parse(d.custom_data) : d.custom_data; id = c?.nexus || null } catch {} const s = await started(p, { id, user: await userAt(p, d.from_user), to: b.To }); return { what: 'out', b: s ? { ...b, From: 'client:' + identity(p.at.account, s.user_id), To: s.phone, ...s.data } : b } }
    if (a.what === 'ended') { if (/^(human|machine)$/.test(d.status)) return heard(a, z.m!, b.CallSid!) || { done: '' }; if (d.duration) b.CallDuration = String(d.duration); if (d.status === 'completed') { const r = await take(p, 'room:' + b.CallSid); if (r) { const { what, z } = ours(r); return { what, z, b } } } } return { b, z };
  },
  async write(a, xml, b) {
    const type = 'application/json'; if (/^(rung|press|status|sms|ended)$/.test(a.what) || !xml) return { type, body: '' };
    if (a.what === 'screen') { const words = steps(xml)[0]?.kids[0]?.text || ''; return { type, body: JSON.stringify([{ action: 'talk', text: words, language: 'en-US', bargeIn: true }, { action: 'input', type: ['dtmf'], dtmf: { timeOut: 10, maxDigits: 1, submitOnHash: false }, eventUrl: [hookUrl(a.me.hook, 'press', { m: a.z.m!, t: a.z.t! })], eventMethod: 'POST' }]) } }
    return { type, body: JSON.stringify(await ncco(a.me, xml, b, a)) };
  },
  async pass(p, u) {
    const n = await person(p, u.id, async () => { const name = 'nexus' + randomBytes(8).toString('hex'), r = await go(p, 'POST', '/v1/users', { name, display_name: u.name.slice(0, 50) }); return { name, ref: String(r.id) } }, ref => go(p, 'DELETE', `/v1/users/${e(ref)}`)), paths = Object.fromEntries(['users', 'conversations', 'sessions', 'devices', 'image', 'media', 'push', 'knocking', 'legs'].map(k => [`/*/${k}/**`, {}])); return { token: jwt(p, { sub: n.name, acl: { paths } }, 3600) };
  },
  async cost(p, sid) { const r = await go(p, 'GET', `/v1/calls/${e(sid)}`); return r.price == null || r.status !== 'completed' ? null : { cost: Math.abs(Number(r.price)), currency: 'EUR', seconds: Number(r.duration) || 0 } },
};
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', mp3: 'audio/mpeg', mp4: 'video/mp4', vcf: 'text/vcard' };
const paid = (d: any): Record<string, string> => ({ Parts: String(d.sms?.count_total || 1), ...(d.usage?.price != null ? { Cost: String(d.usage.price), Currency: d.usage.currency || 'EUR' } : {}) });
