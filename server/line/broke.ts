// Calls that the agency pays for, while they run: when the wallet of the client is empty, the call ends with a spoken sentence.
import { homeOf } from '../fill.ts';
import { tx } from '../db.ts';
import { loginOf } from '../routes/channels.ts';
import { phoneOf } from '../talk.ts';
import { el, say, TwilioError } from '../twilio.ts';
import { t } from '../words.ts';
import { hangup, instruct } from './phone.ts';
import { conf } from './settings.ts';

let last = 0;
/** Once a minute. A wallet that fills itself up with a card is left alone as long as the card works: the running calls count for that, too. */
export async function brokeCalls(now = false) {
  if (!now && Date.now() - last < 55_000) return; last = Date.now();
  const l = await tx({ scope: 'system' }, q => q.all(`with x as materialized (select distinct m.account_id from messages m join resell r on r.agency_id = m.agency_id and r.is_on and r.stop_empty where m.channel = 'Call' and m.status in ('Ringing', 'In progress') and m.at > now() - interval '6 hours')
    select m.*, l.cust, l.person from x join messages m on m.account_id = x.account_id and m.channel = 'Call' and (m.status = 'In progress' or m.status = 'Ringing' and not m.is_out) and m.at > now() - interval '6 hours' left join line_calls l on l.message_id = m.id left join wallets w on w.account_id = m.account_id
    where wallet_left(m.account_id) <= 0 and not (coalesce((w.auto->>'on')::boolean, false) and w.auto->>'pm' is not null and not w.auto ? 'error') and not exists (select 1 from wa_calls c where c.message_id = m.id) limit 200`));
  for (const m of l) try {
    const at = { agency: m.agency_id, account: m.account_id }, leg: string | null = m.cust || m.is_out && m.leg_id || m.provider_id; if (!leg) continue;
    const x = await tx({ scope: 'account', ...at }, async q => { const c = await phoneOf(q, m); if (!c || c.config.payer !== 'agency') return null; const s = await conf(q); return { c, s, lang: (await homeOf(q, at)).lang, again: !!m.extra?.broke } }); if (!x) continue;
    // The sentence comes once. A call that still runs a minute later is cut off, and so is one at a company that cannot speak into a running call.
    if (x.again) await hangup(loginOf(x.c), leg);
    else { const lang = x.s.lang.split('-')[0] === x.lang ? x.s.lang : x.lang === 'en' ? 'en-US' : x.lang; try { await instruct(loginOf(x.c), leg, say(t(lang.split('-')[0]!, 'We are sorry, this call has to end now. Please contact us again later.'), lang), el('Hangup')) } catch (e) { if (!(e instanceof TwilioError) || e.again) throw e; await hangup(loginOf(x.c), leg) } }
    await tx({ scope: 'account', ...at }, q => q.all(`update messages set extra = coalesce(extra, '{}') || '{"broke": true}', note = coalesce(note, 'This call was ended because the wallet is empty') where id = $1`, [m.id]));
  } catch (e) { console.error('call without money:', (e as Error).message) }
}
