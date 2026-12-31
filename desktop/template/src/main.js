// The program for computers: shows the CRM in its own window and adds what a browser cannot do.
// Everything from the CRM runs without rights on the computer. It reaches only the few things in preload.js, and only from its own address.
const { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, Notification, screen, session, shell, Tray } = require('electron');
const { existsSync, readFileSync, writeFileSync } = require('node:fs'), { join } = require('node:path');
const APP = require('../app.json'), TEST = !app.isPackaged && process.env.NEXUS_TEST_URL, HOME = TEST || APP.url, ORIGIN = new URL(HOME).origin, W = APP.words;

const FILE = () => join(app.getPath('userData'), 'settings.json'), FIRST = { tray: true, call: true, news: true, keys: 'CommandOrControl+Shift+D' };
let set = { ...FIRST }, win = null, tray = null, callWin = null, pick = null, quitting = false, ready = false, wait = [], update = null, told = false, last = { n: 0, call: null };
const read = () => { try { set = { ...FIRST, ...JSON.parse(readFileSync(FILE(), 'utf8')) } } catch {} }, save = () => { try { writeFileSync(FILE(), JSON.stringify(set)) } catch {} };
const ours = u => { try { return new URL(u).origin === ORIGIN } catch { return false } };
/** Other addresses open in the browser of the computer, and only those kinds that a browser or mail program knows. */
const outside = u => { try { if (/^(https?|mailto|tel|sms):$/.test(new URL(u).protocol)) shell.openExternal(u) } catch {} };
const say = (type, more = {}) => { const m = { type, ...more }; if (ready && win && !win.isDestroyed()) win.webContents.send('nexus', m); else wait.push(m) };
const icon = n => nativeImage.createFromPath(join(__dirname, '../build', n));

/* ---- The window ---- */
const safe = { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false };
function open() {
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return win }
  const b = set.box || {}, on = b.x !== undefined && screen.getAllDisplays().some(d => b.x < d.workArea.x + d.workArea.width - 80 && b.x + b.width > d.workArea.x + 80 && b.y >= d.workArea.y - 10 && b.y < d.workArea.y + d.workArea.height - 80);
  win = new BrowserWindow({ width: b.width || 1280, height: b.height || 840, ...(on ? { x: b.x, y: b.y } : {}), minWidth: 380, minHeight: 520, title: APP.name, icon: icon('icon.png'), backgroundColor: APP.color, show: false, autoHideMenuBar: true, webPreferences: { ...safe, preload: join(__dirname, 'preload.js'), backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', spellcheck: true } });
  if (b.max) win.maximize();
  const box = () => { if (win && !win.isDestroyed() && !win.isMinimized() && !win.isMaximized()) set.box = { ...win.getBounds() } }; win.on('resized', box); win.on('moved', box);
  win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show() });
  // Closing the window keeps the program ready for calls, unless the person turned that off.
  win.on('close', e => { set.box = { ...(set.box || win.getBounds()), max: win.isMaximized() }; save(); if (quitting || (!set.tray && process.platform !== 'darwin')) return; e.preventDefault(); win.hide(); if (!told && !set.known) { told = true; set.known = true; save(); if (tray) note(APP.name, W.stays) } });
  win.on('closed', () => { win = null; ready = false }); win.on('page-title-updated', e => e.preventDefault());
  load(); return win;
}
function load(path = '') {
  ready = false; const go = new URL(path, HOME).href; win.loadURL(ours(go) ? go : HOME).catch(() => {});
}
const offline = () => win?.loadFile(join(__dirname, 'offline.html'), { query: { title: W.offline, text: W.offlineText, again: W.again, color: APP.color } }).catch(() => {});

app.on('web-contents-created', (_e, c) => {
  c.on('will-attach-webview', e => e.preventDefault());
  c.on('will-navigate', (e, u) => { if (ours(u) || u.startsWith('file:') && c.getURL().startsWith('file:')) return; e.preventDefault(); outside(u) });
  c.on('will-redirect', (e, u) => { if (ours(u) || !e.isMainFrame) return; e.preventDefault(); outside(u) });
  c.setWindowOpenHandler(({ url }) => { if (ours(url) || url === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: { width: 1000, height: 760, icon: icon('icon.png'), autoHideMenuBar: true, webPreferences: { ...safe, preload: undefined } } }; outside(url); return { action: 'deny' } });
  c.on('did-fail-load', (_e, code, _d, _u, main) => { if (main && win && c === win.webContents && code !== -3 && !c.getURL().startsWith('file:')) offline() });
  c.on('render-process-gone', (_e, d) => { if (win && c === win.webContents && d.reason !== 'clean-exit') { ready = false; setTimeout(() => win && load(), 1500) } });
  c.on('context-menu', (_e, p) => {
    const l = p.isEditable ? [...p.dictionarySuggestions.slice(0, 4).map(s => ({ label: s, click: () => c.replaceMisspelling(s) })), ...(p.dictionarySuggestions.length ? [{ type: 'separator' }] : []), { role: 'cut', label: W.cut }, { role: 'copy', label: W.copy }, { role: 'paste', label: W.paste }] : p.selectionText ? [{ role: 'copy', label: W.copy }] : [];
    if (p.linkURL && /^https?:/.test(p.linkURL)) l.push({ label: W.copyLink, click: () => require('electron').clipboard.writeText(p.linkURL) }); if (l.length) Menu.buildFromTemplate(l).popup();
  });
});

/* ---- Microphone, camera, screen, notifications: only for the CRM itself ---- */
const MAY = new Set(['media', 'notifications', 'fullscreen', 'clipboard-sanitized-write', 'clipboard-read', 'geolocation', 'display-capture', 'speaker-selection', 'pointerLock']);
function rights() {
  const s = session.defaultSession; s.setPermissionRequestHandler((c, p, ok, d) => ok(MAY.has(p) && ours(d.requestingUrl || c.getURL()) && ours(d.securityOrigin || ORIGIN))); s.setPermissionCheckHandler((_c, p, origin) => MAY.has(p) && ours(origin));
  // Sharing the screen: the person chooses a window or a screen each time.
  s.setDisplayMediaRequestHandler(async (r, ok) => {
    if (!ours(r.securityOrigin)) return ok({}); const l = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 } }).catch(() => []); if (!l.length) return ok({});
    pick?.win.close(); const w = new BrowserWindow({ parent: win, modal: true, width: 760, height: 560, title: W.share, autoHideMenuBar: true, icon: icon('icon.png'), webPreferences: { ...safe, preload: join(__dirname, 'small.js') } }); let chosen = null;
    pick = { win: w, choose: i => { chosen = l.find(x => x.id === i) || null; w.close() }, data: { title: W.share, cancel: W.cancel, list: l.map(x => ({ id: x.id, name: x.name, pic: x.thumbnail.toDataURL() })) } };
    w.on('closed', () => { pick = null; ok(chosen ? { video: chosen } : {}) }); w.loadFile(join(__dirname, 'pick.html'));
  }, { useSystemPicker: true });
}

/* ---- What the CRM may ask for ---- */
/** Every message is checked: it must come from the main window and from the address of the CRM. */
const from = f => (e, ...a) => win && e.sender === win.webContents && e.senderFrame === e.sender.mainFrame && ours(e.senderFrame.url) ? f(...a) : undefined, str = (v, n = 200) => String(v ?? '').slice(0, n);
const note = (title, body, go, then) => { if (!Notification.isSupported()) return; const n = new Notification({ title: str(title, 100), body: str(body, 300), icon: icon('icon.png') }); n.on('click', () => { if (then) return then(); open(); if (go) say('go', { go: str(go) }) }); n.show() };
function handlers() {
  ipcMain.on('nexus:ready', from(() => { ready = true; for (const m of wait.splice(0)) win.webContents.send('nexus', m); if (update) say('update', { version: update }) }));
  ipcMain.on('nexus:badge', from((n, png) => { n = Math.max(0, Math.min(9999, Math.floor(Number(n) || 0))); last.n = n; if (process.platform === 'win32') { const i = n && /^data:image\/png;base64,[\w+/=]{20,20000}$/.test(String(png)) ? nativeImage.createFromDataURL(png) : null; win.setOverlayIcon(i, n ? `${n}` : '') } else app.setBadgeCount(n); drawTray() }));
  ipcMain.on('nexus:note', from(o => { if (set.news) note(o?.title, o?.body, o?.go) }));
  ipcMain.on('nexus:call', from(o => { const s = ['idle', 'incoming', 'live', 'ringing', 'starting', 'done'].includes(o?.state) ? o.state : 'idle'; last.call = { state: s, name: str(o?.name, 100), number: str(o?.number, 60) }; callShow(); drawTray() }));
  ipcMain.handle('nexus:settings', from(b => {
    if (b && typeof b === 'object') { for (const k of ['tray', 'call', 'news']) if (typeof b[k] === 'boolean') set[k] = b[k]; if (typeof b.start === 'boolean') login(b.start); if (typeof b.keys === 'string' && b.keys.length < 60) { const was = set.keys; set.keys = b.keys; if (!keys()) { set.keys = was; keys(); return { error: 'keys' } } } if (typeof b.tel === 'boolean') for (const p of ['tel', 'callto']) b.tel ? app.setAsDefaultProtocolClient(p) : app.removeAsDefaultProtocolClient(p); save(); drawTray() }
    return { version: app.getVersion(), system: process.platform, tray: set.tray, call: set.call, news: set.news, keys: set.keys, start: starts(), tel: app.isDefaultProtocolClient('tel'), update };
  }));
  ipcMain.on('nexus:update', from(() => finish())); ipcMain.on('nexus:check', from(() => check(true)));
  ipcMain.on('small', (e, what, v) => { if (callWin && e.sender === callWin.webContents) { if (what === 'answer') { open(); say('answer') } if (what === 'decline') say('decline'); callHide() } if (pick && e.sender === pick.win.webContents) { if (what === 'choose') pick.choose(String(v)); if (what === 'cancel') pick.win.close() } });
  ipcMain.handle('small:data', e => callWin && e.sender === callWin.webContents ? { ...last.call, title: W.calls, answer: W.answer, decline: W.decline, app: APP.name } : pick && e.sender === pick.win.webContents ? pick.data : null);
  // The page without a connection has one button.
  ipcMain.on('again', e => { if (win && e.sender === win.webContents && e.sender.getURL().startsWith('file:')) load() });
}

/* ---- A small window on top of everything while somebody calls ---- */
function callShow() {
  if (last.call?.state !== 'incoming' || !set.call || win?.isFocused()) return callHide(); if (callWin) return;
  const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea; callWin = new BrowserWindow({ width: 340, height: 190, x: a.x + a.width - 356, y: a.y + a.height - 206, frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, show: false, title: W.calls, backgroundColor: '#11151f', webPreferences: { ...safe, preload: join(__dirname, 'small.js') } });
  callWin.setAlwaysOnTop(true, 'screen-saver'); callWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); const w = callWin; w.once('ready-to-show', () => { if (!w.isDestroyed()) w.showInactive() }); w.on('closed', () => { if (callWin === w) callWin = null }); w.loadFile(join(__dirname, 'call.html')); if (process.platform === 'win32') win?.flashFrame(true);
}
const callHide = () => { const w = callWin; callWin = null; if (w && !w.isDestroyed()) w.destroy(); if (process.platform === 'win32' && win && !win.isDestroyed()) win.flashFrame(false) };

/* ---- Tray, start with the computer, shortcut, phone links ---- */
const AUTO = () => join(app.getPath('appData'), 'autostart', APP.file + '.desktop'), starts = () => process.platform === 'linux' ? existsSync(AUTO()) : app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
function login(on) {
  if (process.platform !== 'linux') return app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  const { mkdirSync, rmSync } = require('node:fs'), exe = process.env.APPIMAGE || process.execPath; try { if (!on) return rmSync(AUTO(), { force: true }); mkdirSync(join(app.getPath('appData'), 'autostart'), { recursive: true }); writeFileSync(AUTO(), `[Desktop Entry]\nType=Application\nName=${APP.name.replace(/[\r\n]/g, ' ')}\nExec="${exe.replace(/["\\$`]/g, '\\$&')}" --hidden\nX-GNOME-Autostart-enabled=true\n`) } catch {}
}
const dial = (number = '') => { open(); say('dial', { number }) };
function drawTray() {
  if (!set.tray) { tray?.destroy(); tray = null; return } if (!tray) { try { tray = new Tray(icon('tray.png')) } catch { return } tray.on('click', () => open()) }
  const live = last.call?.state === 'live'; tray.setToolTip(last.n ? `${APP.name} (${last.n})` : APP.name); if (process.platform === 'darwin') tray.setTitle(last.n ? String(last.n) : '');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: W.open, click: () => open() }, { label: W.phone, accelerator: set.keys || undefined, click: () => dial() }, ...(live ? [{ label: W.hang, click: () => say('hang') }] : []), { type: 'separator' }, { label: W.start, type: 'checkbox', checked: starts(), click: i => login(i.checked) }, update ? { label: W.restart.replace('{v}', update), click: finish } : { label: W.check, click: () => check(true) }, { type: 'separator' }, { label: W.quit, click: () => { quitting = true; app.quit() } }]));
}
function keys() { globalShortcut.unregisterAll(); if (!set.keys) return true; try { return globalShortcut.register(set.keys, () => dial()) } catch { return false } }
/** Only a number is taken from a phone link, never anything else that stands in it. */
const phoneOf = l => { for (const a of l) { const m = /^(?:tel|callto):(?:\/\/)?([^?#]*)/i.exec(String(a)); if (m) { let n = m[1]; try { n = decodeURIComponent(n) } catch {} n = n.replace(/;.*$/, '').replace(/[^\d+*#]/g, '').slice(0, 30); if (n) return n } } return null };

/* ---- New versions from the CRM server ---- */
// A Mac program without a signature cannot replace itself. Then the person hears about the new version once and fetches it.
let up = null, byHand = false, seen = '', toldOf = '';
function updates() {
  if (!app.isPackaged) return; try { up = require('electron-updater').autoUpdater } catch { return }
  up.autoDownload = true; up.autoInstallOnAppQuit = true; up.on('update-downloaded', i => { update = i.version; drawTray(); say('update', { version: update }); note(APP.name, W.newer.replace('{v}', update)); byHand = false });
  up.on('update-available', i => { seen = i.version }); up.on('update-not-available', () => { if (byHand) note(APP.name, W.latest); byHand = false }); up.on('error', () => { const hand = byHand; byHand = false; if (hand) outside(APP.url + '/desktop'); else if (process.platform === 'darwin' && seen && seen !== toldOf) { toldOf = seen; note(APP.name, W.fetch.replace('{v}', seen), null, () => outside(APP.url + '/desktop')) } }); check(); setInterval(check, 4 * 3600_000).unref();
}
function check(hand = false) { byHand = hand === true; if (!up) { if (byHand) note(APP.name, W.latest); byHand = false; return } up.checkForUpdates().catch(() => {}) }
function finish() { if (!up || !update) return; quitting = true; up.quitAndInstall() }

/* ---- Start ---- */
if (!app.requestSingleInstanceLock()) app.quit(); else {
  app.setName(APP.name); app.setAppUserModelId(APP.id);
  app.on('second-instance', (_e, argv) => { const n = phoneOf(argv.slice(1)); n ? dial(n) : open() }); app.on('open-url', (e, u) => { e.preventDefault(); const n = phoneOf([u]); if (n) app.whenReady().then(() => dial(n)) });
  app.whenReady().then(() => {
    read(); rights(); handlers(); const mac = process.platform === 'darwin';
    Menu.setApplicationMenu(Menu.buildFromTemplate([...(mac ? [{ role: 'appMenu' }] : [{ label: W.file, submenu: [{ label: W.phone, click: () => dial() }, { type: 'separator' }, { label: W.quit, accelerator: 'Ctrl+Q', click: () => { quitting = true; app.quit() } }] }]), { role: 'editMenu' }, { label: W.view, submenu: [{ label: W.reload, accelerator: 'CmdOrCtrl+R', click: () => win && load() }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }] }, { role: 'windowMenu' }]));
    open(); drawTray(); keys(); updates(); const n = phoneOf(process.argv.slice(1)); if (n) dial(n);
  });
  app.on('activate', () => open()); app.on('before-quit', () => { quitting = true; save() }); app.on('will-quit', () => globalShortcut.unregisterAll()); app.on('window-all-closed', () => { if (process.platform !== 'darwin' && !set.tray) app.quit() });
}
