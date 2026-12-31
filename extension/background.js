// New messages once a minute, and the entries in the menu of the right mouse button.
import { X, ask, forget, lang, load, openCrm, save, words } from './api.js';
import { CONFIG } from './config.js';

const menus = async () => {
  const t = words(lang(await load())); await X.contextMenus.removeAll();
  X.contextMenus.create({ id: 'link', title: t('Find or save this contact'), contexts: ['link'], targetUrlPatterns: ['mailto:*', 'tel:*'] });
  X.contextMenus.create({ id: 'call', title: t('Call with the CRM'), contexts: ['link'], targetUrlPatterns: ['tel:*'] });
  X.contextMenus.create({ id: 'text', title: t('Find or save the marked text as a contact'), contexts: ['selection'] });
};
const start = async () => { await menus(); const a = await X.alarms.get('news'); if (!a) await X.alarms.create('news', { periodInMinutes: 1, delayInMinutes: .1 }) };
X.runtime.onInstalled.addListener(async e => { await start(); if (e.reason === 'install' && !(await load()).key) await X.tabs.create({ url: X.runtime.getURL('panel.html?page=1') }) });
X.runtime.onStartup.addListener(start);

X.contextMenus.onClicked.addListener(async (i, tab) => {
  const s = await load(), url = i.linkUrl || ''; let v = ''; try { v = decodeURIComponent(url.replace(/^(mailto|tel):/i, '').split('?')[0]).trim() } catch {}
  if (i.menuItemId === 'call' && s.key && s.acc) return openCrm(s, 'call/' + encodeURIComponent(v.replace(/[^\d+]/g, '').slice(0, 20)));
  const q = new URLSearchParams({ page: '1', from: String(tab?.url || '').startsWith('http') ? (new URL(tab.url).origin + new URL(tab.url).pathname).slice(0, 500) : '' }); if (/^mailto:/i.test(url)) q.set('email', v.split(',')[0]); else if (/^tel:/i.test(url)) q.set('phone', v); else q.set('text', String(i.selectionText || '').slice(0, 500));
  await X.windows.create({ url: X.runtime.getURL('panel.html?' + q), type: 'popup', width: 420, height: 680 });
});

export async function news() {
  const s = await load(); if (!s.key || !s.acc) return; let r; const T = words(lang(s));
  try { r = await ask(s, 'GET', `/api/accounts/${s.acc}/ext/news?since=${encodeURIComponent(s.since || new Date().toISOString())}`, null, true) }
  catch (e) { if (e.status === 401) { await forget(); await X.notifications.create('login', { type: 'basic', iconUrl: 'icons/icon-128.png', title: s.start?.name || CONFIG.name || 'CRM', message: T('Connect this browser again.') }) } return }
  const now = await load(); if (now.key !== s.key || now.acc !== s.acc) return; await save({ since: r.now }); await X.action.setBadgeBackgroundColor({ color: '#c62828' }); await X.action.setBadgeText({ text: r.unread ? r.unread > 99 ? '99+' : String(r.unread) : '' });
  if (!s.news || !s.since) return; for (const m of r.rows.slice(0, 3)) await X.notifications.create(`c:${s.acc}:${m.id}`, { type: 'basic', iconUrl: 'icons/icon-128.png', title: m.name || s.start?.name || 'CRM', message: r.health ? T('New message') : m.text || T('New message') });
  if (r.rows.length > 3) await X.notifications.create('more', { type: 'basic', iconUrl: 'icons/icon-128.png', title: s.start?.name || 'CRM', message: T('There are more new messages.') });
}
X.alarms.onAlarm.addListener(a => { if (a.name === 'news') return news() });
X.notifications.onClicked.addListener(async n => { const s = await load(), [k, acc, id] = n.split(':'); await X.notifications.clear(n); if (!s.key) return X.tabs.create({ url: X.runtime.getURL('panel.html?page=1') }); await openCrm(k === 'c' ? { ...s, acc } : s, k === 'c' ? 'inbox/' + id : 'inbox') });
X.runtime.onMessage.addListener((m, from) => { if (from.id !== X.runtime.id) return; if (m === 'fresh') { menus(); news() } });
