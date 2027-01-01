// The background script of the installed app. It keeps the program itself, so that the app opens without internet, and it shows news.
// Answers of the server (/api/) and pictures of customers (/media/) never pass through here. What a phone keeps of them is in js/mobile.js.
const KEEP='mbo-1',SHARE='mbo-share',PAGE='/ag-offline.html',FILES=/^\/(css|js|fonts)\//;
const shell=async()=>{const c=await caches.open(KEEP),r=await fetch('/',{cache:'no-cache'});await c.add(PAGE);if(!r.ok||r.redirected)return;const l=[...(await r.clone().text()).matchAll(/(?:src|href)="(\/(?:css|js)\/[^"]+)"/g)].map(m=>m[1]);await c.put('/',r);await Promise.all(l.map(u=>c.add(u).catch(()=>{})));await tidy(c,l)};
/** The program comes in one piece whose address changes with every version. The pieces of older versions go. */
const PIECE=/^\/(js|css)\/all-/,tidy=async(c,l)=>{for(const k of await c.keys()){const p=new URL(k.url).pathname;if(PIECE.test(p)?!l.includes(p):/^\/(js|css)\/(?!lang\/)/.test(p))await c.delete(k)}};
self.addEventListener('install',e=>e.waitUntil(shell().then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(l=>Promise.all(l.filter(k=>/^(ag|mbo)-/.test(k)&&k!==KEEP&&k!==SHARE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
/** New from the server when there is a connection, otherwise the kept one. */
const fresh=async(e,key)=>{const c=await caches.open(KEEP);try{const r=await fetch(e.request);if(r.ok&&r.type==='basic'&&!r.redirected){const k=r.clone();e.waitUntil((async()=>{await c.put(key,k);if(PIECE.test(key))for(const x of await c.keys()){const p=new URL(x.url).pathname;if(p!==key&&PIECE.test(p)&&p.split('/')[1]===key.split('/')[1])await c.delete(x)}})())}return r}catch(x){const k=await c.match(key);if(k)return k;throw x}};
/** Something shared from another app: it waits here until the person has chosen a contact. */
const shared=async r=>{const f=await r.formData(),c=await caches.open(SHARE),l=f.getAll('files').filter(x=>x.size).slice(0,5);for(const k of await c.keys())await c.delete(k);await Promise.all(l.map((x,i)=>c.put('/mbo-shared/'+i,new Response(x,{headers:{'content-type':x.type||'application/octet-stream'}}))));await c.put('/mbo-shared/info',new Response(JSON.stringify({at:Date.now(),text:[...new Set([f.get('title'),f.get('text'),f.get('url')].filter(Boolean))].join('\n'),files:l.map(x=>x.name)})));return Response.redirect('/#mbo-share',303)};
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);if(u.origin!==location.origin)return;
if(r.method==='POST'&&u.pathname==='/mbo-share')return e.respondWith(shared(r));if(r.method!=='GET')return;
if(r.mode==='navigate')return e.respondWith(u.pathname==='/'?fresh(e,'/').catch(()=>caches.match(PAGE)):fetch(r).catch(()=>caches.match(PAGE)));
if(FILES.test(u.pathname))e.respondWith(fresh(e,u.pathname))});

/* News */
self.addEventListener('push',e=>e.waitUntil((async()=>{let d={};try{d=e.data.json()}catch{}
if('setAppBadge'in navigator&&Number.isInteger(d.n))await(d.n?navigator.setAppBadge(d.n):navigator.clearAppBadge()).catch(()=>{});
await self.registration.showNotification(d.t||'CRM',{body:d.b||'',tag:d.g||undefined,renotify:!!(d.g&&d.x),requireInteraction:!!d.x,vibrate:d.x?[300,150,300,150,300]:[120],data:{u:d.u},lang:d.l,dir:'auto',icon:'/app-icon.png'})})()));
self.addEventListener('notificationclick',e=>{e.notification.close();const u=new URL(e.notification.data?.u||'/',location.origin);if(u.origin!==location.origin)return;e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(async l=>{const w=l.find(c=>new URL(c.url).pathname==='/');if(!w)return self.clients.openWindow(u.href);await w.focus();w.postMessage({mbo:'open',u:u.href})}))});
self.addEventListener('pushsubscriptionchange',e=>e.waitUntil((async()=>{const q=(m,p,b)=>fetch('/api/mobile/'+p,{method:m,headers:{'x-nexus':'1','content-type':'application/json'},body:b&&JSON.stringify(b)}).then(r=>r.json()),old=e.oldSubscription,{key,rows}=await q('GET','push'),s=(e.newSubscription||await self.registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key})).toJSON(),was=rows.find(r=>r.here)||rows.find(r=>old&&r.end===old.endpoint.slice(-24));await q('POST','devices',{kind:'web',endpoint:s.endpoint,...s.keys,name:was?.name||'Phone',hide:!!was?.hide})})().catch(()=>{})));
