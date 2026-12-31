// One row per account with the choices of the people screens. It is made when something is chosen for the first time.
import type { Q } from '../db.ts';
export type Settings = { track: 'off' | 'ask' | 'on'; keep_days: number; twins: { phone: boolean; email: boolean; name: boolean; auto: boolean }; tidy: { spaces?: boolean; names?: boolean; phones?: boolean }; objects_off: string[] };
export async function settingsOf(q: Q, lock = false): Promise<Settings> { const s = await q.one(`select track, keep_days, twins, tidy, objects_off from people_settings ${lock ? 'for update' : ''}`); return { track: s?.track || 'off', keep_days: s?.keep_days || 90, twins: { phone: true, email: true, name: false, auto: false, ...s?.twins }, tidy: s?.tidy || {}, objects_off: s?.objects_off || [] } }
export async function setSettings(q: Q, a: { agency: string; account: string }, d: Partial<Settings>) {
  await q.all('insert into people_settings (agency_id, account_id) values ($1, $2) on conflict (account_id) do nothing', [a.agency, a.account]); const k = Object.keys(d) as (keyof Settings)[];
  await q.all(`update people_settings set ${k.map((x, i) => `${x} = $${i + 2}`).join(', ')} where account_id = $1`, [a.account, ...k.map(x => d[x])]);
}
