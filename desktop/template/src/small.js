// For the two small windows: an incoming call, and choosing what to share.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('small', { data: () => ipcRenderer.invoke('small:data'), send: (what, v) => ipcRenderer.send('small', what, v) });
