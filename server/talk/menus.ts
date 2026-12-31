// Call menus: what callers hear and where each key takes them. One document is a set of blocks that point to each other.
import { far } from '../agencies/guard.ts';
import { apart } from '../line/calls.ts';
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { sign, unsign } from '../crypto.ts';
import { crud, at as atOf, j, type Acc } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, audit, fail, id, isId, limit, text } from '../http.ts';
import { ready } from '../ai/client.ts';
import { inHours } from '../ai/agent.ts';
import { take } from '../ai/voice.ts';
import type { At, Channel } from '../talk.ts';
import { channel } from '../talk.ts';
import { e164, el, hookUrl, plain, say, twiml } from '../twilio.ts';
import { baseHost, urlFor } from '../config.ts';
import { PEOPLE } from '../routes/deals.ts';
import { provider, speech, voices } from './providers.ts';
import { ringPhones } from '../mobile/push.ts';
import { wait } from '../gaps/queue.ts';

export const KINDS = ['menu', 'say', 'ring', 'forward', 'agent', 'voicemail', 'hours', 'queue', 'end'] as const;
/** Languages that Twilio reads aloud. */
export const VOICE: Record<string, string> = { 'en-US': 'English (USA)', 'en-GB': 'English (UK)', 'en-AU': 'English (Australia)', 'en-IN': 'English (India)', 'es-US': 'Spanish (USA)', 'es-ES': 'Spanish (Spain)', 'es-MX': 'Spanish (Mexico)', 'fr-FR': 'French', 'fr-CA': 'French (Canada)', 'de-DE': 'German', 'it-IT': 'Italian', 'pt-BR': 'Portuguese (Brazil)', 'pt-PT': 'Portuguese (Portugal)', 'nl-NL': 'Dutch', 'pl-PL': 'Polish', 'tr-TR': 'Turkish', 'hi-IN': 'Hindi', 'bn-IN': 'Bengali', 'id-ID': 'Indonesian', 'arb': 'Arabic', 'cmn-CN': 'Chinese (Mandarin)', 'yue-CN': 'Chinese (Cantonese)', 'ja-JP': 'Japanese', 'ko-KR': 'Korean', 'ru-RU': 'Russian', 'vi-VN': 'Vietnamese' };
export type Block = { k: typeof KINDS[number]; text?: string; lang?: string; keys?: Record<string, string>; wait?: number; times?: number; none?: string; to?: string; who?: string[]; seconds?: number; phone?: string; agent?: string; from?: string; until?: string; days?: number[]; yes?: string; no?: string; /** Waiting in line: the longest wait in minutes, how the team is rung, whether the place is said, and whether somebody may be called back. */ most?: number; how?: 'all' | 'turn'; tell?: boolean; back?: boolean };
export type Menu = { start: string; lang: string; voice: string; blocks: Record<string, Block> };
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '*', '#'], str = (v: unknown, n: number) => typeof v === 'string' ? v.replace(/\0/g, '').trim().slice(0, n) : '', num = (v: unknown, a: number, b: number, or: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) && v !== '' && v != null ? Math.min(b, Math.max(a, n)) : or }, ref = (v: unknown) => /^[a-z0-9]{1,12}$/.test(String(v)) ? String(v) : '', time = (v: unknown, or: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : or;
/** Reads a menu that came from a browser. What is not known here is left out. */
export function menuDoc(b: any): Menu {
  const lang = VOICE[b?.lang] ? b.lang : 'en-US', blocks: Record<string, Block> = {}, l = Object.entries(b?.blocks && typeof b.blocks === 'object' ? b.blocks : {}); if (l.length > 100) fail(400, 'A menu can have up to 100 steps');
  for (const [i, x0] of l) {
    const x = x0 as any, k = x?.k, L = VOICE[x?.lang] ? { lang: x.lang as string } : {}, T = { text: str(x?.text, 1500), ...L }; if (!ref(i) || !KINDS.includes(k)) continue;
    blocks[i] = k === 'menu' ? { k, ...T, keys: Object.fromEntries(KEYS.filter(z => x.keys && Object.hasOwn(x.keys, z)).map(z => [z, ref(x.keys[z])])), wait: num(x.wait, 3, 30, 8), times: num(x.times, 1, 5, 2), none: ref(x.none) } : k === 'say' ? { k, ...T, to: ref(x.to) } : k === 'ring' ? { k, who: (Array.isArray(x.who) ? x.who : []).filter(isId).slice(0, 10), seconds: num(x.seconds, 5, 60, 20), to: ref(x.to) } : k === 'forward' ? { k, phone: str(x.phone, 40), seconds: num(x.seconds, 5, 60, 25), to: ref(x.to) } : k === 'queue' ? { k, ...T, who: (Array.isArray(x.who) ? x.who : []).filter(isId).slice(0, 10), seconds: num(x.seconds, 5, 60, 20), most: num(x.most, 1, 60, 10), how: x.how === 'turn' ? 'turn' : 'all', tell: x.tell !== false, back: x.back !== false, to: ref(x.to) } : k === 'agent' ? { k, agent: isId(x.agent) ? x.agent : '' } : k === 'hours' ? { k, from: time(x.from, '09:00'), until: time(x.until, '17:00'), days: (Array.isArray(x.days) ? x.days : [1, 2, 3, 4, 5]).map(Number).filter((d: number) => d >= 1 && d <= 7), yes: ref(x.yes), no: ref(x.no) } : { k, ...T };
  } return { start: ref(b?.start), lang, voice: /^eleven:[\w-]{5,60}$/.test(b?.voice) ? b.voice : '', blocks };
}
const outs = (b: Block): string[] => b.k === 'menu' ? [...Object.values(b.keys || {}), b.none || ''] : b.k === 'hours' ? [b.yes || '', b.no || ''] : b.k === 'say' || b.k === 'ring' || b.k === 'forward' || b.k === 'queue' ? [b.to || ''] : [];
export type Trouble = { at: string; text: string };
/** Everything that would leave a caller standing somewhere. */
export function troubles(d: Menu, know: { agents: string[]; people: string[]; dial: string; ai: boolean }): Trouble[] {
  const l: Trouble[] = [], B = d.blocks, add = (at: string, text: string) => l.push({ at, text }); if (!B[d.start]) return [{ at: '', text: 'Add the first step' }];
  const seen = new Set<string>(), walk = (i: string) => { if (!B[i] || seen.has(i)) return; seen.add(i); outs(B[i]!).forEach(walk) }; walk(d.start);
  for (const [i, b] of Object.entries(B)) {
    if (!seen.has(i)) { add(i, 'No key and no step leads here'); continue }
    if (outs(b).some(o => !B[o])) add(i, b.k === 'menu' ? 'A key, or the case that nobody presses a key, leads nowhere' : 'It is not said what comes after this step'); if (['menu', 'say'].includes(b.k) && !b.text) add(i, 'Write what callers hear'); if (b.k === 'menu' && !Object.keys(b.keys || {}).length) add(i, 'Add at least one key');
    if (b.k === 'forward' && !e164(b.phone, know.dial)) add(i, 'Enter a full phone number with its country code'); if ((b.k === 'ring' || b.k === 'queue') && b.who!.some(w => !know.people.includes(w))) add(i, 'Somebody who should be called is not on the team any more'); if (b.k === 'agent' && !know.agents.includes(b.agent || '')) add(i, 'Choose a phone agent that is switched on'); else if (b.k === 'agent' && !know.ai) add(i, 'No AI key is connected, so the AI agent cannot answer'); if (b.k === 'hours' && !b.days!.length) add(i, 'Choose at least one day');
    // A circle in which nobody presses a key or picks up never ends.
    if (b.k === 'say' || b.k === 'hours') { const on = new Set<string>(), quiet = (x: string): boolean => { const y = B[x]; if (!y || !['say', 'hours'].includes(y.k)) return false; if (x === i && on.size) return true; if (on.has(x)) return false; on.add(x); return outs(y).some(quiet) }; if (quiet(i)) add(i, 'These steps go round in a circle without asking the caller for anything') }
  } return l;
}
/** What happens for a list of answers: a key, "" for no key, "yes" or "no" for whether somebody picks up. Used to try a menu before it goes live. */
export function rehearse(d: Menu, answers: string[], open: (b: Block) => boolean) {
  const out: { at: string; k: string; text?: string; key?: string; ask?: true; end?: true }[] = []; let i = d.start, n = 0, tries = 0; for (let s = 0; s < 200; s++) {
    const b = d.blocks[i]; if (!b) { out.push({ at: '', k: 'lost', end: true }); break }
    if (b.k === 'say') { out.push({ at: i, k: 'say', text: b.text }); i = b.to || '' } else if (b.k === 'hours') { const o = open(b); out.push({ at: i, k: 'hours', key: o ? 'yes' : 'no' }); i = (o ? b.yes : b.no) || '' }
    else if (b.k === 'menu') { if (n >= answers.length) { out.push({ at: i, k: 'menu', text: b.text, ask: true }); break } const a = answers[n++]!, to = b.keys?.[a]; out.push({ at: i, k: 'menu', text: b.text, key: a }); if (to) { i = to; tries = 0 } else if (++tries >= (b.times || 1)) { i = b.none || ''; tries = 0 } }
    else if (b.k === 'ring' || b.k === 'forward' || b.k === 'queue') { if (n >= answers.length) { out.push({ at: i, k: b.k, ask: true }); break } const a = answers[n++]!; out.push({ at: i, k: b.k, key: a, ...(a === 'yes' ? { end: true as const } : {}) }); if (a === 'yes') break; i = b.to || '' }
    else { out.push({ at: i, k: b.k, text: b.text, end: true }); break }
  } return out;
}

/* On the phone */
type Hook = { c: Channel; at: At; b: Record<string, string>; z: Record<string, string>; q: Q };
export type Help = { ringing: (q: Q, n: any, contact: string) => Promise<string[]>; client: (h: any, m: any, name: string, users: string[]) => string[]; dial: (h: any, m: any, n: any, step: number, inside: string, o?: object) => string; missed: (h: any, m: any, s: 'Missed') => Promise<unknown>; call: (h: any) => Promise<any>; numberOf: (q: Q, phone: string) => Promise<any> };
export const menuFor = (q: Q, phone: string) => q.one('select id, live from call_menus where is_on and $1 = any(phones) order by live_at desc limit 1', [phone]);
const sha = (s: string) => createHash('sha256').update(s).digest('hex'), langOf = (d: Menu, b: Block) => b.lang || d.lang;
export const soundUrl = (at: At, i: string) => `${urlFor(baseHost)}/hooks/sound/${sign({ k: 'sound', g: at.agency, c: at.account, s: i }, 86400_000)}`;
/** One sentence: with the voice that was made for it when there is one, else with the voice of Twilio. */
export async function speak(h: Hook, d: Menu, b: Block, other = '') { const t = b.text || other; if (!t) return ''; const s = d.voice && b.text ? await h.q.one('update menu_sounds set used_at = now() where voice = $1 and hash = $2 returning id', [d.voice.slice(7), sha(t)]) : null; return s ? el('Play', {}, plain(soundUrl(h.at, s.id))) : say(t, langOf(d, b)) }
const log = (h: Hook, menu: string, m: any, step: object) => h.q.all('insert into menu_visits (agency_id, account_id, menu_id, message_id, path) values ($1, $2, $3, $4, $5) on conflict (message_id) do update set path = menu_visits.path || excluded.path where jsonb_array_length(menu_visits.path) < 200', [h.at.agency, h.at.account, menu, m.id, j([step])]);
export async function enter(h: Hook, menu: any, m: any, n: any, help: Help) { const notice = n.record && n.notice ? say(n.notice, n.lang) : ''; await log(h, menu.id, m, { b: menu.live.start }); return await go(h, menu, m, n, menu.live.start, help, notice) }
const VM = 'We cannot take your call right now. Please leave a message after the tone.';
export async function go(h: Hook, menu: any, m: any, n: any, i: string, help: Help, out = '', t = 0): Promise<string> {
  const d = menu.live as Menu, url = (what: string, o: Record<string, string>) => hookUrl(h.c.hook, what, { m: m.id, v: menu.id, ...o });
  for (let s = 0; s < 120; s++) {
    const b = d.blocks[i]; if (!b) return twiml(out, el('Hangup'));
    if (b.k === 'say') { out += await speak(h, d, b); i = b.to || ''; continue } if (b.k === 'hours') { i = (await inHours(h.q, h.at, { on: true, from: b.from!, to: b.until!, days: b.days! }) ? b.yes : b.no) || ''; continue }
    if (b.k === 'menu') return twiml(out, el('Gather', { input: 'dtmf', numDigits: 1, timeout: b.wait || 8, finishOnKey: '', actionOnEmptyResult: true, action: url('menu', { b: i, t: String(t) }) }, await speak(h, d, b)));
    if (b.k === 'ring') { const users = await help.ringing(h.q, { ring: b.who!.length ? b.who : n?.ring || [] }, m.contact_id); if (!users.length) { i = b.to || ''; continue } ringPhones(h.at, users, { name: m.name, phone: m.theirs, call: m.id }); return twiml(out, help.dial(h, m, n, 1, help.client(h, m, m.name, users).join(''), { timeout: b.seconds, action: url('menu-rang', { b: i }) })) }
    if (b.k === 'forward') { const to = e164(b.phone, h.c.config.dial); if (!to || await far(h.q, h.at.agency, to, 'calls')) { i = b.to || ''; continue } return twiml(out, help.dial(h, m, n, 1, el('Number', { url: hookUrl(h.c.hook, 'screen', { m: m.id }) }, plain(to)), { callerId: m.ours, timeout: b.seconds, action: url('menu-rang', { b: i }) })) }
    if (b.k === 'queue') { const w = await wait(h, menu, m, n, i, b, help, out + (await speak(h, d, b))); if (w) return w; out = ''; i = b.to || ''; continue }
    if (b.k === 'agent') { const a = await h.q.one(`select id, name, live from ai_agents where id = $1 and kind = 'voice' and is_on and deleted_at is null`, [b.agent]); if (a && await ready(h.q)) return (await take(h, a, m)).replace('<Response>', '<Response>' + out) }
    if (b.k === 'end') { await h.q.all(`update messages set status = 'In progress', note = coalesce(note, 'The call menu answered this call') where id = $1 and status = 'Ringing'`, [m.id]); return twiml(out, await speak(h, d, b), el('Hangup')) }
    return twiml(out, await speak(h, d, b.k === 'voicemail' ? b : { k: 'voicemail' }, VM), el('Record', { action: hookUrl(h.c.hook, 'voicemail', { m: m.id }), maxLength: 180, playBeep: true, finishOnKey: '#' }), el('Hangup'));
  } return twiml(out, el('Hangup'));
}
export const load = async (h: Hook, help: Help) => { const m = await help.call(h), menu = isId(h.z.v) ? await h.q.one('select id, live from call_menus where id = $1 and live is not null', [h.z.v]) : null; return { m, menu, n: await help.numberOf(h.q, m.ours), b: menu?.live.blocks[h.z.b || ''] as Block | undefined } };
export async function pressed(h: Hook, help: Help) {
  const { m, menu, n, b } = await load(h, help); if (!menu || b?.k !== 'menu') return twiml(el('Hangup')); const key = String(h.b.Digits || '').slice(0, 1), to = b.keys?.[key], t = (Number(h.z.t) || 0) + 1;
  await log(h, menu.id, m, { b: h.z.b, k: key }); if (to) return go(h, menu, m, n, to, help); return t < (b.times || 1) ? go(h, menu, m, n, h.z.b!, help, '', t) : go(h, menu, m, n, b.none || '', help);
}
export async function rang(h: Hook, help: Help) {
  const { m, menu, n, b } = await load(h, help), other = await apart(h as any, m); if (other) return other;
  if (h.b.DialCallStatus === 'completed') { await h.q.all(`update messages set status = 'Answered', seconds = coalesce(seconds, 0) + $2 where id = $1 and status in ('Ringing', 'In progress')`, [m.id, Math.max(0, Math.round(Number(h.b.DialCallDuration)) || 0)]); return twiml(el('Hangup')) }
  if (h.b.CallStatus === 'completed' || h.b.CallStatus === 'canceled') { if (m.status === 'Ringing') await help.missed(h, m, 'Missed'); return twiml() } if (!menu || !b) return twiml(el('Hangup')); return go(h, menu, m, n, b.to || '', help);
}

/* On the screen */
const know = async (q: Q) => ({ agents: (await q.all(`select id from ai_agents where kind = 'voice' and is_on and deleted_at is null`)).map(x => x.id as string), people: (await q.all(PEOPLE)).map(x => x.id as string), dial: (await channel(q, 'twilio'))?.config.dial || '', ai: await ready(q) });
const phonesOf = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(x => str(x, 20)).filter(x => /^\+\d{7,15}$/.test(x)))].slice(0, 20);
const choices = async (q: Q, _c: Acc) => ({ numbers: await q.all('select phone, label, voice from numbers where voice order by is_main desc, created_at'), agents: await q.all(`select id, name, is_on from ai_agents where kind = 'voice' and deleted_at is null order by lower(name)`), people: await q.all(PEOPLE), langs: VOICE });
export async function menuRoutes(app: FastifyInstance) {
  const U = '/api/accounts/:acc/call-menus';
  crud(app, { path: 'call-menus', table: 'call_menus', what: 'a call menu', need: 'admin', search: ['x.name'], order: 'x.updated_at desc', max: 200,
    select: `x.*, (select count(*)::int from menu_visits v where v.menu_id = x.id and v.at > date_trunc('month', now())) as calls`,
    read: (b, _q, _c, old) => { if (old && Number(b.rev) !== old.rev) fail(409, 'Somebody else changed this in the meantime. Open it again to see the newest version.', 'rev'); return { name: text(b.name, 'name', 120), phones: phonesOf(b.phones), draft: j(menuDoc(b.draft)), ...(old ? { rev: old.rev + 1, updated_at: new Date() } : {}) } },
    saved: async (q, _c, _i, row, old) => { if (old?.is_on && phonesOf(row.phones).join() !== old.phones.join()) await free(q, old.id, row.phones) },
    show: (x) => ({ ...x, steps: Object.keys(x.draft.blocks).length, changed: j(x.live) !== j(x.draft) }), extra: choices });
  const free = async (q: Q, i: string, phones: string[]) => { await q.all('select pg_advisory_xact_lock(hashtext($1))', ['call-menus']); const o = await q.one('select name from call_menus where is_on and id <> $1 and phones && $2::text[] limit 1', [i, phones]); if (o) fail(409, 'One of these numbers already has another menu that is live', 'phones') };
  const one = async (q: Q, r: any) => await q.one('select * from call_menus where id = $1 for update', [id(r.params.id)]) || fail(404, 'Not found');
  app.get(U + '/:id/check', async r => { const c = await account(r, 'admin'); return await tx(c.scope, async q => { const x = await one(q, r); return { troubles: troubles(x.draft, await know(q)), keys: await q.all(`select p->>'b' as b, p->>'k' as k, count(*)::int as n from menu_visits v, jsonb_array_elements(v.path) p where v.menu_id = $1 and v.at > now() - interval '30 days' and p ? 'k' group by 1, 2`, [x.id]), ...await choices(q, c) } }) });
  app.post(U + '/:id/publish', async r => {
    const c = await account(r, 'admin'), at = atOf(c), on = (r.body as any)?.on !== false; if (!on) { await tx(c.scope, async q => { const x = await one(q, r); await q.all('update call_menus set is_on = false where id = $1', [x.id]); await audit(q, r, c.me, 'Turned off a call menu', x.name, at) }); return {} }
    await limit('menu:' + c.account.id, 30, 10); const x = await tx(c.scope, async q => { const x = await one(q, r), l = troubles(x.draft, await know(q)); if (l.length) fail(400, l[0]!.text); if (!x.phones.length) fail(400, 'Choose the number that this menu answers', 'phones'); if (!(await q.all('select 1 from numbers where voice and phone = any($1)', [x.phones])).length) fail(400, 'This phone number is not connected any more', 'phones'); return x });
    if (x.draft.voice) await sounds(at, x.draft);
    await tx(c.scope, async q => { const y = await one(q, r); if (y.rev !== x.rev) fail(409, 'Somebody else changed this in the meantime. Open it again to see the newest version.'); await free(q, y.id, y.phones); await q.all('update call_menus set live = draft, is_on = true, live_at = now() where id = $1', [y.id]); await audit(q, r, c.me, 'Published a call menu', y.name, at) }); return {};
  });
  app.post(U + '/:id/try', async r => { const c = await account(r, 'admin'), b = r.body as any; return await tx(c.scope, async q => { const x = await one(q, r); return { steps: rehearse(x.draft, (Array.isArray(b?.answers) ? b.answers : []).slice(0, 50).map((v: unknown) => str(v, 3)), () => b?.open !== false) } }) });
  app.get(U + '-voices', async r => { const c = await account(r, 'admin'), p = await provider(atOf(c), ['elevenlabs']); if (!p) return { on: false, voices: [] }; try { return { on: true, voices: await voices(p) } } catch (e) { return { on: true, voices: [], error: (e as Error).message } } });
  app.get('/hooks/sound/:token', async (r, p) => { const t = unsign((r.params as any).token); if (t?.k !== 'sound') return fail(404, 'Not found'); const f = await tx({ scope: 'account', agency: t.g, account: t.c }, q => q.one('select type, data from menu_sounds where id = $1', [t.s])); if (!f) return fail(404, 'Not found'); return p.type(f.type).header('cache-control', 'private, max-age=3600').send(f.data) });
}
/** Makes the sound for every sentence that has none yet. */
async function sounds(at: At, d: Menu) {
  const p = await provider(at, ['elevenlabs']), S = { scope: 'account', ...at } as const, voice = d.voice.slice(7); if (!p) return fail(400, 'Connect ElevenLabs first, or choose the voice of Twilio');
  const want = [...new Set(Object.values(d.blocks).map(b => b.text || '').filter(Boolean))], have = new Set((await tx(S, q => q.all('select hash from menu_sounds where voice = $1', [voice]))).map(x => x.hash));
  for (const t of want.filter(t => !have.has(sha(t)))) { let data: Buffer; try { data = await speech(at, p, voice, t) } catch (e) { return fail(400, (e as Error).message) } await tx(S, q => q.all('insert into menu_sounds (agency_id, account_id, voice, hash, type, data) values ($1, $2, $3, $4, $5, $6) on conflict do nothing', [at.agency, at.account, voice, sha(t), 'audio/mpeg', data])) }
}
