// Pages, documents and ZIP files from outside are read in a thread of their own. However they are made, nobody else waits, and a time and a memory limit end the work.
import { Worker } from 'node:worker_threads';
import { Fail } from './http.ts';

/** What can be done apart. Each of these files needs nothing but what it is given: no database, no settings, no keys. */
type Jobs = typeof import('./apart-jobs.ts').JOBS;
const BIG = 'This file could not be read. It is too large or damaged.', AT_ONCE = 3, LINE = 40, busy = new Map<string, Promise<unknown>>(); let on = 0; const line: (() => void)[] = [];
/** ms: after this time the work is ended from outside. mb: the memory for everything but the files themselves. */
type Opt = { ms?: number; mb?: number; sorry?: string; /** An account. Its files are read one after the other, so that it cannot take all the room. */ who?: string };
export async function apart<K extends keyof Jobs>(job: K, input: Parameters<Jobs[K]>[0], o: Opt = {}): Promise<Awaited<ReturnType<Jobs[K]>>> {
  if (!o.who) return await run(job, input, o); const mine = (busy.get(o.who) || Promise.resolve()).catch(() => {}).then(() => run(job, input, o)); busy.set(o.who, mine);
  try { return await mine } finally { if (busy.get(o.who) === mine) busy.delete(o.who) }
}
async function run<K extends keyof Jobs>(job: K, input: unknown, { ms = 15_000, mb = 512, sorry = BIG }: Opt): Promise<Awaited<ReturnType<Jobs[K]>>> {
  if (on >= AT_ONCE) { if (line.length >= LINE) throw new Fail(503, 'The server is very busy right now. Try again in a moment.'); await new Promise<void>(go => line.push(go)) } else on++;
  try {
    return await new Promise<any>((ok, no) => {
      const w = new Worker(new URL('./apart-jobs.ts', import.meta.url), { workerData: { apart: job, input }, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: mb, maxYoungGenerationSizeMb: Math.min(64, mb / 2) } }), bad = () => no(new Fail(400, sorry));
      const stop = () => { bad(); void w.terminate() }, end = setTimeout(stop, ms), over = (f: () => void) => { clearTimeout(end); clearInterval(see); f(); void w.terminate() };
      // Node leaves resourceLimits out when the server itself was started with --max-old-space-size. So the memory is looked at from here too.
      const see = setInterval(() => void (w as any).getHeapStatistics?.().then((h: any) => { if (h.used_heap_size > mb * 1.3e6) stop() }, () => {}), 100);
      w.once('message', m => over(() => m.ok ? ok(m.out) : m.status ? no(new Fail(m.status, m.error)) : job === 'text' ? no(new Error(m.error)) : bad())); w.once('error', e => over(() => { if ((e as any).code !== 'ERR_WORKER_OUT_OF_MEMORY') console.error('apart:', job, (e as Error).message); bad() })); w.once('exit', () => over(bad));
    });
  } finally { const next = line.shift(); if (next) next(); else on-- }
}
