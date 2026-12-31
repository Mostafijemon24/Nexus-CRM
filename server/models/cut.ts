// Puts a video together with ffmpeg: drawn slides, words that are spoken, subtitles and music. The letters are drawn by the browser, so that every script looks right.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PATH = { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin' };
/** Runs ffmpeg without a shell. What it says is only used for its errors and for lengths. */
export const run = (args: string[], ms = 600_000) => new Promise<string>((ok, no) => {
  const p = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args.flatMap(a => a === '-i' ? ['-protocol_whitelist', 'file,pipe', a] : [a])], { env: PATH, stdio: ['ignore', 'ignore', 'pipe'] }), t = setTimeout(() => p.kill('SIGKILL'), ms); let e = ''; p.stderr.on('data', d => { e = (e + d).slice(-20_000) });
  p.on('error', x => { clearTimeout(t); no(x) }); p.on('close', c => { clearTimeout(t); c === 0 ? ok(e) : no(Object.assign(new Error('ffmpeg: ' + e.trim().split('\n').slice(-3).join(' ').slice(-500)), { said: e })) });
});
let have: Promise<boolean> | null = null; export const hasCutter = () => have ??= run(['-version'], 10_000).then(() => true, e => /Unrecognized|ffmpeg:/.test(e.message));
export async function desk<T>(f: (dir: string) => Promise<T>): Promise<T> { const d = await mkdtemp(join(tmpdir(), 'nexus-film-')); try { return await f(d) } finally { await rm(d, { recursive: true, force: true }) } }
const long = async (file: string) => { const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(await run(['-i', file, '-f', 'null', '-'], 60_000)); return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0 };
export type Slide = { pic: Buffer; over: Buffer | null; subs: { data: Buffer; /** how much of the spoken text it is, 0 to 1 */ part: number }[]; sec: number; voice: Buffer | null };
export type Plan = { w: number; h: number; slides: Slide[]; music: Buffer | null; volume: number; zoom: boolean; fade: boolean };
export const FPS = 30, FADE = .5;
export async function cut(p: Plan, step: (n: number) => Promise<void> = async () => {}): Promise<Buffer> {
  return await desk(async dir => {
    const at = (n: string) => join(dir, n), clips: { file: string; sec: number; voice: string | null; from: number }[] = [], tail = p.fade ? FADE : 0, enc = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-threads', '2']; let from = 0;
    for (const [i, s] of p.slides.entries()) {
      const lead = .3, voice = s.voice ? at(`v${i}.mp3`) : null; if (voice) await writeFile(voice, s.voice!); const spoken = voice ? await long(voice) : 0, sec = Math.round((Math.max(s.sec, spoken ? spoken + lead + .4 : 0) + (i < p.slides.length - 1 ? tail : 0)) * FPS) / FPS, frames = Math.round(sec * FPS);
      await writeFile(at('pic.png'), s.pic); const inp = ['-i', at('pic.png')], g = [p.zoom ? `[0:v]scale=${p.w * 2}:${p.h * 2},zoompan=z='1+0.07*on/${frames}':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':d=${frames}:s=${p.w}x${p.h}:fps=${FPS}[b0]` : `[0:v]scale=${p.w}:${p.h},loop=loop=${frames}:size=1:start=0,setpts=N/${FPS}/TB,fps=${FPS}[b0]`]; let last = 'b0', n = 1;
      const lay = async (d: Buffer, name: string, f: string, on: string) => { await writeFile(at(name), d); inp.push('-loop', '1', '-framerate', String(FPS), '-t', String(sec), '-i', at(name)); g.push(`[${n}:v]scale=${p.w}:${p.h},format=rgba${f}[l${n}]`, `[${last}][l${n}]overlay=0:0:eof_action=pass${on}[b${n}]`); last = 'b' + n; n++ };
      if (s.over) await lay(s.over, 'over.png', i ? ',fade=t=in:st=0.15:d=0.5:alpha=1' : '', '');
      const span = spoken || sec - tail; let t = spoken ? lead : 0; for (const [k, x] of s.subs.entries()) { const z = k === s.subs.length - 1 ? sec : t + span * x.part; await lay(x.data, `sub${k}.png`, '', `:enable='between(t,${t.toFixed(2)},${(z - .01).toFixed(2)})'`); t = z }
      await run([...inp, '-filter_complex', g.join(';'), '-map', `[${last}]`, '-t', String(sec), '-r', String(FPS), ...enc, '-crf', '16', at(`c${i}.mp4`)]); clips.push({ file: at(`c${i}.mp4`), sec, voice, from: from + lead }); from += sec - (i < p.slides.length - 1 ? tail : 0); await step(i + 1);
    }
    const all = from, inp = clips.flatMap(c => ['-i', c.file]), g: string[] = clips.map((_, i) => `[${i}:v]settb=1/${FPS * 512},setpts=PTS-STARTPTS[v${i}]`); let v = 'v0', begin = 0, k = clips.length;
    if (p.fade) for (let i = 1; i < clips.length; i++) { begin += clips[i - 1]!.sec - FADE; g.push(`[${v}][v${i}]xfade=transition=fade:duration=${FADE}:offset=${begin.toFixed(3)}[x${i}]`); v = 'x' + i } else if (clips.length > 1) { g.push(`${clips.map((_, i) => `[v${i}]`).join('')}concat=n=${clips.length}:v=1:a=0[x]`); v = 'x' }
    const sounds: string[] = []; for (const c of clips) if (c.voice) { inp.push('-i', c.voice); g.push(`[${k}:a]aresample=44100,aformat=channel_layouts=stereo,adelay=${Math.round(c.from * 1000)}:all=1[s${k}]`); sounds.push(`[s${k++}]`) }
    if (p.music) { await writeFile(at('music'), p.music); inp.push('-stream_loop', '-1', '-i', at('music')); g.push(`[${k}:a]aresample=44100,aformat=channel_layouts=stereo,volume=${(p.volume / 100).toFixed(2)},atrim=0:${all.toFixed(2)},afade=t=out:st=${Math.max(0, all - 1.5).toFixed(2)}:d=1.5[s${k}]`); sounds.push(`[s${k++}]`) }
    if (sounds.length) g.push(`${sounds.join('')}amix=inputs=${sounds.length}:normalize=0:duration=longest,apad,atrim=0:${all.toFixed(2)},alimiter=limit=0.95[a]`);
    await run([...inp, '-filter_complex', g.join(';'), '-map', `[${v}]`, ...(sounds.length ? ['-map', '[a]', '-c:a', 'aac', '-b:a', '160k'] : []), '-t', all.toFixed(2), ...enc, '-crf', '21', '-movflags', '+faststart', at('out.mp4')]); return await readFile(at('out.mp4'));
  });
}
/** Takes the sound away. */
export const mute = (d: Buffer) => desk(async dir => { await writeFile(join(dir, 'in.mp4'), d); await run(['-i', join(dir, 'in.mp4'), '-map', '0:v:0', '-c', 'copy', '-an', '-movflags', '+faststart', join(dir, 'out.mp4')], 120_000); return await readFile(join(dir, 'out.mp4')) });
