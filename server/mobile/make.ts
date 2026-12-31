// Makes all pictures of an app project and packs the zip. This takes some seconds of pure work, so it runs in a thread of its own and the server goes on answering.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { corners, edge, pack, place, readPng, rgb, writePng } from './pic.ts';

export type Job = { icon: Buffer | Uint8Array; color: string; dir: string; files: { name: string; data: string }[]; app: Record<string, unknown> };
const hex = (c: number[]) => '#' + c.map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase();
const NOTE = '<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">\n    <path android:fillColor="#FFFFFFFF" android:pathData="M4,3h16a2,2 0 0 1 2,2v11a2,2 0 0 1 -2,2h-8l-5,4v-4h-3a2,2 0 0 1 -2,-2v-11a2,2 0 0 1 2,-2z"/>\n</vector>\n';

export function make(j: Job): Buffer {
  const p = readPng(Buffer.from(j.icon)); if (!p) throw new Error('icon'); const color = rgb(j.color), back = edge(p) || color, soft = corners(p), f: { name: string; data: Buffer | string }[] = [], put = (n: string, data: Buffer | string) => f.push({ name: n, data }), A = 'pictures/android/', I = 'pictures/ios/';
  for (const [d, n] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]] as const) { put(`${A}mipmap-${d}/ic_launcher.png`, writePng(corners(place(p, n, n, n, back), .2))); put(`${A}mipmap-${d}/ic_launcher_round.png`, writePng(place(p, n, n, n, back, true))); put(`${A}mipmap-${d}/ic_launcher_foreground.png`, writePng(place(p, n * 2.25, n * 2.25, Math.round(n * 2.25 * .62), null))) }
  put(A + 'drawable-xxxhdpi/splash_icon.png', writePng(place(soft, 1152, 1152, 460, null))); put(A + 'drawable/app_note.xml', NOTE);
  for (const [d, w, h] of [['port-mdpi', 320, 480], ['port-hdpi', 480, 800], ['port-xhdpi', 720, 1280], ['port-xxhdpi', 960, 1600], ['port-xxxhdpi', 1280, 1920]] as const) for (const [k, x, y] of [[d, w, h], [d.replace('port', 'land'), h, w]] as const) put(`${A}drawable-${k}/splash.png`, writePng(place(soft, x, y, Math.round(Math.min(x, y) * .3), color), false));
  put(A + 'drawable/splash.png', writePng(place(soft, 480, 320, 96, color), false));
  put(I + 'AppIcon.appiconset/AppIcon-512@2x.png', writePng(place(p, 1024, 1024, 1024, back), false)); const big = writePng(place(soft, 2732, 2732, 520, color), false); for (const n of ['', '-1', '-2']) put(`${I}Splash.imageset/splash-2732x2732${n}.png`, big);
  put('pictures/store/icon-512.png', writePng(place(p, 512, 512, 512, back), false)); put('pictures/store/icon-1024.png', writePng(place(p, 1024, 1024, 1024, back), false)); put('pictures/store/feature-1024x500.png', writePng(place(soft, 1024, 500, 220, color), false));
  put('app.json', JSON.stringify({ ...j.app, color: j.color.toUpperCase(), iconColor: hex(back) }, null, 2) + '\n'); for (const x of j.files) put(x.name, x.data); return pack(f.map(x => ({ ...x, name: `${j.dir}/${x.name}` })));
}
export const makeApart = (j: Job) => new Promise<Buffer>((ok, no) => { const w = new Worker(new URL(import.meta.url), { workerData: { mbo: j } }); w.once('message', m => { ok(Buffer.from(m)); void w.terminate() }); w.once('error', no); w.once('exit', c => { if (c) no(new Error('The project could not be made')) }) });
if (!isMainThread && workerData?.mbo) parentPort!.postMessage(make(workerData.mbo));
