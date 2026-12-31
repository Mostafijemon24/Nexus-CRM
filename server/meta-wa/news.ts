// What Meta tells about the account and its numbers: quality, limits, names, reviews, blocks. The fields and words are those of the webhook reference of WhatsApp.
import type { Q } from '../db.ts';
import type { At, Channel } from '../talk.ts';
import type { News } from '../meta/in.ts';
import { GO, mark, numOf, reviewed, setNumber, setState, tellTeam, tierOf } from './numbers.ts';

const cut = (v: unknown, n = 300) => String(v || '').slice(0, n), chan = (q: Q, n: News) => q.one<Channel>('select * from channels where id = $1 for update', [n.channel_id]);
const words = (s: unknown) => { const t = cut(s, 80).replace(/_/g, ' ').toLowerCase(); return t && t[0]!.toUpperCase() + t.slice(1) };
const bad = (q: Q, at: At, title: string, text = '', go = GO) => tellTeam(q, at, { kind: 'wa_account', title, text, go });
/** What Meta calls a restriction, in plain words. */
const LESS: Record<string, string> = { RESTRICTED_ADD_PHONE_NUMBER_ACTION: 'No more numbers can be added', RESTRICTED_BIZ_INITIATED_MESSAGING: 'Templates cannot be sent', RESTRICTED_CUSTOMER_INITIATED_MESSAGING: 'People who write cannot be answered', RESTRICTED_BUSINESS_INITIATED_CALLING: 'You cannot call people', RESTRICTED_USER_INITIATED_CALLING: 'People cannot call you' };
const allTiers = async (q: Q, at: At, v: unknown) => { const tier = tierOf(v); if (tier) for (const x of await q.all('select ext_id from wa_numbers')) await setNumber(q, at, (await numOf(q, { ext: x.ext_id }))!, { tier }) };

type Do = (q: Q, at: At, n: News, v: any) => Promise<unknown>;
export const ACCOUNT: Record<string, Do> = {
  async phone_number_quality_update(q, at, _n, v) {
    // The limit belongs to the whole business. A number that was flagged says so in its event.
    const x = await numOf(q, { phone: v.display_phone_number }), state = v.event === 'FLAGGED' ? 'FLAGGED' : v.event === 'UNFLAGGED' ? 'CONNECTED' : null; if (x && state) await setNumber(q, at, x, { state });
    if (v.event !== 'THROUGHPUT_UPGRADE' && v.event !== 'ONBOARDING') await allTiers(q, at, v.max_daily_conversations_per_business ?? v.current_limit); else if (v.max_daily_conversations_per_business != null) await allTiers(q, at, v.max_daily_conversations_per_business);
  },
  async business_capability_update(q, at, _n, v) { await allTiers(q, at, v.max_daily_conversations_per_business ?? v.max_daily_conversation_per_phone) },
  async phone_number_name_update(q, at, _n, v) {
    const x = await numOf(q, { phone: v.display_phone_number }), s = ({ APPROVED: 'APPROVED', REJECTED: 'DECLINED', PENDING: 'PENDING_REVIEW', DEFERRED: 'PENDING_REVIEW' } as Record<string, string>)[String(v.decision)]; if (!x || !s) return;
    await setNumber(q, at, x, { name_state: s, ...(s === 'APPROVED' && v.requested_verified_name ? { name: cut(v.requested_verified_name, 200) } : {}) }); if (s === 'DECLINED' && v.rejection_reason && v.rejection_reason !== 'NONE') await mark(q, at, { number: x.id, kind: 'account', now: 'NAME_REASON', text: words(String(v.rejection_reason).replace(/^NAME_/, '')) });
  },
  async account_review_update(q, at, n, v) { const s = String(v.decision || '').toUpperCase(), c = await chan(q, n); if (!s || !c || c.state?.review === s) return; await setState(q, c.id, { review: s }); await reviewed(q, at, s) },
  async account_alerts(q, at, _n, v) { const a = v.alert_info || v, text = cut(a.alert_description || words(a.alert_type), 600); if (!text) return; await mark(q, at, { kind: 'account', now: cut(a.alert_type, 80) || 'ALERT', text }); await bad(q, at, String(a.alert_severity).toUpperCase() === 'INFORMATIONAL' ? 'News from WhatsApp about your account' : 'WhatsApp has a warning about your account', text) },
  async security(q, at, _n, v) {
    const x = await numOf(q, { phone: v.display_phone_number }), t = ({ PIN_CHANGED: 'The PIN of a WhatsApp number was changed at Meta', PIN_RESET_REQUEST: 'Somebody asked Meta to turn off the PIN of a WhatsApp number', PIN_REQUEST_SUCCESS: 'The PIN of a WhatsApp number was turned off at Meta' } as Record<string, string>)[String(v.event)]; if (!x || !t) return;
    // The PIN that is kept here is no longer the right one.
    if (v.event !== 'PIN_RESET_REQUEST') await q.all('update wa_numbers set pin_enc = null where id = $1', [x.id]); await mark(q, at, { number: x.id, kind: 'account', now: String(v.event), text: t }); await bad(q, at, t, x.label || x.phone);
  },
  async account_update(q, at, n, v) {
    const e = String(v.event || '').toUpperCase(), c = await chan(q, n); if (!c || !e) return; const x = v.phone_number ? await numOf(q, { phone: v.phone_number }) : null, note = (text: string) => mark(q, at, { number: x?.id, kind: 'account', now: e, text }), stop = async (title: string, text = '') => { await note([title, text].filter(Boolean).join('. ')); await q.all('update channels set error = $2 where id = $1', [c.id, title]); await bad(q, at, title, text) };
    if (e === 'DISABLED_UPDATE') { const b = String(v.ban_info?.waba_ban_state || '').toUpperCase(), day = v.ban_info?.waba_ban_date ? String(v.ban_info.waba_ban_date).slice(0, 60) : ''; await setState(q, c.id, { ban: b === 'REINSTATE' ? null : b });
      if (b === 'REINSTATE') { await q.all('update channels set error = null where id = $1', [c.id]); await note('Meta has opened your WhatsApp account again'); return await bad(q, at, 'Meta has opened your WhatsApp account again') } if (b === 'SCHEDULE_FOR_DISABLE') { const t = 'Meta will block your WhatsApp account soon'; await note(`${t}. ${day}`); return await bad(q, at, t, day) } return await stop('Meta has blocked your WhatsApp account', day) }
    if (e === 'ACCOUNT_RESTRICTION') { const l = (v.restriction_info || []).map((r: any) => (LESS[r.restriction_type] || words(r.restriction_type)) + (Number(r.expiration) ? ` (until ${new Date(Number(r.expiration) * 1000).toISOString().slice(0, 10)})` : '')).join('. '); await setState(q, c.id, { limits: (v.restriction_info || []).slice(0, 10).map((r: any) => ({ text: LESS[r.restriction_type] || words(r.restriction_type), until: Number(r.expiration) ? Number(r.expiration) * 1000 : null })) }); await note('WhatsApp has restricted your account. ' + l); return await bad(q, at, 'WhatsApp has restricted your account', l, GO + '/quality') }
    if (e === 'ACCOUNT_VIOLATION') { const t = words(v.violation_info?.violation_type); await note('WhatsApp says that a rule was broken. ' + t); return await bad(q, at, 'WhatsApp says that a rule was broken', t, GO + '/quality') }
    if (e === 'ACCOUNT_DELETED') return await stop('The WhatsApp account was deleted at Meta');
    if (['PARTNER_REMOVED', 'PARTNER_APP_UNINSTALLED', 'ACCOUNT_OFFBOARDED'].includes(e)) { const other = v.waba_info?.partner_app_id || v.partner_app_id; if (e === 'PARTNER_APP_UNINSTALLED' && other && String(other) !== String(c.config.app_id)) return await note('Another app was taken off your WhatsApp account'); if (x) await setNumber(q, at, x, { state: 'DISCONNECTED' }); return await stop('WhatsApp was disconnected at Meta', words(v.disconnection_info?.reason)) }
    if (e === 'ACCOUNT_RECONNECTED') { await q.all('update channels set error = null where id = $1', [c.id]); await note('WhatsApp is connected again'); return }
    await note(words(e));
  },
};
