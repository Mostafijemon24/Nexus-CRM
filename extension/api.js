// What the panel and the background share: the login, and asking the CRM.
import { CONFIG } from './config.js';
import { BOOK } from './words.js';

export const X = globalThis.browser ?? globalThis.chrome;
export const load = async () => ({ news: true, base: '', ...(await X.storage.local.get(null)), ...(CONFIG.base ? { base: CONFIG.base } : {}) });
export const save = o => X.storage.local.set(o);
/** Forgets the login. The address stays. */
export const forget = async () => { await X.storage.local.remove(['key', 'acc', 'since', 'start']); await X.action.setBadgeText({ text: '' }) };
export class Failed extends Error { constructor(m, status, field) { super(m); this.status = status; this.field = field } }

/** Only addresses with https, and the own computer. Gives the origin back. */
export const cleanBase = v => { let u; try { u = new URL(/^https?:\/\//i.test(v.trim()) ? v.trim() : 'https://' + v.trim()) } catch { return '' } return u.protocol === 'https:' || /(^|\.)localhost$/.test(u.hostname) ? u.origin : '' };
export async function ask(s, method, path, body, quiet) {
  if (!cleanBase(s.base || '')) throw new Failed('Enter the address of your CRM', 0, 'base'); let r;
  try { r = await fetch(s.base + path, { method, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000), headers: { ...(s.key ? { authorization: 'Bearer ' + s.key } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...(quiet ? { 'x-idle': '1' } : {}) }, body: body ? JSON.stringify(body) : undefined }) } catch { throw new Failed('The CRM does not answer. Check the internet connection.', 0) }
  let j = null; try { j = await r.json() } catch {} if (!r.ok) throw new Failed(j?.error || 'This did not work. Try again.', r.status, j?.field); return j;
}
export const lang = s => { const l = s.start?.me?.lang || X.i18n.getUILanguage().slice(0, 2); return l === 'en' || BOOK[l] ? l : 'en' };
export const words = l => t => BOOK[l]?.[t] || t;

/** Opens a place in the CRM. A tab that is open already is used again, so a call in it goes on. */
export async function openCrm(s, to) {
  const url = `${s.base}/#ext/${s.acc}/${to}`, l = await X.tabs.query({ url: new URL(s.base).protocol + '//' + new URL(s.base).hostname + '/*' }).catch(() => []), t = l.find(t => { try { const u = new URL(t.url); return u.origin === s.base && u.pathname === '/' } catch { return false } });
  if (t) { await X.tabs.update(t.id, { active: true, url }); await X.windows.update(t.windowId, { focused: true }) } else await X.tabs.create({ url });
}
