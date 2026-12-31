// The question about cookies on public pages. Nothing from other services is loaded before somebody agrees.
(()=>{const box=document.getElementById('rp-cookies'),KEY='nexus.cookies';if(!box)return;let v=null;try{v=localStorage.getItem(KEY)}catch{}
const load=()=>document.querySelectorAll('iframe[data-rp-src]').forEach(f=>{f.src=f.dataset.rpSrc;f.removeAttribute('data-rp-src')});
if(v==='yes')load();else if(v!=='no')box.hidden=false;
box.addEventListener('click',e=>{const k=e.target.dataset&&e.target.dataset.rp;if(!k)return;try{localStorage.setItem(KEY,k)}catch{}box.hidden=true;if(k==='yes')load()})})();
