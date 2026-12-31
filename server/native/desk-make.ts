// Pictures and zip of the desktop project, in a thread of its own so that the server goes on answering.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { corners, edge, pack, place, readPng, rgb, writePng } from '../mobile/pic.ts';

export type DeskJob = { icon: Buffer | Uint8Array; color: string; dir: string; files: { name: string; data: string }[] };
export function deskMake(j: DeskJob): Buffer {
  const p = readPng(Buffer.from(j.icon)); if (!p) throw new Error('icon'); const back = edge(p) || rgb(j.color), full = place(p, 1024, 1024, 1024, back), round = corners(full), f: { name: string; data: Buffer | string }[] = [];
  // A Mac wants some room around the icon.
  for (const [n, x] of [['icon', round], ['mac', place(round, 1024, 1024, 824, null)], ['tray', place(round, 32, 32, 30, null)], ['tray@2x', place(round, 64, 64, 60, null)]] as const) f.push({ name: `build/${n}.png`, data: writePng(x) });
  return pack([...f, ...j.files].map(x => ({ ...x, name: `${j.dir}/${x.name}` })));
}
export const deskApart = (j: DeskJob) => new Promise<Buffer>((ok, no) => { const w = new Worker(new URL(import.meta.url), { workerData: { ntd: j } }); w.once('message', m => { ok(Buffer.from(m)); void w.terminate() }); w.once('error', no); w.once('exit', c => { if (c) no(new Error('The project could not be made')) }) });
if (!isMainThread && workerData?.ntd) parentPort!.postMessage(deskMake(workerData.ntd));
