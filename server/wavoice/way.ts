// The way from the program to our sound service, and which AI agent takes a call over WhatsApp.
import { config } from '../config.ts';
import type { Q } from '../db.ts';
import { Fail } from '../http.ts';
import type { At } from '../talk.ts';
import { inHours } from '../ai/agent.ts';

/** Where the sound service listens, inside our own network. Empty: there is none. */
const base = () => process.env.VOICE_URL || '';
let seen = 0, up = false, full = false, asking: Promise<void> | null = null;
/** Whether the sound service answers. Asked at most every 15 seconds. */
export async function bridgeUp(room = false): Promise<boolean> {
  if (!base()) return false; if (Date.now() - seen > 15_000) await (asking ??= fetch(base() + '/health', { signal: AbortSignal.timeout(1500) }).then(async r => { const j: any = await r.json(); up = r.ok && !!j.ok; full = j.rooms >= j.most }, () => { up = false }).finally(() => { seen = Date.now(); asking = null })); return up && !(room && full);
}
export const forget = () => { seen = 0 };
export const hasBridge = () => !!base();
export async function bridge<T = any>(what: string, body: object, ms = 20_000): Promise<T> {
  if (!base()) throw new Fail(409, OFF); let r: Response, j: any; try { r = await fetch(`${base()}/do/${what}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-key': config.internalKey }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) }); j = await r.json() } catch { seen = 0; throw new Fail(503, 'The sound service does not answer. Try again in a moment.') }
  if (!r.ok) throw new Fail(r.status, j?.error || 'The sound service could not do this'); return j;
}
export const OFF = 'This needs the sound service of this server. It is not running.';

/** The agent for this WhatsApp number at this moment. after: how many seconds the team rings first; 0: the agent answers at once. */
export async function agentFor(q: Q, at: At, ours: string): Promise<{ agent: string; after: number } | null> {
  const l = await q.all(`select id, live from ai_agents where kind = 'voice' and is_on and deleted_at is null and live->'wa' ? $1 order by created_at`, [ours]); let late: { agent: string; after: number } | null = null;
  for (const a of l) { const d = a.live, open = await inHours(q, at, { ...d.hours, on: true }); if (d.when === 'always' ? !d.hours.on || open : d.when === 'closed' && !open) return { agent: a.id, after: 0 }; if (d.when === 'missed') late ??= { agent: a.id, after: Math.min(40, Math.max(5, Number(d.wait) || 20)) } } return late;
}
/** Decides how a call that comes in is carried. call_set.bridge: the switch in the settings of the number. */
export async function carry(q: Q, at: At, ours: string, set: any): Promise<{ bridged: boolean; plan: { agent: string; after: number } | null }> {
  const plan = await agentFor(q, at, ours); if (!plan && !set?.bridge || !await bridgeUp(true)) return { bridged: false, plan: null }; return { bridged: true, plan };
}
