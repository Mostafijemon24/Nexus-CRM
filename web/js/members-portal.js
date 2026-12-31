// The customer's own pages. pay.js comes first and brings $, $$, send, values and wrong, and sends every form with data-api.
const mbSay=(x,e)=>{const p=x?.closest('.mpc')?.querySelector('[data-say]')||$('[data-say]');if(p){p.textContent=e?e.message:'';p.hidden=!e;if(e)p.scrollIntoView({block:'nearest'})}else if(e)alert(e.message)};
const mbDo=async(b,url,body)=>{if(b._busy)return;b._busy=true;b.disabled=true;mbSay(b);let stay=false;try{const r=await send(url,body);if(r.url){stay=true;location.href=r.url}else if(r.again){stay=true;location.reload()}return r}catch(e){mbSay(b,e)}finally{if(!stay){b._busy=false;b.disabled=false}}};
document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;
if(b.dataset.post){const body=JSON.parse(b.dataset.body||'{}');if(b.dataset.sure&&!confirm(b.dataset.sure))return;if(b.dataset.ask){const v=prompt(b.dataset.ask);if(!v?.trim())return;body.value=v}await mbDo(b,b.dataset.post,body)}
else if(b.dataset.like){const r=await mbDo(b,b.dataset.like,{});if(r){b.setAttribute('aria-pressed',r.on);$('[data-n]',b).textContent=r.n}}
else if('copy' in b.dataset){const i=$('[data-link]',b.closest('.mpc'));i.select();try{await navigator.clipboard.writeText(i.value)}catch{document.execCommand('copy')}b.textContent=b.dataset.done}
else if('back' in b.dataset){const d=b.closest('[data-door]');$('[data-second]',d).hidden=true;$('[data-first]',d).hidden=false;$('[name=email]',d).focus()}
else if('install' in b.dataset&&window._mbAsk){window._mbAsk.prompt();b.hidden=true}});
/* First the address, then the code */
for(const d of $$('[data-door]')){const A=$('[data-first]',d),B=$('[data-second]',d),api='/api/public/portal/'+d.dataset.door;let ticket='';
const run=(f,go)=>f.addEventListener('submit',async e=>{e.preventDefault();if(f._busy)return;f._busy=true;const b=$('button.go',f);b.disabled=true;wrong(f);let stay=false;try{stay=await go(values(f))}catch(x){wrong(f,x)}finally{if(!stay){f._busy=false;b.disabled=false}}});
run(A,async v=>{const r=await send(api+'/login',v);ticket=r.ticket;B.reset();A.hidden=true;B.hidden=false;$('[data-msg]',B).textContent=r.msg;$('[name=code]',B).focus()});
run(B,async v=>{const r=await send(api+'/code',{ticket,code:v.code});location.href=r.url;return true})}
/* A post can be a poll or an event */
for(const f of $$('[data-kinds]')){const go=()=>{for(const x of $$('[data-for]',f))x.hidden=x.dataset.for!==f.elements.kind.value};f.elements.kind.addEventListener('change',go);go()}
for(const s of $$('[data-pick]'))s.addEventListener('change',async()=>{s.disabled=true;try{await send(s.dataset.pick,{value:s.value})}catch(e){mbSay(s,e)}s.disabled=false});
/* Files */
for(const d of $$('[data-up]'))$('input[type=file]',d).addEventListener('change',e=>{const i=e.target,f=i.files[0],p=$('[role=status]',d);if(!f)return;const x=new XMLHttpRequest(),end=t=>{i.disabled=false;i.value='';p.textContent=t};x.open('POST',d.dataset.up+'?name='+encodeURIComponent(f.name));x.setRequestHeader('x-nexus','1');x.setRequestHeader('content-type',f.type||'application/octet-stream');i.disabled=true;p.textContent=p.dataset.doing;
x.upload.onprogress=n=>{if(n.lengthComputable)p.textContent=`${p.dataset.doing} ${Math.round(n.loaded/n.total*100)}%`};x.onerror=()=>end('No connection. Try again in a moment.');x.onload=()=>{let r={};try{r=JSON.parse(x.responseText)}catch{}if(x.status>=300)return end(r.error||'Error '+x.status);if(d.dataset.into){d.closest('form').elements[d.dataset.into].value=r.id;end(r.name)}else location.reload()};x.send(f)});
/* Videos and sound go on where somebody stopped */
for(const v of $$('[data-keep]')){const k='at:'+v.dataset.keep;let last=0;v.addEventListener('loadedmetadata',()=>{try{const n=+localStorage.getItem(k);if(n>5&&n<v.duration-10)v.currentTime=n}catch{}});v.addEventListener('timeupdate',()=>{if(Math.abs(v.currentTime-last)<5)return;last=v.currentTime;try{localStorage.setItem(k,Math.floor(last))}catch{}});v.addEventListener('ended',()=>{try{localStorage.setItem(k,0)}catch{}})}
/* Messages: look for an answer, but never while somebody is writing */
const mbNews=$('[data-news]');if(mbNews)setInterval(async()=>{if(document.hidden)return;const r=await fetch(location.href).catch(()=>null);if(!r?.ok)return;const d=new DOMParser().parseFromString(await r.text(),'text/html'),n=d.querySelector('.mpmsg'),o=$('.mpmsg');if(n&&o&&n.innerHTML!==o.innerHTML)o.innerHTML=n.innerHTML;else if(n&&!o&&!$('textarea',mbNews).value)location.reload()},mbNews.dataset.news*1000);
/* The installed app */
const mbApp=$('meta[name=mb-app]');if(mbApp&&'serviceWorker' in navigator)navigator.serviceWorker.register(mbApp.content+'/sw.js',{scope:mbApp.content}).catch(()=>{});
addEventListener('beforeinstallprompt',e=>{e.preventDefault();window._mbAsk=e;const b=$('[data-install]');if(b)b.hidden=false});
