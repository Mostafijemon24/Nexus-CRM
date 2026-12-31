// Everything that this part asks Twilio for, in small functions, so that another phone company can stand behind the same names.
// Sources: the API description twilio/twilio-oai (twilio_api_v2010, twilio_numbers_v1) and the types of the npm package twilio 6.4.
import { out } from '../out.ts';
import { api, el, TwilioError, twiml, wordsFor, type Login } from '../twilio.ts';

const gone = (e: unknown) => e instanceof TwilioError && (e.status === 404 || e.status === 409 || e.status === 400);
/** Tells one side of a call to ask our server what to do next. */
export const redirect = (l: Login, leg: string, url: string) => api(l, 'POST', `/Calls/${leg}.json`, { Url: url, Method: 'POST' });
/** Gives one side of a call its instructions at once. */
export const instruct = (l: Login, leg: string, ...x: string[]) => api(l, 'POST', `/Calls/${leg}.json`, { Twiml: twiml(...x) });
export const hangup = async (l: Login, leg: string) => { try { await api(l, 'POST', `/Calls/${leg}.json`, { Status: 'completed' }) } catch (e) { if (!gone(e)) throw e } };

/* Rooms: a conference with a name */
export const room = (name: string, o: object = {}) => el('Conference', { beep: false, waitUrl: '', startConferenceOnEnter: true, endConferenceOnExit: true, ...o }, name);
export const findRoom = async (l: Login, name: string): Promise<string | null> => (await api(l, 'GET', `/Conferences.json?FriendlyName=${encodeURIComponent(name)}&Status=in-progress&PageSize=5`)).conferences?.[0]?.sid || null;
const person = (conf: string, leg: string) => `/Conferences/${conf}/Participants/${leg}.json`;
export const hold = (l: Login, conf: string, leg: string, url: string | null) => api(l, 'POST', person(conf, leg), url ? { Hold: 'true', HoldUrl: url, HoldMethod: 'POST' } : { Hold: 'false' });
/** last: when this person leaves, the call is over for everybody. */
export const last = (l: Login, conf: string, leg: string, on: boolean) => api(l, 'POST', person(conf, leg), { EndConferenceOnExit: String(on) });
export const bring = async (l: Login, conf: string, o: { from: string; to: string; report: string; seconds?: number }): Promise<string> => (await api(l, 'POST', `/Conferences/${conf}/Participants.json`, { From: o.from, To: o.to, StatusCallback: o.report, StatusCallbackMethod: 'POST', StatusCallbackEvent: ['ringing', 'answered', 'completed'], Timeout: String(o.seconds || 30), EarlyMedia: 'true', Beep: 'false', StartConferenceOnEnter: 'true', EndConferenceOnExit: 'false' })).call_sid;
/** Somebody of the team listens to a call. listen: nobody hears them. whisper: only their colleague does. talk: everybody. */
export type Ear = 'listen' | 'whisper' | 'talk';
const ear = (how: Ear, coach: string): Record<string, string> => how === 'talk' ? { Muted: 'false', Coaching: 'false' } : { Muted: String(how === 'listen'), Coaching: 'true', CallSidToCoach: coach };
export const watch = async (l: Login, conf: string, o: { from: string; to: string; report: string; how: Ear; coach: string }): Promise<string> => (await api(l, 'POST', `/Conferences/${conf}/Participants.json`, { From: o.from, To: o.to, StatusCallback: o.report, StatusCallbackMethod: 'POST', StatusCallbackEvent: ['answered', 'completed'], Timeout: '25', EarlyMedia: 'false', Beep: 'false', StartConferenceOnEnter: 'true', EndConferenceOnExit: 'false', ...ear(o.how, o.coach) })).call_sid;
export const rewatch = (l: Login, conf: string, leg: string, how: Ear, coach: string) => api(l, 'POST', person(conf, leg), ear(how, coach));
export const remove = async (l: Login, conf: string, leg: string) => { try { await api(l, 'DELETE', person(conf, leg)) } catch (e) { if (!gone(e)) throw e } };

/* Recordings of a running call. where: Calls/CA... or Conferences/CF... */
export type Tape = { where: string; sid: string };
export const tapes = async (l: Login, where: string): Promise<(Tape & { status: string })[]> => { try { return ((await api(l, 'GET', `/${where}/Recordings.json?PageSize=50`)).recordings || []).map((x: any) => ({ where, sid: x.sid, status: x.status })) } catch (e) { if (gone(e)) return []; throw e } };
export const record = async (l: Login, leg: string, report: string): Promise<string> => (await api(l, 'POST', `/Calls/${leg}/Recordings.json`, { RecordingChannels: 'dual', RecordingStatusCallback: report, RecordingStatusCallbackMethod: 'POST' })).sid;
/** quiet: the pause becomes silence of the same length. Otherwise it is left out. False when this recording is over. */
export const setTape = async (l: Login, t: Tape, on: boolean, quiet = true) => { try { await api(l, 'POST', `/${t.where}/Recordings/${t.sid}.json`, on ? { Status: 'in-progress' } : { Status: 'paused', PauseBehavior: quiet ? 'silence' : 'skip' }); return true } catch (e) { if (gone(e)) return false; throw e } };

/* Bringing a number: the Porting API and the Documents API, both in public beta at Twilio */
const NUM = 'https://numbers.twilio.com/v1/Porting', key = (l: Login) => ({ authorization: 'Basic ' + Buffer.from(`${l.sid}:${l.token}`).toString('base64') });
async function ask(l: Login, url: string, o: Parameters<typeof out>[1] = {}) {
  const r = await out(url, { ...o, headers: { ...key(l), ...o.headers } }); if (r.ok) return r.json || {};
  const m = r.json?.message || r.json?.detail || r.json?.errors?.[0]?.message || r.json?.errors?.[0]?.detail; throw new TwilioError(wordsFor(r.status === 401 ? 20003 : Number(r.json?.code) || 0, m ? `Twilio: ${String(m).slice(0, 250)}` : `Twilio answered with an error (${r.status})`), r.status, Number(r.json?.code) || 0);
}
export const portable = (l: Login, phone: string) => ask(l, `${NUM}/Portability/PhoneNumber/${encodeURIComponent(phone)}?TargetAccountSid=${l.sid}`);
export const portIn = (l: Login, body: object) => ask(l, `${NUM}/PortIn`, { method: 'POST', json: { account_sid: l.sid, ...body }, ms: 40_000 });
export const portState = (l: Login, sid: string) => ask(l, `${NUM}/PortIn/${sid}`);
export const portStop = (l: Login, sid: string) => ask(l, `${NUM}/PortIn/${sid}`, { method: 'DELETE' });
export async function sendBill(l: Login, f: { name: string; type: string; data: Buffer }): Promise<string> { const d = new FormData(); d.set('document_type', 'utility_bill'); d.set('friendly_name', f.name.slice(0, 100)); d.set('File', new Blob([new Uint8Array(f.data)], { type: f.type }), f.name); const r = await ask(l, 'https://numbers-upload.twilio.com/v1/Documents', { method: 'POST', body: d, ms: 60_000 }); if (!r.sid) throw new TwilioError('Twilio did not take this document', 502); return r.sid }
