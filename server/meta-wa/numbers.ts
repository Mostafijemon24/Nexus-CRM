// What Meta knows about our WhatsApp account and its numbers, kept up to date here: every hour, by news from Meta, and when somebody presses refresh.
import { open, seal } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { notify, type Notice } from '../notify.ts';
import { channel, secret, type At, type Channel } from '../talk.ts';
import { waToken } from '../meta/base.ts';
import { appToken, every, graph, MetaError, SAID } from '../meta/graph.ts';

export const acc = (at: At) => ({ scope: 'account', ...at }) as const;
export type Num = { id: string; ext_id: string; phone: string; name: string; name_state: string | null; quality: string | null; tier: string | null; state: string | null; is_main: boolean; careful: boolean; label: string | null; biz_app: boolean; pin_enc: string | null };
/** One number as Meta describes it, in our words. */
export type Seen = { ext_id: string; phone: string; name: string; name_state: string | null; quality: string | null; tier: string | null; state: string | null; biz_app: boolean; on: boolean; dial: string | null };
const OLDER = 'id,display_phone_number,verified_name,quality_rating,status,name_status,code_verification_status', MORE = OLDER + ',platform_type,is_on_biz_app,whatsapp_business_manager_messaging_limit,country_dial_code';
export const seen = (x: any): Seen => ({ ext_id: String(x.id), phone: '+' + String(x.display_phone_number || '').replace(/\D/g, ''), name: String(x.verified_name || '').slice(0, 200), name_state: up(x.name_status), quality: up(x.quality_rating), tier: up(x.whatsapp_business_manager_messaging_limit), state: up(x.status), biz_app: !!x.is_on_biz_app, on: up(x.status) === 'CONNECTED' && (!x.platform_type || x.platform_type === 'CLOUD_API'), dial: x.country_dial_code ? String(x.country_dial_code) : null });
const up = (v: unknown) => v ? String(v).toUpperCase().slice(0, 60) : null;
/** An older kind of account may not know the newer fields. Then the plain ones are enough. */
export async function numbersOf(token: string, waba: string): Promise<Seen[]> { try { return (await every(token, `${waba}/phone_numbers?fields=${MORE}&limit=100`)).map(seen) } catch (e: any) { if (e.code !== 100) throw e; return (await every(token, `${waba}/phone_numbers?fields=${OLDER}&limit=100`)).map(seen) } }
export const infoOf = async (token: string, waba: string) => { const a = await graph(token, `${waba}?fields=id,name,country,account_review_status,business_verification_status`); return { name: String(a.name || 'WhatsApp').slice(0, 200), review: up(a.account_review_status), verified: up(a.business_verification_status), country: a.country || null } };

/** The Meta app that a connection runs with: typed in for this account, or the one of the agency or the platform. */
export async function appOf(q: Q, c: Channel): Promise<{ id: string; secret: string } | null> { const s = secret(c); if (s.app_secret) return { id: String(c.config.app_id), secret: s.app_secret }; const k = c.app ? await q.one('select id, client_id, secret_enc from app_keys where id = $1', [c.app]) : null; return k ? { id: k.client_id, secret: open(k.secret_enc, 'app:' + k.id) } : null }
export type Pass = { valid: boolean; app: string; user: string | null; until: number | null; scopes: string[]; wabas: string[] };
/** Who a token belongs to, what it may do, and when it ends. The end is the earlier of the two dates that Meta names; no date means it does not end. */
export async function passOf(app: { id: string; secret: string }, token: string): Promise<Pass> {
  const d = (await graph(appToken(app.id, app.secret), `debug_token?input_token=${encodeURIComponent(token)}`))?.data || {}, ends = [d.expires_at, d.data_access_expires_at].map(Number).filter(n => n > 0), g = (d.granular_scopes || []).filter((x: any) => /^whatsapp_business_(management|messaging)$/.test(x.scope));
  return { valid: !!d.is_valid, app: String(d.app_id || ''), user: d.user_id ? String(d.user_id) : null, until: ends.length ? Math.min(...ends) * 1000 : null, scopes: [...new Set<string>([...(d.scopes || []), ...g.map((x: any) => x.scope)])], wabas: [...new Set<string>(g.flatMap((x: any) => x.target_ids || []).map(String))] };
}

/* ---- What changed ---- */
export const QUALITY: Record<string, string> = { GREEN: 'High', YELLOW: 'Medium', RED: 'Low' }, RANK: Record<string, number> = { GREEN: 3, YELLOW: 2, RED: 1 };
const LIMIT = (t: string) => t.includes('UNLIMITED') ? Infinity : Number(t.replace(/^TIER_/, '').replace('K', '000').replace(/\D/g, '')) || 0;
export const limitWords = (t: string) => LIMIT(t) === Infinity ? 'no limit' : `${LIMIT(t).toLocaleString('en-US')} people in 24 hours`;
/** The limit comes as a word (TIER_2K), as a number, or as -1 for none. */
export const tierOf = (v: unknown) => { const s = String(v ?? ''); if (!s || s === 'null') return null; if (/^TIER_/i.test(s)) return /NOT_SET/i.test(s) ? null : s.toUpperCase(); const n = Number(s); return !Number.isFinite(n) || !n ? null : n < 0 ? 'TIER_UNLIMITED' : 'TIER_' + (n >= 1000 && n % 1000 === 0 ? n / 1000 + 'K' : n) };
export const GO = 'set-whatsapp', tellTeam = (q: Q, at: At, n: Omit<Notice, 'go'> & { go?: string }) => notify(q, at, { go: GO, ...n });
export const mark = (q: Q, at: At, m: { number?: string | null; kind: string; was?: string | null; now?: string | null; text?: string | null }) => q.all('insert into wa_marks (agency_id, account_id, number_id, kind, was, now, text) values ($1, $2, $3, $4, $5, $6, $7)', [at.agency, at.account, m.number || null, m.kind, m.was || null, m.now || null, m.text?.slice(0, 1000) || null]);
type Patch = Partial<Pick<Seen, 'name' | 'name_state' | 'quality' | 'tier' | 'state' | 'biz_app'>>;
/** Stores what is new about a number, keeps the change in the history and tells the team when it is bad or awaited. The first time nothing is told. n must be locked. */
export async function setNumber(q: Q, at: At, n: Num, p: Patch) {
  const f = <T>(k: keyof Patch) => (p[k] ?? n[k as keyof Num]) as T, low = (z: { quality: unknown; state: unknown }) => z.quality === 'RED' || ['FLAGGED', 'RESTRICTED'].includes(String(z.state)), who = n.label || n.phone;
  for (const k of ['quality', 'tier', 'state', 'name_state'] as const) {
    const now = p[k], was = n[k]; if (!now || now === was || (k === 'quality' && !RANK[now] && !was)) continue; await mark(q, at, { number: n.id, kind: k, was, now }); if (!was) continue;
    if (k === 'quality' && (RANK[now] || 9) < (RANK[was] || 4)) await tellTeam(q, at, { kind: 'wa_quality', title: 'The quality of a WhatsApp number fell', text: `${who}: ${QUALITY[now]}.${now === 'RED' && n.careful ? ' Campaigns and automations are held back until it is better.' : ''}`, go: GO + '/quality' });
    if (k === 'tier' && LIMIT(now) < LIMIT(was)) await tellTeam(q, at, { kind: 'wa_quality', title: 'The limit of a WhatsApp number was lowered', text: `${who}: ${limitWords(now)}`, go: GO + '/quality' });
    if (k === 'state' && ['FLAGGED', 'RESTRICTED', 'DISCONNECTED', 'BANNED'].includes(now)) await tellTeam(q, at, { kind: 'wa_quality', title: ({ FLAGGED: 'WhatsApp has flagged a number because of low quality', RESTRICTED: 'WhatsApp has restricted a number', DISCONNECTED: 'A WhatsApp number is not connected any more', BANNED: 'WhatsApp has blocked a number' } as any)[now], text: who, go: now === 'DISCONNECTED' ? GO : GO + '/quality' });
    if (k === 'name_state' && ['APPROVED', 'DECLINED', 'EXPIRED'].includes(now) && !(now === 'APPROVED' && was === 'AVAILABLE_WITHOUT_REVIEW')) await tellTeam(q, at, { kind: 'wa_account', title: now === 'APPROVED' ? 'WhatsApp approved the name of a number' : now === 'DECLINED' ? 'WhatsApp did not approve the name of a number' : 'The approval of a WhatsApp name has expired', text: `${f<string>('name')} (${who})` });
  }
  await q.all(`update wa_numbers set name = $2, name_state = $3, quality = $4, tier = $5, state = $6, biz_app = $7, checked_at = now(), low_at = case when $8 then coalesce(low_at, now()) end where id = $1`, [n.id, f('name'), f('name_state'), f('quality'), f('tier'), f('state'), f('biz_app'), low({ quality: f('quality'), state: f('state') })]);
}
export const numOf = (q: Q, by: { ext?: string; phone?: string }, lock = true) => q.one<Num>(`select * from wa_numbers where ${by.ext ? 'ext_id = $1' : `regexp_replace(phone, '\\D', '', 'g') = $1`} ${lock ? 'for update' : ''}`, [by.ext || String(by.phone || '').replace(/\D/g, '')]);
export const setState = (q: Q, id: string, s: object) => q.all(`update channels set state = coalesce(state, '{}') || $2::jsonb where id = $1`, [id, JSON.stringify(s)]);

/* ---- Looking again ---- */
const ENDED = SAID[190]!;
/** The sign-in is over. The team hears it once; the screen shows it until somebody connects again. */
export const dead = (at: At, id: string) => tx(acc(at), async q => { const c = await q.one<Channel>('select * from channels where id = $1 for update', [id]); if (!c) return; await q.all('update channels set error = $2, checked_at = now() where id = $1', [id, ENDED]); if (c.state?.dead) return; await setState(q, id, { dead: true }); await mark(q, at, { kind: 'account', now: 'TOKEN', text: ENDED }); await tellTeam(q, at, { kind: 'wa_account', title: 'The sign-in of WhatsApp at Meta has ended', text: 'No message goes out until it is connected again.' }) });
/** Meta answered, so a problem with the sign-in is over. Another problem stays until somebody looks. */
async function look(at: At, c: Channel, app: { id: string; secret: string } | null, all: boolean) {
  const token = secret(c).token as string; let pass: Pass | null = null;
  try { if (app) { pass = await passOf(app, token).catch(() => null); if (pass && !pass.valid) throw new MetaError(ENDED, { gone: true }) } const [info, nums] = await Promise.all([infoOf(token, c.config.waba), numbersOf(token, c.config.waba)]); return { info, nums, pass } }
  catch (e: any) { if (e.gone) await dead(at, c.id); else await tx(acc(at), q => q.all('update channels set checked_at = now() where id = $1', [c.id])); if (all || !e.known) throw e; return null }
}
/** all: somebody pressed refresh, so every old problem is taken away and comes back when it is still there. */
export async function refresh(at: At, all = false) {
  const x = await tx(acc(at), async q => { const c = await channel(q, 'whatsapp'); return c && { c, app: await appOf(q, c) } }); if (!x) return; const r = await look(at, x.c, x.app, all); if (!r) return;
  await tx(acc(at), async q => {
    const c = await q.one<Channel>('select * from channels where id = $1 for update', [x.c.id]); if (!c || c.secret_enc !== x.c.secret_enc) return; const s = c.state || {}, have = await q.all<Num>('select * from wa_numbers order by created_at for update'), until = r.pass ? r.pass.until : s.until || null;
    for (const n of have) await setNumber(q, at, n, r.nums.find(z => z.ext_id === n.ext_id) || { state: 'GONE' });
    if (r.info.review && s.review && r.info.review !== s.review) await reviewed(q, at, r.info.review);
    await q.all(`update channels set config = config || $2::jsonb, checked_at = now(), error = case when $3 or error = $4 then null else error end where id = $1`, [c.id, JSON.stringify({ name: r.info.name }), all || !!s.dead, ENDED]);
    await setState(q, c.id, { review: r.info.review, verified: r.info.verified, until, dead: false, more: r.nums.filter(z => !have.some(n => n.ext_id === z.ext_id)).map(z => ({ id: z.ext_id, phone: z.phone, name: z.name, state: z.state })), warned: await ending(q, at, until, s.warned) });
  });
}
export const reviewed = async (q: Q, at: At, to: string) => { await mark(q, at, { kind: 'account', now: 'REVIEW_' + to }); if (['APPROVED', 'REJECTED'].includes(to)) await tellTeam(q, at, { kind: 'wa_account', title: to === 'APPROVED' ? 'Meta approved your WhatsApp account' : 'Meta did not approve your WhatsApp account' }) };
/** Says 7 days and 1 day before the sign-in ends that somebody has to connect again. */
async function ending(q: Q, at: At, until: number | null, before?: string) {
  if (!until) return null; const left = (until - Date.now()) / 86400_000, step = left <= 1 ? 1 : left <= 7 ? 7 : 0, key = `${until}:${step}`; if (!step || left <= 0 || before === key || before === `${until}:1`) return before || null;
  await tellTeam(q, at, { kind: 'wa_account', title: step === 1 ? 'The sign-in of WhatsApp ends within a day' : 'The sign-in of WhatsApp ends within a week', text: 'Connect it again, so that messages keep going out.' }); return key;
}
/** Every hour. Meta does not tell all of this to the address of a single account, so it is asked for. */
export async function poll() {
  const l = await tx({ scope: 'system' }, q => q.all(`select agency_id, account_id from channels where kind = 'whatsapp' order by checked_at nulls first`)); let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (i < l.length) { const c = l[i++]!; await refresh({ agency: c.agency_id, account: c.account_id }).catch(e => console.error('WhatsApp:', e.message)) } }));
}

/* ---- Registering ---- */
export const pinSeal = (id: string, pin: string) => seal(pin, 'wa-pin:' + id), pinOpen = (n: Pick<Num, 'id' | 'pin_enc'>) => { try { return n.pin_enc ? open(n.pin_enc, 'wa-pin:' + n.id) : null } catch { return null } };
export const need = async (q: Q) => { const x = await waToken(q); return { ...x, waba: String(x.c.config.waba) } };
