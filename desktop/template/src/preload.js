// The only bridge between the CRM and the computer. Each function does one small thing, and main.js checks every message again.
const { contextBridge, ipcRenderer } = require('electron');
if (location.protocol === 'file:') contextBridge.exposeInMainWorld('again', () => ipcRenderer.send('again'));
else contextBridge.exposeInMainWorld('nexusDesktop', {
  on: f => { ipcRenderer.removeAllListeners('nexus'); ipcRenderer.on('nexus', (_e, m) => f(m)); ipcRenderer.send('nexus:ready') },
  badge: (n, png) => ipcRenderer.send('nexus:badge', n, png), note: o => ipcRenderer.send('nexus:note', { title: o.title, body: o.body, go: o.go }), call: o => ipcRenderer.send('nexus:call', { state: o.state, name: o.name, number: o.number }),
  settings: b => ipcRenderer.invoke('nexus:settings', b), update: () => ipcRenderer.send('nexus:update'), check: () => ipcRenderer.send('nexus:check'),
});
