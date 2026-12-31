// Lets browsers install the CRM as an app. Nothing of the CRM is kept on the computer: only a page that says when there is no internet.
const KEEP='ag-1',PAGE='/ag-offline.html';
self.addEventListener('install',e=>e.waitUntil(caches.open(KEEP).then(c=>c.add(PAGE)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(l=>Promise.all(l.filter(k=>k.startsWith('ag-')&&k!==KEEP).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{if(e.request.mode==='navigate'&&e.request.method==='GET')e.respondWith(fetch(e.request).catch(()=>caches.match(PAGE)))});
