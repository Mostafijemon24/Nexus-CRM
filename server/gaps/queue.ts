// Waiting in line. Callers hear their place and music, and the next one is put through as soon as somebody of the team is free.
// The line is kept here and not at the phone company, so it works in the same way with each of them: a caller who waits asks our server again after each piece of music.
import { tx, type Q } from '../db.ts';
import { conf, tuneUrl } from '../line/settings.ts';
import { apart, later } from '../line/calls.ts';
import { redirect } from '../line/phone.ts';
import { ringPhones } from '../mobile/push.ts';
import { notify } from '../notify.ts';
import { loginOf } from '../routes/channels.ts';
import { touch, type At, type Channel } from '../talk.ts';
import { go, load, type Block, type Help } from '../talk/menus.ts';
import { el, hookUrl, plain, say, twiml, TwilioError } from '../twilio.ts';

/** What the line says by itself: the place, next in line, the offer to be called back, and the goodbye. Without the language here, only music is played. */
const WORDS: Record<string, [string, string, string, string]> = {
  en: ['You are number # in line.', 'You are next in line.', 'Press 1 and we will call you back.', 'Thank you. We will call you back.'], es: ['Usted es el número # en la fila.', 'Usted es el siguiente.', 'Pulse 1 y le devolveremos la llamada.', 'Gracias. Le devolveremos la llamada.'],
  fr: ['Vous êtes numéro # dans la file.', 'Vous êtes le prochain.', 'Appuyez sur 1 et nous vous rappellerons.', 'Merci. Nous vous rappellerons.'], de: ['Sie sind Nummer # in der Warteschlange.', 'Sie sind als Nächstes an der Reihe.', 'Drücken Sie die 1, dann rufen wir Sie zurück.', 'Vielen Dank. Wir rufen Sie zurück.'],
  it: ['Lei è il numero # in attesa.', 'Lei è il prossimo.', 'Prema 1 e la richiameremo.', 'Grazie. La richiameremo.'], pt: ['Você é o número # na fila.', 'Você é o próximo.', 'Pressione 1 e ligaremos de volta.', 'Obrigado. Ligaremos de volta.'],
  nl: ['U bent nummer # in de wachtrij.', 'U bent als volgende aan de beurt.', 'Druk op 1, dan bellen wij u terug.', 'Dank u wel. Wij bellen u terug.'], id: ['Anda berada di antrean nomor #.', 'Anda berikutnya.', 'Tekan 1 dan kami akan menelepon Anda kembali.', 'Terima kasih. Kami akan menelepon Anda kembali.'],
  hi: ['आप कतार में नंबर # पर हैं।', 'अब आपकी बारी है।', '1 दबाएँ और हम आपको वापस कॉल करेंगे।', 'धन्यवाद। हम आपको वापस कॉल करेंगे।'], bn: ['আপনি লাইনে # নম্বরে আছেন।', 'এরপর আপনার পালা।', '১ চাপুন, আমরা আপনাকে ফোন করব।', 'ধন্যবাদ। আমরা আপনাকে ফোন করব।'],
  tr: ['Sırada # numaradasınız.', 'Sıradaki sizsiniz.', '1 tuşuna basın, sizi geri arayalım.', 'Teşekkürler. Sizi geri arayacağız.'], ar: ['رقمك في قائمة الانتظار هو #.', 'أنت التالي.', 'اضغط 1 وسنعاود الاتصال بك.', 'شكرا لك. سنعاود الاتصال بك.'],
};
type Hook = { c: Channel; at: At; b: Record<string, string>; z: Record<string, string>; q: Q };
/** After these pieces of news somebody of the team may be free again, or a place in the line. */
export const FREES = new Set(['ended', 'done', 'dialed', 'left', 'menu-rang', 'line-rang', 'voicemail']);
/** People who are on a call or whose phone rings for one now. */
const BUSY = `select m.user_id from messages m where m.channel = 'Call' and m.user_id is not null and m.at > now() - interval '5 hours' and (m.status = 'In progress' or m.status = 'Ringing' and m.is_out and m.at > now() - interval '3 minutes') union select unnest(w.users) from gp_waiting w join messages m on m.id = w.message_id where w.state = 'ringing' and m.status = 'Ringing' and w.moved_at > now() - interval '2 minutes'`;
export const busyPeople = async (q: Q) => new Set((await q.all(BUSY)).map(x => x.user_id as string));
const url = (h: Hook, what: string, m: any, menu: any, i: string, o: object = {}) => hookUrl(h.c.hook, what, { m: m.id, v: menu.id, b: i, ...o });
const put = (q: Q, m: string, state: string, users: string[] = []) => q.all(`update gp_waiting set state = $2, users = $3, moved_at = now(), ended_at = case when $2 in ('waiting', 'ringing') then null else now() end where message_id = $1`, [m, state, users]);
export const taken = (q: Q, m: string) => q.all(`update gp_waiting set state = 'taken', users = '{}', ended_at = now() where message_id = $1 and ended_at is null`, [m]);

/** One round of waiting. Null: this caller has waited long enough, and the menu goes on. */
export async function wait(h: Hook, menu: any, m: any, n: any, i: string, b: Block, help: Help, out = ''): Promise<string | null> {
  await h.q.all('select pg_advisory_xact_lock(hashtext($1))', ['line:' + menu.id + i]);
  await h.q.all(`insert into gp_waiting (message_id, agency_id, account_id, menu_id, block) values ($1, $2, $3, $4, $5) on conflict (message_id) do update set menu_id = $4, block = $5, since = case when gp_waiting.ended_at is null and gp_waiting.block = $5 then gp_waiting.since else now() end, ended_at = null`, [m.id, h.at.agency, h.at.account, menu.id, i]);
  const w = (await h.q.one(`select *, extract(epoch from now() - since)::int as s, (select count(*)::int from gp_waiting o join messages x on x.id = o.message_id where o.menu_id = w.menu_id and o.block = w.block and x.status = 'Ringing' and o.ended_at is null and (o.since, o.message_id) < (w.since, w.message_id)) as ahead, (select count(*)::int from gp_waiting o join messages x on x.id = o.message_id where o.menu_id = w.menu_id and o.block = w.block and x.status = 'Ringing' and o.state = 'waiting' and o.ended_at is null and (o.since, o.message_id) < (w.since, w.message_id)) as before from gp_waiting w where message_id = $1`, [m.id]))!;
  if (w.s >= (b.most || 10) * 60) { await put(h.q, m.id, 'late'); return null }
  if (!w.before) {
    const busy = await busyPeople(h.q), free = (await help.ringing(h.q, { ring: b.who?.length ? b.who : n?.ring || [] }, m.contact_id)).filter(u => !busy.has(u));
    const users = b.how === 'turn' && free.length > 1 ? (await h.q.all(`select u as id from unnest($1::uuid[]) with ordinality x (u, n) order by (select max(at) from messages where user_id = u and channel = 'Call' and at > now() - interval '30 days') nulls first, n limit 1`, [free])).map(x => x.id as string) : free;
    // The same person is not tried again and again without a pause: after a round of ringing one piece of music is played.
    if (users.length && !(h.z.rest && Number(w.rings) > 0)) { await put(h.q, m.id, 'ringing', users); await h.q.all('update gp_waiting set rings = rings + 1 where message_id = $1', [m.id]); ringPhones(h.at, users, { name: m.name, phone: m.theirs, call: m.id }); return twiml(out, help.dial(h, m, n, 1, help.client(h, m, m.name, users).join(''), { timeout: b.seconds, action: url(h, 'line-rang', m, menu, i) })) }
  }
  await put(h.q, m.id, 'waiting'); const lang = b.lang || menu.live.lang, W = WORDS[lang.slice(0, 2)], s = await conf(h.q), sound = s.hold === 'own' && s.sound && await h.q.one('select 1 from media_files where id = $1', [s.sound]) ? s.sound : null;
  const place = b.tell && W && Number(w.told) !== w.ahead + 1 ? say(w.ahead ? W[0].replace('#', String(w.ahead + 1)) : W[1], lang) : '', back = b.back && W && m.theirs && !w.told ? say(W[2], lang) : ''; if (place || back) await h.q.all('update gp_waiting set told = $2 where message_id = $1', [m.id, w.ahead + 1]);
  const music = el('Play', { loop: 1 }, plain(tuneUrl(h.at, sound))), again = el('Redirect', { method: 'POST' }, plain(url(h, 'line-wait', m, menu, i)));
  return twiml(out, b.back && m.theirs ? el('Gather', { input: 'dtmf', numDigits: 1, timeout: 1, action: url(h, 'line-key', m, menu, i) }, place + back + music) : place + music, again);
}
export const queueHooks = (help: () => Help): Record<string, (h: Hook) => Promise<string>> => ({
  async 'line-wait'(h) { const { m, menu, n, b } = await load(h, help()); if (!menu || b?.k !== 'queue') return twiml(el('Hangup')); if (m.status !== 'Ringing') return twiml(el('Hangup')); return await wait(h, menu, m, n, h.z.b!, b, help()) ?? await go(h, menu, m, n, b.to || '', help()) },
  async 'line-rang'(h) {
    const { m, menu, n, b } = await load(h, help()), other = await apart(h as any, m); if (other) return other;
    if (h.b.DialCallStatus === 'completed') { await h.q.all(`update messages set status = 'Answered', seconds = coalesce(seconds, 0) + $2 where id = $1 and status in ('Ringing', 'In progress')`, [m.id, Math.max(0, Math.round(Number(h.b.DialCallDuration)) || 0)]); return twiml(el('Hangup')) }
    if (h.b.CallStatus === 'completed' || h.b.CallStatus === 'canceled') { if (m.status === 'Ringing') { await put(h.q, m.id, 'left'); await help().missed(h, m, 'Missed') } return twiml() }
    if (!menu || b?.k !== 'queue') return twiml(el('Hangup')); h.z.rest = '1'; return await wait(h, menu, m, n, h.z.b!, b, help()) ?? await go(h, menu, m, n, b.to || '', help());
  },
  /** 1: hang up and be called back. */
  async 'line-key'(h) {
    const { m, menu, n, b } = await load(h, help()); if (!menu || b?.k !== 'queue') return twiml(el('Hangup')); if (h.b.Digits !== '1' || !b.back || !m.theirs || m.status !== 'Ringing') return await wait(h, menu, m, n, h.z.b!, b, help()) ?? await go(h, menu, m, n, b.to || '', help());
    await put(h.q, m.id, 'callback'); await h.q.all(`update messages set status = 'Missed', note = coalesce(note, 'Asked to be called back') where id = $1 and status = 'Ringing'`, [m.id]); await touch(h.q, h.at, m.contact_id, { channel: 'Call', text: 'Asked to be called back', out: false, unread: true });
    const k = await h.q.one('select owner_id from contacts where id = $1', [m.contact_id]); await h.q.all(`insert into tasks (agency_id, account_id, title, note, due_on, priority, contact_id, assignee_id) select $1, $2, 'Call back', $3, (now() at time zone timezone)::date, 'High', $4, $5 from accounts where id = $2`, [h.at.agency, h.at.account, m.theirs, m.contact_id, k?.owner_id || null]);
    await notify(h.q, h.at, { kind: 'call_back', title: 'Somebody waits for your call', text: m.name, go: 'tasks', contact: m.contact_id, to: k?.owner_id ? [k.owner_id] : b.who }); const lang = b.lang || menu.live.lang, W = WORDS[lang.slice(0, 2)]; return twiml(W ? say(W[3], lang) : '', el('Hangup'));
  },
});
/** Lets the callers who are first in line ask again at once, in place of after the music. */
export const bump = (c: Channel, at: At) => later(async () => {
  const l = await tx({ scope: 'account', ...at }, async q => { await q.all(`update gp_waiting w set state = 'left', ended_at = now() from messages m where m.id = w.message_id and w.ended_at is null and m.status <> 'Ringing'`); return await q.all(`select distinct on (w.menu_id, w.block) w.message_id, w.menu_id, w.block, m.provider_id, ch.hook, to_jsonb(ch) as ch from gp_waiting w join messages m on m.id = w.message_id join numbers n on n.phone = m.ours join channels ch on ch.id = n.channel_id where w.ended_at is null and w.state = 'waiting' and m.status = 'Ringing' and m.provider_id is not null and w.moved_at < now() - interval '1 second' order by w.menu_id, w.block, w.since`) });
  for (const w of l) try { const ch = w.ch.id === c.id ? c : w.ch as Channel; await redirect(loginOf(ch), w.provider_id, hookUrl(ch.hook, 'line-wait', { m: w.message_id, v: w.menu_id, b: w.block })) } catch (e) { if (!(e instanceof TwilioError)) throw e }
});
