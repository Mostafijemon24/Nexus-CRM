// Starts the service for WordPress sites.
import { conf } from './conf.ts';
import { docker } from './docker.ts';
import { serve } from './server.ts';
import { hoster } from './sites.ts';

const C = conf(), E = docker(), H = hoster(E, C); await H.load(); const s = serve(H); s.listen(C.port, process.env.HOSTER_LISTEN || '0.0.0.0', () => console.log(`WordPress service is ready on port ${C.port}, free addresses end with ${C.zone}`));
let on = false; const every = (min: number, f: () => Promise<unknown>) => setInterval(() => { void f().catch(e => console.error('round:', e.message)) }, min * 60_000);
every(15, async () => { if (on) return; on = true; try { await H.cron() } finally { on = false } }); every(10, () => H.measure());
for (const k of ['SIGTERM', 'SIGINT'] as const) process.on(k, () => { s.close(); setTimeout(() => process.exit(0), 500) });
