// A number that also runs in the WhatsApp Business app brings its chats of the last 180 days along. Meta sends them in pieces after we ask for them once.
// They are stored as what they are, old: nobody is told, no automation starts, nothing becomes unread, and the 24 hours for free messages do not begin.
import { tx, type Q } from '../db.ts';
import { graph } from '../meta/graph.ts';
import { whoWrote } from '../meta/base.ts';
import type { News } from '../meta/in.ts';
import { addFiles, clean, type At, type NewFile } from '../talk.ts';

type Piece = { to: string; what: string; ours: string; body: any };
const HOW = 'WhatsApp Business app', part = <T>(l: T[], n: number) => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, i * n + n)), digits = (v: unknown) => String(v || '').replace(/\D/g, ''), plus = (v: unknown) => digits(v) ? '+' + digits(v) : null;

/** Asks Meta for the address book and the chats. Works once for each time the number was connected. */
export async function askOld(at: At, token: string, number: string) {
  const S = { scope: 'account', ...at } as const, ids: Record<string, string> = {}; let error: string | null = null;
  // The row stands before we ask, because the first chats may come at once.
  await tx(S, q => q.all(`insert into wa_old (agency_id, account_id, number) values ($1, $2, $3) on conflict (account_id, number) do update set state = 'Asked', progress = 0, error = null, requests = '{}', asked_at = now(), updated_at = now()`, [at.agency, at.account, number]));
  for (const k of ['smb_app_state_sync', 'history']) try { ids[k] = String((await graph(token, `${number}/smb_app_data`, { json: { messaging_product: 'whatsapp', sync_type: k } }))?.request_id || '') } catch (e: any) { if (!e.known) throw e; if (k === 'history') error = e.message }
  await tx(S, q => q.all(`update wa_old set requests = $2, error = $3, state = case when $3::text is not null and state = 'Asked' then 'Failed' else state end where number = $1`, [number, ids, error])); return error;
}

/** Cuts what came into pieces of a size that is quick to store. */
export function oldPieces(field: string, v: any, to: string): Piece[] {
  const l: Piece[] = [], ours = String(v.metadata?.phone_number_id || ''), me = digits(v.metadata?.display_phone_number);
  if (field === 'smb_app_state_sync') { for (const x of part((v.state_sync || []).filter((x: any) => x.type === 'contact'), 200)) l.push({ to, what: 'wa_book', ours, body: { list: x.map((c: any) => ({ who: [c.contact?.user_id, plus(c.contact?.phone_number)].filter(Boolean), name: c.contact?.full_name || c.contact?.first_name || '', gone: c.action === 'remove' })) } }); return l }
  for (const h of v.history || []) {
    if (h.errors?.length) { l.push({ to, what: 'wa_old', ours, body: { error: { code: h.errors[0].code, text: h.errors[0].error_data?.details || h.errors[0].message || h.errors[0].title || '' } } }); continue }
    for (const t of h.threads || []) for (const m of part(t.messages || [], 200)) l.push({ to, what: 'wa_old', ours, body: { me, phone: t.context?.wa_id || t.id || null, user: t.context?.user_id || null, username: t.context?.username || null, list: m } });
    l.push({ to, what: 'wa_old', ours, body: { progress: Number(h.metadata?.progress) || 0 } });
  }
  // The files of the last 14 days come later, each as a message of its own.
  for (const [k, out] of [['messages', false], ['message_echoes', true]] as const) for (const m of v[k] || []) l.push({ to, what: 'wa_oldfile', ours, body: { m, out: out || (!!me && digits(m.from) === me) } });
  return l;
}

const STATUS: Record<string, string> = { DELIVERED: 'Delivered', READ: 'Delivered', PLAYED: 'Delivered', SENT: 'Sent', PENDING: 'Sent', ERROR: 'Failed' }, when = (v: unknown) => { const n = Number(v); return n > 0 ? new Date(Math.min(n * 1000, Date.now())) : new Date() };
const quiet = (q: Q) => q.all(`select set_config('app.quiet', 'on', true)`), nameOf = async (q: Q, ours: string, who: (string | null)[]) => (await q.one('select name from wa_book where number = $1 and who = any($2) limit 1', [ours, who.filter(Boolean)]))?.name as string | undefined;
const HOLD = 'A picture or file, only in the WhatsApp Business app';
type Words = (m: any) => { text: string; extra: any };
const store = (q: Q, at: At, m: { contact: string; ours: string; theirs: string; out: boolean; status: string; body: string; extra: any; id: string; at: Date }) => q.one('insert into messages (agency_id, account_id, contact_id, channel, is_out, status, body, ours, theirs, provider_id, auto, extra, at, send_at, error, opened_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13, $14, $15) on conflict (account_id, provider_id) where provider_id is not null do nothing returning id', [at.agency, at.account, m.contact, 'WhatsApp', m.out, m.out ? STATUS[m.status] || 'Sent' : 'Received', clean(m.body, 100000), m.ours, m.theirs, m.id.slice(0, 900), m.out ? HOW : null, m.extra, m.at, m.out && m.status === 'ERROR' ? 'WhatsApp did not deliver this message' : null, m.out && ['READ', 'PLAYED'].includes(m.status) ? m.at : null]);
/** The conversation stands in the list where its newest message belongs. A newer one that is here already stays on top. */
const place = (q: Q, at: At, contact: string, m: { text: string; out: boolean; at: Date }) => q.all(`insert into conversations (agency_id, account_id, contact_id, channel, last_text, last_out, last_at, unread) values ($1, $2, $3, 'WhatsApp', $4, $5, $6, 0) on conflict (contact_id) do update set channel = excluded.channel, last_text = excluded.last_text, last_out = excluded.last_out, last_at = excluded.last_at where conversations.last_at < excluded.last_at`, [at.agency, at.account, contact, clean(m.text, 200).replace(/\s+/g, ' ').trim(), m.out, m.at]);

export async function oldNews(q: Q, at: At, n: News, words: Words) {
  const b = n.body, set = (s: string, v: unknown[]) => q.all(`insert into wa_old (agency_id, account_id, number) values ($1, $2, $3) on conflict (account_id, number) do nothing`, [at.agency, at.account, n.ours]).then(() => q.all(`update wa_old set ${s}, updated_at = now() where number = $1`, [n.ours, ...v]));
  // 2593109: the business did not agree in its app to share the chats.
  if (b.error) return set('state = $2, error = $3', b.error.code === 2593109 ? ['Declined', null] : ['Failed', String(b.error.text).slice(0, 300)]);
  if (b.progress !== undefined) return set(`progress = greatest(progress, $2), state = case when state = 'Declined' then state when $2 >= 100 or progress >= 100 then 'Done' else 'Running' end`, [Math.max(0, Math.min(100, Math.round(b.progress)))]);
  const phone = plus(b.phone), theirs = b.user || phone; if (!theirs) return; await quiet(q);
  const p = await whoWrote(q, at, 'WhatsApp', { ours: n.ours, theirs, phone, username: b.username, name: await nameOf(q, n.ours, [b.user, phone]), source: HOW }); let count = 0, last: { text: string; out: boolean; at: Date } | null = null;
  for (const m of b.list) {
    const t = String(m.type || ''); if (!m.id || ['system', 'edit', 'revoke'].includes(t)) continue; if (t === 'reaction') { await q.all(`update messages set extra = coalesce(extra, '{}') || jsonb_build_object('heart', $2::text) where provider_id = $1 and $2 <> ''`, [String(m.reaction?.message_id || ''), String(m.reaction?.emoji || '')]); continue }
    const hold = t === 'media_placeholder', w = hold ? { text: '', extra: { hold: true } } : words(m), out = !!b.me && digits(m.from) === b.me, d = when(m.timestamp); delete w.extra.ad; // an old click on an ad is not counted again
    if (await store(q, at, { contact: p.contact, ours: n.ours, theirs, out, status: String(m.history_context?.status || ''), body: w.text, extra: { ...w.extra, old: true }, id: String(m.id), at: d })) count++; if (!last || d >= last.at) last = { text: w.text || HOLD, out, at: d };
  }
  if (last) await place(q, at, p.contact, last); await set(`messages = messages + $2, people = people + $3, state = case when state = 'Asked' then 'Running' else state end`, [count, p.fresh ? 1 : 0]);
}
/** A file that belongs to one of those messages. It can also come before its message. */
export async function oldFile(q: Q, at: At, n: News, g: { files: NewFile[]; lost: string[] }, words: Words) {
  const { m, out } = n.body, w = words(m), had = await q.one('select id, contact_id, extra from messages where provider_id = $1 for update', [String(m.id)]); await quiet(q);
  if (had) { if (!had.extra?.hold) return; await q.all(`update messages set body = $2, extra = case when $3 then extra - 'hold' else extra end where id = $1`, [had.id, w.text, g.files.length > 0]); await addFiles(q, at, had.id, g.files); if (g.files.length) await q.all('update conversations set last_text = $2 where contact_id = $1 and last_text = $3', [had.contact_id, clean(w.text || g.files[0]!.name, 200), HOLD]); return }
  const user = out ? m.to_user_id : m.from_user_id, phone = plus(out ? m.to : m.from), theirs = user || phone; if (!theirs) return; const p = await whoWrote(q, at, 'WhatsApp', { ours: n.ours, theirs, phone, name: await nameOf(q, n.ours, [user, phone]), source: HOW }), d = when(m.timestamp);
  const id = (await store(q, at, { contact: p.contact, ours: n.ours, theirs, out, status: 'SENT', body: w.text, extra: { old: true, ...(g.files.length ? {} : { hold: true }) }, id: String(m.id), at: d }))?.id; if (!id) return; await addFiles(q, at, id, g.files); await place(q, at, p.contact, { text: w.text || g.files[0]?.name || HOLD, out, at: d });
}
/** Names from the address book of the app: kept for the chats, and given to people who only have a number so far. */
export async function book(q: Q, at: At, n: News) {
  await quiet(q); for (const c of n.body.list as { who: string[]; name: string; gone: boolean }[]) {
    const name = clean(c.name, 160).trim(); if (c.gone) { await q.all('delete from wa_book where number = $1 and who = any($2)', [n.ours, c.who]); continue } if (!name) continue;
    for (const w of c.who) await q.all('insert into wa_book (agency_id, account_id, number, who, name) values ($1, $2, $3, $4, $5) on conflict (account_id, number, who) do update set name = excluded.name, updated_at = now()', [at.agency, at.account, n.ours, w, name]);
    await q.all(`update contacts k set name = $3, updated_at = now() from net_people p where p.contact_id = k.id and p.channel = 'WhatsApp' and p.ours = $1 and (p.theirs = any($2) or p.phone = any($2)) and (k.name = k.phone or k.name = 'WhatsApp ' || right(p.theirs, 4))`, [n.ours, c.who, name]);
  }
}
