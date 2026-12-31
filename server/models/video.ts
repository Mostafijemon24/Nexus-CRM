// Videos of an account: ordered from the model of a company, or put together here from slides. The work is done by the worker, and the result lies in media storage.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { guard, overLimit, setup, type Setup } from '../ai/client.ts';
import { config } from '../config.ts';
import { at, j, type Acc } from '../crud.ts';
import { sha } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { audit, fail, id, isId, limit, maybe, oneOf, text } from '../http.ts';
import { notify } from '../notify.ts';
import { OutError } from '../out.ts';
import { maker } from '../routes/designs.ts';
import { DIR, kindOf, putMedia, SMALL, used, QUOTA } from '../sites/media.ts';
import { provider, speech, voices } from '../talk/providers.ts';
import { nameOf } from './companies.ts';
import { cancel, filmCost, FILMS, look, order, Refused } from './film.ts';
import { cut, hasCutter, mute, type Slide } from './cut.ts';
import { edit, readEdit } from '../ends/films.ts';
import { deskOf } from './pick.ts';

export const FEATURE = 'Video with AI', SIZES = ['1080x1080', '1080x1350', '1080x1920', '1200x628', '1920x1080', '1280x720']; const LONGEST = 180, HOURS = 2;
type At = { agency: string; account: string };
const inside = (a: At) => ({ scope: 'account', ...a }) as const, placeOf = (v: any): At => ({ agency: v.agency_id, account: v.account_id });
/** The key that pays for a film: the account's own one, or that of the agency when it shares its keys. */
const keyFor = (s: Setup, company: string) => { if ((s.above?.rules?.off || []).includes(company)) return null; const l = s.keys.filter(k => k.kind === company), row = l.find(k => k.account_id) || (s.above?.shared ? l.find(k => !k.account_id) : null); return row ? { row, key: row.account_id ? 'own' as const : 'agency' as const } : null };
const secOf = (s: Setup, m: string, key: string): number | undefined => { const v = (key === 'own' ? s.own?.facts?.[m]?.sec : undefined) ?? s.above?.facts?.[m]?.sec; return v === undefined || v === null ? undefined : Number(v) };
const VIEW = `v.id, v.how, v.name, v.about, v.model, v.status, v.part, v.error, v.est::float8 as est, v.cost::float8 as cost, v.media_id, v.creation_id, v.created_at, v.done_at, v.data->>'shape' as shape, v.data->>'size' as size, (v.data->>'seconds')::float8 as seconds, jsonb_array_length(coalesce(v.data->'slides', '[]')) as slides`;
const steps = new Map<string, number>(); // looks at one film, slower the longer it takes

export async function videoRoutes(app: FastifyInstance) {
  const V = '/api/accounts/:acc/web/videos', one = async (q: Q, i: unknown, lock = '') => await q.one(`select * from md_videos where id = $1 ${lock}`, [id(i)]) || fail(404, 'Not found');
  app.get(V, async r => {
    const c = await maker(r), off = Math.max(0, Math.floor(Number((r.query as any).offset)) || 0), cutter = await hasCutter(); return await tx(c.scope, async q => {
      const s = await setup(q), rows = await q.all(`select ${VIEW} from md_videos v where v.status <> 'Preparing' order by v.created_at desc limit 20 offset ${off}`); return { rows, total: (await q.one(`select count(*)::int n from md_videos where status <> 'Preparing'`))!.n, busy: (await q.one(`select count(*)::int n from md_videos where status in ('Waiting', 'Working')`))!.n, cutter,
        films: Object.entries(FILMS).map(([m, f]) => { const k = keyFor(s, f.company), sec = k ? secOf(s, m, k.key) : undefined; return { id: m, name: f.name, about: f.about, company: nameOf(f.company), ready: !!k, seconds: f.seconds, shapes: f.shapes, qualities: f.qualities, sound: f.sound === 'always' && !cutter ? 'fixed' : f.sound, picture: f.picture, words: f.words, from: sec === undefined ? f.from : 'person', at: sec === undefined ? f.at : '', price: Object.fromEntries(Object.keys(f.price).map(p => [p, filmCost(m, { seconds: 100, quality: p.replace('+', ''), sound: p.endsWith('+') }, sec) / 100])), least: f.least || 0 } }) };
    });
  });
  /** One look at the ones that are being made, for a screen that waits. */
  app.get(V + '/now', async r => { const c = await maker(r), l = String((r.query as any).ids || '').split(',').filter(isId).slice(0, 30); return await tx(c.scope, async q => ({ rows: await q.all(`select ${VIEW} from md_videos v where v.id = any($1)`, [l]) })) });
  app.get(V + '/voices', async r => { const c = await maker(r), p = await provider(at(c), ['elevenlabs']); if (!p) return { on: false, voices: [] }; try { return { on: true, voices: await voices(p) } } catch (e) { return { on: true, voices: [], error: (e as Error).message } } });
  app.post(V, { bodyLimit: 200_000 }, async r => {
    const c = await maker(r), b = r.body as any, how = oneOf(b?.how, ['ai', 'slides', 'edit'] as const, 'a kind of video'), a = at(c); await limit('video:' + c.account.id, 40, 60);
    if (how === 'slides') {
      if (!await hasCutter()) fail(409, 'The program ffmpeg is missing on this server, so videos cannot be put together. The owner of the platform has to update the server.'); const d = b.data || {}, size = oneOf(d.size, SIZES, 'a size'), n = (v: unknown, x: number, z: number, or: number) => { const y = Number(v); return Number.isFinite(y) && v !== null && v !== '' ? Math.min(z, Math.max(x, y)) : or }, l = Array.isArray(d.slides) ? d.slides : []; if (!l.length || l.length > 10) fail(400, 'A video has one to ten pictures');
      const slides = l.map((s: any) => ({ sec: n(s?.sec, 1, 30, 3), say: maybe(s?.say, 'say', 800) || '', over: !!s?.over, subs: (Array.isArray(s?.subs) ? s.subs : []).slice(0, 40).map((x: unknown) => n(x, 0, 1, 0)) })); if (slides.reduce((t: number, s: any) => t + s.sec, 0) > LONGEST) fail(400, 'A video may have up to three minutes'); const voice = maybe(d.voice, 'voice', 80) || '', speaks = !!voice && slides.some((s: any) => s.say); if (speaks && !await provider(a, ['elevenlabs'])) fail(409, 'Connect ElevenLabs first, so that the words can be spoken');
      return await tx(c.scope, async q => { const music = d.music && isId(d.music) ? (await q.one(`select id from media_files where id = $1 and type like 'audio/%'`, [d.music]))?.id || fail(400, 'This music is not in Media storage any more', 'music') : null, cr = isId(b.creation) ? (await q.one('select id from creations where id = $1', [b.creation]))?.id || null : null; await room(q);
        return await q.one(`insert into md_videos (agency_id, account_id, user_id, how, name, status, creation_id, data) values ($1, $2, $3, 'slides', $4, 'Preparing', $5, $6) returning id`, [c.agency.id, c.account.id, c.me.id, text(b.name, 'a name', 120, 1, 'name'), cr, j({ size, slides, voice: speaks ? voice : '', music, volume: Math.round(n(d.volume, 5, 100, 30)), zoom: !!d.zoom, fade: !!d.fade })]) });
    }
    if (how === 'edit') {
      if (!await hasCutter()) fail(409, 'The program ffmpeg is missing on this server, so videos cannot be put together. The owner of the platform has to update the server.'); const name = text(b.name, 'a name', 120, 1, 'name');
      return await tx(c.scope, async q => { const d = await readEdit(q, b.data); await room(q); return await q.one(`insert into md_videos (agency_id, account_id, user_id, how, name, status, data) values ($1, $2, $3, 'edit', $4, 'Preparing', $5) returning id`, [c.agency.id, c.account.id, c.me.id, name, j(d)]) });
    }
    const f = FILMS[String(b.model)] || fail(400, 'Choose a model', 'model'), m = String(b.model), about = text(b.about, 'what the video should show', f.words, 5, 'about'), shape = oneOf(b.shape, f.shapes, 'a format'), quality = oneOf(b.quality || f.qualities[0], f.qualities, 'a quality'), seconds = Number(b.seconds), sound = f.sound === 'none' ? false : f.sound === 'always' && !await hasCutter() ? true : !!b.sound; if (!f.seconds.includes(seconds)) fail(400, 'Choose a length', 'seconds');
    const pic = b.picture && /^\/a\/[0-9a-f-]{36}$/.test(String(b.picture)) ? String(b.picture).slice(3) : null; if (f.picture === 'must' && !pic) fail(400, 'This model starts from a picture. Choose one.', 'picture'); let lim = ''; const made = await tx(c.scope, async q => {
      const s = await setup(q), k = keyFor(s, f.company) || fail(409, `Connect ${nameOf(f.company)} first`); await room(q); if (pic) { const x = await q.one('select type, size from assets where id = $1', [pic]) || fail(400, 'This picture is not in Media storage any more', 'picture'); if (!/^image\/(png|jpeg|webp)$/.test(x.type) || Number(x.size) > 3.7e6) fail(400, 'Use a PNG, JPG or WebP picture of up to 3.5 MB', 'picture') }
      try { await guard(q, a, FEATURE, k.key, 'runway') } catch (e) { return fail(409, (e as Error).message) } const est = filmCost(m, { seconds, quality, sound }, secOf(s, m, k.key)), h = (await q.one('select ai_hold($1, $2, $3, $4, null, $5) as h', [FEATURE, m, k.key, est.toFixed(6), c.me.id]))!.h as string; if (!isId(h)) { lim = h; return null }
      const x = (await q.one(`insert into md_videos (agency_id, account_id, user_id, how, name, about, model, key, connection_id, est, hold_id, data) values ($1, $2, $3, 'ai', $4, $5, $6, $7, $8, $9, $10, $11) returning id`, [c.agency.id, c.account.id, c.me.id, (maybe(b.name, 'name', 120) || about.slice(0, 80)), about, m, k.key, k.row.id, est, h, j({ shape, seconds, quality, sound, picture: pic })]))!; await audit(q, r, c.me, 'Ordered a video with AI', `${f.name}, ${est} USD`, a); return { id: x.id, est };
    }); if (!made) { try { await overLimit(a, lim) } catch (e) { fail(409, (e as Error).message) } return fail(409, 'This is over the limit') } return made;
  });
  const room = async (q: Q) => { if ((await q.one(`select count(*)::int n from md_videos where status in ('Waiting', 'Working')`))!.n >= 10) fail(409, 'Ten videos are being made already. Wait until one is ready.'); if (await used(q) > QUOTA * .98) fail(409, 'The storage of this account is full. Delete files that you do not need.') };
  /* The drawn pictures of a slide video, one after the other */
  await app.register(async x => {
    x.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 12e6 }, (_r, b, done) => done(null, b));
    x.put(V + '/:id/parts/:slide/:kind/:n', { bodyLimit: 12e6 }, async r => {
      const c = await maker(r), p = r.params as any, kind = oneOf(p.kind, ['pic', 'over', 'sub'] as const, 'a kind'), s = Number(p.slide), n = Number(p.n), d = r.body as Buffer; if (!Buffer.isBuffer(d) || !/^image\/(png|jpeg)$/.test(kindOf(d) || '')) return fail(400, 'This is not a picture');
      await tx(c.scope, async q => { const v = await one(q, p.id), l = v.data.slides?.[s]; if (v.how === 'edit' ? v.status !== 'Preparing' || kind !== 'over' || n !== 0 || !v.data.layers[s] : v.status !== 'Preparing' || !l || !Number.isInteger(n) || n < 0 || (kind === 'sub' ? n >= l.subs.length : n > 0)) return fail(400, 'This request is not complete'); await q.all('insert into md_parts (agency_id, account_id, video_id, slide, kind, n, data) values ($1, $2, $3, $4, $5, $6, $7) on conflict (video_id, slide, kind, n) do update set data = excluded.data', [c.agency.id, c.account.id, v.id, s, kind, n, d]) }); return {};
    });
  });
  app.post(V + '/:id/start', async r => { const c = await maker(r); await tx(c.scope, async q => { const v = await one(q, (r.params as any).id, 'for update'); if (v.status !== 'Preparing') return; const have = (await q.one('select count(*)::int n from md_parts where video_id = $1', [v.id]))!.n, need = v.how === 'edit' ? v.data.layers.length : v.data.slides.reduce((t: number, s: any) => t + 1 + (s.over ? 1 : 0) + s.subs.length, 0); if (have !== need) fail(409, 'Not all pictures have arrived. Try again.'); await q.all(`update md_videos set status = 'Waiting', due_at = now() where id = $1`, [v.id]); await audit(q, r, c.me, 'Made a video', v.name, at(c)) }); return {} });
  app.post(V + '/:id/stop', async r => {
    const c = await maker(r), a = at(c), v = await tx(c.scope, async q => { const v = await one(q, (r.params as any).id, 'for update'); if (!/^(Preparing|Waiting|Working)$/.test(v.status)) return fail(409, 'This video is not being made any more'); await q.all(`update md_videos set status = 'Stopped', done_at = now(), lease_until = null where id = $1`, [v.id]); await q.all('delete from md_parts where video_id = $1', [v.id]);
      // A film that was ordered already may be charged, so its full price counts. One that was not ordered yet costs nothing.
      if (v.hold_id) await q.all(v.status === 'Waiting' ? `select ai_done($1, 'Failed', 'Stopped before it began', $2, 0, 0, 0, 0, 0, 0)` : `select ai_done($1, 'Interrupted', 'Stopped by a person. The full price was counted.', $2, 0, 0, 0, 0, ai_estimate($1), 0)`, [v.hold_id, v.model]); if (v.hold_id && v.status === 'Working') await q.all('update md_videos set cost = est where id = $1', [v.id]); await audit(q, r, c.me, 'Stopped a video', v.name, a); return v });
    if (v.ext) { const k = await tx(c.scope, async q => (await setup(q)).keys.find(x => x.id === v.connection_id)); if (k) await cancel(v.model, deskOf({ row: k, company: k.kind } as any).key, v.ext).catch(() => {}) } return {};
  });
  /** A copy for the social planner, which keeps the files of its posts itself. */
  app.post(V + '/:id/post', async r => {
    const c = await maker(r); await limit('md-post:' + c.me.id, 30, 10); const f = await tx(c.scope, async q => { const v = await one(q, (r.params as any).id); return v.media_id ? await q.one('select name, type, size, data, disk from media_files where id = $1', [v.media_id]) : null }); if (!f) return fail(404, 'The file was deleted from Media storage'); if (f.type !== 'video/mp4' || f.size > 52_428_800) return fail(413, 'A video in a post may have up to 50 MB');
    const d: Buffer = f.data || await readFile(join(DIR, f.disk)).catch(() => fail(404, 'This file is not on the server any more')); return await tx(c.scope, async q => { if ((await q.one('select coalesce(sum(size), 0)::bigint n from social_media'))!.n > 5e9) fail(409, 'There is no room for more of these'); return (await q.one('insert into social_media (agency_id, account_id, name, type, size, sha, data) values ($1, $2, $3, $4, $5, $6, $7) on conflict (account_id, sha) do update set name = excluded.name returning id, name, type, size', [c.agency.id, c.account.id, f.name, f.type, d.length, sha(d), d]))! });
  });
  app.delete(V + '/:id', async r => { const c = await maker(r); await tx(c.scope, async q => { const v = await one(q, (r.params as any).id, 'for update'); if (/^(Waiting|Working)$/.test(v.status)) fail(409, 'Stop this video first'); await q.all('delete from md_videos where id = $1', [v.id]); await audit(q, r, c.me, 'Took a video off the list', v.name, at(c)) }); return {} });
}

/* ---- The work ---- */
const end = async (v: any, o: { status: 'Done' | 'Failed'; error?: string; media?: string; cost?: number; /** Nobody knows whether it was charged, so the full price counts. */ lost?: boolean }) => await tx(inside(placeOf(v)), async q => {
  const now = await q.one('select status from md_videos where id = $1 for update', [v.id]); if (now?.status !== 'Working') return false;
  const price = o.lost ? Number(v.est) : o.cost || 0; if (v.hold_id) await q.all('select ai_done($1, $2, $3, $4, 0, 0, 0, 0, $5, $6)', [v.hold_id, o.lost ? 'Interrupted' : o.status, o.error || null, v.model, price.toFixed(6), Math.max(0, Math.min(2e9, Date.now() - +(v.began_at || new Date())))]);
  await q.all(`update md_videos set status = $2, error = $3, media_id = $4, cost = case when hold_id is null then null else $5::numeric end, done_at = now(), lease_until = null where id = $1`, [v.id, o.status, o.error?.slice(0, 300) || null, o.media || null, price.toFixed(6)]); await q.all('delete from md_parts where video_id = $1', [v.id]);
  await notify(q, placeOf(v), { kind: 'video_ready', title: o.status === 'Done' ? 'A video is ready' : 'A video could not be made', text: o.status === 'Done' ? v.name : `${v.name}: ${o.error}`, go: 'creator', to: [v.user_id] }); steps.delete(v.id); return true;
});
/** Keeps the finished file in media storage, big ones on the disk. */
async function store(v: any, data: Buffer): Promise<string> {
  if (!/^video\//.test(kindOf(data) || '')) throw new OutError('What arrived is not a video'); const a = placeOf(v), disk = data.length > SMALL ? randomUUID() : null; if (disk) { await mkdir(DIR, { recursive: true }); await writeFile(join(DIR, disk), data) }
  try { return await tx(inside(a), async q => { if ((await q.one('select status from md_videos where id = $1 for update', [v.id]))?.status !== 'Working') throw new OutError('Stopped'); return (await putMedia(q, { agency: { id: a.agency }, account: { id: a.account } } as Acc, { name: v.name.slice(0, 140) + '.mp4', type: kindOf(data)!, data: disk ? null : data, size: data.length, disk })).id }) } catch (e) { if (disk) await unlink(join(DIR, disk)).catch(() => {}); throw e }
}
async function film(v: any) {
  const a = placeOf(v), d = v.data, again = (s: number, more = '') => tx(inside(a), q => q.all(`update md_videos set due_at = now() + $2 * interval '1 second', lease_until = null${more} where id = $1 and status = 'Working'`, [v.id, s]));
  if (v.was === 'Working' && !v.ext) return await end(v, { status: 'Failed', error: 'The server stopped while the video was being ordered. The full price was counted, because nobody knows whether it was charged.', lost: true });
  const row = await tx(inside(a), async q => (await setup(q)).keys.find(k => k.id === v.connection_id)); if (!row) return await end(v, { status: 'Failed', error: 'The key for this company was removed', lost: !!v.ext }); const key = deskOf({ row, company: row.kind } as any).key, told = (t: string | null) => tx(inside(a), q => q.all('select md_told($1, $2)', [row.id, t]));
  if (!v.ext) {
    const p = d.picture ? await tx(inside(a), q => q.one('select type, data from assets where id = $1', [d.picture])) : null; if (d.picture && !p) return await end(v, { status: 'Failed', error: 'The picture was deleted' });
    try { const o = await order(v.model, key, { about: v.about, shape: d.shape, seconds: d.seconds, quality: d.quality, sound: d.sound, picture: p as any }); await tx(inside(a), q => q.all(`update md_videos set ext = $2, data = data || $3::jsonb, due_at = now() + interval '8 seconds', lease_until = null where id = $1`, [v.id, o.id, j(o.cost ? { said: o.cost } : {})])); if (row.error) await told(null) } catch (e) {
      const m = String((e as Error).message); if (e instanceof Refused) { if (e.key) await told(m); if (e.busy && v.tries < 5) return await tx(inside(a), q => q.all(`update md_videos set status = 'Waiting', due_at = now() + $2 * interval '1 second', lease_until = null where id = $1 and status = 'Working'`, [v.id, 20 * v.tries])); return await end(v, { status: 'Failed', error: m }) } return await end(v, { status: 'Failed', error: m, lost: true });
    } return;
  }
  let s; try { s = await look(v.model, key, v.ext) } catch (e) { const m = String((e as Error).message); if (e instanceof Refused && !e.busy) { if (e.key) await told(m); return await end(v, { status: 'Failed', error: m, lost: true }) } if (+v.began_at < Date.now() - HOURS * 3600_000) return await end(v, { status: 'Failed', error: m, lost: true }); return await again(30) }
  if (s.state === 'working') { if (+v.began_at < Date.now() - HOURS * 3600_000) { await cancel(v.model, key, v.ext).catch(() => {}); return await end(v, { status: 'Failed', error: 'The video was not ready after two hours', lost: true }) } const n = (steps.get(v.id) || 0) + 1; steps.set(v.id, n); return await again(Math.min(30, 6 + n)) }
  if (s.state === 'failed') return await end(v, { status: 'Failed', error: s.why, lost: s.paid });
  try { let f = await s.get(); if (!d.sound && FILMS[v.model]!.sound === 'always' && await hasCutter()) f = await mute(f); const m = await store(v, f); if (!await end(v, { status: 'Done', media: m, cost: Number(d.said ?? s.cost ?? v.est) })) await tx(inside(a), q => q.all('delete from media_files where id = $1', [m])) } catch (e) { const m = String((e as Error).message || 'This did not work'); if (m === 'Stopped') return; console.error('Video:', m); if (Number(d.gets) >= 4 || /storage/.test(m)) return await end(v, { status: 'Failed', error: m, lost: true }); await again(20, `, data = data || '{"gets": ${(Number(d.gets) || 0) + 1}}'::jsonb`) }
}
async function slides(v: any) {
  const a = placeOf(v), d = v.data, [w, h] = String(d.size).split('x').map(Number) as [number, number]; try {
    if (v.tries > 2) throw new OutError('The server stopped twice while it made this video. Make a shorter one.'); const parts = await tx(inside(a), q => q.all('select slide, kind, n, data from md_parts where video_id = $1 order by slide, kind, n', [v.id])), of = (s: number, k: string, n = 0) => parts.find(p => p.slide === s && p.kind === k && p.n === n)?.data as Buffer | undefined, p = d.voice ? await provider(a, ['elevenlabs']) : null, list: Slide[] = []; if (d.voice && !p) throw new OutError('The key for the voice was removed');
    let music: Buffer | null = null; if (d.music) { const m = await tx(inside(a), q => q.one(`select data, disk from media_files where id = $1 and type like 'audio/%'`, [d.music])); if (!m) throw new OutError('The music was deleted'); music = m.data || (isId(m.disk) ? await readFile(join(DIR, m.disk)) : null) }
    for (const [i, s] of d.slides.entries()) { const pic = of(i, 'pic'); if (!pic) throw new OutError('A picture is missing'); list.push({ pic, over: of(i, 'over') || null, subs: s.subs.map((x: number, n: number) => ({ data: of(i, 'sub', n)!, part: x })).filter((x: any) => x.data), sec: s.sec, voice: p && s.say ? await speech(a, p, d.voice, s.say) : null }) }
    const f = await cut({ w, h, slides: list, music, volume: d.volume, zoom: d.zoom, fade: d.fade }, async n => { if (!await tx(inside(a), q => q.one(`update md_videos set part = $2, lease_until = now() + interval '15 minutes' where id = $1 and status = 'Working' returning id`, [v.id, n]))) throw new OutError('Stopped') }), m = await store(v, f); if (!await end(v, { status: 'Done', media: m })) await tx(inside(a), q => q.all('delete from media_files where id = $1', [m]));
  } catch (e) { const m = String((e as Error).message); if (m === 'Stopped') return; if (/^ffmpeg/.test(m)) console.error('Video:', m); await end(v, { status: 'Failed', error: /^ffmpeg|ENOENT/.test(m) ? 'The video could not be put together. Check the music file and try again.' : m }) }
}
/** Films that are cut from films. */
async function pieces(v: any) {
  const a = placeOf(v), d = v.data; try {
    if (v.tries > 2) throw new OutError('The server stopped twice while it made this video. Make a shorter one.'); const over = await tx(inside(a), q => q.all('select data from md_parts where video_id = $1 order by slide', [v.id])), l: { data: Buffer | null; disk: string | null }[] = [];
    for (const p of d.slides) { const m = await tx(inside(a), q => q.one(`select data, disk from media_files where id = $1 and type like 'video/%'`, [p.media])); if (!m) throw new OutError('One of the films was deleted'); l.push(m as any) }
    const f = await edit(d, l, over.map(x => x.data), async n => { if (!await tx(inside(a), q => q.one(`update md_videos set part = $2, lease_until = now() + interval '15 minutes' where id = $1 and status = 'Working' returning id`, [v.id, n]))) throw new OutError('Stopped') }), m = await store(v, f); if (!await end(v, { status: 'Done', media: m })) await tx(inside(a), q => q.all('delete from media_files where id = $1', [m]));
  } catch (e) { const m = String((e as Error).message); if (m === 'Stopped') return; if (/^ffmpeg/.test(m)) console.error('Video:', m); await end(v, { status: 'Failed', error: /^ffmpeg|ENOENT/.test(m) ? 'The film could not be put together. One of the files may be damaged.' : m }) }
}
/** Takes what is due. A film only needs a look now and then; slides keep a processor busy, so one at a time. */
export async function videoRound(): Promise<number> {
  const take = (how: string, n: number) => tx({ scope: 'system' }, q => q.all(`with d as (select id, status as was from md_videos where how = $1 and status in ('Waiting', 'Working') and (lease_until < now() or lease_until is null and due_at <= now()) order by due_at limit $2 for update skip locked) update md_videos v set status = 'Working', lease_until = now() + interval '15 minutes', began_at = coalesce(began_at, now()), tries = tries + case when d.was = 'Waiting' or v.how <> 'ai' then 1 else 0 end from d where v.id = d.id returning v.*, d.was`, [how, n]));
  const f = await take('ai', 8); await Promise.all(f.map(v => film(v).catch(e => console.error('Video:', e.message)))); return f.length;
}
let busy: Promise<unknown> | null = null;
export async function slideRound() { const go = async () => { for (;;) { const v = (await tx({ scope: 'system' }, q => q.all(`with d as (select id from md_videos where how in ('slides', 'edit') and status in ('Waiting', 'Working') and (lease_until < now() or lease_until is null) order by due_at limit 1 for update skip locked) update md_videos v set status = 'Working', lease_until = now() + interval '15 minutes', began_at = coalesce(began_at, now()), tries = tries + 1 from d where v.id = d.id returning v.*`)))[0]; if (!v) return; await (v.how === 'edit' ? pieces(v) : slides(v)).catch(e => console.error('Video:', e.message)) } }; busy ??= go().finally(() => { busy = null }); if (config.test) await busy }
/** What was begun and never started, and old lines that did not become a video. */
export const tidyVideos = () => tx({ scope: 'system' }, async q => { await q.all(`delete from md_videos where status = 'Preparing' and created_at < now() - interval '1 day'`); await q.all(`delete from md_videos where status in ('Failed', 'Stopped') and created_at < now() - interval '90 days'`); await q.all(`delete from md_parts p using md_videos v where v.id = p.video_id and v.status in ('Done', 'Failed', 'Stopped')`) });
