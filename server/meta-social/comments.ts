// Comments under posts, Reels and ads: storing them, rules, answers in public and in private, and asking Meta for what we missed.
import type { FastifyInstance } from 'fastify';
import { ready } from '../ai/client.ts';
import { business, reply } from '../ai/make.ts';
import { crud, j } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { merge, values } from '../fill.ts';
import { account, audit, fail, id, isId, limit, maybe, oneOf, text } from '../http.ts';
import { notify } from '../notify.ts';
import { out } from '../out.ts';
import { FITS } from '../registry.ts';
import { PEOPLE } from '../routes/deals.ts';
import { channel, clean, secret, type At } from '../talk.ts';
import { pageToken, whoWrote, type Net } from '../meta/base.ts';
import { every, graph, MetaError } from '../meta/graph.ts';
import { MAXLEN, queueNet } from '../meta/out.ts';
import { here, inside, pagesOf, SYS, uses, type Page } from './desk.ts';

type FI = 'Facebook' | 'Instagram';
export type Seen = { net: FI; ours: string; ext: string; post: string; parent: string | null; from: string | null; name: string; text: string; url: string | null; ad: string | null; ad_name?: string | null; at: Date; pic?: boolean; live?: boolean; own?: boolean; hidden?: boolean; liked?: boolean };
type Post = { ext: string; text: string; pic: string | null; url: string | null; at: Date | null; ad?: string | null; ad_name?: string | null };
const str = (v: unknown) => v === undefined || v === null || v === '' ? null : String(v), time = (v: unknown) => { const n = Number(v), d = n > 0 ? new Date(n > 1e11 ? n : n * 1000) : new Date(String(v || '')); return isNaN(+d) || +d > Date.now() ? new Date() : d }, web = (v: unknown) => /^https:\/\//.test(String(v || '')) ? String(v).slice(0, 2000) : null;
const DAYS = (n: number) => n * 86400_000;

/* ---- What Meta sends, in one shape ---- */
/** The news about one comment. ours: the page or the Instagram account it is for. */
export function readNews(ours: string, b: any, at: Date): Seen | null {
  if (b.net === 'Instagram') { const ext = str(b.id || b.comment_id); if (!ext) return null; return { net: 'Instagram', ours, ext, post: String(b.media?.id || ''), parent: str(b.parent_id), from: str(b.from?.id), name: b.from?.username ? '@' + b.from.username : '', text: clean(b.text, 10_000), url: null, ad: str(b.media?.ad_id), ad_name: str(b.media?.ad_title), at, live: b.media?.media_product_type === 'LIVE', own: String(b.from?.id) === ours || !!b.from?.self_ig_scoped_id && String(b.from.self_ig_scoped_id) === ours } }
  const ext = str(b.comment_id), post = String(b.post_id || ''); if (!ext) return null; const up = str(b.parent_id); return { net: 'Facebook', ours, ext, post, parent: up && up !== post ? up : null, from: str(b.from?.id), name: clean(b.from?.name, 160), text: clean(b.message, 10_000), url: web(b.post?.permalink_url), ad: b.post?.is_published === false || b.post?.promotion_status === 'ineligible' && b.post?.is_published === false ? 'ad' : null, at: b.created_time ? time(b.created_time) : at, pic: !!(b.photo || b.video), own: String(b.from?.id) === ours };
}
const FBC = 'id,message,from,created_time,parent{id},is_hidden,user_likes,attachment', IGC = 'id,text,timestamp,username,from,parent_id,hidden', FBP = 'id,message,created_time,full_picture,permalink_url,is_published', IGM = 'id,caption,media_url,thumbnail_url,permalink,timestamp';
const fromFb = (ours: string, post: string, x: any): Seen => ({ net: 'Facebook', ours, ext: String(x.id), post, parent: str(x.parent?.id), from: str(x.from?.id), name: clean(x.from?.name, 160), text: clean(x.message, 10_000), url: null, ad: null, at: time(x.created_time), pic: !!x.attachment, own: String(x.from?.id) === ours, hidden: !!x.is_hidden, liked: !!x.user_likes });
const fromIg = (ours: string, name: string | null, post: string, x: any, parent: string | null = null): Seen => ({ net: 'Instagram', ours, ext: String(x.id), post, parent: parent || str(x.parent_id), from: str(x.from?.id), name: x.username || x.from?.username ? '@' + (x.username || x.from.username) : '', text: clean(x.text, 10_000), url: null, ad: null, at: time(x.timestamp), own: String(x.from?.id) === ours || !!name && (x.username || x.from?.username) === name, hidden: !!x.hidden });
const fbPost = (x: any): Post => ({ ext: String(x.id), text: clean(x.message, 5000), pic: web(x.full_picture), url: web(x.permalink_url), at: x.created_time ? time(x.created_time) : null, ad: x.is_published === false ? 'ad' : null }), igPost = (x: any): Post => ({ ext: String(x.id), text: clean(x.caption, 5000), pic: web(x.thumbnail_url || x.media_url), url: web(x.permalink), at: x.timestamp ? time(x.timestamp) : null });
const getPost = (token: string, net: FI, ext: string) => graph(token, `${ext}?fields=${net === 'Facebook' ? FBP : IGM}`).then(x => (net === 'Facebook' ? fbPost : igPost)(x), () => null);
const keepPost = (q: Q, at: At, net: FI, ours: string, p: Post) => q.all(`insert into net_posts (agency_id, account_id, channel, ours, ext_id, text, pic, url, ad, ad_name, at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict (account_id, ext_id) do update set text = case when excluded.text = '' then net_posts.text else excluded.text end, pic = coalesce(excluded.pic, net_posts.pic), url = coalesce(excluded.url, net_posts.url), ad = coalesce(excluded.ad, net_posts.ad), ad_name = coalesce(excluded.ad_name, net_posts.ad_name), at = coalesce(excluded.at, net_posts.at), seen_at = now()`, [at.agency, at.account, net, ours, p.ext, p.text, p.pic, p.url, p.ad || null, p.ad_name || null, p.at]);

/* ---- Storing ---- */
/** Returns the row and whether it is new. */
export async function store(q: Q, at: At, c: Seen, how: 'News' | 'Poll' | 'Import'): Promise<{ row: any; fresh: boolean }> {
  const k = !c.own && c.from ? (await q.one('select o.contact_id from net_people o join contacts x on x.id = o.contact_id and x.deleted_at is null where o.channel = $1 and o.ours = $2 and o.theirs = $3', [c.net, c.ours, c.from]))?.contact_id || null : null;
  const old = await q.one('select id, text from post_comments where ext_id = $1 for update', [c.ext]);
  const row = (await q.one(`insert into post_comments (agency_id, account_id, channel, ours, ext_id, post, parent, from_id, name, text, url, ad, contact_id, at, is_out, pic, live, how, hidden, liked) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, coalesce($19, false), coalesce($20, false))
    on conflict (account_id, ext_id) do update set text = excluded.text, edited = post_comments.edited or post_comments.text <> excluded.text, name = case when excluded.name = '' then post_comments.name else excluded.name end, from_id = coalesce(excluded.from_id, post_comments.from_id), contact_id = coalesce(post_comments.contact_id, excluded.contact_id), hidden = coalesce($19, post_comments.hidden), liked = coalesce($20, post_comments.liked), gone = false returning *`,
    [at.agency, at.account, c.net, c.ours, c.ext, c.post, c.parent, c.from, c.name, c.text, c.url, c.ad, k, c.at, !!c.own, !!c.pic, !!c.live, how, c.hidden ?? null, c.liked ?? null]))!;
  // The page has answered, here or in the app of Facebook: the comment above is dealt with.
  if (c.own && c.parent && !old) await q.all('update post_comments set reply = $2, reply_at = $3, done = true where ext_id = $1 and not is_out and (reply_at is null or reply_at < $3)', [c.parent, c.text, c.at]);
  return { row, fresh: !old };
}

/* ---- Rules ---- */
const LOOSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
/** Whole words, so that a short word is not found inside a longer one. Languages without spaces are looked at letter by letter. */
export const hasWord = (s: string, w: string) => { const a = s.toLowerCase(), b = w.trim().toLowerCase(); return !!b && (LOOSE.test(b) ? a.includes(b) : new RegExp(`(?<![\\p{L}\\p{N}])${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(a)) };
const fitsRule = (r: any, c: any) => (!r.channel || r.channel === c.channel) && (!r.posts.length || r.posts.includes(c.post)) && (!r.words.length || r.words.some((w: string) => hasWord(c.text, w)));
/** The first rule that fits and does something for people decides. A rule answers one person only once under each post; hiding works on every comment. */
async function rules(q: Q, at: At, c: any): Promise<string | null> {
  for (const r of await q.all('select * from comment_rules where is_on order by position, created_at')) {
    if (!fitsRule(r, c)) continue; const talks = !!(r.answers.length || r.dm), hit = await q.one('insert into comment_hits (agency_id, account_id, rule_id, comment_id, person, post) values ($1, $2, $3, $4, $5, $6) on conflict (rule_id, person, post) do nothing returning id', [at.agency, at.account, r.id, c.id, c.from_id || c.name || c.ext_id, talks ? c.post || '' : c.ext_id]); if (!hit) { if (talks) return null; continue }
    const auto = `Rule: ${r.name}`.slice(0, 120); let note = '';
    if (r.dm) { const x = await privateAnswer(q, at, { comment: c.id, text: r.dm, link: r.dm_link, auto }); if ('why' in x) note = x.why }
    if (r.answers.length) { const x = await answerComment(q, at, { comment: c.id, text: r.answers[Math.floor(Math.random() * r.answers.length)], auto }); if ('why' in x) note ||= x.why }
    if (r.likes) await act(q, at, c.id, 'like', { auto }); if (r.hide) await act(q, at, c.id, 'hide', { auto });
    if (r.tag) await q.all('update contacts set tags = array(select distinct unnest(tags || $2::text[])), updated_at = now() where id = (select contact_id from post_comments where id = $1)', [c.id, [r.tag]]);
    if (note) await q.all('update comment_hits set note = $2 where id = $1', [hit.id, note.slice(0, 300)]); if (r.finish && !note) await q.all('update post_comments set done = true where id = $1', [c.id]); return r.name;
  } return null;
}
/** Somebody only becomes a contact when an automation waits for exactly this comment. */
async function wanted(q: Q, data: any) { const l = await q.all(`select v.data from workflows w join versions v on v.ref = w.id and v.version = w.version where w.is_on and w.deleted_at is null and w.listens @> array['comment']`); return l.some(x => (x.data?.trig || []).some((t: any) => t.t === 'comment' && (FITS.comment?.(t, data) ?? true))) }
/** Everything that happens once with a new comment of somebody. */
async function arrived(q: Q, at: At, c: any) {
  const post = await q.one('select text, url from net_posts where ext_id = $1', [c.post]), data = { channel: c.channel, comment: c.id, post: c.post, text: c.text, name: c.name, url: post?.url || c.url || '', ad: c.ad || '', hook: { comment: c.text, commenter: c.name, post: String(post?.text || '').slice(0, 300), post_link: post?.url || '' } };
  const rule = await rules(q, at, c); if (!c.contact_id) c.contact_id = (await q.one('select contact_id from post_comments where id = $1', [c.id]))!.contact_id; if (!c.contact_id && c.from_id && await wanted(q, data)) c.contact_id = await contactOf(q, at, c);
  if (c.contact_id) await q.all('select emit($1, $2, $3, $4, $5)', [at.agency, at.account, 'comment', c.contact_id, JSON.stringify(data)]);
  // A busy post brings one piece of news in ten minutes, not a hundred.
  if (!rule && !await q.one(`select 1 from notices n join post_comments p on n.go = 'comments/' || p.id where n.kind = 'net_comment' and p.post = $1 and n.created_at > now() - interval '10 minutes' limit 1`, [c.post])) await notify(q, at, { kind: 'net_comment', title: c.channel === 'Facebook' ? 'New comment on Facebook' : 'New comment on Instagram', text: `${c.name || ''}: ${c.text || ''}`.replace(/^: /, '').slice(0, 300), go: 'comments/' + c.id, contact: c.contact_id });
}
/** Makes the person who wrote a comment a contact, or finds them. */
export async function contactOf(q: Q, at: At, c: any): Promise<string | null> {
  if (c.contact_id) return c.contact_id; if (!c.from_id || c.is_out) return null; const ig = c.channel === 'Instagram', k = await whoWrote(q, at, c.channel, { ours: c.ours, theirs: c.from_id, username: ig ? c.name.replace(/^@/, '') : null, name: c.name || null, source: `${c.channel} comment` });
  await q.all('update post_comments set contact_id = $1 where channel = $2 and ours = $3 and from_id = $4 and contact_id is null', [k.contact, c.channel, c.ours, c.from_id]); return k.contact;
}

/* ---- News ---- */
/** Before the database is touched: the post, when we do not know it yet. */
export async function askComment(scope: any, n: { ours: string; body: any; at: Date }) {
  const c = readNews(n.ours, n.body, n.at); if (!c?.post || ['remove', 'delete', 'hide', 'unhide'].includes(n.body.verb)) return null;
  const x = await tx(scope, async q => await q.one('select 1 from net_posts where ext_id = $1 and (pic is not null or url is not null)', [c.post]) ? null : await pageToken(q, c.net, c.ours).catch(() => null)); return x && await getPost(x.token, c.net, c.post);
}
export async function takeComment(q: Q, at: At, n: { ours: string; body: any; at: Date }, post: Post | null) {
  const c = readNews(n.ours, n.body, n.at), verb = String(n.body.verb || 'add'), p = pagesOf(await channel(q, 'meta')).find(p => p.id === n.ours || p.ig === n.ours); if (!c || !p || !uses(p, 'comments')) return;
  if (verb === 'remove' || verb === 'delete') return void await q.all(`update post_comments set gone = true, text = '' where ext_id = $1`, [c.ext]); if (verb === 'hide' || verb === 'unhide') return void await q.all('update post_comments set hidden = $2 where ext_id = $1', [c.ext, verb === 'hide']);
  if (c.post) await keepPost(q, at, c.net, c.ours, { ...(post || { ext: c.post, text: '', pic: null, url: c.url, at: null }), ...(c.ad ? { ad: c.ad, ad_name: c.ad_name } : {}) });
  const s = await store(q, at, c, 'News'); if (s.fresh && !s.row.is_out) { await arrived(q, at, s.row); soon(at) }
}

/* ---- Answers ---- */
const oneOfUs = (q: Q, x: string) => q.one(`select * from post_comments where ${isId(x) ? 'id = $1::uuid' : 'ext_id = $1'} for update`, [x]);
const said = async (q: Q, at: At, c: any, s: string) => { if (!/\{\{/.test(s)) return s.trim(); const n = c.channel === 'Instagram' ? c.name : c.name.split(/\s+/)[0] || ''; return merge(s, c.contact_id ? await values(q, at, c.contact_id, { text: c.text }) : { name: c.name, first_name: n, message: c.text }).trim() };
export type Answer = { comment: string; text: string; auto?: string | null; user?: string | null };
/** Puts an answer under the comment, for everybody to read. comment: our number or the one of Meta. Goes out within seconds after the transaction. */
export async function answerComment(q: Q, at: At, o: Answer): Promise<{ id: string } | { why: string }> {
  const c = await oneOfUs(q, o.comment); if (!c) return { why: 'This comment is gone' }; if (c.gone) return { why: 'This comment was deleted' }; if (c.is_out && !o.user) return { why: 'This comment was written by your own page' }; if (c.live) return { why: 'Comments on a live video can only be answered in Instagram' }; if (c.hidden && c.channel === 'Instagram') return { why: 'Instagram does not allow answers to a hidden comment. Show it first.' };
  const body = await said(q, at, c, o.text); if (!body) return { why: 'Write an answer first' }; if (body.length > 2000) return { why: 'An answer may have up to 2,000 characters' }; return { id: await act(q, at, c.id, 'answer', { text: body, auto: o.auto, user: o.user }) };
}
/** One private message to the person who wrote the comment. Meta allows it once, within seven days. It continues in the inbox. */
export async function privateAnswer(q: Q, at: At, o: Answer & { link?: { title: string; url: string } | null }): Promise<{ id: string; contact: string } | { why: string }> {
  const c = await oneOfUs(q, o.comment); if (!c) return { why: 'This comment is gone' }; if (c.gone) return { why: 'This comment was deleted' }; if (c.is_out) return { why: 'This comment was written by your own page' }; if (!c.from_id) return { why: 'Meta did not tell who wrote this comment' }; if (+c.at < Date.now() - DAYS(7)) return { why: 'A private answer is only possible within seven days' };
  if (c.dm_at && !await q.one(`select 1 from messages where id = $1 and status in ('Failed', 'Cancelled')`, [c.dm_id])) return { why: 'This comment already got a private answer. Meta allows only one.' };
  const p = pagesOf(await channel(q, 'meta')).find(p => p.on && (p.id === c.ours || p.ig === c.ours)); if (!p) return { why: 'This page is not connected any more' };
  const contact = (await contactOf(q, at, c))!, k = await q.one('select no_dm from contacts where id = $1 and deleted_at is null', [contact]); if (!k) return { why: 'This contact was deleted' }; if (k.no_dm) return { why: 'This person does not want messages on Messenger or Instagram' };
  const net = c.channel as Net, body = await said(q, at, { ...c, contact_id: contact }, o.text), x = await queueNet(q, at, { contact, net, body, extra: { comment: c.ext_id, about: String(c.text).slice(0, 300), ...(o.link?.url ? { link: o.link } : {}) }, way: { ours: c.ours, theirs: c.from_id, phone: null, until: null, in_at: null, no_ads: false }, user: o.user, auto: o.auto }); if ('why' in x) return x;
  await q.all('update post_comments set dm_at = now(), dm_id = $2 where id = $1', [c.id, x.id]); return { id: x.id, contact };
}

/* ---- What we do at Meta ---- */
type What = 'answer' | 'hide' | 'show' | 'like' | 'unlike' | 'delete';
const act = async (q: Q, at: At, comment: string, what: What, o: { text?: string; auto?: string | null; user?: string | null } = {}) => (await q.one('insert into comment_acts (agency_id, account_id, comment_id, what, text, user_id, auto) values ($1, $2, $3, $4, $5, $6, $7) returning id', [at.agency, at.account, comment, what, o.text || null, o.user || null, o.auto || null]))!.id as string;
/** Rules write into the transaction of the news; a moment later it is over and the work can start. The background program does what is left. */
const soon = (at: At) => { setTimeout(() => void acts(at).catch(() => {}), 150).unref?.() };
export const acts = async (at?: At) => { const l = await tx(SYS, q => q.all(`select id, agency_id, account_id from comment_acts where status in ('Waiting', 'Working') and next_at <= now() and ($1::uuid is null or account_id = $1) order by next_at limit 100`, [at?.account || null])); for (const x of l) await workAct({ agency: x.agency_id, account: x.account_id }, x.id).catch(e => console.error('comment:', e.message)) };
const WAIT = [30, 120, 600, 3600];
export async function workAct(at: At, i: string): Promise<{ error: string | null }> {
  const S = inside(at), got = await tx(S, async q => {
    const a = await q.one(`select * from comment_acts where id = $1 and status in ('Waiting', 'Working') and next_at <= now() for update skip locked`, [i]); if (!a) return null; const c = (await q.one('select * from post_comments where id = $1', [a.comment_id]))!;
    // The server stopped in the middle of an answer. Nobody knows whether it went out, and twice would be worse.
    if (a.status === 'Working' && a.what === 'answer') { const error = 'It is not known whether this answer went out. Look at the post before you write again.'; await q.all(`update comment_acts set status = 'Failed', error = $2 where id = $1`, [i, error]); await q.all('update post_comments set error = $2, done = false where id = $1', [c.id, error]); return null }
    await q.all(`update comment_acts set status = 'Working', tries = tries + 1, next_at = now() + interval '3 minutes' where id = $1`, [i]); const ch = await channel(q, 'meta'), t = await pageToken(q, c.channel, c.ours).catch(e => e as MetaError); return { a: { ...a, tries: a.tries + 1 }, c, t, user: ch ? secret(ch).token as string : '' };
  }); if (!got) return { error: null }; const { a, c, t } = got, ig = c.channel === 'Instagram'; let made = '';
  try {
    if (t instanceof Error) throw t; const k = t.token, x = c.ext_id;
    if (a.what === 'answer') made = String((await graph(k, ig ? `${x}/replies` : `${x}/comments`, { form: { message: a.text } }))?.id || '');
    else if (a.what === 'delete') await graph(k, x, { method: 'DELETE' }); else if (a.what === 'hide' || a.what === 'show') await (ig ? graph(k, `${x}?hide=${a.what === 'hide'}`, { method: 'POST' }) : graph(k, x, { form: { is_hidden: String(a.what === 'hide') } }));
    else await (ig ? graph(got.user, `${c.ours}/likes?comment_id=${x}`, { method: a.what === 'like' ? 'POST' : 'DELETE' }) : graph(k, `${x}/likes`, { method: a.what === 'like' ? 'POST' : 'DELETE' }));
  } catch (e: any) {
    const m = String(e.message).slice(0, 300), later = e.again && WAIT[a.tries - 1], gone = e.code === 100 && e.sub === 33;
    await tx(S, async q => { await q.all(later ? `update comment_acts set status = 'Waiting', error = $2, next_at = now() + $3 * interval '1 second' where id = $1` : `update comment_acts set status = 'Failed', error = $2 where id = $1 and $3::int is null`, [i, m, later || null]); await q.all(`update post_comments set error = $2, done = done and $3, gone = gone or $4 where id = $1`, [c.id, later ? null : gone ? 'This comment does not exist at Meta any more' : m, a.what !== 'answer', gone]); if (e.gone) await q.all(`update channels set error = $1 where kind = 'meta'`, [m]) }); return { error: m };
  }
  await tx(S, async q => {
    await q.all(`update comment_acts set status = 'Done', error = null where id = $1`, [i]);
    if (a.what === 'answer') { if (made) await q.all(`insert into post_comments (agency_id, account_id, channel, ours, ext_id, post, parent, from_id, name, text, is_out, how, user_id, auto, done) values ($1, $2, $3, $4, $5, $6, $7, $4, '', $8, true, 'Ours', $9, $10, true) on conflict (account_id, ext_id) do update set user_id = excluded.user_id, auto = excluded.auto, how = 'Ours', is_out = true, parent = excluded.parent`, [at.agency, at.account, c.channel, c.ours, made, c.post, c.ext_id, a.text, a.user_id, a.auto]); await q.all('update post_comments set reply = $2, reply_at = now(), done = true, error = null where id = $1', [c.id, a.text]) }
    else await q.all(`update post_comments set hidden = case $2 when 'hide' then true when 'show' then false else hidden end, liked = case $2 when 'like' then true when 'unlike' then false else liked end, gone = gone or $2 = 'delete', done = done or $2 in ('delete', 'hide'), error = null where id = $1`, [c.id, a.what]);
  }); return { error: null };
}

/* ---- What we missed, and older comments when a page is new ---- */
/** Reads the last posts of one page and the comments under them. New since the last time: treated like news. Everything else is only stored. */
export async function pull(at: At, page: string): Promise<number> {
  const S = inside(at), c = await tx(S, q => channel(q, 'meta')), p = pagesOf(c).find(x => x.id === page), k = c && secret(c).pages?.[page]; if (!c || !p || !k || !uses(p, 'comments')) return 0; const key = 'c:' + page, last = c.state[key] ? new Date(c.state[key]) : null, start = new Date(); let n = 0, wrong = '';
  const take = async (net: FI, ours: string, posts: Post[], read: (post: string) => Promise<Seen[]>) => {
    const more = last ? await tx(S, q => q.all(`select ext_id from net_posts p where channel = $1 and ours = $2 and exists (select 1 from post_comments x where x.post = p.ext_id and x.at > now() - interval '14 days') order by p.seen_at desc limit 10`, [net, ours])) : [];
    await tx(S, async q => { for (const x of posts) await keepPost(q, at, net, ours, x) });
    for (const post of [...new Set([...posts.map(x => x.ext), ...more.map(x => x.ext_id)])]) { let l: Seen[]; try { l = await read(post) } catch (e: any) { if (e.gone) throw e; if (!(e.code === 100)) wrong ||= e.message; continue }
      // Meta gives the newest first. Answers must come after what they answer.
      l.sort((a, b) => +a.at - +b.at); const have = new Set((await tx(S, q => q.all('select ext_id from post_comments where ext_id = any($1)', [l.map(x => x.ext)]))).map(x => x.ext_id)); const l2 = l.filter(x => !have.has(x.ext)); if (!l2.length) continue;
      await tx(S, async q => { for (const x of l2) { const missed = !!last && +x.at > Math.max(+last - 3600_000, Date.now() - DAYS(2)), s = await store(q, at, x, missed ? 'Poll' : 'Import'); if (!s.fresh) continue; n++; if (s.row.is_out) continue; if (missed) await arrived(q, at, s.row); else if (+x.at < Date.now() - DAYS(7)) await q.all('update post_comments set done = true where id = $1', [s.row.id]) } });
    }
  };
  try {
    const top = last ? 10 : 25, most = last ? 50 : 200;
    await take('Facebook', page, ((await graph(k, `${page}/feed?fields=${FBP}&limit=${top}`))?.data || []).map(fbPost), async post => (await every(k, `${post}/comments?filter=stream&order=reverse_chronological&limit=50&fields=${FBC}`, most)).map(x => fromFb(page, post, x))).catch(e => { if (e.gone) throw e; wrong ||= e.message });
    if (p.ig) await take('Instagram', p.ig, ((await graph(k, `${p.ig}/media?fields=${IGM}&limit=${top}`))?.data || []).map(igPost), async post => (await every(k, `${post}/comments?limit=50&fields=${IGC},replies{${IGC}}`, most)).flatMap(x => [fromIg(p.ig!, p.ig_name, post, x), ...(x.replies?.data || []).map((y: any) => fromIg(p.ig!, p.ig_name, post, y, String(x.id)))])).catch(e => { if (e.gone) throw e; wrong ||= e.message });
  } catch (e: any) { wrong = e.message; await tx(S, q => q.all('update channels set error = $2 where id = $1', [c.id, e.message])) }
  await tx(S, q => q.all('update channels set state = state || $2 where id = $1', [c.id, { [key]: start.toISOString(), ['ce:' + page]: wrong }])); if (last) soon(at); return n;
}
/** The safety net: every 20 minutes for each page. */
export async function pullAll() { for (const x of await tx(SYS, q => q.all(`select c.agency_id, c.account_id, p->>'id' as page from channels c, jsonb_array_elements(c.config->'pages') p where c.kind = 'meta' and (p->>'on')::boolean and coalesce(p->>'comments', '') <> 'false' and coalesce((c.state->>('c:' || (p->>'id')))::timestamptz, '2000-01-01') < now() - interval '20 minutes' and (c.error is null or c.checked_at > now() - interval '1 hour') limit 30`))) await pull({ agency: x.agency_id, account: x.account_id }, x.page).catch(e => console.error('comments:', e.message)) }

/* ---- The screen ---- */
const TABS: Record<string, string> = { open: 'not (x.done or x.gone or x.hidden)', answered: 'x.reply_at is not null and not x.gone', hidden: 'x.hidden and not x.gone', done: 'x.done and x.reply_at is null and not x.gone', all: 'true' }, MINE = '($1::uuid is null or x.owner_id = $1 or exists (select 1 from contacts k where k.id = x.contact_id and k.owner_id = $1))';
const COL = `x.id, x.channel, x.ours, x.ext_id, x.post, x.parent, x.name, x.text, x.ad, x.contact_id, x.at, x.reply, x.reply_at, x.dm_at, x.hidden, x.liked, x.done, x.gone, x.edited, x.pic, x.live, x.error, x.is_out, x.owner_id, x.auto, x.from_id is not null as known, w.name as who, m.status as dm_status, m.error as dm_error, m.body as dm_text`, FROM = 'from post_comments x left join users w on w.id = x.user_id left join messages m on m.id = x.dm_id';
export default async function (app: FastifyInstance) {
  const B = '/api/accounts/:acc/comments', mine = (c: any) => c.onlyMine ? c.me.id : null, mayPages = async (q: Q) => pagesOf(await channel(q, 'meta')).filter(p => p.on).map(p => ({ id: p.id, name: p.name, ig: p.ig, ig_name: p.ig_name, comments: p.comments !== false }));
  const count = async (q: Q, c: any) => (await q.one(`select count(*)::int as open from post_comments x where ${MINE} and not (x.done or x.is_out or x.gone or x.hidden)`, [mine(c)]))!.open as number;
  app.get(B, async r => {
    const c = await account(r), z = r.query as any, v: unknown[] = [mine(c)], w = [MINE, 'not x.is_out', TABS[z.tab] || TABS.open!], add = (s: string, x: unknown) => { v.push(x); w.push(s.replaceAll('?', '$' + v.length)) };
    if (['Facebook', 'Instagram'].includes(z.net)) add('x.channel = ?', z.net); if (z.page) add('x.ours = ?', String(z.page).slice(0, 60)); if (z.post) add('x.post = ?', String(z.post).slice(0, 120)); if (z.own === 'me') add('x.owner_id = ?', c.me.id); if (String(z.q || '').trim()) add(`lower(x.name || ' ' || x.text) like ?`, `%${String(z.q).toLowerCase().trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`);
    if (z.before && isId(z.id) && !isNaN(Date.parse(z.before))) { v.push(z.before, z.id); w.push(`(date_trunc('milliseconds', x.at), x.id) < ($${v.length - 1}::timestamptz, $${v.length}::uuid)`) }
    return await tx(c.scope, async q => { const rows = await q.all(`select ${COL}, p.text as post_text, p.url as post_url, p.ad_name, p.id as post_id, p.pic is not null as post_pic ${FROM} left join net_posts p on p.ext_id = x.post where ${w.join(' and ')} order by date_trunc('milliseconds', x.at) desc, x.id desc limit 41`, v); return { rows: rows.slice(0, 40), more: rows.length > 40, open: await count(q, c), ...(z.before ? {} : { on: !!await channel(q, 'meta'), pages: await mayPages(q), people: await q.all(PEOPLE), posts: await q.all(`select p.ext_id, p.channel, left(p.text, 80) as text, p.ad is not null as ad, p.at from net_posts p where exists (select 1 from post_comments x where x.post = p.ext_id and not x.is_out) order by coalesce(p.at, p.seen_at) desc limit 50`), rules: (await q.one('select count(*) filter (where is_on)::int as n from comment_rules'))!.n }) } });
  });
  app.get(B + '/pulse', async r => { const c = await account(r); return await tx(c.scope, async q => ({ open: await count(q, c), stamp: (await q.one(`select md5(count(*)::text || coalesce(max(x.at)::text, '') || coalesce(sum(x.done::int + 2 * x.hidden::int + 4 * x.gone::int + 8 * x.liked::int + length(x.text) + (x.error is not null)::int)::text, '')) as s from (select * from post_comments x where ${MINE} order by x.at desc limit 300) x`, [mine(c)]))!.s })) });
  const one = async (q: Q, c: any, i: string, lock = false) => await q.one(`select x.* from post_comments x where ${MINE} and x.id = $2 ${lock ? 'for update' : ''}`, [mine(c), i]) || fail(404, 'Not found');
  app.get(B + '/:id', async r => {
    const c = await account(r), i = id((r.params as any).id); return await tx(c.scope, async q => {
      const x = await one(q, c, i), up = x.parent ? await q.one('select ext_id, parent from post_comments where ext_id = $1', [x.parent]) : null, root = up?.parent || up?.ext_id || x.parent || x.ext_id;
      const thread = await q.all(`with recursive t as (select id, ext_id from post_comments where ext_id = $1 union select y.id, y.ext_id from post_comments y join t on y.parent = t.ext_id) select ${COL} ${FROM} where x.id in (select id from t) order by x.at, x.id limit 200`, [root]), ch = await channel(q, 'meta');
      return { id: i, thread, post: await q.one('select id, channel, text, url, ad, ad_name, at, pic is not null as pic from net_posts where ext_id = $1', [x.post]) || null, page: pagesOf(ch).find(p => p.id === x.ours || p.ig === x.ours)?.name || '', contact: x.contact_id ? await q.one('select id, name from contacts where id = $1 and deleted_at is null', [x.contact_id]) || null : null, rule: await q.one('select u.name, h.note, h.at from comment_hits h join comment_rules u on u.id = h.rule_id where h.comment_id = $1 limit 1', [i]) || null, people: await q.all(PEOPLE), ai: await ready(q), likes: x.channel === 'Facebook' || !!ch?.state.perms?.includes('instagram_manage_engagement'), private_until: new Date(+x.at + DAYS(7)) };
    });
  });
  app.post(B + '/:id/do', async r => {
    const c = await account(r), at = here(c), i = id((r.params as any).id), b = r.body as any, what = oneOf(b?.what, ['answer', 'private', 'hide', 'show', 'like', 'unlike', 'delete', 'done', 'open', 'assign', 'contact'] as const, 'what'); await limit('comment:' + c.me.id, 120, 5);
    const body = what === 'answer' || what === 'private' ? text(b.text, 'an answer', what === 'private' ? 2000 : 2000, 1, 'text') : '';
    const x = await tx(c.scope, async q => {
      const k = await one(q, c, i, true); if (what === 'done' || what === 'open') { await q.all('update post_comments set done = $2, error = null where id = $1', [i, what === 'done']); return null }
      if (what === 'assign') { if (b.owner_id && (!isId(b.owner_id) || !await q.one('select 1 from memberships where user_id = $1', [b.owner_id]))) fail(400, 'Choose somebody from the team', 'owner_id'); await q.all('update post_comments set owner_id = $2 where id = $1', [i, b.owner_id || null]); if (b.owner_id && b.owner_id !== k.owner_id) await notify(q, at, { kind: 'net_comment', title: 'A comment was given to you', text: `${k.name}: ${k.text}`.slice(0, 300), go: 'comments/' + i, to: [b.owner_id], but: c.me.id }); return null }
      if (what === 'contact') { const n = await contactOf(q, at, k); if (!n) return fail(409, 'Meta did not tell who wrote this comment'); if (c.onlyMine) await q.all('update contacts set owner_id = coalesce(owner_id, $2) where id = $1', [n, c.me.id]); return { contact: n } }
      if (what === 'private') { if (Buffer.byteLength(body) > MAXLEN[k.channel as Net]) fail(400, k.channel === 'Instagram' ? 'A message on Instagram may have up to 1,000 characters' : 'A message may have up to 2,000 characters', 'text'); const a = await privateAnswer(q, at, { comment: i, text: body, user: c.me.id }); if ('why' in a) return fail(409, a.why); if (b.done !== false) await q.all('update post_comments set done = true where id = $1', [i]); return { contact: a.contact } }
      if (what === 'answer') { const a = await answerComment(q, at, { comment: i, text: body, user: c.me.id }); return 'why' in a ? fail(409, a.why) : { act: a.id } }
      if (k.gone) fail(409, 'This comment was deleted'); if (k.is_out && k.channel === 'Instagram' && what === 'hide') fail(409, 'Your own comments cannot be hidden on Instagram'); if (what === 'delete') await audit(q, r, c.me, 'Deleted a comment', `${k.name}: ${k.text}`.slice(0, 150), at); return { act: await act(q, at, i, what, { user: c.me.id }) };
    });
    if (x && 'act' in x) { const e = (await workAct(at, x.act as string)).error; if (e) return fail(409, e) } return x && 'contact' in x ? x : {};
  });
  app.post(B + '/done', async r => { const c = await account(r), l = (Array.isArray((r.body as any)?.ids) ? (r.body as any).ids : []).filter(isId).slice(0, 200); return await tx(c.scope, async q => ({ n: (await q.all(`update post_comments x set done = true where ${MINE} and x.id = any($2) returning 1`, [mine(c), l])).length })) });
  app.post(B + '/:id/ai', async r => {
    const c = await account(r), at = here(c), i = id((r.params as any).id), b = r.body as any; await limit('ai:' + c.me.id, 40, 5); const d = await tx(c.scope, async q => { const x = await one(q, c, i), p = await q.one('select text from net_posts where ext_id = $1', [x.post]), l = await q.all(`select name, text, is_out from post_comments where (ext_id = $1 or parent = $1) and text <> '' order by at limit 30`, [x.parent || x.ext_id]); return { x, who: `The post of the business:\n${p?.text || '(no text)'}\n\nThe comments under it:\n${l.map(y => `${y.is_out ? 'The business' : y.name || 'Somebody'}: ${y.text}`).join('\n')}\n\nAnswer this comment of ${x.name || 'somebody'}: ${x.text}`, biz: await business(q, at, `${p?.text || ''} ${x.text}`.slice(0, 1500)) } });
    return { text: (await reply(at, d.biz, { user: c.me.id, lang: c.me.lang }, { who: d.who, channel: b?.private ? `a private message on ${d.x.channel === 'Facebook' ? 'Messenger' : 'Instagram'} after a comment` : `a public comment under a post on ${d.x.channel}, which everybody can read, so no personal details`, ask: String(b?.ask || '').slice(0, 1000) })).text };
  });
  app.post(B + '/load', async r => { const c = await account(r), at = here(c); await limit('comments:' + at.account, 6, 10); let n = 0; const ch = await tx(c.scope, q => channel(q, 'meta')); if (!ch) return fail(409, 'Connect Facebook first'); for (const p of pagesOf(ch).filter(p => uses(p, 'comments')).slice(0, 10)) n += await pull(at, p.id); const now = (await tx(c.scope, q => channel(q, 'meta')))!, e = pagesOf(now).map(p => now.state['ce:' + p.id]).find(Boolean); return { n, error: e || null } });
  /** Pictures of Meta have addresses that change after some time. They are fetched here, so that the browser never talks to Meta. */
  app.get('/api/accounts/:acc/net-pic/:id', async (r, p) => {
    const c = await account(r), x = await tx(c.scope, async q => { const o = await q.one('select * from net_posts where id = $1', [id((r.params as any).id)]); return o ? { o, t: await pageToken(q, o.channel, o.ours).catch(() => null) } : null }); if (!x?.o.pic) return fail(404, 'Not found'); const meta = (u: string) => /\.(fbcdn\.net|cdninstagram\.com)$/.test(new URL(u).hostname), load = async (u: string) => { if (!meta(u)) return null; const a = await out(u, { ms: 15_000 }).catch(() => null), type = String(a?.headers.get('content-type') || '').split(';')[0]!; return a?.ok && /^image\/(jpeg|png|webp|gif)$/.test(type) && a.data.length < 8e6 ? { data: a.data, type } : null };
    let f = await load(x.o.pic); if (!f && x.t) { const n = await getPost(x.t.token, x.o.channel, x.o.ext_id); if (n?.pic) { await tx(c.scope, q => q.all('update net_posts set pic = $2 where id = $1', [x.o.id, n.pic])); f = await load(n.pic) } } if (!f) return fail(404, 'Not found'); return p.header('cache-control', 'private, max-age=86400').header('x-content-type-options', 'nosniff').type(f.type).send(f.data);
  });
  const list = (v: unknown, max: number, len: number) => (Array.isArray(v) ? v : String(v || '').split(/[\n,]/)).map(x => clean(x, len * 2).replace(/\s+/g, ' ').trim().slice(0, len)).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).slice(0, max);
  crud(app, { path: 'comment-rules', table: 'comment_rules', what: 'a rule for comments', need: 'admin', own: undefined, max: 200, order: 'x.position, x.created_at', select: `x.*, (select count(*)::int from comment_hits h where h.rule_id = x.id) as hits, (select max(h.at) from comment_hits h where h.rule_id = x.id) as last_at, (select h.note from comment_hits h where h.rule_id = x.id and h.note is not null and h.at > now() - interval '7 days' order by h.at desc limit 1) as trouble`,
    read: (b, _q, _c, old) => {
      if (old && Object.keys(b).length === 1 && typeof b.is_on === 'boolean') return { is_on: b.is_on }; const answers = (Array.isArray(b.answers) ? b.answers : []).map((x: unknown) => clean(x, 2000).trim().slice(0, 1000)).filter(Boolean).slice(0, 10), dm = maybe(b.dm, 'dm', 1000), hide = !!b.hide, likes = !!b.likes, words = list(b.words, 100, 60), url = String(b.link_url || '').trim();
      if (!hide && !likes && !answers.length && !dm) fail(400, 'Choose at least one thing that should happen'); if (hide && answers.length) fail(400, 'A comment that is hidden cannot get an answer that everybody sees'); if (hide && !words.length) fail(400, 'Write the words for which comments are hidden', 'words'); if (dm && Buffer.byteLength(dm) > 1000) fail(400, 'This text is too long', 'dm'); if (url && !/^https:\/\/[^\s]+\.[^\s]+$/.test(url)) fail(400, 'The web address starts with https://', 'link_url'); if (url && !dm) fail(400, 'Write the private message that goes with the link', 'dm'); if (url && dm!.length > 640) fail(400, 'With a button the message may have up to 640 characters', 'dm');
      return { name: text(b.name, 'a name', 120, 1, 'name'), is_on: b.is_on !== false, channel: ['Facebook', 'Instagram'].includes(b.channel) ? b.channel : null, posts: list(b.posts, 200, 120), words, hide, likes, answers, dm, dm_link: url ? j({ title: text(b.link_title, 'the text of the button', 20, 1, 'link_title'), url }) : null, tag: maybe(b.tag, 'tag', 40), finish: b.finish !== false };
    } });
}
/** The first look at a page that was just turned on. */
export const firstLook = (at: At, page: string) => pull(at, page);
export type { Page };
