// How a post gets to each network, and how its numbers and comments come back. One function for each network, after its official documentation.
import { good, out, OutError, why, type Out } from '../out.ts';
import { BSKY, FB, LI, LIH, skyLogin, THREADS } from './services.ts';
import type { Pick } from './base.ts';

export type Media = { id: string; name: string; type: string; size: number; url: string };
export type Job = { text: string; title: string; link: string; first: string; extra: any; media: Media[]; load: (id: string) => Promise<Buffer>; state: any };
/** wait: the network still works on a video or picture. Ask again later with what stands in it. */
export type Done = { id?: string; url?: string; wait?: any; note?: string };
type Net = { key: string; max: number; pics: number; video?: boolean; must?: 'media' | 'video' | 'picture'; title?: number; first?: boolean; len?: (s: string) => number; send: (p: Pick, j: Job) => Promise<Done>; stats?: (p: Pick, id: string) => Promise<Record<string, number>> };

/** The request that makes the post visible. When it fails without a clear answer, nobody knows whether it is there. */
export class Unsure extends OutError {}
const last = async (f: () => Promise<Out>) => { let r: Out; try { r = await f() } catch (e) { throw new Unsure((e as Error).message) } if (r.status >= 500) throw new Unsure(why(r), r.status, r.json); return good(r), r };
const pic = (m: Media) => m.type.startsWith('image/'), num = (v: unknown) => Number(v) || 0;
const withLink = (j: Job) => j.link && !j.text.includes(j.link) ? `${j.text}\n\n${j.link}`.trim() : j.text;

/* ---- Meta ---- */
export const page = (p: Pick, id = p.it.page || p.it.id) => { const t = p.u.secret.pages?.[id]; if (!t) throw new OutError('Connect Facebook again and allow this page'); return { authorization: 'Bearer ' + t } };
const facebook: Net = { key: 'facebook', max: 63206, pics: 10, video: true, first: true,
  send: async (p, j) => {
    const headers = page(p), id = p.it.id, v = j.media.find(m => !pic(m)), l = j.media.filter(pic); let r: any;
    if (v) r = (await last(() => out(`${FB}/${id}/videos`, { headers, form: { file_url: v.url, description: withLink(j), ...(j.title ? { title: j.title } : {}) }, ms: 90_000 }))).json;
    else if (l.length === 1) r = (await last(() => out(`${FB}/${id}/photos`, { headers, form: { url: l[0]!.url, caption: withLink(j) }, ms: 60_000 }))).json;
    else { const ids: string[] = []; for (const m of l) ids.push(good(await out(`${FB}/${id}/photos`, { headers, form: { url: m.url, published: 'false' }, ms: 60_000 })).id); r = (await last(() => out(`${FB}/${id}/feed`, { headers, form: { message: ids.length ? withLink(j) : j.text, ...(j.link && !ids.length ? { link: j.link } : {}), ...Object.fromEntries(ids.map((x, i) => [`attached_media[${i}]`, JSON.stringify({ media_fbid: x })])) } }))).json }
    const post = r.post_id || r.id; return { id: post, url: `https://www.facebook.com/${post}`, note: await comment(j, () => out(`${FB}/${post}/comments`, { headers, form: { message: j.first } })) };
  },
  stats: async (p, id) => { const r = good(await out(`${FB}/${id}?fields=${id.includes('_') ? 'shares,' : ''}comments.summary(true).limit(0),likes.summary(true).limit(0)`, { headers: page(p) })), i = await out(`${FB}/${id}/insights?metric=post_media_view`, { headers: page(p) }), views = i.ok ? i.json?.data?.[0]?.values?.at(-1)?.value : undefined; return { likes: num(r.likes?.summary?.total_count), comments: num(r.comments?.summary?.total_count), shares: num(r.shares?.count), ...(views !== undefined ? { views: num(views) } : {}) } } };
/** The first comment under the post. The post stands already, so a problem here is only a remark. */
async function comment(j: Job, f: () => Promise<Out>) { if (!j.first) return undefined; try { good(await f()) } catch (e) { return 'The first comment could not be written: ' + (e as Error).message } return undefined }

const ready = async (u: string, headers: any, field: string) => { const s = good(await out(`${u}?fields=${field}`, { headers })), c = String(s[field] || s.status || ''); if (/ERROR|EXPIRED/.test(c)) throw new OutError('The network could not use this picture or video'); return /FINISHED|PUBLISHED/.test(c) };
const instagram: Net = { key: 'instagram', max: 2200, pics: 10, video: true, must: 'media', first: true,
  send: async (p, j) => {
    const headers = page(p), id = p.it.id; let c = j.state.box as string | undefined;
    if (!c) {
      const one = (m: Media, more: object) => ({ ...(pic(m) ? { image_url: m.url } : { video_url: m.url, media_type: j.media.length > 1 ? 'VIDEO' : 'REELS' }), ...more });
      if (j.media.length === 1) c = good(await out(`${FB}/${id}/media`, { headers, form: one(j.media[0]!, { caption: j.text }) as any, ms: 60_000 })).id;
      else { let kids = j.state.kids as string[] | undefined; if (!kids) { kids = []; for (const m of j.media) kids.push(good(await out(`${FB}/${id}/media`, { headers, form: one(m, { is_carousel_item: 'true' }) as any, ms: 60_000 })).id); if (j.media.some(m => !pic(m))) return { wait: { kids } } } for (const k of kids) if (!await ready(`${FB}/${k}`, headers, 'status_code')) return { wait: { kids } }; c = good(await out(`${FB}/${id}/media`, { headers, form: { media_type: 'CAROUSEL', children: kids.join(','), caption: j.text } })).id }
    }
    if (!await ready(`${FB}/${c}`, headers, 'status_code')) return { wait: { box: c } };
    const r = (await last(() => out(`${FB}/${id}/media_publish`, { headers, form: { creation_id: c! } }))).json, l = await out(`${FB}/${r.id}?fields=permalink`, { headers }).catch(() => null);
    return { id: r.id, url: l?.json?.permalink, note: await comment(j, () => out(`${FB}/${r.id}/comments`, { headers, form: { message: j.first } })) };
  },
  stats: async (p, id) => { const r = good(await out(`${FB}/${id}?fields=like_count,comments_count`, { headers: page(p) })), i = await out(`${FB}/${id}/insights?metric=reach,shares`, { headers: page(p) }), of = (n: string) => i.json?.data?.find((x: any) => x.name === n)?.values?.[0]?.value; return { likes: num(r.like_count), comments: num(r.comments_count), ...(i.ok ? { reach: num(of('reach')), shares: num(of('shares')) } : {}) } } };

const threads: Net = { key: 'threads', max: 500, pics: 10, video: true, first: true,
  send: async (p, j) => {
    const id = p.it.id, box = async (f: object) => good(await p.u.call(`${THREADS}/${id}/threads`, { form: f as any, ms: 60_000 })).id as string, one = (m: Media) => pic(m) ? { media_type: 'IMAGE', image_url: m.url } : { media_type: 'VIDEO', video_url: m.url }, text = withLink(j); let c = j.state.box as string | undefined;
    if (!c) { if (!j.media.length) c = await box({ media_type: 'TEXT', text }); else if (j.media.length === 1) c = await box({ ...one(j.media[0]!), text }); else { let kids = j.state.kids as string[] | undefined; if (!kids) { kids = []; for (const m of j.media) kids.push(await box({ ...one(m), is_carousel_item: 'true' })) } for (const k of kids) if (!await ready(`${THREADS}/${k}`, { authorization: 'Bearer ' + p.u.secret.access }, 'status')) return { wait: { kids } }; c = await box({ media_type: 'CAROUSEL', children: kids.join(','), text }) } }
    if (!await ready(`${THREADS}/${c}`, { authorization: 'Bearer ' + p.u.secret.access }, 'status')) return { wait: { box: c } };
    const put = (creation: string) => p.u.call(`${THREADS}/${id}/threads_publish`, { form: { creation_id: creation } }), r = (await last(() => put(c!))).json, l = await p.u.call(`${THREADS}/${r.id}?fields=permalink`).catch(() => null);
    return { id: r.id, url: l?.json?.permalink, note: await comment(j, async () => put(await box({ media_type: 'TEXT', text: j.first, reply_to_id: r.id }))) };
  },
  stats: async (p, id) => { const d = good(await p.u.call(`${THREADS}/${id}/insights?metric=views,likes,replies,reposts`)).data || [], of = (n: string) => num(d.find((x: any) => x.name === n)?.values?.[0]?.value); return { views: of('views'), likes: of('likes'), comments: of('replies'), shares: of('reposts') } } };

/* ---- LinkedIn ---- */
/** These signs have a meaning in LinkedIn's texts. A hashtag stays one. */
export const little = (s: string) => s.replace(/[\\|{}@[\]()<>*_~]/g, c => '\\' + c).replace(/#(?![\p{L}\p{N}])/gu, '\\#');
const linkedin: Net = { key: 'linkedin', max: 3000, pics: 20, video: true, first: true,
  send: async (p, j) => {
    const call = (path: string, json: object) => p.u.call(LI + path, { json, headers: LIH }), owner = p.it.id, v = j.media.find(m => !pic(m)), l = j.media.filter(pic); let content: any, vid = j.state.video as string | undefined; const ids: string[] = [];
    if (v) {
      if (!vid) { const i = good(await call('/videos?action=initializeUpload', { initializeUploadRequest: { owner, fileSizeBytes: v.size, uploadCaptions: false, uploadThumbnail: false } })).value, data = await j.load(v.id), tags: string[] = []; for (const x of i.uploadInstructions) { const r = await out(x.uploadUrl, { method: 'PUT', body: data.subarray(x.firstByte, x.lastByte + 1), headers: { 'content-type': 'application/octet-stream' }, ms: 120_000 }); good(r, 'The video could not be uploaded'); tags.push(String(r.headers.get('etag') || '').replace(/"/g, '')) } good(await call('/videos?action=finalizeUpload', { finalizeUploadRequest: { video: i.video, uploadToken: i.uploadToken || '', uploadedPartIds: tags } })); vid = i.video as string }
      const s = good(await p.u.call(`${LI}/videos/${encodeURIComponent(vid)}`, { headers: LIH })).status; if (s === 'PROCESSING_FAILED') throw new OutError('The network could not use this picture or video'); if (s !== 'AVAILABLE') return { wait: { video: vid } }; content = { media: { id: vid, title: j.title || v.name } };
    } else for (const m of l) { const i = good(await call('/images?action=initializeUpload', { initializeUploadRequest: { owner } })).value; good(await p.u.call(i.uploadUrl, { method: 'PUT', body: await j.load(m.id), headers: { 'content-type': m.type }, ms: 60_000 }), 'The picture could not be uploaded'); ids.push(i.image) }
    if (ids.length === 1) content = { media: { id: ids[0] } }; else if (ids.length) content = { multiImage: { images: ids.map(id => ({ id })) } };
    const r = await last(() => call('/posts', { author: owner, commentary: little(withLink(j)), visibility: 'PUBLIC', distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] }, ...(content ? { content } : {}), lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false })), id = r.headers.get('x-restli-id') || r.json?.id;
    return { id, url: `https://www.linkedin.com/feed/update/${id}`, note: await comment(j, () => call(`/socialActions/${encodeURIComponent(id)}/comments`, { actor: owner, object: id, message: { text: j.first } })) };
  },
  stats: async (p, id) => { const k = /ugcPost/.test(id) ? 'ugcPosts' : 'shares', e = good(await p.u.call(`${LI}/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(p.it.id)}&${k}=List(${encodeURIComponent(id)})`, { headers: LIH })).elements?.[0]?.totalShareStatistics || {}; return { views: num(e.impressionCount), likes: num(e.likeCount), comments: num(e.commentCount), shares: num(e.shareCount), clicks: num(e.clickCount) } } };

/* ---- Google ---- */
const day = (s: string) => { const [year, month, d] = s.split('-').map(Number); return { year, month, day: d } };
const google: Net = { key: 'google', max: 1500, pics: 1,
  send: async (p, j) => {
    const g = j.extra.google || {}, kind = g.kind || 'STANDARD', body: any = { languageCode: g.lang || 'en', summary: j.text, topicType: kind };
    if (kind !== 'OFFER' && g.button && (g.button === 'CALL' || j.link)) body.callToAction = { actionType: g.button, ...(g.button === 'CALL' ? {} : { url: j.link }) }; if (kind !== 'STANDARD') body.event = { title: (j.title || j.text).slice(0, 58), schedule: { startDate: day(g.from), endDate: day(g.to) } }; if (kind === 'OFFER') body.offer = { ...(g.code ? { couponCode: g.code } : {}), ...(j.link ? { redeemOnlineUrl: j.link } : {}), ...(g.terms ? { termsConditions: g.terms } : {}) }; if (j.media[0]) body.media = [{ mediaFormat: 'PHOTO', sourceUrl: j.media[0].url }];
    const r = (await last(() => p.u.call(`https://mybusiness.googleapis.com/v4/${p.it.id}/localPosts`, { json: body, ms: 60_000 }))).json; return { id: r.name, url: r.searchUrl, ...(r.state === 'REJECTED' ? { note: 'Google did not accept the content of this post' } : {}) };
  } };
const youtube: Net = { key: 'youtube', max: 5000, pics: 0, video: true, must: 'video', title: 100,
  send: async (p, j) => {
    const v = j.media.find(m => !pic(m))!, s = await p.u.call('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', { json: { snippet: { title: j.title, description: withLink(j) }, status: { privacyStatus: j.extra.youtube?.who || 'public', selfDeclaredMadeForKids: !!j.extra.youtube?.kids } }, headers: { 'x-upload-content-type': v.type, 'x-upload-content-length': String(v.size) } }); good(s); const to = s.headers.get('location'); if (!to) throw new OutError('The video could not be uploaded'); const data = await j.load(v.id);
    const r = (await last(() => p.u.call(to, { method: 'PUT', body: data, headers: { 'content-type': v.type }, ms: 180_000 }))).json; return { id: r.id, url: `https://www.youtube.com/watch?v=${r.id}`, ...(r.status?.privacyStatus && r.status.privacyStatus !== (j.extra.youtube?.who || 'public') ? { note: 'YouTube keeps this video private' } : {}) };
  },
  stats: async (p, id) => { const s = good(await p.u.call(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${encodeURIComponent(id)}`)).items?.[0]?.statistics || {}; return { views: num(s.viewCount), likes: num(s.likeCount), comments: num(s.commentCount) } } };

/* ---- TikTok ---- */
const TT = 'https://open.tiktokapis.com/v2/post/publish', tt = (r: Out) => { const j = good(r); if (j?.error?.code && j.error.code !== 'ok') throw new OutError(j.error.message || j.error.code, r.status); return j.data };
const tiktok: Net = { key: 'tiktok', max: 2200, pics: 0, video: true, must: 'video',
  send: async (p, j) => {
    const v = j.media.find(m => !pic(m))!; let id = j.state.job as string | undefined;
    if (!id) {
      const may = tt(await p.u.call(`${TT}/creator_info/query/`, { json: {} })).privacy_level_options as string[], who = j.extra.tiktok?.who || 'PUBLIC_TO_EVERYONE'; if (!may.includes(who)) throw new OutError('TikTok does not allow this choice of who can see the video. Until your program is audited only "Only me" works.');
      const i = tt(await p.u.call(`${TT}/video/init/`, { json: { post_info: { title: j.text, privacy_level: who, disable_comment: false, disable_duet: false, disable_stitch: false }, source_info: { source: 'FILE_UPLOAD', video_size: v.size, chunk_size: v.size, total_chunk_count: 1 } } })), data = await j.load(v.id);
      await last(() => out(i.upload_url, { method: 'PUT', body: data, headers: { 'content-type': v.type, 'content-range': `bytes 0-${v.size - 1}/${v.size}` }, ms: 180_000 })); id = i.publish_id as string; return { wait: { job: id } };
    }
    const s = tt(await p.u.call(`${TT}/status/fetch/`, { json: { publish_id: id } })); if (s.status === 'FAILED') throw new OutError('TikTok did not publish the video: ' + (s.fail_reason || '')); if (s.status !== 'PUBLISH_COMPLETE') return { wait: { job: id } }; const x = s.publicaly_available_post_id?.[0]; return { id: x ? String(x) : id, ...(x ? { url: `https://www.tiktok.com/@/video/${x}` } : {}) };
  } };

/* ---- X ---- */
/** How X counts: an address is always 23 signs, and signs of Chinese, Japanese and the like count twice. */
export const xLen = (s: string) => [...s.replace(/https?:\/\/\S+/g, 'x'.repeat(23)).normalize('NFC')].reduce((n, c) => { const p = c.codePointAt(0)!; return n + (p <= 4351 || (p >= 8192 && p <= 8205) || (p >= 8208 && p <= 8223) || (p >= 8242 && p <= 8247) ? 1 : 2) }, 0);
const X = 'https://api.x.com/2';
const x: Net = { key: 'x', max: 280, pics: 4, video: true, first: true, len: xLen,
  send: async (p, j) => {
    const v = j.media.find(m => !pic(m)); let ids: string[] = j.state.ids || [];
    if (!ids.length) {
      if (v) { const data = await j.load(v.id), i = good(await p.u.call(`${X}/media/upload/initialize`, { json: { media_type: v.type, total_bytes: v.size, media_category: 'tweet_video' } })).data; for (let n = 0, at = 0; at < data.length; n++, at += 4e6) good(await p.u.call(`${X}/media/upload/${i.id}/append`, { json: { segment_index: n, media: data.subarray(at, at + 4e6).toString('base64') }, ms: 60_000 })); const f = good(await p.u.call(`${X}/media/upload/${i.id}/finalize`, { method: 'POST' })).data; ids = [i.id]; if (f?.processing_info && f.processing_info.state !== 'succeeded') return { wait: { ids } } }
      else for (const m of j.media) ids.push(good(await p.u.call(`${X}/media/upload`, { json: { media: (await j.load(m.id)).toString('base64'), media_category: 'tweet_image', media_type: m.type }, ms: 60_000 })).data.id);
    } else if (v) { const s = good(await p.u.call(`${X}/media/upload?command=STATUS&media_id=${ids[0]}`)).data?.processing_info?.state; if (s === 'failed') throw new OutError('The network could not use this picture or video'); if (s && s !== 'succeeded') return { wait: { ids } } }
    const id = (await last(() => p.u.call(`${X}/tweets`, { json: { text: withLink(j), ...(ids.length ? { media: { media_ids: ids } } : {}) } }))).json.data.id; return { id, url: `https://x.com/i/web/status/${id}`, note: await comment(j, () => p.u.call(`${X}/tweets`, { json: { text: j.first, reply: { in_reply_to_tweet_id: id } } })) };
  },
  stats: async (p, id) => { const m = good(await p.u.call(`${X}/tweets/${id}?tweet.fields=public_metrics`)).data?.public_metrics || {}; return { views: num(m.impression_count), likes: num(m.like_count), comments: num(m.reply_count), shares: num(m.retweet_count) + num(m.quote_count) } } };

/* ---- Bluesky ---- */
/** Addresses and hashtags have to be marked by their place in bytes, otherwise they cannot be clicked. */
export const facets = (s: string) => [...s.matchAll(/https?:\/\/[^\s<>"]+[^\s<>".,;:!?)]|(?<=^|\s)#[\p{L}\p{N}_]+/gu)].map(m => { const byteStart = Buffer.byteLength(s.slice(0, m.index)), w = m[0]; return { index: { byteStart, byteEnd: byteStart + Buffer.byteLength(w) }, features: [w[0] === '#' ? { $type: 'app.bsky.richtext.facet#tag', tag: w.slice(1) } : { $type: 'app.bsky.richtext.facet#link', uri: w }] } });
const bluesky: Net = { key: 'bluesky', max: 300, pics: 4, first: true, len: s => [...new Intl.Segmenter().segment(s)].length,
  send: async (p, j) => {
    const s = await skyLogin(p.u.config.user, p.u.secret.pass), headers = { authorization: 'Bearer ' + s.accessJwt }, images: object[] = []; for (const m of j.media) images.push({ alt: '', image: good(await out(`${BSKY}/com.atproto.repo.uploadBlob`, { method: 'POST', body: await j.load(m.id), headers: { ...headers, 'content-type': m.type }, ms: 60_000 })).blob });
    const put = (record: object) => out(`${BSKY}/com.atproto.repo.createRecord`, { headers, json: { repo: s.did, collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', createdAt: new Date().toISOString(), ...record } } }), text = withLink(j), r = (await last(() => put({ text, facets: facets(text), ...(images.length ? { embed: { $type: 'app.bsky.embed.images', images } } : {}) }))).json, ref = { uri: r.uri, cid: r.cid };
    return { id: r.uri, url: `https://bsky.app/profile/${s.handle}/post/${String(r.uri).split('/').pop()}`, note: await comment(j, () => put({ text: j.first, reply: { root: ref, parent: ref } })) };
  },
  stats: async (_p, id) => { const x = good(await out(`https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts?uris=${encodeURIComponent(id)}`)).posts?.[0] || {}; return { likes: num(x.likeCount), comments: num(x.replyCount), shares: num(x.repostCount) + num(x.quoteCount) } } };
const pinterest: Net = { key: 'pinterest', max: 800, pics: 1, must: 'picture', title: 100,
  send: async (p, j) => { const m = j.media.find(pic)!, data = (await j.load(m.id)).toString('base64'), r = (await last(() => p.u.call('https://api.pinterest.com/v5/pins', { json: { board_id: p.it.id, title: j.title, description: j.text, ...(j.link ? { link: j.link } : {}), media_source: { source_type: 'image_base64', content_type: m.type, data } }, ms: 60_000 }))).json; return { id: r.id, url: `https://www.pinterest.com/pin/${r.id}/` } },
  stats: async (p, id) => { const e = new Date(), d = (n: number) => new Date(+e - n * 864e5).toISOString().slice(0, 10), r = good(await p.u.call(`https://api.pinterest.com/v5/pins/${id}/analytics?start_date=${d(89)}&end_date=${d(0)}&metric_types=IMPRESSION,SAVE,OUTBOUND_CLICK`)).all?.summary_metrics || {}; return { views: num(r.IMPRESSION), shares: num(r.SAVE), clicks: num(r.OUTBOUND_CLICK) } } };

export const NETS: Record<string, Net> = { Facebook: facebook, Instagram: instagram, LinkedIn: linkedin, TikTok: tiktok, YouTube: youtube, Pinterest: pinterest, Google: google, X: x, Threads: threads, Bluesky: bluesky };
/** What is wrong with a post for one network, before anything is sent. */
export function wrongFor(name: string, o: { text: string; title: string; link: string; first?: string; extra: any; media: { type: string; size: number }[] }): string | null {
  const n = NETS[name]!, pics = o.media.filter(m => m.type.startsWith('image/')), vids = o.media.filter(m => !m.type.startsWith('image/')), len = n.len || ((s: string) => [...s].length), full = ['LinkedIn', 'X', 'Threads', 'Bluesky'].includes(name) && o.link && !o.text.includes(o.link) ? `${o.text}\n\n${o.link}` : o.text;
  if (!o.text.trim() && !o.media.length) return 'Write a text or add a picture'; if (len(full) > n.max) return 'The text is too long for this network'; if (n.must === 'media' && !o.media.length) return 'This network needs a picture or a video'; if (n.must === 'video' && !vids.length) return 'This network needs a video'; if (n.must === 'picture' && !pics.length) return 'This network needs a picture';
  if (vids.length && !n.video) return 'Videos cannot be published here'; if (vids.length > 1 || (vids.length && pics.length && name !== 'Instagram' && name !== 'Threads')) return 'Use either pictures or one video'; if (!vids.length && pics.length > n.pics && n.pics) return 'There are too many pictures for this network'; if (n.title && !o.title) return 'This network needs a title'; if (n.title && o.title.length > n.title) return 'The title is too long for this network';
  if (name === 'Instagram' && pics.some(p => p.type !== 'image/jpeg')) return 'Instagram takes only JPEG pictures'; if (name === 'Bluesky' && pics.some(p => p.size > 1e6)) return 'A picture for Bluesky may have up to 1 MB';
  const g = o.extra?.google; if (name === 'Google' && g?.kind && g.kind !== 'STANDARD' && !(/^\d{4}-\d\d-\d\d$/.test(g.from) && /^\d{4}-\d\d-\d\d$/.test(g.to) && g.from <= g.to)) return 'An offer or event needs a first and a last day'; if (name === 'Google' && g?.button && g.button !== 'CALL' && g.kind !== 'OFFER' && !o.link) return 'The button needs a link'; return null;
}
/* Comments under a post, where the network lets us read and answer them */
export const TALKS: Record<string, { read: (p: Pick, id: string) => Promise<{ id: string; name: string; text: string; at: string; done: boolean }[]>; answer: (p: Pick, id: string, text: string) => Promise<void> }> = {
  Facebook: { read: async (p, id) => (good(await out(`${FB}/${id}/comments?fields=id,from,message,created_time,comments.limit(5){from}&order=reverse_chronological&limit=50`, { headers: page(p) })).data || []).filter((c: any) => c.from?.id !== p.it.id).map((c: any) => ({ id: c.id, name: c.from?.name || '', text: c.message || '', at: c.created_time, done: (c.comments?.data || []).some((y: any) => y.from?.id === p.it.id) })), answer: async (p, id, message) => { good(await out(`${FB}/${id}/comments`, { headers: page(p), form: { message } })) } },
  Instagram: { read: async (p, id) => (good(await out(`${FB}/${id}/comments?fields=id,text,username,timestamp,replies{username}&limit=50`, { headers: page(p) })).data || []).filter((c: any) => c.username !== p.it.name).map((c: any) => ({ id: c.id, name: c.username || '', text: c.text || '', at: c.timestamp, done: (c.replies?.data || []).some((y: any) => y.username === p.it.name) })), answer: async (p, id, message) => { good(await out(`${FB}/${id}/replies`, { headers: page(p), form: { message } })) } },
};
