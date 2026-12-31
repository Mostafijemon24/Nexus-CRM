// The question about cookies on public pages. Nothing from other services is loaded before somebody agrees.
(()=>{const box=document.getElementById('rp-cookies'),KEY='nexus.cookies';if(!box)return;let v=null;try{v=localStorage.getItem(KEY)}catch{}
// The server reads the answer from a cookie. The click of an ad is kept only after a yes.
const IDS=['gclid','gbraid','wbraid','fbclid','li_fat_id','ttclid','msclkid'],put=(k,x,d)=>{document.cookie=k+'='+x+'; Path=/; Max-Age='+d*86400+'; SameSite=Lax'},tell=k=>{put('nx-ok',k,365);if(k!=='yes')return put('nx-ad','',0);const q=new URLSearchParams(location.search),c={};for(const i of IDS){const x=q.get(i);if(x&&/^[\w.~-]{6,500}$/.test(x))c[i]=x}if(Object.keys(c).length)put('nx-ad',encodeURIComponent(JSON.stringify({...c,t:Date.now(),p:location.pathname.slice(0,200)})),90)};
if(v==='yes'||v==='no')tell(v);
const load=()=>document.querySelectorAll('iframe[data-rp-src]').forEach(f=>{f.src=f.dataset.rpSrc;f.removeAttribute('data-rp-src')});
if(v==='yes')load();else if(v!=='no')box.hidden=false;
box.addEventListener('click',e=>{const k=e.target.dataset&&e.target.dataset.rp;if(!k)return;try{localStorage.setItem(KEY,k)}catch{}tell(k==='yes'?'yes':'no');box.hidden=true;if(k==='yes')load()})})();
