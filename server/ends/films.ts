// Films cut from films that are in media storage: each piece gets a beginning and an end, they are joined, and a title and a logo lie on top. The letters are drawn by the browser, so that every script looks right.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fail, isId, oneOf } from '../http.ts';
import type { Q } from '../db.ts';
import { desk, FADE, FPS, run } from '../models/cut.ts';
import { OutError } from '../out.ts';
import { DIR } from '../sites/media.ts';

export const PIECES = 10, LONGEST = 300, SHAPES = ['1080x1080', '1080x1350', '1080x1920', '1200x628', '1920x1080', '1280x720', '720x1280'];
export type Piece = { media: string; from: number; /** 0: to the end */ to: number }; export type Layer = { from: number; /** 0: to the end */ to: number };
export type Edit = { size: string; fit: 'whole' | 'fill'; fade: boolean; sound: boolean; slides: Piece[]; layers: Layer[] };
/** What a person asked for, checked. slides: the pieces, under the name that the list of videos counts. */
export async function readEdit(q: Q, d: any): Promise<Edit> {
  const n = (v: unknown, what: string) => { const x = v === '' || v === null || v === undefined ? 0 : Number(v); return Number.isFinite(x) && x >= 0 && x <= 36_000 ? Math.round(x * 100) / 100 : fail(400, 'Enter the time in seconds', what) }, l = Array.isArray(d?.clips) ? d.clips : []; if (!l.length || l.length > PIECES) fail(400, 'A film has one to ten pieces');
  const slides: Piece[] = []; let all = 0; for (const x of l) { const p = { media: String(x?.media), from: n(x?.from, 'from'), to: n(x?.to, 'to') }; if (p.to && p.to - p.from < .3) fail(400, 'A piece ends after it begins', 'to'); if (!isId(p.media) || !await q.one(`select 1 from media_files where id = $1 and type like 'video/%'`, [p.media])) fail(400, 'This film is not in Media storage any more'); all += p.to ? p.to - p.from : 0; slides.push(p) }
  if (all > LONGEST) fail(400, 'A film may have up to five minutes'); const layers = (Array.isArray(d.layers) ? d.layers : []).slice(0, 2).map((x: any) => { const y = { from: n(x?.from, 'from'), to: n(x?.to, 'to') }; return y.to && y.to <= y.from ? fail(400, 'The title ends after it begins', 'to') : y }) as Layer[];
  return { size: oneOf(d.size, SHAPES, 'a size'), fit: oneOf(d.fit || 'whole', ['whole', 'fill'] as const, 'how it fits'), fade: !!d.fade, sound: d.sound !== false, slides, layers };
}
/** Length and sound of a film, as ffmpeg sees it. */
export async function about(file: string) { const s = await run(['-i', file], 60_000).then(x => x, e => String(e.said || e.message)), m = /Duration: (\d+):(\d+):([\d.]+)/.exec(s); return { sec: m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0, sound: /Stream #0:\d+.*: Audio:/.test(s), film: /Stream #0:\d+.*: Video:/.test(s) } }
export async function edit(e: Edit, pieces: { data: Buffer | null; disk: string | null }[], over: Buffer[], step: (n: number) => Promise<void> = async () => {}): Promise<Buffer> {
  return await desk(async dir => {
    const at = (n: string) => join(dir, n), [w, h] = e.size.split('x').map(Number) as [number, number], enc = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-threads', '2'], clips: { file: string; sec: number }[] = [];
    // First every piece gets the same size, speed and sound, because films from different places cannot be joined as they are.
    const look: Awaited<ReturnType<typeof about>>[] = [], file = (i: number) => pieces[i]!.data ? at(`in${i}`) : join(DIR, pieces[i]!.disk!); let all = 0;
    for (const [i, p] of e.slides.entries()) { if (pieces[i]!.data) await writeFile(file(i), pieces[i]!.data!); const a = await about(file(i)); if (!a.film) throw new OutError('One of the files is not a film that can be read'); if (!a.sec && !p.to) throw new OutError('The length of a film could not be read. Enter where it ends.'); if (a.sec && p.from >= a.sec - .1) throw new OutError('A piece begins after its film has ended'); look.push(a); all += Math.min(p.to || a.sec, a.sec || p.to) - p.from }
    if (all > LONGEST + 1) throw new OutError('The film would be longer than five minutes. Make the pieces shorter.');
    for (const [i, p] of e.slides.entries()) {
      const a = look[i]!, sec = Math.max(1, Math.round((Math.min(p.to || a.sec, a.sec || p.to) - p.from) * FPS)) / FPS, fit = e.fit === 'fill' ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}` : `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black`, talk = e.sound && a.sound;
      await run(['-ss', String(p.from), '-i', file(i), ...(e.sound && !talk ? ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo'] : []), '-filter_complex', `[0:v:0]${fit},setsar=1,fps=${FPS},tpad=stop_mode=clone:stop_duration=1,trim=0:${sec},setpts=PTS-STARTPTS[v]${e.sound ? `;[${talk ? '0:a:0' : '1:a'}]aresample=44100:async=1,aformat=channel_layouts=stereo,apad,atrim=0:${sec},asetpts=PTS-STARTPTS[a]` : ''}`, '-map', '[v]', ...(e.sound ? ['-map', '[a]', '-c:a', 'pcm_s16le'] : []), '-t', String(sec), ...enc, '-crf', '16', at(`c${i}.mkv`)]); clips.push({ file: at(`c${i}.mkv`), sec }); await step(i + 1);
    }
    const inp = clips.flatMap(c => ['-i', c.file]), g = clips.map((_, i) => `[${i}:v]settb=1/${FPS * 512},setpts=PTS-STARTPTS[v${i}]`), soft = e.fade && clips.length > 1 && clips.every(c => c.sec > FADE * 2.2); let v = 'v0', s = '0:a', end = clips[0]!.sec;
    if (soft) for (let i = 1; i < clips.length; i++) { g.push(`[${v}][v${i}]xfade=transition=fade:duration=${FADE}:offset=${(end - FADE).toFixed(3)}[x${i}]`); v = 'x' + i; if (e.sound) { g.push(`[${s}][${i}:a]acrossfade=d=${FADE}[s${i}]`); s = 's' + i } end += clips[i]!.sec - FADE }
    else if (clips.length > 1) { g.push(`${clips.map((_, i) => `[v${i}]${e.sound ? `[${i}:a]` : ''}`).join('')}concat=n=${clips.length}:v=1:a=${e.sound ? 1 : 0}[x]${e.sound ? '[s]' : ''}`); v = 'x'; s = 's'; end = clips.reduce((n, c) => n + c.sec, 0) }
    for (const [i, d] of over.entries()) { const l = e.layers[i]!, to = Math.min(l.to || end, end), k = clips.length + i; if (l.from >= end) throw new OutError('The title begins after the film has ended'); await writeFile(at(`o${i}.png`), d); inp.push('-loop', '1', '-framerate', String(FPS), '-t', end.toFixed(2), '-i', at(`o${i}.png`)); g.push(`[${k}:v]scale=${w}:${h},format=rgba,fade=t=in:st=${l.from}:d=0.4:alpha=1${to < end ? `,fade=t=out:st=${Math.max(l.from, to - .4).toFixed(2)}:d=0.4:alpha=1` : ''}[l${i}]`, `[${v}][l${i}]overlay=0:0:eof_action=pass:enable='between(t,${l.from},${to.toFixed(2)})'[o${i}]`); v = 'o' + i }
    await run([...inp, '-filter_complex', g.join(';'), '-map', `[${v}]`, ...(e.sound ? ['-map', s.includes(':') ? s : `[${s}]`, '-c:a', 'aac', '-b:a', '160k'] : []), '-t', end.toFixed(2), ...enc, '-crf', '21', '-movflags', '+faststart', at('out.mp4')]); return await readFile(at('out.mp4'));
  });
}
