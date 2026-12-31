// Texts from outside (web pages, calendars, documents) can be written so that an expression looks for hours, and everybody else waits. Reading them gets a time limit.
import vm from 'node:vm';
const go = new vm.Script('__within()'), G = globalThis as any;
/** Runs f, and stops it when it takes longer than ms. f must not wait for anything. */
export function within<T>(f: () => T, ms = 2000): T {
  let out: T; const was = G.__within; G.__within = () => { out = f() };
  try { go.runInThisContext({ timeout: ms }); return out! } catch (e: any) { throw e?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? new Error('This text could not be read. It is too large or damaged.') : e } finally { G.__within = was }
}
