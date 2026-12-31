import { build } from './app.ts';
import { config } from './config.ts';
import { guard, pool } from './db.ts';

await guard(); const app = await build();
await app.listen({ port: config.port, host: '0.0.0.0' });
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, async () => { await app.close(); await pool.end(); process.exit(0) });
