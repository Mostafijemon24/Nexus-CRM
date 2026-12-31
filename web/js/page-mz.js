// Counts on a public page where people press and how far they scroll, and which links they open. Only sums reach the server: no person, no device number, no order of events. Nothing is stored in the browser.
(()=>{const cf=JSON.parse(document.currentScript?.dataset.mz||'{}'),main=document.querySelector('main');if(!main||self!==top)return;
let clicks=[],links=[],from=-1,deep=0,go=false,yes=()=>'';
const sum=s=>{let h=5381;for(let i=0;i<s.length;i++)h=(h*33^s.charCodeAt(i))>>>0;return h.toString(36)};
const no=navigator.doNotTrack==='1'||navigator.globalPrivacyControl===true;
// With a question about cookies or about visits on the page, only a yes counts.
const may=()=>{if(!cf.h||no||!go)return false;if(document.getElementById('rp-cookies')){let v='';try{v=localStorage.getItem('nexus.cookies')}catch{}if(v!=='yes')return false}return go!=='ask'||!!yes()};
globalThis.mzSeen=(r,vid)=>{go=r?.track||'on';yes=vid};
const reach=()=>{const b=main.getBoundingClientRect(),h=b.height||1;deep=Math.max(deep,Math.min(10,Math.max(1,Math.round((innerHeight-b.top)/h*10))))};
const send=()=>{const ok=may(),b={ref:D.ref,step:D.step||0};if(ok){reach();if(clicks.length)b.c=clicks.splice(0,60);if(deep>from){b.d=[from,deep];from=deep}}else if(go)clicks=[];if(links.length)b.l=links.splice(0,20);if(b.c||b.d||b.l)fetch('/api/public/heat',{method:'POST',keepalive:true,headers:{'content-type':'application/json','x-nexus':'1'},body:JSON.stringify(b)}).catch(()=>{})};
addEventListener('scroll',reach,{passive:true});
main.addEventListener('click',e=>{const a=e.target.closest?.('a[href]'),b=e.target.closest?.('[data-mz]');if(b&&e.detail!==0){const r=b.getBoundingClientRect(),at=(v,o,n)=>Math.min(20,Math.max(0,Math.round((v-o)/(n||1)*20)));clicks.push([b.dataset.mz,at(e.clientX,r.left,r.width),at(e.clientY,r.top,r.height)])}else if(b)clicks.push([b.dataset.mz,10,10]);
if(a){links.push(sum(a.getAttribute('href')));send()}},true);
document.addEventListener('visibilitychange',()=>{if(document.hidden)send()});addEventListener('pagehide',send);setInterval(send,15000)})();
