// What stops messages and logins: pauses, limits, quiet hours, the warm-up of a domain, and blocked addresses. Used by the queue in talk.ts and by the login.
import type { FastifyRequest } from 'fastify';
import { tx, type Q } from '../db.ts';
import { fail, limit } from '../http.ts';
import { mail } from '../mail.ts';
import { notify } from '../notify.ts';

const SYS = { scope: 'system' } as const;
export type Limits = { sms_hour?: number; sms_day?: number; mail_hour?: number; mail_day?: number; wa_hour?: number; wa_day?: number; logins?: number; signups?: number; bounce?: number; optout?: number; ai_day?: number; auto?: boolean; words?: string[] };
export const limitsOf = async (q: Q): Promise<Limits> => (await q.one(`select value from settings where key = 'limits'`))?.value || {};
export const opt = async (q: Q, agency: string, key: string): Promise<any> => (await q.one('select value from agency_opts where agency_id = $1 and key = $2', [agency, key]))?.value || {};
/** Emails a day while a new domain gets known: first day, second day and so on. After that there is no limit. */
export const WARM = [50, 80, 120, 180, 270, 400, 600, 900, 1300, 2000, 3000, 4500, 7000, 10000];
export const warmDay = (from: string | Date | null) => { if (!from) return null; const n = Math.floor((Date.now() - +new Date(from)) / 86400_000); return n >= 0 && n < WARM.length ? { day: n + 1, max: WARM[n]!, of: WARM.length } : null };

/** Which messages have to wait right now. One key is an agency or an account with a channel, or an agency with the domain of the sender. */
export async function held(q: Q, bulk: boolean): Promise<string[]> {
  const no: string[] = []; for (const s of await q.all('select agency_id, account_id from send_stops where ended_at is null')) for (const c of ['SMS', 'Email', 'WhatsApp', 'Facebook', 'Instagram', 'TikTok']) no.push((s.account_id || s.agency_id) + c);
  const all = await limitsOf(q), own = await q.all('select agency_id, limits from agency_limits'), any = (l: any) => l.sms_hour || l.sms_day || l.mail_hour || l.mail_day || l.wa_hour || l.wa_day;
  if (any(all) || own.some(o => any(o.limits))) for (const a of await q.all(`select agency_id as id, (select count(*) from messages m where m.agency_id = d.agency_id and at > now() - interval '1 hour' and is_out and channel = 'SMS' and status in ('Sending', 'Sent', 'Delivered', 'Failed')) as sh, (select count(*) from messages m where m.agency_id = d.agency_id and at > now() - interval '1 day' and is_out and channel = 'SMS' and status in ('Sending', 'Sent', 'Delivered', 'Failed')) as sd,
    (select count(*) from messages m where m.agency_id = d.agency_id and at > now() - interval '1 hour' and is_out and channel = 'Email' and status in ('Sending', 'Sent', 'Delivered', 'Failed')) as mh, (select count(*) from messages m where m.agency_id = d.agency_id and at > now() - interval '1 day' and is_out and channel = 'Email' and status in ('Sending', 'Sent', 'Delivered', 'Failed')) as md,
    (select count(*) from messages m where m.agency_id = d.agency_id and at > now() - interval '1 hour' and is_out and channel = 'WhatsApp' and auto is distinct from 'WhatsApp Business app' and status in ('Sending', 'Sent', 'Delivered', 'Failed')) as wh, (select count(*) from messages m where m.agency_id = d.agency_id and at > now() - interval '1 day' and is_out and channel = 'WhatsApp' and auto is distinct from 'WhatsApp Business app' and status in ('Sending', 'Sent', 'Delivered', 'Failed')) as wd from (select distinct agency_id from messages where status in ('Scheduled', 'Waiting') and send_at <= now()) d`)) {
    const l = { ...all, ...own.find(o => o.agency_id === a.id)?.limits } as Limits; if ((l.sms_hour && a.sh >= l.sms_hour) || (l.sms_day && a.sd >= l.sms_day)) no.push(a.id + 'SMS'); if ((l.mail_hour && a.mh >= l.mail_hour) || (l.mail_day && a.md >= l.mail_day)) no.push(a.id + 'Email'); if ((l.wa_hour && a.wh >= l.wa_hour) || (l.wa_day && a.wd >= l.wa_day)) no.push(a.id + 'WhatsApp');
  }
  for (const d of await q.all(`select d.agency_id, d.domain, d.warm_from, (select count(*) from messages m where m.agency_id = d.agency_id and at >= date_trunc('day', now()) and is_out and channel = 'Email' and split_part(ours, '@', 2) = d.domain and status in ('Sending', 'Sent', 'Delivered', 'Failed')) as n from mail_domains d where warm_from > current_date - 30`)) { const w = warmDay(d.warm_from); if (w && d.n >= w.max) no.push(`${d.agency_id}@${d.domain}`) }
  if (bulk) for (const a of await q.all(`select a.id from agency_opts o join accounts a on a.agency_id = o.agency_id where o.key = 'phone' and o.value->>'from' is not null and not ((now() at time zone a.timezone)::time between (o.value->>'from')::time and (o.value->>'to')::time)`)) no.push(a.id + 'SMS', a.id + 'WhatsApp');
  return no;
}
/** Why this one message may not go out, or null. Works in the scope of the account. */
export async function refuse(q: Q, m: { agency_id: string; channel: string; theirs: string }): Promise<string | null> {
  if ((await q.one('select is_blocked($1, $2) as x', [m.channel === 'Email' ? 'Email' : 'Phone', m.theirs || '']))?.x) return 'This address is blocked on this server';
  if (m.channel !== 'SMS') return null; const c: string[] = (await opt(q, m.agency_id, 'phone')).countries || []; return c.length && !c.some(x => m.theirs.startsWith('+' + x)) ? 'Your agency has not allowed texts to this country' : null;
}
/** Calls stop too when an account is paused. */
export const stopped = async (q: Q, account: string): Promise<string | null> => { const s = await q.one('select reason from send_stops s join accounts a on a.agency_id = s.agency_id where a.id = $1 and ended_at is null and (s.account_id is null or s.account_id = a.id) limit 1', [account]); return s ? `Messages and calls are paused: ${s.reason}` : null };

/** At the login and the sign-up. */
export async function gate(r: FastifyRequest, what: 'login' | 'signup', address: string) {
  const l = await tx({ scope: 'auth' }, async q => { if ((await q.one(`select is_blocked('IP address', $1) or is_blocked('Email', $2) as x`, [r.ip, address]))?.x) fail(403, 'Access from here is blocked. Ask the owner of the system.'); return await limitsOf(q) });
  if (what === 'login' && l.logins) await limit('login-set:' + r.ip, l.logins, 15); if (what === 'signup' && l.signups) await limit('signup-all', l.signups, 60);
}

/** Pauses an account or a whole agency and tells its admins. Works in system scope. Returns false when it is paused already. */
export async function pause(q: Q, o: { agency: string; account: string | null; reason: string; who: string; platform: boolean }) {
  const s = await q.one(`insert into send_stops (agency_id, account_id, reason, who, by_platform) values ($1, $2, $3, $4, $5) on conflict do nothing returning id`, [o.agency, o.account, o.reason, o.who, o.platform]); if (!s) return false;
  for (const a of await q.all('select id from accounts where agency_id = $1 and ($2::uuid is null or id = $2)', [o.agency, o.account])) await notify(q, { agency: o.agency, account: a.id }, { kind: 'paused', title: 'Messages and calls are paused', text: o.reason, go: 'inbox' }); return true;
}
export const bossesOf = async (q: Q, agency: string) => (await q.all(`select distinct u.email from memberships m join users u on u.id = m.user_id where m.agency_id = $1 and m.account_id is null and m.role in ('owner', 'admin')`, [agency])).map(x => x.email as string);
export const ownersOf = async (q: Q) => (await q.all('select email from users where is_platform')).map(x => x.email as string);

export type Signal = { signal: string; value: number; limit: number; unit: '%' | '$' | ''; bad: boolean };
/** A share counts only when there were at least 50 messages, so that one unlucky email is no alarm. */
export function signalsOf(x: any, l: Limits): Signal[] {
  const pct = (a: number, b: number) => b ? Math.round(a / b * 1000) / 10 : 0, o = l.optout ?? 3, b = l.bounce ?? 5, out: Signal[] = [];
  if (x.sms) out.push({ signal: 'SMS opt-out rate', value: pct(x.stops, x.sms), limit: o, unit: '%', bad: x.sms >= 50 && pct(x.stops, x.sms) > o }, { signal: 'Texts that failed', value: pct(x.sms_failed, x.sms), limit: 15, unit: '%', bad: x.sms >= 50 && pct(x.sms_failed, x.sms) > 15 });
  if (x.wa) out.push({ signal: 'WhatsApp opt-out rate', value: pct(x.wa_stops, x.wa), limit: o, unit: '%', bad: x.wa >= 50 && pct(x.wa_stops, x.wa) > o }, { signal: 'WhatsApp messages that failed', value: pct(x.wa_failed, x.wa), limit: 15, unit: '%', bad: x.wa >= 50 && pct(x.wa_failed, x.wa) > 15 });
  if (x.mails) out.push({ signal: 'Email bounce rate', value: pct(x.bounced, x.mails), limit: b, unit: '%', bad: x.mails >= 50 && pct(x.bounced, x.mails) > b });
  if (l.words?.length && x.worded) out.push({ signal: 'Messages with a listed word', value: x.worded, limit: 10, unit: '', bad: x.worded >= 10 });
  if (Number(x.ai) && l.ai_day) out.push({ signal: 'AI spend today', value: Number(x.ai), limit: l.ai_day, unit: '$', bad: Number(x.ai) > l.ai_day }); return out;
}
/** Looks at all accounts and pauses what is over a limit, when that is turned on. What a person let go again stays free for a week. */
export async function watch() {
  const news: { to: string[]; subject: string; text: string }[] = [];
  await tx(SYS, async q => {
    const l = await limitsOf(q), own = new Map((await q.all(`select agency_id, value from agency_opts where key = 'email'`)).map(x => [x.agency_id, x.value])); if (!l.auto && ![...own.values()].some(v => v.stop)) return;
    for (const x of await q.all('select s.*, a.name from sending_signals(null, 7, $1) s join accounts a on a.id = s.account_id where s.sms >= 50 or s.wa >= 50 or s.mails >= 50 or s.ai > 0', [(l.words || []).map(w => w.toLowerCase())])) {
      const o = own.get(x.agency_id), mine = o?.stop && x.mails >= 50 && x.bounced / x.mails * 100 > Number(o.bounce || 5), hit = l.auto ? signalsOf(x, l).find(s => s.bad) : undefined; if (!hit && !mine) continue;
      if (await q.one(`select 1 from send_stops where account_id = $1 and (ended_at is null or ended_at > now() - interval '7 days')`, [x.account_id])) continue;
      const reason = hit ? `${hit.signal} is over the limit` : 'Email bounce rate is over the limit'; if (await pause(q, { agency: x.agency_id, account: x.account_id, reason, who: 'System', platform: !!hit })) news.push({ to: [...await bossesOf(q, x.agency_id), ...hit ? await ownersOf(q) : []], subject: `Sending is paused: ${x.name}`, text: `${x.name}: ${reason}.\n\nMessages wait and nothing is lost. Look at the list of people first, then let it go again.` });
    }
  });
  for (const n of news) for (const to of new Set(n.to)) await mail(to, n.subject, n.text);
}
