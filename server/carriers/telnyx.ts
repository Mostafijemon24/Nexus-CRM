// Telnyx. Calls run over TeXML, which is close to TwiML; texts, numbers and the phone in the browser over the API v2.
// Sources: team-telnyx/openapi (spec3.json), @telnyx/webrtc, telnyx-node, and the pages about TeXML on developers.telnyx.com.
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { hookUrl, TwilioError } from '../twilio.ts';
import { ask, cannot, clientOf, COMPANIES, e, fetchFile, more, near, ours, person, personAt, plus, sound, started, steps, tag, text, userAt, willRing, type Company, type Phone, type Tag } from './base.ts';
import { identity, whoIs } from '../twilio.ts';

const API = 'https://api.telnyx.com/v2', NAME = 'Telnyx';
const SPEAKS = ['en-US', 'en-GB', 'en-AU', 'en-IN', 'es-ES', 'es-MX', 'es-US', 'fr-FR', 'fr-CA', 'de-DE', 'pt-BR', 'pt-PT', 'hi-IN', 'cmn-CN', 'arb'];
const OPTED = /\bSTOP\b|opt(ed)?[ -]?out|block rule/i;
const no = (r: any) => { const x = r.json?.errors?.[0]; return { code: x?.code, text: x?.detail || x?.title } };
const go = (p: Pick<Phone, 's'>, method: string, path: string, o: { json?: unknown; form?: Record<string, string>; ms?: number } = {}) => ask(NAME, API + path, { method, headers: { authorization: `Bearer ${p.s.key}`, accept: 'application/json' }, ...o }, no);
const quiet = (x: Promise<unknown>) => x.catch(() => {});
/** The key stands in the portal as 32 bytes in base64. Node wants the frame of an Ed25519 key around it. */
const publicKey = (b64: string) => { const k = Buffer.from(b64.trim(), 'base64'); if (k.length !== 32) throw new TwilioError('The public key is not complete. Copy it again from Keys & Credentials at Telnyx.', 400); return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), k]), format: 'der', type: 'spki' }) };
const sip = (name: string) => `sip:${name}@sip.telnyx.com`;

/* What we ask, from the words of Twilio into those of Telnyx */
async function api(p: Phone, method: string, path: string, f: Record<string, any>): Promise<any> {
  const [u, qs = ''] = path.split('?') as [string, string?], A = `/texml/Accounts/${p.account}`, z = new URLSearchParams(qs); let m: RegExpExecArray | null;
  if (u === '' && method === 'GET') { await go(p, 'GET', '/balance'); return { status: 'active' } }
  if (u === '/Messages.json') {
    const files = [f.MediaUrl || []].flat(), r = (await go(p, 'POST', '/messages', { json: { from: f.From, to: f.To, ...(f.Body ? { text: f.Body } : {}), ...(files.length ? { media_urls: files, type: 'MMS' } : { type: 'SMS' }), webhook_url: f.StatusCallback, use_profile_webhooks: false } })).data;
    return { sid: r.id, num_segments: r.parts || 1 };
  }
  if (u === '/Calls.json') {
    const back = z_(f.Url).m && f.StatusCallback ? more(f.StatusCallback, { m: z_(f.Url).m! }) : f.StatusCallback, amd = f.MachineDetection;
    const r = await go(p, 'POST', `${A}/Calls`, { json: { ApplicationSid: p.x.app, To: f.To, From: f.From, Url: f.Url, UrlMethod: 'POST', StatusCallback: back, StatusCallbackMethod: 'POST', StatusCallbackEvent: 'initiated answered completed', Timeout: Number(f.Timeout) || 30, ...(amd ? { MachineDetection: amd, ...(f.AsyncAmd === 'true' ? { AsyncAmd: true, AsyncAmdStatusCallback: f.AsyncAmdStatusCallback, AsyncAmdStatusCallbackMethod: 'POST' } : {}) } : {}) } });
    // The answer is only documented with from, to and status. The number of the call then comes with the first report.
    return { sid: r.call_sid || r.sid || null };
  }
  if (m = /^\/Calls\/([^/]+)\.json$/.exec(u)) {
    if (method === 'GET') return await go(p, 'GET', `${A}/Calls/${e(m[1]!)}`);
    const form: Record<string, string> = f.Status ? { Status: 'completed' } : f.Twiml ? { Texml: await texml(p, f.Twiml, {}) } : { Url: f.Url, Method: 'POST' }; return await go(p, 'POST', `${A}/Calls/${e(m[1]!)}`, { form });
  }
  if (u === '/Conferences.json') return await go(p, 'GET', `${A}/Conferences?${new URLSearchParams({ FriendlyName: z.get('FriendlyName') || '', Status: 'in-progress', PageSize: '5' })}`);
  if (m = /^\/Conferences\/([^/]+)\/Participants\.json$/.exec(u)) {
    let to = String(f.To); const c = /^client:([^?]+)\??(.*)$/.exec(to); if (c) { const w = whoIs(c[1]!), n = w && await personAt(p, w.user); if (!n) throw new TwilioError('This person has not opened the phone here yet', 409); await willRing(p, w!.user, f.From, Object.fromEntries(new URLSearchParams(c[2]!))); to = sip(n.name) }
    return await go(p, 'POST', `${A}/Conferences/${e(m[1]!)}/Participants`, { form: { ApplicationSid: p.x.app, From: f.From, To: to, StatusCallback: f.StatusCallback, StatusCallbackMethod: 'POST', StatusCallbackEvent: [f.StatusCallbackEvent].flat().join(' '), Timeout: f.Timeout, EarlyMedia: 'true', Beep: 'false', StartConferenceOnEnter: 'true', EndConferenceOnExit: 'false', ...(f.Muted ? { Muted: f.Muted } : {}), ...(f.CallSidToCoach ? { Coaching: 'true', CallSidToCoach: f.CallSidToCoach } : {}) } });
  }
  if (m = /^\/Conferences\/([^/]+)\/Participants\/([^/]+)\.json$/.exec(u)) return await go(p, method, `${A}/Conferences/${e(m[1]!)}/Participants/${e(m[2]!)}`, method === 'DELETE' ? {} : { form: f });
  if (m = /^\/(Calls|Conferences)\/([^/]+)\/Recordings\.json$/.exec(u)) {
    if (method === 'GET') return await go(p, 'GET', `${A}/${m[1]}/${e(m[2]!)}/Recordings.json`); if (m[1] === 'Conferences') throw cannot(true);
    return await go(p, 'POST', `${A}/Calls/${e(m[2]!)}/Recordings.json`, { form: { PlayBeep: 'false', RecordingChannels: f.RecordingChannels || 'dual', RecordingStatusCallback: f.RecordingStatusCallback, RecordingStatusCallbackMethod: 'POST' } });
  }
  if (m = /^\/(Calls|Conferences)\/([^/]+)\/Recordings\/([^/]+)\.json$/.exec(u)) { if (m[1] === 'Conferences') throw cannot(true); if (m[3] === 'Twilio.CURRENT') throw new TwilioError('There is no recording', 404); return await go(p, 'POST', `${A}/Calls/${e(m[2]!)}/Recordings/${e(m[3]!)}.json`, { form: { Status: f.Status } }) }
  if ((m = /^\/Recordings\/([^/]+)\.json$/.exec(u)) && method === 'DELETE') return await go(p, 'DELETE', `${A}/Recordings/${e(m[1]!)}.json`);
  throw cannot(true);
}
const z_ = (url?: string) => url ? ours(url).z : {} as Record<string, string>;

/* Instructions of a call */
async function texml(p: Phone, xml: string, b: Record<string, string>): Promise<string> {
  const one = async (t: Tag, next?: Tag): Promise<string> => {
    const a = t.a, kids = async (l = t.kids) => (await Promise.all(l.map((k, i) => one(k, l[i + 1])))).join('');
    if (t.tag === 'Say') return tag('Say', { voice: 'alice', language: near(SPEAKS, a.language, 'en-US') }, text(t.text));
    if (t.tag === 'Play') return tag('Play', { loop: a.loop }, text(t.text)); if (t.tag === 'Pause') return tag('Pause', { length: a.length }); if (t.tag === 'Reject') return tag('Hangup'); if (t.tag === 'Redirect') return tag('Redirect', { method: 'POST' }, text(t.text));
    if (t.tag === 'Gather') {
      const g = tag('Gather', { input: a.input === 'speech dtmf' ? 'dtmf speech' : a.input || 'dtmf', action: a.action, method: 'POST', ...(a.input?.includes('speech') ? { language: a.language, speechTimeout: a.speechTimeout === 'auto' ? 2 : a.speechTimeout } : {}), timeout: a.timeout, numDigits: a.numDigits, finishOnKey: a.finishOnKey }, await kids());
      // What happens without an answer is not documented, so the question is asked again in the next step.
      return g + (a.actionOnEmptyResult && next?.tag !== 'Redirect' ? tag('Redirect', { method: 'POST' }, text(a.action!)) : '');
    }
    if (t.tag === 'Record') return tag('Record', { action: a.action, method: 'POST', maxLength: a.maxLength, playBeep: a.playBeep, finishOnKey: a.finishOnKey });
    if (t.tag === 'Dial') { const d = tag('Dial', { action: a.action, method: a.action && 'POST', timeout: a.timeout, callerId: a.callerId || (t.kids.some(k => k.tag === 'Client') ? b.From?.startsWith('+') ? b.From : undefined : undefined), record: a.record, recordingStatusCallback: a.recordingStatusCallback, recordingStatusCallbackMethod: a.recordingStatusCallback && 'POST' }, await kids()); return /<(Sip|Number|Conference)\b/.test(d) ? d : a.action ? tag('Redirect', { method: 'POST' }, text(more(a.action, { nobody: '1' }))) : '' }
    if (t.tag === 'Client') { const c = clientOf(t), w = whoIs(c.who), n = w && await personAt(p, w.user); if (!n) return ''; await willRing(p, w!.user, b.From || '', c.data); return tag('Sip', { statusCallback: a.statusCallback, statusCallbackMethod: 'POST', statusCallbackEvent: a.statusCallbackEvent }, sip(n.name)) }
    if (t.tag === 'Number') {
      const l = z_(a.amdStatusCallback).l, amd = a.machineDetection && l; return tag('Number', { url: a.url, method: a.url && 'POST', statusCallback: amd ? more(a.statusCallback!, { l }) : a.statusCallback, statusCallbackMethod: a.statusCallback && 'POST', statusCallbackEvent: amd ? 'answered amd' : a.statusCallbackEvent, ...(amd ? { machineDetection: a.machineDetection } : {}) }, text(t.text));
    }
    if (t.tag === 'Conference') {
      // The recording of a room cannot be paused at Telnyx, so the call of the person in it is recorded instead.
      if (a.record && a.recordingStatusCallback && b.CallSid) { const url = a.recordingStatusCallback, leg = b.CallSid; setTimeout(() => quiet(api(p, 'POST', `/Calls/${leg}/Recordings.json`, { RecordingChannels: 'dual', RecordingStatusCallback: url })), 800).unref() }
      return tag('Conference', { beep: 'false', startConferenceOnEnter: a.startConferenceOnEnter, endConferenceOnExit: a.endConferenceOnExit }, text(t.text));
    }
    return t.tag === 'Hangup' ? tag('Hangup') : '';
  };
  const l = steps(xml); return `<?xml version="1.0" encoding="UTF-8"?><Response>${(await Promise.all(l.map((t, i) => one(t, l[i + 1])))).join('')}</Response>`;
}

const LINKS = { start: 'https://portal.telnyx.com/', keys: 'https://portal.telnyx.com/#/app/api-keys', numbers: 'https://portal.telnyx.com/#/app/numbers/my-numbers', a2p: 'https://portal.telnyx.com/#/app/messaging' };
export const telnyx: Company = COMPANIES.telnyx = {
  key: 'telnyx', name: NAME, speaks: SPEAKS, hears: ['en-US', 'en-GB', 'en-AU', 'en-IN', 'es-ES', 'es-MX', 'es-US', 'fr-FR', 'fr-CA', 'de-DE', 'pt-BR', 'pt-PT', 'hi-IN', 'ar-EG', 'ar-SA', 'ar-AE'], links: LINKS,
  tips: ['Telnyx lets a new account call only the USA and Canada. Open more countries in the Telnyx portal under Outbound Voice Profiles.'],
  can: { sms: true, mms: true, calls: true, forward: true, menus: true, voicemail: true, record: true, start: true, pause: true, hold: true, transfer: true, watch: true, together: true, lines: true, machine: true, notice: true, agents: true, costs: true, a2p: true, app: 'At Telnyx only an open browser rings. The phone app rings while it is closed only with Twilio.', port: 'Bring a number to Telnyx in the Telnyx portal. Then add it here.' },
  keys: [['key', 'API key', true, 'It starts with KEY. You find it at Telnyx under Account, Keys & Credentials, API Keys.'], ['public', 'Public key', false, 'It is on the same page under Public Key. With it we check that a message really comes from Telnyx.']],
  async check(s) {
    publicKey(s.public); const p = { s }, [b, u] = await Promise.all([go(p, 'GET', '/balance'), go(p, 'GET', '/user_profile')]), i = u.data?.user_id; if (!i) throw new TwilioError('Telnyx did not say whose account this is', 502);
    return { account: i, name: u.data.business_name || [u.data.first_name, u.data.last_name].filter(Boolean).join(' ') || 'Telnyx', balance: b.data?.balance != null ? `${b.data.balance} ${b.data.currency || ''}`.trim() : null };
  },
  async setup(p) {
    const name = `Nexus ${p.name}`.slice(0, 60), url = (w: string) => hookUrl(p.hook, w), x: any = {}; const q = { ...p, x };
    try {
      x.out = (await go(p, 'POST', '/outbound_voice_profiles', { json: { name } })).data.id;
      x.app = (await go(p, 'POST', '/texml_applications', { json: { friendly_name: name, voice_url: url('voice'), voice_method: 'post', status_callback: url('ended'), status_callback_method: 'post', outbound: { outbound_voice_profile_id: x.out } } })).data.id;
      x.texts = (await go(p, 'POST', '/messaging_profiles', { json: { name, whitelisted_destinations: ['*'], webhook_url: url('sms'), webhook_api_version: '2' } })).data.id;
      x.web = (await go(p, 'POST', '/credential_connections', { json: { connection_name: name, user_name: 'nexus' + randomBytes(8).toString('hex'), password: randomBytes(24).toString('hex'), webhook_event_url: url('out'), webhook_api_version: 'texml', sip_uri_calling_preference: 'internal', outbound: { call_parking_enabled: true, outbound_voice_profile_id: x.out } } })).data.id; return { x };
    } catch (er) { await telnyx.undo(q); throw er }
  },
  async undo(p) { const x = p.x; for (const u of [x.web && `/credential_connections/${x.web}`, x.app && `/texml_applications/${x.app}`, x.texts && `/messaging_profiles/${x.texts}`, x.out && `/outbound_voice_profiles/${x.out}`]) if (u) await quiet(go(p, 'DELETE', u)) },
  async numbers(p) {
    const all = async (path: string) => { const l: any[] = []; for (let i = 1; i <= 20; i++) { const r = await go(p, 'GET', `${path}?page[number]=${i}&page[size]=250`); l.push(...r.data || []); if (i >= (r.meta?.total_pages || 1)) break } return l }, [l, t] = await Promise.all([all('/phone_numbers'), all('/phone_numbers/messaging')]), of = new Map(t.map(x => [x.phone_number, x]));
    return l.map(n => { const f = of.get(n.phone_number), can = (k: string) => !!f?.features?.[k] && Object.values(f.features[k]).some(Boolean); return { sid: String(n.id), phone: n.phone_number, name: n.phone_number, sms: can('sms') || can('mms'), mms: can('mms'), voice: true, used: !!(n.connection_id || f?.messaging_profile_id), ...(n.status && n.status !== 'active' ? { no: `Telnyx is still preparing this number (${n.status})` } : {}) } });
  },
  async take(p, n) {
    const [a, t] = await Promise.all([go(p, 'GET', `/phone_numbers/${e(n.sid)}`), n.sms ? go(p, 'GET', `/phone_numbers/${e(n.sid)}/messaging`) : null]), before = { connection_id: a.data?.connection_id || '', messaging_profile_id: t?.data?.messaging_profile_id || '' };
    await go(p, 'PATCH', `/phone_numbers/${e(n.sid)}`, { json: { connection_id: p.x.app } }); if (n.sms) try { await go(p, 'PATCH', `/phone_numbers/${e(n.sid)}/messaging`, { json: { messaging_profile_id: p.x.texts } }) } catch (er) { await quiet(go(p, 'PATCH', `/phone_numbers/${e(n.sid)}`, { json: { connection_id: before.connection_id } })); throw er } return before;
  },
  give: (p, sid, b) => Promise.all([go(p, 'PATCH', `/phone_numbers/${e(sid)}`, { json: { connection_id: b?.connection_id || '' } }), go(p, 'PATCH', `/phone_numbers/${e(sid)}/messaging`, { json: { messaging_profile_id: b?.messaging_profile_id || '' } })]),
  async search(p, o) {
    const z = new URLSearchParams({ 'filter[country_code]': o.country, 'filter[limit]': '20' }); if (o.area) z.set('filter[national_destination_code]', o.area); if (o.like) z.set('filter[phone_number][contains]', o.like); for (const [k, v] of [['sms', o.sms], ['voice', o.voice]] as const) if (v) z.append('filter[features][]', k);
    return ((await go(p, 'GET', `/available_phone_numbers?${z}`)).data || []).map((n: any) => { const f = (n.features || []).map((x: any) => x.name), c = n.cost_information; return { id: n.phone_number, phone: n.phone_number, place: (n.region_information || []).filter((r: any) => r.region_type !== 'country_code').map((r: any) => r.region_name).join(', '), sms: f.includes('sms'), voice: f.includes('voice'), mms: f.includes('mms'), price: c?.monthly_cost ? `${c.monthly_cost} ${c.currency}` : null } });
  },
  async buy(p, o) {
    const r = (await go(p, 'POST', '/number_orders', { json: { phone_numbers: [{ phone_number: o.phone }] } })).data; if (r?.status === 'failure') throw new TwilioError('Telnyx could not order this number. Choose another one.', 409);
    const n = (await go(p, 'GET', `/phone_numbers?filter[phone_number]=${e(o.phone)}`)).data?.[0]; return { sid: n ? String(n.id) : '', wait: !n || r?.status === 'pending' };
  },
  release: (p, sid) => go(p, 'DELETE', `/phone_numbers/${e(sid)}`),
  api, media: (_p, url, max) => fetchFile(url, {}, max),
  async recording(p, sid, range) { let r; try { r = await go(p, 'GET', `/texml/Accounts/${p.account}/Recordings/${e(sid)}.json`) } catch (er) { if (er instanceof TwilioError && er.status === 404) return new Response(null, { status: 404 }); throw er } return r.media_url ? sound(r.media_url, {}, range) : new Response(null, { status: 404 }) },
  signed(a) {
    const t = String(a.headers['telnyx-timestamp'] || ''), s = Buffer.from(String(a.headers['telnyx-signature-ed25519'] || ''), 'base64'); if (!/^\d+$/.test(t) || Math.abs(Date.now() / 1000 - Number(t)) > 300 || s.length !== 64) return false;
    try { return verify(null, Buffer.from(`${t}|${a.raw}`), publicKey(a.me.s.public), s) } catch { return false }
  },
  async read(a) {
    const d = a.b?.data; if (d?.payload) {
      const m = d.payload, from = m.from?.phone_number || m.from || '';
      if (d.event_type === 'message.received') { const f = m.media || [], l = await Promise.allSettled(f.slice(0, 10).map(async (x: any, i: number) => { const type = String(x.content_type || 'application/octet-stream'); return { name: `file-${i + 1}.${type.split('/')[1]?.replace(/[^\w]+.*/, '') || 'bin'}`, type, data: await fetchFile(x.url) } })), files = l.filter(x => x.status === 'fulfilled').map(x => (x as any).value); return { what: 'sms', b: { MessageSid: m.id, From: plus(from), To: plus(m.to?.[0]?.phone_number), Body: m.text || '', ...price(m.cost, m.parts) }, files, lost: f.length - files.length } }
      if (!/^message\.(sent|finalized)$/.test(d.event_type)) return { done: '' }; const s = m.to?.[0]?.status, x = m.errors?.[0], out = x && (OPTED.test(`${x.title} ${x.detail}`));
      const to = ({ sent: 'sent', delivered: 'delivered', delivery_unconfirmed: 'sent', sending_failed: 'failed', delivery_failed: 'undelivered', expired: 'failed' } as any)[s] || s; return { what: 'status', b: { MessageSid: m.id, MessageStatus: to || '', ...price(m.cost, m.parts), ...(d.event_type === 'message.finalized' ? { Final: '1' } : {}), ...(x ? { ErrorCode: out ? '21610' : String(x.code || ''), ErrorText: out ? '' : `Telnyx: ${x.detail || x.title}`.slice(0, 280) } : {}) } };
    }
    const b: Record<string, string> = { ...a.b }, z = { ...a.z }; b.From = plus(b.From); b.To = plus(b.To); if (b.CallStatus === 'answered') b.CallStatus = 'in-progress';
    if (a.what === 'out') {
      const by = /sip:([^@]+)@/.exec(b.From)?.[1] || b.From, u = await userAt(a.me, by), k = Object.entries(b).find(([n]) => /X-?Nexus/i.test(n))?.[1], s = b.CallStatus === 'completed' ? null : await started(a.me, { id: k, user: u, to: /sip:([^@]+)@/.exec(b.To)?.[1] || b.To }); if (!s) return b.CallStatus === 'completed' ? { what: 'ended', b } : { b };
      return { b: { ...b, From: 'client:' + identity(a.me.at.account, s.user_id), To: s.phone, ...s.data } };
    }
    if (/^(leg|other|taken)$/.test(a.what)) { if (b.AnsweredBy && z.l) return { what: 'machine', b: { ...b, AnsweredBy: b.AnsweredBy } }; if (b.CallStatus !== 'in-progress') return { done: '' } } return { b, z };
  },
  write: async (a, xml, b) => ({ type: 'text/xml; charset=utf-8', body: xml ? await texml(a.me, xml, b) : '' }),
  async pass(p, u) {
    const n = await person(p, u.id, async () => { const r = (await go(p, 'POST', '/telephony_credentials', { json: { connection_id: p.x.web, name: `${u.name} (${u.id.slice(0, 8)})`.slice(0, 60) } })).data; return { name: r.sip_username, ref: r.id } }, ref => go(p, 'DELETE', `/telephony_credentials/${e(ref)}`)), t = await go(p, 'POST', `/telephony_credentials/${e(n.ref)}/token`); return { token: String(t.text || t.data || '').trim() };
  },
  async a2p(p) {
    const b = (await go(p, 'GET', '/10dlc/brand')).records || [], c = (await Promise.all(b.slice(0, 10).map((x: any) => go(p, 'GET', `/10dlc/campaign?brandId=${e(x.brandId)}`)))).flatMap(r => r.records || []);
    return { brands: b.map((x: any) => ({ name: x.displayName || x.brandId, status: `${x.status || ''}${x.identityStatus ? ` (${x.identityStatus})` : ''}`, why: x.failureReasons ? String(typeof x.failureReasons === 'string' ? x.failureReasons : JSON.stringify(x.failureReasons)).slice(0, 300) : null })), campaigns: c.map((x: any) => ({ name: x.usecase || x.campaignId, status: x.campaignStatus || x.status || '' })) };
  },
  async cost(p, sid) { const r = await go(p, 'GET', `/texml/Accounts/${p.account}/Calls/${e(sid)}`); return r.price == null || r.price === '' ? null : { cost: Math.abs(Number(r.price)), currency: r.price_unit || 'USD', seconds: Number(r.duration) || 0 } },
};
const price = (c: any, parts: any): Record<string, string> => ({ ...(c?.amount != null ? { Cost: String(c.amount), Currency: c.currency || 'USD' } : {}), Parts: String(parts || 1) });
